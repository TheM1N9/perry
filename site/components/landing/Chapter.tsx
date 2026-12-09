"use client";

import Image from "next/image";
import { useEffect, useState, type ReactNode } from "react";
import { useSeen } from "@/components/fx/Seen";
import { d } from "./bits";

/*
 * A feature, told the way Dia tells one: a few numbered notes beside one big
 * picture. The picture follows the active note. While the chapter is on screen
 * the notes step on their own (a thin line fills down the active one); pointing
 * at the picture pauses them, and choosing a note hands them to you.
 */

export type Note = { title: string; line: string };
const STEP = 5200;

export function Chapter({ id, label, title, notes, backdrop, flip = false, children, peek }: {
  id: string; label: string; title: ReactNode; notes: Note[]; backdrop: string; flip?: boolean;
  children: (active: number, seen: boolean) => ReactNode; peek?: ReactNode;
}) {
  const [ref, seen, visible] = useSeen<HTMLElement>();
  const [active, setActive] = useState(0);
  const [held, setHeld] = useState(false);
  const [mine, setMine] = useState(false);
  const running = visible && !held && !mine;
  useEffect(() => {
    if (!running || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setTimeout(() => setActive((a) => (a + 1) % notes.length), STEP);
    return () => clearTimeout(t);
  }, [running, active, notes.length]);

  return (
    <section ref={ref} id={id} aria-labelledby={`${id}-title`} data-seen={seen || undefined}
      className={`mx-auto flex max-w-[1320px] flex-col gap-10 overflow-x-clip px-5 py-20 md:px-10 lg:items-center lg:gap-16 lg:py-24 ${flip ? "lg:flex-row-reverse" : "lg:flex-row"}`}>
      <div className="lg:w-[380px] lg:shrink-0">
        <p className="rise text-[14px] font-semibold text-ink-3">{label}</p>
        <h2 id={`${id}-title`} className="rise serif mt-3.5 text-[44px] md:text-[54px]" style={d(60, { "--y": "26px" })}>{title}</h2>
        <ol className="mt-8">
          {notes.map((n, i) => {
            const on = i === active;
            return (
              <li key={n.title} className="rise" style={d(160 + i * 60)}>
                <button type="button" aria-pressed={on} onClick={() => { setActive(i); setMine(true); }}
                  className="group relative block w-full py-3.5 pl-6 text-left">
                  <span aria-hidden className="absolute inset-y-0 left-0 w-[2px] bg-hair" />
                  <span aria-hidden className={`absolute inset-y-0 left-0 w-[2px] origin-top bg-ink transition-transform duration-500 ease-[var(--ease-out)] ${on ? "scale-y-100" : "scale-y-0"}`}
                    style={on && running ? { animation: `fill ${STEP}ms linear both` } : undefined} />
                  <span className={`flex items-baseline gap-3 text-[17px] transition-colors duration-300 ${on ? "font-semibold text-ink" : "font-medium text-ink-3 group-hover:text-ink-2"}`}>
                    <span className="serif text-[14px] text-ink-3">{String(i + 1).padStart(2, "0")}</span>{n.title}
                  </span>
                  <span className={`grid transition-[grid-template-rows,opacity] duration-500 ease-[var(--ease-out)] ${on ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                    <span className="overflow-hidden"><span className="block max-w-[340px] pt-1.5 pl-[30px] text-[15px] leading-relaxed text-ink-3">{n.line}</span></span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="rise relative min-w-0 flex-1 pt-8" style={d(120, { "--y": "40px" })} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
        <div className="relative aspect-[16/11] overflow-hidden rounded-[28px] shadow-[0_40px_90px_-40px_rgb(70_50_15/0.5)]">
          <Image src={backdrop} alt="" fill sizes="(max-width: 1024px) 100vw, 860px" className="object-cover transition-transform duration-[2000ms] ease-[var(--ease-out)]" style={{ transform: seen ? "scale(1)" : "scale(1.08)" }} />
          {children(active, seen)}
        </div>
        {peek}
      </div>
    </section>
  );
}
