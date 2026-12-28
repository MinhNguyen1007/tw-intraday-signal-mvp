import { Fragment } from 'react'
import { formatDuration, replaySeconds } from './format.ts'
import { PRESETS } from './ReplayControl.tsx'
import type { Texts } from './texts.ts'

/** In place of the chart until the first replay: what to press, what it does, how long it takes. */
export function FirstLook({ t }: { t: Texts }) {
  return (
    <div className="first-look">
      <h2>{t.firstLook.start(t.start)}</h2>
      <p>{t.firstLook.what}</p>
      <p className="times">
        {PRESETS.map((speed, i) => (
          <Fragment key={speed}>
            {i > 0 && ' · '}
            <span>
              {speed}x: {formatDuration(replaySeconds(Number(speed)), t)}
            </span>
          </Fragment>
        ))}
      </p>
    </div>
  )
}
