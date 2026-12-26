import { type SubmitEvent, useId, useState } from 'react'
import { parseSpeed } from './format.ts'
import type { Replay } from './messages.ts'
import { INVALID_SPEED, startReplay } from './startReplay.ts'

const PRESETS = ['60', '300', '600']
const CUSTOM = 'custom'

interface Choice {
  option: string // one of the presets, or CUSTOM
  custom: string // what is typed in the field
}

/** The status of the replay, the choice of speed and the start button. */
export function ReplayControl({ replay, live }: { replay: Replay | null; live: boolean }) {
  const [choice, setChoice] = useState<Choice>({ option: '60', custom: '' })
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const problemId = useId()

  // A problem is only true for the situation it was reported in.
  const situation = `${live} ${replay?.status}`
  const [lastSituation, setLastSituation] = useState(situation)
  if (situation !== lastSituation) {
    setLastSituation(situation)
    setProblem(null)
  }

  const running = replay?.status === 'RUNNING'
  // Another tab may have started this replay with another speed.
  const shown = running && replay.speed !== null ? choiceOf(replay.speed) : choice

  const choose = (next: Choice) => {
    setChoice(next)
    setProblem(null)
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const speed = parseSpeed(choice.option === CUSTOM ? choice.custom : choice.option)
    if (speed === null) {
      setProblem(INVALID_SPEED)
      return
    }
    setProblem(null)
    setSending(true)
    const answer = await startReplay(speed)
    setSending(false)
    setProblem(answer)
  }

  return (
    <form className="panel control" onSubmit={submit} noValidate>
      <div className="status" data-status={replay?.status}>
        <p className="name">{replay?.status ?? '–'}</p>
        <p>{replay ? describe(replay) : 'Waiting for the server.'}</p>
      </div>

      <fieldset disabled={!live || running || sending}>
        <legend>Speed</legend>
        {PRESETS.map((speed) => (
          <label key={speed}>
            <input
              type="radio"
              name="speed"
              value={speed}
              checked={shown.option === speed}
              onChange={() => choose({ ...choice, option: speed })}
            />
            <span>{speed}x</span>
          </label>
        ))}
        <label>
          <input
            type="radio"
            name="speed"
            value={CUSTOM}
            checked={shown.option === CUSTOM}
            onChange={() => choose({ ...choice, option: CUSTOM })}
          />
          <span>Custom</span>
        </label>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          aria-label="Custom speed"
          aria-invalid={problem === INVALID_SPEED}
          aria-describedby={problemId}
          placeholder="e.g. 120"
          value={shown.custom}
          onFocus={() => choose({ ...choice, option: CUSTOM })}
          onChange={(event) => choose({ option: CUSTOM, custom: event.target.value })}
        />
      </fieldset>

      <button type="submit" disabled={!live || running || sending}>
        {running ? 'Replay running' : replay && replay.status !== 'IDLE' ? 'Start again' : 'Start replay'}
      </button>

      <p className="problem" id={problemId} role="alert">
        {problem}
      </p>
    </form>
  )
}

function choiceOf(speed: number): Choice {
  const text = String(speed)
  return PRESETS.includes(text) ? { option: text, custom: '' } : { option: CUSTOM, custom: text }
}

function describe(replay: Replay): string {
  switch (replay.status) {
    case 'IDLE':
      return 'No replay has been started yet.'
    case 'RUNNING':
      return `Replaying the trading day at ${replay.speed}x.`
    case 'FINISHED':
      return 'The trading day is complete. Starting again clears this result.'
    case 'FAILED':
      return `The replay stopped: ${(replay.error ?? 'the server gave no reason').replace(/\.$/, '')}.`
    case 'INTERRUPTED':
      return 'The server was stopped during this replay. Start again for a full result.'
  }
}
