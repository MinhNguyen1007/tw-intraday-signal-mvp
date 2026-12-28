// What the chart has to draw, and where. No drawing here: that is chart.ts.
//
// The library knows only whole candles. An alert or a piece of news happens inside of one, so
// every place is given as a position: 0 is the middle of the first candle, 1 of the second.

import { formatClock, formatPercent } from './format.ts'
import type { Alert, Candle, Market, MarketSymbol } from './messages.ts'
import type { Day } from './view.ts'

/** The part of a Market that says how long the axis is. */
export interface Session {
  session_open_tst: string | null
  session_close_tst: string | null
  candle_minutes: number
}

export interface Place {
  position: number
  price: number
}

export interface AlertMark {
  id: string
  side: 'BUY' | 'SELL' | 'UNKNOWN'
  position: number
  clock: string
  price: number // the end of its candle that it stands at: a BUY below, all others above
  entry: Place | null
  exit: Place | null
  net: string | null
  open: boolean // its report is open
}

export interface NewsMark {
  id: string
  position: number
  clock: string
  inSession: boolean // if not, it stands at the edge, and the candle there is not its own
  open: boolean
}

export interface Scene {
  symbol: string
  session: Session
  candles: Candle[]
  alerts: AlertMark[]
  news: NewsMark[]
}

const MINUTE = 60_000
const SIDES = { BUY_AGGRESSIVE: 'BUY', SELL_AGGRESSIVE: 'SELL', UNKNOWN: 'UNKNOWN' } as const

export function sceneOf(
  market: Market,
  { symbol, candles }: MarketSymbol,
  alerts: readonly Alert[],
  openAlert: string | null,
  openNews: string | null,
): Scene {
  const place = (time: string | null, price: number | null): Place | null =>
    time === null || price === null ? null : { position: positionOf(time, market), price }

  return {
    symbol,
    session: market,
    candles,
    alerts: alerts.flatMap((alert): AlertMark[] => {
      const candle = candleAt(positionOf(alert.timestamp_tst, market), candles, market)
      // An alert is sent at once, but its candle up to half a second later.
      if (alert.symbol !== symbol || !candle) return []
      const { simulation } = alert
      const side = SIDES[alert.side]
      const net = simulation.net_return_pct
      return [
        {
          id: alert.alert_id,
          side,
          position: positionOf(alert.timestamp_tst, market),
          clock: formatClock(alert.timestamp_tst, 'TST'),
          price: side === 'BUY' ? candle.low : candle.high,
          entry: place(simulation.entry_time_tst, simulation.entry_price),
          exit: place(simulation.exit_time_tst, simulation.exit_price),
          net: net === null ? null : `Net ${formatPercent(net)}`,
          open: alert.alert_id === openAlert,
        },
      ]
    }),
    news: market.news
      .filter((item) => item.symbol === symbol)
      .map((item) => ({
        id: item.id,
        position: positionOf(item.timestamp_tst, market),
        clock: formatClock(item.timestamp_tst, 'TST'),
        inSession: isInSession(item.timestamp_tst, market),
        open: item.id === openNews,
      })),
  }
}

/** Before and after the session there is no axis, so what happened there stands at its end. */
export function positionOf(time: string, session: Session): number {
  const { open, count, length } = periods(session)
  return Math.min(Math.max((Date.parse(time) - open) / length, 0), count) - 0.5
}

function isInSession(time: string, session: Session): boolean {
  const { open, count, length } = periods(session)
  const since = Date.parse(time) - open
  return 0 <= since && since <= count * length
}

/** The same moment in minutes after the session has begun, see view.ts. */
export const minuteOf = (time: string, session: Session): number =>
  (positionOf(time, session) + 0.5) * session.candle_minutes

/** What there is to see of a symbol that has traded. */
export function dayOf({ session, candles }: Scene): Day {
  const start = minuteOf(candles.at(-1)!.time_tst, session)
  return {
    length: periods(session).count * session.candle_minutes,
    newest: { from: start, to: start + session.candle_minutes },
  }
}

/** When every candle of the session begins, in the seconds since 1970 of the library. */
export function slotsOf(session: Session): number[] {
  const { open, count, length } = periods(session)
  return Array.from({ length: count }, (_, i) => (open + i * length) / 1000)
}

/** The times below the chart. The library would write them in UTC. */
export function axisLabels(session: Session, everyMinutes: number): { position: number; text: string }[] {
  const { open, count, length } = periods(session)
  const labels = []
  for (let time = open; time <= open + count * length; time += everyMinutes * MINUTE) {
    const iso = new Date(time).toISOString()
    labels.push({ position: positionOf(iso, session), text: formatClock(iso, 'TST').slice(0, 5) })
  }
  return labels
}

/** Where two texts would cover each other, both move aside. */
export function apart<Spot extends { left: number; right: number }>(spots: Spot[], width: number): Spot[] {
  const [a, b] = spots
  if (!a || !b) return spots
  if (a.left > b.left) return apart([b, a], width).toReversed()
  const close = a.right + 4 - b.left
  if (close <= 0) return spots
  // Each goes half the way, but not over the edge. What is missing then, the other one goes.
  const left = Math.max(Math.min(close / 2, a.left), close - (width - b.right))
  return [moved(a, -left), moved(b, close - left)]
}

export interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

const STEP = 5 // pixels between two places that are tried for a label
export const FAR = 120 // and so far to each side of its point

/**
 * The place for a label that is nearest to its point and covers nothing. If there is none, it
 * covers as little as possible of the candles, and of the marks only what cannot be helped.
 */
export function freeSpot(
  point: { x: number; y: number },
  size: { width: number; height: number },
  pane: { width: number; height: number },
  marks: Box[],
  candles: Box[],
): Box {
  const lefts = placesAround(point.x - size.width / 2, FAR + size.width / 2, pane.width - size.width)
  const tops = placesAround(point.y - size.height / 2, pane.height, pane.height - size.height)
  let best: { spot: Box; costs: number[] } | null = null
  for (const left of lefts.toReversed()) { // from the right, where a label is expected
    for (const top of tops) {
      const spot = { left, top, right: left + size.width, bottom: top + size.height }
      const away = Math.hypot(
        point.x - clamp(point.x, spot.left, spot.right),
        point.y - clamp(point.y, spot.top, spot.bottom),
      )
      const slant = Math.abs(point.y - (top + spot.bottom) / 2) / 10 // at its height, if there is a choice
      const costs = [covered(spot, marks), covered(spot, candles), away + slant]
      if (!best || isLess(costs, best.costs)) best = { spot, costs }
    }
  }
  return best!.spot
}

/** Every few pixels one, at most `far` away. Those outside of the pane are moved to its edge. */
function placesAround(middle: number, far: number, last: number): number[] {
  const count = Math.ceil(far / STEP)
  const places = Array.from({ length: 2 * count + 1 }, (_, i) => clamp(middle + (i - count) * STEP, 0, last))
  return [...new Set(places)]
}

/** How many square pixels of the others lie below it. */
const covered = (spot: Box, others: Box[]) =>
  others.reduce((sum, other) => {
    const width = Math.min(spot.right, other.right) - Math.max(spot.left, other.left)
    const height = Math.min(spot.bottom, other.bottom) - Math.max(spot.top, other.top)
    return width > 0 && height > 0 ? sum + width * height : sum
  }, 0)

/** The first difference decides. */
function isLess(a: number[], b: number[]): boolean {
  const i = a.findIndex((cost, i) => cost !== b[i])
  return i >= 0 && a[i]! < b[i]!
}

export const clamp = (value: number, low: number, high: number) => Math.max(Math.min(value, high), low)

const moved = <Spot extends { left: number; right: number }>(spot: Spot, by: number): Spot => ({
  ...spot,
  left: spot.left + by,
  right: spot.right + by,
})

/** The candle that has the ticks of this moment. */
export function candleAt(position: number, candles: Candle[], session: Session): Candle | undefined {
  const index = periodAt(position, session)
  return candles.find((candle) => positionOf(candle.time_tst, session) + 0.5 === index)
}

/** When that candle begins, also if there was no tick and so there is none. */
export const candleStart = (position: number, session: Session): string =>
  new Date(slotsOf(session)[periodAt(position, session)]! * 1000).toISOString()

/** The end of the session belongs to its last candle. */
const periodAt = (position: number, session: Session) =>
  Math.min(Math.floor(position + 0.5), periods(session).count - 1)

function periods({ session_open_tst: open, session_close_tst: close, candle_minutes }: Session) {
  if (open === null || close === null) return { open: 0, count: 0, length: MINUTE }
  const length = candle_minutes * MINUTE
  const start = Date.parse(open)
  return { open: start, count: Math.ceil((Date.parse(close) - start) / length), length }
}
