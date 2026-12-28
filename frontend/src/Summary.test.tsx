// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import type { ChartHandlers } from './chart.ts'
import { Feed } from './feed.ts'
import type { Scene } from './scene.ts'
import css from './style.css?raw'
import { MARKET, NO_SUMMARY, SAMPLE_DAY, SUMMARY, alertWith, answerFor } from './testData.ts'
import { TEXTS } from './texts.ts'

// The first tab: the whole day at a glance. It is open from the beginning.

const { chart } = vi.hoisted(() => ({ chart: {} as { scene: Scene; handlers: ChartHandlers } }))
vi.mock('./chart.ts', () => ({
  createPriceChart: (_: HTMLElement, handlers: ChartHandlers) => {
    chart.handlers = handlers
    return { show: (scene: Scene) => (chart.scene = scene), remove: () => {} }
  },
}))

let socket: EventTarget & { close: () => void }
let root: Root
let seq: number
let scrolled: string[]

const RUNNING = {
  status: 'RUNNING',
  speed: 60,
  session_time_tst: '2026-12-23T11:50:00+08:00',
  clean_ticks: 150,
  dirty_ticks: 2,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
}
const FINISHED = { ...RUNNING, status: 'FINISHED', session_time_tst: '2026-12-23T13:30:00+08:00' }
const IDLE = { ...RUNNING, status: 'IDLE', speed: null, session_time_tst: null, clean_ticks: 0, dirty_ticks: 0 }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'WebSocket',
    class extends EventTarget {
      constructor() {
        super()
        socket = this
      }
      close() {}
    },
  )
  seq = 10
  scrolled = []
  Element.prototype.scrollIntoView = function () {
    scrolled.push(this.className || this.tagName)
  }
  localStorage.clear()
  vi.spyOn(console, 'error')
})
afterEach(async () => {
  await act(() => root.unmount())
  expect(console.error).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(replay: object = FINISHED, alerts: object[] = SAMPLE_DAY, summary: object | null = SUMMARY) {
  vi.stubGlobal('fetch', async (url: string) => {
    const answer = url.endsWith('/report')
      ? answerFor(decodeURIComponent(url.split('/')[2]!))
      : url.startsWith('/market')
        ? { seq: 10, ...MARKET }
        : { seq: 10, replay, alerts, ...(summary && { summary }) }
    return new Response(JSON.stringify(answer))
  })
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(() => root.render(<App feed={new Feed({ market: true, summary: true })} />))
  await act(async () => socket.dispatchEvent(new Event('open')))
}
const send = (type: string, data: object, more: object = {}) =>
  act(async () => {
    const message = { seq: ++seq, type, data, ...more }
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
  })

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const words = (element: Element) => {
  const pieces = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const found: string[] = []
  while (pieces.nextNode()) found.push(pieces.currentNode.textContent!)
  return found.join(' ').replace(/\s+/g, ' ').trim()
}
const click = (element: HTMLElement) => act(async () => element.click())
const tab = () => find('[role="tab"][aria-selected="true"]').id.replace('-tab', '')
const bars = () => all('.bars li')
const tiles = () => all('#summary .tiles > div').map(words)
const sums = () => all('#summary .sums > div').map(words)

// --- What it says -----------------------------------------------------------

test('glance1: the sample day', async () => {
  await open()
  expect(find('.conclusion').textContent).toBe('All 5 simulated trades closed at a loss')
  expect(tiles()).toEqual([
    'Alerts 7 5 buy · 2 sell',
    'Profitable trades 0 / 5',
    'Average net return -1.2063%',
    'VERIFIED reports 0 / 7 AI not configured',
  ])
  expect(sums()).toEqual(['Average gross return -0.6398%', 'Average cost drag -0.5664%'])
})

test('glance2: before anything is sold there are dashes, because a zero would be a claim', async () => {
  await open(RUNNING, [], NO_SUMMARY)
  expect(find('.conclusion').textContent).toBe('No closed trades yet')
  expect(tiles()).toEqual(['Alerts 0', 'Profitable trades –', 'Average net return –', 'VERIFIED reports –'])
  expect(sums()).toEqual(['Average gross return –', 'Average cost drag –'])
  expect(bars()).toEqual([])
})

test('glance3: a server that sends no summary leaves dashes, and the page works', async () => {
  await open(FINISHED, SAMPLE_DAY, null)
  expect(tiles()).toEqual(['Alerts –', 'Profitable trades –', 'Average net return –', 'VERIFIED reports –'])
  expect(bars()).toHaveLength(5)
})

test('glance4: an alert whose side is not known is counted too', async () => {
  await open(RUNNING, [], { ...NO_SUMMARY, alerts: 4, buy_alerts: 1, sell_alerts: 1, unknown_alerts: 2 })
  expect(tiles()[0]).toBe('Alerts 4 1 buy · 1 sell · 2 unknown')
})

test('glance5: it follows the replay', async () => {
  await open(RUNNING, SAMPLE_DAY.slice(0, 1), { ...SUMMARY, alerts: 1, trades: 1, losses: 1 })
  expect(find('.conclusion').textContent).toBe('The only simulated trade so far closed at a loss')
  await send('alert', SAMPLE_DAY[1]!, { summary: { ...SUMMARY, alerts: 2, trades: 2, losses: 2 } })
  expect(find('.conclusion').textContent).toBe('Both simulated trades so far closed at a loss')
  expect(bars()).toHaveLength(2)
  await send('reset', RUNNING, { summary: NO_SUMMARY })
  expect(find('.conclusion').textContent).toBe('No closed trades yet')
  expect(bars()).toHaveLength(0)
})

test('glance6: how it is worked out, and what it cannot tell, stands in hidden notes', async () => {
  await open()
  const notes = () => all('#summary [aria-description]').map((each) => each.getAttribute('aria-description'))
  expect(notes()[0]).toMatch(/Simple average of closed trades, .*before rounding.*Small sample of simulated data, not a measure of strategy performance/)
  expect(find('#summary').textContent).not.toContain('strategy')
  await click(find('button[lang="vi"]'))
  expect(notes()[0]).toMatch(/Trung bình cộng các giao dịch đã đóng, .*trước khi làm tròn.*Ít giao dịch, dữ liệu mô phỏng: không dùng để đánh giá chiến lược/)
})

test('glance8: as long as nothing is sold, only the sentence says so, without a title over an empty list', async () => {
  const list = () => [...all('#summary h3'), find('#summary .newest')].map(words)
  const held = alertWith({ alert_id: 'HELD' }, { status: 'OPEN', exit_price: null, net_return_pct: null })
  await open(IDLE, [], NO_SUMMARY)
  expect(list()).toEqual([''])
  await click(find('button[lang="vi"]'))
  expect(list()).toEqual([''])
  await click(find('button[lang="en"]'))
  await send('alert', held, { summary: { ...NO_SUMMARY, alerts: 1, buy_alerts: 1 } })
  expect(list()).toEqual(['']) // one is bought, which is not a result
  await send('alert', SAMPLE_DAY[0]!, { summary: { ...NO_SUMMARY, alerts: 2, buy_alerts: 2, trades: 1, losses: 1 } })
  expect(list()).toEqual(['Net return by trade ( alert time , TST)', '09:15:10 2330 -1.5081%'])
})

test('glance7: in Vietnamese', async () => {
  await open()
  await click(find('button[lang="vi"]'))
  expect(find('#summary-tab').textContent!.trim()).toBe('Tổng kết')
  expect(find('.conclusion').textContent).toBe('Cả 5 giao dịch mô phỏng đều lỗ')
  expect(tiles()).toEqual([
    'Cảnh báo 7 5 mua · 2 bán',
    'Giao dịch có lãi 0 / 5',
    'Tỷ suất sinh lời ròng trung bình -1.2063%',
    'Báo cáo VERIFIED 0 / 7 Chưa cấu hình AI',
  ])
  expect(sums()).toEqual(['Tỷ suất sinh lời gộp trung bình -0.6398%', 'Ảnh hưởng của chi phí (trung bình) -0.5664%'])
})

test('glance9: the two averages below the bars explain themselves', async () => {
  const notes = () => all('#summary .sums [aria-description]').map((each) => [each.textContent, each.getAttribute('aria-description')])
  await open()
  expect(notes()).toEqual([
    ['Average gross return', 'Price change only, before costs'],
    [
      'Average cost drag',
      'Net return minus gross return: the effect of commission, tax and slippage. Calculated before rounding',
    ],
  ])
  await click(find('button[lang="vi"]'))
  expect(notes()).toEqual([
    ['Tỷ suất sinh lời gộp trung bình', 'Chỉ tính chênh lệch giá, chưa trừ chi phí'],
    [
      'Ảnh hưởng của chi phí (trung bình)',
      'Tỷ suất ròng trừ tỷ suất gộp: phần mất đi vì phí giao dịch, thuế và trượt giá. Tính trước khi làm tròn',
    ],
  ])
})

test('noai1: no report is VERIFIED because no AI is set up, and it says so in the words of the report', async () => {
  await open()
  for (const language of ['en', 'vi'] as const) {
    await click(find(`button[lang="${language}"]`))
    expect(tiles()[3]).toMatch(new RegExp(` 0 / 7 ${TEXTS[language].fallbackReasons.NO_PROVIDER}$`))
  }
})

test.each([
  ['an AI whose reports all failed the check', { reports_without_llm: 0 }, '0 / 7'],
  ['one failure among templates without AI', { reports_without_llm: 6 }, '0 / 7'],
  ['an AI that was set up later', { reports_without_llm: 3, verified_reports: 4 }, '4 / 7'],
  ['no report yet', { reports: 0, reports_without_llm: 0 }, '–'],
])('noai2: %s is not explained away', async (_, counts, shown) => {
  await open(FINISHED, SAMPLE_DAY, { ...SUMMARY, ...counts })
  expect(tiles()[3]).toBe(`VERIFIED reports ${shown}`)
})

test('noai3: it is there from the first report on, not only at the end', async () => {
  await open(RUNNING, [], NO_SUMMARY)
  await send('alert', SAMPLE_DAY[0]!, { summary: { ...NO_SUMMARY, alerts: 1, reports: 1, reports_without_llm: 1 } })
  expect(tiles()[3]).toBe('VERIFIED reports 0 / 1 AI not configured')
})

// --- Gains and losses have no color ----------------------------------------

/** Every rule of style.css with something red or green in it. */
function redOrGreen(): string[] {
  const rules = [...css.replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const variables = new Map([...css.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})/g)].map(([, name, hex]) => [name, hex!]))
  const isRedOrGreen = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number]
    const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)]
    if (most - least < 12) return false // a gray
    const part = 60 / (most - least)
    const hue = most === r ? (g - b) * part : most === g ? 120 + (b - r) * part : 240 + (r - g) * part
    return Math.abs(hue) < 15 || (hue > 80 && hue < 170)
  }
  return rules
    .filter(([, selector]) => !selector!.includes(':root'))
    .filter(([, , body]) => {
      const used = [...body!.matchAll(/var\((--[a-z-]+)\)/g)].map(([, name]) => variables.get(name!) ?? '')
      return [...used, ...(body!.match(/#[0-9a-f]{6}/g) ?? [])].filter(Boolean).some(isRedOrGreen)
    })
    .map(([, selector]) => selector!.trim())
}

test('neutral1: red and green are only for states, never for a gain or a loss', () => {
  expect(redOrGreen()).toEqual([
    ".connection[data-connection='LIVE']::before",
    ".status[data-status='FINISHED'] .name",
    ".status[data-status='FAILED'] .name",
    "fieldset input[aria-invalid='true']",
    '.problem',
    ".badge[data-verdict='VERIFIED']",
    "[data-delivery='SENT']",
    "[data-delivery='FAILED']",
    '.problem',
  ])
})

test('neutral2: every return has the dark color of the candles', () => {
  const rule = css.match(/([^{}]*)\{\s*color: var\(--candle\);\s*\}/)
  const selectors = rule![1]!.replace(/\/\*[^]*?\*\//g, '').split(',').map((each) => each.trim())
  expect(selectors).toEqual(['.alerts td.return', '.tiles .return', '.bars .number', '.sums dd'])
})

test('neutral3: the returns in the table, the summary and the report', async () => {
  await open(FINISHED, [alertWith({ alert_id: 'A' }, { gross_return_pct: 2, net_return_pct: 1.4 }), SAMPLE_DAY[0]!])
  await click(row(1))
  const shown = (selector: string) => all(selector).map((each) => each.textContent!.trim())
  expect(shown('.alerts td.return')).toEqual(['-0.9434%', '-1.5081%', '+2.0000%', '+1.4000%'])
  expect(shown('#summary .tiles .return')).toEqual(['-1.2063%'])
  expect(shown('#report .tiles .return')).toEqual(['+2.0000%', '+1.4000%'])
})

// --- A bar for every sold trade ---------------------------------------------

test('bars1: every sold trade with time, symbol and net, the newest on top', async () => {
  await open()
  // Two of the seven alerts are sell alerts, which are never traded.
  expect(bars().map(words)).toEqual([
    '13:25:00 2330 -1.0283%',
    '12:30:09 2330 -1.0304%',
    '11:40:00 2317 -1.0948%',
    '09:45:07 2317 -1.3698%',
    '09:15:10 2330 -1.5081%',
  ])
})

const shape = (row: HTMLElement) => {
  const { left, width } = row.querySelector<HTMLElement>('.bar')!.style
  return [Number.parseFloat(left), Number.parseFloat(width), Number.parseFloat(row.querySelector<HTMLElement>('.zero')!.style.left)]
}

test('bars2: a loss goes to the left of zero and a gain to the right', async () => {
  const trade = (alert_id: string, net_return_pct: number) => alertWith({ alert_id }, { net_return_pct })
  await open(FINISHED, [trade('A', -1), trade('B', 3), trade('C', 0)])
  // From -1 to 3 are 4 parts of 25%, and zero is after the first.
  const [even, gain, loss] = bars().map(shape)
  expect(loss).toEqual([0, 25, 25])
  expect(gain).toEqual([25, 75, 25])
  expect(even).toEqual([25, 0, 25])
  // The sign is written as well, so nobody needs the color.
  expect(bars().map((row) => words(row).split(' ').at(-1))).toEqual(['0.0000%', '+3.0000%', '-1.0000%'])
})

test('bars3: with losses only, zero is at the right edge and the largest loss is as wide as there is room', async () => {
  await open()
  expect(shape(bars().at(-1)!)).toEqual([0, 100, 100])
})

test('bars4: what is not sold yet has no bar', async () => {
  const held = alertWith({ alert_id: 'HELD' }, { status: 'OPEN', exit_price: null, net_return_pct: null })
  await open(RUNNING, [...SAMPLE_DAY.slice(0, 2), held])
  expect(bars()).toHaveLength(2)
})

/** Whether the panel with the tabs stands next to the table, or below it as on a phone. */
const layOut = (sideTop: number) =>
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, this.matches('.side') ? sideTop : 0, 400, 600)
  })

test('bars5: a click on a bar chooses its alert, like a click in the table', async () => {
  await open()
  layOut(0)
  await click(bars().at(-1)!.querySelector('button')!)
  expect(tab()).toBe('report')
  expect(find('.alerts tr.open').textContent).toContain('09:15:10')
  expect(chart.scene.alerts.filter((mark) => mark.open).map((mark) => mark.id)).toEqual([SAMPLE_DAY[0]!.alert_id])
  expect(find('.report').textContent).toContain('A desk noted steady early bids.')
  expect(scrolled).toEqual(['open']) // the row may be out of sight in its frame
  expect(document.activeElement).toBe(find('#report-tab')) // the bar is hidden now
  expect(bars().map((row) => row.querySelector('[aria-pressed="true"]') !== null)).toEqual([false, false, false, false, true])
})

test('bars6: on a phone the page goes to the report, not back to the table', async () => {
  await open()
  layOut(600)
  await click(bars().at(-1)!.querySelector('button')!)
  expect(scrolled).toEqual(['panel side'])
})

// --- Which tab is open ------------------------------------------------------

test('auto1: it is the first tab, and open before, during and after the replay', async () => {
  await open(IDLE, [], NO_SUMMARY)
  expect(all('[role="tab"]').map((each) => each.id)).toEqual(['summary-tab', 'news-tab', 'report-tab'])
  expect(tab()).toBe('summary')
  expect(find('#summary').hidden).toBe(false)
  expect(find('#news').hidden).toBe(true)
  await send('reset', RUNNING, { summary: NO_SUMMARY })
  expect(tab()).toBe('summary')
  await send('alert', SAMPLE_DAY[0]!, { summary: { ...NO_SUMMARY, alerts: 1, buy_alerts: 1 } })
  expect(tab()).toBe('summary')
  await send('replay', FINISHED)
  expect(tab()).toBe('summary')
})

const row = (nth: number) => all('.alerts tbody tr')[nth]!
test.each([
  ['an alert', 'report', () => click(row(0))],
  ['a bar', 'report', () => click(bars()[0]!.querySelector('button')!)],
  ['a mark of an alert on the chart', 'report', async () => {
    await act(async () => chart.handlers.onPick({ kind: 'alert', id: SAMPLE_DAY[0]!.alert_id }))
  }],
  ['news', 'news', async () => {
    await click(find('#news-tab')) // nobody can click news behind another tab
    await click(find('.stream li button'))
  }],
  ['a mark of news on the chart', 'news', async () => {
    await act(async () => chart.handlers.onPick({ kind: 'news', id: 'N02' }))
  }],
  ['the tab that is open already', 'summary', () => click(find('#summary-tab'))],
  ['another tab', 'news', () => click(find('#news-tab'))],
  ['the last tab', 'report', () => click(find('#report-tab'))],
  ['an arrow key in the tabs', 'news', async () => {
    await act(async () => {
      find('#summary-tab').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
  }],
])('auto2: after a click on %s the tab does not change by itself', async (_, stays, act) => {
  await open(RUNNING)
  await act()
  expect(tab()).toBe(stays)
  await send('replay', FINISHED)
  expect(tab()).toBe(stays)
})

test('auto3: a page that is opened after the end shows the summary', async () => {
  await open(FINISHED)
  expect(tab()).toBe('summary')
})

test.each(['FAILED', 'INTERRUPTED'])('auto4: %s changes no tab either', async (status) => {
  await open(RUNNING)
  await send('replay', { ...RUNNING, status })
  expect(tab()).toBe('summary')
  await click(find('#news-tab'))
  await send('replay', RUNNING)
  await send('replay', { ...RUNNING, status })
  expect(tab()).toBe('news')
})

test('auto5: a tab that was chosen before the replay stays until its end, and in the next one', async () => {
  await open(IDLE, [], NO_SUMMARY)
  await click(find('#news-tab'))
  for (const _ of ['first', 'second']) {
    await send('reset', RUNNING, { summary: NO_SUMMARY })
    expect(tab()).toBe('news')
    await send('replay', FINISHED)
    expect(tab()).toBe('news')
  }
  await click(find('#summary-tab'))
  await send('reset', RUNNING, { summary: NO_SUMMARY })
  expect(tab()).toBe('summary') // somebody may be watching the summary grow
})

test('auto6: a lost connection after the end is no new end', async () => {
  await open(FINISHED)
  await click(row(0))
  await act(async () => socket.dispatchEvent(new Event('close')))
  expect(tab()).toBe('report')
})

test('auto7: a new replay closes the report, but nobody is taken away from another tab', async () => {
  await open(FINISHED)
  await click(row(0))
  await click(find('#summary-tab'))
  await send('reset', RUNNING, { summary: NO_SUMMARY })
  expect(tab()).toBe('summary')

  await send('alert', SAMPLE_DAY[0]!, { summary: { ...NO_SUMMARY, alerts: 1, buy_alerts: 1 } })
  await click(row(0))
  await send('reset', RUNNING, { summary: NO_SUMMARY })
  expect(tab()).toBe('summary') // there is no report to look at any more
})

test('auto8: Deselect closes the report, but leaves the summary open', async () => {
  await open(FINISHED)
  const deselect = () => find('.readout button')
  const oldest = () => all('.alerts tbody tr').at(-1)! // the one that the chart of this test has reached
  await click(oldest())
  await click(find('#summary-tab'))
  await click(deselect())
  expect(document.querySelector('.alerts tr.open')).toBeNull()
  expect(tab()).toBe('summary')

  await click(oldest())
  await click(deselect())
  expect(tab()).toBe('summary') // the same as when a new replay closes the report
})
