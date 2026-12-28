import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  formatClock,
  formatCount,
  formatDate,
  formatPercent,
  formatPrice,
  groupThousands,
  parseSpeed,
  showReturns,
} from './format.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

// The timezone of the computer the page is opened on, and how far it is behind UTC in December.
const VIEWERS = [
  { zone: 'Asia/Ho_Chi_Minh', minutesBehindUtc: -7 * 60 },
  { zone: 'Asia/Taipei', minutesBehindUtc: -8 * 60 },
  { zone: 'America/New_York', minutesBehindUtc: 5 * 60 },
  { zone: 'Pacific/Kiritimati', minutesBehindUtc: -14 * 60 }, // already the next day
]

describe.each(VIEWERS)('on a computer set to $zone', ({ zone, minutesBehindUtc }) => {
  /** Load the code again, because it may look at the timezone as early as that. */
  const open = async () => {
    vi.stubEnv('TZ', zone)
    // Without this check the test could pass just because the timezone never changed.
    expect(new Date('2026-12-23T00:00:00Z').getTimezoneOffset()).toBe(minutesBehindUtc)
    vi.resetModules()
    return import('./format.ts')
  }

  test('time1: 10:14:58 TST is 09:14:58 ICT', async () => {
    const { formatClock } = await open()
    // Taipei is UTC+8 and Ho Chi Minh City UTC+7, so ICT is one hour less: 10 - 1 = 9.
    expect(formatClock('2026-12-23T10:14:58+08:00', 'TST')).toBe('10:14:58')
    expect(formatClock('2026-12-23T10:14:58+08:00', 'ICT')).toBe('09:14:58')
  })

  test('time2: the session is 09:00-13:30 TST and 08:00-12:30 ICT', async () => {
    const { formatClock } = await open()
    expect(formatClock('2026-12-23T09:00:00+08:00', 'TST')).toBe('09:00:00')
    expect(formatClock('2026-12-23T09:00:00+08:00', 'ICT')).toBe('08:00:00')
    expect(formatClock('2026-12-23T13:30:00+08:00', 'TST')).toBe('13:30:00')
    expect(formatClock('2026-12-23T13:30:00+08:00', 'ICT')).toBe('12:30:00')
  })

  test('time3: the date is the trading day in Taipei', async () => {
    const { formatDate } = await open()
    // 09:00 in Taipei is still 22 December, 20:00, in New York.
    expect(formatDate('2026-12-23T09:00:00+08:00', 'en')).toBe('Wed, 23 Dec 2026')
    expect(formatDate('2026-12-23T09:00:00+08:00', 'vi')).toBe('Thứ Tư, 23/12/2026')
  })
})

test('time4: the offset in the text counts, whatever it is', () => {
  // 02:14:58 UTC + 8 hours = 10:14:58, + 7 hours = 09:14:58.
  expect(formatClock('2026-12-23T02:14:58+00:00', 'TST')).toBe('10:14:58')
  expect(formatClock('2026-12-23T02:14:58Z', 'ICT')).toBe('09:14:58')
})

test('time5: midnight is 00:00:00, not 24:00:00', () => {
  expect(formatClock('2026-12-23T00:00:00+08:00', 'TST')).toBe('00:00:00')
  expect(formatClock('2026-12-23T00:00:00+08:00', 'ICT')).toBe('23:00:00')
})

test('time6: before the first replay there is no time', () => {
  expect(formatClock(null, 'TST')).toBe('--:--:--')
  expect(formatClock(null, 'ICT')).toBe('--:--:--')
  expect(formatDate(null, 'en')).toBe('')
  expect(formatDate(null, 'vi')).toBe('')
})

test('count1: thousands are separated the English way', () => {
  expect(formatCount(2308)).toBe('2,308')
  expect(formatCount(8)).toBe('8')
  expect(formatCount(0)).toBe('0')
  expect(formatCount(1234567)).toBe('1,234,567')
})

test.each([
  ['60', 60],
  ['0.5', 0.5],
  ['.5', 0.5],
  ['100000', 100000], // the server has no upper limit
  [' 120 ', 120],
  ['120x', 120], // the other speeds are written this way on the page
])('speed1: %j is accepted', (text, speed) => {
  expect(parseSpeed(text)).toBe(speed)
})

test.each([
  '',
  ' ',
  '0',
  '0.0',
  '-60',
  'fast',
  '1,000', // 1000 in English, 1 in Vietnamese: better ask than guess
  '1.000', // the other way round, and at 1x the day takes 4.5 hours
  '12.500x',
  '1.000.000',
  '1e3',
  '0x10',
  'NaN',
  'Infinity',
  '9'.repeat(400), // too large for a number, JavaScript reads it as Infinity
  '60 60',
  'x',
  '.',
])('speed2: %j is refused before anything is sent', (text) => {
  expect(parseSpeed(text)).toBeNull()
})

test.each([
  [1060, '1,060'],
  [186.5, '186.5'],
  [48.05, '48.05'],
  [1234.5678, '1,234.5678'], // never rounded: the page shows what the server sends
])('price1: %d is written %s', (price, text) => {
  expect(formatPrice(price)).toBe(text)
})

test.each([
  [-1.5081, '-1.5081%'],
  [-0.463, '-0.4630%'], // always four decimals, so that the points stand below each other
  [0.37, '+0.3700%'],
  [12, '+12.0000%'],
  [0, '0.0000%'],
  [-0, '0.0000%'],
  [-1234.5, '-1,234.5000%'],
  [0.00001, '+0.00001%'], // more decimals than usual are not hidden
])('percent1: %d is written %s', (percent, text) => {
  expect(formatPercent(percent)).toBe(text)
})

// --- Large numbers inside of a sentence -------------------------------------

test.each([
  ['A signal worth 1582500 TWD.', 'A signal worth 1,582,500 TWD.'],
  ['It was worth 1582500.', 'It was worth 1,582,500.'], // the end of a sentence is no decimal point
  ['(12000 shares, 1674000 TWD)', '(12,000 shares, 1,674,000 TWD)'],
  ['a 10000-share print', 'a 10,000-share print'],
  ['bought at 1060 TWD, 9999 shares', 'bought at 1,060 TWD, 9,999 shares'], // from four digits on before a unit
  ['It traded 1500 shares at 1055 TWD.', 'It traded 1,500 shares at 1,055 TWD.'],
])('commas1: whole numbers from five digits on, before shares and TWD from four: %s', (text, expected) => {
  expect(groupThousands(text, [])).toBe(expected)
})

test.each([
  ['four digits without a unit', 'bought at 1060, 9999 prints, 1500-share lots, in 2026'],
  ['three digits', '500 shares at 999 TWD'],
  ['four digits with decimals or a zero in front', '1055.5 TWD, 0050 shares'],
  ['an id or a time before a unit', 'SPLIT-SELL-1081 shares, N1000 TWD, 09:1500 TWD, 2026-1223 shares'],
  ['another word that begins like a unit', '1500 shareholders, 1060 TWDs'],
  ['commas that are there already', '1,582,500 TWD'],
  ['decimals', 'worth 12345.67 TWD, a rate of 0.001425'],
  ['an alert id', '2330-20261223T091510-LARGE-BUY-133'],
  ['an alert id with a long line number', '2330-20261223T091510-LARGE-BUY-12345'],
  ['an alert id of a symbol with five digits', '91032-20261223T091510-SPLIT-SELL-1081'],
  ['a news id', 'N10000'],
  ['a time', '2026-12-23T09:15:10+08:00, 09:15:10 TST'],
  ['a stock code that begins with zero', '00878 and 006208'],
])('commas2: %s stays as it is', (_, text) => {
  expect(groupThousands(text, [])).toBe(text)
})

test('commas3: a stock code or a day can look like a number, so they are named', () => {
  const text = '910322 traded 910323 shares on 20261223'
  expect(groupThousands(text, ['910322', '20261223'])).toBe('910322 traded 910,323 shares on 20261223')
  // The same goes for a code of four digits, even before a unit.
  expect(groupThousands('2330 shares at 1060 TWD', ['2330'])).toBe('2330 shares at 1,060 TWD')
})

// --- The returns inside of a sentence ----------------------------------------

// The alert from 12:30:09. JSON has no -0.4630, so the server sends -0.463, and so writes the LLM.
const RETURNS = [-0.463, -1.0304]

test.each([
  ['Gross return was -0.463% and net return was -1.0304%.', 'Gross return was -0.4630% and net return was -1.0304%.'],
  ['The gross return was -0.463 percent.', 'The gross return was -0.4630%.'],
  ['a net return of -1.0304 percent, after costs', 'a net return of -1.0304%, after costs'],
  ['(-0.4630%)', '(-0.4630%)'],
])('returns1: a return of the alert has four decimals and a percent sign: %s', (text, expected) => {
  expect(showReturns(text, RETURNS)).toBe(expected)
})

test('returns2: a gain and a zero too, with the sign that the sentence has', () => {
  expect(showReturns('gross +0.37%, net 0 percent', [0.37, 0])).toBe('gross +0.3700%, net 0.0000%')
  expect(showReturns('gross 0.37%, net -12%', [0.37, -12])).toBe('gross 0.3700%, net -12.0000%')
})

test.each([
  ['a percentage of something else', 'Revenue rose 5 percent, or 12.5%.'],
  ['a rounded return, because more decimals would be made up', 'Net return was -1.03% or -0.46 percent.'],
  ['a number without its minus', 'The loss was 0.463%, or 1.0304 percent.'],
  ['a longer number that ends like a return', '1-0.463%, 1.-0.463%, 10-1.0304 percent'],
  ['a number that is no percentage', 'a rate of -0.463 and -1.0304 percentage points'],
  ['ids, times and stock codes', '2330-20261223T123009-SPLIT-BUY-1808 in 2330 at 12:30:09 TST'],
])('returns3: %s stays as it is', (_, text) => {
  expect(showReturns(text, RETURNS)).toBe(text)
})
