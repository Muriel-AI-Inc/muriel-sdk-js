import { MurielValidationError } from './errors.js'

/**
 * A date_added filter as the API wants it: 'YYYY-MM-DD'. Accepts that string
 * (a longer ISO timestamp is cut to its date) or a Date, read in local time so
 * `new Date()` means today where the code runs. undefined/null/'' pass through.
 */
export function addedParam(value: string | Date | null | undefined, name: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new MurielValidationError(`${name} is an invalid Date.`)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
  }
  const text = String(value).trim().slice(0, 10)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const check = new Date(Date.UTC(y, mo - 1, d))
    if (check.getUTCFullYear() === y && check.getUTCMonth() === mo - 1 && check.getUTCDate() === d) {
      return text
    }
  }
  throw new MurielValidationError(`${name} must be a date (YYYY-MM-DD), got ${JSON.stringify(value)}.`)
}

/** added_since / added_until query parameters, validated. */
export function addedParams(
  addedSince: string | Date | null | undefined,
  addedUntil: string | Date | null | undefined,
): Record<string, string> {
  const since = addedParam(addedSince, 'addedSince')
  const until = addedParam(addedUntil, 'addedUntil')
  return { ...(since && { added_since: since }), ...(until && { added_until: until }) }
}
