// Alerts and reports for the tests, as the real server sends them for data/ticks.csv.

import type { Alert, Candle, Market, MarketSymbol, Summary } from './messages.ts'

/** Checks the type, and allows what the server sends but the page does not use. */
const sent = <T extends Alert>(alert: T): T => alert

/** The first alert of the day, sold and with a report. */
export const FIRST = sent({
  alert_id: '2330-20261223T091510-LARGE-BUY-133',
  symbol: '2330',
  side: 'BUY_AGGRESSIVE',
  rule_type: 'LARGE_PRINT',
  timestamp_tst: '2026-12-23T09:15:10+08:00',
  signal: { last_price: 1055, volume_shares: 1500, notional_twd: 1582500, print_count: 1 },
  simulation: {
    status: 'CLOSED',
    entry_time_tst: '2026-12-23T09:15:12+08:00',
    entry_price: 1060,
    exit_time_tst: '2026-12-23T09:30:22+08:00',
    exit_price: 1050,
    exit_reason: 'HOLD_ELAPSED',
    gross_return_pct: -0.9434,
    net_return_pct: -1.5081,
  },
  params: {
    notional_threshold_twd: 1000000,
    split_window_sec: 10,
    split_min_prints: 3,
    split_total_twd: 1500000,
    alert_cooldown_sec: 30,
    hold_minutes: 15,
    commission_rate: 0.001425,
    commission_discount: 0.6,
    sell_tax_rate: 0.003,
    slippage_bps: 5,
    price_limit_pct: 0.1,
  },
  report_status: 'DONE',
  verification_status: 'FALLBACK',
  delivery_status: 'MOCK',
  delivery_error: null,
})

/** The first alert with some changes. Those of `simulation` go into the simulation. */
export function alertWith(changes: object = {}, simulation: object = {}): Alert {
  return { ...FIRST, ...changes, simulation: { ...FIRST.simulation, ...simulation } }
}

const NOTHING = {
  entry_time_tst: null,
  entry_price: null,
  exit_time_tst: null,
  exit_price: null,
  exit_reason: null,
  gross_return_pct: null,
  net_return_pct: null,
}
const UNFINISHED = { report_status: 'WAITING_TRADE', verification_status: null }

/** The life of the first alert, one step after the other. */
export const RAISED = alertWith(UNFINISHED, { ...NOTHING, status: 'PENDING_ENTRY' })
export const HOLDING = alertWith(UNFINISHED, {
  ...NOTHING,
  status: 'OPEN',
  entry_time_tst: '2026-12-23T09:15:12+08:00',
  entry_price: 1060,
})
export const SOLD = alertWith({ ...UNFINISHED, report_status: 'WAITING_REPORT' })
export const WRITING = alertWith({ ...UNFINISHED, report_status: 'GENERATING' })

/** An alert that is only told apart by its id. */
export const alertNamed = (alert_id: string, report_status = 'WAITING_TRADE') =>
  alertWith({
    alert_id,
    report_status,
    verification_status: report_status === 'DONE' ? 'VERIFIED' : null,
  })

function sample(
  alert_id: string,
  time: string,
  volume_shares: number,
  trade: [entry: number, exit: number, gross: number, net: number] | null,
): Alert {
  const [symbol, , rule, side] = alert_id.split('-')
  const [entry_price, exit_price, gross_return_pct, net_return_pct] = trade ?? []
  return alertWith(
    {
      alert_id,
      symbol,
      side: `${side}_AGGRESSIVE`,
      rule_type: rule === 'LARGE' ? 'LARGE_PRINT' : 'SPLIT_ORDER',
      timestamp_tst: `2026-12-23T${time}+08:00`,
      signal: { ...FIRST.signal, volume_shares },
    },
    trade
      ? { entry_price, exit_price, gross_return_pct, net_return_pct }
      : { ...NOTHING, status: 'NOT_SIMULATED' },
  )
}

/** All seven alerts of the day. JSON has no -0.4630, so the server sends -0.463. */
export const SAMPLE_DAY: Alert[] = [
  sample('2330-20261223T091510-LARGE-BUY-133', '09:15:10', 1500, [1060, 1050, -0.9434, -1.5081]),
  sample('2317-20261223T094507-SPLIT-BUY-391', '09:45:07', 9000, [186.5, 185, -0.8043, -1.3698]),
  sample('2330-20261223T102000-LARGE-SELL-690', '10:20:00', 2000, null),
  sample('2317-20261223T110518-SPLIT-SELL-1081', '11:05:18', 9000, null),
  sample('2317-20261223T114000-LARGE-BUY-1378', '11:40:00', 6000, [189.5, 188.5, -0.5277, -1.0948]),
  sample('2330-20261223T123009-SPLIT-BUY-1808', '12:30:09', 1500, [1080, 1075, -0.463, -1.0304]),
  sample('2330-20261223T132500-LARGE-BUY-2277', '13:25:00', 1000, [1085, 1080, -0.4608, -1.0283]),
]

const TRADE = 'The simulated trade entered at 1,060 TWD at 09:15:12 TST.'

/** What GET /alerts/{alert_id}/report answers. */
export function answerFor(alert_id: string, changes: object = {}, news?: unknown[]) {
  return {
    alert_id,
    status: 'DONE',
    report: {
      alert_id,
      verification_status: 'VERIFIED',
      fallback_reason: null,
      provider: 'gemini',
      attempts: 1,
      label: 'Internal simulated research note, not trading advice.',
      claims: [
        { text: TRADE, fields: ['simulation.entry_price'], citations: [alert_id] },
        { text: 'A desk noted steady early bids.', fields: [], citations: ['N02'] },
      ],
      markdown: '# Research note: 2330',
      ...changes,
    },
    news: news ?? [
      {
        id: 'N02',
        timestamp_tst: '2026-12-23T09:10:00+08:00',
        headline: '[Mock] Institutional desk notes steady early bids in foundry bellwether',
      },
    ],
  }
}

/** A candle of five minutes from data/ticks.csv, as GET /market sends it. */
export const candle = (
  time: string,
  [open, high, low, close]: [number, number, number, number],
  [buy_volume, sell_volume, unknown_volume]: [number, number, number] = [100, 50, 10],
): Candle => ({
  time_tst: `2026-12-23T${time}:00+08:00`,
  open,
  high,
  low,
  close,
  volume: buy_volume + sell_volume + unknown_volume,
  buy_volume,
  sell_volume,
  unknown_volume,
})

/** The first two candles of 2330. The first one is worked out by hand in tests/test_market.py. */
export const FIRST_CANDLE = candle('09:00', [1050, 1060, 1045, 1050], [1650, 1700, 600])
export const SECOND_CANDLE = candle('09:05', [1045, 1060, 1045, 1055], [1800, 2300, 250])

export function symbolWith(symbol: string, candles: Candle[], changes: object = {}): MarketSymbol {
  const sum = (name: 'volume' | 'buy_volume' | 'sell_volume' | 'unknown_volume') =>
    candles.reduce((total, each) => total + each[name], 0)
  return {
    symbol,
    prev_close: symbol === '2330' ? 1050 : 185,
    last_price: candles.at(-1)!.close,
    change_pct: 0.48,
    volume: sum('volume'),
    buy_volume: sum('buy_volume'),
    sell_volume: sum('sell_volume'),
    unknown_volume: sum('unknown_volume'),
    candles,
    ...changes,
  }
}

export const newsItem = (id: string, time: string, symbol: string, changes: object = {}) => ({
  id,
  timestamp_tst: `2026-12-23T${time}+08:00`,
  symbol,
  language: 'en',
  headline: `[Mock] Headline of ${id}`,
  body: `Body of ${id}.`,
  ...changes,
})

/** The market at 09:18:08, as the server sends it for data/ticks.csv. News: oldest first. */
export const MARKET: Market = {
  session_time_tst: '2026-12-23T09:18:08+08:00',
  session_open_tst: '2026-12-23T09:00:00+08:00',
  session_close_tst: '2026-12-23T13:30:00+08:00',
  candle_minutes: 5,
  symbols: [
    symbolWith(
      '2317',
      [
        candle('09:00', [185, 186, 184.5, 185.5], [10500, 14500, 1000]),
        candle('09:05', [185, 186, 184.5, 185.5], [13500, 7000, 1000]),
        candle('09:10', [185, 186, 184.5, 186], [11000, 7500, 3500]),
        candle('09:15', [184.5, 186, 184.5, 185.5], [2500, 9500, 1500]),
      ],
      { change_pct: 0.27 },
    ),
    symbolWith(
      '2330',
      [
        FIRST_CANDLE,
        SECOND_CANDLE,
        candle('09:10', [1060, 1060, 1045, 1050], [1450, 2250, 350]),
        candle('09:15', [1055, 1060, 1045, 1060], [3750, 800, 100]),
      ],
      { change_pct: 0.95 },
    ),
  ],
  news: [
    newsItem('N01', '08:45:00', '2330'),
    newsItem('N07', '08:50:00', '2317'),
    newsItem('N02', '09:10:00', '2330'),
    newsItem('N04', '09:18:00', '2330'),
  ],
}

/** Before the first replay, and right after a new one was started. */
export const NO_MARKET: Market = {
  session_time_tst: null,
  session_open_tst: null,
  session_close_tst: null,
  candle_minutes: 5,
  symbols: [],
  news: [],
}

/** The summary of the sample day. It is worked out by hand in tests/test_summary.py. */
export const SUMMARY: Summary = {
  ...{ alerts: 7, buy_alerts: 5, sell_alerts: 2, unknown_alerts: 0 },
  ...{ trades: 5, gains: 0, losses: 5, even: 0 },
  ...{ average_gross_pct: -0.6398, average_net_pct: -1.2063, average_cost_pct: -0.5664 },
  ...{ reports: 7, verified_reports: 0, reports_without_llm: 7 },
}

/** Right after a replay was started. */
export const NO_SUMMARY: Summary = {
  ...{ alerts: 0, buy_alerts: 0, sell_alerts: 0, unknown_alerts: 0 },
  ...{ trades: 0, gains: 0, losses: 0, even: 0 },
  ...{ average_gross_pct: null, average_net_pct: null, average_cost_pct: null },
  ...{ reports: 0, verified_reports: 0, reports_without_llm: 0 },
}
