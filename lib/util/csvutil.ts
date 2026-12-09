// A cell a spreadsheet would run as a formula, also behind a leading tab or carriage return.
// Names and emails are user-controlled, so such a cell gets a leading quote, which spreadsheets
// show as text (OWASP CSV injection).
const FORMULA = /^[=+\-@\t\r]/
const QUOTED = /[",\r\n]/

function cell(value: unknown): string {
  if (value === null || typeof value === 'undefined') {
    return ''
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value !== 'string') {
    return String(value)
  }
  const text = FORMULA.test(value) ? `'${value}` : value
  return QUOTED.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function row(values: unknown[]): string {
  return values.map(cell).join(',') + '\r\n'
}

// RFC 4180: a header line, then one CRLF-terminated line per row
function toCsv(header: string[], rows: unknown[][]): string {
  return row(header) + rows.map(row).join('')
}

export default {toCsv}
