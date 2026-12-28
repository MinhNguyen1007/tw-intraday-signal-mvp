import { useEffect, useRef, useState } from 'react'
import { SIDES } from './AlertTable.tsx'
import { formatClock, formatDate } from './format.ts'
import { loadReport } from './loadReport.ts'
import type { Alert, CitedNews, Report } from './messages.ts'
import { languageOf } from './NewsStream.tsx'
import { Note } from './Note.tsx'
import { type Language, TEXTS, type Texts, explainFailure, explainReason } from './texts.ts'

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
            {t.rules[alert.rule_type]}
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
              <Content report={report} alertId={alert.alert_id} language={language} />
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

function Content(props: { report: Report; alertId: string; language: Language }) {
  const { report, alertId, language } = props
  const t = TEXTS[language]
  const sources = new Set(report.claims.flatMap((claim) => claim.citations))
  sources.delete(alertId)

  return (
    <>
      <ol className="claims" lang="en">
        {report.claims.map((claim, i) => (
          <li key={i}>
            <p>{claim.text}</p>
            <p className="sources" lang={language}>
              {t.source}:{' '}
              {claim.citations.map((source) => (
                <code key={source}>{source}</code>
              ))}
            </p>
          </li>
        ))}
      </ol>

      {sources.size > 0 && (
        <div className="news">
          <h3>{t.citedNews}</h3>
          <dl>
            {[...sources].map((id) => (
              <News key={id} id={id} news={report.news.find((item) => item.id === id)} language={language} />
            ))}
          </dl>
        </div>
      )}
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

function News({ id, news, language }: { id: string; news?: CitedNews; language: Language }) {
  return (
    <>
      <dt>
        <code>{id}</code>
      </dt>
      {news ? (
        <dd>
          <p lang={languageOf(news.headline)}>{news.headline}</p>
          <p className="hint">
            <Times time={news.timestamp_tst} />, {formatDate(news.timestamp_tst, language)}
          </p>
        </dd>
      ) : (
        <dd className="hint">{TEXTS[language].noTitle}</dd>
      )}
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
