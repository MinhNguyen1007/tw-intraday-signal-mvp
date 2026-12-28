// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPriceChart } from './chart.ts'
import type { Alert, Candle, Market } from './messages.ts'
import { sceneOf } from './scene.ts'
import { MARKET, SAMPLE_DAY, candle, newsItem, symbolWith } from './testData.ts'
import type { View } from './view.ts'

// Where chart.ts draws when the chart shows a part of the session, for candles of 1 and 5 minutes.
// The library is replaced by one that places a candle the way the real one does: the range that it
// is given fills the width, and the middle of its last candle lies half a candle before the end.

interface Layer {
  attached: (to: { requestUpdate: () => void }) => void
  paneViews: () => View_[]
  timeAxisPaneViews: () => View_[]
  priceAxisViews: () => { visible: () => boolean; text: () => string; coordinate: () => number }[]
}
type View_ = { renderer: () => { draw: (target: object) => void } }
type Range = { priceRange: { minValue: number; maxValue: number } | null }
interface SeriesOptions {
  lastValueVisible?: boolean
  priceFormat?: { tickmarksFormatter?: (values: number[]) => string[] }
  autoscaleInfoProvider?: (original: () => Range | null) => Range | null
}
interface Scale {
  scaleMargins?: { top: number; bottom: number }
  tickMarkDensity?: number
}
type Point = { time: number; value?: number; open?: number }

const { library, WIDTH, HEIGHT } = vi.hoisted(() => ({
  library: {
    layers: [] as unknown[],
    data: [] as unknown[][], // what each series was given
    range: { from: 0, to: 0 },
    click: (_: object) => {},
    options: [] as SeriesOptions[], // of each series
    scales: [] as Scale[], // the one of each series
    heights: [200, 200], // of the two panes
    cleared: 0, // how often the lines under the finger were taken away
  },
  WIDTH: 808, // 800, and 8 that stay free after the last candle
  HEIGHT: 200,
}))
vi.mock('lightweight-charts', () => {
  const series = (_: unknown, options: object) => {
    library.options.push(options)
    const index = library.data.push([]) - 1
    const scale = { applyOptions: (next: Scale) => (library.scales[index] = { ...library.scales[index], ...next }) }
    return {
      setData: (data: unknown[]) => (library.data[index] = data),
      priceScale: () => scale,
      priceToCoordinate: (price: number) => (1100 - price) * 2,
      attachPrimitive: (layer: Layer) => {
        library.layers.push(layer)
        layer.attached({ requestUpdate: () => {} })
      },
    }
  }
  const panes = [0, 1].map((i) => ({ getHeight: () => library.heights[i], setStretchFactor: () => {} }))
  const timeScale = {
    logicalToCoordinate: (index: number) => {
      const { from, to } = library.range
      const spacing = WIDTH / (to - from + 1)
      return WIDTH - (to - index + 0.5) * spacing
    },
    width: () => WIDTH,
    setVisibleLogicalRange: (range: { from: number; to: number }) => (library.range = range),
    subscribeSizeChange: () => {},
  }
  return {
    ...{ CandlestickSeries: 1, HistogramSeries: 2, ColorType: {}, CrosshairMode: {}, LineStyle: {} },
    createChart: () => ({
      addSeries: series,
      panes: () => panes,
      timeScale: () => timeScale,
      applyOptions: () => {},
      subscribeClick: (listener: (event: object) => void) => (library.click = listener),
      subscribeCrosshairMove: () => {},
      clearCrosshairPosition: () => library.cleared++,
      remove: () => {},
    }),
  }
})

const NAMES = ['up', 'down', 'candle', 'buy', 'sell', 'unknown', 'ink', 'soft', 'line', 'grid', 'trade', 'accent', 'accent-tint']
const onPick = vi.fn()
let chart: ReturnType<typeof createPriceChart>

beforeEach(() => {
  library.layers = []
  library.data = []
  library.options = []
  library.scales = []
  library.heights = [HEIGHT, HEIGHT]
  library.cleared = 0
  onPick.mockClear()
  document.body.innerHTML = '<div></div>'
  const place = document.querySelector('div')!
  for (const name of NAMES) place.style.setProperty(`--${name}`, name)
  chart = createPriceChart(place, { onHover: () => {}, onPick, onZoom: () => {}, onMove: () => {} })
})

/** Everything that is filled or written, with its color and the x of its first point. */
function drawn() {
  const fills: { color: string; x: number; corners: number }[] = []
  const texts: { text: string; x: number }[] = []
  const draw = (views: View_[]) => {
    let path: number[] = []
    const state: Record<string, unknown> = { strokeStyle: '', fillStyle: '' }
    const canvas = new Proxy(state, {
      get: (_, name: string) =>
        name in state
          ? state[name]
          : (...args: never[]) => {
              if (name === 'beginPath') path = []
              if (name === 'moveTo' || name === 'lineTo') path.push(args[0]!)
              if (name === 'arc') path = [args[0]!, -1] // a circle, not a figure with corners
              if (name === 'fill' && path.length) fills.push({ color: String(state.fillStyle), x: path[0]!, corners: path.length })
              if (name === 'fillText') texts.push({ text: args[0]!, x: args[1]! })
              if (name === 'measureText') return { width: String(args[0]).length * 6 }
            },
    })
    const space = { context: canvas, mediaSize: { width: WIDTH, height: HEIGHT } }
    const target = { useMediaCoordinateSpace: (paint: (space: object) => void) => paint(space) }
    for (const each of views) each.renderer().draw(target)
  }
  const [prices, volumes] = library.layers as [Layer, Layer]
  draw(prices.paneViews())
  draw(volumes.paneViews())
  const onPanes = texts.splice(0)
  draw(prices.timeAxisPaneViews())
  return {
    triangles: fills.filter((each) => each.corners === 3).map((each) => each.x),
    news: fills.filter((each) => each.corners === 4 && each.color === 'ink').map((each) => each.x),
    all: fills.map((each) => each.x),
    labels: onPanes.filter(({ text }) => text.startsWith('Net')),
    times: texts,
  }
}

const clockAt = (minute: number) =>
  `${String(9 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const candlesOf = (length: 1 | 5, until: number): Candle[] =>
  Array.from({ length: Math.ceil(until / length) }, (_, i) => candle(clockAt(i * length), [1055, 1065, 1045, 1060]))

/** The chart of 2330 with candles until this minute. */
function sceneWith(length: 1 | 5, until: number, alerts: Alert[], open: string | null = null, changes: Partial<Market> = {}) {
  const market = { ...MARKET, candle_minutes: length, symbols: [symbolWith('2330', candlesOf(length, until))], ...changes }
  return sceneOf(market, market.symbols[0]!, alerts, open, null)
}
const view = (from: number, to: number): View => ({ from, to })
const about = (numbers: number[]) => numbers.map((each) => expect.closeTo(each, 6))
const FIRST = SAMPLE_DAY[0]! // 09:15:10, bought at 09:15:12, sold at 09:30:22
const LAST = SAMPLE_DAY[6]! // 13:25:00

describe.each([1, 5] as const)('with candles of %i minutes', (length) => {
  test('place1: an alert stands at its second at every zoom', () => {
    // 40 minutes on 800 pixels are 20 for a minute. 09:15:10 is minute 15.1667.
    // From 09:00: 15.1667 * 20 = 303.33. From 09:10: 5.1667 * 20 = 103.33.
    chart.show(sceneWith(length, 270, [FIRST]), view(0, 40))
    expect(drawn().triangles).toEqual(about([303.3333333]))
    chart.show(sceneWith(length, 270, [FIRST]), view(10, 50))
    expect(drawn().triangles).toEqual(about([103.3333333]))
    // The whole session: 800 / 270 = 2.963 for a minute, 15.1667 * 2.963 = 44.94
    chart.show(sceneWith(length, 270, [FIRST]))
    expect(drawn().triangles).toEqual(about([44.9382716]))
  })

  test('place2: news stands at its second, and only what came before 09:00 at the left edge', () => {
    const news = [newsItem('N01', '08:45:00', '2330'), newsItem('N02', '09:10:00', '2330'), newsItem('N04', '09:18:00', '2330')]
    chart.show(sceneWith(length, 270, [], null, { news }), view(0, 40))
    // A mark that would be cut in half at 0 is moved to 6. 10 * 20 = 200, 18 * 20 = 360.
    expect(drawn().news).toEqual(about([6, 200, 360]))
    // From 09:15 the first two are out of sight. They must not gather at the left edge.
    chart.show(sceneWith(length, 270, [], null, { news }), view(15, 55))
    const [first, second, third] = drawn().news
    expect(first).toBeLessThan(-200) // 15 minutes to the left
    expect(second).toBeCloseTo(-100, 6) // 5 * 20
    expect(third).toBeCloseTo(60, 6) // 3 * 20
  })

  test('place3: a click hits the mark where it is drawn', () => {
    chart.show(sceneWith(length, 270, [FIRST]), view(10, 50))
    // A BUY stands 11 pixels below its candle, whose low is 1045: (1100 - 1045) * 2 + 11 = 121
    library.click({ point: { x: 104, y: 121 }, paneIndex: 0 })
    expect(onPick).toHaveBeenLastCalledWith({ kind: 'alert', id: FIRST.alert_id })
    onPick.mockClear()
    library.click({ point: { x: 45, y: 121 }, paneIndex: 0 }) // where it was before zooming
    expect(onPick).not.toHaveBeenCalled()
  })

  test('future1: nothing is drawn from after the session time, at any zoom', () => {
    // It is 09:18:08, minute 18.1333. The candle of that minute is the last one.
    const now = 18 + 8 / 60
    const scene = sceneWith(length, now, [FIRST], null, { news: MARKET.news })
    const latest = Date.parse(MARKET.session_time_tst!) / 1000
    for (let span = 30; span <= 270; span += 15) {
      for (let from = 0; from <= Math.min(270 - span, 15); from += 5) {
        chart.show(scene, view(from, from + span))
        const edge = ((now - from) * 800) / span // where the session time is
        const news = drawn().news
        expect(news).toHaveLength(3) // N01, N02 and N04 are out, and nothing else
        expect(Math.max(...news)).toBeLessThanOrEqual(Math.max(edge, 6) + 1e-6)
        expect(Math.max(...drawn().triangles)).toBeLessThanOrEqual(edge)

        for (const data of library.data as Point[][]) {
          // A later period may have a place on the axis, but never a price or a volume.
          const later = data.filter(({ time }) => time > latest)
          expect(later.every((point) => !point.open && !point.value)).toBe(true)
        }
      }
    }
  })

  test('future2: the prices on the axis come from known candles only', () => {
    chart.show(sceneWith(length, 18.2, []), view(0, 30))
    const priced = (library.data as Point[][]).flat().filter((point) => point.open)
    expect(priced).toHaveLength(length === 1 ? 19 : 4) // 09:00 to 09:18, or 09:00 to 09:15
  })

  test('label1: the net return is only there while its trade is in sight', () => {
    chart.show(sceneWith(length, 270, [FIRST], FIRST.alert_id), view(0, 40))
    expect(drawn().labels.map(({ text }) => text)).toEqual(['Net -1.5081%'])
    // From 09:20 to 09:50 the alert is out of sight, but its sale at 09:30:22 is not.
    chart.show(sceneWith(length, 270, [FIRST], FIRST.alert_id), view(20, 50))
    expect(drawn().labels).toHaveLength(1)
    chart.show(sceneWith(length, 270, [FIRST], FIRST.alert_id), view(60, 100))
    expect(drawn().labels).toEqual([])
  })

  test('label2: neither is the time of an open alert that is out of sight', () => {
    const times = () => drawn().times.map(({ text }) => text)
    chart.show(sceneWith(length, 270, [FIRST], FIRST.alert_id), view(0, 40))
    expect(times()).toContain('09:15:10')
    chart.show(sceneWith(length, 270, [FIRST], FIRST.alert_id), view(60, 100))
    expect(times()).not.toContain('09:15:10')
  })
})

test('place4: changing the candles moves no mark', () => {
  const places = ([1, 5] as const).map((length) => {
    chart.show(sceneWith(length, 270, [FIRST, LAST]), view(3, 270))
    return drawn().triangles
  })
  expect(places[0]).toEqual(about(places[1]!))
})

describe.each(['Asia/Ho_Chi_Minh', 'America/New_York', 'Pacific/Kiritimati'])('on a computer in %s', (zone) => {
  test('axis1: the times below a part of the session are TST, each at its place', () => {
    vi.stubEnv('TZ', zone)
    chart.show(sceneWith(1, 270, []), view(10, 50))
    // 40 minutes have room for a time every 5 minutes: 800 / 9 = 89 pixels for each.
    const times = drawn().times
    expect(times.map(({ text }) => text)).toEqual([
      ...['09:10', '09:15', '09:20', '09:25', '09:30', '09:35', '09:40', '09:45', '09:50'],
    ])
    // 09:30 is minute 30: (30 - 10) * 20 = 400 is the middle of 5 letters of 6 pixels.
    expect(times[4]!.x).toBeCloseTo(400 - 15, 6)
    vi.unstubAllEnvs()
  })
})

test('axis2: the closer the look, the more times', () => {
  const times = (from: number, to: number) => {
    chart.show(sceneWith(5, 270, []), view(from, to))
    return drawn().times.map(({ text }) => text)
  }
  // 270 minutes: every half hour is 10 times. Every quarter would be 19, 42 pixels for each.
  expect(times(0, 270)).toHaveLength(10)
  expect(times(0, 270).slice(0, 2)).toEqual(['09:00', '09:30'])
  expect(times(60, 180)).toEqual(['10:00', '10:15', '10:30', '10:45', '11:00', '11:15', '11:30', '11:45', '12:00'])
})

test('tag1: the price on the axis is the newest one, also when its candle is out of sight', () => {
  // The library would write the last price in sight there, next to a line at the newest price.
  expect(library.options[0]!.lastValueVisible).toBe(false)
  const candles = [candle('09:00', [1050, 1055, 1050, 1050]), candle('10:00', [1060, 1075, 1060, 1070])]
  const market = { ...MARKET, symbols: [symbolWith('2330', candles)] }
  const scene = sceneOf(market, market.symbols[0]!, [], null, null)
  const tags = () => (library.layers[0] as Layer).priceAxisViews().filter((tag) => tag.visible())
  for (const [from, to] of [[0, 270], [0, 30]] as const) {
    chart.show(scene, view(from, to))
    // (1100 - 1070) * 2 = 60 pixels from the top
    expect(tags().map((tag) => [tag.text(), tag.coordinate()])).toEqual([['1,070', 60]])
  }
  chart.show({ ...scene, candles: [] }, view(0, 270))
  expect(tags()).toEqual([]) // no price yet
})

test('tag2: a newest price far above or below the part in sight has no tag', () => {
  // The pane is 200 pixels high: 1100 stands at 0 and 1000 at 200.
  const priced = (last: number) => {
    const market = { ...MARKET, symbols: [symbolWith('2330', [candle('09:00', [last, last, last, last])])] }
    chart.show(sceneOf(market, market.symbols[0]!, [], null, null), view(0, 270))
    return (library.layers[0] as Layer).priceAxisViews().filter((tag) => tag.visible()).length
  }
  expect([1050, 1101, 999].map(priced)).toEqual([1, 0, 0])
})

/** What the library is to write at these prices, one after the other. */
const figuresAt = (prices: number[]) => library.options[0]!.priceFormat!.tickmarksFormatter!(prices)
const showLast = (last: number) => {
  const market = { ...MARKET, symbols: [symbolWith('2330', [candle('09:00', [1050, 1050, 1050, last])])] }
  chart.show(sceneOf(market, market.symbols[0]!, [], null, null), view(0, 270))
}

test('tag3: a price that the tag would cover is left out, and all others stay', () => {
  // The tag is 17 pixels high and a figure 12, so 8.5 + 6 = 14.5 from middle to middle is too
  // close. A price is 2 pixels: 1070 stands at 60, 1077 at 46 and 1078 at 44.
  showLast(1070)
  expect(figuresAt([1060, 1062, 1063, 1070, 1077, 1078, 1080])).toEqual(['1,060', '1,062', '', '', '', '1,078', '1,080'])
  showLast(1055) // the next price, so others are free
  expect(figuresAt([1050, 1055, 1060, 1070, 1077])).toEqual(['', '', '', '1,070', '1,077'])
})

test('tag4: at the edge the tag moves inwards, and what counts is where it is then', () => {
  // 1099 stands at 2, but the library draws the whole tag, so its middle is at 8.5.
  // 1089 stands at 22 and is 13.5 away, 1088 stands at 24 and is 15.5 away.
  showLast(1099)
  expect(figuresAt([1089, 1088])).toEqual(['', '1,088'])
})

test('tag5: without a tag no price is left out', () => {
  showLast(1101) // above the pane, see tag2
  expect(figuresAt([1100, 1095])).toEqual(['1,100', '1,095'])
})

/** What was asked of the scale of the volume. */
const volumeScale = () => {
  const { scaleMargins, tickMarkDensity } = library.scales.find((scale) => scale?.tickMarkDensity)!
  return { ...scaleMargins!, gap: Math.ceil(12 * tickMarkDensity!) }
}

/** Where the axis ends if this is the highest volume in sight. */
const topFor = (most: number) =>
  library.options[1]!.autoscaleInfoProvider!(() => ({ priceRange: { minValue: 0, maxValue: most } }))!.priceRange!.maxValue

test('volume3: with no candle in sight there is no axis to change', () => {
  const provider = library.options[1]!.autoscaleInfoProvider!
  expect(provider(() => null)).toBeNull()
  expect(provider(() => ({ priceRange: null }))).toEqual({ priceRange: null })
})

test('volume1: whatever the volumes are, the axis has a figure above 0', () => {
  // The rule of the library: a figure at every step, and the steps are 1, 2, 2.5, 4 or 5 with
  // zeros. It takes the smallest one that is `gap` pixels high, and writes only whole figures.
  const steps = [100, 1_000, 10_000].flatMap((zeros) => [1, 2, 2.5, 4, 5].map((each) => each * zeros))
  // 42 is the lowest there is, in a window of 600 pixels. Below 37 two figures would touch.
  for (const height of [38, 42, 49, 52, 60, 69, 90, 132]) {
    library.heights = [160, height]
    chart.show(sceneWith(5, 270, []), view(0, 270))
    const { top, bottom, gap } = volumeScale()
    const columns = height * (1 - top - bottom)
    const zero = height * (1 - bottom)
    expect(zero).toBeCloseTo(height - 17, 6) // the news stands below it
    for (let most = 1_000; most < 10_000; most *= 1.01) {
      const highest = topFor(most) // the axis may end above the highest column
      expect(highest / most).toBeGreaterThanOrEqual(1)
      expect(highest / most).toBeLessThan(height < 49 ? 2 : 1.05)
      const step = steps.find((each) => (each * columns) / highest >= gap)!
      expect(zero - (step * columns) / highest, `${height} ${most}`).toBeGreaterThanOrEqual(6) // half a figure
    }
  }
})

test('volume2: a window that only gets lower or higher moves the axis too', async () => {
  let resized = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(listener: () => void) {
      resized = listener
    }
    observe() {}
    disconnect() {
      resized = () => {}
    }
  })
  const place = document.querySelector('div')!
  chart = createPriceChart(place, { onHover: () => {}, onPick, onZoom: () => {}, onMove: () => {} })
  chart.show(sceneWith(5, 270, []), view(0, 270))
  library.scales.length = 0
  library.heights = [160, 50]
  resized()
  await new Promise((done) => requestAnimationFrame(done))
  expect(50 * volumeScale().bottom).toBeCloseTo(17, 6)

  library.scales.length = 0
  resized()
  chart.remove() // before the next picture
  await new Promise((done) => requestAnimationFrame(done))
  expect(library.scales).toEqual([])
  vi.unstubAllGlobals()
})

test('finger1: another alert or symbol ends what a finger has left on the chart', () => {
  chart.show(sceneWith(5, 270, SAMPLE_DAY), view(0, 270))
  chart.show(sceneWith(5, 270, SAMPLE_DAY), view(0, 90)) // only another part of the same
  expect(library.cleared).toBe(0)
  chart.show(sceneWith(5, 270, SAMPLE_DAY, FIRST.alert_id), view(0, 90))
  expect(library.cleared).toBe(1)
  const { news: _, ...scene } = sceneWith(5, 270, SAMPLE_DAY, FIRST.alert_id)
  chart.show({ ...scene, news: [{ id: 'N02', position: 1.5, clock: '09:10:00', inSession: true, open: true }] }, view(0, 90))
  expect(library.cleared).toBe(2) // and so does a piece of news
})
