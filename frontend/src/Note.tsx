import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const MARGIN = 8 // pixels between a note and the edge of the screen

interface Props {
  text: string // the explanation
  children: ReactNode // what is explained
  /** False if the same note stands next to it already, so that the Tab key stops only once. */
  tabStop?: boolean
  className?: string
}

/**
 * A label with a hidden explanation. It appears under the mouse, by keyboard focus or by a tap.
 * It is a part of the body, or a list that scrolls inside of its frame would cut it off.
 */
export function Note({ text, children, tabStop = true, className = '' }: Props) {
  const [open, setOpen] = useState(false)
  const label = useRef<HTMLSpanElement>(null)
  const note = useRef<HTMLSpanElement>(null)
  // The last press: not a mouse, and whether the note was already open.
  const touch = useRef({ used: false, wasOpen: false })

  useLayoutEffect(() => {
    if (!open) return
    const put = () => {
      const { clientHeight: height } = document.documentElement
      const width = document.body.clientWidth // without the place that is kept for a scrollbar
      const size = { width: note.current!.offsetWidth, height: note.current!.offsetHeight }
      const at = label.current!.getBoundingClientRect()
      const { shift, above } = place(at, size, { width, height })
      note.current!.style.left = `${at.left + shift}px`
      note.current!.style.top = `${above ? at.top - size.height : at.bottom}px`
    }
    put()
    // It goes along with its label, whichever list scrolls.
    document.addEventListener('scroll', put, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', put, { capture: true })
  }, [open, text])

  useEffect(() => {
    if (!open) return
    const hide = (event: Event) => {
      const inside = [label, note].some((each) => each.current?.contains(event.target as Node))
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !inside) setOpen(false)
    }
    document.addEventListener('keydown', hide)
    document.addEventListener('pointerdown', hide)
    // Its place was found for the old size of the window.
    const close = () => setOpen(false)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('resize', close)
      document.removeEventListener('keydown', hide)
      document.removeEventListener('pointerdown', hide)
    }
  }, [open])

  const click = (event: MouseEvent) => {
    if (!touch.current.used) return // the mouse has shown it already, so the row may have the click
    event.stopPropagation()
    setOpen(!touch.current.wasOpen)
  }

  return (
    <span
      ref={label}
      className={`note ${className}`}
      tabIndex={tabStop ? 0 : -1}
      aria-description={text}
      onPointerEnter={(event) => event.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && setOpen(false)}
      onPointerDown={(event) =>
        (touch.current = { used: event.pointerType !== 'mouse', wasOpen: open })
      }
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={click}
    >
      {children}
      {open &&
        createPortal(
          <span className="note-text" role="tooltip" ref={note}>
            <span>{text}</span>
          </span>,
          document.body,
        )}
    </span>
  )
}

interface Size {
  width: number
  height: number
}

/** Where a note fits: how far to move it sideways, and whether it goes above its label. */
export function place(
  label: { left: number; top: number; bottom: number },
  note: Size,
  screen: Size,
): { shift: number; above: boolean } {
  const left = Math.max(MARGIN, Math.min(label.left, screen.width - MARGIN - note.width))
  const above = label.bottom + note.height > screen.height && label.top >= note.height
  return { shift: left - label.left, above }
}
