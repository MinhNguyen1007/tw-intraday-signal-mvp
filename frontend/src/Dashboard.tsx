import type { View } from './feed.ts'
import { SESSION, type Zone, formatClock, formatCount, formatDate } from './format.ts'
import type { Alert, Replay } from './messages.ts'
import { Note } from './Note.tsx'
import { ReplayControl } from './ReplayControl.tsx'
import { Results } from './Results.tsx'
import { type Language, LANGUAGES, TEXTS, type Texts } from './texts.ts'

interface Props {
  view: View
  language: Language
  onLanguage: (language: Language) => void
}

/** The whole page. It shows what the server says and calculates nothing. */
export function Dashboard({ view, language, onLanguage }: Props) {
  const { connection, replay, alerts } = view
  const t = TEXTS[language]
  const time = sessionTime(replay, alerts)
  return (
    <>
      <header className="band">
        <div className="wide">
          <div className="title">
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
          <div className="clocks">
            <Clock city={t.cities.TST} offset="UTC+8" zone="TST" time={time} />
            <Clock city={t.cities.ICT} offset="UTC+7" zone="ICT" time={time} />
            <dl className="session">
              <div>
                <dt>{t.tradingDay}</dt>
                <dd>{formatDate(time, language) || '–'}</dd>
              </div>
              <div>
                <dt>{t.session}</dt>
                <dd>{`${SESSION.TST.join('–')} TST`}</dd>
                <dd>{`${SESSION.ICT.join('–')} ICT`}</dd>
              </div>
            </dl>
          </div>
        </div>
      </header>

      <main className="wide">
        {connection === 'RECONNECTING' && (
          <p className="warning" role="alert">
            {replay ? t.lost : t.unreachable}
          </p>
        )}

        <div className="panel strip">
          <ReplayControl replay={replay} live={connection === 'LIVE'} t={t} />
          <Counts replay={replay} t={t} />
        </div>

        <Results view={view} language={language} />
      </main>
    </>
  )
}

/**
 * The server sends its time only now and then, but every alert and trade at once. The latest of
 * all these times is what the session has certainly reached.
 */
function sessionTime(replay: Replay | null, alerts: readonly Alert[]): string | null {
  if (!replay || replay.session_time_tst === null) return null
  return alerts
    .flatMap(({ timestamp_tst, simulation }) => [
      timestamp_tst,
      simulation.entry_time_tst,
      simulation.exit_time_tst,
    ])
    .filter((time) => time !== null)
    .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), replay.session_time_tst)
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
    ['clean', t.clean, replay?.clean_ticks, t.cleanNote],
    ['dirty', t.dirty, replay?.dirty_ticks, t.dirtyNote],
    ['flagged', t.flagged, replay?.flagged_ticks, t.flaggedNote],
    ['suppressed', t.suppressed, replay?.suppressed_alerts, t.suppressedNote],
  ] as const
  return (
    <dl className="counts">
      {counts.map(([key, label, count, note]) => (
        <div key={key}>
          <dt>
            <Note text={note}>{label}</Note>
          </dt>
          <dd className="number">{count === undefined ? '–' : formatCount(count)}</dd>
        </div>
      ))}
    </dl>
  )
}
