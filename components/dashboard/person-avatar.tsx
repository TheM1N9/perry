"use client";

import { useId, useMemo } from "react";
import type { AvatarView } from "@/convex/avatars";
import { cn } from "@/lib/utils";
import { Avatar, AvatarImage } from "@/components/ui/avatar";

/**
 * Someone's picture in People: their photo (or one the owner uploaded) from Perry's storage, over a picture
 * generated from their id. The generated one is there from the first frame and stays under the photo, so
 * nothing moves while a photo loads, and a photo that fails to load leaves it showing.
 */
export function PersonAvatar({ avatar, name, className }: { avatar: AvatarView; name?: string; className?: string }) {
  // Beside their name it says nothing more; named, it stands for them.
  const label = name ? { role: "img", "aria-label": name } : { "aria-hidden": true };
  return (
    <Avatar className={cn("size-10 overflow-hidden after:border-foreground/10", className)} {...label}>
      {/* Not AvatarFallback, which goes as the photo arrives and leaves it fading in over nothing. */}
      <span className="absolute inset-0"><GeneratedArt seed={avatar.seed} /></span>
      {avatar.src && <AvatarImage src={avatar.src} alt="" decoding="async" className="relative bg-background animate-in fade-in duration-200 motion-reduce:animate-none" />}
    </Avatar>
  );
}

/** A small, fast generator of numbers from a seed (mulberry32), seeded by a string's FNV-1a hash. */
function random(seed: string): () => number {
  let state = 2166136261;
  for (let index = 0; index < seed.length; index++) state = Math.imul(state ^ seed.charCodeAt(index), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The generated picture: a wash of two neighbouring colours with soft lights drifting over it, like a sky at
 * dusk, the same for the same seed every time. Drawn as gradients only (no filters), so a long list stays cheap.
 */
function GeneratedArt({ seed }: { seed: string }) {
  const uid = useId().replace(/:/g, "");
  const art = useMemo(() => {
    const next = random(seed);
    const hue = Math.floor(next() * 360);
    const turn = (next() < 0.5 ? -1 : 1) * (35 + next() * 45);
    const color = (shift: number, saturation: number, lightness: number) => `hsl(${(hue + shift + 360) % 360} ${saturation}% ${lightness}%)`;
    const angle = Math.floor(next() * 360);
    const lights = Array.from({ length: 3 }, (_, index) => ({
      x: 10 + next() * 80,
      y: 10 + next() * 80,
      r: 34 + next() * 30,
      color: color(turn * (index === 1 ? -0.6 : 1.4) + next() * 20, 70 + next() * 25, 62 + next() * 18),
    }));
    return { from: color(0, 72, 58), to: color(turn, 78, 46), angle, lights };
  }, [seed]);
  return (
    <svg viewBox="0 0 100 100" aria-hidden className="size-full" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id={`${uid}-wash`} gradientTransform={`rotate(${art.angle} 0.5 0.5)`}>
          <stop offset="0" stopColor={art.from} />
          <stop offset="1" stopColor={art.to} />
        </linearGradient>
        {art.lights.map((light, index) => (
          <radialGradient key={index} id={`${uid}-light${index}`}>
            <stop offset="0" stopColor={light.color} stopOpacity="0.95" />
            <stop offset="0.55" stopColor={light.color} stopOpacity="0.45" />
            <stop offset="1" stopColor={light.color} stopOpacity="0" />
          </radialGradient>
        ))}
        <radialGradient id={`${uid}-sheen`} cx="0.3" cy="0.2" r="0.7">
          <stop offset="0" stopColor="#fff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${uid}-wash)`} />
      {art.lights.map((light, index) => <circle key={index} cx={light.x} cy={light.y} r={light.r} fill={`url(#${uid}-light${index})`} />)}
      <rect width="100" height="100" fill={`url(#${uid}-sheen)`} />
    </svg>
  );
}
