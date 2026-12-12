import Image from "next/image";
import type { CSSProperties, ReactNode } from "react";
import type { SimpleIcon } from "simple-icons";

/** Perry the Platypus in his fedora: the mascot, as a still pose cut out on a transparent square. */
export function PerryPic({ src = "/v7/perry-wave.webp", width, className = "", style, eager = false, alt = "" }: { src?: string; width: number; className?: string; style?: CSSProperties; eager?: boolean; alt?: string }) {
  // Below the fold he loads lazily (next/image's default); in the hero he is fetched first.
  return <Image src={src} alt={alt} width={width} height={width} {...(eager ? { loading: "eager" as const, fetchPriority: "high" as const } : {})} className={`shadow-clay h-auto select-none ${className}`} style={style} draggable={false} />;
}

/** Perry's app icon: the logo. */
export function AppLogo({ size = 32, className = "" }: { size?: number; className?: string }) {
  return <Image src="/v7/logo.png" alt="" width={size * 2} height={size * 2} className={`shrink-0 shadow-[0_2px_6px_rgb(0_0_0/0.18)] ${className}`} style={{ width: size, height: size, borderRadius: size * 0.23 }} />;
}

/** Perry's app icon in a circle: his avatar in chats and on cards. */
export function Face({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <span aria-hidden className={`inline-block shrink-0 overflow-hidden rounded-full bg-[#14213a] ${className}`} style={{ width: size, height: size }}>
      <Image src="/v7/logo.png" alt="" width={size * 2} height={size * 2} className="h-full w-full scale-[1.14] object-cover" />
    </span>
  );
}

/** One clay object from the 3×2 sticker sheet: 1 laptop, 2 desktop, 3 phone, 4 notebook, 5 calendar, 6 bell. */
export function Obj({ i, width, className = "", style }: { i: 1 | 2 | 3 | 4 | 5 | 6; width: number; className?: string; style?: CSSProperties }) {
  const col = (i - 1) % 3, row = Math.floor((i - 1) / 3);
  return (
    <div aria-hidden className={`shadow-clay ${className}`}
      style={{ width, height: Math.round(width * 0.85), background: `url(/v7/objects.png) ${col * 50}% ${row * 100}% / 300% 200% no-repeat`, ...style }} />
  );
}

/** A brand logo from simple-icons. */
export function Logo({ icon, size = 16, color, className = "" }: { icon: SimpleIcon; size?: number; color?: string; className?: string }) {
  return (
    <svg role="img" aria-label={icon.title} viewBox="0 0 24 24" width={size} height={size} className={`inline-block shrink-0 ${className}`}>
      <path d={icon.path} fill={color ?? `#${icon.hex}`} />
    </svg>
  );
}

/** A frosted window: traffic lights, a title, and whatever's inside. */
export function Win({ title, children, className = "", dark = false, style }: { title: ReactNode; children: ReactNode; className?: string; dark?: boolean; style?: CSSProperties }) {
  return (
    <div className={`overflow-hidden rounded-2xl ${dark ? "bg-[#1e1f22] text-[#e6e6e6] shadow-[0_0_0_1px_rgb(0_0_0/0.4),0_40px_80px_-28px_rgb(40_25_5/0.6)]" : "glass"} ${className}`} style={style}>
      <div className={`flex h-9 items-center gap-1.5 border-b px-3.5 text-[12.5px] font-medium ${dark ? "border-white/10 text-white/50" : "border-hair text-ink-3"}`}>
        <i className="size-3 rounded-full bg-[#ff5f57]" /><i className="size-3 rounded-full bg-[#febc2e]" /><i className="size-3 rounded-full bg-[#28c840]" />
        <span className="ml-2 truncate">{title}</span>
      </div>
      {children}
    </div>
  );
}

/** A small frosted card floating over a picture. */
export function Sticker({ children, className = "", style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return <div className={`glass rounded-[18px] px-3.5 py-3 text-[14px] leading-snug ${className}`} style={style}>{children}</div>;
}

export const d = (ms: number, extra: Record<string, string> = {}) => ({ ["--d" as string]: `${ms}ms`, ...extra }) as CSSProperties;
