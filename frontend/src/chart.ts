// Draws a scene with Lightweight Charts by TradingView. It decides nothing: which candles, marks
// and texts there are comes from scene.ts. The logo that the library shows is its link to
// TradingView, which its licence asks for.

import {
  type AutoscaleInfo,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  type IChartApi,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesPrimitive,
  type ISeriesPrimitiveAxisView,
  LineStyle,
  type MouseEventParams,
  type Logical,
  type PrimitivePaneViewZOrder,
  type Time,
  type UTCTimestamp,
  createChart,
} from 'lightweight-charts'
import { formatCount, formatPeriod, formatPrice } from './format.ts'
import { listenTo } from './gestures.ts'
import {
  type AlertMark,
  type Box,
  FAR,
  type Scene,
  apart,
  axisLabels,
  candleAt,
  clamp,
  dayOf,
  freeSpot,
  positionOf,
  slotsOf,
} from './scene.ts'
import { type View, minuteAt, minutesOf, rangeOf, whole } from './view.ts'

export interface Picked {
  kind: 'alert' | 'news'
  id: string
}

export interface ChartHandlers {
  onHover: (candleTime: string | null) => void // null: the mouse is not on a candle
  onPick: (mark: Picked) => void
  // The chart moves nothing by itself. Whoever has made it answers with the next view.
  onZoom: (factor: number, minute: number) => void // around this minute of the session
  onMove: (minutes: number) => void // to what is later, or if below 0 to what is earlier
}

export interface PriceChart {
  /** view: the part of the session that is in sight. Without one it is all of it. */
  show: (scene: Scene, view?: View | null) => void
  remove: () => void
}

const FONT = "'Segoe UI', system-ui, -apple-system, Roboto, 'Helvetica Neue', sans-serif"
const NEWS_LANE = 17 // pixels between the volume and the time axis
const ABOVE_VOLUME = 0.08 // of the height stays free above the highest column
const REACH = 12 // so many pixels beside a mark still count as a click on it
const LABEL_WIDTH = 46 // of a time below the chart, with some air
const MARK_LANE = 23 // pixels above and below the candles, for the ring of an open alert
const TIMES = [5, 15, 30, 60] // minutes from one time below the chart to the next
const LINE = 12 // the height of a figure, in pixels
const TAG = 17 // and of the tag with the newest price

export function createPriceChart(container: HTMLElement, handlers: ChartHandlers): PriceChart {
  const color = colorsOf(container)
  const chart = createChart(container, {
    autoSize: true,
    // See gestures.ts. The library would also go to where there is no session.
    handleScroll: false,
    handleScale: false,
    layout: {
      background: { type: ColorType.Solid, color: 'transparent' },
      textColor: color.soft,
      fontFamily: FONT,
      fontSize: LINE,
      panes: { enableResize: false, separatorColor: color.line },
    },
    grid: { vertLines: { visible: false }, horzLines: { color: color.grid } },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: color.soft, style: LineStyle.Dotted, labelBackgroundColor: color.soft },
      horzLine: { color: color.soft, style: LineStyle.Dotted, labelBackgroundColor: color.soft },
    },
    rightPriceScale: {
      borderColor: color.line,
      entireTextOnly: true, // no half figures where the two panes meet
    },
    timeScale: {
      borderColor: color.line,
      timeVisible: true,
      tickMarkFormatter: () => '',
      shiftVisibleRangeOnNewBar: false,
    },
  })

  // The axis also asks for places between two prices, with all their digits.
  const priceText = (p: number) => formatPrice(Number(p.toFixed(2)))
  const price: ISeriesApi<'Candlestick'> = chart.addSeries(CandlestickSeries, {
    upColor: color.up,
    downColor: color.down,
    borderColor: color.candle,
    borderUpColor: color.candle,
    borderDownColor: color.down,
    wickColor: color.candle,
    priceLineColor: color.soft,
    lastValueVisible: false, // it would be the last price in sight, see `tag`
    priceFormat: {
      type: 'custom',
      formatter: priceText,
      // The tag would cover half of a figure next to it, and that would read as another price.
      tickmarksFormatter: (prices: number[]) => prices.map((each) => (isBelowTag(each) ? '' : priceText(each))),
      minMove: 0.01,
    },
  })
  // Three columns in one: the whole one is grey, and lower ones stand in front of it. So the
  // grey part that can be seen is the unknown side, the orange one sell and the blue one buy.
  const [total, buyAndSell, buy] = [color.unknown, color.sell, color.buy].map((each) =>
    chart.addSeries(
      HistogramSeries,
      {
        color: each,
        lastValueVisible: false,
        priceLineVisible: false,
        priceFormat: {
          type: 'custom',
          formatter: (shares: number) => (shares < 0 ? '' : formatCount(Math.round(shares))),
          minMove: 1,
        },
        autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
          const info = original()
          if (!info?.priceRange) return info
          return { ...info, priceRange: { minValue: 0, maxValue: topOfVolume(info.priceRange.maxValue) } }
        },
      },
      1, // the second pane, below the candles
    ),
  ) as [ISeriesApi<'Histogram'>, ISeriesApi<'Histogram'>, ISeriesApi<'Histogram'>]
  // The library wants a candle with data in sight, and moves the view until there is one. Before
  // the end of the session that would not always be the view that was asked for. So there is a
  // series that nobody sees, with a zero in every period.
  const everyPeriod = chart.addSeries(
    HistogramSeries,
    { visible: false, lastValueVisible: false, priceLineVisible: false },
    1,
  )
  const [pricePane, volumePane] = chart.panes()
  pricePane!.setStretchFactor(3.25)
  volumePane!.setStretchFactor(1)

  /** Room for figures above the 0 of the volume, and the least from one of them to the next. */
  const volumeRoom = () => {
    const height = volumePane!.getHeight()
    const room = height - NEWS_LANE - LINE / 2 - 1
    return { height, room, step: clamp(Math.floor(room / 2), LINE + 1, 20) }
  }
  /**
   * A zero alone says nothing. The library writes a figure at 1, 2, 2.5, 4 or 5 with zeros. In a
   * low window the first of them could lie too high, and then the columns are made a bit lower.
   */
  const topOfVolume = (most: number) => {
    const { height, room, step } = volumeRoom()
    const columns = height * (1 - ABOVE_VOLUME) - NEWS_LANE
    if (columns <= 0 || room < step || most <= 0) return most
    const least = (most * step) / columns
    const zeros = 10 ** Math.floor(Math.log10(least))
    const first = [1, 2, 2.5, 4, 5, 10].map((each) => each * zeros).find((each) => each >= least)!
    return Math.max(most, (first * columns) / room)
  }

  let scene: Scene | null = null
  let view: View = { from: 0, to: 0 }
  let pointer: { position: number; text: string } | null = null // the period that the mouse is on
  let pointedAlert: string | null = null // the id of the alert that the mouse is on
  // The library answers for whole candles only, so what lies between them is measured from two.
  const xOf = (position: number) => {
    const [first, second] = [0, 1].map((i) => chart.timeScale().logicalToCoordinate(i as Logical) ?? 0)
    return first! + position * (second! - first!)
  }
  const yOf = (value: number) => price.priceToCoordinate(value) ?? 0
  const inSight = (position: number) => {
    const minute = (position + 0.5) * (scene?.session.candle_minutes ?? 0)
    return view.from <= minute && minute <= view.to
  }

  // --- What the library does not draw: times, marks, highlights ---

  const labels = (width: number) => {
    if (!scene) return []
    const count = (every: number) => (view.to - view.from) / every + 1
    const every = TIMES.find((each) => count(each) * LABEL_WIDTH <= width) ?? TIMES.at(-1)!
    return axisLabels(scene.session, every).filter(({ position }) => inSight(position))
  }
  /** What is chosen, as far as it is in sight. */
  const openMarks = () =>
    [...(scene?.news ?? []), ...(scene?.alerts ?? [])].filter((mark) => mark.open && inSight(mark.position))

  const drawGrid: Draw = (canvas, { width, height }) => {
    canvas.strokeStyle = color.grid
    for (const { position } of labels(width)) line(canvas, xOf(position), 0, xOf(position), height)
  }

  const drawHighlights: Draw = (canvas, { height }) => {
    canvas.setLineDash([4, 3])
    for (const mark of openMarks()) {
      canvas.strokeStyle = 'side' in mark ? color.accent : color.ink
      line(canvas, xOf(mark.position), 0, xOf(mark.position), height)
    }
    canvas.setLineDash([])
  }

  const drawAxis: Draw = (canvas, { width, height }) => {
    const middle = height / 2
    canvas.font = `12px ${FONT}`
    canvas.textBaseline = 'middle'
    const place = (position: number, text: string, air: number) => {
      const size = canvas.measureText(text).width + 2 * air
      const left = clamp(xOf(position) - size / 2, 0, width - size)
      return { left, right: left + size, top: middle - 9, bottom: middle + 9 }
    }
    const open = openMarks()
    const boxes = apart(open.map((mark) => place(mark.position, mark.clock, 6)), width)
    // The library writes the period under the mouse. Half a time next to it would be a wrong one.
    const taken = pointer ? [place(pointer.position, pointer.text, 10)] : []
    for (const { position, text } of labels(width)) {
      const spot = place(position, text, 0)
      const withAir = { ...spot, left: spot.left - 4, right: spot.right + 4 }
      if ([...boxes, ...taken].some((each) => overlap(each, withAir))) continue
      canvas.fillStyle = color.soft
      canvas.fillText(text, spot.left, middle)
    }
    open.forEach((mark, i) => {
      const { left, right, top } = boxes[i]!
      if (taken.some((each) => overlap(each, boxes[i]!))) return
      canvas.fillStyle = 'side' in mark ? color.accent : color.ink
      box(canvas, left, top, right - left, 18, 3)
      canvas.fill()
      canvas.fillStyle = '#ffffff'
      canvas.fillText(mark.clock, left + 6, middle)
    })
  }

  /** A BUY points up from below its candle, a SELL down from above. */
  const spotOf = ({ side, position, price }: AlertMark) => ({
    x: xOf(position),
    y: yOf(price) + (side === 'BUY' ? 11 : -11),
  })
  /** Everything that belongs to these alerts: triangles, entries and exits. */
  const alertSpots = (marks: AlertMark[]): Spot[] =>
    marks.flatMap((mark) => [
      { kind: 'alert', id: mark.id, position: mark.position, ...spotOf(mark) },
      ...[mark.entry, mark.exit].flatMap((place): Spot[] =>
        place
          ? [{ kind: 'alert', id: mark.id, position: place.position, x: xOf(place.position), y: yOf(place.price) }]
          : [],
      ),
    ])
  const newsSpots = (height: number): (Spot & { open: boolean })[] =>
    (scene?.news ?? []).map(({ id, position, open }) => {
      // What came before the session stands where it begins, but not half hidden.
      const x = Math.max(xOf(position), xOf(-0.5) + 6)
      return { kind: 'news', id, position, open, x, y: height - NEWS_LANE / 2 }
    })

  /** All trades are there, but only the open one and the one under the mouse stand out. */
  const drawAlerts: Draw = (canvas, size) => {
    const isPointed = (mark: AlertMark) => mark.id === pointedAlert
    const rank = (mark: AlertMark) => Number(isPointed(mark)) + 2 * Number(mark.open)
    // The open one last, so that nothing covers it.
    const marks = (scene?.alerts ?? []).toSorted((a, b) => rank(a) - rank(b))
    for (const mark of marks) {
      const strong = mark.open ? color.accent : isPointed(mark) ? color.ink : color.trade
      if (mark.entry && mark.exit) {
        const [x1, y1] = [xOf(mark.entry.position), yOf(mark.entry.price)]
        const [x2, y2] = [xOf(mark.exit.position), yOf(mark.exit.price)]
        canvas.lineWidth = mark.open ? 6 : 5
        canvas.strokeStyle = '#ffffff'
        line(canvas, x1, y1, x2, y2)
        canvas.lineWidth = mark.open ? 3 : 2
        canvas.strokeStyle = strong
        line(canvas, x1, y1, x2, y2)
        canvas.lineWidth = 1
      }
      if (mark.entry) dot(canvas, xOf(mark.entry.position), yOf(mark.entry.price), '#ffffff', strong)
      if (mark.exit) dot(canvas, xOf(mark.exit.position), yOf(mark.exit.price), strong, strong)

      const { x, y } = spotOf(mark)
      if (mark.open) {
        canvas.fillStyle = color.tint
        canvas.strokeStyle = color.accent
        circle(canvas, x, y, 11)
        canvas.fill()
        canvas.stroke()
      }
      triangle(canvas, x, y, mark.side === 'BUY' ? 1 : -1)
      canvas.fillStyle = { BUY: color.buy, SELL: color.sell, UNKNOWN: color.unknown }[mark.side]
      canvas.strokeStyle = '#ffffff'
      canvas.fill()
      canvas.stroke()
    }
    drawLabels(canvas, size, marks)
  }

  /** The net return of the trades that stand out, where it covers no mark and no candle. */
  const drawLabels = (canvas: CanvasRenderingContext2D, size: { width: number; height: number }, marks: AlertMark[]) => {
    const labelled = marks.filter(
      ({ id, position, net, exit, open }) =>
        // Its trade is at least partly in sight.
        net && exit && (open || id === pointedAlert) && xOf(position) <= size.width && xOf(exit.position) >= 0,
    )
    if (labelled.length === 0) return // most of the time, and what follows is slow
    const around = (x: number, y: number, by: number) => ({ left: x - by, right: x + by, top: y - by, bottom: y + by })
    const taken = [
      ...alertSpots(marks).map(({ x, y }) => around(x, y, 9)),
      ...marks.flatMap(({ entry, exit }) => {
        if (!entry || !exit) return []
        const [x1, y1, x2, y2] = [xOf(entry.position), yOf(entry.price), xOf(exit.position), yOf(exit.price)]
        const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 4)
        return Array.from({ length: steps }, (_, i) => around(x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, 4))
      }),
    ]
    const half = (xOf(1) - xOf(0)) / 2
    const candles = (scene?.candles ?? []).map((candle) => {
      const x = xOf(positionOf(candle.time_tst, scene!.session) + 0.5)
      return { left: x - half, right: x + half, top: yOf(candle.high) - 2, bottom: yOf(candle.low) + 2 }
    })
    canvas.font = `600 12px ${FONT}`
    canvas.textBaseline = 'middle'
    for (const { net, exit, open } of labelled.toReversed()) {
      const width = canvas.measureText(net!).width + 10
      const point = { x: Math.min(xOf(exit!.position), size.width), y: yOf(exit!.price) }
      const near = (other: Box) => other.right > point.x - FAR - width && other.left < point.x + FAR + width
      const spot = freeSpot(point, { width, height: 18 }, size, taken.filter(near), candles.filter(near))
      taken.push(spot)
      box(canvas, spot.left, spot.top, width, 18, 4)
      canvas.fillStyle = '#ffffff'
      canvas.fill()
      canvas.strokeStyle = open ? color.accent : color.ink
      canvas.stroke()
      canvas.fillStyle = color.ink
      canvas.fillText(net!, spot.left + 5, spot.top + 9.5)
    }
  }

  const drawNews: Draw = (canvas, { height }) => {
    for (const { x, y, open } of newsSpots(height).toSorted((a, b) => Number(a.open) - Number(b.open))) {
      const size = open ? 7 : 5
      canvas.beginPath()
      canvas.moveTo(x, y - size)
      canvas.lineTo(x + size, y)
      canvas.lineTo(x, y + size)
      canvas.lineTo(x - size, y)
      canvas.closePath()
      canvas.fillStyle = color.ink
      canvas.strokeStyle = '#ffffff'
      canvas.fill()
      canvas.stroke()
    }
  }

  // --- What the mouse or a finger is on ---

  const pickAlert = (x: number, y: number) => nearest(alertSpots(scene?.alerts ?? []), x, y)
  const pickNews = (x: number, y: number) => nearest(newsSpots(volumePane!.getHeight()), x, y)
  const markUnder = ({ point, paneIndex }: MouseEventParams) => {
    if (!point) return null
    return paneIndex === 0 ? pickAlert(point.x, point.y) : pickNews(point.x, point.y)
  }

  /** The newest price on the axis, at the end of its dotted line. */
  const tag = {
    price: () => scene?.candles.at(-1)?.close ?? null,
    coordinate: () => yOf(tag.price() ?? 0),
    text: () => formatPrice(tag.price() ?? 0),
    textColor: () => '#ffffff',
    backColor: () => color.soft,
    visible: () => tag.price() !== null && tag.coordinate() >= 0 && tag.coordinate() <= pricePane!.getHeight(),
  }
  const isBelowTag = (value: number) => {
    if (!tag.visible()) return false
    // At the edge of the pane the library moves it inwards until all of it can be seen.
    const middle = clamp(tag.coordinate(), TAG / 2, pricePane!.getHeight() - TAG / 2)
    return Math.abs(yOf(value) - middle) < (TAG + LINE) / 2 + 0.5
  }
  const onPrice = new Layer({
    ...{ back: [drawGrid, drawHighlights], front: [drawAlerts], axis: drawAxis, pick: pickAlert, tag },
  })
  const onVolume = new Layer({ back: [drawGrid, drawHighlights], front: [drawNews], pick: pickNews })
  price.attachPrimitive(onPrice)
  buy.attachPrimitive(onVolume)

  const candleFrom = (time: Time | undefined) => scene?.candles.find((each) => secondsOf(each.time_tst) === time)
  chart.subscribeClick((event) => {
    const mark = markUnder(event)
    if (mark) return handlers.onPick({ kind: mark.kind, id: mark.id })
    // A finger does not hover, so a tap chooses the candle. Without an open alert or news the last
    // one is shown anyway, and choosing none means that the next one takes its place when it begins.
    const candle = candleFrom(event.time)
    const isChosen = [...(scene?.alerts ?? []), ...(scene?.news ?? [])].some((mark) => mark.open)
    const shownAnyway = candle === scene?.candles.at(-1) && !isChosen
    handlers.onHover(candle && !shownAnyway ? candle.time_tst : null)
  })
  let onMark = false
  chart.subscribeCrosshairMove((event) => {
    if (!scene) return
    // A mark often stands at the edge of two candles. Its own is the one with its tick, and not
    // the one that is a pixel closer to the mouse.
    const mark = markUnder(event)
    const candle = mark ? candleAt(mark.position, scene.candles, scene.session) : candleFrom(event.time)
    const isOwn = mark?.kind !== 'news' || scene.news.find(({ id }) => id === mark.id)!.inSession
    handlers.onHover((isOwn && candle?.time_tst) || null)
    const alert = mark?.kind === 'alert' ? mark.id : null
    if (alert !== pointedAlert) {
      pointedAlert = alert
      onPrice.redraw()
    }
    if (onMark !== !!mark) {
      onMark = !!mark
      chart.applyOptions({ crosshair: { vertLine: { visible: !onMark, labelVisible: !onMark } } })
    }
    const time = mark || event.time === undefined ? null : new Date((event.time as number) * 1000).toISOString()
    const next = time
      ? {
          position: positionOf(time, scene.session) + 0.5, // the middle of the candle
          text: formatPeriod(time, scene.session.candle_minutes),
        }
      : null
    if (next?.text !== pointer?.text) {
      pointer = next
      onPrice.redraw()
    }
  })
  const fit = () => {
    if (!scene) return
    const range = rangeOf(view, scene.session.candle_minutes, chart.timeScale().width())
    if (!range) return
    chart.timeScale().setVisibleLogicalRange(range)
    const lane = MARK_LANE / pricePane!.getHeight()
    if (lane < 0.4) price.priceScale().applyOptions({ scaleMargins: { top: lane, bottom: lane } })
    const { height, step } = volumeRoom()
    if (height > NEWS_LANE) {
      buy.priceScale().applyOptions({
        scaleMargins: { top: ABOVE_VOLUME, bottom: NEWS_LANE / height },
        tickMarkDensity: step / LINE,
      })
    }
  }
  chart.timeScale().subscribeSizeChange(fit)
  // It says nothing when the window gets only lower or higher. The library then needs until the
  // next picture to give each pane its height.
  let frame = 0
  const resized = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(fit)
  })
  resized.observe(container)
  const stopListening = listenTo(container, {
    onZoom: (factor, x) => handlers.onZoom(factor, minuteAt(x, view, chart.timeScale().width())),
    onMove: (pixels) => handlers.onMove(-minutesOf(pixels, view, chart.timeScale().width())),
  })

  return {
    show: (next, nextView) => {
      const before = { scene, view }
      scene = next
      view = nextView ?? whole(dayOf(next))
      const openIn = (each: Scene) =>
        [...each.alerts, ...each.news].flatMap((mark) => (mark.open ? mark.id : [])).join()
      if (before.scene && (before.scene.symbol !== next.symbol || openIn(before.scene) !== openIn(next))) {
        chart.clearCrosshairPosition() // a finger leaves it where it was
      }
      const newCandles = before.scene?.candles !== next.candles
      if (newCandles) showCandles(next)
      // With new candles too, or the library would follow the last one to the right edge.
      if (newCandles || before.view.from !== view.from || before.view.to !== view.to) fit()
      onPrice.redraw()
      onVolume.redraw()
    },
    remove: () => {
      stopListening()
      resized.disconnect()
      cancelAnimationFrame(frame)
      chart.remove()
    },
  }

  function showCandles({ session, candles }: Scene) {
    const known = new Map(candles.map((candle) => [secondsOf(candle.time_tst), candle]))
    // A period without a trade, or one that has not come yet, is only a place on the axis.
    const slots = slotsOf(session).map((seconds) => {
      return { time: seconds as UTCTimestamp, candle: known.get(seconds as UTCTimestamp) }
    })
    price.setData(
      slots.map(({ time, candle: c }) => (c ? { time, open: c.open, high: c.high, low: c.low, close: c.close } : { time })),
    )
    const columns = (height: (candle: Scene['candles'][number]) => number) =>
      slots.map(({ time, candle }) => (candle ? { time, value: height(candle) } : { time }))
    total.setData(columns((c) => c.volume))
    buyAndSell.setData(columns((c) => c.buy_volume + c.sell_volume))
    buy.setData(columns((c) => c.buy_volume))
    everyPeriod.setData(slots.map(({ time }) => ({ time, value: 0 })))
    chart.applyOptions({ localization: { timeFormatter: periodOf(session.candle_minutes) } })
  }
}

type Draw = (canvas: CanvasRenderingContext2D, size: { width: number; height: number }) => void

/** Own drawings on one of the two panes. The library calls them whenever it draws. */
class Layer implements ISeriesPrimitive<Time> {
  #views: IPrimitivePaneView[]
  #axisViews: IPrimitivePaneView[]
  #tags: ISeriesPrimitiveAxisView[]
  #pick: (x: number, y: number) => Spot | null
  #requestUpdate = () => {}

  constructor(parts: {
    back: Draw[]
    front: Draw[]
    axis?: Draw
    pick: Layer['hit']
    tag?: ISeriesPrimitiveAxisView
  }) {
    this.#views = [viewOf(parts.back, 'bottom'), viewOf(parts.front, 'top')]
    this.#axisViews = parts.axis ? [viewOf([parts.axis], 'top')] : []
    this.#tags = parts.tag ? [parts.tag] : []
    this.#pick = parts.pick
  }

  redraw = () => this.#requestUpdate()
  hit = (x: number, y: number) => this.#pick(x, y)

  // What the library asks for.
  attached({ requestUpdate }: { chart: IChartApi; requestUpdate: () => void }) {
    this.#requestUpdate = requestUpdate
  }
  paneViews = () => this.#views
  timeAxisPaneViews = () => this.#axisViews
  priceAxisViews = () => this.#tags
  hitTest(x: number, y: number) {
    const picked = this.#pick(x, y)
    return picked && { externalId: picked.id, zOrder: 'top' as const, cursorStyle: 'pointer' }
  }
}

function viewOf(draws: Draw[], zOrder: PrimitivePaneViewZOrder): IPrimitivePaneView {
  return {
    zOrder: () => zOrder,
    renderer: () => ({
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          for (const draw of draws) draw(context, mediaSize)
        }),
    }),
  }
}

/** Where a mark is drawn, in pixels, and the moment that it stands for. */
interface Spot extends Picked {
  x: number
  y: number
  position: number
}

function nearest(spots: Spot[], x: number, y: number): Spot | null {
  const far = (spot: Spot) => Math.hypot(spot.x - x, spot.y - y)
  return spots.filter((spot) => far(spot) <= REACH).sort((a, b) => far(a) - far(b))[0] ?? null
}

/** The colors are in style.css, together with the legend that explains them. */
function colorsOf(element: HTMLElement) {
  const style = getComputedStyle(element)
  const color = (name: string) => style.getPropertyValue(`--${name}`).trim()
  return {
    up: color('up'),
    down: color('down'),
    candle: color('candle'),
    buy: color('buy'),
    sell: color('sell'),
    unknown: color('unknown'),
    ink: color('ink'),
    soft: color('soft'),
    line: color('line'),
    trade: color('trade'),
    grid: color('grid'),
    accent: color('accent'),
    tint: color('accent-tint'),
  }
}

const secondsOf = (time: string) => (Date.parse(time) / 1000) as UTCTimestamp

const periodOf = (minutes: number) => (time: Time) =>
  formatPeriod(new Date((time as number) * 1000).toISOString(), minutes)

const overlap = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

function line(canvas: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  canvas.beginPath()
  // In the middle of a pixel, or a line of one pixel would be a blurred one of two.
  canvas.moveTo(x1 === x2 ? Math.round(x1) + 0.5 : x1, y1)
  canvas.lineTo(x1 === x2 ? Math.round(x2) + 0.5 : x2, y2)
  canvas.stroke()
}

function circle(canvas: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  canvas.beginPath()
  canvas.arc(x, y, radius, 0, 2 * Math.PI)
}

function dot(canvas: CanvasRenderingContext2D, x: number, y: number, fill: string, edge: string) {
  circle(canvas, x, y, 6)
  canvas.fillStyle = '#ffffff'
  canvas.fill()
  circle(canvas, x, y, 4)
  canvas.fillStyle = fill
  canvas.strokeStyle = edge
  canvas.lineWidth = 2
  canvas.fill()
  canvas.stroke()
  canvas.lineWidth = 1
}

/** direction: 1 points up, -1 down. */
function triangle(canvas: CanvasRenderingContext2D, x: number, y: number, direction: 1 | -1) {
  canvas.beginPath()
  canvas.moveTo(x, y - 6 * direction)
  canvas.lineTo(x + 7, y + 5 * direction)
  canvas.lineTo(x - 7, y + 5 * direction)
  canvas.closePath()
}

function box(canvas: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  canvas.beginPath()
  canvas.roundRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(width), height, radius)
}
