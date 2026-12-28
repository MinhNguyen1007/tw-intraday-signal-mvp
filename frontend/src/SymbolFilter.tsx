import type { Texts } from './texts.ts'

interface Props {
  name: 'alerts' | 'news' // of the list
  label: string
  symbol: string | null // the one on the chart
  only: boolean
  onChange: (only: boolean) => void
  t: Texts
}

/** Everything, or only what is about the symbol on the chart. */
export function SymbolFilter({ name, label, symbol, only, onChange, t }: Props) {
  return (
    <fieldset className="filter" aria-label={label}>
      {[false, true].map((each) => (
        <label key={String(each)}>
          <input
            type="radio"
            name={name}
            value={each ? 'symbol' : 'all'}
            checked={only === each}
            onChange={() => onChange(each)}
          />
          <span>{each ? (symbol ?? '–') : t.all}</span>
        </label>
      ))}
    </fieldset>
  )
}
