import { useEffect, useRef, useState } from 'react'
import { SIDES } from './AlertTable.tsx'
import { formatClock, formatDate } from './format.ts'
import { loadReport } from './loadReport.ts'
import type { Alert, CitedNews, Report } from './messages.ts'
import { type Language, TEXTS, type Texts, explainDelivery, explainReason } from './texts.ts'

interface Props {
  alert: Alert | null // the one that is open
  live: boolean
  language: Language
}

/** The report of one alert. All of it is shown as plain text, never as HTML or Markdown. */
export function ReportPanel({ alert, live, language }: Props) {
  const t = TEXTS[language]
  const panel = useRef<HTMLElement>(null)
  const alertId = alert?.alert_id

  useEffect(() => {
    // On a narrow screen the panel lies below the table, where nobody would see it open.
    if (alertId && isBelowTheTable(panel.current!)) panel.current!.scrollIntoView()
  }, [alertId])

  return (
    <section className="panel report" ref={panel}>
      <h2>{t.report}</h2>
      {alert ? (
        <>
          <p className="subject">
            <strong>
              {alert.symbol} {SIDES[alert.side]}
            </strong>{' '}
            {t.rules[alert.rule_type]}
            <br />
            <Times time={alert.timestamp_tst} />
          </p>
          <p className="hint delivery">
            Telegram:{' '}
            <strong data-delivery={alert.delivery_status}>{t.delivery[alert.delivery_status]}.</strong>{' '}
            {explainDelivery(alert, t)}
          </p>
          <div aria-live="polite">
            {alert.report_status === 'DONE' ? (
              // The key makes a new one for every alert, so nothing of the last one can stay.
              <Finished key={alert.alert_id} alertId={alert.alert_id} live={live} language={language} />
            ) : (
              <p className="empty">{t.reportMeaning[alert.report_status]}</p>
            )}
          </div>
        </>
      ) : (
        <p className="empty">{t.chooseAlert}</p>
      )}
    </section>
  )
}

function Finished(props: { alertId: string; live: boolean; language: Language }) {
  const { alertId, live, language } = props
  const t = TEXTS[language]
  const [report, setReport] = useState<Report | 'LOADING' | 'FAILED'>('LOADING')
  const [attempt, setAttempt] = useState(1)

  // Loaded again after every lost connection: the server may have a new replay by now.
  useEffect(() => {
    if (!live) return
    const request = new AbortController()
    loadReport(alertId, request.signal).then((loaded) => {
      if (!request.signal.aborted) setReport(loaded ?? 'FAILED')
    })
    return () => request.abort()
  }, [alertId, live, attempt])

  const tryAgain = () => {
    setReport('LOADING')
    setAttempt(attempt + 1)
  }

  if (report === 'LOADING') return <p className="empty">{t.loading}</p>
  if (report === 'FAILED') {
    return (
      <p className="empty">
        {t.loadingFailed}{' '}
        <button type="button" onClick={tryAgain}>
          {t.tryAgain}
        </button>
      </p>
    )
  }
  return <Content report={report} alertId={alertId} language={language} />
}

function Content(props: { report: Report; alertId: string; language: Language }) {
  const { report, alertId, language } = props
  const t = TEXTS[language]
  const sources = new Set(report.claims.flatMap((claim) => claim.citations))
  sources.delete(alertId)

  return (
    <>
      <div className="verdict" data-verdict={report.verification_status}>
        <p className="badge" data-verdict={report.verification_status}>
          {report.verification_status}
        </p>
        <p>{explain(report, t)}</p>
      </div>

      {language !== 'en' && <p className="hint">{t.onlyEnglish}</p>}
      <div lang="en">
        <p className="label">{report.label}</p>
        <ol className="claims">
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
      </div>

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

function News({ id, news, language }: { id: string; news?: CitedNews; language: Language }) {
  return (
    <>
      <dt>
        <code>{id}</code>
      </dt>
      {news ? (
        <dd>
          {/* Titles are in English or in Traditional Chinese, which has its own letter forms. */}
          <p lang={/\p{Script=Han}/u.test(news.headline) ? 'zh-Hant' : 'en'}>{news.headline}</p>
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

function explain({ verification_status: verdict, fallback_reason: reason }: Report, t: Texts): string {
  if (verdict === 'VERIFIED') return t.verified
  return `${t.fallback} ${explainReason(t.fallbackReasons, reason, t)}`
}

function isBelowTheTable(panel: HTMLElement): boolean {
  const table = panel.previousElementSibling!
  return panel.getBoundingClientRect().top >= table.getBoundingClientRect().bottom
}
