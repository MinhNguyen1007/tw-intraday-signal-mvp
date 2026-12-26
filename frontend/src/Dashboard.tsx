import type { View } from './feed.ts'
import { type Zone, formatClock, formatCount, formatDate } from './format.ts'
import type { Replay } from './messages.ts'
import { ReplayControl } from './ReplayControl.tsx'
import { type Language, LANGUAGES, TEXTS, type Texts } from './texts.ts'

interface Props {
  view: View
  language: Language
  onLanguage: (language: Language) => void
}

/** The whole page. It shows what the server says and calculates nothing. */
export function Dashboard({ view: { connection, replay, alerts }, language, onLanguage }: Props) {
  const t = TEXTS[language]
  const time = replay?.session_time_tst ?? null
  return (
    <>
      <header className="band">
        <div className="wide title-row">
          <div>
            <h1>{t.title}</h1>
            <p>{t.notice}</p>
          </div>
          <div className="tools">
            <p className="connection" data-connection={connection} role="status">
              {t.connection[connection]}
            </p>
            <div className="languages" role="group" aria-label={t.language}>
              {LANGUAGES.map((each) => (
                <button
                  key={each}
                  type="button"
                  lang={each}
                  title={TEXTS[each].name}
                  aria-pressed={each === language}
                  onClick={() => onLanguage(each)}
                >
                  {each.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="wide clock-row">
          <Clock city={t.cities.TST} offset="UTC+8" zone="TST" time={time} />
          <Clock city={t.cities.ICT} offset="UTC+7" zone="ICT" time={time} />
          <dl className="session">
            <div>
              <dt>{t.tradingDay}</dt>
              <dd>{formatDate(time, language) || '–'}</dd>
            </div>
            <div>
              <dt>{t.session}</dt>
              <dd>09:00–13:30 TST</dd>
              <dd>08:00–12:30 ICT</dd>
            </div>
          </dl>
        </div>
      </header>

      <main className="wide">
        {connection === 'RECONNECTING' && (
          <p className="warning" role="alert">
            {replay ? t.lost : t.unreachable}
          </p>
        )}

        <ReplayControl replay={replay} live={connection === 'LIVE'} t={t} />
        <Counts replay={replay} t={t} />

        <div className="results">
          <section className="panel">
            <h2>
              {t.alerts} <span className="badge">{formatCount(alerts.length)}</span>
            </h2>
            <p className="empty">{alerts.length === 0 ? t.noAlerts : t.alertsLater}</p>
          </section>
          <section className="panel">
            <h2>{t.report}</h2>
            <p className="empty">{t.reportLater}</p>
          </section>
        </div>
      </main>
    </>
  )
}

function Clock(props: { city: string; offset: string; zone: Zone; time: string | null }) {
  return (
    <div className="clock">
      <p>
        {props.city} <span>{`${props.zone} (${props.offset})`}</span>
      </p>
      <p className="digits" data-empty={props.time === null}>
        {formatClock(props.time, props.zone)}
      </p>
    </div>
  )
}

function Counts({ replay, t: { counts: t } }: { replay: Replay | null; t: Texts }) {
  const counts = [
    ['clean', t.clean, replay?.clean_ticks, t.cleanMeaning],
    ['dirty', t.dirty, replay?.dirty_ticks, t.dirtyMeaning],
    ['flagged', t.flagged, replay?.flagged_ticks, t.flaggedMeaning],
    ['suppressed', t.suppressed, replay?.suppressed_alerts, t.suppressedMeaning],
  ] as const
  return (
    <dl className="panel counts">
      {counts.map(([key, label, count, meaning]) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd className="number">{count === undefined ? '–' : formatCount(count)}</dd>
          <dd className="meaning">{meaning}</dd>
        </div>
      ))}
    </dl>
  )
}
