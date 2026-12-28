import { useEffect, useRef, useState } from 'react'
import { formatClock } from './format.ts'
import type { News } from './messages.ts'
import type { Texts } from './texts.ts'

interface Props {
  news: readonly News[] // oldest first
  symbol: string | null // the one on the chart
  open: string | null // the id of the news whose text is shown
  cited: readonly string[] // what the open report cites
  onOpen: (news: News | null) => void
  t: Texts
}

/** All news published so far, the newest on top. It is shown as plain text, never as HTML. */
export function NewsStream({ news, symbol, open, cited, onOpen, t }: Props) {
  const [onlySymbol, setOnlySymbol] = useState(false)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    // The text may have opened below the edge, or the click was on the chart.
    if (open) list.current!.querySelector('li.open')?.scrollIntoView({ block: 'nearest' })
  }, [open])
  const shown = news.filter((item) => !onlySymbol || item.symbol === symbol).toReversed()
  return (
    <>
      <fieldset className="filter" aria-label={t.newsAbout}>
        {[false, true].map((only) => (
          <label key={String(only)}>
            <input
              type="radio"
              name="news"
              value={only ? 'symbol' : 'all'}
              checked={onlySymbol === only}
              onChange={() => setOnlySymbol(only)}
            />
            <span>{only ? (symbol ?? '–') : t.allNews}</span>
          </label>
        ))}
      </fieldset>
      {shown.length === 0 && <p className="empty">{t.noNews}</p>}
      <ol ref={list}>
        {shown.map((item) => (
          <li key={item.id} className={item.id === open ? 'open' : undefined}>
            <p className="meta">
              <span>{formatClock(item.timestamp_tst, 'TST')} TST</span> <strong>{item.symbol}</strong>{' '}
              <code>{item.id}</code>
              {cited.includes(item.id) && <span className="cited">{t.citedHere}</span>}
            </p>
            <button
              type="button"
              aria-expanded={item.id === open}
              lang={languageOf(item.headline)}
              onClick={() => onOpen(item.id === open ? null : item)}
            >
              {item.headline}
            </button>
            {item.id === open && <p lang={languageOf(item.body)}>{item.body}</p>}
          </li>
        ))}
      </ol>
    </>
  )
}

/** News is in English or in Traditional Chinese, which has its own letter forms. */
export function languageOf(text: string): string {
  return /\p{Script=Han}/u.test(text) ? 'zh-Hant' : 'en'
}
