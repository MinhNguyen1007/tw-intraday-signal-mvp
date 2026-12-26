import type { View } from './feed.ts'
import { type Zone, formatClock, formatCount, formatDate } from './format.ts'
import type { Replay } from './messages.ts'
import { ReplayControl } from './ReplayControl.tsx'

const CONNECTIONS = { CONNECTING: 'Connecting…', LIVE: 'Live', RECONNECTING: 'Reconnecting…' }

/** The whole page. It shows what the server says and calculates nothing. */
export function Dashboard({ view: { connection, replay, alerts } }: { view: View }) {
  const time = replay?.session_time_tst ?? null
  return (
    <>
      <header className="band">
        <div className="wide title-row">
          <div>
            <h1>Taiwan Intraday Signal Replay</h1>
            <p>Simulated data for internal research. Not trading advice.</p>
          </div>
          <p className="connection" data-connection={connection} role="status">
            {CONNECTIONS[connection]}
          </p>
        </div>
        <div className="wide clock-row">
          <Clock city="Taipei" offset="UTC+8" zone="TST" time={time} />
          <Clock city="Ho Chi Minh City" offset="UTC+7" zone="ICT" time={time} />
          <dl className="session">
            <div>
              <dt>Trading day</dt>
              <dd>{formatDate(time) || '–'}</dd>
            </div>
            <div>
              <dt>Session</dt>
              <dd>09:00–13:30 TST</dd>
              <dd>08:00–12:30 ICT</dd>
            </div>
          </dl>
        </div>
      </header>

      <main className="wide">
        {connection === 'RECONNECTING' && (
          <p className="warning" role="alert">
            {replay
              ? 'The connection to the server was lost. This page keeps trying to reconnect.' +
                ' Until then, the time and the numbers may be out of date.'
              : 'The server cannot be reached. Check that it is running. This page keeps trying.'}
          </p>
        )}

        <ReplayControl replay={replay} live={connection === 'LIVE'} />
        <Counts replay={replay} />

        <div className="results">
          <section className="panel">
            <h2>
              Alerts <span className="badge">{formatCount(alerts.length)}</span>
            </h2>
            <p className="empty">
              {alerts.length === 0
                ? 'No alerts yet.'
                : 'The table of alerts will be shown here.'}
            </p>
          </section>
          <section className="panel">
            <h2>Report</h2>
            <p className="empty">The report of an alert will be shown here.</p>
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

function Counts({ replay }: { replay: Replay | null }) {
  const counts = [
    ['Clean ticks', replay?.clean_ticks, 'used to look for signals'],
    ['Dirty ticks', replay?.dirty_ticks, 'skipped: invalid values or outside the session'],
    ['Flagged ticks', replay?.flagged_ticks, 'set aside: beyond the daily price limit'],
    ['Suppressed alerts', replay?.suppressed_alerts, 'held back by the cooldown'],
  ] as const
  return (
    <dl className="panel counts">
      {counts.map(([label, count, meaning]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="number">{count === undefined ? '–' : formatCount(count)}</dd>
          <dd className="meaning">{meaning}</dd>
        </div>
      ))}
    </dl>
  )
}
