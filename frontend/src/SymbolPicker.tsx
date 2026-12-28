import { formatChange, formatCount, formatPrice } from './format.ts'
import type { MarketSymbol } from './messages.ts'
import { Note } from './Note.tsx'
import type { Texts } from './texts.ts'

interface Props {
  symbols: readonly MarketSymbol[]
  chosen: string | null
  onChoose: (symbol: string) => void
  t: Texts
}

/** Every symbol with its price and its volumes so far. The chosen one is on the chart. */
export function SymbolPicker({ symbols, chosen, onChoose, t }: Props) {
  return (
    <fieldset className="symbols" aria-label={t.columns.symbol}>
      {symbols.map((each) => (
        <label key={each.symbol} className="panel">
          <input
            type="radio"
            name="symbol"
            value={each.symbol}
            checked={each.symbol === chosen}
            onChange={() => onChoose(each.symbol)}
          />
          <strong className="code">{each.symbol}</strong>
          <span className="last">{formatPrice(each.last_price)}</span>
          <Note text={t.changeNote(formatPrice(each.prev_close))} tabStop={false} className="change">
            {each.change_pct === null ? '–' : formatChange(each.change_pct)}
          </Note>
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
        </label>
      ))}
    </fieldset>
  )
}
