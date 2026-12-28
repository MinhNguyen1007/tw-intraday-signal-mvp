// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Alert, Report } from './messages.ts'
import { ReportPanel } from './ReportPanel.tsx'
import { FIRST, HOLDING, RAISED, SAMPLE_DAY, SOLD, alertWith, answerFor } from './testData.ts'
import type { Language } from './texts.ts'

// How a report reads: its head, the trade in four figures, and where every sentence comes from.
// When it is loaded and what happens around it is tested in App.test.tsx.

let root: Root
let scrolled: Element[]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  scrolled = []
  Element.prototype.scrollIntoView = function () {
    scrolled.push(this)
  }
  vi.spyOn(console, 'error')
})
afterEach(async () => {
  await act(() => root.unmount())
  expect(console.error).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const reportWith = (changes: object = {}): Report => {
  const answer = answerFor(FIRST.alert_id, changes)
  return { ...answer.report, news: answer.news } as Report
}

function show(alert: Alert, report: Report | 'LOADING' = reportWith(), language: Language = 'en') {
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  return act(() =>
    root.render(<ReportPanel {...{ alert, report, language }} onTryAgain={() => {}} hidden={false} />),
  )
}
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const words = (element: Element) => {
  const pieces = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const found: string[] = []
  while (pieces.nextNode()) found.push(pieces.currentNode.textContent!)
  return found.join(' ').replace(/\s+/g, ' ').trim()
}
const tiles = () => all('.report .tiles > div').map(words)

test('head1: what it is about, when, whether it was checked, and that it is no advice', async () => {
  await show(FIRST)
  const head = words(find('.report-head'))
  expect(head).toContain('2330 BUY Large print')
  expect(head).toContain('09:15:10 TST (08:15:10 ICT)')
  expect(head).toContain('VERIFIED')
  expect(head).toContain('Internal simulated research note, not trading advice.')
})

test('head2: the kind of the signal explains itself, with the settings of this very alert', async () => {
  const params = { ...FIRST.params, notional_threshold_twd: 2500000 }
  const kind = () => find('.subject [aria-description]')
  await show(alertWith({ params }))
  expect(kind().textContent).toBe('Large print')
  expect(kind().getAttribute('aria-description')).toMatch(
    /^Large print: a single executed trade worth at least 2,500,000 TWD\. Split order: at least 3 executed trades on the same side within 10 seconds,/,
  )
  await act(() => root.unmount())
  await show(SAMPLE_DAY[1]!, reportWith(), 'vi')
  expect(kind().textContent).toBe('Lệnh chia nhỏ')
  expect(kind().getAttribute('aria-description')).toMatch(/^Lệnh lớn: một lệnh khớp trị giá từ 1,000,000 TWD\. Lệnh chia nhỏ: /)
  await act(() => root.unmount())
  await show(alertWith({ params: undefined }))
  expect(kind().getAttribute('aria-description')).toBe(
    'Large print: one large trade. Split order: several quick trades, same side.',
  )
})

test('trade1: the simulated trade in four figures, as Module 1 has sent them', async () => {
  await show(FIRST)
  expect(tiles()).toEqual(['Entry 1,060 09:15:12 TST', 'Exit 1,050 09:30:22 TST', 'Gross return -0.9434%', 'Net return -1.5081%'])
})

test('trade2: a trade that is still open has no result yet', async () => {
  await show(HOLDING)
  expect(tiles()).toEqual(['Entry 1,060 09:15:12 TST', 'Exit Open', 'Gross return –', 'Net return –'])
})

test.each([
  ['a sell alert', SAMPLE_DAY[2]!, 'No trade: long-only simulation', 'Không giao dịch: chỉ mô phỏng lệnh mua'],
  ['an alert that waits for its price', RAISED, 'Waiting for entry', 'Chờ vào lệnh'],
  ['an alert without a price after it', alertWith({}, { ...RAISED.simulation, status: 'NO_ENTRY' }), 'No entry', 'Không vào được lệnh'],
])('trade3: %s has a state instead of figures', async (_, alert, english, vietnamese) => {
  await show(alert)
  expect(tiles()).toEqual([])
  expect(find('.no-trade').textContent).toBe(english)
  await act(() => root.unmount())
  await show(alert, reportWith(), 'vi')
  expect(find('.no-trade').textContent).toBe(vietnamese)
})

test('trade4: the figures do not wait for the report', async () => {
  await show(SOLD, 'LOADING')
  expect(tiles()).toHaveLength(4)
})

// --- Sources ----------------------------------------------------------------

test('cite1: every sentence has its sources as short labels', async () => {
  const claims = [
    { text: 'One.', citations: [FIRST.alert_id] },
    { text: 'Two.', citations: ['N02', FIRST.alert_id] },
  ]
  await show(FIRST, reportWith({ claims }))
  const labels = all('.claims li').map((claim) => [...claim.querySelectorAll('button')].map((each) => each.textContent))
  expect(labels).toEqual([['Alert'], ['N02', 'Alert']])
  expect(find('.claims').textContent).not.toContain(FIRST.alert_id)
})

test('cite5: in Vietnamese the alert has its Vietnamese name there too', async () => {
  await show(FIRST, reportWith(), 'vi')
  expect(all('.claims button').map((each) => each.textContent)).toEqual(['Cảnh báo', 'N02'])
  expect(words(find('.source-list'))).toContain(`Cảnh báo ${FIRST.alert_id}`)
})

test('cite2: at the end stand the full ids, and title and time of the news', async () => {
  await show(FIRST)
  const list = words(find('.source-list'))
  expect(list).toMatch(/^Sources Alert 2330-20261223T091510-LARGE-BUY-133 N02 \[Mock\] Institutional desk/)
  expect(list).toContain('09:10:00 TST (08:10:00 ICT)')
})

test('cite3: a click on a label goes to that source', async () => {
  await show(FIRST)
  const [alert, news] = all('.claims button')
  await act(() => news!.click())
  expect(document.activeElement!.textContent).toContain('N02')
  expect(scrolled.at(-1)).toBe(document.activeElement)
  await act(() => alert!.click())
  expect(document.activeElement!.textContent).toContain(FIRST.alert_id)
  expect(scrolled.at(-1)).toBe(document.activeElement)
})

test('cite4: the alert is a source of the report even if no sentence names it', async () => {
  await show(FIRST, reportWith({ claims: [{ text: 'News.', citations: ['N02'] }] }))
  expect(find('.source-list').textContent).toContain(FIRST.alert_id)
})

// --- Large numbers ----------------------------------------------------------

test('commas4: they are only added to what is shown, and never inside of an id', async () => {
  const text = `The signal ${FIRST.alert_id} covered 15000 shares of 2330 worth 1582500 TWD at 09:15:10 TST.`
  const report = reportWith({ claims: [{ text, citations: [FIRST.alert_id] }] })
  await show(FIRST, report)
  expect(find('.claims p').textContent).toBe(
    `The signal ${FIRST.alert_id} covered 15,000 shares of 2330 worth 1,582,500 TWD at 09:15:10 TST.`,
  )
  expect(find('.source-list').textContent).toContain(FIRST.alert_id)
  expect(report.claims[0]!.text).toBe(text) // the report itself is what the server has checked
})

test('commas6: a report reads with commas, percent signs and four decimals, and is not changed itself', async () => {
  const alert = SAMPLE_DAY[5]! // 12:30:09, gross -0.463, net -1.0304
  const texts = [
    `The signal ${alert.alert_id} covered 1500 shares of 2330 at 1080 TWD at 12:30:09 TST.`,
    'The gross return was -0.463 percent and the net return was -1.0304%.',
  ]
  const report = reportWith({ claims: texts.map((text) => ({ text, citations: [alert.alert_id] })) })
  await show(alert, report)
  expect(all('.claims li > p:first-child').map(words)).toEqual([
    `The signal ${alert.alert_id} covered 1,500 shares of 2330 at 1,080 TWD at 12:30:09 TST.`,
    'The gross return was -0.4630% and the net return was -1.0304%.',
  ])
  expect(report.claims.map((claim) => claim.text)).toEqual(texts)
})

test('commas7: a percentage of the news stays, even if it is the same number as a return', async () => {
  const claims = [
    { text: 'Demand for 2330 fell by -0.9434 percent, orders by 5 percent.', citations: ['N02'] },
    { text: 'Gross return was -0.9434 percent.', citations: [FIRST.alert_id] },
  ]
  const news = [{ id: 'N02', timestamp_tst: '2026-12-23T09:10:00+08:00', headline: '[Mock] 1500 shares, -0.9434 percent' }]
  await show(FIRST, { ...reportWith({ claims }), news } as Report)
  expect(all('.claims li > p:first-child').map(words)).toEqual([
    'Demand for 2330 fell by -0.9434 percent, orders by 5 percent.',
    'Gross return was -0.9434%.',
  ])
  expect(words(find('.source-list'))).toContain('[Mock] 1500 shares, -0.9434 percent')
})

test('commas5: a stock code with six digits is no number', async () => {
  const alert = alertWith({ symbol: '910322' })
  await show(alert, reportWith({ claims: [{ text: 'A print of 910322 worth 1582500 TWD.', citations: ['N02'] }] }))
  expect(find('.claims p').textContent).toBe('A print of 910322 worth 1,582,500 TWD.')
})
