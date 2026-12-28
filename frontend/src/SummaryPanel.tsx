import { memo } from 'react'
import { conclude } from './conclusion.ts'
import { formatClock, formatCount, formatPercent } from './format.ts'
import type { Alert, Status, Summary } from './messages.ts'
import { NewestFirst } from './NewestFirst.tsx'
import { Note } from './Note.tsx'
import { type Language, TEXTS, type Texts } from './texts.ts'
import { Tile } from './Tile.tsx'

interface Props {
  summary: Summary | null // null: not known, which is not the same as zero
  alerts: readonly Alert[] // in the order in which they were raised
  status: Status
  selected: string | null // the open alert
  onSelect: (alert: Alert) => void // has to be the same function every time
  hidden: boolean
  language: Language
}

/** The whole day at a glance. Every number comes from the server, see app/summary.py. */
export function SummaryPanel({ summary, alerts, status, selected, onSelect, hidden, language }: Props) {
  const t = TEXTS[language]
  // The newest on top, as in the table.
  const sold = alerts.filter((alert) => alert.simulation.net_return_pct !== null).toReversed()
  const nets = sold.map((alert) => alert.simulation.net_return_pct!)
  const lowest = Math.min(0, ...nets)
  const highest = Math.max(0, ...nets)

  return (
    <section className="summary" id="summary" role="tabpanel" aria-labelledby="summary-tab" hidden={hidden}>
      <h2 className="conclusion">{summary && conclude(summary, status, language)}</h2>
      <dl className="tiles">
        <Tile label={t.alerts} value={summary && formatCount(summary.alerts)}>
          {summary && sides(summary, t)}
        </Tile>
        <Tile label={t.profitable} value={summary && share(summary.gains, summary.trades)} />
        <Tile
          label={<Note text={`${t.averageNote}. ${t.caution}`}>{t.averageNet}</Note>}
          value={percent(summary?.average_net_pct)}
          isReturn
        />
        <Tile
          label={<Note text={t.verifiedNote}>{t.verifiedReports}</Note>}
          value={summary && share(summary.verified_reports, summary.reports)}
        >
          {summary && isWithoutAI(summary) && t.fallbackReasons.NO_PROVIDER}
        </Tile>
      </dl>

      {/* Without a closed trade the sentence at the top has said it all. */}
      {sold.length > 0 && (
        <h3>
          {t.netByTrade} <span>({t.alertTime}, TST)</span>
        </h3>
      )}
      <NewestFirst ids={sold.map((alert) => alert.alert_id)} list="" reveal={null} t={t}>
        {(from, to) =>
          sold.length > 0 && (
            <ol className="bars">
              {sold.map((alert, i) => (
                <Bar
                  key={alert.alert_id}
                  alert={alert}
                  lowest={lowest}
                  highest={highest}
                  open={alert.alert_id === selected}
                  more={i < from || i >= to}
                  onSelect={onSelect}
                />
              ))}
            </ol>
          )
        }
      </NewestFirst>

      <dl className="sums">
        <div>
          <dt>
            <Note text={t.averageGrossNote}>{t.averageGross}</Note>
          </dt>
          <dd>{percent(summary?.average_gross_pct) ?? '–'}</dd>
        </div>
        <div>
          <dt>
            <Note text={t.costsNote}>{t.costs}</Note>
          </dt>
          <dd>{percent(summary?.average_cost_pct) ?? '–'}</dd>
        </div>
      </dl>
    </section>
  )
}

/**
 * One closed trade. A loss goes from zero to the left and a gain to the right, and the number has
 * its sign. Both have the same color.
 *
 * Drawn again only if something in it has changed: there may be hundreds.
 */
const Bar = memo(function Bar(props: {
  alert: Alert
  lowest: number // of all bars, or zero
  highest: number
  open: boolean
  more: boolean
  onSelect: Props['onSelect']
}) {
  const { alert, lowest, highest, open, more, onSelect } = props
  const net = alert.simulation.net_return_pct!
  const room = highest - lowest || 1
  const at = (value: number) => `${((value - lowest) / room) * 100}%`
  return (
    <li data-id={alert.alert_id} data-more={more || undefined}>
      <button type="button" aria-pressed={open} onClick={() => onSelect(alert)}>
        <span>{formatClock(alert.timestamp_tst, 'TST')}</span> <strong>{alert.symbol}</strong>{' '}
        <span className="track">
          <span className="zero" style={{ left: at(0) }} />
          <span
            className="bar"
            data-sign={Math.sign(net)}
            style={{ left: at(Math.min(net, 0)), width: `${(Math.abs(net) / room) * 100}%` }}
          />
        </span>{' '}
        <span className="number">{formatPercent(net)}</span>
      </button>
    </li>
  )
})

function sides({ buy_alerts, sell_alerts, unknown_alerts }: Summary, t: Texts): string {
  const [buy, sell, unknown] = [t.buy, t.sell, t.unknown].map((name) => name.toLowerCase())
  return [
    [buy_alerts, buy],
    [sell_alerts, sell],
    [unknown_alerts, unknown],
  ]
    .filter(([count]) => count !== 0)
    .map(([count, name]) => `${formatCount(count as number)} ${name}`)
    .join(' · ')
}

/** Whether all reports so far are templates because no AI is set up. If a single one has failed for
 *  another reason, this must not hide it. */
const isWithoutAI = (summary: Summary) => summary.reports > 0 && summary.reports_without_llm === summary.reports

/** 0 / 5. Out of nothing there is no share. */
const share = (part: number, all: number) => (all === 0 ? null : `${formatCount(part)} / ${formatCount(all)}`)

const percent = (value: number | null | undefined) => (value == null ? null : formatPercent(value))
