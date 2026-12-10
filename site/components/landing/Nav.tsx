"use client";

import { useEffect, useState } from "react";
import { siGithub } from "simple-icons";
import { TrackLink } from "@/components/fx/TrackLink";
import { REPO } from "@/lib/site";
import { NavDownload } from "./Download";
import { AppLogo, Logo } from "./bits";

const LINKS = [
  { href: "#features", label: "Features" },
  { href: "#everyday", label: "Everyday" },
  { href: "#privacy", label: "Privacy" },
];

/** Clear over the hero; warm frosted paper once you scroll. */
export function Nav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <header data-scrolled={scrolled || undefined}
      className="fixed inset-x-0 top-0 z-50 border-b border-transparent transition-[background-color,border-color] duration-300 data-[scrolled]:border-hair data-[scrolled]:bg-paper/70 data-[scrolled]:backdrop-blur-xl">
      <nav aria-label="Main" className="mx-auto flex h-[68px] max-w-[1320px] items-center justify-between gap-4 px-4 md:px-10">
        <a href="#top" className="wordmark flex items-center gap-2.5 text-[24px] tracking-[-0.04em]"><AppLogo size={34} />Perry</a>
        <ul className="hidden gap-8 text-[15px] font-medium text-ink-2 md:flex">
          {LINKS.map((l) => <li key={l.href}><a href={l.href} className="transition-colors hover:text-ink">{l.label}</a></li>)}
        </ul>
        <div className="flex items-center gap-2">
          <TrackLink href={REPO} event="GitHub click" data={{ link: "repo" }} className="press hidden h-10 items-center gap-2 rounded-full px-3.5 text-[14.5px] font-medium text-ink-2 hover:bg-black/[0.04] sm:inline-flex">
            <Logo icon={siGithub} size={16} color="currentColor" />GitHub
          </TrackLink>
          <NavDownload />
        </div>
      </nav>
    </header>
  );
}
