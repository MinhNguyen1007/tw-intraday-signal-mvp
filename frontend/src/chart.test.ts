// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from 'vitest'
import { createPriceChart } from './chart.ts'
import type { Alert } from './messages.ts'
import { type Scene, sceneOf } from './scene.ts'
import { MARKET, SAMPLE_DAY, alertWith, candle, newsItem, symbolWith } from './testData.ts'

// What chart.ts draws itself: marks, trades and labels. The library is replaced by one in which
// a candle is 15 pixels wide and a price step of 1 is 2 pixels high. The canvas notes down every
// line, dot and text with its color, and the colors have their names here.

interface Layer {
  attached: (to: { requestUpdate: () => void }) => void
  paneViews: () => { renderer: () => { draw: (target: object) => void } }[]
}
const { library, WIDTH, HEIGHT, xOf, yOf } = vi.hoisted(() => ({
  library: { layers: [] as unknown[], move: (_: object) => {}, click: (_: object) => {} },
  WIDTH: 54 * 15,
  HEIGHT: 200,
  xOf: (position: number) => position * 15 + 7.5,
  yOf: (price: number) => (1100 - price) * 2,
}))
vi.mock('lightweight-charts', () => {
  const scale = { applyOptions: () => {} }
  const series = () => ({
    setData: () => {},
    priceScale: () => scale,
    priceToCoordinate: yOf,
    attachPrimitive: (layer: Layer) => {
      library.layers.push(layer)
      layer.attached({ requestUpdate: () => {} })
    },
  })
  const pane = { getHeight: () => HEIGHT, setStretchFactor: () => {} }
  const timeScale = {
    logicalToCoordinate: xOf,
    width: () => WIDTH,
    setVisibleLogicalRange: () => {},
    subscribeSizeChange: () => {},
  }
  return {
    ...{ CandlestickSeries: 1, HistogramSeries: 2, ColorType: {}, CrosshairMode: {}, LineStyle: {} },
    createChart: () => ({
      addSeries: series,
      panes: () => [pane, pane],
      timeScale: () => timeScale,
      applyOptions: () => {},
      subscribeClick: (listener: (event: object) => void) => (library.click = listener),
      subscribeCrosshairMove: (listener: (event: object) => void) => (library.move = listener),
      clearCrosshairPosition: () => {},
      remove: () => {},
    }),
  }
})

const NAMES = ['up', 'down', 'candle', 'buy', 'sell', 'unknown', 'ink', 'soft', 'line', 'grid', 'trade', 'accent', 'accent-tint']
const onHover = vi.fn()
const onPick = vi.fn()
let chart: ReturnType<typeof createPriceChart>

beforeEach(() => {
  library.layers = []
  onHover.mockClear()
  onPick.mockClear()
  document.body.innerHTML = '<div></div>'
  const place = document.querySelector('div')!
  for (const name of NAMES) place.style.setProperty(`--${name}`, name)
  chart = createPriceChart(place, { onHover, onPick, onZoom: () => {}, onMove: () => {} })
})

/** Draws the pane of the prices and says what is on it. */
function drawn() {
  const texts: { text: string; x: number; y: number }[] = []
  const strokes: { color: string; points: number[] }[] = []
  let path: number[] = []
  const state = { strokeStyle: '', fillStyle: '' }
  const canvas = new Proxy(state as Record<string, unknown>, {
    get: (_, name: string) => {
      if (name in state) return state[name as keyof typeof state]
      return (...args: never[]) => {
        if (name === 'beginPath') path = []
        if (name === 'moveTo' || name === 'lineTo' || name === 'arc') path.push(...(args as number[]).slice(0, 2))
        if (name === 'stroke') strokes.push({ color: state.strokeStyle, points: path })
        if (name === 'fillText') texts.push({ text: args[0]!, x: args[1]!, y: args[2]! })
        if (name === 'measureText') return { width: String(args[0]).length * 6 }
      }
    },
  })
  const target = {
    useMediaCoordinateSpace: (draw: (space: object) => void) =>
      draw({ context: canvas, mediaSize: { width: WIDTH, height: HEIGHT } }),
  }
  for (const view of (library.layers[0] as Layer).paneViews()) view.renderer().draw(target)
  return {
    labels: texts.filter(({ text }) => text.startsWith('Net')),
    /** The color of the line from the buy to the sale of an alert. */
    trade: ({ simulation }: Alert) => {
      const { entry_price: price, entry_time_tst: time } = simulation
      const x = xOf((Date.parse(time!) - Date.parse('2026-12-23T09:00:00+08:00')) / 300_000 - 0.5)
      return strokes.findLast(({ points: [x1, y1, x2] }) => x1 === x && y1 === yOf(price!) && x2! > x)?.color
    },
  }
}

// 2330 goes from 1045 to 1090. Between 09:00 and 13:30 there is a candle for every period.
const candles = Array.from({ length: 54 }, (_, i) => {
  const minutes = 9 * 60 + i * 5
  const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  return candle(time, [1055, 1065, 1045, 1060])
})
// Two alerts about 2330 whose trades are over.
const first = SAMPLE_DAY[0]!
const second = alertWith(SAMPLE_DAY[5]!, {
  ...SAMPLE_DAY[5]!.simulation,
  entry_time_tst: '2026-12-23T12:30:11+08:00',
  exit_time_tst: '2026-12-23T12:45:20+08:00',
})
const sceneWith = (open: string | null): Scene => {
  const market = { ...MARKET, symbols: [symbolWith('2330', candles)], news: [] }
  return sceneOf(market, market.symbols[0]!, [first, second], open, null)
}
/** The mouse stands on the sale of the first alert: 09:30:22 is 1822 s, at 1050. */
const SALE = { x: xOf(1822 / 300 - 0.5), y: yOf(1050) }
const pointAt = (point: { x: number; y: number } | null) =>
  library.move(point ? { point, paneIndex: 0, time: undefined } : {})

test('net1: without a choice there is no label, and every trade is drawn lightly', () => {
  chart.show(sceneWith(null))
  const picture = drawn()
  expect(picture.labels).toEqual([])
  expect([picture.trade(first), picture.trade(second)]).toEqual(['trade', 'trade'])
})

test('net2: the open alert has its label and a strong line, the other one has not', () => {
  chart.show(sceneWith(second.alert_id))
  const picture = drawn()
  expect(picture.labels.map(({ text }) => text)).toEqual(['Net -1.0304%'])
  expect([picture.trade(first), picture.trade(second)]).toEqual(['trade', 'accent'])
})

test('net3: the mouse shows the label of a trade, next to that of the open one', () => {
  chart.show(sceneWith(second.alert_id))
  pointAt(SALE)
  const picture = drawn()
  expect(picture.labels.map(({ text }) => text).sort()).toEqual(['Net -1.0304%', 'Net -1.5081%'])
  expect([picture.trade(first), picture.trade(second)]).toEqual(['ink', 'accent'])
  pointAt(null)
  expect(drawn().labels.map(({ text }) => text)).toEqual(['Net -1.0304%'])
})

test('net4: the label covers no candle while there is room above or below them', () => {
  chart.show(sceneWith(first.alert_id))
  const [label] = drawn().labels
  // All candles go from 1045 to 1065, so from 110 down to 70 pixels. The text is 18 high.
  const [top, bottom] = [label!.y - 9.5, label!.y + 8.5]
  expect(bottom <= yOf(1065) || top >= yOf(1045)).toBe(true)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(bottom).toBeLessThanOrEqual(HEIGHT)
})

test('net5: a trade that is still open has no label', () => {
  const market = { ...MARKET, symbols: [symbolWith('2330', candles)], news: [] }
  const holding = { ...first, simulation: { ...first.simulation, exit_time_tst: null, exit_price: null, net_return_pct: null } }
  chart.show(sceneOf(market, market.symbols[0]!, [holding], first.alert_id, null))
  expect(drawn().labels).toEqual([])
})

test('net6: a click on a mark chooses its alert', () => {
  chart.show(sceneWith(null))
  library.click({ point: SALE, paneIndex: 0 })
  expect(onPick).toHaveBeenCalledWith({ kind: 'alert', id: first.alert_id })
})

test('hover1: the mouse on news shows the candle of its second, and none for news from before 09:00', () => {
  const news = [newsItem('N01', '08:45:00', '2330'), newsItem('N04', '10:04:59', '2330')]
  const market = { ...MARKET, symbols: [symbolWith('2330', candles)], news }
  chart.show(sceneOf(market, market.symbols[0]!, [], null, null))
  // 10:04:59 is 3899 s, at the end of its candle. The mouse is on the edge of the next one.
  const on = (x: number, time: string) =>
    library.move({ point: { x, y: HEIGHT - 8.5 }, paneIndex: 1, time: Date.parse(`2026-12-23T${time}+08:00`) / 1000 })
  on(xOf(3899 / 300 - 0.5) + 2, '10:05:00')
  expect(onHover).toHaveBeenLastCalledWith('2026-12-23T10:00:00+08:00')
  on(6, '09:00:00') // where the mark of 08:45 stands
  expect(onHover).toHaveBeenLastCalledWith(null)
})

test('tap2: a tap on the last candle chooses it while news is open', () => {
  const news = [newsItem('N04', '09:18:00', '2330')]
  const market = { ...MARKET, symbols: [symbolWith('2330', candles)], news }
  chart.show(sceneOf(market, market.symbols[0]!, [], null, 'N04'))
  library.click({ point: { x: 700, y: 5 }, paneIndex: 0, time: Date.parse(candles.at(-1)!.time_tst) / 1000 })
  expect(onHover).toHaveBeenLastCalledWith(candles.at(-1)!.time_tst)
})

test('tap1: a tap on the last candle follows the newest one, unless an alert is open', () => {
  const event = { point: { x: 700, y: 5 }, paneIndex: 0, time: Date.parse(candles.at(-1)!.time_tst) / 1000 }
  chart.show(sceneWith(null))
  library.click(event)
  expect(onHover).toHaveBeenLastCalledWith(null)
  chart.show(sceneWith(first.alert_id)) // now null would mean the candle of the alert
  library.click(event)
  expect(onHover).toHaveBeenLastCalledWith(candles.at(-1)!.time_tst)
})
