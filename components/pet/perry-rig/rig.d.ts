/** What the animated Perry can be doing. */
export type RigState = "idle" | "working" | "needs-you" | "done" | "tip" | "failed" | "asleep" | "waving" | "dragged" | "pet-perry";

export type Rig = {
  setState(state: RigState): void;
  /** A short wave. With less motion asked for he stays in it until the next setState; the pet puts him back on a timer. */
  wave(): void;
  /** Hung from the hat, or from a normalized grab point inside the drawing. */
  dragStart(x?: number, y?: number): void;
  dragMove(dx: number, dy?: number): void;
  dragEnd(): void;
  /** Freezes him in his still pose: every endless loop and the idle fidgets stop; cues already playing finish. Safe to call twice. */
  rest(): void;
  /** Starts the loops again from the still pose. A no-op unless resting. A setState while resting plays its cue and then stays still. */
  wake(): void;
  /** Cancels every animation and observer and removes the drawing; safe to call twice. */
  destroy(): void;
};

/** Draws Perry into `el` (inside a shadow root) and returns his controls. Needs a browser. */
export function mount(el: HTMLElement): Rig;
