import { MurielClient, type ClientOptions, type QueryParams } from '../client.js'
import { ANALYTE_GROUPS, type AnalyteGroup } from '../config.js'
import { MurielValidationError } from '../errors.js'
import { checkLimit, fetchPage, type Page } from '../paging.js'
import { addedParams } from '../added.js'

export interface GetResultsOptions extends ClientOptions {
  /** Public Water System ID */
  pwsid?: string
  /** Street address for radius search */
  address?: string
  /** Radius in miles for address search (default 10) */
  radiusMiles?: number
  /** Two-letter state code */
  state?: string
  /** Specific analyte name (e.g. 'Lead', 'PFOA') */
  analyte?: string
  /** Analyte category group */
  analyteGroup?: AnalyteGroup
  /** Filter from date (YYYY-MM-DD) */
  startDate?: string
  /** Filter to date (YYYY-MM-DD) */
  endDate?: string
  /**
   * Only results the state first published on or after this day, by
   * `date_added`: 'YYYY-MM-DD' or a Date. The way to ask "what is new since I
   * last looked". Results published before Muriel began watching the state
   * have no date_added and are left out.
   */
  addedSince?: string | Date
  /** Only results first published on or before this day ('YYYY-MM-DD' or a Date). */
  addedUntil?: string | Date
  /** Only return detected results */
  detectionsOnly?: boolean
  /** Minimum concentration value */
  minConcentration?: number
  /** Only records with lat/lng */
  geocodedOnly?: boolean
  /** Microbial: 'P' = present, 'A' = absent */
  presenceIndicator?: 'P' | 'A'
  /**
   * Number of records: default 100, at most 10,000. One call is ONE request and
   * 1 credit, whatever the limit. For more, loop on the Page it returns:
   * `while (page.hasMore) page = await page.next()`. One system (pwsid) pages
   * through its whole record; a state query goes 100,000 records deep; an
   * address query is one page.
   */
  limit?: number | null
  /** Records to skip before the first page. */
  offset?: number
  /** `nextCursor` from the previous page, to continue from it. */
  cursor?: string
  /** 'all' includes the historical archive; 'recent' is the current window. Default depends on the route. */
  era?: 'all' | 'recent'
}


export async function getResults(options: GetResultsOptions): Promise<Page> {
  const {
    pwsid, address, radiusMiles = 10, state, analyte, analyteGroup,
    startDate, endDate, addedSince, addedUntil, detectionsOnly, minConcentration,
    geocodedOnly, presenceIndicator, offset = 0, era, cursor,
    apiKey, baseUrl, timeoutMs,
  } = options

  if (analyteGroup && !(ANALYTE_GROUPS as readonly string[]).includes(analyteGroup)) {
    throw new MurielValidationError(`analyteGroup must be one of: ${ANALYTE_GROUPS.join(', ')}.`)
  }
  if (era !== undefined && era !== 'all' && era !== 'recent') {
    throw new MurielValidationError("era must be 'all' or 'recent'.")
  }
  const added = addedParams(addedSince, addedUntil)
  const client = new MurielClient({ apiKey, baseUrl, timeoutMs })

  const params: QueryParams = {
    ...(analyte && { result_analyte_name: analyte }),
    ...added,
    ...(startDate && { start_date: startDate }),
    ...(endDate && { end_date: endDate }),
    ...(detectionsOnly && { detections_only: true }),
    ...(minConcentration !== undefined && { min_concentration: minConcentration }),
    ...(geocodedOnly && { geocoded_only: true }),
    ...(presenceIndicator && { presence_indicator: presenceIndicator }),
    ...(era && { era }),
  }

  let endpoint: string

  if (address) {
    endpoint = '/api/v1/records/address'
    params['address'] = address
    params['radius_miles'] = radiusMiles
  } else if (analyteGroup && !pwsid && !state) {
    endpoint = `/api/v1/records/group/${analyteGroup}`
  } else if (state && !pwsid) {
    endpoint = `/api/v1/records/state/${encodeURIComponent(state.trim().toUpperCase())}`
    if (analyteGroup) params['analyte_group'] = analyteGroup
  } else if (pwsid) {
    endpoint = `/api/v1/records/system/${encodeURIComponent(pwsid.trim().toUpperCase())}`
    if (analyteGroup) params['analyte_group'] = analyteGroup
  } else if (analyteGroup) {
    endpoint = `/api/v1/records/group/${analyteGroup}`
  } else {
    throw new MurielValidationError('Give at least one of: pwsid, address, state, or analyteGroup.')
  }

  const limit = checkLimit(options.limit, 100)
  if (offset) params['offset'] = offset
  return fetchPage(client, endpoint, params, limit, cursor,
    (next) => getResults({ ...options, cursor: next }))
}
