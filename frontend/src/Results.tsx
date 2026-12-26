import { useState } from 'react'
import { AlertTable } from './AlertTable.tsx'
import type { View } from './feed.ts'
import { formatCount } from './format.ts'
import { ReportPanel } from './ReportPanel.tsx'
import { type Language, TEXTS } from './texts.ts'

/** The table of alerts, and next to it the report of the one that is open. */
export function Results({ view, language }: { view: View; language: Language }) {
  const { connection, alerts } = view
  const t = TEXTS[language]
  const [selected, setSelected] = useState<string | null>(null)
  const alert = alerts.find((row) => row.alert_id === selected) ?? null

  // A new replay has emptied the list. It will raise the same alert ids again, and the report
  // must not open by itself then.
  if (selected !== null && alert === null) setSelected(null)

  return (
    <div className="results">
      <section className="panel">
        <h2>
          {t.alerts} <span className="count">{formatCount(alerts.length)}</span>
        </h2>
        {alerts.length === 0 ? (
          <p className="empty">{t.noAlerts}</p>
        ) : (
          <AlertTable alerts={alerts} selected={selected} onSelect={setSelected} t={t} />
        )}
      </section>
      <ReportPanel alert={alert} live={connection === 'LIVE'} language={language} />
    </div>
  )
}
