// One request per call, and how to ask for the next one.
//
// The REST API returns at most MAX_RECORDS (10,000) records per request and
// charges 1 credit per request, so every data function here makes exactly ONE
// request: a call can never cost more than 1 credit or return more than 10,000
// records. To go further, loop -- each page is another request, another credit:
//
//   let page = await getLead()            // up to 10,000 records, 1 credit
//   while (page.hasMore) page = await page.next()
//
// or pass `cursor: page.nextCursor` back to the same function with the same
// options. What comes back is a Page: a plain array of records (so existing
// code keeps working) with hasMore, nextCursor, total and next() attached.
// A rate-limited request (60 a minute per key) is retried after a pause.
import type { MurielClient, QueryParams } from './client.js'
import type { WaterQualityRecord } from './models.js'
import { MurielRateLimitError, MurielValidationError } from './errors.js'

export const MAX_RECORDS = 10_000
/** @deprecated kept for older imports; one request now returns up to MAX_RECORDS. */
export const PAGE_SIZE = MAX_RECORDS
/** Tunable for tests: how long to wait after a 429, and how many tries. */
export const rateLimit = { waitMs: 20_000, tries: 6 }
const OFFSET = 'offset:'   // cursors for routes the API pages by offset

const LOOP_HINT = 'let page = await <the same call>\n' +
  'while (page.hasMore) page = await page.next()   // 1 credit per page'

/** Up to 10,000 records from one request, and where the next page starts. */
export type Page<T = WaterQualityRecord> = T[] & {
  /** Whether another page follows. */
  hasMore: boolean
  /** Pass back as `cursor` (with the same options) for the next page; null on the last. */
  nextCursor: string | null
  /** How many records match in all, when the API reports it (state and system queries). */
  total: number | null
  /** The next page: one more request, 1 credit. An empty Page at the end. */
  next(): Promise<Page<T>>
}

interface Pagination {
  has_more?: boolean
  next_cursor?: string | null
  offset?: number
  offset_limit_reached?: boolean
  max_offset?: number
}

export function extractRecords(data: unknown): WaterQualityRecord[] {
  if (Array.isArray(data)) return data as WaterQualityRecord[]
  if (data && typeof data === 'object') {
    const d = data as { records?: unknown, results?: unknown }
    if (Array.isArray(d.records)) return d.records as WaterQualityRecord[]
    if (Array.isArray(d.results)) return d.results as WaterQualityRecord[]
  }
  return []
}

export function makePage(records: WaterQualityRecord[], hasMore = false,
  nextCursor: string | null = null, total: number | null = null,
  fetchNext?: (cursor: string) => Promise<Page>): Page {
  const more = Boolean(hasMore && nextCursor)
  const page = records as Page
  page.hasMore = more
  page.nextCursor = more ? nextCursor : null
  page.total = total
  page.next = async () => (more && fetchNext ? fetchNext(nextCursor as string) : makePage([]))
  return page
}

/** At most MAX_RECORDS. null used to mean "every record"; it now means one full page, with a warning. */
export function checkLimit(limit: number | null | undefined, fallback: number): number {
  if (limit === undefined) return fallback
  if (limit === null) {
    console.warn('limit: null no longer fetches every record. One call returns at most ' +
      `${MAX_RECORDS.toLocaleString('en-US')} records (one request, 1 credit); for more, loop:\n${LOOP_HINT}`)
    return MAX_RECORDS
  }
  if (!(limit >= 1)) throw new MurielValidationError('limit must be at least 1.')
  if (limit > MAX_RECORDS) {
    throw new MurielValidationError(
      `limit can be at most ${MAX_RECORDS.toLocaleString('en-US')}: one call is one request (1 credit) ` +
      `and returns up to ${MAX_RECORDS.toLocaleString('en-US')} records. For more, loop:\n${LOOP_HINT}`)
  }
  return Math.floor(limit)
}

async function getWithRetry(client: MurielClient, endpoint: string, params: QueryParams): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.get(endpoint, params)
    } catch (err) {
      if (!(err instanceof MurielRateLimitError) || attempt >= rateLimit.tries) throw err
      const wait = err.retryAfter === undefined ? rateLimit.waitMs
        : Math.min(err.retryAfter * 1000, rateLimit.waitMs * 3)
      await new Promise(r => setTimeout(r, wait))
    }
  }
}

/**
 * One request: up to `limit` records, starting at `cursor` if given.
 *
 * The nationwide feeds and /records/group return the API's own next_cursor.
 * State, system and address queries page by offset; for those the cursor is
 * `offset:<n>`, made here, so callers never need to know which is which.
 */
export async function fetchPage(
  client: MurielClient, endpoint: string, params: QueryParams, limit: number,
  cursor: string | undefined, fetchNext: (cursor: string) => Promise<Page>,
): Promise<Page> {
  const q: QueryParams = { ...params, limit }
  if (cursor) {
    if (cursor.startsWith(OFFSET)) q['offset'] = Number(cursor.slice(OFFSET.length))
    else { delete q['offset']; q['cursor'] = cursor }
  }
  const data = await getWithRetry(client, endpoint, q)
  const records = extractRecords(data)
  const obj = (data && typeof data === 'object' && !Array.isArray(data)) ? data as Record<string, unknown> : {}
  const pag = (obj['pagination'] as Pagination | null | undefined) ?? {}
  const hasMore = Boolean(pag.has_more)
  let next: string | null
  let total: number | null = null
  if ('next_cursor' in pag) {
    next = pag.next_cursor ?? null
  } else {
    next = hasMore ? `${OFFSET}${Number(q['offset'] ?? 0) + records.length}` : null
    const t = obj['total_available'] ?? obj['total_records']
    total = typeof t === 'number' ? t : null
  }
  if (pag.offset_limit_reached) {
    console.warn(`Reached the API's paging limit for this query ` +
      `(${(pag.max_offset ?? 0).toLocaleString('en-US')} records deep). Narrow it with ` +
      'startDate/endDate or an analyte, or ask for one system with pwsid, which pages ' +
      'through its whole record.')
  }
  return makePage(records, hasMore, next, total, fetchNext)
}
