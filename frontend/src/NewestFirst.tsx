import { Component, type ReactNode, createRef } from 'react'
import { formatCount } from './format.ts'
import type { Texts } from './texts.ts'

const FEW = 5 // rows that a phone shows at first
const MORE = 10 // and with every press of the button

interface Props {
  ids: readonly string[] // of all rows, from top to bottom. Every row has its own as data-id.
  list: string // what the rows are chosen by. Another list is read from its beginning.
  reveal: { id: string } | null // a phone has to show this row too. A new object asks again.
  children: (limit: number) => ReactNode // the rows. Those from `limit` on have data-more.
  t: Texts
}

interface State {
  place: 'top' | 'inside' | 'below' // where somebody reads: from the first row, further down, past it
  seen: string | null // the newest row when somebody was at the top
  newest: string | null
  limit: number
  list: string
  reveal: Props['reveal']
}

/**
 * A list that gets its new rows on top, and does not move what somebody is reading.
 *
 * On a large screen the list scrolls inside of its frame. On a phone the page scrolls instead,
 * and only the first rows are shown, see data-more in style.css.
 */
export class NewestFirst extends Component<Props, State> {
  box = createRef<HTMLDivElement>()
  rest = 0 // less than a pixel that could not be scrolled, or many new rows would add up to a drift
  override state: State = {
    ...{ place: 'top', seen: null, newest: null, limit: FEW },
    ...{ list: this.props.list, reveal: null },
  }

  static getDerivedStateFromProps({ ids, list, reveal }: Props, old: State): State {
    const newest = ids[0] ?? null
    const isOther = list !== old.list || newest === null
    const place = isOther ? 'top' : old.place
    let limit = isOther ? FEW : old.limit
    // The row at the end must not vanish from the screen because one has come on top.
    if (place === 'inside' && old.newest !== null) limit += Math.max(ids.indexOf(old.newest), 0)
    if (reveal && reveal !== old.reveal) limit = Math.max(limit, ids.indexOf(reveal.id) + 1)
    return { place, seen: place === 'top' ? newest : old.seen, newest, limit, list, reveal }
  }

  override componentDidMount() {
    window.addEventListener('scroll', this.look, { passive: true })
  }
  override componentWillUnmount() {
    window.removeEventListener('scroll', this.look)
  }

  // Only a class can look at the page before React changes it.
  override getSnapshotBeforeUpdate() {
    const { place, rows, row } = this.measure()
    if (place === 'top') return null
    const held = row ?? rows.at(-1)! // the first row in sight, or all of them are above the screen
    return { held, top: topOf(held), bottom: this.box.current!.getBoundingClientRect().bottom }
  }
  override componentDidUpdate(
    before: Props,
    _state: State,
    held: { held: HTMLElement; top: number; bottom: number } | null,
  ) {
    const box = this.box.current!
    const own = scrollsItself(box)
    if (before.list !== this.props.list) {
      if (own) box.scrollTop = 0
    } else if (held) {
      const isThere = held.held.isConnected && (own || !held.held.hasAttribute('data-more'))
      const pushed = () =>
        isThere ? topOf(held.held) - held.top : box.getBoundingClientRect().bottom - held.bottom
      if (pushed() === 0) return
      const by = pushed() + this.rest
      if (own) box.scrollTop += by
      else window.scrollBy(0, by)
      this.rest = Math.max(-1, Math.min(pushed() + this.rest, 1))
    }
  }

  measure() {
    const box = this.box.current!
    const own = scrollsItself(box)
    const rows = [...box.querySelectorAll<HTMLElement>(own ? '[data-id]' : '[data-id]:not([data-more])')]
    // Where reading begins: below the names of the columns, which stay in sight.
    const head = box.querySelector('thead')?.getBoundingClientRect().height ?? 0
    const start = own ? topOf(box) + head : 0
    if (!rows[0] || topOf(rows[0]) >= start - 1) return { place: 'top', rows } as const
    const row = rows.find((each) => each.getBoundingClientRect().bottom > start)
    return { place: row ? 'inside' : 'below', rows, row } as const
  }

  look = () => {
    const { place } = this.measure()
    if (place !== this.state.place) this.setState({ place })
  }

  toTop = () => {
    const box = this.box.current!
    if (scrollsItself(box)) box.scrollTop = 0
    else window.scrollBy(0, topOf(box) - 60) // with the title of the list
    // The button is about to vanish. The keyboard goes on from the newest row.
    box.querySelector<HTMLElement>('[data-id] button')?.focus({ preventScroll: true })
    this.look()
  }

  override render() {
    const { ids, children, t } = this.props
    const { place, seen, limit } = this.state
    const unseen = place === 'top' || seen === null ? 0 : Math.max(ids.indexOf(seen), 0)
    return (
      <div className="newest" ref={this.box} onScroll={this.look}>
        <div className="jump">
          {unseen > 0 && (
            <button type="button" onClick={this.toTop}>
              {t.newRows(formatCount(unseen))}
            </button>
          )}
        </div>
        {children(limit)}
        {ids.length > limit && (
          <button type="button" className="show-more" onClick={() => this.setState({ limit: limit + MORE })}>
            {t.showMore} · {formatCount(ids.length - limit)}
          </button>
        )}
      </div>
    )
  }
}

const topOf = (element: Element) => element.getBoundingClientRect().top

/** On a phone it does not: a list that scrolls inside of a page that scrolls is hard to use. */
const scrollsItself = (box: Element) => ['auto', 'scroll'].includes(getComputedStyle(box).overflowY)
