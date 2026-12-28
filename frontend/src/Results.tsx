import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTable } from './AlertTable.tsx'
import type { Picked } from './chart.ts'
import { type CandleMinutes, ChartPanel, type Goal } from './ChartPanel.tsx'
import type { View } from './feed.ts'
import { formatCount } from './format.ts'
import type { Alert, News, Status } from './messages.ts'
import { NewestFirst } from './NewestFirst.tsx'
import { NewsStream } from './NewsStream.tsx'
import { ReportPanel, useReport } from './ReportPanel.tsx'
import { sceneOf } from './scene.ts'
import { SummaryPanel } from './SummaryPanel.tsx'
import { SymbolFilter } from './SymbolFilter.tsx'
import { SymbolPicker } from './SymbolPicker.tsx'
import { type Language, TEXTS } from './texts.ts'

const TABS = ['summary', 'news', 'report'] as const
type Tab = (typeof TABS)[number]

/** Where somebody has clicked to open an alert. */
type Origin = 'table' | 'chart' | 'summary'

const NEW_MS = 5_000 // so long a new alert is lit up

/** Symbols, chart and alerts, and next to them summary, news and report. What is chosen in one part
 *  shows in all others, so it is kept here. */
export function Results({ view, language }: { view: View; language: Language }) {
  const { connection, replay, alerts, market, summary = null } = view
  const t = TEXTS[language]
  const [symbol, setSymbol] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('news')
  // Whether an alert, news or a tab was clicked since the replay has begun.
  const [clicked, setClicked] = useState(false)
  const [status, setStatus] = useState<Status>('IDLE') // of the replay when this was drawn last
  const [minutes, setMinutes] = useState<CandleMinutes>(5)
  const [onlySymbol, setOnlySymbol] = useState(false) // in the table
  const [onlySymbolNews, setOnlySymbolNews] = useState(false)
  // New objects for every click, so that a second one scrolls again and moves the chart again.
  const [openedNews, setOpenedNews] = useState<{ id: string } | null>(null)
  const [opened, setOpened] = useState<{ id: string; from: Origin } | null>(null)
  const [goal, setGoal] = useState<Goal | null>(null)
  const newsId = openedNews?.id ?? null
  const alert = alerts.find((row) => row.alert_id === opened?.id) ?? null
  const alertId = alert?.alert_id ?? null
  const { report, tryAgain } = useReport(alert, connection === 'LIVE')
  const arrived = useArrived(alerts, replay !== null)

  const symbols = market?.symbols ?? []
  const news = market?.news ?? []
  const shown = symbols.find((each) => each.symbol === symbol)

  if (symbol === null && symbols[0]) setSymbol(symbols[0].symbol)
  // A new replay has emptied the lists. It will raise the same alert ids again, and the report
  // must not open by itself then.
  if (opened !== null && alert === null) {
    setOpened(null)
    if (tab === 'report') setTab('news')
  }
  if (newsId !== null && !news.some((item) => item.id === newsId)) setOpenedNews(null)
  // At the end the summary opens, but never in front of what somebody has chosen to see.
  if (replay && replay.status !== status) {
    setStatus(replay.status)
    if (replay.status === 'RUNNING') setClicked(false)
    if (replay.status === 'FINISHED' && !clicked) setTab('summary')
  }

  const main = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!opened) return
    const below = isBelow(side.current!, main.current!)
    // The bar that was clicked is hidden now. The keyboard goes on from the report.
    if (opened.from === 'summary') {
      side.current!.querySelector<HTMLElement>('#report-tab')!.focus({ preventScroll: true })
    }
    if (opened.from === 'chart' || (opened.from === 'summary' && !below)) {
      main.current!.querySelector('tr.open')?.scrollIntoView({ block: 'nearest' })
    } else if (below) {
      // On a narrow screen the report lies below the table, where nobody would see it open.
      side.current!.scrollIntoView()
    }
  }, [opened])

  // The functions for the rows stay the same, so that a row is only drawn when it has changed.
  const openAlert = useCallback((alert: Alert, from: Origin) => {
    setOpened({ id: alert.alert_id, from })
    setClicked(true)
    setSymbol(alert.symbol)
    setOpenedNews(null)
    setTab('report')
    // What was clicked on the chart is in sight already.
    if (from !== 'chart') setGoal({ from: alert.timestamp_tst, to: alert.simulation.exit_time_tst })
  }, [])
  const selectAlert = useCallback((alert: Alert) => openAlert(alert, 'table'), [openAlert])
  const selectBar = useCallback((alert: Alert) => openAlert(alert, 'summary'), [openAlert])
  const deselect = () => {
    // The button is about to vanish. The keyboard goes on from the row, and the page stays.
    main.current!.querySelector<HTMLElement>('tr.open button')?.focus({ preventScroll: true })
    setOpened(null)
    if (tab === 'report') setTab('news')
  }
  const openNews = useCallback((item: News | null) => {
    setOpenedNews(item && { id: item.id })
    setClicked(true)
    if (!item) return
    setSymbol(item.symbol)
    setGoal({ from: item.timestamp_tst, to: null })
  }, [])
  const pick = ({ kind, id }: Picked) => {
    if (kind === 'alert') return openAlert(alerts.find((row) => row.alert_id === id)!, 'chart')
    setOpenedNews({ id })
    chooseTab('news')
  }
  const chooseTab = (tab: Tab) => {
    setTab(tab)
    setClicked(true)
  }

  // The same object as long as nothing in it has changed, so the chart is not drawn for nothing.
  const scene = useMemo(() => {
    if (!market || !shown) return null
    const { minute_candles: byMinute } = shown
    return minutes === 1 && byMinute
      ? sceneOf({ ...market, candle_minutes: 1 }, { ...shown, candles: byMinute }, alerts, alertId, newsId)
      : sceneOf(market, shown, alerts, alertId, newsId)
  }, [market, shown, minutes, alerts, alertId, newsId])
  const cited = typeof report === 'object' ? report.claims.flatMap((claim) => claim.citations) : []
  // The newest on top, as in the news.
  const rows = alerts.filter((row) => !onlySymbol || row.symbol === symbol).toReversed()
  const newsRows = news.filter((item) => !onlySymbolNews || item.symbol === symbol).toReversed()

  return (
    <div className="results">
      <div className="main" ref={main}>
        <SymbolPicker
          symbols={symbols}
          chosen={symbol}
          alerts={alerts}
          arrived={arrived}
          onChoose={setSymbol}
          t={t}
        />
        <ChartPanel
          scene={scene}
          goal={goal}
          minutes={minutes}
          onMinutes={setMinutes}
          onPick={pick}
          onDeselect={deselect}
          t={t}
        />
        <section className="panel table">
          <div className="title-row">
            <h2>
              {t.alerts} <span className="count">{formatCount(rows.length)}</span>
            </h2>
            <SymbolFilter
              name="alerts"
              label={t.alertsAbout}
              symbol={symbol}
              only={onlySymbol}
              onChange={setOnlySymbol}
              t={t}
            />
          </div>
          <NewestFirst
            ids={rows.map((row) => row.alert_id)}
            list={onlySymbol ? `${symbol}` : ''}
            reveal={opened}
            t={t}
          >
            {(from, to) =>
              rows.length === 0 ? (
                <p className="empty">{t.noAlerts}</p>
              ) : (
                <AlertTable
                  alerts={rows}
                  selected={alertId}
                  arrived={arrived}
                  from={from}
                  to={to}
                  onSelect={selectAlert}
                  t={t}
                />
              )
            }
          </NewestFirst>
        </section>
      </div>

      <aside className="panel side" ref={side}>
        <Tabs
          tab={tab}
          onTab={chooseTab}
          labels={[
            ['summary', t.summary, null],
            ['news', t.news, newsRows.length],
            ['report', t.report, null],
          ]}
        />
        <SummaryPanel
          summary={summary}
          alerts={alerts}
          status={replay?.status ?? 'IDLE'}
          selected={alertId}
          onSelect={selectBar}
          hidden={tab !== 'summary'}
          language={language}
        />
        <section className="stream" id="news" role="tabpanel" aria-labelledby="news-tab" hidden={tab !== 'news'}>
          <NewsStream
            news={newsRows}
            symbol={symbol}
            onlySymbol={onlySymbolNews}
            onFilter={setOnlySymbolNews}
            open={openedNews}
            cited={cited}
            onOpen={openNews}
            t={t}
          />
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

/** The ids of the alerts that came in during the last few seconds. */
function useArrived(alerts: readonly Alert[], loaded: boolean): readonly string[] {
  const known = useRef<string[] | null>(null) // null: what was there at first is not new
  const [arrived, setArrived] = useState<readonly string[][]>([]) // all that came together

  useEffect(() => {
    if (!loaded) return
    const ids = alerts.map((alert) => alert.alert_id)
    const added = known.current ? ids.filter((id) => !known.current!.includes(id)) : []
    known.current = ids
    if (added.length === 0) return
    setArrived((all) => [...all, added])
    setTimeout(() => setArrived((all) => all.filter((each) => each !== added)), NEW_MS)
  }, [alerts, loaded])

  return arrived.flat()
}

function Tabs(props: {
  tab: Tab
  onTab: (tab: Tab) => void
  labels: [tab: Tab, name: string, count: number | null][]
}) {
  const { tab, onTab, labels } = props
  const list = useRef<HTMLDivElement>(null)

  // After the last one comes the first again.
  const press = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: TABS.length - 1 }[event.key]
    if (!step) return
    const next = TABS[(TABS.indexOf(tab) + step) % TABS.length]!
    onTab(next)
    list.current!.querySelector<HTMLElement>(`#${next}-tab`)!.focus()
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
