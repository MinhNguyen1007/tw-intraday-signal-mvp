// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import type { ChartHandlers } from './chart.ts'
import { Feed } from './feed.ts'
import type { Market } from './messages.ts'
import type { Scene } from './scene.ts'
import css from './style.css?raw'
import {
  FIRST_CANDLE,
  MARKET,
  SAMPLE_DAY,
  SECOND_CANDLE,
  answerFor,
  candle,
  newsItem,
  symbolWith,
} from './testData.ts'

// The page with a chart: symbols, candles, news, and how a click in one part shows in the
// others. The simulated browser cannot draw, so here the chart only notes down what it was
// given (`charts`), and a test clicks on it by calling what the real one would call.

interface FakeChart {
  scene: Scene
  handlers: ChartHandlers
  removed: boolean
}
const { charts } = vi.hoisted(() => ({ charts: [] as FakeChart[] }))
vi.mock('./chart.ts', () => ({
  createPriceChart: (_: HTMLElement, handlers: ChartHandlers) => {
    const chart = { handlers, removed: false } as FakeChart
    charts.push(chart)
    return {
      show: (scene: Scene) => (chart.scene = scene),
      remove: () => (chart.removed = true),
    }
  },
}))

let socket: EventTarget & { close: () => void }
let root: Root
let scrolled: string[] // what was scrolled into view
const [FIRST_2330, FIRST_2317] = SAMPLE_DAY.map((alert) => alert.alert_id) as [string, string]

const REPLAY = {
  status: 'RUNNING',
  speed: 60,
  session_time_tst: MARKET.session_time_tst,
  clean_ticks: 150,
  dirty_ticks: 2,
  flagged_ticks: 0,
  suppressed_alerts: 0,
  error: null,
}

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
  charts.length = 0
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

/** Open the page. Every finished report cites N02, see answerFor. */
async function open(market: object = MARKET, alerts: object[] = SAMPLE_DAY) {
  vi.stubGlobal('fetch', async (url: string) => {
    const answer = url.endsWith('/report')
      ? answerFor(decodeURIComponent(url.split('/')[2]!))
      : url === '/market'
        ? { seq: 10, ...market }
        : { seq: 10, replay: REPLAY, alerts }
    return new Response(JSON.stringify(answer))
  })
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(() => root.render(<App feed={new Feed({ market: true })} />))
  await act(async () => socket.dispatchEvent(new Event('open')))
}

let seq = 10
const send = (type: string, data: object) =>
  act(() => {
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ seq: ++seq, type, data }) }))
  })
const sendMarket = (changes: Partial<Market>) => send('market', { ...MARKET, symbols: [], news: [], ...changes })

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const words = (element: Element) =>
  [...element.querySelectorAll('*')]
    .flatMap((each) => [...each.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE))
    .map((node) => node.textContent!.trim())
    .filter(Boolean)
    .join(' ')
const click = (element: HTMLElement) => act(async () => element.click())

const chart = () => charts.findLast((each) => !each.removed)!
const symbol = (name: string) => find<HTMLInputElement>(`input[name="symbol"][value="${name}"]`)
const shownSymbol = () => find<HTMLInputElement>('input[name="symbol"]:checked').value
const tab = () => find('[role="tab"][aria-selected="true"]').textContent!.replace(/\d+$/, '').trim()
const tabNamed = (name: string) => all('[role="tab"]').find((each) => each.textContent!.startsWith(name))!
/** The newest alert is on top, so the rows are counted from below. */
const row = (id: string) => all('.alerts tbody tr').at(-1 - SAMPLE_DAY.findIndex((each) => each.alert_id === id))!
const openRows = () => all('.alerts tbody tr').filter((each) => each.className === 'open')
const items = () => all('.stream li')
const ids = () => items().map((item) => item.querySelector('code')!.textContent)
const item = (id: string) => items().find((each) => each.querySelector('code')!.textContent === id)!
const highlighted = () => ({
  alerts: chart().scene.alerts.filter((mark) => mark.open).map((mark) => mark.id),
  news: chart().scene.news.filter((mark) => mark.open).map((mark) => mark.id),
})

const hint = (element: HTMLElement) => element.closest('[aria-description]')?.getAttribute('aria-description')

// --- Symbols ----------------------------------------------------------------

test('symbol1: both symbols with price, change and volumes, as the server sends them', async () => {
  await open()
  const cards = all('.symbols label').map(words)
  expect(cards[0]).toBe('2317 185.5 +0.27% Alerts 3 Aggressive buy 37,500 Aggressive sell 38,500')
  // 1,650 + 1,800 + 1,450 + 3,750 = 8,650 and 1,700 + 2,300 + 2,250 + 800 = 7,050
  expect(cards[1]).toBe('2330 1,060 +0.95% Alerts 4 Aggressive buy 8,650 Aggressive sell 7,050')
})

test('symbol2: choosing a symbol changes the chart and nothing else', async () => {
  await open()
  expect(shownSymbol()).toBe('2317')
  expect(chart().scene.symbol).toBe('2317')

  await click(symbol('2330'))
  expect(chart().scene.symbol).toBe('2330')
  expect(chart().scene.candles).toEqual(MARKET.symbols[1]!.candles)
  expect(charts).toHaveLength(1) // the same chart, so nothing flickers
  expect(tab()).toBe('Summary')
})

test('symbol3: a change that cannot be calculated is a dash', async () => {
  const candles = [candle('09:00', [10, 10, 10, 10])]
  await open({ ...MARKET, symbols: [symbolWith('9999', candles, { change_pct: null })] })
  expect(words(find('.symbols label'))).toMatch(/^9999 10 – /)
})

test('symbol5: the change says against which price', async () => {
  await open()
  // (1060 - 1050) / 1050 = 0.95%, (185.5 - 185) / 185 = 0.27%
  expect(all('.symbols .change').map(hint)).toEqual([
    'Change from the previous close, 185',
    'Change from the previous close, 1,050',
  ])
})

test('symbol6: every symbol says how many alerts it has so far', async () => {
  await open(MARKET, [])
  const counts = () => all('.symbols .raised').map((each) => each.textContent)
  expect(counts()).toEqual(['Alerts 0', 'Alerts 0'])
  await send('alert', SAMPLE_DAY[0]!) // 2330, while the chart shows 2317
  expect(counts()).toEqual(['Alerts 0', 'Alerts 1'])
  await send('alert', { ...SAMPLE_DAY[0]!, delivery_status: 'SENT' }) // the same one again
  expect(counts()).toEqual(['Alerts 0', 'Alerts 1'])
  await send('alert', SAMPLE_DAY[1]!)
  expect(counts()).toEqual(['Alerts 1', 'Alerts 1'])
  expect(find('.main h2 .count').textContent).toBe('2') // 1 + 1, the same as above the table
})

test('symbol4: the chosen symbol stays chosen when a new replay starts', async () => {
  await open()
  await click(symbol('2330'))
  await send('reset', { ...REPLAY, session_time_tst: null })
  expect(all('input[name="symbol"]')).toEqual([])

  // 2317 trades first. Its chart must not flash up before 2330 comes.
  await sendMarket({ symbols: [symbolWith('2317', [candle('09:00', [185, 185, 185, 185])])] })
  expect(all('input[name="symbol"]:checked')).toEqual([])
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:00', [1050, 1050, 1050, 1050])])] })
  expect(shownSymbol()).toBe('2330')
  expect(chart().scene.candles).toHaveLength(1)
})

// --- Candles ----------------------------------------------------------------

test('candle1: the last candle is updated while the replay runs', async () => {
  await open()
  await click(symbol('2330'))
  const grown = candle('09:15', [1055, 1070, 1045, 1070], [4000, 800, 100])
  await sendMarket({ symbols: [symbolWith('2330', [grown])] })
  expect(chart().scene.candles).toHaveLength(4)
  expect(chart().scene.candles[3]).toEqual(grown)
  expect(words(find('.readout'))).toContain('09:15–09:20 TST Open 1,055 High 1,070 Low 1,045 Close 1,070')
})

test('candle2: the figures follow the mouse, and return to the last candle', async () => {
  await open()
  await click(symbol('2330'))
  const last =
    '09:15–09:20 TST Open 1,055 High 1,060 Low 1,045 Close 1,060 Volume 4,650 Buy 3,750 Sell 800 Unknown 100'
  expect(words(find('.readout'))).toBe(last)

  act(() => chart().handlers.onHover('2026-12-23T09:00:00+08:00'))
  expect(words(find('.readout'))).toBe(
    '09:00–09:05 TST Open 1,050 High 1,060 Low 1,045 Close 1,050 Volume 3,950 Buy 1,650 Sell 1,700 Unknown 600',
  )
  act(() => chart().handlers.onHover(null))
  expect(words(find('.readout'))).toBe(last)
})

test('candle3: before the first replay there is no chart and no made-up figure', async () => {
  await open({ ...MARKET, session_time_tst: null, session_open_tst: null, session_close_tst: null, symbols: [], news: [] }, [])
  expect(charts).toEqual([])
  expect(find('.chart').textContent).toContain('No prices yet')
  expect(find('.stream').textContent).toContain('No news yet')
})

test('candle4: a new replay clears the chart', async () => {
  await open()
  await send('reset', { ...REPLAY, session_time_tst: null })
  expect(charts.every((each) => each.removed)).toBe(true)
  expect(items()).toEqual([])
  expect(find('.chart').textContent).toContain('No prices yet')
})

test('candle5: the candle that was pointed at is forgotten with the old replay', async () => {
  await open()
  await click(symbol('2330'))
  act(() => chart().handlers.onHover(SECOND_CANDLE.time_tst))
  expect(words(find('.readout'))).toContain('09:05–09:10')
  await send('reset', { ...REPLAY, session_time_tst: null })
  const third = candle('09:10', [1060, 1060, 1045, 1050], [1450, 2250, 350])
  await sendMarket({ symbols: [symbolWith('2330', [FIRST_CANDLE, SECOND_CANDLE, third])] })
  expect(words(find('.readout'))).toContain('09:10–09:15') // the last one, not the old choice
})

test('candle6: the legend says at which prices the simulation trades', async () => {
  await open()
  const sign = (label: string) => all('.legend .note').find((each) => each.textContent === label)!
  // An ask price that nobody has paid can lie above the candle, as for 2317 at 09:45.
  expect(hint(sign('Simulated buy'))).toBe('At the ask price of the next tick, which can be above its candle')
  expect(hint(sign('Simulated sell'))).toBe('At the bid price after the holding period, or before the session ends')
})

// --- News -------------------------------------------------------------------

test('news1: the newest is on top, with its time, symbol and title', async () => {
  await open()
  expect(ids()).toEqual(['N04', 'N02', 'N07', 'N01'])
  expect(words(item('N04'))).toBe('09:18:00 TST 2330 N04 [Mock] Headline of N04')
  expect(tabNamed('News').textContent).toMatch(/4$/)

  await sendMarket({ news: [newsItem('N08', '09:40:00', '2317')] })
  expect(ids()).toEqual(['N08', 'N04', 'N02', 'N07', 'N01'])
})

test('news2: only the chosen symbol, or all', async () => {
  await open()
  await click(symbol('2330'))
  await click(find('input[name="news"][value="symbol"]'))
  expect(ids()).toEqual(['N04', 'N02', 'N01'])
  await click(symbol('2317'))
  expect(ids()).toEqual(['N07'])
  await click(find('input[name="news"][value="all"]'))
  expect(ids()).toEqual(['N04', 'N02', 'N07', 'N01'])
})

test('news3: a click shows the text, marks the moment on the chart and changes the symbol', async () => {
  await open()
  expect(find('.stream').textContent).not.toContain('Body of N02.')
  await click(item('N02').querySelector('button')!)
  expect(item('N02').textContent).toContain('Body of N02.')
  expect(shownSymbol()).toBe('2330')
  expect(highlighted()).toEqual({ alerts: [], news: ['N02'] })

  await click(item('N07').querySelector('button')!) // one at a time
  expect(find('.stream').textContent).not.toContain('Body of N02.')
  expect(shownSymbol()).toBe('2317')
  expect(highlighted().news).toEqual(['N07'])

  await click(item('N07').querySelector('button')!) // a second click closes it
  expect(find('.stream').textContent).not.toContain('Body of N07.')
  expect(highlighted().news).toEqual([])
})

test('news4: HTML in the news is shown as text and never becomes part of the page', async () => {
  const evil = {
    headline: '<img src=x onerror="document.title=\'hacked\'"> <b>Buy now</b>',
    body: '<script>document.title="hacked"</script> <a href="//evil.test">click</a>',
    symbol: '2330',
  }
  await open({ ...MARKET, news: [newsItem('X1', '09:10:00', '2330', evil)] })
  await click(item('X1').querySelector('button')!)
  expect(item('X1').textContent).toContain(evil.headline)
  expect(item('X1').textContent).toContain(evil.body)
  expect(all('.stream img, .stream b, .stream script, .stream a')).toEqual([])
  expect(document.title).toBe('Taiwan Intraday Signal Replay')
})

test('news5: what the open report cites is marked, and only that', async () => {
  await open()
  const cited = () => items().filter((each) => each.querySelector('.cited')).map((each) => each.querySelector('code')!.textContent)
  expect(cited()).toEqual([])
  await click(row(FIRST_2330))
  expect(cited()).toEqual(['N02'])
  // The mark belongs to the report: a new replay closes it.
  await send('reset', { ...REPLAY, session_time_tst: null })
  await sendMarket({ news: MARKET.news, symbols: MARKET.symbols })
  expect(cited()).toEqual([])
})

test('news6: a Chinese title is marked as such, for its letter forms', async () => {
  await open({ ...MARKET, news: [newsItem('N07', '08:50:00', '2317', { headline: '[模擬]測試公司傳獲新訂單' })] })
  expect(item('N07').querySelector('[lang="zh-Hant"]')!.textContent).toContain('測試公司')
})

// --- From one part to the other ---------------------------------------------

test('link1: a click on an alert shows its symbol, its mark and its report', async () => {
  await open()
  expect(tab()).toBe('Summary')
  await click(row(FIRST_2330))
  expect(shownSymbol()).toBe('2330')
  expect(highlighted()).toEqual({ alerts: [FIRST_2330], news: [] })
  expect(tab()).toBe('Report')
  expect(find('.report').hidden).toBe(false)
  expect(find('.stream').hidden).toBe(true)
  expect(find('.report').textContent).toContain('2330 BUY')
})

test('link2: a click on a mark of the chart chooses the row of the table', async () => {
  await open()
  await click(symbol('2330'))
  await act(async () => chart().handlers.onPick({ kind: 'alert', id: FIRST_2330 }))
  expect(openRows()).toEqual([row(FIRST_2330)])
  expect(scrolled).toEqual(['open']) // the row, not the report
  expect(tab()).toBe('Report')
  expect(find('.report').textContent).toContain('09:15:10 TST')
})

test('link3: a click on a news mark opens that news', async () => {
  await open()
  await click(symbol('2330'))
  await click(row(FIRST_2330))
  await act(async () => chart().handlers.onPick({ kind: 'news', id: 'N04' }))
  expect(tab()).toBe('News')
  expect(item('N04').textContent).toContain('Body of N04.')
  expect(scrolled.at(-1)).toBe('open') // the list is long, so it is brought into sight
  // The report stays open behind the other tab, so what it cites stays marked.
  expect(highlighted()).toEqual({ alerts: [FIRST_2330], news: ['N04'] })
  expect(item('N02').querySelector('.cited')).not.toBeNull()
})

test('link4: opening an alert takes the highlight away from the news', async () => {
  await open()
  await click(item('N02').querySelector('button')!)
  await click(row(FIRST_2330))
  expect(highlighted()).toEqual({ alerts: [FIRST_2330], news: [] })
})

test('link5: news that the filter hides is not opened out of sight', async () => {
  await open()
  await click(symbol('2330'))
  await click(find('input[name="news"][value="symbol"]'))
  await click(row(FIRST_2317))
  expect(ids()).toEqual(['N07'])
  expect(shownSymbol()).toBe('2317')
})

test('link6: new data keeps everything that is open', async () => {
  await open()
  await click(row(FIRST_2330))
  await sendMarket({ news: [newsItem('N08', '09:40:00', '2317')], symbols: [symbolWith('2317', [candle('09:20', [186, 186, 186, 186])])] })
  expect(shownSymbol()).toBe('2330')
  expect(tab()).toBe('Report')
  expect(highlighted().alerts).toEqual([FIRST_2330])
})

// --- A new alert lights up --------------------------------------------------

describe('a new alert', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const lit = () => ({
    rows: all('.alerts tbody tr.new').map((each) => each.textContent!.slice(0, 8)),
    symbols: all('.symbols label.new').map((each) => each.querySelector('.code')!.textContent),
  })
  const seconds = (count: number) => act(() => vi.advanceTimersByTime(count * 1000))
  const DARK = { rows: [], symbols: [] }

  test('new1: its row and its symbol light up for five seconds, and nothing else happens', async () => {
    await open(MARKET, SAMPLE_DAY.slice(0, 1))
    await send('alert', SAMPLE_DAY[2]!) // 2330, while the chart shows 2317
    expect(lit()).toEqual({ rows: ['10:20:00'], symbols: ['2330'] })
    expect(shownSymbol()).toBe('2317')
    expect(tab()).toBe('Summary')
    expect(openRows()).toEqual([])
    seconds(4.9)
    expect(lit()).toEqual({ rows: ['10:20:00'], symbols: ['2330'] })
    seconds(0.2)
    expect(lit()).toEqual(DARK)
  })

  test('new2: what was there when the page was opened does not light up', async () => {
    await open()
    expect(lit()).toEqual(DARK)
    await send('alert', { ...SAMPLE_DAY[6]!, delivery_status: 'SENT' }) // only a change
    expect(lit()).toEqual(DARK)
  })

  test('new3: each of two alerts has its own five seconds', async () => {
    await open(MARKET, [])
    await send('alert', SAMPLE_DAY[3]!)
    seconds(3)
    await send('alert', SAMPLE_DAY[4]!) // both are about 2317
    expect(lit()).toEqual({ rows: ['11:40:00', '11:05:18'], symbols: ['2317'] })
    seconds(3)
    expect(lit()).toEqual({ rows: ['11:40:00'], symbols: ['2317'] })
    seconds(3)
    expect(lit()).toEqual(DARK)
  })

  test('new4: a new replay raises the same alerts, and they light up again', async () => {
    await open()
    await send('reset', { ...REPLAY, session_time_tst: null })
    await sendMarket({ symbols: MARKET.symbols })
    expect(lit()).toEqual(DARK)
    await send('alert', SAMPLE_DAY[0]!)
    expect(lit()).toEqual({ rows: ['09:15:10'], symbols: ['2330'] })
  })

  test('new5: what was missed while the connection was lost lights up too', async () => {
    await open(MARKET, SAMPLE_DAY.slice(0, 1))
    await act(async () => void socket.dispatchEvent(new Event('close')))
    vi.stubGlobal('fetch', async (url: string) =>
      new Response(JSON.stringify(url === '/market' ? { seq: 30, ...MARKET } : { seq: 30, replay: REPLAY, alerts: SAMPLE_DAY.slice(0, 3) })),
    )
    await act(async () => void vi.advanceTimersByTime(500))
    await act(async () => void socket.dispatchEvent(new Event('open')))
    expect(lit()).toEqual({ rows: ['10:20:00', '09:45:07'], symbols: ['2317', '2330'] })
  })
})

test('new6: nothing blinks, and who has switched off motion sees no fading', () => {
  const start = css.indexOf('@media (prefers-reduced-motion: no-preference) {')
  const end = css.indexOf('\n}\n', start)
  expect(css.slice(start, end)).toMatch(/:not\(\.new[^}]*transition/)
  expect(css.slice(0, start) + css.slice(end)).not.toMatch(/animation|transition|@keyframes/)
  expect(css).not.toContain('infinite')
})

// --- New alerts while somebody reads ----------------------------------------

/** A page that is `start` high above its rows, seen through a window of this height. */
function layOut(start: number, rowHeight: number, windowHeight: number) {
  const page = { scrolled: 0 }
  vi.stubGlobal('innerHeight', windowHeight)
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => page.scrolled)
  vi.spyOn(window, 'scrollBy').mockImplementation(((_: number, by: number) => (page.scrolled += by)) as never)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.closest('.side')) return new DOMRect(0, 9000, 800, rowHeight) // summary and news are further down
    const isRow = this.matches('.alerts tbody tr')
    const above = isRow ? [...this.parentElement!.children].indexOf(this) * rowHeight - tableFrame().scrollTop : 0
    return new DOMRect(0, start + above - page.scrolled, 800, rowHeight)
  })
  return page
}
/** On a laptop the rows scroll in here, on a phone they scroll with the page. */
const tableFrame = () => find('.table .newest')
/** Where a row stands on the screen. */
const heightOf = (time: string) =>
  all('.alerts tbody tr').find((each) => each.textContent!.startsWith(time))!.getBoundingClientRect().top

test('stay1: rows that somebody has scrolled to stay where they are', async () => {
  await open(MARKET, SAMPLE_DAY.slice(0, 4))
  const page = layOut(515, 37, 633) // a laptop
  tableFrame().style.overflowY = 'auto'
  tableFrame().scrollTop = 60
  expect(heightOf('09:15:10')).toBe(515 + 3 * 37 - 60)
  await send('alert', SAMPLE_DAY[4]!)
  expect(tableFrame().scrollTop).toBe(60 + 37) // one row is new above it, so they go one row further
  expect(heightOf('09:15:10')).toBe(515 + 3 * 37 - 60)
  expect(page.scrolled).toBe(0)
})

test('stay2: at the top of the page the new alert comes into sight', async () => {
  await open(MARKET, SAMPLE_DAY.slice(0, 4))
  const page = layOut(515, 37, 633)
  await send('alert', SAMPLE_DAY[4]!)
  expect(page.scrolled).toBe(0)
  expect(heightOf('11:40:00')).toBe(515)
})

test('stay3: on a phone the chart does not move away, but a report below the rows stays', async () => {
  // The rows begin 1,000 pixels below the top. Scrolled by 300, the chart fills the screen.
  // Three rows become four and five. A phone shows five, so with a sixth it would not be higher.
  await open(MARKET, SAMPLE_DAY.slice(0, 3))
  const page = layOut(1000, 130, 844)
  page.scrolled = 300
  await send('alert', SAMPLE_DAY[3]!)
  expect(page.scrolled).toBe(300)
  page.scrolled = 1800
  await send('alert', SAMPLE_DAY[4]!)
  expect(page.scrolled).toBe(1800 + 130)
})

test('stay4: a change in a row, a new replay or several alerts at once move nothing wrongly', async () => {
  await open(MARKET, SAMPLE_DAY.slice(0, 4))
  const page = layOut(515, 37, 633)
  page.scrolled = 60
  await send('alert', { ...SAMPLE_DAY[1]!, delivery_status: 'SENT' })
  expect(page.scrolled).toBe(60)
  await send('reset', { ...REPLAY, session_time_tst: null })
  await send('alert', SAMPLE_DAY[0]!)
  expect(page.scrolled).toBe(60) // the first row of all has pushed nothing away
})

test('stay5: the chosen alert stays chosen, and its row is not opened again', async () => {
  await open(MARKET, SAMPLE_DAY.slice(0, 4))
  await click(all('.alerts tbody tr').at(-1)!)
  const before = find('.report').textContent
  await send('alert', SAMPLE_DAY[4]!)
  expect(openRows().map((each) => each.textContent!.slice(0, 8))).toEqual(['09:15:10'])
  expect(find('.report').textContent).toBe(before)
  expect(highlighted().alerts).toEqual([FIRST_2330])
})

// --- The figures above the chart --------------------------------------------

/** 2330 has gone on to 09:20, so the candle of the first alert is no longer the last one. */
async function openLater() {
  await open()
  await click(symbol('2330'))
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:20', [1060, 1065, 1055, 1065])])] })
}
const shownPeriod = () => words(find('.readout')).slice(0, 11)
const deselect = () => document.querySelector<HTMLButtonElement>('.readout button')
const point = (time: string | null) =>
  act(() => chart().handlers.onHover(time && `2026-12-23T${time}:00+08:00`))

test('figures1: the mouse first, then the chosen alert, then the newest candle', async () => {
  await openLater()
  expect(shownPeriod()).toBe('09:20–09:25')
  await click(row(FIRST_2330)) // 09:15:10
  expect(shownPeriod()).toBe('09:15–09:20')
  point('09:05')
  expect(shownPeriod()).toBe('09:05–09:10')
  point(null)
  expect(shownPeriod()).toBe('09:15–09:20')
  // It stays there while the replay goes on.
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:25', [1065, 1070, 1065, 1070])])] })
  expect(shownPeriod()).toBe('09:15–09:20')
})

test('figures2: an alert can be given up, and then the newest candle is back', async () => {
  await openLater()
  expect(deselect()).toBeNull() // there is nothing to give up
  await click(row(FIRST_2330))
  expect(deselect()!.textContent).toBe('Deselect')
  await click(deselect()!)
  expect(shownPeriod()).toBe('09:20–09:25')
  expect(openRows()).toEqual([])
  expect(highlighted()).toEqual({ alerts: [], news: [] })
  expect(tab()).toBe('Summary') // as before an alert was chosen
  expect(find('.report').textContent).toContain('Select an alert')
  expect(shownSymbol()).toBe('2330')
  expect(deselect()).toBeNull()
  // Who works with the keyboard goes on at the row, not at the top of the page.
  expect(document.activeElement).toBe(row(FIRST_2330).querySelector('button'))
})

test('figures3: another symbol shows nothing of the chosen alert, and coming back shows it again', async () => {
  await openLater()
  await click(row(FIRST_2330))
  await click(symbol('2317'))
  expect(highlighted()).toEqual({ alerts: [], news: [] })
  expect(shownPeriod()).toBe('09:15–09:20') // the newest candle of 2317
  await sendMarket({ symbols: [symbolWith('2317', [candle('09:25', [186, 186, 185, 185])])] })
  expect(shownPeriod()).toBe('09:25–09:30')
  expect(deselect()).toBeNull()
  expect(find('.report').textContent).toContain('2330 BUY') // its report can still be read

  await click(symbol('2330'))
  expect(highlighted().alerts).toEqual([FIRST_2330])
  expect(shownPeriod()).toBe('09:15–09:20')
})

test('figures4: a candle chosen with a finger is forgotten with a new choice', async () => {
  // A finger does not leave a candle as a mouse does, so without this it would stay for ever.
  await openLater()
  point('09:05')
  await click(row(FIRST_2330))
  expect(shownPeriod()).toBe('09:15–09:20')
  point('09:05')
  await click(deselect()!)
  expect(shownPeriod()).toBe('09:20–09:25')
  point('09:05')
  await click(symbol('2317'))
  expect(shownPeriod()).toBe('09:15–09:20') // the last one of 2317
})

test('figures5: an alert that is older than its candle on the page shows the newest one', async () => {
  await open()
  const later = { ...SAMPLE_DAY[0]!, alert_id: 'LATER', timestamp_tst: '2026-12-23T09:20:01+08:00' }
  await send('alert', later) // its candle comes up to half a second later
  await click(all('.alerts tbody tr')[0]!)
  expect(shownPeriod()).toBe('09:15–09:20')
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:20', [1060, 1065, 1055, 1065])])] })
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:25', [1065, 1070, 1065, 1070])])] })
  expect(shownPeriod()).toBe('09:20–09:25')
})

const newsButton = (id: string) => item(id).querySelector('button')!
const NO_FIGURES = 'Open – High – Low – Close – Volume – Buy – Sell – Unknown –'

test('figures6: of an alert and a piece of news, the one that was clicked last', async () => {
  await openLater()
  await click(row(FIRST_2330)) // 09:15:10
  await click(newsButton('N02')) // 09:10:00, the first moment of its candle
  expect(words(find('.readout'))).toBe(
    '09:10–09:15 TST Open 1,060 High 1,060 Low 1,045 Close 1,050 Volume 4,050 Buy 1,450 Sell 2,250 Unknown 350 Deselect',
  )
  point('09:05') // the mouse still comes first
  expect(shownPeriod()).toBe('09:05–09:10')
  point(null)
  expect(shownPeriod()).toBe('09:10–09:15')
  // It stays there while the replay goes on.
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:25', [1065, 1070, 1065, 1070])])] })
  expect(shownPeriod()).toBe('09:10–09:15')

  await click(row(FIRST_2330)) // the alert again, although it was open all the time
  expect(shownPeriod()).toBe('09:15–09:20')
  await act(async () => chart().handlers.onPick({ kind: 'news', id: 'N02' })) // now on the chart
  expect(shownPeriod()).toBe('09:10–09:15')
  await click(newsButton('N02')) // closed, so the alert is what is left
  expect(shownPeriod()).toBe('09:15–09:20')
})

test('figures7: news from before 09:00 shows its time, and the figures of no candle at all', async () => {
  await openLater()
  await click(row(FIRST_2330))
  await click(newsButton('N01')) // 08:45:00
  expect(words(find('.readout'))).toBe(`08:45:00 TST ${NO_FIGURES} Deselect`)
  expect(charts).toHaveLength(1) // and the chart is still there
  await click(row(FIRST_2330))
  expect(shownPeriod()).toBe('09:15–09:20')
})

test('figures8: news that is older than its candle on the page has no figures until that comes', async () => {
  await open()
  await click(symbol('2330'))
  await sendMarket({ news: [newsItem('N08', '09:22:00', '2330')] })
  await click(newsButton('N08'))
  expect(words(find('.readout'))).toBe(`09:20–09:25 TST ${NO_FIGURES}`)
  await sendMarket({ symbols: [symbolWith('2330', [candle('09:20', [1060, 1065, 1055, 1065], [500, 300, 0])])] })
  expect(words(find('.readout'))).toBe(
    '09:20–09:25 TST Open 1,060 High 1,065 Low 1,055 Close 1,065 Volume 800 Buy 500 Sell 300 Unknown 0',
  )
})

test('figures9: news without an alert, and closing it brings the newest candle back', async () => {
  await openLater()
  await click(newsButton('N02'))
  expect(shownPeriod()).toBe('09:10–09:15')
  expect(deselect()).toBeNull() // that button is about an alert
  await click(newsButton('N02'))
  expect(shownPeriod()).toBe('09:20–09:25')
})

test('figures10: a candle chosen with a finger is forgotten when news is chosen', async () => {
  await openLater()
  point('09:05')
  await click(newsButton('N02'))
  expect(shownPeriod()).toBe('09:10–09:15')
  point('09:05')
  await click(newsButton('N02'))
  expect(shownPeriod()).toBe('09:20–09:25')
})

test('figures11: what was clicked counts on the chart of its own symbol only', async () => {
  await openLater()
  await click(row(FIRST_2330))
  await click(newsButton('N07')) // about 2317, at 08:50:00
  expect(words(find('.readout'))).toBe(`08:50:00 TST ${NO_FIGURES}`)
  await click(symbol('2330')) // the news has no place here, but the alert has
  expect(shownPeriod()).toBe('09:15–09:20')
  await click(newsButton('N02'))
  await click(symbol('2317'))
  expect(shownPeriod()).toBe('09:15–09:20') // the newest candle of 2317
  await click(symbol('2330'))
  expect(shownPeriod()).toBe('09:10–09:15')
})

test('tab1: the arrow keys go from one tab to the other', async () => {
  await open()
  await click(tabNamed('News'))
  act(() => tabNamed('News').focus())
  const press = (key: string) =>
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  press('ArrowRight')
  expect(tab()).toBe('Report')
  expect(document.activeElement).toBe(tabNamed('Report'))
  press('ArrowRight') // after the last one comes the first
  expect(tab()).toBe('Summary')
  press('ArrowRight')
  expect(tab()).toBe('News')
  press('ArrowLeft')
  press('ArrowLeft')
  expect(tab()).toBe('Report')
  press('ArrowLeft')
  expect(tab()).toBe('News')
  // The Tab key stops only at the one that is shown.
  expect(all('[role="tab"]').map((each) => each.tabIndex)).toEqual([-1, 0, -1])
})

test('viet1: every new label is there in Vietnamese', async () => {
  await open()
  await click(find('button[lang="vi"]'))
  await click(symbol('2330'))
  expect(words(all('.symbols label')[1]!)).toBe('2330 1,060 +0.95% Cảnh báo 4 Mua chủ động 8,650 Bán chủ động 7,050')
  expect(words(find('.readout'))).toBe(
    '09:15–09:20 TST Mở 1,055 Cao 1,060 Thấp 1,045 Đóng 1,060 Khối lượng 4,650 Mua 3,750 Bán 800 Không rõ 100',
  )
  expect(tab()).toBe('Tổng kết')
  await click(row(FIRST_2330))
  expect(tab()).toBe('Báo cáo')
  expect(item('N02').querySelector('.cited')!.textContent).toBe('Báo cáo đang mở trích dẫn')
  expect(deselect()!.textContent).toBe('Bỏ chọn')
})
