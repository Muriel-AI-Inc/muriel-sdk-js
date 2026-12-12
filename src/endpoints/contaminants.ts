import { MurielClient, type ClientOptions, type QueryParams } from '../client.js'
import type { RecordsResponse } from '../models.js'
import { MAX_RECORDS, checkLimit, extractRecords, fetchPage, makePage, type Page } from '../paging.js'
import { addedParams } from '../added.js'

/** Options for the national contaminant feeds (getLead, getPfas, ...). */
export interface FeedOptions extends ClientOptions {
  /**
   * Records to return: up to 10,000, the default. One call is ONE request and
   * 1 credit, whatever the limit. For more, loop on the Page it returns:
   * `while (page.hasMore) page = await page.next()`. Narrow a feed (era,
   * detectionsOnly, minConcentration, geocodedOnly) to need fewer pages.
   */
  limit?: number | null
  /** `nextCursor` from the previous page, to continue from it. */
  cursor?: string
  /** 'recent' (newest first, the default) or 'oldest'. */
  sort?: 'recent' | 'oldest'
  /** Only results above zero and not reported as non-detects. */
  detectionsOnly?: boolean
  /** Only results at or above this concentration, in mg/L. */
  minConcentration?: number
  /** Only results reported as an exact value, not "less than". */
  excludeCensored?: boolean
  /** Only results with a known location. */
  geocodedOnly?: boolean
  /** One analyte by name, e.g. 'PERFLUOROOCTANOIC ACID (PFOA)'. */
  analyte?: string
  /** Coliform: 'P' present or 'A' absent. */
  presenceIndicator?: 'P' | 'A'
  /** 'recent' (default: the window states currently publish) or 'all' (with the archive). */
  era?: 'recent' | 'all'
  /**
   * Only results the state first published on or after this day, by
   * `date_added`: 'YYYY-MM-DD' or a Date. The way to ask "what is new since I
   * last looked". Results published before Muriel began watching the state
   * have no date_added and are left out.
   */
  addedSince?: string | Date
  /** Only results first published on or before this day ('YYYY-MM-DD' or a Date). */
  addedUntil?: string | Date
}

function feed(path: string) {
  const fn = async function (options: FeedOptions = {}): Promise<Page> {
    const {
      sort, detectionsOnly, minConcentration, excludeCensored,
      geocodedOnly, analyte, presenceIndicator, era, apiKey, baseUrl, timeoutMs, cursor,
      addedSince, addedUntil,
    } = options
    const limit = checkLimit(options.limit, MAX_RECORDS)
    const added = addedParams(addedSince, addedUntil)
    const client = new MurielClient({ apiKey, baseUrl, timeoutMs })
    const params: QueryParams = {
      ...(sort && { sort }),
      ...(detectionsOnly && { detections_only: true }),
      ...(minConcentration !== undefined && { min_concentration: minConcentration }),
      ...(excludeCensored && { exclude_censored: true }),
      ...(geocodedOnly && { geocoded_only: true }),
      ...(analyte && { result_analyte_name: analyte }),
      ...(presenceIndicator && { presence_indicator: presenceIndicator }),
      ...(era && { era }),
      ...added,
    }
    return fetchPage(client, `/api/v1/records/${path}`, params, limit, cursor,
      (next) => fn({ ...options, cursor: next }))
  }
  return fn
}

/**
 * The most recent results nationwide, any contaminant: the newest `limit`
 * (default 100, max 10,000), one request, 1 credit. No next page: use a feed
 * (getLead, getPfas, ...) to page through one contaminant.
 */
export async function getLatest(
  options: Pick<FeedOptions, 'apiKey' | 'baseUrl' | 'timeoutMs'> & { limit?: number } = {},
): Promise<Page> {
  const { apiKey, baseUrl, timeoutMs } = options
  const limit = checkLimit(options.limit, 100)
  const client = new MurielClient({ apiKey, baseUrl, timeoutMs })
  const data = await client.get<RecordsResponse>('/api/v1/records/latest', { limit })
  return makePage(extractRecords(data))
}

/** Lead results nationwide. */
export const getLead = feed('lead')
/** PFAS results nationwide (PFOA, PFOS and the rest). */
export const getPfas = feed('pfas')
/** Total coliform and E. coli results nationwide. */
export const getColiform = feed('coliform')
/** Nitrate and nitrite results nationwide. */
export const getNitrate = feed('nitrate')
/** Disinfection byproduct results nationwide (TTHM, HAA5 and their parts). */
export const getDbps = feed('dbps')
/** Arsenic results nationwide. */
export const getArsenic = feed('arsenic')
/** Manganese results nationwide. */
export const getManganese = feed('manganese')
/** Volatile organic compound results nationwide. */
export const getVocs = feed('vocs')
