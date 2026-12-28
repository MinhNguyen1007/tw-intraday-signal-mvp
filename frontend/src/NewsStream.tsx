import { memo, useEffect, useRef } from 'react'
import { formatClock } from './format.ts'
import type { News } from './messages.ts'
import { NewestFirst } from './NewestFirst.tsx'
import { SymbolFilter } from './SymbolFilter.tsx'
import type { Texts } from './texts.ts'

interface Props {
  news: readonly News[] // from top to bottom
  symbol: string | null // the one on the chart
  onlySymbol: boolean // whether the news is only about that one
  onFilter: (onlySymbol: boolean) => void
  open: { id: string } | null // the news whose text is shown. A new object for every click.
  cited: readonly string[] // what the open report cites
  onOpen: (news: News | null) => void // has to be the same function every time
  t: Texts
}

/** All news published so far, the newest on top. It is shown as plain text, never as HTML. */
export function NewsStream({ news, symbol, onlySymbol, onFilter, open, cited, onOpen, t }: Props) {
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    // The text may have opened below the edge, or the click was on the chart.
    if (open) list.current!.querySelector('li.open')?.scrollIntoView({ block: 'nearest' })
  }, [open])
  return (
    <>
      <SymbolFilter
        name="news"
        label={t.newsAbout}
        symbol={symbol}
        only={onlySymbol}
        onChange={onFilter}
        t={t}
      />
      {news.length === 0 && <p className="empty">{t.noNews}</p>}
      <NewestFirst
        ids={news.map((item) => item.id)}
        list={onlySymbol ? `${symbol}` : ''}
        reveal={open}
        reading={open?.id}
        t={t}
      >
        {(from, to) => (
          <ol ref={list}>
            {news.map((item, i) => (
              <Item
                key={item.id}
                item={item}
                more={i < from || i >= to}
                open={item.id === open?.id}
                cited={cited.includes(item.id)}
                onOpen={onOpen}
                t={t}
              />
            ))}
          </ol>
        )}
      </NewestFirst>
    </>
  )
}

/** Drawn again only if something in it has changed: there may be hundreds. */
const Item = memo(function Item(props: {
  item: News
  more: boolean
  open: boolean
  cited: boolean
  onOpen: Props['onOpen']
  t: Texts
}) {
  const { item, more, open, cited, onOpen, t } = props
  return (
    <li className={open ? 'open' : undefined} data-id={item.id} data-more={more || undefined}>
      <p className="meta">
        <span>{formatClock(item.timestamp_tst, 'TST')} TST</span> <strong>{item.symbol}</strong>{' '}
        <code>{item.id}</code>
        {cited && <span className="cited">{t.citedHere}</span>}
      </p>
      <button
        type="button"
        aria-expanded={open}
        lang={languageOf(item.headline)}
        onClick={() => onOpen(open ? null : item)}
      >
        {item.headline}
      </button>
      {open && <p lang={languageOf(item.body)}>{item.body}</p>}
    </li>
  )
})

/** News is in English or in Traditional Chinese, which has its own letter forms. */
export function languageOf(text: string): string {
  return /\p{Script=Han}/u.test(text) ? 'zh-Hant' : 'en'
}
