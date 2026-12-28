// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import type { ChartHandlers } from './chart.ts'
import { Feed } from './feed.ts'
import type { Candle } from './messages.ts'
import type { Scene } from './scene.ts'
import css from './style.css?raw'
import { MARKET, SAMPLE_DAY, alertWith, answerFor, candle, newsItem, symbolWith } from './testData.ts'
import type { View } from './view.ts'

// A screen that stays as it is however much data there is: lists that scroll inside of their
// frame, the row of symbols, and the part of the session that the chart shows.
//
// The simulated browser has no layout, so a test says how high the rows are and where they stand.

interface FakeChart {
  scene: Scene
  view: View
  handlers: ChartHandlers
}
const { charts } = vi.hoisted(() => ({ charts: [] as FakeChart[] }))
vi.mock('./chart.ts', () => ({
  createPriceChart: (_: HTMLElement, handlers: ChartHandlers) => {
    const chart = { handlers } as FakeChart
    charts.push(chart)
    return { show: (scene: Scene, view: View) => Object.assign(chart, { scene, view }), remove: () => {} }
  },
}))

let socket: EventTarget & { close: () => void }
let root: Root
let seq: number

const REPLAY = {
  ...{ status: 'RUNNING', speed: 60, session_time_tst: MARKET.session_time_tst, error: null },
  ...{ clean_ticks: 150, dirty_ticks: 2, flagged_ticks: 0, suppressed_alerts: 0 },
}
const clockAt = (minute: number) =>
  `${String(9 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const flat = (minute: number): Candle => candle(clockAt(minute), [1050, 1060, 1045, 1055])

/** A symbol that has traded in every minute from 09:00 until this one. */
const symbolUntil = (name: string, minute: number) => ({
  ...symbolWith(name, Array.from({ length: Math.ceil(minute / 5) }, (_, i) => flat(i * 5))),
  minute_candles: Array.from({ length: minute }, (_, i) => flat(i)),
})
const marketUntil = (minute: number, names = ['2317', '2330']) => ({
  ...MARKET,
  symbols: names.map((name) => symbolUntil(name, minute)),
})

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
  seq = 10
  Element.prototype.scrollIntoView = () => {}
  localStorage.clear()
  vi.spyOn(console, 'error')
})
afterEach(async () => {
  await act(() => root.unmount())
  expect(console.error).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(market: object = marketUntil(100), alerts: object[] = SAMPLE_DAY) {
  vi.stubGlobal('fetch', async (url: string) => {
    const answer = url.endsWith('/report')
      ? answerFor(decodeURIComponent(url.split('/')[2]!))
      : url.startsWith('/market')
        ? { seq: 10, ...market }
        : { seq: 10, replay: REPLAY, alerts }
    return new Response(JSON.stringify(answer))
  })
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(() => root.render(<App feed={new Feed({ market: true, minuteCandles: true })} />))
  await act(async () => socket.dispatchEvent(new Event('open')))
}
const send = (type: string, data: object) =>
  act(() => {
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ seq: ++seq, type, data }) }))
  })
const sendMarket = (changes: object) => send('market', { ...MARKET, symbols: [], news: [], ...changes })

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const click = (element: HTMLElement) => act(async () => element.click())
const buttonNamed = (name: string, within = '#root') =>
  all(`${within} button`).find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const chart = () => charts.at(-1)!
const view = () => ({ from: chart().view.from, to: chart().view.to })

/** The nth alert about this symbol, a minute after the one before. */
const alertAt = (n: number, symbol = '2330') =>
  alertWith({ alert_id: `${symbol}-${n}`, symbol, timestamp_tst: `2026-12-23T${clockAt(n)}:30+08:00` })
const alertsUntil = (count: number) => Array.from({ length: count }, (_, i) => alertAt(i))

// --- Lists that scroll inside of their frame --------------------------------

const ROWS = '.alerts tbody tr, .stream li'
/**
 * Rows of 40 pixels. The list scrolls inside of its frame, which begins at 400 pixels, or if
 * `page` is given with the page.
 */
function layOut(list: 'alerts' | 'stream', page?: { scrolled: number }, rowHeight = 40) {
  const box = find(list === 'alerts' ? '.table .newest' : '.stream .newest')
  if (!page) box.style.overflowY = 'auto'
  else {
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => page.scrolled)
    vi.spyOn(window, 'scrollBy').mockImplementation(((_: number, by: number) => (page.scrolled += by)) as never)
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const scrolled = page ? page.scrolled : box.scrollTop
    const shown = (each: Element) => !page || !each.hasAttribute('data-more')
    if (this === box) {
      const height = page ? [...box.querySelectorAll(ROWS)].filter(shown).length * rowHeight : 200
      return new DOMRect(0, 400 - (page?.scrolled ?? 0), 800, height)
    }
    if (!box.contains(this)) return new DOMRect(0, 5000, 800, 40) // the other list, further down
    if (!this.matches(ROWS) || !shown(this)) return new DOMRect(0, 400, 0, 0)
    const above = [...this.parentElement!.children].filter(shown).indexOf(this)
    return new DOMRect(0, 400 + above * rowHeight - scrolled, 800, rowHeight)
  })
  return box
}
const scrollTo = (box: HTMLElement, to: number) =>
  act(() => {
    box.scrollTop = to
    box.dispatchEvent(new Event('scroll'))
  })
const topOf = (text: string) => all(ROWS).find((each) => each.textContent!.includes(text))!.getBoundingClientRect().top
const jump = () => document.querySelector<HTMLElement>('.jump button')

test('read1: who reads further down stays there, and sees how many alerts are new', async () => {
  await open(undefined, alertsUntil(20))
  const box = layOut('alerts')
  await scrollTo(box, 200)
  const before = topOf(clockAt(12))
  expect(before).toBe(400 + 7 * 40 - 200) // 19 is on top, so 12 is the eighth
  expect(jump()).toBeNull()

  await send('alert', alertAt(20))
  expect(box.scrollTop).toBe(240)
  expect(topOf(clockAt(12))).toBe(before)
  expect(jump()!.textContent).toBe('1 new')
  await send('alert', alertAt(21))
  expect(topOf(clockAt(12))).toBe(before)
  expect(jump()!.textContent).toBe('2 new')

  await click(jump()!)
  expect(box.scrollTop).toBe(0)
  await scrollTo(box, 0)
  expect(jump()).toBeNull()
  expect(document.activeElement).toBe(find('.alerts tbody tr button')) // the keyboard goes on there
})

test('read6: many new alerts do not add up to a drift', async () => {
  // A row is 40.4 pixels high, but a list can only be scrolled by whole pixels. Each new alert
  // would leave a rest of 0.4, and thirty of them 12 pixels.
  await open(undefined, alertsUntil(20))
  const box = layOut('alerts', undefined, 40.4)
  let scrolled = 0
  Object.defineProperty(box, 'scrollTop', { get: () => scrolled, set: (to: number) => (scrolled = Math.round(to)) })
  await scrollTo(box, 200)
  const before = topOf(clockAt(12))
  for (let i = 20; i < 50; i++) await send('alert', alertAt(i))
  expect(Math.abs(topOf(clockAt(12)) - before)).toBeLessThan(1)
})

test('read2: at the top the new alert comes into sight, and nothing has to be said', async () => {
  await open(undefined, alertsUntil(20))
  const box = layOut('alerts')
  await send('alert', alertAt(20))
  expect(box.scrollTop).toBe(0)
  expect(topOf(clockAt(20))).toBe(400)
  expect(jump()).toBeNull()
})

test('read3: a change of a row that is there already is no new alert', async () => {
  await open(undefined, alertsUntil(20))
  const box = layOut('alerts')
  await scrollTo(box, 200)
  await send('alert', { ...alertAt(3), delivery_status: 'SENT' })
  expect(box.scrollTop).toBe(200)
  expect(jump()).toBeNull()
})

test('read4: news is read in the same way', async () => {
  const news = Array.from({ length: 20 }, (_, i) => newsItem(`N${i + 10}`, `${clockAt(i)}:00`, '2330'))
  await open({ ...marketUntil(100), news })
  const box = layOut('stream')
  await scrollTo(box, 120)
  const before = topOf('N20')
  await sendMarket({ news: [newsItem('N30', '09:40:00', '2317'), newsItem('N31', '09:41:00', '2317')] })
  expect(topOf('N20')).toBe(before)
  expect(box.scrollTop).toBe(200)
  expect(jump()!.textContent).toBe('2 new')
  await click(find('button[lang="vi"]'))
  expect(jump()!.textContent).toBe('2 mới')
})

test('read7: news that is open is being read, so it stays, although the list is at its top', async () => {
  const news = Array.from({ length: 20 }, (_, i) => newsItem(`N${i + 10}`, `${clockAt(i)}:00`, '2330'))
  await open({ ...marketUntil(100), news })
  const box = layOut('stream')
  const more = (id: string) => sendMarket({ news: [newsItem(id, '09:40:00', '2317')] })
  await more('N30') // nothing is open: it comes into sight
  expect(box.scrollTop).toBe(0)
  await click(all('.stream li button')[1]!) // N29
  const before = topOf('N29')
  await more('N31')
  expect(topOf('N29')).toBe(before)
  expect(box.scrollTop).toBe(40)
  expect(jump()!.textContent).toBe('1 new')
})

test('read8: news that was opened and left above or below holds nothing', async () => {
  const news = Array.from({ length: 20 }, (_, i) => newsItem(`N${i + 10}`, `${clockAt(i)}:00`, '2330'))
  await open({ ...marketUntil(100), news })
  const box = layOut('stream')
  await click(all('.stream li button')[10]!) // 10 * 40 = 400 pixels down, in a frame of 200
  await scrollTo(box, 0)
  await sendMarket({ news: [newsItem('N30', '09:40:00', '2317')] })
  expect(box.scrollTop).toBe(0)
  expect(jump()).toBeNull()
})

test('read5: a new replay begins at the top, with nothing left to announce', async () => {
  await open(undefined, alertsUntil(20))
  const box = layOut('alerts')
  await scrollTo(box, 200)
  await send('alert', alertAt(20))
  await send('reset', { ...REPLAY, session_time_tst: null })
  await send('alert', alertAt(0))
  expect(jump()).toBeNull()
})

test('filter1: all alerts, or only those of the chosen symbol', async () => {
  await open()
  const symbols = () => all('.alerts tbody tr').map((row) => row.children[1]!.textContent)
  const choose = (value: string) => click(find(`input[name="alerts"][value="${value}"]`))
  expect(symbols()).toHaveLength(7)
  await choose('symbol') // the chart shows 2317
  expect(symbols()).toEqual(['2317', '2317', '2317'])
  expect(find('.main h2 .count').textContent).toBe('3')
  await click(find('input[name="symbol"][value="2330"]'))
  expect(symbols()).toEqual(['2330', '2330', '2330', '2330'])
  await choose('all')
  expect(symbols()).toHaveLength(7)
})

test('filter4: the number of news is that of the list, as with the alerts', async () => {
  const news = [newsItem('N1', '09:10:00', '2330'), newsItem('N2', '09:20:00', '2317'), newsItem('N3', '09:30:00', '2330')]
  await open({ ...marketUntil(100), news })
  const count = () => find('#news-tab .count').textContent
  expect(count()).toBe('3')
  await click(find('input[name="news"][value="symbol"]')) // the chart shows 2317
  expect(count()).toBe('1')
  await click(find('input[name="symbol"][value="2330"]'))
  expect(count()).toBe('2')
})

test('filter2: another list is read from its beginning', async () => {
  await open(undefined, alertsUntil(20))
  const box = layOut('alerts')
  await scrollTo(box, 200)
  await click(find('input[name="symbol"][value="2330"]'))
  expect(box.scrollTop).toBe(200) // still the same list
  await click(find('input[name="alerts"][value="symbol"]'))
  expect(box.scrollTop).toBe(0)
})

test('filter3: a new alert that the filter hides is not announced', async () => {
  await open(undefined, alertsUntil(20))
  await click(find('input[name="symbol"][value="2330"]'))
  await click(find('input[name="alerts"][value="symbol"]'))
  const box = layOut('alerts')
  await scrollTo(box, 200)
  await send('alert', alertAt(40, '2317'))
  expect(box.scrollTop).toBe(200)
  expect(jump()).toBeNull()
})

// --- A phone: a few rows, and more on demand --------------------------------

/** What style.css leaves on a narrow screen. */
const onPhone = () => all('.alerts tbody tr:not([data-more])').map((row) => row.textContent!.slice(0, 5))

test('phone1: the five newest, and ten more with every press', async () => {
  await open(undefined, alertsUntil(20))
  expect(onPhone()).toEqual([19, 18, 17, 16, 15].map(clockAt))
  const more = () => document.querySelector<HTMLElement>('.table .show-more')
  expect(more()!.textContent).toBe('Show more · 15')
  await click(more()!)
  expect(onPhone()).toHaveLength(15)
  await click(more()!)
  expect(onPhone()).toHaveLength(20)
  expect(more()).toBeNull()
})

test('phone2: an alert that is chosen on the chart is among them', async () => {
  await open(undefined, alertsUntil(20))
  await act(async () => chart().handlers.onPick({ kind: 'alert', id: '2330-9' }))
  expect(onPhone().at(-1)).toBe(clockAt(9))
  expect(onPhone()).toHaveLength(11) // 19 down to 9
})

test('phone3: in the middle of the rows none is pushed out while somebody reads', async () => {
  await open(undefined, alertsUntil(20))
  const page = { scrolled: 0 }
  layOut('alerts', page)
  page.scrolled = 400 + 100 // two rows and a half are above the screen
  await act(() => window.dispatchEvent(new Event('scroll')))
  const before = topOf(clockAt(16))
  await send('alert', alertAt(20))
  expect(topOf(clockAt(16))).toBe(before)
  expect(onPhone()).toEqual([19, 18, 17, 16, 15].map(clockAt)) // 20 waits, so 15 is still there
  expect(jump()!.textContent).toBe('1 new')
})

test('phone5: the page grows no longer, however many alerts come while somebody reads', async () => {
  await open(undefined, alertsUntil(20))
  const page = { scrolled: 0 }
  layOut('alerts', page)
  // The last alert is still in sight, but it is the news below it that is read.
  page.scrolled = 400 + 170
  await act(() => window.dispatchEvent(new Event('scroll')))
  for (let i = 20; i < 50; i++) await send('alert', alertAt(i))
  expect(page.scrolled).toBe(570)
  expect(onPhone()).toEqual([19, 18, 17, 16, 15].map(clockAt))
  expect(jump()!.textContent).toBe('30 new')
  expect(document.querySelector('.table .show-more')!.textContent).toBe('Show more · 15') // older ones

  await click(jump()!)
  await act(() => window.dispatchEvent(new Event('scroll')))
  expect(onPhone()).toEqual([49, 48, 47, 46, 45].map(clockAt))
  expect(jump()).toBeNull()
})

test('phone6: an alert that waits is shown when it is chosen on the chart', async () => {
  await open(undefined, alertsUntil(20))
  const page = { scrolled: 0 }
  layOut('alerts', page)
  page.scrolled = 400 + 100
  await act(() => window.dispatchEvent(new Event('scroll')))
  await send('alert', alertAt(20))
  await act(async () => chart().handlers.onPick({ kind: 'alert', id: '2330-20' }))
  expect(onPhone()).toContain(clockAt(20))
})

test('phone4: below the rows, for example at a report, nothing moves', async () => {
  await open(undefined, alertsUntil(20))
  const page = { scrolled: 0 }
  layOut('alerts', page)
  page.scrolled = 1500
  await act(() => window.dispatchEvent(new Event('scroll')))
  await send('alert', alertAt(20))
  expect(onPhone()).toEqual([20, 19, 18, 17, 16].map(clockAt)) // five as before, so just as high
  expect(page.scrolled).toBe(1500)
})

// --- The report -------------------------------------------------------------

test('head1: what must stay in sight stands in the part that does not scroll away', async () => {
  await open()
  await click(all('.alerts tbody tr').at(-1)!)
  const head = find('.report-head').textContent!
  for (const part of ['2330 BUY', '09:15:10 TST', '08:15:10 ICT', 'VERIFIED', 'not trading advice']) {
    expect(head).toContain(part)
  }
  expect(head).not.toContain('bought at 1,060')
})

// --- The row of symbols -----------------------------------------------------

const NAMES = ['1101', '1216', '1301', '2002', '2303', '2317', '2330', '2412']
/** Cards of 100 pixels in a row that has room for three. */
async function openStrip(first = 0) {
  await open(marketUntil(20, NAMES), [])
  const strip = find('.symbols')
  Object.defineProperty(strip, 'clientWidth', { value: 300 })
  Object.defineProperty(strip, 'scrollWidth', { value: 800 })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === strip) return new DOMRect(0, 0, 300, 50)
    if (!this.matches('.symbols label')) return new DOMRect()
    return new DOMRect([...strip.querySelectorAll('label')].indexOf(this as never) * 100 - strip.scrollLeft, 0, 100, 50)
  })
  await slide(first * 100)
  return strip
}
const slide = (to: number) =>
  act(() => {
    find('.symbols').scrollLeft = to
    find('.symbols').dispatchEvent(new Event('scroll'))
  })
const sides = () => all('.symbols-more').map((each) => each.textContent)

test('strip1: with two symbols there is nothing to scroll', async () => {
  await open()
  expect(sides()).toEqual([])
})

test('strip2: both sides say how many symbols are out of sight', async () => {
  await openStrip()
  expect(sides()).toEqual(['‹ 0', '5 ›'])
  await slide(200)
  expect(sides()).toEqual(['‹ 2', '3 ›'])
  await slide(250) // the third card is half hidden, and so is the sixth
  expect(sides()).toEqual(['‹ 3', '3 ›'])
  await slide(500)
  expect(sides()).toEqual(['‹ 5', '0 ›'])
})

test('strip3: a new alert about a symbol out of sight is announced until it has been seen', async () => {
  vi.useFakeTimers()
  const strip = await openStrip()
  await send('alert', alertAt(15, '2412'))
  const [, after] = all('.symbols-more')
  expect(after!.className).toContain('new')
  expect(after!.textContent).toBe('2412 ›')
  expect(after!.getAttribute('aria-label')).toBe('New alert: 2412')
  await act(async () => void vi.advanceTimersByTime(60_000))
  expect(sides()[1]).toBe('2412 ›') // not only for the seconds in which its card lights up

  await click(after!) // goes there
  expect(strip.scrollLeft).toBeGreaterThanOrEqual(500)
  await slide(strip.scrollLeft)
  await slide(0)
  expect(sides()).toEqual(['‹ 0', '5 ›'])
  vi.useRealTimers()
})

test('strip4: a new alert about a symbol in sight needs no announcement', async () => {
  await openStrip()
  await send('alert', alertAt(15, '1216'))
  expect(sides()).toEqual(['‹ 0', '5 ›'])
})

test('strip5: the symbol of a chosen alert comes into sight', async () => {
  const strip = await openStrip()
  await send('alert', alertAt(15, '2412'))
  await click(all('.alerts tbody tr')[0]!)
  expect(find<HTMLInputElement>('input[name="symbol"]:checked').value).toBe('2412')
  expect(strip.scrollLeft).toBe(500) // 8 cards of 100 end at 800, and 800 - 300 = 500
})

test('strip6: the chosen symbol is in sight again after a new replay', async () => {
  // The two buttons at the ends take 100 pixels from the row, but only once they are there.
  await open(marketUntil(20, NAMES), [])
  const strip = find('.symbols')
  const width = () => (all('.symbols-more').length > 0 ? 300 : 400)
  Object.defineProperty(strip.parentElement!, 'clientWidth', { value: 400 })
  Object.defineProperty(strip, 'scrollWidth', { get: () => strip.children.length * 100 })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === strip) return new DOMRect(0, 0, width(), 50)
    if (!this.matches('.symbols label')) return new DOMRect()
    return new DOMRect([...strip.querySelectorAll('label')].indexOf(this as never) * 100 - strip.scrollLeft, 0, 100, 50)
  })
  await click(find('input[name="symbol"][value="2002"]')) // the fourth card
  await send('reset', { ...REPLAY, session_time_tst: null })
  strip.scrollLeft = 0
  await sendMarket({ symbols: NAMES.map((name) => symbolUntil(name, 20)) })
  expect(all('.symbols-more')).toHaveLength(2)
  expect(strip.scrollLeft).toBe(100) // it ends at 400, and 400 - 300 = 100
})

// --- The part of the session that the chart shows ---------------------------

const tool = (name: string) => buttonNamed(name, '.chart')!

test('zoom1: at first the whole session, and Fit brings it back', async () => {
  await open()
  expect(view()).toEqual({ from: 0, to: 270 })
  expect(tool('Fit').getAttribute('aria-disabled')).toBe('true') // there is nothing to do
  act(() => chart().handlers.onZoom(2, 90))
  expect(view()).toEqual({ from: 45, to: 180 }) // worked out in view.test.ts
  expect(tool('Fit').getAttribute('aria-disabled')).toBe('false')
  await click(tool('Fit'))
  expect(view()).toEqual({ from: 0, to: 270 })
})

test('zoom2: the buttons zoom in and out, and stop at both ends', async () => {
  await open()
  await click(tool('Zoom in'))
  const size = view().to - view().from
  expect(size).toBeLessThan(270)
  for (let i = 0; i < 12; i++) await click(tool('Zoom in'))
  expect(view().to - view().from).toBe(30)
  expect(tool('Zoom in').getAttribute('aria-disabled')).toBe('true')
  for (let i = 0; i < 12; i++) await click(tool('Zoom out'))
  expect(view()).toEqual({ from: 0, to: 270 })
  expect(tool('Zoom out').getAttribute('aria-disabled')).toBe('true')
})

test('zoom3: the keys do what the mouse does', async () => {
  await open()
  const press = (key: string) =>
    act(() => {
      find('.plot').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  expect(find('.plot').tabIndex).toBe(0)
  act(() => chart().handlers.onZoom(2, 90))
  press('ArrowLeft')
  expect(view().from).toBeLessThan(45)
  press('ArrowRight')
  expect(view().from).toBeCloseTo(45, 10)
  press('+')
  expect(view().to - view().from).toBeLessThan(135)
  press('-')
  expect(view().to - view().from).toBeCloseTo(135, 10)
})

test('zoom4: the keys + and − do what the buttons do', async () => {
  await open()
  const press = (key: string) =>
    act(() => {
      find('.plot').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  await click(tool('Zoom in'))
  const byButton = view()
  await click(tool('Fit'))
  press('+')
  expect(view()).toEqual(byButton)
  press('-')
  expect(view()).toEqual({ from: 0, to: 270 })
})

test('live1: the chart goes along with the newest candle', async () => {
  await open(marketUntil(60))
  act(() => chart().handlers.onZoom(9, 0)) // 270 / 9 = 30 minutes, from 09:00
  act(() => chart().handlers.onMove(30)) // 09:30 to 10:00
  expect(view()).toEqual({ from: 30, to: 60 })
  expect(tool('Latest')).toBeUndefined()
  await sendMarket({ symbols: [symbolUntil('2317', 65)] })
  expect(view()).toEqual({ from: 38, to: 68 }) // 65 and a tenth of 30 minutes
})

test('live2: who looks back is left alone, and Latest returns', async () => {
  await open(marketUntil(60))
  act(() => chart().handlers.onZoom(9, 0))
  expect(tool('Latest')).toBeDefined()
  await sendMarket({ symbols: [symbolUntil('2317', 65)] })
  expect(view()).toEqual({ from: 0, to: 30 })
  await click(tool('Latest'))
  expect(view()).toEqual({ from: 38, to: 68 })
  expect(tool('Latest')).toBeUndefined()
})

test('live4: Latest looks like something to press, not like something that is on', async () => {
  const style = document.head.appendChild(document.createElement('style'))
  style.textContent = css
  await open(marketUntil(60))
  await send('replay', { ...REPLAY, status: 'FINISHED' }) // until then the button to start is grey
  act(() => chart().handlers.onZoom(9, 0))
  const look = (name: string) => {
    const { backgroundColor, borderColor, color } = getComputedStyle(tool(name)!)
    return { backgroundColor, borderColor, color }
  }
  const [latest, on, off] = ['Latest', '5m', '1m'].map((name) => look(name))
  expect(on!.backgroundColor).not.toBe(off!.backgroundColor) // the styles are really there
  expect(latest!.backgroundColor).not.toBe(on!.backgroundColor)
  expect(latest!.color).not.toBe(on!.color)
  // The same as Start replay, the other button that makes something happen.
  expect(latest!.backgroundColor).toBe(getComputedStyle(find('.control button')).backgroundColor)
  // And who hears the page is told of 1m and 5m that they can be on, and of Latest nothing.
  expect(tool('Latest')!.hasAttribute('aria-pressed')).toBe(false)
  style.remove()
})

test('live3: a new replay begins with the whole session', async () => {
  await open()
  act(() => chart().handlers.onZoom(9, 0))
  await send('reset', { ...REPLAY, session_time_tst: null })
  await sendMarket({ symbols: [symbolUntil('2317', 5)] })
  expect(view()).toEqual({ from: 0, to: 270 })
})

test('goto1: an alert or news out of sight is brought into sight, every time', async () => {
  await open({ ...marketUntil(270), news: [newsItem('N09', '12:00:00', '2317')] })
  act(() => chart().handlers.onZoom(9, 270)) // 13:00 to 13:30
  expect(view()).toEqual({ from: 240, to: 270 })
  const first = all('.alerts tbody tr').at(-1)! // 09:15:10, sold at 09:30:22
  await click(first)
  // From 15.1667 to 30.3667 the middle is 22.7667, and 22.7667 - 15 = 7.7667
  expect(view().from).toBeCloseTo(7.7667, 4)
  act(() => chart().handlers.onMove(100))
  await click(first) // chosen already, and yet
  expect(view().from).toBeCloseTo(7.7667, 4)

  await click(find('.stream li button')) // 12:00 is minute 180
  expect(view()).toEqual({ from: 165, to: 195 })
})

test('goto2: what is in sight moves nothing, and neither does a click on the chart', async () => {
  await open(marketUntil(270))
  await click(find('input[name="symbol"][value="2330"]'))
  act(() => chart().handlers.onZoom(9, 20))
  act(() => chart().handlers.onMove(-100)) // 09:00 to 09:30
  await click(all('.alerts tbody tr').at(-1)!)
  expect(view()).toEqual({ from: 0, to: 30 })
  act(() => chart().handlers.onMove(25)) // the alert is out of sight, its sale is not
  await act(async () => chart().handlers.onPick({ kind: 'alert', id: SAMPLE_DAY[0]!.alert_id }))
  expect(view()).toEqual({ from: 25, to: 55 })
})

test('minute1: one minute or five, with the same part in sight and the same alert', async () => {
  await open(marketUntil(98))
  await click(all('.alerts tbody tr').at(-1)!)
  act(() => chart().handlers.onZoom(6, 80))
  const before = view()
  const pressed = () => all('.chart [aria-pressed="true"]').map((each) => each.textContent)
  expect(pressed()).toEqual(['5m'])
  expect(chart().scene.candles).toHaveLength(20) // 98 / 5, and the last one is not full

  await click(tool('1m'))
  expect(pressed()).toEqual(['1m'])
  expect(chart().scene.candles).toHaveLength(98)
  expect(chart().scene.session.candle_minutes).toBe(1)
  expect(view()).toEqual(before)
  expect(chart().scene.alerts.filter((mark) => mark.open).map((mark) => mark.id)).toEqual([SAMPLE_DAY[0]!.alert_id])
  expect(find('.readout').textContent).toContain('09:15–09:16') // the minute of the alert

  await click(tool('5m'))
  expect(view()).toEqual(before)
  expect(find('.readout').textContent).toContain('09:15–09:20')
})

test('minute2: the server adds up the candles, the page only shows them', async () => {
  // Minutes that do not fit to the candle of five minutes. The page must not know better.
  const odd = { ...symbolWith('2330', [candle('09:00', [1, 2, 1, 2])]), minute_candles: [candle('09:00', [7, 9, 7, 8])] }
  await open({ ...MARKET, symbols: [odd] })
  expect(chart().scene.candles).toEqual(odd.candles)
  await click(tool('1m'))
  expect(chart().scene.candles).toEqual(odd.minute_candles)
})

test('minute3: the figures of the news that was clicked, for candles of both lengths', async () => {
  const market = marketUntil(98)
  const quiet = market.symbols.map((each) => ({
    ...each,
    minute_candles: each.minute_candles.filter((_, minute) => minute !== 40), // no tick from 09:40 to 09:41
  }))
  const news = [newsItem('N05', '09:33:20', '2317'), newsItem('N06', '09:40:30', '2317')]
  await open({ ...market, symbols: quiet, news })
  const [sixth, fifth] = all('.stream li button') as [HTMLElement, HTMLElement]
  const line = () => find('.readout').textContent!
  await click(all('.alerts tbody tr').at(-1)!)
  await click(fifth)
  expect(line()).toContain('09:30–09:35')
  await click(tool('1m'))
  expect(line()).toContain('09:33–09:34')
  expect(line()).toContain('1,055')

  // Not the minute before or after, whose figures would look like those of the news.
  await click(sixth)
  expect(line()).toMatch(/^09:40–09:41 TST\D*$/)
  await click(tool('5m'))
  expect(line()).toContain('09:40–09:45')
  expect(line()).toContain('1,055')
})

test('viet2: the new labels are there in Vietnamese', async () => {
  await open(undefined, alertsUntil(20))
  await click(find('button[lang="vi"]'))
  act(() => chart().handlers.onZoom(9, 0))
  for (const name of ['Phóng to', 'Thu nhỏ', 'Cả phiên', 'Mới nhất']) expect(tool(name), name).toBeDefined()
  expect(find('.table .show-more').textContent).toBe('Xem thêm · 15')
})
