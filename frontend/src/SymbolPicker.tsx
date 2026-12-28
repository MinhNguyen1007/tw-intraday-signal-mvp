import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatChange, formatCount, formatPrice } from './format.ts'
import type { Alert, MarketSymbol } from './messages.ts'
import { Note } from './Note.tsx'
import type { Texts } from './texts.ts'

interface Props {
  symbols: readonly MarketSymbol[]
  chosen: string | null
  alerts: readonly Alert[] // of all symbols
  arrived: readonly string[] // the ids of those that are new
  onChoose: (symbol: string) => void
  t: Texts
}

/** The symbols that are out of sight. */
interface Hidden {
  before: string[]
  after: string[]
}

/**
 * Every symbol with its price, its alerts and its volumes so far. The chosen one is on the chart.
 * They stand in one row, which scrolls if there are many.
 */
export function SymbolPicker({ symbols, chosen, alerts, arrived, onChoose, t }: Props) {
  const strip = useRef<HTMLFieldSetElement>(null)
  const [hidden, setHidden] = useState<Hidden | null>(null) // null: all of them fit
  const [waiting, setWaiting] = useState<readonly string[]>([]) // hidden, with an alert nobody has seen

  const alertsOf = (symbol: string) => alerts.filter((alert) => alert.symbol === symbol)
  const hasNew = (symbol: string) => alertsOf(symbol).some((alert) => arrived.includes(alert.alert_id))
  const names = symbols.map((each) => each.symbol).join()

  const nowWaiting = hidden
    ? [...hidden.before, ...hidden.after].filter((symbol) => waiting.includes(symbol) || hasNew(symbol))
    : []
  if (nowWaiting.join() !== waiting.join()) setWaiting(nowWaiting)

  const look = () => {
    const next = hiddenIn(strip.current!)
    setHidden((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
  }
  useLayoutEffect(look, [names])
  useEffect(() => {
    const observer = new ResizeObserver(look)
    observer.observe(strip.current!.parentElement!)
    return () => observer.disconnect()
  }, [])
  // An alert or news may have chosen a symbol that is out of sight. A new replay brings the symbols
  // one after the other, and once they do not fit, the two buttons take some of the row.
  const allFit = hidden === null
  useEffect(() => {
    if (chosen !== null) bringIntoSight(strip.current!, chosen)
  }, [chosen, names, allFit])

  const more = (side: 'before' | 'after') => {
    if (!hidden) return null
    const those = hidden[side]
    const next = side === 'before' ? those.at(-1) : those[0] // the nearest one
    const fresh = those.filter((symbol) => waiting.includes(symbol))
    const nearest = side === 'before' ? fresh.at(-1) : fresh[0]
    const label = nearest ?? formatCount(those.length)
    return (
      <button
        type="button"
        className={nearest ? 'symbols-more new' : 'symbols-more'}
        aria-label={nearest ? t.newAlertFor(fresh.join(', ')) : `${t.moreSymbols}: ${those.length}`}
        aria-disabled={those.length === 0}
        onClick={() => {
          if (nearest) bringIntoSight(strip.current!, nearest)
          else if (next) bringIntoSight(strip.current!, next, side)
        }}
      >
        {side === 'before' ? `‹ ${label}` : `${label} ›`}
      </button>
    )
  }

  return (
    <div className="strip-of-symbols">
      {more('before')}
      <fieldset className="symbols" aria-label={t.columns.symbol} ref={strip} onScroll={look}>
        {symbols.map((each) => (
          <label key={each.symbol} className={hasNew(each.symbol) ? 'panel new' : 'panel'}>
            <input
              type="radio"
              name="symbol"
              value={each.symbol}
              checked={each.symbol === chosen}
              onChange={() => onChoose(each.symbol)}
            />
            <span className="card">
              <strong className="code">{each.symbol}</strong>
              <span className="last">{formatPrice(each.last_price)}</span>
              <Note text={t.changeNote(formatPrice(each.prev_close))} tabStop={false} className="change">
                {each.change_pct === null ? '–' : formatChange(each.change_pct)}
              </Note>
              <span className="raised">
                {t.alerts} <b>{formatCount(alertsOf(each.symbol).length)}</b>
              </span>
              <span className="volumes">
                <span>
                  <Note text={t.buyNote} tabStop={false}>
                    {t.aggressiveBuy}
                  </Note>{' '}
                  <b>{formatCount(each.buy_volume)}</b>
                </span>
                <span>
                  <Note text={t.sellNote} tabStop={false}>
                    {t.aggressiveSell}
                  </Note>{' '}
                  <b>{formatCount(each.sell_volume)}</b>
                </span>
              </span>
              {/* The same numbers as a picture: the browser divides the width by them. */}
              <span className="balance" aria-hidden="true">
                <i style={{ flexGrow: each.buy_volume, background: 'var(--buy)' }} />
                <i style={{ flexGrow: each.unknown_volume, background: 'var(--unknown)' }} />
                <i style={{ flexGrow: each.sell_volume, background: 'var(--sell)' }} />
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {more('after')}
    </div>
  )
}

const cardsIn = (strip: HTMLElement) =>
  [...strip.querySelectorAll<HTMLInputElement>('input')].map((input) => ({
    symbol: input.value,
    box: input.parentElement!.getBoundingClientRect(),
  }))

function hiddenIn(strip: HTMLElement): Hidden | null {
  // Compared with the whole row: the two buttons take some of it, but only if they are needed.
  if (strip.scrollWidth <= strip.parentElement!.clientWidth) return null
  const { left, right } = strip.getBoundingClientRect()
  const cards = cardsIn(strip)
  return {
    before: cards.filter(({ box }) => box.left < left - 1).map(({ symbol }) => symbol),
    after: cards.filter(({ box }) => box.left >= left - 1 && box.right > right + 1).map(({ symbol }) => symbol),
  }
}

/**
 * Scrolls the row, and never the page. With a side the card goes to the other end, so that as many
 * as possible of its neighbours come with it.
 */
function bringIntoSight(strip: HTMLElement, symbol: string, side?: 'before' | 'after') {
  const { left, right } = strip.getBoundingClientRect()
  const box = cardsIn(strip).find((card) => card.symbol === symbol)?.box
  if (!box) return
  if (side ? side === 'after' : box.left < left) strip.scrollLeft += box.left - left
  else if (side || box.right > right) strip.scrollLeft += box.right - right
}
