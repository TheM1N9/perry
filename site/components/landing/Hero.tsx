"use client";

import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue } from "motion/react";
import Image from "next/image";
import { useEffect, type ReactNode } from "react";
import { siGooglecalendar, siGooglemeet, siWhatsapp } from "simple-icons";
import { Clay, d, Logo, Obj } from "./bits";
import { Downloads } from "./Download";

/*
 * Character-led hero (Tolan, Family): Perry in clay standing on his name, the
 * things he does floating around him as clay objects and frosted cards, all on
 * a sunlit page. On load the wordmark rises first, Perry lands on it, then the
 * objects and cards arrive in a loose wave. Afterwards each piece drifts on its
 * own slow phase, and the whole scene leans a little toward the pointer, nearer
 * pieces more (springs, no overshoot). Pointer-only; reduced motion is still.
 */

/** A piece of the scene at a depth: it follows the pointer by `depth` px at the edge of the screen. */
function Layer({ x, y, depth, className = "", style, children }: { x: MotionValue<number>; y: MotionValue<number>; depth: number; className?: string; style?: React.CSSProperties; children: ReactNode }) {
  const tx = useTransform(x, (v) => v * depth);
  const ty = useTransform(y, (v) => v * depth);
  return <motion.div className={`absolute ${className}`} style={{ ...style, x: tx, y: ty }}>{children}</motion.div>;
}

export function Hero() {
  const reduced = useReducedMotion();
  const px = useMotionValue(0), py = useMotionValue(0);
  const x = useSpring(px, { stiffness: 60, damping: 20 }), y = useSpring(py, { stiffness: 60, damping: 20 });
  useEffect(() => {
    if (reduced || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const move = (e: PointerEvent) => { px.set(e.clientX / window.innerWidth - 0.5); py.set(e.clientY / window.innerHeight - 0.5); };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [px, py, reduced]);

  const piece = (ms: number, extra: Record<string, string> = {}) => d(ms, { "--y": "26px", "--s0": "0.92", ...extra });

  return (
    <section id="top" aria-labelledby="hero-title" className="relative overflow-hidden">
      <Image src="/v7/hero-wash.jpg" alt="" fill priority sizes="100vw" className="enter object-cover" style={{ objectPosition: "50% 30%", ...d(0, { "--y": "0px", "--b": "0px", "--s0": "1.06" }) }} />
      <div aria-hidden className="absolute inset-0 bg-[linear-gradient(rgb(246_243_236/0.1),rgb(246_243_236/0)_45%,var(--color-paper))]" />

      <div className="relative mx-auto h-[clamp(760px,100svh,940px)] max-w-[1440px]">
        {/* clay objects: back layer */}
        <div className="hidden md:block">
          <Layer x={x} y={y} depth={-14} style={{ left: "16%", top: "36%" }}><div className="enter" style={piece(520)}><Obj i={1} width={170} className="drift rotate-[-10deg]" style={{ ["--t" as string]: "7s" }} /></div></Layer>
          <Layer x={x} y={y} depth={-18} style={{ right: "14%", top: "33%" }}><div className="enter" style={piece(600)}><Obj i={2} width={190} className="drift rotate-[8deg]" style={{ ["--t" as string]: "8s", ["--p" as string]: "-2s" }} /></div></Layer>
          <Layer x={x} y={y} depth={-10} style={{ left: "22%", top: "57%" }}><div className="enter" style={piece(680)}><Obj i={3} width={110} className="drift rotate-[12deg]" style={{ ["--t" as string]: "6s", ["--p" as string]: "-1s" }} /></div></Layer>
          <Layer x={x} y={y} depth={-12} style={{ right: "22%", top: "57%" }}><div className="enter" style={piece(720)}><Obj i={5} width={120} className="drift rotate-[-8deg]" style={{ ["--t" as string]: "7.5s", ["--p" as string]: "-3s" }} /></div></Layer>
          <Layer x={x} y={y} depth={-8} style={{ right: "40%", top: "13%" }}><div className="enter" style={piece(760)}><Obj i={6} width={100} className="drift rotate-[6deg]" style={{ ["--t" as string]: "6.5s", ["--p" as string]: "-4s" }} /></div></Layer>
        </div>

        {/* the wordmark, with Perry standing on the P */}
        <div className="absolute inset-x-0 top-[30%] flex justify-center md:top-[29%]">
          <h1 id="hero-title" className="relative">
            <span className="enter wordmark block text-[34vw] text-ink md:text-[min(300px,24vw)]" style={d(120, { "--y": "40px", "--b": "12px" })}>Perry</span>
            <span className="sr-only">, the AI assistant that lives on your computer</span>
            <Layer x={x} y={y} depth={10} className="left-[-2%] top-[-78%] w-[44%] md:top-[-80%]">
              <div className="enter" style={piece(380, { "--y": "-60px", "--s0": "0.8" })}><Clay width={260} priority className="w-full" alt="Perry, a teal platypus in clay, waving" /></div>
            </Layer>
          </h1>
        </div>

        {/* frosted cards: what he does, front layer */}
        <div className="hidden lg:block">
          <Layer x={x} y={y} depth={22} style={{ left: "6%", top: "20%" }}>
            <div className="enter" style={piece(820)}><div className="glass drift w-[230px] rotate-[-6deg] rounded-[18px] px-3.5 py-3 text-[14px]" style={{ ["--t" as string]: "9s" }}>
              <p className="flex items-center gap-2 text-[12.5px] font-semibold"><Logo icon={siWhatsapp} size={15} />Perry<span className="ml-auto font-normal text-ink-3">now</span></p>
              <p className="mt-1">Done. 212 files sorted, nothing deleted.</p></div></div>
          </Layer>
          <Layer x={x} y={y} depth={26} style={{ left: "5%", top: "54%" }}>
            <div className="enter" style={piece(880)}><div className="drift w-[220px] rotate-[5deg] rounded-[18px] bg-[#fff4d6]/85 px-3.5 py-3 text-[14px] shadow-[inset_0_1px_0_#fff,0_0_0_1px_rgb(0_0_0/0.06),0_30px_60px_-24px_rgb(70_50_15/0.45)] backdrop-blur-xl" style={{ ["--t" as string]: "8s", ["--p" as string]: "-2s" }}>
              <p className="text-[11.5px] font-bold tracking-wide text-amber">NEEDS YOU</p><p className="mt-1 font-semibold">Send the reply to Dana?</p>
              <div className="mt-2.5 flex gap-1.5 text-[12.5px] font-semibold"><span className="rounded-lg bg-ink px-3 py-1 text-white">Allow</span><span className="rounded-lg bg-black/[0.06] px-2.5 py-1">Edit</span></div></div></div>
          </Layer>
          <Layer x={x} y={y} depth={24} style={{ right: "4%", top: "21%" }}>
            <div className="enter" style={piece(940)}><div className="glass drift rotate-[6deg] rounded-[18px] px-3.5 py-3 text-[13px]" style={{ ["--t" as string]: "8.5s", ["--p" as string]: "-1s" }}>
              <b>Moved to Gaming PC</b><p className="text-ink-3">Rendering · 77%</p>
              <div className="mt-2 h-1.5 w-40 rounded-full bg-black/[0.07]"><div className="h-full w-[77%] rounded-full bg-teal" /></div></div></div>
          </Layer>
          <Layer x={x} y={y} depth={28} style={{ right: "6%", top: "53%" }}>
            <div className="enter" style={piece(1000)}><div className="drift w-[230px] rotate-[-4deg] rounded-[18px] bg-[#eaf4f2]/85 px-3.5 py-3 text-[13px] shadow-[inset_0_1px_0_#fff,0_0_0_1px_rgb(0_0_0/0.06),0_30px_60px_-24px_rgb(70_50_15/0.45)] backdrop-blur-xl" style={{ ["--t" as string]: "9.5s", ["--p" as string]: "-3s" }}>
              <p className="flex items-center gap-2 text-[12.5px] font-semibold"><Logo icon={siGooglemeet} size={15} />Launch sync · notes</p>
              <p className="mt-1.5 leading-relaxed">☐ Sam: QA plan by Fri<br />☐ Dana: press note, Dec 12</p></div></div>
          </Layer>
          <Layer x={x} y={y} depth={16} style={{ left: "27%", top: "12%" }}>
            <div className="enter" style={piece(1060)}><span className="glass drift inline-flex rotate-[-6deg] items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-semibold" style={{ ["--t" as string]: "7s" }}><Logo icon={siGooglecalendar} size={14} />Thu 14:00 · Dana</span></div>
          </Layer>
          <Layer x={x} y={y} depth={18} style={{ right: "25%", top: "11%" }}>
            <div className="enter" style={piece(1100)}><span className="drift inline-flex rotate-[-7deg] items-center gap-2 rounded-full bg-[#f0ecff]/85 px-3.5 py-2 text-[13px] font-semibold shadow-[inset_0_1px_0_#fff,0_0_0_1px_rgb(0_0_0/0.06),0_24px_48px_-20px_rgb(70_50_15/0.4)] backdrop-blur-xl" style={{ ["--t" as string]: "8s", ["--p" as string]: "-2s" }}>🧠 Remembered: aisle seats</span></div>
          </Layer>
        </div>

        {/* the line, and the way in */}
        <div className="absolute inset-x-0 bottom-[9%] px-5 text-center">
          <p className="enter text-[22px] font-medium tracking-[-0.01em] md:text-[27px]" style={d(300)}>The AI assistant that lives on your computer.</p>
          <p className="enter mx-auto mt-3 max-w-[52ch] text-[16px] text-ink-3 md:text-[18px]" style={d(380)}>Message it from anywhere. It does the work on your machine, and asks before anything leaves.</p>
          <div className="enter mt-8" style={d(460)}><Downloads from="hero" /></div>
        </div>
      </div>
    </section>
  );
}
