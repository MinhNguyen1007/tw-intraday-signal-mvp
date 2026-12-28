import { type SubmitEvent, useId, useRef, useState } from 'react'
import { parseSpeed } from './format.ts'
import type { Replay } from './messages.ts'
import { type Problem, startReplay } from './startReplay.ts'
import type { Texts } from './texts.ts'

export const PRESETS = ['60', '300', '600']
const CUSTOM = 'custom'

interface Choice {
  option: string // one of the presets, or CUSTOM
  custom: string // what is typed in the field
}

interface Props {
  replay: Replay | null
  live: boolean
  t: Texts
}

/** The status of the replay, the choice of speed and the start button. */
export function ReplayControl({ replay, live, t }: Props) {
  const [choice, setChoice] = useState<Choice>({ option: '60', custom: '' })
  const [loaded, setLoaded] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const problemId = useId()
  const status = useRef<HTMLDivElement>(null)

  // Loading the page again must not hide at which speed the last replay ran. Only once: after
  // that the choice belongs to the reader.
  if (!loaded && replay) {
    setLoaded(true)
    if (replay.speed !== null) setChoice(choiceOf(replay.speed))
  }

  // A problem is only true for the situation it was reported in.
  const situation = `${live} ${replay?.status}`
  const [lastSituation, setLastSituation] = useState(situation)
  if (situation !== lastSituation) {
    setLastSituation(situation)
    setProblem(null)
  }

  const running = replay?.status === 'RUNNING'
  const reason = replay && explainStop(replay, t)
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
      setProblem('INVALID_SPEED')
      return
    }
    setProblem(null)
    setChoice(choiceOf(speed)) // 600x that was typed is the button 600x, as while it runs
    // The button and the field are locked from now on, and what is locked loses the focus.
    status.current!.focus()
    setSending(true)
    const answer = await startReplay(speed)
    setSending(false)
    setProblem(answer)
  }

  return (
    <form className="control" onSubmit={submit} noValidate>
      <div className="status" data-status={replay?.status} ref={status} tabIndex={-1}>
        <p className="name">{replay ? t.status[replay.status] : '–'}</p>
        {reason && <p>{reason}</p>}
      </div>

      <fieldset disabled={!live || running || sending}>
        <legend>{t.speed}</legend>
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
          <span>{t.custom}</span>
        </label>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          aria-label={t.customSpeed}
          aria-invalid={problem === 'INVALID_SPEED'}
          aria-describedby={problemId}
          placeholder={t.example}
          value={shown.custom}
          onFocus={() => choose({ ...choice, option: CUSTOM })}
          onChange={(event) => choose({ option: CUSTOM, custom: event.target.value })}
        />
      </fieldset>

      <button type="submit" disabled={!live || running || sending}>
        {running ? t.running : replay && replay.status !== 'IDLE' ? t.startAgain : t.start}
      </button>

      <p className="problem" id={problemId} role="alert">
        {problem && t.problems[problem]}
      </p>
    </form>
  )
}

function choiceOf(speed: number): Choice {
  const text = String(speed)
  return PRESETS.includes(text) ? { option: text, custom: '' } : { option: CUSTOM, custom: text }
}

/** Why the replay did not reach the end of the day, or null if nothing went wrong. */
function explainStop({ status, error }: Replay, t: Texts): string | null {
  if (status === 'INTERRUPTED') return t.interrupted
  if (status === 'FAILED') return error === null ? t.noReason : t.reason(error)
  return null
}
