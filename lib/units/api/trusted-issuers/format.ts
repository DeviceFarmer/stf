// Makes values safe and readable for the log: safe() for every value that comes from a token, an
// issuer response or a header, and small functions for times.

// Longest value (in characters, quotes included) written to the log.
export const MAX_LOGGED_LENGTH = 200

// Characters that safe() escapes, by Unicode general category (\p{...} needs the u flag):
// - Cc, control characters: U+0000-001F (newline, carriage return, ESC, which starts
//   terminal escape sequences), U+007F and U+0080-009F (including U+0085, next line);
// - Cf, invisible format characters, such as U+202E (right-to-left override, which makes
//   text display in reverse), U+200B (zero-width space) and the U+E0000 tag characters;
// - Zl and Zp, U+2028 and U+2029 (line and paragraph separators), which some viewers show as
//   line breaks.
// A value containing these could otherwise forge extra log lines or hide what it says.
// JSON.stringify already escapes U+0000-001F, but not the rest. The u flag also makes
// characters above U+FFFF (such as the tag characters) match as one character, not as two
// halves of a surrogate pair; g replaces every match, not only the first.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

// Quotes a value from a token, an issuer response or a header for the log: control, format
// and line or paragraph separator characters are escaped, and the result is shortened.
export function safe(value: unknown): string {
  const quoted = JSON.stringify(String(value)).replace(UNSAFE, c => {
    const code = c.codePointAt(0)!.toString(16)
    return code.length > 4 ? `\\u{${code}}` : '\\u' + code.padStart(4, '0')
  })
  const chars = Array.from(quoted)
  return chars.length > MAX_LOGGED_LENGTH ?
    chars.slice(0, MAX_LOGGED_LENGTH - 2).join('') + '…"' :
    quoted
}

// "45s", "23m", "5h12m". Each unit is rounded down (toward 0), not to the nearest, so a shown
// age is never more than the real one. Ages are printed next to the time limits (the 1-hour
// grace period, the 24-hour key age): rounding to the nearest would show keys that are 59m40s
// old as "1h0m", as if they had been used past the limit. Messages that need the exact time
// also give it as a timestamp.
export function formatAge(ms: number) {
  const s = Math.floor(ms / 1000)
  if (s < 60) {
    return `${s}s`
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)}m`
  }
  return `${Math.floor(s / 3600)}h${Math.floor(s % 3600 / 60)}m`
}

export function formatTime(ms: number) {
  return new Date(ms).toISOString()
}

// Rounded up. Its main use is the Retry-After header, which HTTP allows only in whole seconds;
// rounding down would tell clients to retry before the wait is over, and get another 503. The
// log messages that use it give constants that are whole seconds anyway; only tests, with
// shorter timeouts, see rounding there.
export function wholeSeconds(ms: number) {
  return Math.ceil(ms / 1000)
}

// Formats identifying claims (already chosen by the verifier) as name="value" pairs.
export function formatClaims(claims: Record<string, string | number>) {
  return Object.entries(claims)
    .map(([name, value]) => `${name}=${typeof value === 'number' ? value : safe(value)}`)
    .join(' ')
}
