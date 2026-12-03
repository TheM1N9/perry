"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ComponentType, type ReactNode } from "react";

/*
 * Perry's mascot drawn without the animation library, so the sidebar and the
 * marks on every page don't load it. The hat's spring and the snore run on the
 * browser's Web Animations API, which like motion keeps playing when the
 * system asks for less motion. platypus.tsx puts the hat on motion's spring
 * for the live mascot and the desktop pet, whose lift keeps changing.
 */

export const TEAL = "#26b5a9";
const TEAL_DARK = "#1b8e85";
const BILL = "#f5a13a";
const BILL_DARK = "#d9822a";
const HAT = "#4b3326";
const HAT_BAND = "#2a1c15";
export const LINE = "#123f3b";

/** The fedora's group: where it sits when `on`, tossed up and away when not. */
export type HatProps = { on: boolean; y: number; rotate: number; children: ReactNode };
export type PlatypusArtProps = {
  look?: { x: number; y: number }; lid?: number; hatLift?: number; head?: boolean; asleep?: boolean; hat?: boolean; className?: string;
  Hat?: ComponentType<HatProps>; Snore?: ComponentType;
};

/** The hat turns about the middle of its brim. */
export const HAT_ORIGIN = { transformOrigin: "120px 90px", transformBox: "view-box" } as const;

/**
 * The drawing alone, for places that don't move: the image card, small
 * avatars. One ink outline of one weight, flat colour, one shadow tone.
 *
 * `hat={false}` is Perry off duty, as in the show: no fedora, just a
 * platypus. Put back on, it drops onto his head from above and settles with
 * a bounce; taken off, it is tossed up and away.
 */
export function PlatypusArt({
  look = { x: 0, y: 0 }, lid = 0.32, hatLift = 0, head = false, asleep = false, hat = true, className = "", Hat = SpringHat, Snore = DriftingZs,
}: PlatypusArtProps) {
  const id = useId().replace(/:/g, "");
  const ink = { stroke: LINE, strokeWidth: 3.2, strokeLinejoin: "round" as const };
  // Asleep in his hat, the fedora slides down over his eyes.
  const hatY = asleep ? 12 : -hatLift;
  const hatTilt = asleep ? -2 : -7 - hatLift * 0.6;
  return (
    <svg viewBox={head ? "40 40 160 136" : "0 0 240 262"} className={className} aria-hidden>
      <defs>
        {[100, 140].map((cx) => (
          <clipPath key={cx} id={`${id}-eye-${cx}`}>
            <ellipse cx={cx} cy="116" rx="13" ry="15" />
          </clipPath>
        ))}
      </defs>
      {/* tail, behind the body */}
      <path d="M160 208c34-10 64 2 66 18 2 17-26 24-62 14z" fill={BILL_DARK} {...ink} />
      {/* body, with its one shadow tone down the right */}
      <path d="M58 152c0-46 28-70 62-70s62 24 62 70v50c0 30-26 42-62 42s-62-12-62-42z" fill={TEAL} />
      <path d="M150 92c20 12 32 32 32 60v50c0 30-26 42-62 42 34-6 44-30 44-60v-44c0-20-4-36-14-48z" fill={TEAL_DARK} opacity=".55" />
      <path d="M58 152c0-46 28-70 62-70s62 24 62 70v50c0 30-26 42-62 42s-62-12-62-42z" fill="none" {...ink} />
      {/* arms */}
      <path d="M62 164c-10 6-14 22-8 34 3 6 10 6 13 0" fill={TEAL_DARK} {...ink} />
      <path d="M178 164c10 6 14 22 8 34-3 6-10 6-13 0" fill={TEAL_DARK} {...ink} />
      {/* feet */}
      <ellipse cx="94" cy="246" rx="20" ry="8" fill={BILL} {...ink} />
      <ellipse cx="146" cy="246" rx="20" ry="8" fill={BILL} {...ink} />
      {/* eyes */}
      {asleep
        ? [100, 140].map((cx) => <path key={cx} d={`M${cx - 11} 118q11 8 22 0`} fill="none" {...ink} strokeLinecap="round" />)
        : [100, 140].map((cx) => (
            <g key={cx}>
              <ellipse cx={cx} cy="116" rx="13" ry="15" fill="#fff" {...ink} />
              <circle cx={cx + look.x * 4} cy={118 + look.y * 4} r="5.6" fill="#101214" />
              <circle cx={cx + look.x * 4 + 1.8} cy={116 + look.y * 4} r="1.6" fill="#fff" />
              {/* the lid: a little lowered is the platypus's usual unimpressed look */}
              <g clipPath={`url(#${id}-eye-${cx})`}>
                <rect x={cx - 15} y="99" width="30" height={34 * lid} fill={TEAL_DARK} />
                <path d={`M${cx - 15} ${99 + 34 * lid}h30`} stroke={LINE} strokeWidth="2.6" />
              </g>
            </g>
          ))}
      {/* bill */}
      <path d="M70 148c0-12 24-17 50-17s50 5 50 17c0 15-22 21-50 21s-50-6-50-21z" fill={BILL} {...ink} />
      <path d="M80 156c14 6 66 6 80 0" stroke={BILL_DARK} strokeWidth="2.6" strokeLinecap="round" fill="none" />
      <circle cx="110" cy="141" r="2.2" fill={LINE} />
      <circle cx="130" cy="141" r="2.2" fill={LINE} />
      {/* fedora, worn at an angle; off, it is up out of the picture */}
      <Hat on={hat} y={hatY} rotate={hatTilt}>
        <path d="M84 89c2-26 14-38 26-35 6 2 14 2 20 0 12-3 24 9 26 35z" fill={HAT} {...ink} />
        <path d="M85.5 79h69v9h-69z" fill={HAT_BAND} />
        <ellipse cx="120" cy="89" rx="72" ry="11" fill={HAT} {...ink} />
        <path d="M100 62c6 2 34 2 40 0" stroke="#6a4a37" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      </Hat>
      {asleep ? <Snore /> : null}
    </svg>
  );
}

/** The hat's spring (stiffness 300, damping 12, mass 0.9, as in platypus.tsx) sampled into a CSS linear() curve. */
const SPRING_MS = 900;
const SPRING = (() => {
  const w0 = Math.sqrt(300 / 0.9), zeta = 12 / (2 * Math.sqrt(300 * 0.9)), wd = w0 * Math.sqrt(1 - zeta ** 2);
  const points = Array.from({ length: 61 }, (_, index) => {
    const t = (index / 60) * (SPRING_MS / 1000);
    return (1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + (zeta * w0 / wd) * Math.sin(wd * t))).toFixed(4);
  });
  points[60] = "1";
  return `linear(${points.join(", ")})`;
})();
const hatTransform = (on: boolean, y: number, rotate: number) => on ? `translateY(${y}px) rotate(${rotate}deg)` : "translateY(-150px) rotate(-70deg)";

/**
 * Put on, the hat drops from wherever it is and settles with a bounce; taken
 * off, it is tossed. Nothing moves on the first render, and a change mid-way
 * starts from where the hat is.
 */
function SpringHat({ on, y, rotate, children }: HatProps) {
  const ref = useRef<SVGGElement>(null);
  const transform = hatTransform(on, y, rotate);
  const opacity = on ? 1 : 0;
  const shown = useRef({ transform, opacity });
  useLayoutEffect(() => {
    const group = ref.current;
    const from = shown.current;
    shown.current = { transform, opacity };
    if (!group || (from.transform === transform && from.opacity === opacity)) return;
    const running = group.getAnimations();
    const now = running.length ? getComputedStyle(group) : null;
    const start = now ? { transform: now.transform, opacity: Number(now.opacity) } : from;
    for (const animation of running) animation.cancel();
    group.animate([{ transform: start.transform }, { transform }], on
      ? { duration: SPRING_MS, easing: CSS.supports("transition-timing-function", SPRING) ? SPRING : "ease-out" }
      : { duration: 400, easing: "cubic-bezier(0.4, 0, 0.9, 0.6)" });
    group.animate([{ opacity: start.opacity }, { opacity }], on
      ? { duration: 120, easing: "ease-in-out" }
      : { duration: 250, delay: 150, easing: "ease-in-out", fill: "backwards" });
  }, [on, transform, opacity]);
  useEffect(() => {
    const group = ref.current;
    return () => { for (const animation of group?.getAnimations() ?? []) animation.cancel(); };
  }, []);
  return <g ref={ref} style={{ ...HAT_ORIGIN, transform, opacity }}>{children}</g>;
}

const DRIFT = "cubic-bezier(0, 0, 0.58, 1)";
/**
 * Z's rising from him one after another, drifting and fading, while he
 * sleeps. Small and slow, they drift even where the system asks for less
 * motion: without them he only looks switched off.
 */
function DriftingZs() {
  const ref = useRef<SVGGElement>(null);
  useEffect(() => {
    const zs = Array.from(ref.current?.children ?? []);
    const animations = zs.map((z, index) => z.animate([
      { opacity: 0, transform: "translate(0px, 0px)", easing: DRIFT },
      { opacity: 1, transform: "translate(8px, -22px)", easing: DRIFT },
      { opacity: 1, transform: "translate(16px, -44px)", easing: DRIFT },
      { opacity: 0, transform: "translate(24px, -64px)" },
    ], { duration: 3000, delay: index * 1000, iterations: Infinity, fill: "backwards" }));
    return () => { for (const animation of animations) animation.cancel(); };
  }, []);
  return (
    <g ref={ref} fontFamily="ui-sans-serif, system-ui" fontWeight="800" fill={LINE}>
      {[0, 1, 2].map((index) => <text key={index} x="176" y="96" fontSize={16 + index * 5} style={{ opacity: 0 }}>z</text>)}
    </g>
  );
}
