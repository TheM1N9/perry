"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, type Ref } from "react";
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
export type PerryPose = RigState;

/** What the pet drives on the figure besides its state: a wave, the drag, the easter egg. */
export type PerryFigureHandle = {
  wave: () => void;
  dragStart: () => void;
  dragMove: (dx: number, dy: number) => void;
  dragEnd: () => void;
  /** The pet-Perry walk, for a few seconds. */
  pet: () => void;
};

/** How long the pet-Perry walk lasts before he is himself again. */
const PET_MS = 6000;

/**
 * The whole of him, animated (components/pet/perry-rig): the one place the pet draws Perry. `pose` is what he is doing;
 * `ref` gives the pet the figure's own moves. Loaded when the pet first shows him, and taken down with the component,
 * even mid-animation. The rig pauses itself while the window is hidden or the system asks for less motion.
 */
export function PerryFigure({ pose = "idle", dim, className, ref }: { pose?: PerryPose; dim?: boolean; className?: string; ref?: Ref<PerryFigureHandle> }) {
  const host = useRef<HTMLSpanElement>(null);
  const rig = useRef<Rig | null>(null);
  const latest = useRef(pose);
  const hold = useRef<number | undefined>(undefined);
  const settle = useCallback(() => {
    window.clearTimeout(hold.current);
    hold.current = undefined;
    rig.current?.setState(latest.current);
  }, []);

  useEffect(() => {
    latest.current = pose;
    // What he is really doing wins over a wave or the walk.
    settle();
  }, [pose, settle]);

  useEffect(() => {
    let gone = false;
    let mounted: Rig | undefined;
    void import("@/components/pet/perry-rig/rig").then(({ mount }) => {
      if (gone || !host.current) return;
      mounted = mount(host.current);
      rig.current = mounted;
      mounted.setState(latest.current);
    });
    return () => {
      gone = true;
      window.clearTimeout(hold.current);
      rig.current = null;
      mounted?.destroy();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    // Only while idle: another state is already moving, and returns to itself.
    wave: () => { if (latest.current === "idle" && hold.current === undefined) rig.current?.wave(); },
    dragStart: () => { window.clearTimeout(hold.current); hold.current = undefined; rig.current?.dragStart(); },
    dragMove: (dx, dy) => rig.current?.dragMove(dx, dy),
    dragEnd: settle,
    pet: () => {
      window.clearTimeout(hold.current);
      rig.current?.setState("pet-perry");
      hold.current = window.setTimeout(settle, PET_MS);
    },
  }), [settle]);

  // The drawing is a square; he is a tall, slim figure in it, so it is drawn a little larger, from his feet.
  return <span ref={host} aria-hidden data-pose={pose} className={cn("block aspect-square select-none origin-[60%_95%] scale-[1.2]", dim && "opacity-75", className)} />;
}

const HEAD = { xs: 32, sm: 72, md: 112 } as const;
/** Which size of his head to load: `xs` for up to 16px wide, `sm` up to 36px, `md` up to 56px or so. */
export type PerryHeadSize = keyof typeof HEAD;

/** His face, for avatars and marks. */
export function PerryHead({ size = "sm", dim, lazy, className }: { size?: PerryHeadSize; dim?: boolean; lazy?: boolean; className?: string }) {
  const px = HEAD[size];
  return <img src={`/perry/head-${px}.webp`} alt="" width={px} height={px} decoding="async" draggable={false} loading={lazy ? "lazy" : undefined} className={cn("select-none", dim && "opacity-60 saturate-50", className)} />;
}
