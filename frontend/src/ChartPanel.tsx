import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { type Picked, type PriceChart, createPriceChart } from './chart.ts'
import { FirstLook } from './FirstLook.tsx'
import { formatCount, formatPeriod, formatPrice } from './format.ts'
import type { Candle } from './messages.ts'
import { Note } from './Note.tsx'
import { type Scene, candleAt, candleStart, dayOf, minuteOf } from './scene.ts'
import type { Texts } from './texts.ts'
import {
  type Day,
  SHORTEST,
  type View,
  followed,
  hasNewest,
  latest,
  moved,
  showing,
  stepped,
  whole,
  zoomed,
} from './view.ts'

const LENGTHS = [1, 5] as const // of a candle, in minutes. The server sends both.
export type CandleMinutes = (typeof LENGTHS)[number]

/** Something that has been chosen outside of the chart, and has to come into sight. */
export interface Goal {
  from: string
  to: string | null // when a trade was over
}

interface Props {
  scene: Scene | null // null: there is no price yet
  isFirst: boolean // no replay was ever started
  goal: Goal | null // a new object asks again
  minutes: CandleMinutes
  onMinutes: (minutes: CandleMinutes) => void
  onPick: (mark: Picked) => void // a click on a mark
  onDeselect: () => void // the open alert is no longer wanted
  t: Texts
}

/** Candles and volumes of one symbol, the figures of one candle, and what the signs mean. */
export function ChartPanel({ scene, isFirst, goal, minutes, onMinutes, onPick, onDeselect, t }: Props) {
  const [hovered, setHovered] = useState<string | null>(null) // when that candle begins
  const open = scene?.alerts.find((mark) => mark.open)
  const { day, view, change } = useView(scene, goal)

  const news = scene?.news.find((mark) => mark.open)

  // A finger leaves no candle, as a mouse does. So a new choice has to end the old one.
  // chart.ts takes away the lines that it has left.
  const choice = `${scene?.symbol} ${open?.id} ${news?.id} ${scene?.session.candle_minutes}`
  const [oldChoice, setOldChoice] = useState(choice)
  if (choice !== oldChoice) {
    setOldChoice(choice)
    setHovered(null)
  }

  const step = (factor: number) => {
    const minute = (position: number) => (position + 0.5) * scene!.session.candle_minutes
    const chosen = open && { moment: minute(open.position), end: open.exit && minute(open.exit.position) }
    change((old, day) => stepped(old, factor, chosen ?? null, day))
  }
  return (
    <section className="panel chart">
      {scene && day && view ? (
        <>
          <div className="of-symbol">
            <strong>{scene.symbol}</strong>
            <Readout {...figuresOf(scene, hovered)} onDeselect={open && onDeselect} t={t} />
          </div>
          <Plot
            scene={scene}
            view={view}
            onHover={setHovered}
            onPick={onPick}
            onZoom={(factor, minute) => change((old, day) => zoomed(old, factor, minute, day))}
            onStep={step}
            onMove={(by) => change((old, day) => moved(old, by, day))}
            label={t.chartOf(scene.symbol)}
          />
          <div className="below">
            <Legend t={t} />
            <Tools
              view={view}
              day={day}
              minutes={minutes}
              onMinutes={onMinutes}
              onStep={step}
              onFit={() => change((_, day) => whole(day))}
              onLatest={() => change(latest)}
              t={t}
            />
          </div>
        </>
      ) : isFirst ? (
        <FirstLook t={t} />
      ) : (
        <p className="no-prices">{t.noPrices}</p>
      )}
    </section>
  )
}

interface Figures {
  time: string
  candle: Candle | null // null: there was no trade then
}

/** The candle under the mouse, or else of what was clicked last, or else the newest one. */
function figuresOf({ session, candles, alerts, news }: Scene, hovered: string | null): Figures {
  const pointed = candles.find((each) => each.time_tst === hovered)
  // To choose an alert closes the news, so news that is open was chosen after the alert.
  const item = pointed ? undefined : news.find((mark) => mark.open)
  if (item) {
    // Where it has no candle, the figures of another one would look like its own.
    if (!item.inSession) return { time: item.clock, candle: null }
    const time = formatPeriod(candleStart(item.position, session), session.candle_minutes)
    return { time, candle: candleAt(item.position, candles, session) ?? null }
  }
  const alert = alerts.find((mark) => mark.open)
  const candle = pointed ?? (alert && candleAt(alert.position, candles, session)) ?? candles.at(-1)!
  return { time: formatPeriod(candle.time_tst, session.candle_minutes), candle }
}

/** The part of the session that is in sight. It starts with all of it. */
function useView(scene: Scene | null, goal: Goal | null) {
  const day = scene && scene.candles.length > 0 ? dayOf(scene) : null
  const [view, setView] = useState<View | null>(null) // null: the whole session, however long it is
  const [old, setOld] = useState({ day, goal })

  if (goal !== old.goal || JSON.stringify(day) !== JSON.stringify(old.day)) {
    setOld({ day, goal })
    // Without a day there is no candle: a new replay has begun.
    let next = view && old.day && day ? followed(view, old.day, day) : null
    if (day && goal && goal !== old.goal) {
      const [from, to] = [goal.from, goal.to].map((time) => time && minuteOf(time, scene!.session))
      next = showing(next ?? whole(day), from as number, to as number | null, day)
    }
    setView(next)
  }

  /** Several changes may come before the next picture, so each begins where the last one ended. */
  const change = (by: (view: View, day: Day) => View) => {
    if (day) setView((view) => by(view ?? whole(day), day))
  }
  return { day, view: view ?? (day && whole(day)), change }
}

/** Lets the chart, which knows nothing of React, follow the scene. */
function Plot(props: {
  scene: Scene
  view: View
  onHover: (candleTime: string | null) => void
  onPick: (mark: Picked) => void
  onZoom: (factor: number, minute: number) => void
  onStep: (factor: number) => void
  onMove: (minutes: number) => void
  label: string
}) {
  const { scene, view, onHover, label } = props
  const { from, to } = view
  const place = useRef<HTMLDivElement>(null)
  const chart = useRef<PriceChart>(null)
  const handlers = useRef(props)

  useEffect(() => {
    handlers.current = props
  })
  useEffect(() => {
    const created = createPriceChart(place.current!, {
      onHover,
      onPick: (mark) => handlers.current.onPick(mark),
      onZoom: (factor, minute) => handlers.current.onZoom(factor, minute),
      onMove: (minutes) => handlers.current.onMove(minutes),
    })
    chart.current = created
    return () => {
      created.remove()
      onHover(null) // or the next replay would begin with a candle that nobody points at
    }
  }, [onHover])
  useEffect(() => {
    chart.current!.show(scene, { from, to })
  }, [scene, from, to])

  const press = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return // these belong to the browser
    if (event.key === 'ArrowLeft') props.onMove((from - to) / 10)
    else if (event.key === 'ArrowRight') props.onMove((to - from) / 10)
    else if (event.key === '+' || event.key === '=') props.onStep(STEP)
    else if (event.key === '-') props.onStep(1 / STEP)
    else return
    event.preventDefault()
  }
  return <div className="plot" ref={place} role="img" aria-label={label} tabIndex={0} onKeyDown={press} />
}

const STEP = 1.5 // of the buttons and keys

/** The buttons for the part in sight and for the length of the candles. */
function Tools(props: {
  view: View
  day: Day
  minutes: CandleMinutes
  onMinutes: Props['onMinutes']
  onStep: (factor: number) => void
  onFit: () => void
  onLatest: () => void
  t: Texts
}) {
  const { view, day, minutes, onMinutes, onStep, onFit, onLatest, t } = props
  const size = view.to - view.from
  const [isWhole, isShortest] = [size >= day.length, size <= SHORTEST]
  // A button that is locked would lose the focus, so it only says that there is nothing to do.
  return (
    <div className="tools-of-chart" role="group" aria-label={t.view}>
      {!hasNewest(view, day) && (
        <button
          type="button"
          className="latest"
          onClick={(event) => {
            // It is about to vanish. The keyboard goes on at the chart.
            event.currentTarget.closest('.chart')!.querySelector<HTMLElement>('.plot')!.focus({ preventScroll: true })
            onLatest()
          }}
        >
          {t.latest}
        </button>
      )}
      {LENGTHS.map((each) => (
        <button key={each} type="button" aria-pressed={each === minutes} onClick={() => onMinutes(each)}>
          {each}m
        </button>
      ))}
      <button
        type="button"
        aria-label={t.zoomOut}
        title={`${t.zoomOut} · ${t.wheel}`}
        aria-disabled={isWhole}
        onClick={() => onStep(1 / STEP)}
      >
        −
      </button>
      <button
        type="button"
        aria-label={t.zoomIn}
        title={`${t.zoomIn} · ${t.wheel}`}
        aria-disabled={isShortest}
        onClick={() => onStep(STEP)}
      >
        +
      </button>
      <button type="button" title={t.fitNote} aria-disabled={isWhole} onClick={onFit}>
        {t.fit}
      </button>
    </div>
  )
}

function Readout(props: Figures & {
  onDeselect?: () => void // missing: no alert is open on this chart
  t: Texts
}) {
  const { time, candle, onDeselect, t } = props
  const written = (value: number | undefined, format: (value: number) => string) =>
    value === undefined ? '–' : format(value)
  const prices = [
    [t.open, candle?.open],
    [t.high, candle?.high],
    [t.low, candle?.low],
    [t.close, candle?.close],
  ] as const
  const volumes = [
    ['buy', t.buy, t.buyNote, candle?.buy_volume],
    ['sell', t.sell, t.sellNote, candle?.sell_volume],
    ['unknown', t.unknown, t.unknownNote, candle?.unknown_volume],
  ] as const
  return (
    <p className="readout">
      <b>{time} TST</b>
      {prices.map(([label, value]) => (
        <span key={label}>
          {label} <b>{written(value, formatPrice)}</b>
        </span>
      ))}
      <span>
        {t.volume} <b>{written(candle?.volume, formatCount)}</b>
      </span>
      {volumes.map(([side, label, note, value]) => (
        <span key={side}>
          <i className="swatch" style={{ background: `var(--${side})` }} />
          <Note text={note}>{label}</Note> <b>{written(value, formatCount)}</b>
        </span>
      ))}
      {onDeselect && (
        <button type="button" onClick={onDeselect}>
          {t.deselect}
        </button>
      )}
    </p>
  )
}

/** Every sign of the chart once, drawn the same way. */
function Legend({ t }: { t: Texts }) {
  const signs = [
    [t.up, <rect x="4" y="1.5" width="6" height="11" fill="var(--up)" stroke="var(--candle)" />],
    [t.down, <rect x="4" y="1.5" width="6" height="11" fill="var(--down)" stroke="var(--down)" />],
    [t.buyAlert, <path d="M7 1.5 13 12H1Z" fill="var(--buy)" />],
    [t.sellAlert, <path d="M7 12.5 13 2H1Z" fill="var(--sell)" />],
    [
      t.simulatedBuy,
      <circle cx="7" cy="7" r="4" fill="#fff" stroke="var(--trade)" strokeWidth="2" />,
      t.simulatedBuyNote,
    ],
    [t.simulatedSell, <circle cx="7" cy="7" r="5" fill="var(--trade)" />, t.simulatedSellNote],
    [t.news, <path d="M7 1.5 12.5 7 7 12.5 1.5 7Z" fill="var(--ink)" />],
  ] as const
  return (
    <ul className="legend">
      {signs.map(([label, sign, note]) => (
        <li key={label}>
          <svg width="14" height="14" aria-hidden="true">
            {sign}
          </svg>
          {note ? <Note text={note}>{label}</Note> : label}
        </li>
      ))}
    </ul>
  )
}
