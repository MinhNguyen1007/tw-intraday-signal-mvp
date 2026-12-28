// What the wheel, the mouse and the fingers do on the chart. The library could do this too, but
// it knows nothing of the session: it would let everybody scroll away from it.

interface Handlers {
  /** factor above 1: closer. x: pixels from the left edge of the element. */
  onZoom: (factor: number, x: number) => void
  /** The chart goes this many pixels to the right, so what is earlier comes into sight. */
  onMove: (pixels: number) => void
}

const HALVED_BY = 300 // so much of a wheel zooms by 2. One step of a mouse is about 100.
const LINE = 33 // pixels, for a browser that counts the wheel in lines
const CLICK = 5 // pixels that a click may tremble. From here on the library sees no click either.
const REST_MS = 240 // a finger that rests longer looks at single candles, see the library

/** Listens until the function that it returns is called. */
export function listenTo(element: HTMLElement, { onZoom, onMove }: Handlers): () => void {
  const ended = new AbortController()
  const { signal } = ended
  // Every button or finger that is down: where it is now, and what it is doing.
  const down = new Map<number, { x: number; y: number; startX: number; since: number; drags: boolean | null }>()

  const wheel = (event: WheelEvent) => {
    const unit = event.deltaMode === 0 ? 1 : LINE
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY)
    // Two fingers on a touchpad that spread arrive as a wheel with Ctrl.
    if (!sideways && pageScrolls() && !event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    if (sideways) onMove(-event.deltaX * unit)
    else onZoom(2 ** ((-event.deltaY * unit) / HALVED_BY), event.clientX - leftOf(element))
  }

  const press = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    down.set(event.pointerId, {
      ...{ x: event.clientX, y: event.clientY, startX: event.clientX },
      ...{ since: event.timeStamp, drags: null }, // null: nobody knows yet
    })
  }

  const move = (event: PointerEvent) => {
    const own = down.get(event.pointerId)
    if (!own) return
    const other = [...down].find(([id]) => id !== event.pointerId)?.[1]
    if (other) {
      const [before, after] = [own, { x: event.clientX, y: event.clientY }].map((each) => ({
        apart: Math.hypot(each.x - other.x, each.y - other.y),
        middle: (each.x + other.x) / 2,
      })) as [{ apart: number; middle: number }, { apart: number; middle: number }]
      onMove(after.middle - before.middle)
      if (before.apart > 0 && after.apart > 0) {
        onZoom(after.apart / before.apart, after.middle - leftOf(element))
      }
      own.drags = other.drags = true
    } else {
      if (own.drags === null && Math.abs(event.clientX - own.startX) >= CLICK) {
        own.drags = event.pointerType === 'mouse' || event.timeStamp - own.since < REST_MS
        // The mouse may leave the chart and still holds it.
        if (own.drags && event.pointerType === 'mouse') element.setPointerCapture(event.pointerId)
      }
      if (own.drags === null) return // own.x stays, so no pixel is lost when it begins
      if (own.drags) onMove(event.clientX - own.x)
    }
    own.x = event.clientX
    own.y = event.clientY
  }

  const release = (event: PointerEvent) => void down.delete(event.pointerId)

  // Not passive, or the page would scroll although the wheel has zoomed.
  element.addEventListener('wheel', wheel, { signal, passive: false })
  element.addEventListener('pointerdown', press, { signal })
  element.addEventListener('pointermove', move, { signal })
  // Outside of the chart too: a button that is let go there is let go.
  window.addEventListener('pointerup', release, { signal })
  window.addEventListener('pointercancel', release, { signal })
  return () => ended.abort()
}

const leftOf = (element: HTMLElement) => element.getBoundingClientRect().left

/** Whether the page is longer than the window. Then the wheel is needed for the page. */
function pageScrolls(): boolean {
  const { scrollHeight, clientHeight } = document.documentElement
  return scrollHeight > clientHeight
}
