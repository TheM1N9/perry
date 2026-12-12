"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, type CSSProperties, type Ref } from "react";
import type { Rig, RigState } from "@/components/pet/perry-rig/rig";
import { cn } from "@/lib/utils";

/*
 * Perry as he is drawn: Perry the Platypus, flat cartoon. The dashboard, onboarding and the site use still images
 * (public/perry; heads at 32, 72 and 112px). The pet's figure is animated: THIS IS THE ONE PLACE it is drawn
 * (`PerryFigure`, used only by components/pet/pet.tsx).
 */

/** A still pose: arms folded (idle), a hop (cheer), the magnifier (detective), worried (failed). For the 404 and connected pages. */
export type PerryStillPose = "idle" | "cheer" | "detective" | "failed";

/** The whole of him, as one still image (public/perry, 224px for the 112px he is drawn at most). */
export function PerryStill({ pose = "idle", lazy, className }: { pose?: PerryStillPose; lazy?: boolean; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a small still from public/perry, drawn as is
    <img src={`/perry/${pose}.webp`} alt="" width={224} height={224} decoding="async" draggable={false} loading={lazy ? "lazy" : undefined}
      data-pose={pose} className={cn("select-none", className)} />
  );
}

/** What he is doing, in the animated rig's words: working on something, needs the owner's yes, a reply is ready, something failed, off duty. */
/** A cleared list has its own lifetime, independent of a reply still marked "done". */
export type PerryPose = RigState | "cheer";
export type PerryOutfit = "scarf" | "star";

/** What the pet drives on the figure besides its state: a wave, the drag, the easter egg. */
export type PerryFigureHandle = {
  wave: () => void;
  dragStart: () => void;
  dragMove: (dx: number, dy: number) => void;
  dragEnd: () => void;
  /** The pet-Perry walk, for a few seconds. */
  pet: () => void;
  /** Still pose: the endless loops stop (the pet calls this after a while of nothing happening). Remembered across a remount of the rig. */
  rest: () => void;
  /** Moving again: pointer, an event or a state change. A no-op unless resting. */
  wake: () => void;
};

/** How long the pet-Perry walk, a wave and the "done" cheer last before he is what he really is again. Timed here, not left to the rig: with less motion asked for the rig plays none of them out. */
const PET_MS = 6000;
const WAVE_MS = 1900;
const CHEER_MS = 1500;

/**
 * The whole of him, animated (components/pet/perry-rig): the one place the pet draws Perry. `pose` is what he is doing;
 * `ref` gives the pet the figure's own moves. Loaded when the pet first shows him, and taken down with the component,
 * even mid-animation. The rig pauses itself while the window is hidden or the system asks for less motion.
 */
export function PerryFigure({ pose = "idle", outfit, still, dim, className, ref }: { pose?: PerryPose; outfit?: PerryOutfit; still?: boolean; dim?: boolean; className?: string; ref?: Ref<PerryFigureHandle> }) {
  const host = useRef<HTMLSpanElement>(null);
  const rig = useRef<Rig | null>(null);
  const latest = useRef(pose);
  /** A wave or the walk, until it ends. */
  const hold = useRef<number | undefined>(undefined);
  /** "Done" is a cheer that plays once; after it he stands as he does at rest, though the reply is still unread. */
  const cheered = useRef(false);
  const cheer = useRef<number | undefined>(undefined);
  const dragging = useRef(false);
  /** Asked to rest: applied to the rig as soon as it is loaded, and again if it is ever drawn anew. */
  const resting = useRef(false);
  const shown = (): RigState => {
    if (latest.current === "cheer") return "done";
    return latest.current === "done" && cheered.current ? "idle" : latest.current;
  };
  const settle = useCallback(() => {
    window.clearTimeout(hold.current);
    hold.current = undefined;
    rig.current?.setState(shown());
  }, []);

  useEffect(() => {
    // Returning from a one-shot to an unread reply must not play the reply's cheer again.
    cheered.current = latest.current === "cheer" || latest.current === "tip";
    latest.current = pose;
    window.clearTimeout(cheer.current);
    if (pose === "done" && !cheered.current) {
      cheer.current = window.setTimeout(() => { cheered.current = true; if (hold.current === undefined && !dragging.current) settle(); }, CHEER_MS);
    }
    // What he is really doing wins over a wave or the walk, but not over being dragged: that ends with the drop.
    if (!dragging.current) settle();
    return () => window.clearTimeout(cheer.current);
  }, [pose, settle]);

  useEffect(() => {
    let gone = false;
    let mounted: Rig | undefined;
    void import("@/components/pet/perry-rig/rig").then(({ mount }) => {
      if (gone || !host.current) return;
      mounted = mount(host.current);
      rig.current = mounted;
      if (resting.current) mounted.rest();
      mounted.setState(shown());
    });
    return () => {
      gone = true;
      window.clearTimeout(hold.current);
      window.clearTimeout(cheer.current);
      rig.current = null;
      mounted?.destroy();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    // Only while he stands at rest: another state is already moving.
    wave: () => {
      if (shown() !== "idle" || hold.current !== undefined || dragging.current) return;
      rig.current?.wave();
      hold.current = window.setTimeout(settle, WAVE_MS);
    },
    dragStart: () => { window.clearTimeout(hold.current); hold.current = undefined; dragging.current = true; rig.current?.dragStart(); },
    dragMove: (dx, dy) => rig.current?.dragMove(dx, dy),
    dragEnd: () => { dragging.current = false; settle(); },
    rest: () => { resting.current = true; rig.current?.rest(); },
    wake: () => { resting.current = false; rig.current?.wake(); },
    pet: () => {
      if (dragging.current) return;
      window.clearTimeout(hold.current);
      rig.current?.setState("pet-perry");
      hold.current = window.setTimeout(settle, PET_MS);
    },
  }), [settle]);

  // The drawing is a square; he is a tall, slim figure in it, so it is drawn a little larger, from his feet.
  return <span ref={host} aria-hidden data-pose={pose} data-outfit={outfit} data-reduced-motion={still || undefined}
    style={outfit ? { [`--perry-${outfit}`]: "inline" } as CSSProperties : undefined}
    className={cn("block aspect-square select-none origin-[60%_95%] scale-[1.2]", dim && "opacity-75", className)} />;
}

const HEAD = { xs: 32, sm: 72, md: 112 } as const;
/** Which size of his head to load: `xs` for up to 16px wide, `sm` up to 36px, `md` up to 56px or so. */
export type PerryHeadSize = keyof typeof HEAD;

/** His face, for avatars and marks. */
export function PerryHead({ size = "sm", dim, lazy, className }: { size?: PerryHeadSize; dim?: boolean; lazy?: boolean; className?: string }) {
  const px = HEAD[size];
  return <img src={`/perry/head-${px}.webp`} alt="" width={px} height={px} decoding="async" draggable={false} loading={lazy ? "lazy" : undefined} className={cn("select-none", dim && "opacity-60 saturate-50", className)} />;
}
