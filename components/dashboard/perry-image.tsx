import { cn } from "@/lib/utils";

/*
 * Perry as he is drawn everywhere: the clay artwork (public/perry), never a drawing of ours. The poses are the
 * onboarding ones, cut to one box so they stand at the same size and shrunk to what they are drawn at (224px for
 * the full figure, which is drawn at most 112px wide; heads at 32, 72 and 112px).
 */

/** What he is doing: waving (idle), hand to ear (listening), the lightbulb (thinking), a hop (done), on the laptop (working on the computer), the magnifier (looking), the key (needs your yes). */
export type PerryPose = "wave" | "listen" | "think" | "cheer" | "laptop" | "detective" | "key";

/** The whole of him. `dim` is off duty, as he is when napping. */
export function PerryFigure({ pose = "wave", dim, lazy, className }: { pose?: PerryPose; dim?: boolean; lazy?: boolean; className?: string }) {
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
