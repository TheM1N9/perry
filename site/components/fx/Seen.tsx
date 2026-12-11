"use client";

import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ElementType, type RefObject } from "react";

/**
 * Whether an element has been seen (once, for entrances) and whether it is on
 * screen now (for loops, which pause offscreen and when the tab is hidden).
 */
export function useSeen<T extends Element>(margin = "0px 0px -12% 0px"): [RefObject<T | null>, boolean, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let onScreen = false;
    const update = () => setVisible(onScreen && document.visibilityState === "visible");
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      if (onScreen) setSeen(true);
      update();
    }, { rootMargin: margin });
    observer.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [margin]);
  return [ref, seen, visible];
}

/** A block whose .rise, .fade and .settle children play once, the first time it scrolls into view. */
export function Seen<E extends ElementType = "div">({ as, children, ...rest }: { as?: E } & ComponentPropsWithoutRef<E>) {
  const [ref, seen] = useSeen<HTMLElement>();
  const Tag = (as ?? "div") as ElementType;
  return (
    <Tag ref={ref} data-seen={seen || undefined} {...rest}>
      {children}
    </Tag>
  );
}

/**
 * Steps through a scripted sequence while `active`, one step every `ms`, and
 * loops after a rest. Stops cleanly when it goes offscreen or unmounts, and
 * resumes from where it was.
 */
export function useSteps(active: boolean, count: number, ms: number, rest = 2400): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!active) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setStep(count - 1);
      return;
    }
    const timer = setTimeout(() => setStep((s) => (s + 1 >= count ? 0 : s + 1)), step === count - 1 ? rest : ms);
    return () => clearTimeout(timer);
  }, [active, count, ms, rest, step]);
  return step;
}

/**
 * A scripted timeline: step i lasts durations[i] ms, then the next; after the
 * last it loops. Runs only while `active` (on screen, tab visible) and resumes
 * where it stopped. With reduced motion it rests on `still`.
 */
export function useTimeline(active: boolean, durations: number[], still = durations.length - 1): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setStep(still); return; }
    const t = setTimeout(() => setStep((s) => (s + 1) % durations.length), durations[step]);
    return () => clearTimeout(t);
  }, [active, durations, still, step]);
  return step;
}
