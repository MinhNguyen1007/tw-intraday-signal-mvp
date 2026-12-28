// @vitest-environment happy-dom
import { act } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Note, place } from './Note.tsx'

let root: Root
let opened: number // how often the row around the first note was clicked

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  opened = 0
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(() =>
    root.render(
      <>
        <p onClick={() => (opened += 1)}>
          <Note text="before costs">Gross</Note>
        </p>
        <button type="button">something else</button>
      </>,
    ),
  )
})
afterEach(async () => {
  await act(() => root.unmount())
  vi.unstubAllGlobals()
})

const label = () => document.querySelector<HTMLElement>('.note')!
const elsewhere = () => document.querySelector<HTMLElement>('button')!
const shown = () => document.querySelector('[role="tooltip"]')?.textContent ?? null

const pointer = (type: string, target: Element, pointerType: string, relatedTarget: Element | null = null) =>
  act(() => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, relatedTarget })))
const press = (key: string) =>
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
/** What a browser reports for one tap with a finger. */
const tap = async (target: HTMLElement) => {
  await pointer('pointerover', target, 'touch')
  await pointer('pointerdown', target, 'touch')
  await pointer('pointerup', target, 'touch')
  await pointer('pointerout', target, 'touch')
  await act(() => target.focus())
  await act(() => target.click())
}

test('hint1: hidden until the mouse is over it', async () => {
  expect(document.body.textContent).toBe('Grosssomething else')
  await pointer('pointerover', label(), 'mouse')
  expect(shown()).toBe('before costs')
  await pointer('pointerout', label(), 'mouse', elsewhere())
  expect(shown()).toBeNull()
})

test('hint2: the keyboard reaches it, and Escape hides it', async () => {
  expect(label().tabIndex).toBe(0)
  await act(() => label().focus())
  expect(shown()).toBe('before costs')
  await press('Escape')
  expect(shown()).toBeNull()

  await act(() => label().blur())
  await act(() => label().focus())
  expect(shown()).toBe('before costs')
  await act(() => elsewhere().focus())
  expect(shown()).toBeNull()
})

test('hint3: a tap shows it, and the next one hides it', async () => {
  await tap(label())
  expect(shown()).toBe('before costs')
  await tap(label())
  expect(shown()).toBeNull()

  // Not every phone takes the focus away when something else is tapped.
  await tap(label())
  await pointer('pointerdown', elsewhere(), 'touch')
  expect(shown()).toBeNull()
})

test('hint7: it is closed when the size of the window changes, because its place was for the old size', async () => {
  await act(() => label().focus())
  expect(shown()).toBe('before costs')
  await act(() => window.dispatchEvent(new Event('resize')))
  expect(shown()).toBeNull()
})

test('hint8: it lies above the page, so no list that scrolls can cut it off', async () => {
  // The label ends at 300 pixels, 20 from the left. Then its list scrolls by 50.
  let bottom = 300
  label().getBoundingClientRect = () => new DOMRect(20, bottom - 20, 40, 20)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
  vi.spyOn(document.body, 'clientWidth', 'get').mockReturnValue(1000)
  await act(() => label().focus())
  const note = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(document.getElementById('root')!.contains(note)).toBe(false)
  expect([note.style.left, note.style.top]).toEqual(['20px', '300px'])
  bottom = 250
  await act(() => document.body.dispatchEvent(new Event('scroll')))
  expect(note.style.top).toBe('250px')
  // A press on the text itself, to select it, does not close it.
  await pointer('pointerdown', note.firstElementChild!, 'mouse')
  expect(shown()).toBe('before costs')
  vi.restoreAllMocks()
})

test('hint4: a tap only shows the note, a mouse click still opens the row', async () => {
  await tap(label())
  expect(opened).toBe(0)

  await pointer('pointerdown', label(), 'mouse')
  await act(() => label().click())
  expect(opened).toBe(1)
})

test('hint5: a screen reader gets the text without opening anything', () => {
  expect(label().getAttribute('aria-description')).toBe('before costs')
  expect(shown()).toBeNull()
})

test('hint6: it stays on the screen', () => {
  const phone = { width: 390, height: 844 }
  const note = { width: 220, height: 40 }
  // There is room: it starts below the label, at its left edge.
  expect(place({ left: 20, top: 100, bottom: 120 }, note, phone)).toEqual({ shift: 0, above: false })
  // From 300 it would end at 300 + 220 = 520. With 8 to spare it has to end at 382, so it
  // starts at 382 - 220 = 162, which is 162 - 300 = -138 from the label.
  expect(place({ left: 300, top: 100, bottom: 120 }, note, phone)).toEqual({ shift: -138, above: false })
  // Below it would end at 830 + 40 = 870, but the screen ends at 844.
  expect(place({ left: 20, top: 810, bottom: 830 }, note, phone)).toEqual({ shift: 0, above: true })
  // No room above either: it stays below, where the page can be scrolled.
  expect(place({ left: 20, top: 10, bottom: 30 }, note, { width: 390, height: 60 })).toEqual({
    shift: 0,
    above: false,
  })
  // Wider than the screen: the beginning of the text is what has to be seen.
  expect(place({ left: 100, top: 100, bottom: 120 }, { width: 400, height: 40 }, phone)).toEqual({
    shift: -92,
    above: false,
  })
})
