"use client";

import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { HAT_ORIGIN, LINE, PlatypusArt as Drawing, type HatProps, type PlatypusArtProps } from "./platypus-art";

/*
 * Perry's mascot: an original teal platypus in a fedora, drawn here so it can
 * move. Its eyes follow the pointer, it blinks, and a click tips the hat and
 * gets a line out of it.
 */

const QUIPS = [
  "Remembers everything. Tells no one.",
  "I asked first. I always ask first.",
  "Build fixed. Nobody saw a thing.",
  "Undercover since 08:00.",
  "I never go rogue. It's in my contract.",
];

/**
 * The drawing (platypus-art.tsx) with its hat on motion's spring, for the live
 * mascot and the desktop pet: a lift that keeps changing, as the pet listening,
 * is followed without the hat losing its speed. Places that don't move use
 * platypus-art.tsx's, which doesn't load motion.
 */
export function PlatypusArt(props: Omit<PlatypusArtProps, "Hat" | "Snore">) {
  return <Drawing {...props} Hat={MotionHat} Snore={MotionSnore} />;
}

function MotionHat({ on, y, rotate, children }: HatProps) {
  return (
    <motion.g
      initial={false}
      animate={on ? { y, rotate, opacity: 1 } : { y: -150, rotate: -70, opacity: 0 }}
      transition={on
        ? { type: "spring", stiffness: 300, damping: 12, mass: 0.9, opacity: { duration: 0.12 } }
        : { duration: 0.4, ease: [0.4, 0, 0.9, 0.6], opacity: { duration: 0.25, delay: 0.15 } }}
      style={HAT_ORIGIN}
    >
      {children}
    </motion.g>
  );
}

/**
 * Z's rising from him one after another, drifting and fading, while he
 * sleeps. Small and slow, they drift even where the system asks for less
 * motion: without them he only looks switched off.
 */
function MotionSnore() {
  return (
    <g fontFamily="ui-sans-serif, system-ui" fontWeight="800" fill={LINE}>
      {[0, 1, 2].map((index) => (
        <motion.text key={index} x="176" y="96" fontSize={16 + index * 5}
          initial={{ opacity: 0, x: 0, y: 0 }}
          animate={{ opacity: [0, 1, 1, 0], x: [0, 8, 16, 24], y: [0, -22, -44, -64] }}
          transition={{ duration: 3, repeat: Infinity, delay: index, ease: "easeOut" }}>
          z
        </motion.text>
      ))}
    </g>
  );
}

/** The live mascot. */
export function Platypus({
  className = "", quips = true, size = "md", greeting,
}: { className?: string; quips?: boolean; size?: "sm" | "md" | "lg"; greeting?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const reduced = useReducedMotion();
  const [look, setLook] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);
  const [tip, setTip] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const turn = useRef(-1);
  const seen = useInView(ref, { once: true, amount: 0.8 });

  // Eyes follow the pointer anywhere on the page.
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height * 0.45);
      const d = Math.max(1, Math.hypot(dx, dy));
      const reach = Math.min(1, d / 260);
      setLook({ x: (dx / d) * reach, y: (dy / d) * reach });
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, []);

  // A blink every few seconds.
  useEffect(() => {
    if (reduced) return;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        setBlink(true);
        setTimeout(() => setBlink(false), 140);
        next();
      }, 2600 + Math.random() * 3200);
    };
    next();
    return () => clearTimeout(timer);
  }, [reduced]);

  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), 2800);
    return () => clearTimeout(timer);
  }, [said]);

  const tipHat = () => {
    setTip(true);
    setTimeout(() => setTip(false), 650);
  };

  // Some appearances open with a hat tip and a hello, the first time they're seen.
  useEffect(() => {
    if (!seen || !greeting) return;
    tipHat();
    setSaid(greeting);
  }, [seen, greeting]);

  const poke = () => {
    tipHat();
    if (!quips) return;
    turn.current = (turn.current + 1) % QUIPS.length;
    setSaid(QUIPS[turn.current]);
  };

  const width = size === "lg" ? "w-[220px] md:w-[260px]" : size === "sm" ? "w-[84px]" : "w-[150px]";
  return (
    <div className={`relative ${className}`}>
      <AnimatePresence>
        {said !== null ? (
          <motion.p
            key={said}
            role="status"
            initial={{ opacity: 0, y: 8, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ type: "spring", stiffness: 420, damping: 26 }}
            className="absolute bottom-[92%] left-1/2 z-10 w-max max-w-[240px] -translate-x-1/2 rounded-2xl bg-foreground px-3.5 py-2 text-center text-sm font-medium leading-snug text-background shadow-overlay after:absolute after:left-1/2 after:top-full after:-translate-x-1/2 after:border-8 after:border-transparent after:border-t-foreground"
          >
            {said}
          </motion.p>
        ) : null}
      </AnimatePresence>
      <motion.button
        ref={ref}
        type="button"
        onClick={poke}
        aria-label="Perry, the platypus. Poke him."
        className={`block ${width} cursor-pointer rounded-3xl`}
        animate={reduced ? undefined : { y: [0, -3, 0] }}
        transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
        whileTap={{ scale: 0.95 }}
      >
        <PlatypusArt look={look} lid={blink ? 1 : 0.32} hatLift={tip ? 16 : 0} className="h-auto w-full drop-shadow-mascot" />
      </motion.button>
    </div>
  );
}
