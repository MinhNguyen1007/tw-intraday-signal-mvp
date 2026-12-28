import { useEffect, useRef, useState } from 'react'
import { type Picked, type PriceChart, createPriceChart } from './chart.ts'
import { formatCount, formatPeriod, formatPrice } from './format.ts'
import type { Candle } from './messages.ts'
import { Note } from './Note.tsx'
import { type Scene, candleAt } from './scene.ts'
import type { Texts } from './texts.ts'

interface Props {
  scene: Scene | null // null: there is no price yet
  onPick: (mark: Picked) => void // a click on a mark
  onDeselect: () => void // the open alert is no longer wanted
  t: Texts
}

/** Candles and volumes of one symbol, the figures of one candle, and what the signs mean. */
export function ChartPanel({ scene, onPick, onDeselect, t }: Props) {
  const [hovered, setHovered] = useState<string | null>(null) // when that candle begins
  const open = scene?.alerts.find((mark) => mark.open)

  // A finger leaves no candle, as a mouse does. So a new choice has to end the old one.
  const choice = `${scene?.symbol} ${open?.id}`
  const [oldChoice, setOldChoice] = useState(choice)
  if (choice !== oldChoice) {
    setOldChoice(choice)
    setHovered(null)
  }

  const candles = scene?.candles ?? []
  const candle =
    candles.find((each) => each.time_tst === hovered) ??
    (open && candleAt(open.position, candles, scene!.session)) ??
    candles.at(-1)
  return (
    <section className="panel chart">
      {scene && candle ? (
        <>
          <Readout candle={candle} minutes={scene.session.candle_minutes} onDeselect={open && onDeselect} t={t} />
          <Plot scene={scene} onHover={setHovered} onPick={onPick} label={t.chartOf(scene.symbol)} />
          <Legend t={t} />
        </>
      ) : (
        <p className="no-prices">{t.noPrices}</p>
      )}
    </section>
  )
}

/** Lets the chart, which knows nothing of React, follow the scene. */
function Plot(props: {
  scene: Scene
  onHover: (candleTime: string | null) => void
  onPick: (mark: Picked) => void
  label: string
}) {
  const { scene, onHover, onPick, label } = props
  const place = useRef<HTMLDivElement>(null)
  const chart = useRef<PriceChart>(null)
  const pick = useRef(onPick)

  useEffect(() => {
    pick.current = onPick
  })
  useEffect(() => {
    const created = createPriceChart(place.current!, {
      onHover,
      onPick: (mark) => pick.current(mark),
    })
    chart.current = created
    return () => {
      created.remove()
      onHover(null) // or the next replay would begin with a candle that nobody points at
    }
  }, [onHover])
  useEffect(() => {
    chart.current!.show(scene)
  }, [scene])

  return <div className="plot" ref={place} role="img" aria-label={label} />
}

function Readout(props: {
  candle: Candle
  minutes: number
  onDeselect?: () => void // missing: no alert is open on this chart
  t: Texts
}) {
  const { candle, minutes, onDeselect, t } = props
  const prices = [
    [t.open, candle.open],
    [t.high, candle.high],
    [t.low, candle.low],
    [t.close, candle.close],
  ] as const
  const volumes = [
    ['buy', t.buy, t.buyNote, candle.buy_volume],
    ['sell', t.sell, t.sellNote, candle.sell_volume],
    ['unknown', t.unknown, t.unknownNote, candle.unknown_volume],
  ] as const
  return (
    <p className="readout">
      <b>{formatPeriod(candle.time_tst, minutes)} TST</b>
      {prices.map(([label, value]) => (
        <span key={label}>
          {label} <b>{formatPrice(value)}</b>
        </span>
      ))}
      <span>
        {t.volume} <b>{formatCount(candle.volume)}</b>
      </span>
      {volumes.map(([side, label, note, value]) => (
        <span key={side}>
          <i className="swatch" style={{ background: `var(--${side})` }} />
          <Note text={note}>{label}</Note> <b>{formatCount(value)}</b>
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
