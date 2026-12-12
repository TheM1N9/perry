import { cn } from "@/lib/utils";

/*
 * Perry as he is drawn everywhere in the app: Perry the Platypus, flat cartoon, one still image per pose (public/perry).
 * Every pose is cut to the same square so they stand at one size on one floor, and shrunk to what they are drawn at
 * (224px for the full figure, which is drawn at most 112px wide; heads at 32, 72 and 112px).
 *
 * THIS IS THE ONE PLACE the pet's figure is chosen: `PerryFigure` is the only thing that draws him in the pet window
 * (components/pet/pet.tsx passes it a `pose`). An animated rig replaces him by replacing the body of `PerryFigure`;
 * the pose names are the states it has to cover.
 */

/** What he is doing: arms folded (idle), a hand to his ear (listening), a hand to his chin (thinking), a hop (done), behind the laptop (working on the computer), the magnifier (looking), the key (needs your yes), worried (about to be hidden), eyes shut (napping). */
export type PerryPose = "idle" | "listen" | "think" | "cheer" | "laptop" | "detective" | "key" | "failed" | "sleepy";

/** The whole of him. `dim` is off duty, as he is when napping. */
export function PerryFigure({ pose = "idle", dim, lazy, className }: { pose?: PerryPose; dim?: boolean; lazy?: boolean; className?: string }) {
  return (
    <img src={`/perry/${pose}.webp`} alt="" width={224} height={224} decoding="async" draggable={false} loading={lazy ? "lazy" : undefined}
      data-pose={pose} className={cn("select-none", dim && "opacity-60 saturate-50", className)} />
  );
}

const HEAD = { xs: 32, sm: 72, md: 112 } as const;
/** Which size of his head to load: `xs` for up to 16px wide, `sm` up to 36px, `md` up to 56px or so. */
export type PerryHeadSize = keyof typeof HEAD;

/** His face, for avatars and marks. */
export function PerryHead({ size = "sm", dim, lazy, className }: { size?: PerryHeadSize; dim?: boolean; lazy?: boolean; className?: string }) {
  const px = HEAD[size];
  return <img src={`/perry/head-${px}.webp`} alt="" width={px} height={px} decoding="async" draggable={false} loading={lazy ? "lazy" : undefined} className={cn("select-none", dim && "opacity-60 saturate-50", className)} />;
}
