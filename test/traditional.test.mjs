// The traditional functions and the error paths. No network: fetch is stubbed.
//   npm test            (builds, then runs every test/*.test.mjs)
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const dist = process.env.MURIEL_SDK_DIST || new URL('../dist/', import.meta.url).pathname
const sdk = await import(pathToFileURL(path.join(dist, 'index.js')).href)
const {
  Agent, getResults, getLead, getSystems, getStateFacilities, getViolations,
  MurielAPIError, MurielAuthenticationError, MurielValidationError, MurielCreditsError,
  MurielNotFoundError, MurielRateLimitError, MurielServerError, VERSION,
} = sdk

const KEY = 'muriel_live_' + 't'.repeat(32)
let sent = []
let next = () => json(200, { records: [] })
function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status,
    headers: { 'content-type': 'application/json', ...headers } })
}
globalThis.fetch = async (url, init) => {
  sent.push({ url: String(url), init })
  return next()
}
const last = () => sent[sent.length - 1]

let n = 0
async function t(name, fn) {
  next = () => json(200, { records: [] })
  await fn(); n++; console.log('ok ', name)
}

await t('system results go to the system route', async () => {
  next = () => json(200, { records: [{ pwsid: 'IL0316000', era: 'historical' }] })
  const rows = await getResults({ pwsid: ' il0316000 ', analyte: 'Lead', limit: 10, apiKey: KEY })
  const u = new URL(last().url)
  assert.equal(u.pathname, '/api/v1/records/system/IL0316000')
  assert.equal(u.searchParams.get('result_analyte_name'), 'Lead')
  assert.equal(u.searchParams.get('limit'), '10')
  assert.equal(last().init.headers['X-API-Key'], KEY)
  assert.equal(rows[0].era, 'historical')
})

await t('state + group is filtered on the server', async () => {
  await getResults({ state: 'il', analyteGroup: 'pfas', apiKey: KEY })
  const u = new URL(last().url)
  assert.equal(u.pathname, '/api/v1/records/state/IL')
  assert.equal(u.searchParams.get('analyte_group'), 'pfas')
})

await t('address sends the radius', async () => {
  await getResults({ address: '121 N LaSalle St, Chicago, IL', radiusMiles: 5, apiKey: KEY })
  const u = new URL(last().url)
  assert.equal(u.pathname, '/api/v1/records/address')
  assert.equal(u.searchParams.get('radius_miles'), '5')
})

await t('addedSince and addedUntil are sent as dates', async () => {
  await getResults({ state: 'ga', addedSince: '2026-12-01', addedUntil: new Date(2026, 11, 10), apiKey: KEY })
  let u = new URL(last().url)
  assert.equal(u.searchParams.get('added_since'), '2026-12-01')
  assert.equal(u.searchParams.get('added_until'), '2026-12-10')
  await getResults({ pwsid: 'GA1230087', addedSince: '2026-12-03T09:30:00Z', apiKey: KEY })
  u = new URL(last().url)
  assert.equal(u.searchParams.get('added_since'), '2026-12-03')
  assert.equal(u.searchParams.get('added_until'), null)
})

await t('every feed takes addedSince, and next() keeps it', async () => {
  for (const name of ['getLead', 'getPfas', 'getColiform', 'getNitrate', 'getDbps',
                      'getArsenic', 'getManganese', 'getVocs']) {
    await sdk[name]({ limit: 5, addedSince: '2026-12-01', apiKey: KEY })
    assert.equal(new URL(last().url).searchParams.get('added_since'), '2026-12-01', name)
  }
  next = () => json(200, { records: [{ pwsid: 'GA1' }], pagination: { has_more: true, next_cursor: 'abc' } })
  const page = await getLead({ limit: 1, addedSince: '2026-12-01', apiKey: KEY })
  next = () => json(200, { records: [] })
  await page.next()
  const u = new URL(last().url)
  assert.equal(u.searchParams.get('added_since'), '2026-12-01')
  assert.equal(u.searchParams.get('cursor'), 'abc')
})

await t('a bad addedSince is refused before any request', async () => {
  const before = sent.length
  for (const bad of ['12/01/2026', 'yesterday', '2026-13-01', '2026-02-30', new Date('nope')]) {
    await assert.rejects(getResults({ state: 'GA', addedSince: bad, apiKey: KEY }), MurielValidationError)
  }
  await assert.rejects(getLead({ addedUntil: 'soon', apiKey: KEY }), MurielValidationError)
  assert.equal(sent.length, before)
})

await t('bad arguments are refused before any request', async () => {
  const before = sent.length
  await assert.rejects(getResults({ apiKey: KEY }), MurielValidationError)
  await assert.rejects(getResults({ pwsid: 'IL0316000', era: 'old', apiKey: KEY }), MurielValidationError)
  await assert.rejects(getResults({ state: 'IL', analyteGroup: 'nope', apiKey: KEY }), MurielValidationError)
  await assert.rejects(getViolations({ apiKey: KEY }), MurielValidationError)
  assert.equal(sent.length, before)
})

await t('contaminant feeds', async () => {
  await getLead({ limit: 5, detectionsOnly: true, era: 'all', apiKey: KEY })
  const u = new URL(last().url)
  assert.equal(u.pathname, '/api/v1/records/lead')
  assert.equal(u.searchParams.get('detections_only'), 'true')
  assert.equal(u.searchParams.get('era'), 'all')
})

await t('systems and facilities', async () => {
  next = () => json(200, { records: [{ pwsid: 'DE0000001', pws_name: 'X', results_held: 3 }] })
  const sys = await getSystems({ state: 'de', apiKey: KEY })
  assert.equal(new URL(last().url).pathname, '/api/v1/systems/DE')
  assert.equal(sys[0].pws_name, 'X')
  next = () => json(200, { state: 'IL', facility_count: 0, facilities: [], note: 'none' })
  const f = await getStateFacilities({ state: 'IL', apiKey: KEY })
  assert.equal(new URL(last().url).pathname, '/api/v1/geocoding/facilities/state/IL')
  assert.equal(f.note, 'none')
})

await t('getSystems limit: null pages through the whole state', async () => {
  const total = 25003
  const before = sent.length
  next = () => {
    const u = new URL(last().url)
    const lo = Number(u.searchParams.get('offset')), n = Number(u.searchParams.get('limit'))
    const recs = Array.from({ length: Math.max(0, Math.min(n, total - lo)) }, (_, i) => ({ pwsid: `IL${lo + i}` }))
    return json(200, { records: recs, total_systems: total, has_more: lo + recs.length < total })
  }
  const all = await getSystems({ state: 'IL', limit: null, apiKey: KEY })
  assert.equal(all.length, total)
  assert.equal(new Set(all.map(s => s.pwsid)).size, total)
  assert.deepEqual(sent.slice(before).map(s => new URL(s.url).searchParams.get('offset')), ['0', '20000'])
  const page = await getSystems({ state: 'IL', limit: 5, offset: 10, apiKey: KEY })
  assert.equal(new URL(last().url).searchParams.get('offset'), '10')
  assert.equal(page[0].pwsid, 'IL10')
})

await t('every error status throws its own error, with the server message', async () => {
  const cases = [[400, MurielValidationError], [401, MurielAuthenticationError],
    [404, MurielNotFoundError], [422, MurielValidationError], [429, MurielRateLimitError],
    [500, MurielServerError], [501, MurielServerError], [418, MurielAPIError]]
  for (const [status, Err] of cases) {
    next = () => json(status, { detail: `server says ${status}` })
    const err = await getResults({ pwsid: 'IL0316000', apiKey: KEY }).catch((e) => e)
    assert.equal(err.constructor, Err, `${status}: got ${err.constructor.name}`)
    assert.equal(err.statusCode, status)
    assert.match(err.message, /server says/)
  }
  next = () => json(422, { detail: [{ msg: 'limit too big' }] })
  const e = await getResults({ pwsid: 'IL0316000', apiKey: KEY }).catch((x) => x)
  assert.match(e.message, /limit too big/)
})

await t('out of credits: a plain error that says how to buy more', async () => {
  next = () => json(402, { detail: { error: 'out_of_credits', message: 'You are out of credits.',
                                     balance: 0, contact: 'info@murielai.io' } })
  const err = await new Agent({ apiKey: KEY }).query('x').catch((e) => e)
  assert.ok(err instanceof MurielCreditsError)
  assert.match(err.message, /^Out of Muriel API credits \(balance: 0\)\./)
  assert.match(err.message, /nothing was charged/)
  assert.match(err.message, /info@murielai\.io/)
  assert.equal(err.balance, 0)
  assert.equal(err.serverMessage, 'You are out of credits.')
  assert.ok(err.buyUrl.startsWith('mailto:info@murielai.io'))
  next = () => json(402, { detail: 'Out of credits. REST API data requests cost 1 credit each (up to 10,000 records).' })
  const d = await getResults({ pwsid: 'IL0316000', apiKey: KEY }).catch((e) => e)
  assert.ok(d instanceof MurielCreditsError && d.balance === undefined)
  assert.match(d.serverMessage, /10,000 records/)
})

await t('redirects are not followed', async () => {
  next = () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/steal' } })
  const err = await getResults({ pwsid: 'IL0316000', apiKey: KEY }).catch((e) => e)
  assert.ok(err instanceof MurielAPIError)
  assert.match(err.message, /not followed/)
  assert.equal(last().init.redirect, 'manual')
})

await t('plain http is refused except for localhost', async () => {
  await assert.rejects(getResults({ pwsid: 'IL0316000', apiKey: KEY, baseUrl: 'http://api.murielai.io' }),
                       /https/)
  await getResults({ pwsid: 'IL0316000', apiKey: KEY, baseUrl: 'http://127.0.0.1:8080' })
  assert.ok(last().url.startsWith('http://127.0.0.1:8080/'))
})

await t('the environment supplies the key and base URL', async () => {
  const old = { k: process.env.MURIEL_API_KEY, b: process.env.MURIEL_BASE_URL }
  process.env.MURIEL_API_KEY = KEY
  process.env.MURIEL_BASE_URL = 'http://localhost:8000'
  try {
    await getResults({ pwsid: 'DE0000001' })
    assert.ok(last().url.startsWith('http://localhost:8000/api/v1/records/system/'))
    assert.equal(last().init.headers['X-API-Key'], KEY)
  } finally {
    if (old.k === undefined) delete process.env.MURIEL_API_KEY; else process.env.MURIEL_API_KEY = old.k
    if (old.b === undefined) delete process.env.MURIEL_BASE_URL; else process.env.MURIEL_BASE_URL = old.b
  }
  delete process.env.MURIEL_API_KEY
  await assert.rejects(getResults({ pwsid: 'DE0000001' }), MurielAuthenticationError)
})

await t('the User-Agent carries the version', async () => {
  await getResults({ pwsid: 'IL0316000', apiKey: KEY })
  assert.equal(last().init.headers['User-Agent'], `muriel-js/${VERSION}`)
})

await t('VERSION matches package.json', async () => {
  const { readFile } = await import('node:fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, pkg.version)
})

await t('the ESM build loads too', async () => {
  if (process.env.MURIEL_SDK_DIST) return            // a tsc test build has no .mjs
  const esm = await import(pathToFileURL(path.join(dist, 'index.mjs')).href)
  assert.equal(typeof esm.query, 'function')
  assert.equal(typeof esm.getResults, 'function')
})

// ---- one request per call, and looping with page.next() / cursor ----------

const MAX = 10_000
// A fake offset-paged server (system, state, address routes).
function paged(total, cap) {
  return () => {
    const u = new URL(last().url)
    const off = Number(u.searchParams.get('offset') ?? 0), lim = Number(u.searchParams.get('limit'))
    assert.ok(lim <= MAX, 'the API rejects a limit over 10,000')
    const k = Math.max(0, Math.min(lim, total - off))
    const more = off + k < total
    const capped = cap !== undefined && more && off + lim >= cap
    return json(200, { records: Array.from({ length: k }, (_, i) => ({ i: off + i })), total_records: total,
                       pagination: { offset: off, has_more: more && !capped, offset_limit_reached: capped,
                                     max_offset: cap ?? 1_000_000 } })
  }
}
// A fake feed route paging with next_cursor (the position, as a string).
function cursorFeed(total, failOnceAt = null) {
  let failed = false
  return () => {
    const u = new URL(last().url)
    const at = Number(u.searchParams.get('cursor') ?? 0), lim = Number(u.searchParams.get('limit'))
    assert.ok(lim <= MAX, 'the API rejects a limit over 10,000')
    assert.equal(u.searchParams.get('offset'), null, 'a cursor route is never sent an offset')
    if (failOnceAt !== null && at === failOnceAt && !failed) {
      failed = true
      return json(429, { detail: 'Rate limit: 60 requests a minute per key.' })
    }
    const k = Math.max(0, Math.min(lim, total - at)), more = at + k < total
    return json(200, { records: Array.from({ length: k }, (_, j) => ({ i: at + j })),
      pagination: { has_more: more, next_cursor: more ? String(at + k) : null } })
  }
}
const param = (s, k) => new URL(s.url).searchParams.get(k)

await t('a feed is one request of at most 10,000', async () => {
  sent = []; next = cursorFeed(25_000)
  const page = await getLead({ apiKey: KEY })
  assert.equal(sent.length, 1); assert.equal(param(sent[0], 'limit'), '10000')
  assert.ok(Array.isArray(page)); assert.equal(page.length, MAX)
  assert.equal(page.hasMore, true); assert.equal(page.nextCursor, '10000')
})

await t('next() continues with the same filters, one request a page', async () => {
  sent = []; next = cursorFeed(25_000)
  let page = await getLead({ minConcentration: 0.015, apiKey: KEY })
  const rows = [...page]
  while (page.hasMore) { page = await page.next(); rows.push(...page) }
  assert.deepEqual(rows.map(r => r.i), Array.from({ length: 25_000 }, (_, i) => i))
  assert.deepEqual(sent.map(s => param(s, 'cursor')), [null, '10000', '20000'])
  assert.ok(sent.every(s => param(s, 'min_concentration') === '0.015'))
  assert.equal(page.nextCursor, null); assert.equal((await page.next()).length, 0)
})

await t('the cursor option does what next() does', async () => {
  sent = []; next = cursorFeed(25_000)
  const page = await getLead({ cursor: '20000', apiKey: KEY })
  assert.equal(param(sent[0], 'cursor'), '20000'); assert.equal(page.length, 5_000); assert.equal(page.hasMore, false)
})

await t('a limit over 10,000 is refused and says how to loop', async () => {
  sent = []
  await assert.rejects(getLead({ limit: 50_000, apiKey: KEY }), (e) => e instanceof MurielValidationError && /page\.next\(\)/.test(e.message))
  await assert.rejects(getResults({ pwsid: 'IL0316000', limit: 10_001, apiKey: KEY }), MurielValidationError)
  await assert.rejects(sdk.getLatest({ limit: 20_000, apiKey: KEY }), MurielValidationError)
  assert.equal(sent.length, 0)
})

await t('limit: null is one full page, with a warning', async () => {
  sent = []; next = cursorFeed(25_000)
  const warned = []; const warn = console.warn; console.warn = (m) => warned.push(String(m))
  let page
  try { page = await getLead({ limit: null, apiKey: KEY }) } finally { console.warn = warn }
  assert.equal(sent.length, 1); assert.equal(page.length, MAX); assert.equal(page.hasMore, true)
  assert.match(warned.join(' '), /no longer fetches every record/)
})

await t('limit left out is still the default (100)', async () => {
  sent = []; next = paged(2_500)
  const rows = await getResults({ pwsid: 'IL0316000', apiKey: KEY })
  assert.equal(rows.length, 100); assert.equal(sent.length, 1)
})

await t('a system pages by offset and knows its total', async () => {
  sent = []; next = paged(15_000)
  const first = await getResults({ pwsid: 'IL0316000', limit: MAX, apiKey: KEY })
  const second = await first.next()
  assert.equal(param(sent[0], 'offset'), null); assert.equal(param(sent[1], 'offset'), '10000')
  assert.equal(first.total, 15_000); assert.equal(first.nextCursor, 'offset:10000')
  assert.equal(second.length, 5_000); assert.equal(second[0].i, 10_000); assert.equal(second.hasMore, false)
})

await t('paging starts from the offset given', async () => {
  sent = []; next = paged(5_000)
  const first = await getResults({ pwsid: 'IL0316000', limit: 1_000, offset: 1_500, apiKey: KEY })
  const second = await first.next()
  assert.equal(first[0].i, 1_500); assert.equal(second[0].i, 2_500)
})

await t('a state query stops at the offset cap and says so', async () => {
  sent = []; next = paged(500_000, 100_000)
  const warned = []; const warn = console.warn; console.warn = (m) => warned.push(String(m))
  let page
  try {
    page = await getResults({ state: 'IL', analyte: 'Lead', limit: MAX, cursor: 'offset:90000', apiKey: KEY })
  } finally { console.warn = warn }
  assert.equal(page.length, MAX); assert.equal(page.hasMore, false)
  assert.match(warned.join(' '), /paging limit/)
})

await t('limit 0 is refused', async () => {
  await assert.rejects(getResults({ pwsid: 'IL0316000', limit: 0, apiKey: KEY }), MurielValidationError)
})

await t('a rate-limited request is retried, not lost', async () => {
  sent = []; next = cursorFeed(2_500, 0)
  const st = globalThis.setTimeout
  globalThis.setTimeout = (fn) => st(fn, 0)
  try {
    const page = await sdk.getPfas({ apiKey: KEY })
    assert.equal(page.length, 2_500); assert.equal(sent.length, 2)
  } finally { globalThis.setTimeout = st }
})

await t('an older server without a cursor gives one page', async () => {
  sent = []
  next = () => json(200, { records: Array.from({ length: 1000 }, (_, i) => ({ i })), pagination: null })
  const page = await getLead({ apiKey: KEY })
  assert.equal(page.length, 1000); assert.equal(sent.length, 1); assert.equal(page.hasMore, false)
})

await t('an analyte-group query follows the cursor', async () => {
  sent = []; next = cursorFeed(12_100)
  const first = await getResults({ analyteGroup: 'pfas', limit: MAX, apiKey: KEY })
  const second = await first.next()
  assert.equal(first.length, MAX); assert.equal(second.length, 2_100)
  assert.equal(new URL(last().url).pathname, '/api/v1/records/group/pfas')
  assert.equal(param(last(), 'cursor'), '10000')
})

await t('getLatest still returns the newest 100 by default', async () => {
  sent = []; next = () => json(200, { records: [] })
  const page = await sdk.getLatest({ apiKey: KEY })
  assert.equal(param(last(), 'limit'), '100'); assert.equal(sent.length, 1); assert.equal(page.hasMore, false)
})

await t('a feed limit of 0 is refused', async () => {
  await assert.rejects(getLead({ limit: 0, apiKey: KEY }), MurielValidationError)
})

await t('a rate-limit error says how long to wait', async () => {
  // Retries off for this one: it is about the error the last try raises.
  const tries = sdk.rateLimit.tries; sdk.rateLimit.tries = 1
  next = () => json(429, { detail: 'Rate limit: 60 requests a minute per key.' }, { 'retry-after': '20' })
  await assert.rejects(getResults({ pwsid: 'IL0316000', apiKey: KEY }),
    (e) => e instanceof MurielRateLimitError && e.retryAfter === 20 && e.statusCode === 429)
  next = () => json(429, { detail: 'Rate limit.' })
  await assert.rejects(getResults({ pwsid: 'IL0316000', apiKey: KEY }),
    (e) => e instanceof MurielRateLimitError && e.retryAfter === undefined)
  sdk.rateLimit.tries = tries
})

await t('getExceedances goes to its route with its filters, and next() keeps them', async () => {
  const hit = { pwsid: 'TX1010013', result_analyte_name: 'E. COLI',
    exceedance: { type: 'e_coli_positive', standard: 'Escherichia coli (E. coli)' } }
  next = () => json(200, { records: [hit], pagination: { has_more: true, next_cursor: 'c1' } })
  const page = await sdk.getExceedances({ state: 'tx', type: ['e_coli', 'MCL'], contaminant: 'E. coli',
    startDate: new Date(2026, 0, 1), addedSince: '2026-12-01', era: 'all', limit: 50, apiKey: KEY })
  const u = new URL(last().url)
  assert.equal(u.pathname, '/api/v1/records/exceedances')
  assert.equal(u.searchParams.get('state'), 'TX')
  assert.equal(u.searchParams.get('type'), 'e_coli,mcl')
  assert.equal(u.searchParams.get('contaminant'), 'E. coli')
  assert.equal(u.searchParams.get('start_date'), '2026-01-01')
  assert.equal(u.searchParams.get('added_since'), '2026-12-01')
  assert.equal(u.searchParams.get('era'), 'all')
  assert.equal(u.searchParams.get('limit'), '50')
  assert.equal(u.searchParams.get('sort'), 'recent')
  assert.equal(page[0].exceedance.type, 'e_coli_positive')
  assert.equal(page.hasMore, true)
  next = () => json(200, { records: [], pagination: { has_more: false, next_cursor: null } })
  await page.next()
  const v = new URL(last().url)
  assert.equal(v.searchParams.get('cursor'), 'c1')
  assert.equal(v.searchParams.get('type'), 'e_coli,mcl')
})

await t('getExceedances refuses a bad type, state, era or date without a request', async () => {
  for (const bad of [{ type: 'smcl' }, { state: 'Texas' }, { era: 'old' }, { startDate: '12/01/2026' }, { sort: 'none' }]) {
    const before = sent.length
    await assert.rejects(sdk.getExceedances({ apiKey: KEY, ...bad }),
      (e) => e instanceof MurielValidationError, JSON.stringify(bad))
    assert.equal(sent.length, before, JSON.stringify(bad))
  }
})

console.log(`${n} passed`)
