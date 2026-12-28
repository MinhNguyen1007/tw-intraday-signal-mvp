// What the chart has to draw, and where. No drawing here: that is chart.ts.
//
// The library knows only whole candles. An alert or a piece of news happens inside of one, so
// every place is given as a position: 0 is the middle of the first candle, 1 of the second.

import { formatClock, formatPercent } from './format.ts'
import type { Alert, Candle, Market, MarketSymbol } from './messages.ts'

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
      const candle = candleAt(alert.timestamp_tst, candles, market)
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
        open: item.id === openNews,
      })),
  }
}

/** Before and after the session there is no axis, so what happened there stands at its end. */
export function positionOf(time: string, session: Session): number {
  const { open, count, length } = periods(session)
  return Math.min(Math.max((Date.parse(time) - open) / length, 0), count) - 0.5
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

function candleAt(time: string, candles: Candle[], session: Session): Candle | undefined {
  const { count } = periods(session)
  const index = Math.min(Math.floor(positionOf(time, session) + 0.5), count - 1)
  return candles.find((candle) => positionOf(candle.time_tst, session) + 0.5 === index)
}

function periods({ session_open_tst: open, session_close_tst: close, candle_minutes }: Session) {
  if (open === null || close === null) return { open: 0, count: 0, length: MINUTE }
  const length = candle_minutes * MINUTE
  const start = Date.parse(open)
  return { open: start, count: Math.ceil((Date.parse(close) - start) / length), length }
}
