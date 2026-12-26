import { formatClock, formatCount, formatPercent, formatPrice } from './format.ts'
import type { Alert } from './messages.ts'
import { type Texts, explainDelivery } from './texts.ts'

/** The same in every language. */
export const SIDES: Record<Alert['side'], string> = {
  BUY_AGGRESSIVE: 'BUY',
  SELL_AGGRESSIVE: 'SELL',
  UNKNOWN: 'UNKNOWN',
}

interface Props {
  alerts: readonly Alert[]
  selected: string | null // an alert_id
  onSelect: (alertId: string) => void
  t: Texts
}

/** One row for each alert, in the order in which they were raised. */
export function AlertTable({ alerts, selected, onSelect, t }: Props) {
  return (
    <table className="alerts">
      <thead>
        <tr>
          <th scope="col">
            TST <span className="ict">ICT</span>
          </th>
          <th scope="col">{t.columns.symbol}</th>
          <th scope="col">{t.columns.side}</th>
          <th scope="col">{t.columns.signal}</th>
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
          <th scope="col" className="number">
            Gross
          </th>
          <th scope="col" className="number">
            Net
          </th>
          <th scope="col">{t.report}</th>
          <th scope="col">Telegram</th>
        </tr>
      </thead>
      <tbody>
        {alerts.map((alert) => (
          <Row
            key={alert.alert_id}
            alert={alert}
            open={alert.alert_id === selected}
            onOpen={() => onSelect(alert.alert_id)}
            t={t}
          />
        ))}
      </tbody>
    </table>
  )
}

/**
 * What the server does not know yet stays empty, because a zero would be a claim.
 *
 * A narrow screen has no room for columns. Each cell then shows its data-label instead.
 */
function Row({ alert, open, onOpen, t }: { alert: Alert; open: boolean; onOpen: () => void; t: Texts }) {
  const { symbol, side, timestamp_tst: time, simulation, verification_status: verdict } = alert
  const report = verdict ?? t.reportStatus[alert.report_status]
  return (
    // The button takes the keyboard. Its click arrives here as well, like any other in the row.
    <tr className={open ? 'open' : undefined} onClick={onOpen}>
      <td data-label="TST / ICT">
        {formatClock(time, 'TST')} <span className="ict">{formatClock(time, 'ICT')}</span>
      </td>
      <td data-label={t.columns.symbol} className="strong">
        {symbol}
      </td>
      <td data-label={t.columns.side} className="strong">
        {SIDES[side]}
      </td>
      <td data-label={t.columns.signal}>{t.rules[alert.rule_type]}</td>
      <td data-label={t.columns.shares} className="number">
        {formatCount(alert.signal.volume_shares)}
      </td>
      <td data-label={t.columns.trade}>{t.trade[simulation.status]}</td>
      <td data-label={t.columns.entry} className="number price">
        {simulation.entry_price !== null && formatPrice(simulation.entry_price)}
      </td>
      <td data-label={t.columns.exit} className="number price">
        {simulation.exit_price !== null && formatPrice(simulation.exit_price)}
      </td>
      <Return label="Gross" percent={simulation.gross_return_pct} />
      <Return label="Net" percent={simulation.net_return_pct} />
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
      <td data-label="Telegram" data-delivery={alert.delivery_status} title={explainDelivery(alert, t)}>
        {t.delivery[alert.delivery_status]}
      </td>
    </tr>
  )
}

function Return({ label, percent }: { label: string; percent: number | null }) {
  return (
    <td data-label={label} data-sign={Math.sign(percent ?? 0)} className="number return">
      {percent !== null && formatPercent(percent)}
    </td>
  )
}
