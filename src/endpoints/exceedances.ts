import { MurielClient, type ClientOptions, type QueryParams } from '../client.js'
import { MurielValidationError } from '../errors.js'
import { MAX_RECORDS, checkLimit, fetchPage, type Page } from '../paging.js'
import { addedParam, addedParams } from '../added.js'

/** What getExceedances can filter on. */
export type ExceedanceFilter = 'mcl' | 'action_level' | 'bacteria' | 'e_coli'
/** What an exceedance record says it is. */
export type ExceedanceType = 'mcl' | 'action_level' | 'coliform_positive' | 'e_coli_positive'

const FILTERS: readonly ExceedanceFilter[] = ['mcl', 'action_level', 'bacteria', 'e_coli']

/** The `exceedance` object on every getExceedances record. */
export interface Exceedance {
  type: ExceedanceType
  /** The federal standard, e.g. 'Arsenic' or 'Escherichia coli (E. coli)'. */
  standard: string
  /** 'MCL', 'TT / Action Level', 'TT'. */
  basis: string
  /** The limit as the standard states it, in limit_unit; null for positives. */
  limit: number | null
  limit_unit: string | null
  /** The limit in mg/L, for mass concentrations; null otherwise. */
  limit_mgl: number | null
  /** The result divided by the limit; null for positives. */
  times_limit: number | null
  /** Whether the standard is acute (nitrate, E. coli). */
  acute: boolean
}

export interface GetExceedancesOptions extends ClientOptions {
  /** Two-letter state code. Leave out for every state. */
  state?: string
  /** One water system. */
  pwsid?: string
  /**
   * 'mcl', 'action_level', 'bacteria' (coliform and E. coli positives) or
   * 'e_coli', or a list of them. Leave out for all.
   */
  type?: ExceedanceFilter | ExceedanceFilter[]
  /** An analyte name as published ('NITRATE') or a standard's name ('Lead'). */
  contaminant?: string
  /** Only results collected on or after this day ('YYYY-MM-DD' or a Date). */
  startDate?: string | Date
  /** Only results collected on or before this day. */
  endDate?: string | Date
  /** Only results the state first published on or after this day, by date_added. */
  addedSince?: string | Date
  /** Only results first published on or before this day. */
  addedUntil?: string | Date
  /** Up to 10,000, the default. One call is one request and 1 credit. */
  limit?: number | null
  /** 'recent' (default: the window states currently publish) or 'all' (with the archive). */
  era?: 'recent' | 'all'
  /** 'recent' (the default: the newest sample collection date first) or 'oldest'. */
  sort?: 'recent' | 'oldest'
  /** `nextCursor` from the previous page, to continue from it. */
  cursor?: string
}

function typeParam(type: GetExceedancesOptions['type']): string | undefined {
  if (type === undefined || type === null) return undefined
  const items = (Array.isArray(type) ? type : [type])
    .flatMap((t) => String(t).split(','))
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  for (const t of items) {
    if (!FILTERS.includes(t as ExceedanceFilter)) {
      throw new MurielValidationError(`type must be one of ${FILTERS.join(', ')}, got ${JSON.stringify(t)}.`)
    }
  }
  return items.length ? [...new Set(items)].join(',') : undefined
}

/**
 * Only the results that cross a line: a result above its federal MCL, a lead or
 * copper tap above the action level, or a total coliform or E. coli positive.
 * Every record carries an `exceedance` object (standard, limit, times over).
 * Newest sample collection date first by default (`sort: 'oldest'` to reverse).
 *
 * A single result above a limit is not by itself a violation: most MCLs are
 * judged on a running annual average, lead and copper on the 90th percentile of
 * a round of tap samples. The state primacy agency decides violations.
 *
 * @example
 * const hits = await getExceedances({ state: 'TX', type: 'e_coli', addedSince: '2026-12-01' })
 */
export async function getExceedances(options: GetExceedancesOptions = {}): Promise<Page> {
  const {
    state, pwsid, type, contaminant, startDate, endDate, addedSince, addedUntil,
    era, sort = 'recent', cursor, apiKey, baseUrl, timeoutMs,
  } = options
  const limit = checkLimit(options.limit, MAX_RECORDS)
  const st = state?.trim().toUpperCase()
  if (st !== undefined && st !== '' && st.length !== 2) {
    throw new MurielValidationError("state must be a two-letter code, e.g. 'TX'.")
  }
  if (sort !== 'recent' && sort !== 'oldest') {
    throw new MurielValidationError("sort must be 'recent' or 'oldest'.")
  }
  if (era !== undefined && era !== 'recent' && era !== 'all') {
    throw new MurielValidationError("era must be 'recent' or 'all'.")
  }
  const t = typeParam(type)
  const start = addedParam(startDate, 'startDate')
  const end = addedParam(endDate, 'endDate')
  const params: QueryParams = {
    ...(st && { state: st }),
    ...(pwsid && { pwsid: pwsid.trim().toUpperCase() }),
    ...(t && { type: t }),
    ...(contaminant && { contaminant }),
    ...(start && { start_date: start }),
    ...(end && { end_date: end }),
    ...addedParams(addedSince, addedUntil),
    ...(era && { era }),
    sort,
  }
  const client = new MurielClient({ apiKey, baseUrl, timeoutMs })
  return fetchPage(client, '/api/v1/records/exceedances', params, limit, cursor,
    (next) => getExceedances({ ...options, cursor: next }))
}
