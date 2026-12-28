// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { AlertTable } from './AlertTable.tsx'
import type { Alert } from './messages.ts'
import { FIRST, HOLDING, RAISED, SAMPLE_DAY, alertWith } from './testData.ts'
import { type Language, TEXTS } from './texts.ts'

/** The table as rows of cells. The two times of the first cell are separated by a space. */
function open(alerts: Alert[], language: Language = 'en') {
  const page = document.createElement('div')
  page.innerHTML = renderToStaticMarkup(
    <AlertTable alerts={alerts} selected={null} onSelect={() => {}} t={TEXTS[language]} />,
  )
  const cells = (row: Element) => [...row.children].map((cell) => cell.textContent)
  const [head, ...rows] = [...page.querySelectorAll('tr')].map(cells)
  return { head: head!, rows, page }
}

const HEAD = [
  'TST ICT', 'Symbol', 'Side', 'Signal', 'Shares', 'Position', 'Entry', 'Exit', 'Gross', 'Net', 'Report', 'Telegram',
]

test('table1: the seven alerts of the sample day', () => {
  // The returns are the ones the server sends, the tests of the engine calculate them by hand.
  // ICT is one hour behind TST: 09:15:10 - 1:00:00 = 08:15:10.
  const table = open(SAMPLE_DAY)
  expect(table.head).toEqual(HEAD)
  expect(table.rows).toEqual([
    ['09:15:10 08:15:10', '2330', 'BUY', 'Large print', '1,500', 'Closed', '1,060', '1,050', '-0.9434%', '-1.5081%', 'FALLBACK', 'Mock'],
    ['09:45:07 08:45:07', '2317', 'BUY', 'Split order', '9,000', 'Closed', '186.5', '185', '-0.8043%', '-1.3698%', 'FALLBACK', 'Mock'],
    ['10:20:00 09:20:00', '2330', 'SELL', 'Large print', '2,000', '–', '–', '–', '–', '–', 'FALLBACK', 'Mock'],
    ['11:05:18 10:05:18', '2317', 'SELL', 'Split order', '9,000', '–', '–', '–', '–', '–', 'FALLBACK', 'Mock'],
    ['11:40:00 10:40:00', '2317', 'BUY', 'Large print', '6,000', 'Closed', '189.5', '188.5', '-0.5277%', '-1.0948%', 'FALLBACK', 'Mock'],
    ['12:30:09 11:30:09', '2330', 'BUY', 'Split order', '1,500', 'Closed', '1,080', '1,075', '-0.4630%', '-1.0304%', 'FALLBACK', 'Mock'],
    ['13:25:00 12:25:00', '2330', 'BUY', 'Large print', '1,000', 'Closed', '1,085', '1,080', '-0.4608%', '-1.0283%', 'FALLBACK', 'Mock'],
  ])
})

test('table2: a trade without a result shows a dash instead of zero', () => {
  const [raised, holding] = open([RAISED, HOLDING]).rows
  // Trade, entry, exit, gross, net, report, Telegram
  expect(raised!.slice(5)).toEqual(['Waiting for entry', '–', '–', '–', '–', 'Waiting for exit', 'Mock'])
  expect(holding!.slice(5)).toEqual(['Open', '1,060', '–', '–', '–', 'Waiting for exit', 'Mock'])
})

test('table3: an alert that is no BUY has dashes, and a hidden note that says why', () => {
  const nothing = { status: 'NOT_SIMULATED', entry_price: null, exit_price: null }
  const none = { gross_return_pct: null, net_return_pct: null }
  const { rows, page } = open([
    alertWith({ side: 'SELL_AGGRESSIVE' }, { ...nothing, ...none }),
    alertWith({ side: 'UNKNOWN' }, { ...nothing, ...none }),
    alertWith({}, { ...nothing, ...none, status: 'NO_ENTRY' }),
  ])
  expect(rows.map((row) => [row[2], ...row.slice(5, 10)])).toEqual([
    ['SELL', '–', '–', '–', '–', '–'],
    ['UNKNOWN', '–', '–', '–', '–', '–'],
    ['BUY', 'No entry', '–', '–', '–', '–'], // raised so late that no tick was left to buy at
  ])
  const notes = [...page.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('[aria-description]')].map((note) => note.getAttribute('aria-description')),
  )
  const five = Array(5).fill('Long-only simulation')
  expect(notes).toEqual([five, five, []])
  // Five notes that say the same are one stop for the Tab key, not five.
  expect(page.querySelectorAll('tbody tr:first-child [tabindex="0"]')).toHaveLength(1)
})

test('table4: gains and losses differ by their sign, not only by color', () => {
  const { rows } = open([
    alertWith({}, { gross_return_pct: 0.9434, net_return_pct: 0.37 }),
    alertWith({}, { gross_return_pct: 0.25, net_return_pct: -0.3209 }),
    alertWith({}, { gross_return_pct: 0, net_return_pct: -0.5686 }),
  ])
  expect(rows.map((row) => row.slice(8, 10))).toEqual([
    ['+0.9434%', '+0.3700%'],
    ['+0.2500%', '-0.3209%'],
    ['0.0000%', '-0.5686%'],
  ])
})

test('table5: the page shows the numbers of the server and calculates none', () => {
  // Buying at 100 and selling at 200 is +100%. The page must not know better.
  const { rows } = open([
    alertWith({}, { entry_price: 100, exit_price: 200, gross_return_pct: -1.5, net_return_pct: 3 }),
  ])
  expect(rows[0]!.slice(6, 10)).toEqual(['100', '200', '-1.5000%', '+3.0000%'])
})

test('table6: the report column says how far the report is', () => {
  const states = [
    ['WAITING_TRADE', null, 'Waiting for exit', 'Chờ đóng vị thế'],
    ['WAITING_REPORT', null, 'Queued', 'Chờ đến lượt'],
    ['GENERATING', null, 'Writing', 'Đang viết'],
    ['FAILED', null, 'Failed', 'Bị lỗi'],
    ['NO_REPORT', null, 'No report', 'Không có báo cáo'],
    ['DONE', 'VERIFIED', 'VERIFIED', 'VERIFIED'],
    ['DONE', 'FALLBACK', 'FALLBACK', 'FALLBACK'],
  ] as const
  const alerts = states.map(([report_status, verification_status]) =>
    alertWith({ report_status, verification_status }),
  )
  expect(open(alerts).rows.map((row) => row.at(-2))).toEqual(states.map((state) => state[2]))
  expect(open(alerts, 'vi').rows.map((row) => row.at(-2))).toEqual(states.map((state) => state[3]))
})

test('table7: in Vietnamese the words change, the codes and numbers do not', () => {
  const table = open([...SAMPLE_DAY.slice(1, 3), RAISED, HOLDING], 'vi')
  expect(table.head).toEqual([
    'TST ICT', 'Mã', 'Chiều', 'Tín hiệu', 'Khối lượng', 'Vị thế', 'Giá vào', 'Giá ra', 'Gross', 'Net', 'Báo cáo', 'Telegram',
  ])
  expect(table.rows).toEqual([
    ['09:45:07 08:45:07', '2317', 'BUY', 'Lệnh chia nhỏ', '9,000', 'Đã đóng', '186.5', '185', '-0.8043%', '-1.3698%', 'FALLBACK', 'Giả lập'],
    ['10:20:00 09:20:00', '2330', 'SELL', 'Lệnh lớn', '2,000', '–', '–', '–', '–', '–', 'FALLBACK', 'Giả lập'],
    ['09:15:10 08:15:10', '2330', 'BUY', 'Lệnh lớn', '1,500', 'Chờ vào lệnh', '–', '–', '–', '–', 'Chờ đóng vị thế', 'Giả lập'],
    ['09:15:10 08:15:10', '2330', 'BUY', 'Lệnh lớn', '1,500', 'Đang mở', '1,060', '–', '–', '–', 'Chờ đóng vị thế', 'Giả lập'],
  ])
})

test('table14: the cells that may take two lines are those of the signal and the position', () => {
  const { page } = open([RAISED, SAMPLE_DAY[2]!]) // one that waits for its entry, one without a trade
  const cells = [...page.querySelectorAll('td:is(.signal, .position)')].map((cell) => cell.textContent)
  expect(cells).toEqual(['Large print', 'Waiting for entry', 'Large print', '–'])
})

test('table8: every row can be opened with the keyboard and says which one it is', () => {
  const { page } = open(SAMPLE_DAY.slice(0, 1))
  const button = page.querySelector('td button')!
  expect(button.getAttribute('aria-label')).toBe('Report of 2330 BUY 09:15:10 TST: FALLBACK')
  expect(button.getAttribute('aria-pressed')).toBe('false')
})

test('table9: text of the server is shown as text, never run as HTML', () => {
  const { rows, page } = open([alertWith({ symbol: '<img src=x onerror=alert(1)>' })])
  expect(rows[0]![1]).toBe('<img src=x onerror=alert(1)>')
  expect(page.querySelector('img')).toBeNull()
})

test('table10: the last column says how far the Telegram message is', () => {
  const states = [
    ['PENDING', null, 'Waiting', 'Đang chờ'],
    ['SENT', null, 'Sent', 'Đã gửi'],
    ['MOCK', null, 'Mock', 'Giả lập'],
    ['FAILED', 'WRONG_TOKEN', 'Failed', 'Gửi lỗi'],
  ] as const
  const alerts = states.map(([delivery_status, delivery_error]) =>
    alertWith({ delivery_status, delivery_error }),
  )
  const { rows, page } = open(alerts)
  expect(rows.map((row) => row.at(-1))).toEqual(states.map((state) => state[2]))
  expect(open(alerts, 'vi').rows.map((row) => row.at(-1))).toEqual(states.map((state) => state[3]))
  // The reason is a sentence and too long for a column. It is a hidden note here, and stands
  // in the panel next to the table (telegram1).
  const notes = [...page.querySelectorAll('td:last-child')].map((cell) =>
    cell.querySelector('[aria-description]')?.getAttribute('aria-description'),
  )
  expect(notes.slice(0, 3)).toEqual([undefined, undefined, undefined])
  expect(notes[3]).toContain('Check TELEGRAM_BOT_TOKEN')
})

const notesOf = (alerts: Alert[], language: Language = 'en') =>
  [...open(alerts, language).page.querySelectorAll('th [aria-description]')].map((note) => [
    note.textContent,
    note.getAttribute('aria-description'),
  ])

test('table11: hidden notes say what the two kinds of signals, gross and net are', () => {
  const notes = (language: Language) => notesOf(SAMPLE_DAY, language)
  expect(notes('en')).toEqual([
    [
      'Signal',
      'Large print: a single executed trade worth at least 1,000,000 TWD. Split order: at least 3 executed' +
        ' trades on the same side within 10 seconds, worth at least 1,500,000 TWD in total.',
    ],
    ['Gross', 'Gross return: price change only, before costs'],
    ['Net', 'Net return: after commission, tax and slippage'],
  ])
  expect(notes('vi')).toEqual([
    [
      'Tín hiệu',
      'Lệnh lớn: một lệnh khớp trị giá từ 1,000,000 TWD. Lệnh chia nhỏ: ít nhất 3 lệnh khớp trong vòng' +
        ' 10 giây, cùng chiều, tổng trị giá từ 1,500,000 TWD.',
    ],
    ['Gross', 'Tỷ suất sinh lời gộp: chỉ tính chênh lệch giá, chưa trừ chi phí'],
    ['Net', 'Tỷ suất sinh lời ròng: đã trừ phí giao dịch, thuế và trượt giá'],
  ])
})

test('table12: the numbers in the note are the settings that the alerts were raised with', () => {
  const params = { notional_threshold_twd: 2500000, split_window_sec: 7.5, split_min_prints: 4, split_total_twd: 800000 }
  expect(notesOf([alertWith({ params })])[0]![1]).toBe(
    'Large print: a single executed trade worth at least 2,500,000 TWD. Split order: at least 4 executed' +
      ' trades on the same side within 7.5 seconds, worth at least 800,000 TWD in total.',
  )
})

test.each([
  ['there is no alert yet', []],
  ['an alert brings no settings', [alertWith({ params: undefined })]],
  ['a setting is missing', [alertWith({ params: { notional_threshold_twd: 1000000 } })]],
  ['a setting is no number', [alertWith({ params: { ...FIRST.params, split_min_prints: '3' } })]],
])('table13: without the settings the note has no numbers: %s', (_, alerts) => {
  expect(notesOf(alerts)[0]).toEqual([
    'Signal',
    'Large print: one large trade. Split order: several quick trades, same side.',
  ])
  expect(notesOf(alerts, 'vi')[0]).toEqual([
    'Tín hiệu',
    'Lệnh lớn: một lệnh giá trị lớn. Lệnh chia nhỏ: vài lệnh sát nhau, cùng chiều.',
  ])
})
