import { type ReactNode, useEffect, useRef, useState } from 'react'
import { SIDES } from './AlertTable.tsx'
import { formatClock, formatDate, formatPercent, formatPrice, groupThousands, showReturns } from './format.ts'
import { loadReport } from './loadReport.ts'
import type { Alert, CitedNews, Report } from './messages.ts'
import { languageOf } from './NewsStream.tsx'
import { Note } from './Note.tsx'
import { type Language, TEXTS, type Texts, explainFailure, explainReason, explainSignals } from './texts.ts'
import { Tile } from './Tile.tsx'

/** What every report says, see LABEL in app/report.py. It is shown even before one is open. */
const LABEL = 'Internal simulated research note, not trading advice.'

interface Props {
  alert: Alert | null // the one that is open
  report: Report | 'LOADING' | 'FAILED'
  onTryAgain: () => void
  hidden: boolean
  language: Language
}

/** The report of one alert. All of it is shown as plain text, never as HTML or Markdown. */
export function ReportPanel({ alert, report, onTryAgain, hidden, language }: Props) {
  const t = TEXTS[language]
  const panel = useRef<HTMLElement>(null)
  const alertId = alert?.alert_id

  useEffect(() => {
    panel.current!.scrollTop = 0 // the next report is read from its beginning
  }, [alertId])

  return (
    <section
      className="report"
      id="report"
      role="tabpanel"
      aria-labelledby="report-tab"
      hidden={hidden}
      ref={panel}
    >
      {/* It stays in sight while the report below it scrolls. */}
      <header className="report-head">
        <h2>{t.report}</h2>
        <p className="label" lang="en">
          {typeof report === 'object' ? report.label : LABEL}
        </p>
        {alert && (
          <p className="subject">
            <strong>
              {alert.symbol} {SIDES[alert.side]}
            </strong>{' '}
            <Note text={explainSignals(alert, t)}>{t.rules[alert.rule_type]}</Note>
            <br />
            <Times time={alert.timestamp_tst} />
          </p>
        )}
        <div aria-live="polite">
          {alert?.report_status === 'DONE' && typeof report === 'object' && <Verdict report={report} t={t} />}
        </div>
      </header>
      {alert ? (
        <>
          <Trade alert={alert} t={t} />
          <Delivery alert={alert} t={t} />
          <div aria-live="polite">
            {alert.report_status !== 'DONE' ? (
              <p className="empty">{explainState(alert.report_status, t)}</p>
            ) : report === 'LOADING' ? (
              <p className="empty">{t.loading}</p>
            ) : report === 'FAILED' ? (
              <p className="empty">
                {t.loadingFailed}{' '}
                <button type="button" onClick={onTryAgain}>
                  {t.tryAgain}
                </button>
              </p>
            ) : (
              <Content report={report} alert={alert} language={language} />
            )}
          </div>
        </>
      ) : (
        <p className="empty">{t.chooseAlert}</p>
      )}
    </section>
  )
}

/** Loads the report of the open alert as soon as it is written. */
export function useReport(alert: Alert | null, live: boolean) {
  const id = alert?.report_status === 'DONE' ? alert.alert_id : null
  const [answer, setAnswer] = useState<{ id: string; report: Report | 'FAILED' } | null>(null)
  const [attempt, setAttempt] = useState(1)

  // Nothing of another alert may stay, or of an older replay, which had the same alert ids.
  if (answer !== null && answer.id !== id) setAnswer(null)

  // Loaded again after every lost connection: the server may have a new replay by now.
  useEffect(() => {
    if (id === null || !live) return
    const request = new AbortController()
    loadReport(id, request.signal).then((loaded) => {
      if (!request.signal.aborted) setAnswer({ id, report: loaded ?? 'FAILED' })
    })
    return () => request.abort()
  }, [id, live, attempt])

  const tryAgain = () => {
    setAnswer(null)
    setAttempt(attempt + 1)
  }
  return { report: answer?.report ?? 'LOADING', tryAgain } as const
}

/** The simulated trade as Module 1 has sent it. What has not happened is a state, never a number. */
function Trade({ alert, t }: { alert: Alert; t: Texts }) {
  const { status, ...trade } = alert.simulation
  if (trade.entry_price === null) {
    return <p className="no-trade">{status === 'NOT_SIMULATED' ? t.noTrade : t.trade[status]}</p>
  }
  const price = (label: string, price: number | null, time: string | null) => (
    <Tile label={label} value={price === null ? t.trade.OPEN : formatPrice(price)}>
      {time && `${formatClock(time, 'TST')} TST`}
    </Tile>
  )
  const result = (label: string, note: string, percent: number | null) => (
    <Tile label={<Note text={note}>{label}</Note>} value={percent === null ? null : formatPercent(percent)} isReturn />
  )
  return (
    <dl className="tiles">
      {price(t.columns.entry, trade.entry_price, trade.entry_time_tst)}
      {price(t.columns.exit, trade.exit_price, trade.exit_time_tst)}
      {result(t.gross, t.grossNote, trade.gross_return_pct)}
      {result(t.net, t.netNote, trade.net_return_pct)}
    </dl>
  )
}

/** How far the Telegram message is. Only a failure needs more words. */
function Delivery({ alert, t }: { alert: Alert; t: Texts }) {
  const { delivery_status: status } = alert
  const failure = explainFailure(alert, t)
  return (
    <p className="hint delivery">
      Telegram:{' '}
      <strong data-delivery={status}>
        {status === 'PENDING' || status === 'MOCK' ? (
          <Note text={t.deliveryNotes[status]}>{t.delivery[status]}</Note>
        ) : (
          t.delivery[status]
        )}
      </strong>
      {failure && ` · ${failure}`}
    </p>
  )
}

function Content({ report, alert, language }: { report: Report; alert: Alert; language: Language }) {
  const t = TEXTS[language]
  const list = useRef<HTMLElement>(null)
  const { alert_id: alertId, symbol } = alert
  const news = new Set(report.claims.flatMap((claim) => claim.citations))
  news.delete(alertId)
  // A day without its dashes looks like a number, and so does a stock code.
  const noNumbers = [symbol, alert.timestamp_tst.slice(0, 10).replaceAll('-', '')]
  const { gross_return_pct: gross, net_return_pct: net } = alert.simulation
  // Only for reading: the report itself stays as the server has checked it.
  const readable = ({ text, citations }: Report['claims'][number]) =>
    // A sentence about the news alone has no return of the alert in it.
    showReturns(groupThousands(text, noNumbers), citations.includes(alertId) ? [gross, net] : [])

  const goTo = (id: string) => {
    const sources = [...list.current!.querySelectorAll<HTMLElement>('[data-source]')]
    const source = sources.find((each) => each.dataset.source === id)!
    source.focus({ preventScroll: true }) // which also marks it, see style.css
    source.scrollIntoView({ block: 'nearest' })
  }

  return (
    <>
      <ol className="claims" lang="en">
        {report.claims.map((claim, i) => (
          <li key={i}>
            <p>{readable(claim)}</p>
            <p className="sources" lang={language}>
              {claim.citations.map((id) => (
                <button key={id} type="button" title={t.source} onClick={() => goTo(id)}>
                  {id === alertId ? t.alertSource : id}
                </button>
              ))}
            </p>
          </li>
        ))}
      </ol>

      <section className="source-list" ref={list}>
        <h3>{t.sources}</h3>
        <dl>
          <Source id={alertId} name={t.alertSource}>
            <code>{alertId}</code>
          </Source>
        </dl>
        {news.size > 0 && (
          <dl className="news">
            {[...news].map((id) => (
              <Source key={id} id={id} name={id}>
                <News news={report.news.find((item) => item.id === id)} language={language} />
              </Source>
            ))}
          </dl>
        )}
      </section>
    </>
  )
}

function Verdict({ report, t }: { report: Report; t: Texts }) {
  const verdict = report.verification_status
  const badge = (
    <span className="badge" data-verdict={verdict}>
      {verdict}
    </span>
  )
  return (
    <p className="verdict" data-verdict={verdict}>
      {verdict === 'VERIFIED' ? (
        <Note text={t.verified}>{badge}</Note>
      ) : (
        <>
          {badge}{' '}
          <span>
            {t.fallback} · {explainReason(t.fallbackReasons, report.fallback_reason, t)}
          </span>
        </>
      )}
    </p>
  )
}

/** What a sentence is based on. It takes the focus when somebody clicks on its label there. */
function Source({ id, name, children }: { id: string; name: string; children: ReactNode }) {
  return (
    <div data-source={id} tabIndex={-1}>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function News({ news, language }: { news?: CitedNews; language: Language }) {
  if (!news) return <span className="hint">{TEXTS[language].noTitle}</span>
  return (
    <>
      <p lang={languageOf(news.headline)}>{news.headline}</p>
      <p className="hint">
        <Times time={news.timestamp_tst} />, {formatDate(news.timestamp_tst, language)}
      </p>
    </>
  )
}

function Times({ time }: { time: string }) {
  return `${formatClock(time, 'TST')} TST (${formatClock(time, 'ICT')} ICT)`
}

/** The same word as in the table, and what to do if there will be no report. */
function explainState(status: Alert['report_status'], t: Texts): string {
  const problem = status === 'FAILED' || status === 'NO_REPORT' ? t.reportProblems[status] : null
  return problem ? `${t.reportStatus[status]} · ${problem}` : t.reportStatus[status]
}
