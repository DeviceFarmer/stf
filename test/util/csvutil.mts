import assert from 'node:assert/strict'

import csvutil from '../../lib/util/csvutil.js'

describe('csvutil', function() {
  it('writes a header row and CRLF-terminated rows', function() {
    assert.equal(csvutil.toCsv(['a', 'b'], [[1, 'x'], [2, 'y']]), 'a,b\r\n1,x\r\n2,y\r\n')
  })

  it('quotes per RFC 4180 and defuses spreadsheet formulas', function() {
    assert.equal(
      csvutil.toCsv(['name', 'note'], [['O"Brien, Jr.\nX', '=HYPERLINK(1)']])
    , 'name,note\r\n"O""Brien, Jr.\nX",\'=HYPERLINK(1)\r\n'
    )
    // The prefix comes first, so a defused cell that also needs quoting is quoted whole
    assert.equal(csvutil.toCsv(['c'], [['+1,2']]), 'c\r\n"\'+1,2"\r\n')
    assert.equal(csvutil.toCsv(['c'], [['-x'], ['@x'], ['a=b']]), 'c\r\n\'-x\r\n\'@x\r\na=b\r\n')
    // A leading tab or carriage return can hide a formula as well (OWASP)
    assert.equal(csvutil.toCsv(['c'], [['\t=1+1']]), 'c\r\n\'\t=1+1\r\n')
    assert.equal(csvutil.toCsv(['c'], [['\r=1+1']]), 'c\r\n"\'\r=1+1"\r\n')
  })

  it('renders empty values blank, dates as ISO and leaves numbers alone', function() {
    const date = new Date('2026-12-01T10:00:00.000Z')
    const missing = ({} as Record<string, unknown>).missing
    assert.equal(
      csvutil.toCsv(['a', 'b', 'c', 'd', 'e'], [[null, missing, date, -5, false]])
    , 'a,b,c,d,e\r\n,,2026-12-01T10:00:00.000Z,-5,false\r\n'
    )
  })
})
