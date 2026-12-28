import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTable } from './AlertTable.tsx'
import type { Picked } from './chart.ts'
import { ChartPanel } from './ChartPanel.tsx'
import type { View } from './feed.ts'
import { formatCount } from './format.ts'
import { NewsStream } from './NewsStream.tsx'
import { ReportPanel, useReport } from './ReportPanel.tsx'
import { sceneOf } from './scene.ts'
import { SymbolPicker } from './SymbolPicker.tsx'
import { type Language, TEXTS } from './texts.ts'

type Tab = 'news' | 'report'

/** Symbols, chart and alerts, and next to them news and report. What is chosen in one part shows
 *  in all others, so it is kept here. */
export function Results({ view, language }: { view: View; language: Language }) {
  const { connection, alerts, market } = view
  const t = TEXTS[language]
  const [symbol, setSymbol] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('news')
  const [newsId, setNewsId] = useState<string | null>(null)
  // A new object for every click, so that a second one scrolls again.
  const [opened, setOpened] = useState<{ alertId: string; onChart: boolean } | null>(null)
  const alert = alerts.find((row) => row.alert_id === opened?.alertId) ?? null
  const alertId = alert?.alert_id ?? null
  const { report, tryAgain } = useReport(alert, connection === 'LIVE')

  const symbols = market?.symbols ?? []
  const news = market?.news ?? []
  const shown = symbols.find((each) => each.symbol === symbol)

  if (symbol === null && symbols[0]) setSymbol(symbols[0].symbol)
  // A new replay has emptied the lists. It will raise the same alert ids again, and the report
  // must not open by itself then.
  if (opened !== null && alert === null) {
    setOpened(null)
    setTab('news')
  }
  if (newsId !== null && !news.some((item) => item.id === newsId)) setNewsId(null)

  const main = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLElement>(null)
  useEffect(() => {
    if (opened?.onChart) {
      main.current!.querySelector('tr.open')?.scrollIntoView({ block: 'nearest' })
    } else if (opened && isBelow(side.current!, main.current!)) {
      // On a narrow screen the report lies below the table, where nobody would see it open.
      side.current!.scrollIntoView()
    }
  }, [opened])

  const openAlert = (id: string, onChart = false) => {
    setOpened({ alertId: id, onChart })
    setSymbol(alerts.find((row) => row.alert_id === id)!.symbol)
    setNewsId(null)
    setTab('report')
  }
  const openNews = (item: { id: string; symbol: string } | null) => {
    setNewsId(item?.id ?? null)
    if (item) setSymbol(item.symbol)
  }
  const pick = ({ kind, id }: Picked) => {
    if (kind === 'alert') return openAlert(id, true)
    openNews(news.find((item) => item.id === id)!)
    setTab('news')
  }

  // The same object as long as nothing in it has changed, so the chart is not drawn for nothing.
  const scene = useMemo(
    () => (market && shown ? sceneOf(market, shown, alerts, alertId, newsId) : null),
    [market, shown, alerts, alertId, newsId],
  )
  const cited = typeof report === 'object' ? report.claims.flatMap((claim) => claim.citations) : []

  return (
    <div className="results">
      <div className="main" ref={main}>
        <SymbolPicker symbols={symbols} chosen={symbol} onChoose={setSymbol} t={t} />
        <ChartPanel scene={scene} onPick={pick} t={t} />
        <section className="panel">
          <h2>
            {t.alerts} <span className="count">{formatCount(alerts.length)}</span>
          </h2>
          {alerts.length === 0 ? (
            <p className="empty">{t.noAlerts}</p>
          ) : (
            // The newest on top, as in the news.
            <AlertTable alerts={alerts.toReversed()} selected={alertId} onSelect={openAlert} t={t} />
          )}
        </section>
      </div>

      <aside className="panel side" ref={side}>
        <Tabs
          tab={tab}
          onTab={setTab}
          labels={[
            ['news', t.news, news.length],
            ['report', t.report, null],
          ]}
        />
        <section className="stream" id="news" role="tabpanel" aria-labelledby="news-tab" hidden={tab !== 'news'}>
          <NewsStream news={news} symbol={symbol} open={newsId} cited={cited} onOpen={openNews} t={t} />
        </section>
        <ReportPanel
          alert={alert}
          report={report}
          onTryAgain={tryAgain}
          hidden={tab !== 'report'}
          language={language}
        />
      </aside>
    </div>
  )
}

function Tabs(props: {
  tab: Tab
  onTab: (tab: Tab) => void
  labels: [tab: Tab, name: string, count: number | null][]
}) {
  const { tab, onTab, labels } = props
  const list = useRef<HTMLDivElement>(null)

  // There are two, so each arrow key means the other one.
  const press = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const other = tab === 'news' ? 'report' : 'news'
    onTab(other)
    list.current!.querySelector<HTMLElement>(`#${other}-tab`)!.focus()
  }

  return (
    <div className="tabs" role="tablist" ref={list} onKeyDown={press}>
      {labels.map(([name, label, count]) => (
        <button
          key={name}
          type="button"
          role="tab"
          id={`${name}-tab`}
          aria-controls={name}
          aria-selected={name === tab}
          tabIndex={name === tab ? 0 : -1}
          onClick={() => onTab(name)}
        >
          {label} {count !== null && <span className="count">{formatCount(count)}</span>}
        </button>
      ))}
    </div>
  )
}

function isBelow(side: HTMLElement, main: HTMLElement): boolean {
  return side.getBoundingClientRect().top >= main.getBoundingClientRect().bottom
}
