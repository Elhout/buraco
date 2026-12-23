import type { FlightSpec } from './FlightLayer'
import type { Anchor, Flight, Seat } from './motion'

export type Rect = { x: number; y: number; w: number; h: number }
type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void }
type Point = { x: number; y: number }

/** Measures every view on screen, then hands over the rectangles (views that never answer are left out). */
export function measureAll(views: ReadonlyMap<string, Measurable>, done: (rects: Map<string, Rect>) => void): void {
  const rects = new Map<string, Rect>()
  let waiting = views.size
  if (waiting === 0) return done(rects)
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    done(rects)
  }
  for (const [key, v] of views) {
    try {
      v.measureInWindow((x, y, w, h) => {
        if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0) rects.set(key, { x, y, w, h })
        if (--waiting === 0) finish()
      })
    } catch {
      if (--waiting === 0) finish()
    }
  }
}

const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

/** How big a card is at each kind of place, next to the flying card's own size. */
export interface FlightScales {
  readonly hand: number
  readonly seat: number
  readonly meld: number
  readonly morto: number
}

export interface FlightContext {
  readonly rects: ReadonlyMap<string, Rect>
  /** The flight layer's own corner in the window. */
  readonly origin: Point
  readonly scales: FlightScales
  /** The key of the view a seat's cards come from and go to. */
  readonly seatKey: (seat: Seat) => string
  /** Seats whose cards are held face up here at full size (your hand; all four in a replay). */
  readonly open: (seat: Seat) => boolean
  /** Where exactly a card sits in an open hand now (its centre in the window), when known. */
  readonly cardPoint?: (seat: Seat, card: number) => Point | null
  /** Where a card that just left an open hand was (its centre in the window), when known. */
  readonly leftFrom?: (seat: Seat, card: number) => Point | null
}

/** Turns planned flights into flights between real places on screen; a flight with a missing end is skipped. */
export function flightSpecs(flights: readonly Flight[], c: FlightContext): FlightSpec[] {
  const rect = (...keys: string[]): Rect | null => {
    for (const k of keys) {
      const r = c.rects.get(k)
      if (r) return r
    }
    return null
  }
  const place = (a: Anchor, card: number | null, arriving: boolean): (Point & { scale: number }) | null => {
    switch (a.at) {
      case 'stock': {
        const r = rect('stock')
        return r ? { ...centre(r), scale: 1 } : null
      }
      case 'pile': {
        const r = arriving ? rect('pileTop', 'pile') : rect('pile')
        return r ? { ...centre(r), scale: 1 } : null
      }
      case 'morto': {
        const r = rect('morto', 'stock')
        return r ? { ...centre(r), scale: c.scales.morto } : null
      }
      case 'meld': {
        const r = rect(`meld:${a.meld}`, `side:${a.team}`)
        return r ? { ...centre(r), scale: c.scales.meld } : null
      }
      case 'seat': {
        const open = c.open(a.seat)
        const scale = open ? c.scales.hand : c.scales.seat
        const exact = open && card !== null ? (arriving ? c.cardPoint?.(a.seat, card) : c.leftFrom?.(a.seat, card)) : null
        if (exact) return { ...exact, scale }
        const r = rect(c.seatKey(a.seat))
        return r ? { ...centre(r), scale } : null
      }
    }
  }
  const out: FlightSpec[] = []
  for (const f of flights) {
    const from = place(f.from, f.card, false)
    const to = place(f.to, f.card, true)
    if (!from || !to) continue
    out.push({
      card: f.card,
      flip: f.flip,
      delay: f.delay,
      duration: f.duration,
      from: { x: from.x - c.origin.x, y: from.y - c.origin.y, scale: from.scale },
      to: { x: to.x - c.origin.x, y: to.y - c.origin.y, scale: to.scale },
    })
  }
  return out
}
