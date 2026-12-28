import { afterEach, describe, expect, test, vi } from 'vitest'
import { formatPeriod } from './format.ts'
import type { Alert, Market } from './messages.ts'
import { type Box, apart, axisLabels, candleAt, freeSpot, positionOf, sceneOf, slotsOf } from './scene.ts'
import { HOLDING, MARKET, RAISED, SAMPLE_DAY, alertWith, candle, newsItem, symbolWith } from './testData.ts'

// Where everything stands on the chart. A position is counted in candles of five minutes: 0 is
// the middle of the first one, so the session begins at -0.5 and ends at 53.5.

const at = (time: string) => positionOf(`2026-12-23T${time}+08:00`, MARKET)

afterEach(() => vi.unstubAllEnvs())

test('place1: a moment stands exactly where it belongs, also inside a candle', () => {
  expect(at('09:00:00')).toBe(-0.5) // the left edge of the first candle
  expect(at('09:02:30')).toBe(0) // its middle: 150 s of 300 s
  expect(at('09:05:00')).toBe(0.5)
  // The first alert: 15 min 10 s = 910 s. 910 / 300 - 0.5 = 2.5333
  expect(at('09:15:10')).toBeCloseTo(2.5333, 4)
  // Two pieces of news in one candle do not lie on each other: 1080 / 300 - 0.5 = 3.1
  expect(at('09:18:00')).toBeCloseTo(3.1, 10)
  expect(at('13:30:00')).toBe(53.5) // 270 min / 5 = 54 candles
})

test('place2: what came out before the session stands at the left edge', () => {
  expect(at('08:45:00')).toBe(-0.5)
})

test('place3: a time in another timezone is the same moment', () => {
  expect(positionOf('2026-12-23T01:15:10Z', MARKET)).toBe(at('09:15:10'))
})

test('place4: a mark at the edge of two candles belongs to the one that has its tick', () => {
  const candles = ['09:10', '09:15', '13:25'].map((start) => candle(start, [1, 1, 1, 1], [1, 0, 0]))
  const start = (time: string) => candleAt(at(time), candles, MARKET)?.time_tst.slice(11, 16)
  // On a laptop 09:15:10 is half a pixel to the right of the edge. The mouse would hit either.
  expect(start('09:14:59')).toBe('09:10')
  expect(start('09:15:00')).toBe('09:15')
  expect(start('09:15:10')).toBe('09:15')
  expect(start('13:30:00')).toBe('13:25') // there is no candle from 13:30
  expect(start('09:20:00')).toBeUndefined() // no trade there
})

test('apart1: two times below the chart that would cover each other move aside', () => {
  // 20 too close, plus 4 of air: 12 for each
  expect(apart([{ left: 100, right: 150 }, { left: 130, right: 180 }], 300)).toEqual([
    { left: 88, right: 138 },
    { left: 142, right: 192 },
  ])
  // The order in which they come does not matter, the later time stays on the right.
  expect(apart([{ left: 130, right: 180 }, { left: 100, right: 150 }], 300)).toEqual([
    { left: 142, right: 192 },
    { left: 88, right: 138 },
  ])
})

test('apart2: at the edge only the other one gives way', () => {
  expect(apart([{ left: 0, right: 50 }, { left: 10, right: 60 }], 300)).toEqual([
    { left: 0, right: 50 },
    { left: 54, right: 104 },
  ])
  expect(apart([{ left: 240, right: 290 }, { left: 250, right: 300 }], 300)).toEqual([
    { left: 196, right: 246 },
    { left: 250, right: 300 },
  ])
})

test('apart3: times with enough room stay where they are', () => {
  const spots = [{ left: 0, right: 50 }, { left: 54, right: 104 }]
  expect(apart(spots, 300)).toEqual(spots)
  expect(apart([{ left: 0, right: 50 }], 300)).toEqual([{ left: 0, right: 50 }])
  expect(apart([], 300)).toEqual([])
})

// A label of 80 x 18 pixels next to a point at (200, 100), in a pane of 800 x 150.
const spotFor = (marks: Box[], candles: Box[], point = { x: 200, y: 100 }) =>
  freeSpot(point, { width: 80, height: 18 }, { width: 800, height: 150 }, marks, candles)
const box = (left: number, right: number, top: number, bottom: number): Box => ({ left, right, top, bottom })
const covers = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
const DOT = box(191, 209, 91, 109)

test('free1: with room around it, a label stands right next to its point', () => {
  const spot = spotFor([DOT], [])
  expect(spot.left).toBeGreaterThanOrEqual(209) // to the right of the dot
  expect(spot.left).toBeLessThan(220)
  expect(Math.abs((spot.top + spot.bottom) / 2 - 100)).toBeLessThanOrEqual(3) // and at its height
  expect([spot.right - spot.left, spot.bottom - spot.top]).toEqual([80, 18])
})

test('free2: it goes above or below candles that it would cover', () => {
  // Candles on both sides, all between 60 and 140 pixels. Below them are only 10 pixels of 150, so
  // free is what is above: 60 pixels.
  const candles = Array.from({ length: 54 }, (_, i) => box(i * 15, i * 15 + 12, 60, 140))
  const spot = spotFor([DOT], candles)
  expect(candles.some((candle) => covers(spot, candle))).toBe(false)
  expect(spot.bottom).toBeLessThanOrEqual(60)
  expect(spot.bottom).toBeGreaterThan(50) // not further away than needed
  expect(spot.left).toBeLessThanOrEqual(200)
  expect(spot.right).toBeGreaterThanOrEqual(200)
})

test('free3: it stays inside, also next to a sale at the right edge', () => {
  const spot = spotFor([box(783, 801, 1, 19)], [], { x: 792, y: 10 })
  expect(spot.right).toBeLessThanOrEqual(783)
  expect(spot.top).toBeGreaterThanOrEqual(0)
})

test('free4: without any room it covers candles rather than a mark', () => {
  const everywhere = [box(0, 800, 0, 150)]
  const spot = spotFor([DOT, box(210, 330, 80, 120)], everywhere)
  expect([DOT, box(210, 330, 80, 120)].some((mark) => covers(spot, mark))).toBe(false)
  // A pane that is lower than the label still gets one, at its top.
  expect(freeSpot({ x: 5, y: 5 }, { width: 80, height: 18 }, { width: 60, height: 10 }, [], []).top).toBe(0)
})

test('slots1: the axis has room for the whole session from the start', () => {
  const slots = slotsOf(MARKET)
  expect(slots).toHaveLength(54)
  expect(slots[0]).toBe(Date.parse('2026-12-23T01:00:00Z') / 1000)
  expect(slots[53]).toBe(Date.parse('2026-12-23T05:25:00Z') / 1000) // 13:25 in Taipei
})

describe.each(['Asia/Ho_Chi_Minh', 'America/New_York', 'Asia/Taipei', 'Pacific/Kiritimati'])(
  'on a computer in %s',
  (zone) => {
    test('axis1: the times below the chart are TST', () => {
      vi.stubEnv('TZ', zone)
      expect(axisLabels(MARKET, 60)).toEqual([
        { position: -0.5, text: '09:00' },
        { position: 11.5, text: '10:00' }, // 60 min / 5 = 12 candles later
        { position: 23.5, text: '11:00' },
        { position: 35.5, text: '12:00' },
        { position: 47.5, text: '13:00' },
      ])
      expect(axisLabels(MARKET, 30).map((label) => label.text)).toEqual([
        ...['09:00', '09:30', '10:00', '10:30', '11:00'],
        ...['11:30', '12:00', '12:30', '13:00', '13:30'],
      ])
    })

    test('axis3: so are the times of one candle', () => {
      vi.stubEnv('TZ', zone)
      expect(formatPeriod('2026-12-23T09:15:00+08:00', 5)).toBe('09:15–09:20')
      expect(formatPeriod('2026-12-23T04:55:00Z', 5)).toBe('12:55–13:00') // 04:55 + 8 h
    })

    test('axis2: the highlighted moment is given in TST too', () => {
      vi.stubEnv('TZ', zone)
      const [sample] = SAMPLE_DAY
      const { alerts, news } = sceneOf(MARKET, MARKET.symbols[1]!, [sample!], sample!.alert_id, 'N04')
      expect(alerts[0]).toMatchObject({ clock: '09:15:10', open: true })
      expect(news.find((mark) => mark.id === 'N04')).toMatchObject({ clock: '09:18:00', open: true })
    })
  },
)

// --- What is drawn ----------------------------------------------------------

/** A market in which the candle of 09:15 goes from 1045 to 1065. */
const day: Market = {
  ...MARKET,
  symbols: [
    symbolWith('2317', [candle('09:00', [185, 185, 185, 185])]),
    symbolWith('2330', [
      candle('09:15', [1055, 1065, 1045, 1060]),
      candle('13:25', [1080, 1090, 1070, 1080]),
    ]),
  ],
}
const scene = (alerts: Alert[], openAlert: string | null = null, openNews: string | null = null) =>
  sceneOf(day, day.symbols[1]!, alerts, openAlert, openNews)

test('draw1: a finished trade has entry, exit and the net return of the server', () => {
  const [mark] = scene([SAMPLE_DAY[0]!]).alerts
  expect(mark).toEqual({
    id: '2330-20261223T091510-LARGE-BUY-133',
    side: 'BUY',
    position: at('09:15:10'),
    clock: '09:15:10',
    price: 1045, // a BUY stands below its candle
    entry: { position: at('09:15:12'), price: 1060 },
    exit: { position: at('09:30:22'), price: 1050 },
    net: 'Net -1.5081%',
    open: false,
  })
})

test('draw2: a trade grows step by step, and nothing is made up before', () => {
  expect(scene([RAISED]).alerts[0]).toMatchObject({ entry: null, exit: null, net: null })
  expect(scene([HOLDING]).alerts[0]).toMatchObject({ entry: { price: 1060 }, exit: null, net: null })
})

test('draw3: a SELL stands above its candle and has no trade', () => {
  const sell = alertWith(
    { ...SAMPLE_DAY[2]!, timestamp_tst: '2026-12-23T09:16:00+08:00' },
    SAMPLE_DAY[2]!.simulation,
  )
  expect(scene([sell]).alerts[0]).toMatchObject({ side: 'SELL', price: 1065, entry: null, net: null })
})

test('draw4: only what belongs to the symbol of the chart', () => {
  const { alerts, news } = scene(SAMPLE_DAY)
  expect(alerts.every((mark) => mark.id.startsWith('2330-'))).toBe(true)
  expect(news.map((mark) => mark.id)).toEqual(['N01', 'N02', 'N04']) // N07 is about 2317
})

test('draw5: an alert waits for its candle, which arrives up to half a second later', () => {
  const later = alertWith({ alert_id: 'LATER', timestamp_tst: '2026-12-23T10:20:00+08:00' })
  expect(scene([SAMPLE_DAY[0]!, later]).alerts.map((mark) => mark.id)).toEqual([SAMPLE_DAY[0]!.alert_id])
})

test('draw6: an alert in the very last second stands at the last candle', () => {
  const last = alertWith({ timestamp_tst: '2026-12-23T13:30:00+08:00' })
  expect(scene([last]).alerts[0]).toMatchObject({ position: 53.5, price: 1070 })
})

test('draw7: only the chosen alert and the chosen news are highlighted', () => {
  const [, , , , , second, third] = SAMPLE_DAY
  const { alerts, news } = scene([SAMPLE_DAY[0]!, second!, third!], third!.alert_id, 'N02')
  expect(alerts.filter((mark) => mark.open).map((mark) => mark.id)).toEqual([third!.alert_id])
  expect(news.filter((mark) => mark.open).map((mark) => mark.id)).toEqual(['N02'])
})

test('draw9: only news from 09:00 to 13:30 belongs to a candle', () => {
  const clocks = ['08:59:59', '09:00:00', '13:29:59', '13:30:00', '13:30:01']
  const news = clocks.map((clock, i) => newsItem(`N${i}`, clock, '2330'))
  const marks = sceneOf({ ...day, news }, day.symbols[1]!, [], null, null).news
  // 13:30:00 is the closing auction, whose ticks are in the last candle.
  expect(marks.map((mark) => mark.inSession)).toEqual([false, true, true, true, false])
})

test('draw8: news from before the session keeps its real time in words', () => {
  const before = { ...day, news: [newsItem('N01', '08:45:00', '2330')] }
  expect(sceneOf(before, day.symbols[1]!, [], null, null).news).toEqual([
    { id: 'N01', position: -0.5, clock: '08:45:00', inSession: false, open: false },
  ])
})
