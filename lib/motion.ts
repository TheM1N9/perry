/**
 * Perry's motion tokens for the motion library, the same values app/globals.css gives CSS (`ease-out`,
 * `duration-base`, …). Ease-out to enter or respond, ease-in only to leave, ease-in-out to move on screen.
 *
 * Use motion for what CSS can't do (layout, presence, gestures); a CSS transition is cheaper and interruptible
 * for everything else. Reduced motion is handled once, by MotionConfig in app/providers.tsx: transforms and
 * layout animations are skipped, and fades stay.
 */

/** Cubic-bézier control points, as motion's `ease` takes them. */
export const ease = {
  out: [0.23, 1, 0.32, 1],
  in: [0.55, 0, 1, 0.45],
  inOut: [0.77, 0, 0.175, 1],
  drawer: [0.32, 0.72, 0, 1],
} as const satisfies Record<string, readonly [number, number, number, number]>;

/** Seconds, as motion's `duration` takes them. */
export const duration = {
  /** A press, a hover. */
  instant: 0.1,
  /** Small things, and anything leaving. */
  fast: 0.15,
  /** A popover, menu or dialog arriving. */
  base: 0.2,
  /** A sheet or a panel. */
  slow: 0.3,
} as const;

/** Ready-made transitions: something arriving, something leaving, and something moving where it already is. */
export const transition = {
  enter: { duration: duration.base, ease: ease.out },
  exit: { duration: duration.fast, ease: ease.in },
  move: { duration: duration.base, ease: ease.inOut },
} as const;

/**
 * A ref for a centred popup (a dialog) that makes it grow from what opened it: its transform-origin is set to the
 * opener's centre, measured as it mounts, while the opener still has focus. Opened by a shortcut (nothing focused),
 * it grows from its own centre. Popovers and menus need none of this: Base UI gives them --transform-origin.
 */
export function originFromOpener(popup: HTMLElement | null) {
  if (!popup) return
  const opener = document.activeElement
  if (!(opener instanceof HTMLElement) || opener === document.body || popup.contains(opener)) return
  const from = opener.getBoundingClientRect()
  if (!from.width && !from.height) return
  const box = popup.getBoundingClientRect()
  // The box may already be drawn scaled about its centre; its own size is offsetWidth × offsetHeight.
  const left = box.left + box.width / 2 - popup.offsetWidth / 2
  const top = box.top + box.height / 2 - popup.offsetHeight / 2
  popup.style.transformOrigin = `${Math.round(from.left + from.width / 2 - left)}px ${Math.round(from.top + from.height / 2 - top)}px`
}
