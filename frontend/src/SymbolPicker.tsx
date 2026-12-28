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

/** Every symbol with its price, its alerts and its volumes so far. The chosen one is on the chart. */
export function SymbolPicker({ symbols, chosen, alerts, arrived, onChoose, t }: Props) {
  const alertsOf = (symbol: string) => alerts.filter((alert) => alert.symbol === symbol)
  const hasNew = (symbol: string) => alertsOf(symbol).some((alert) => arrived.includes(alert.alert_id))
  return (
    <fieldset className="symbols" aria-label={t.columns.symbol}>
      {symbols.map((each) => (
        <label key={each.symbol} className={hasNew(each.symbol) ? 'panel new' : 'panel'}>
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
        </label>
      ))}
    </fieldset>
  )
}
