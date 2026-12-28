import { memo } from 'react'
import { formatClock, formatCount, formatPercent, formatPrice } from './format.ts'
import type { Alert } from './messages.ts'
import { Note } from './Note.tsx'
import { type Texts, explainFailure, explainSignals } from './texts.ts'

/** The same in every language. */
export const SIDES: Record<Alert['side'], string> = {
  BUY_AGGRESSIVE: 'BUY',
  SELL_AGGRESSIVE: 'SELL',
  UNKNOWN: 'UNKNOWN',
}

/**
 * The share of each column, in percent. Without it the columns would move whenever a trade or a
 * report changes its state. Each has room for its longest usual text, in both languages.
 */
export const COLUMN_WIDTHS = [8.2, 6.8, 6.6, 8.7, 8.6, 11.2, 6.1, 5.9, 9, 9, 11.6, 8.3]

interface Props {
  alerts: readonly Alert[] // from top to bottom
  selected: string | null // an alert_id
  arrived?: readonly string[] // the ids of those that are new
  from?: number // a phone shows the rows from here
  to?: number // to there, see NewestFirst.tsx
  onSelect: (alert: Alert) => void // has to be the same function every time
  t: Texts
}

/** One row for each alert. */
export function AlertTable(props: Props) {
  const { alerts, selected, arrived = [], from = 0, to = Infinity, onSelect, t } = props
  return (
    <table className="alerts">
      <colgroup>
        {COLUMN_WIDTHS.map((width, i) => (
          <col key={i} width={`${width}%`} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th scope="col">
            TST <span className="ict">ICT</span>
          </th>
          <th scope="col">{t.columns.symbol}</th>
          <th scope="col">{t.columns.side}</th>
          <th scope="col" className="signal">
            <Note text={explainSignals(alerts[0], t)}>{t.columns.signal}</Note>
          </th>
          <th scope="col" className="number">
            {t.columns.shares}
          </th>
          <th scope="col">{t.columns.trade}</th>
          <th scope="col" className="number">
            {t.columns.entry}
          </th>
          <th scope="col" className="number">
            {t.columns.exit}
          </th>
          <th scope="col" className="number return">
            <Note text={t.grossNote}>Gross</Note>
          </th>
          <th scope="col" className="number return">
            <Note text={t.netNote}>Net</Note>
          </th>
          <th scope="col">{t.report}</th>
          <th scope="col">Telegram</th>
        </tr>
      </thead>
      <tbody>
        {alerts.map((alert, i) => (
          <Row
            key={alert.alert_id}
            alert={alert}
            open={alert.alert_id === selected}
            isNew={arrived.includes(alert.alert_id)}
            more={i < from || i >= to}
            onSelect={onSelect}
            t={t}
          />
        ))}
      </tbody>
    </table>
  )
}

/**
 * What the server does not know yet is a dash, because a zero would be a claim.
 *
 * A narrow screen has no room for columns. Each cell then shows its data-label instead.
 *
 * Drawn again only if something in it has changed: there may be hundreds.
 */
const Row = memo(function Row(props: {
  alert: Alert
  open: boolean
  isNew: boolean
  more: boolean
  onSelect: Props['onSelect']
  t: Texts
}) {
  const { alert, open, isNew, more, onSelect, t } = props
  const { symbol, side, timestamp_tst: time, simulation, verification_status: verdict } = alert
  const { status, entry_price, exit_price, gross_return_pct, net_return_pct } = simulation
  const report = verdict ?? t.reportStatus[alert.report_status]
  const failure = explainFailure(alert, t)
  // No trade at all: every cell of it says why, but the Tab key stops only at the first.
  const longOnly = status === 'NOT_SIMULATED' ? t.longOnly : null
  return (
    // The button takes the keyboard. Its click arrives here as well, like any other in the row.
    <tr
      className={open ? 'open' : isNew ? 'new' : undefined}
      data-id={alert.alert_id}
      data-more={more || undefined}
      onClick={() => onSelect(alert)}
    >
      <td data-label="TST / ICT">
        {formatClock(time, 'TST')} <span className="ict">{formatClock(time, 'ICT')}</span>
      </td>
      <td data-label={t.columns.symbol} className="strong">
        {symbol}
      </td>
      <td data-label={t.columns.side} className="strong">
        {SIDES[side]}
      </td>
      <td data-label={t.columns.signal} className="signal">
        {t.rules[alert.rule_type]}
      </td>
      <td data-label={t.columns.shares} className="number">
        {formatCount(alert.signal.volume_shares)}
      </td>
      <td data-label={t.columns.trade} className="position">
        {status === 'NOT_SIMULATED' ? <Note text={t.longOnly}>–</Note> : t.trade[status]}
      </td>
      <td data-label={t.columns.entry} className="number price">
        {entry_price === null ? <Dash note={longOnly} /> : formatPrice(entry_price)}
      </td>
      <td data-label={t.columns.exit} className="number price">
        {exit_price === null ? <Dash note={longOnly} /> : formatPrice(exit_price)}
      </td>
      <Return label="Gross" percent={gross_return_pct} note={longOnly} />
      <Return label="Net" percent={net_return_pct} note={longOnly} />
      <td data-label={t.report}>
        <button
          type="button"
          className="badge"
          data-verdict={verdict}
          aria-label={`${t.reportOf(`${symbol} ${SIDES[side]} ${formatClock(time, 'TST')} TST`)}: ${report}`}
          aria-pressed={open}
        >
          {report}
        </button>
      </td>
      <td data-label="Telegram" data-delivery={alert.delivery_status}>
        {failure ? (
          <Note text={failure}>{t.delivery[alert.delivery_status]}</Note>
        ) : (
          t.delivery[alert.delivery_status]
        )}
      </td>
    </tr>
  )
})

function Return(props: { label: string; percent: number | null; note: string | null }) {
  const { label, percent, note } = props
  return (
    <td data-label={label} className="number return">
      {percent === null ? <Dash note={note} /> : formatPercent(percent)}
    </td>
  )
}

/** Stands for a number that does not exist, or not yet. */
function Dash({ note }: { note: string | null }) {
  if (note === null) return '–'
  return (
    <Note text={note} tabStop={false}>
      –
    </Note>
  )
}
