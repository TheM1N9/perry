"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

export type Pose = "wave" | "laptop" | "key" | "think" | "listen" | "phone" | "cheer" | "detective" | "messages";
export type Backdrop = "wash" | "sky" | "meadow" | "dusk";

/** Two layers that cross-fade, so a new backdrop dissolves in over the old one (700ms). */
export function Backdrops({ name }: { name: Backdrop }) {
  const [layers, setLayers] = useState<{ a: Backdrop; b?: Backdrop; on: "a" | "b" }>({ a: name, on: "a" });
  useEffect(() => {
    setLayers((current) => {
      if ((current.on === "a" ? current.a : current.b) === name) return current;
      return current.on === "a" ? { ...current, b: name, on: "b" } : { ...current, a: name, on: "a" };
    });
  }, [name]);
  const style = (image?: Backdrop, on?: boolean) => ({ backgroundImage: image ? `url(/onboarding/${image}.webp)` : undefined, opacity: on ? 1 : 0 });
  return (
    <>
      <div className="bg" style={style(layers.a, layers.on === "a")} aria-hidden />
      <div className="bg" style={style(layers.b, layers.on === "b")} aria-hidden />
      <div className="wash" aria-hidden />
    </>
  );
}

/**
 * Perry on the left: a clay pose that lands with a settle when it changes, and a speech bubble that reacts to what
 * the owner does. A new pose replaces the old one, which leaves in 170ms; the bubble's words cross-fade with a blur.
 */
export function Stage({ pose, say, on, children }: { pose: Pose; say: string; on: boolean; children?: ReactNode }) {
  const [poses, setPoses] = useState<Array<{ key: number; name: Pose; out: boolean }>>([{ key: 0, name: pose, out: false }]);
  const count = useRef(0);
  const last = useRef(pose);
  useEffect(() => {
    if (last.current === pose) return;
    last.current = pose;
    const key = ++count.current;
    setPoses((current) => [...current.map((item) => ({ ...item, out: true })), { key, name: pose, out: false }]);
    const timer = window.setTimeout(() => setPoses((current) => current.filter((item) => !item.out)), 180);
    return () => window.clearTimeout(timer);
  }, [pose]);
  return (
    <div className="stage">
      <div className="floor" aria-hidden />
      <div className="poser">
        {poses.map((item) => (
          <div key={item.key} className={`pose ${item.out ? "out" : "in"}`} aria-hidden>
            {/* eslint-disable-next-line @next/next/no-img-element -- a small clay sticker from public/onboarding, drawn as is */}
            <img className="clay" src={`/onboarding/perry-${item.name}.webp`} alt="" draggable={false} />
          </div>
        ))}
      </div>
      <div className={`bubble glass${on && say ? " on" : ""}`} role="status" aria-live="polite"><span key={say} className="swap">{say}</span></div>
      {children}
    </div>
  );
}

const COLORS = ["#1b9c90", "#f2b33d", "#e5654b", "#6b8cff", "#8cc63f"];

/** One burst of confetti, laid out once so a re-render does not throw it again. */
export function Confetti() {
  const [pieces] = useState(() => Array.from({ length: 26 }, (_, index) => {
    const angle = Math.PI * (1.1 + Math.random() * 0.8), radius = 90 + Math.random() * 120;
    return { color: COLORS[index % 5], tx: Math.cos(angle) * radius, ty: Math.sin(angle) * radius + 40, rt: Math.random() * 540 - 270, delay: Math.random() * 120 };
  }));
  return (
    <div className="confetti" style={{ position: "absolute", left: "50%", top: "44%" }} aria-hidden>
      {pieces.map((piece, index) => <i key={index} style={{ background: piece.color, "--tx": `${piece.tx}px`, "--ty": `${piece.ty}px`, "--rt": `${piece.rt}deg`, animationDelay: `${piece.delay}ms` } as React.CSSProperties} />)}
    </div>
  );
}
