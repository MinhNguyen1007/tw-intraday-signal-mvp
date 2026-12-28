// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { listenTo } from './gestures.ts'

// What the wheel, the mouse and the fingers do on the chart. The chart begins 100 pixels from the
// left edge of the window, so a pointer at 340 is 240 pixels into the chart.

const onZoom = vi.fn()
const onMove = vi.fn()
let plot: HTMLElement
let stop: () => void

beforeEach(() => {
  document.body.innerHTML = '<div></div>'
  plot = document.querySelector('div')!
  plot.getBoundingClientRect = () => new DOMRect(100, 0, 800, 300)
  onZoom.mockClear()
  onMove.mockClear()
  stop = listenTo(plot, { onZoom, onMove })
  pageOf(700, 700)
})
afterEach(() => {
  stop()
  vi.restoreAllMocks()
})

/** A page of this height in a window of that height. */
function pageOf(height: number, windowHeight: number) {
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(height)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(windowHeight)
}

/** Turns the wheel. The answer: whether the page would have scrolled. */
function wheel(how: WheelEventInit): boolean {
  const event = new WheelEvent('wheel', { clientX: 340, cancelable: true, bubbles: true, ...how })
  // The simulated browser leaves some of them out.
  for (const [name, value] of Object.entries({ clientX: 340, ...how })) {
    if (event[name as 'clientX'] !== value) Object.defineProperty(event, name, { value })
  }
  plot.dispatchEvent(event)
  return !event.defaultPrevented
}

function pointer(type: string, x: number, y = 50, how: PointerEventInit & { at?: number } = {}) {
  const event = new PointerEvent(`pointer${type}`, {
    ...{ clientX: x, clientY: y, bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, ...how },
  })
  Object.defineProperty(event, 'timeStamp', { value: how.at ?? 0 })
  plot.dispatchEvent(event)
}
const finger = (id: number, at = 0) => ({ pointerId: id, pointerType: 'touch', at })
const sum = (mock: typeof onMove) => mock.mock.calls.reduce((total, [by]) => total + by, 0)

test('wheel1: on a page that does not scroll the wheel zooms around the pointer', () => {
  expect(wheel({ deltaY: -100 })).toBe(false)
  const [factor, x] = onZoom.mock.calls[0]!
  expect(factor).toBeGreaterThan(1.1) // away from the body: closer
  expect(factor).toBeLessThan(2)
  expect(x).toBe(240) // 340 - 100
  wheel({ deltaY: 100 })
  expect(onZoom.mock.calls[1]![0]).toBeCloseTo(1 / factor, 10) // and exactly back
})

test('wheel2: on a page that scrolls the wheel belongs to the page, unless Ctrl is held', () => {
  pageOf(1500, 700)
  expect(wheel({ deltaY: 100 })).toBe(true)
  expect(onZoom).not.toHaveBeenCalled()
  expect(wheel({ deltaY: 100, ctrlKey: true })).toBe(false)
  expect(onZoom).toHaveBeenCalledOnce()
})

test('wheel3: a turn sideways moves the chart', () => {
  wheel({ deltaX: 60, deltaY: 5 })
  expect(onMove).toHaveBeenCalledWith(-60) // to what is later, so its content goes to the left
  expect(onZoom).not.toHaveBeenCalled()
})

test('drag1: the mouse takes the chart with it', () => {
  pointer('down', 300)
  pointer('move', 320)
  pointer('move', 350)
  pointer('up', 350)
  pointer('move', 500) // the button is no longer held
  expect(sum(onMove)).toBe(50)
})

test('drag2: a click that trembles is a click', () => {
  pointer('down', 300)
  pointer('move', 303)
  pointer('up', 302)
  expect(onMove).not.toHaveBeenCalled()
})

test('drag3: only the left button drags', () => {
  pointer('down', 300, 50, { button: 2 })
  pointer('move', 350)
  expect(onMove).not.toHaveBeenCalled()
})

test('touch1: one finger that goes sideways moves the chart', () => {
  pointer('down', 300, 50, finger(1))
  pointer('move', 340, 52, finger(1, 30))
  pointer('move', 380, 54, finger(1, 60))
  pointer('up', 380, 54, finger(1, 90))
  expect(sum(onMove)).toBe(80)
})

test('touch2: a finger that first rests looks at the candles, and moves nothing', () => {
  pointer('down', 300, 50, finger(1))
  pointer('move', 340, 50, finger(1, 600))
  pointer('move', 380, 50, finger(1, 700))
  expect(onMove).not.toHaveBeenCalled()
})

test('touch3: a finger that goes down scrolls the page, which the browser says with a cancel', () => {
  pointer('down', 300, 50, finger(1))
  pointer('move', 302, 70, finger(1, 20))
  pointer('cancel', 302, 70, finger(1, 30))
  pointer('move', 390, 90, finger(1, 40))
  expect(onMove).not.toHaveBeenCalled()
})

test('touch4: two fingers zoom around the point between them', () => {
  pointer('down', 300, 50, finger(1))
  pointer('down', 400, 50, finger(2))
  // They were 100 apart and are 200 apart now, first one of them and then the other one.
  pointer('move', 250, 50, finger(1, 20))
  pointer('move', 450, 50, finger(2, 40))
  const factor = onZoom.mock.calls.reduce((product, [each]) => product * each, 1)
  expect(factor).toBeCloseTo(2, 10)
  expect(onZoom.mock.calls.at(-1)![1]).toBe(250) // (250 + 450) / 2 - 100
  expect(sum(onMove)).toBeCloseTo(0, 10) // the point between them is where it was

  // One goes. The other one is in the middle of nothing, and must not make the chart jump.
  onMove.mockClear()
  pointer('up', 450, 50, finger(2, 60))
  pointer('move', 260, 50, finger(1, 80))
  expect(sum(onMove)).toBe(10)
})

test('stop1: when the chart is gone nobody listens any more', () => {
  stop()
  wheel({ deltaY: 100 })
  pointer('down', 300)
  pointer('move', 350)
  expect(onZoom).not.toHaveBeenCalled()
  expect(onMove).not.toHaveBeenCalled()
})
