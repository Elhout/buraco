import { Platform } from 'react-native'

/** How far a finger may wander and still be a tap (points; about what Safari itself allows). */
const TAP_SLOP = 10

/** Whether an element, or one it sits in, scrolls in the direction the finger is moving. */
function scrollsWith(target: EventTarget | null, dx: number, dy: number): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el)
    const vertical = Math.abs(dy) >= Math.abs(dx)
    if (vertical && /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) return true
    if (!vertical && /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth) return true
  }
  return false
}

/**
 * Keeps the web page itself still while a game screen is open (web only; a no-op on phones'
 * native app). Mobile Safari otherwise drags and bounces the whole page under your finger while
 * you move a card. Lists that really scroll (the combinations) still scroll. Returns the undo.
 */
export function holdPage(): () => void {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return () => {}
  const root = document.documentElement
  const before = { root: root.style.overscrollBehavior, body: document.body.style.overscrollBehavior }
  root.style.overscrollBehavior = 'none'
  document.body.style.overscrollBehavior = 'none'
  let start = { x: 0, y: 0 }
  const onStart = (e: TouchEvent): void => {
    const t = e.touches[0]
    if (t) start = { x: t.clientX, y: t.clientY }
  }
  const onMove = (e: TouchEvent): void => {
    const t = e.touches[0]
    if (!t || e.touches.length > 1) return
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    // A finger always wobbles a little during a tap. Mobile Safari drops the tap (no click, so the
    // button never fires) when any touchmove of it is cancelled, so only a real drag is held.
    if (Math.hypot(dx, dy) < TAP_SLOP) return
    if (!scrollsWith(e.target, dx, dy) && e.cancelable) e.preventDefault()
  }
  document.addEventListener('touchstart', onStart, { passive: true })
  document.addEventListener('touchmove', onMove, { passive: false })
  return () => {
    document.removeEventListener('touchstart', onStart)
    document.removeEventListener('touchmove', onMove)
    root.style.overscrollBehavior = before.root
    document.body.style.overscrollBehavior = before.body
  }
}
