import { Component, type ReactNode, createRef } from 'react'
import { formatClock, formatCount, formatPercent, formatPrice } from './format.ts'
import type { Alert } from './messages.ts'
import { Note } from './Note.tsx'
import { type Texts, explainFailure } from './texts.ts'

/** The same in every language. */
export const SIDES: Record<Alert['side'], string> = {
  BUY_AGGRESSIVE: 'BUY',
  SELL_AGGRESSIVE: 'SELL',
  UNKNOWN: 'UNKNOWN',
}

/**
 * The share of each column, in percent. Without it the columns would move whenever a trade or a
 * report changes its state.
 */
const WIDTHS = [8.8, 7.2, 6, 9.4, 9.1, 8.5, 6.8, 6.8, 9, 9, 11, 8.4]

interface Props {
  alerts: readonly Alert[] // from top to bottom
  selected: string | null // an alert_id
  arrived?: readonly string[] // the ids of those that are new
  onSelect: (alertId: string) => void
  t: Texts
}

/** One row for each alert. */
export function AlertTable({ alerts, selected, arrived = [], onSelect, t }: Props) {
  return (
    <table className="alerts">
      <colgroup>
        {WIDTHS.map((width, i) => (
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
          <th scope="col" className="number return">
            <Note text={t.gross}>Gross</Note>
          </th>
          <th scope="col" className="number return">
            <Note text={t.net}>Net</Note>
          </th>
          <th scope="col">{t.report}</th>
          <th scope="col">Telegram</th>
        </tr>
      </thead>
      <Rows>
        {alerts.map((alert) => (
          <Row
            key={alert.alert_id}
            alert={alert}
            open={alert.alert_id === selected}
            isNew={arrived.includes(alert.alert_id)}
            onOpen={() => onSelect(alert.alert_id)}
            t={t}
          />
        ))}
      </Rows>
    </table>
  )
}

/**
 * New rows on top must not push away what somebody is reading, so the page is scrolled by as much
 * as they have moved it. Only a class can look at the page before React changes it. That is
 * needed because many browsers do a part of this by themselves, and then less is left to do.
 */
class Rows extends Component<{ children: ReactNode }> {
  body = createRef<HTMLTableSectionElement>()

  override getSnapshotBeforeUpdate() {
    const row = this.body.current!.firstElementChild!
    return { row, top: row.getBoundingClientRect().top }
  }
  override componentDidUpdate(_props: unknown, _state: unknown, { row, top }: { row: Element; top: number }) {
    const pushed = row.isConnected && row !== this.body.current!.firstElementChild
    if (pushed && isReading(top)) window.scrollBy(0, row.getBoundingClientRect().top - top)
  }
  override render() {
    return <tbody ref={this.body}>{this.props.children}</tbody>
  }
}

/** Whether somebody has scrolled to the rows, or past them. They begin at `start` on the screen. */
function isReading(start: number): boolean {
  if (window.scrollY <= 0) return false
  // On a laptop the first rows are in sight without scrolling, so whoever scrolls wants the
  // others. On a phone the chart comes first, and it must not be pushed away either.
  return start + window.scrollY < window.innerHeight || start < window.innerHeight / 2
}

/**
 * What the server does not know yet is a dash, because a zero would be a claim.
 *
 * A narrow screen has no room for columns. Each cell then shows its data-label instead.
 */
function Row(props: { alert: Alert; open: boolean; isNew: boolean; onOpen: () => void; t: Texts }) {
  const { alert, open, isNew, onOpen, t } = props
  const { symbol, side, timestamp_tst: time, simulation, verification_status: verdict } = alert
  const { status, entry_price, exit_price, gross_return_pct, net_return_pct } = simulation
  const report = verdict ?? t.reportStatus[alert.report_status]
  const failure = explainFailure(alert, t)
  // No trade at all: every cell of it says why, but the Tab key stops only at the first.
  const longOnly = status === 'NOT_SIMULATED' ? t.longOnly : null
  return (
    // The button takes the keyboard. Its click arrives here as well, like any other in the row.
    <tr className={open ? 'open' : isNew ? 'new' : undefined} onClick={onOpen}>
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
      <td data-label={t.columns.trade}>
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
}

function Return(props: { label: string; percent: number | null; note: string | null }) {
  const { label, percent, note } = props
  return (
    <td data-label={label} data-sign={Math.sign(percent ?? 0)} className="number return">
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
