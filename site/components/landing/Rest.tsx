"use client";

import { Check, Copy } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { siClaude, siGithub, siYcombinator, siReddit, siTelegram, siWhatsapp } from "simple-icons";
import { Seen } from "@/components/fx/Seen";
import { TrackLink } from "@/components/fx/TrackLink";
import { trackEvent } from "@/lib/analytics";
import { INSTALL_GUIDE, REPO } from "@/lib/site";
import { Downloads } from "./Download";
import { AppLogo, PerryPic, d, Logo, Obj, Sticker } from "./bits";

/* ───────── the everyday things, as a card grid (Dia) ───────── */
function Card({ title, line, image, pos = "50% 50%", children, delay }: { title: string; line: string; image: string; pos?: string; children: ReactNode; delay: number }) {
  return (
    <div className="rise group overflow-hidden rounded-[26px] bg-white shadow-[0_0_0_1px_var(--color-hair),0_20px_40px_-30px_rgb(70_50_15/0.4)]" style={d(delay)}>
      <div className="relative grid h-[230px] place-items-center overflow-hidden">
        <Image src={image} alt="" fill sizes="(max-width: 768px) 100vw, 420px" className="object-cover transition-transform duration-[1200ms] ease-[var(--ease-out)] group-hover:scale-[1.05]" style={{ objectPosition: pos }} />
        <div className="relative">{children}</div>
      </div>
      <div className="px-6 pb-6 pt-5"><p className="text-[18px] font-semibold">{title}</p><p className="mt-1 text-[15px] leading-relaxed text-ink-3">{line}</p></div>
    </div>
  );
}

export function Everyday() {
  return (
    <Seen as="section" id="everyday" aria-labelledby="everyday-title" className="mx-auto max-w-[1320px] px-5 pb-10 pt-24 md:px-10">
      <h2 id="everyday-title" className="rise serif text-center text-[44px] md:text-[60px]">Plus the chores you keep putting off.</h2>
      <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        <Card delay={120} title="Text it like a friend" line="WhatsApp, Telegram, the phone app or the web. A few messages in a row read as one ask." image="/v7/panel-meadow.jpg" pos="50% 80%">
          <div className="flex gap-2"><Sticker className="flex items-center gap-2 rounded-full py-2 font-medium"><Logo icon={siWhatsapp} />WhatsApp</Sticker><Sticker className="flex items-center gap-2 rounded-full py-2 font-medium"><Logo icon={siTelegram} />Telegram</Sticker></div>
        </Card>
        <Card delay={180} title="Handles the sites with no API" line="Portals and dashboards with no API. Watch it work, and take over any time." image="/v7/panel-desk.jpg" pos="60% 60%">
          <Sticker className="w-[270px] p-0"><div className="border-b border-hair px-3 py-2 text-[12px] text-ink-3">billing.yourmobile.com</div>
            {["March invoice", "April invoice"].map((t) => <div key={t} className="flex justify-between px-3 py-2 text-[13px]">{t}<b className="flex items-center gap-1 text-teal"><Check size={13} strokeWidth={3} />Saved</b></div>)}</Sticker>
        </Card>
        <Card delay={240} title="What’s the internet arguing about today?" line="Ask what people are saying about anything. Perry reads the internet and groups it into stories." image="/v7/panel-sky.jpg" pos="30% 40%">
          <Sticker className="w-[260px]"><b>Labs pause junior hiring</b><p className="mt-1 flex items-center gap-1.5 text-[12.5px] text-ink-3"><Logo icon={siYcombinator} size={12} /><Logo icon={siReddit} size={12} />148 posts · last 24 hours</p></Sticker>
        </Card>
        <Card delay={120} title="Your 8am brief, every weekday" line="“Every weekday at 8, brief me.” Reminders stay until they're done." image="/v7/panel-paper.jpg" pos="40% 40%">
          <div className="relative h-[150px] w-[200px]"><Obj i={5} width={150} className="absolute left-6 top-0 rotate-[-6deg]" /><Sticker className="absolute -right-6 bottom-2 rounded-full py-2 font-semibold">Morning brief · 08:00</Sticker></div>
        </Card>
        <Card delay={180} title="Dictate the draft, then edit out loud" line="Riff: dictate a document, then ask for edits out loud." image="/v7/panel-dusk.jpg" pos="60% 70%">
          <Sticker className="w-[250px]"><p className="serif text-[20px]">Three days in Lisbon</p><p className="mt-1 text-[12.5px] text-ink-3">🎙 “make day two more relaxed”</p></Sticker>
        </Card>
        <Card delay={240} title="Bring your own Claude, Codex or Gemini" line="Claude Code, Codex, Cursor, Gemini and 11 more. No new subscription." image="/v7/hero-wash.jpg" pos="70% 50%">
          <div className="flex gap-2"><Sticker className="flex items-center gap-2 rounded-full py-2 font-medium"><Logo icon={siClaude} />Claude Code</Sticker><Sticker className="rounded-full py-2 font-medium">Codex</Sticker></div>
        </Card>
      </div>
    </Seen>
  );
}

/* ───────── privacy ───────── */
export function Privacy() {
  return (
    <Seen as="section" id="privacy" aria-labelledby="privacy-title" className="px-5 py-28 text-center">
      <div className="rise relative mx-auto h-[150px] w-[170px]"><Obj i={3} width={140} className="absolute left-3 top-0 rotate-[-6deg]" /></div>
      <h2 id="privacy-title" className="serif mt-4 text-[44px] md:text-[60px]"><span className="rise block" style={d(60)}>No Perry servers.</span><i className="rise block" style={d(120)}>Your files stay on your disk.</i></h2>
      <p className="rise mx-auto mt-5 max-w-[620px] text-[18px] leading-relaxed text-ink-3" style={d(180)}>Your chats, memory and files live in one folder on your computer. You choose the model that handles your requests. Each chat’s access settings control when Perry asks for approval before acting on your behalf.</p>
      <p className="rise mx-auto mt-4 max-w-[620px] text-[16px] leading-relaxed text-ink-3" style={d(210)}>Perry shares usage diagnostics with PostHog by default. Turn them off in Settings → Privacy in each browser. To skip the separate install and setup counts, set <code className="break-all">PERRY_TELEMETRY_DISABLED=1</code> in your environment before installing.</p>
      <div className="rise mt-8 flex flex-wrap justify-center gap-2.5" style={d(240)}>
        {["Open source, MIT", "Per-chat permissions", "Usage stats you can turn off"].map((t) => <span key={t} className="rounded-full bg-white px-4 py-2 text-[14px] font-medium shadow-[0_0_0_1px_var(--color-hair)]">{t}</span>)}
      </div>
    </Seen>
  );
}

/* ───────── the close (Poke's footer, with Perry) ───────── */
const INSTALL = "curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh";
function CopyInstall() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button type="button" data-copy="install" aria-label="Copy installer" onClick={async () => {
      let ok = true;
      try { await navigator.clipboard.writeText(INSTALL); } catch { ok = false; }
      trackEvent("Copy command", { command: "install", os: "unix", copied: ok });
      setCopied(ok); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1800);
    }} className="press inline-flex items-center gap-2 rounded-full bg-white/70 px-4 py-2 font-mono text-[13px] text-ink-2 shadow-[0_0_0_1px_var(--color-hair)] backdrop-blur hover:bg-white">
      <span className="max-w-[46vw] truncate">curl -fsSL …/install.sh | sh</span>
      <span key={String(copied)} className="swap flex items-center gap-1 font-sans font-semibold text-ink">{copied ? <><Check size={14} strokeWidth={3} />Copied</> : <><Copy size={13} />Copy</>}</span>
    </button>
  );
}

export function Close() {
  return (
    <Seen as="section" id="install" aria-labelledby="install-title" className="relative overflow-hidden">
      <Image src="/v7/hero-wash.jpg" alt="" fill sizes="100vw" className="object-cover" style={{ objectPosition: "50% 80%" }} />
      <div aria-hidden className="absolute inset-0 bg-[linear-gradient(var(--color-paper),rgb(246_243_236/0.15)_42%,rgb(246_243_236/0))]" />
      <div className="relative px-5 pt-28 text-center md:pt-32">
        <h2 id="install-title" className="rise serif text-[48px] md:text-[72px]">Give your computer something to do.</h2>
        <div className="rise mt-8" style={d(100)}><Downloads from="close" /></div>
        <div className="rise mt-5" style={d(160)}><p className="mb-2 text-[13px] text-ink-3">or, in a terminal</p><CopyInstall /></div>
      </div>
      <div className="relative mt-10 h-[clamp(220px,30vw,400px)]">
        <p aria-hidden className="wordmark absolute inset-x-0 bottom-[-0.18em] text-center text-[34vw] text-ink/[0.1] md:text-[min(400px,30vw)]">Perry</p>
        <div className="rise absolute bottom-[34%] left-1/2 ml-[clamp(60px,12vw,200px)] w-[clamp(120px,16vw,220px)]" style={d(220, { "--y": "40px" })}><PerryPic width={220} className="w-full" /></div>
      </div>
    </Seen>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-hair">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-6 px-5 py-9 text-[14.5px] text-ink-3 md:flex-row md:items-center md:justify-between md:px-10">
        <div className="wordmark flex items-center gap-2.5 text-[20px] text-ink"><AppLogo size={28} />Perry<span className="font-sans text-[14px] font-normal tracking-normal text-ink-3">· MIT licensed</span></div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-7 gap-y-2">
          <a href="#features" className="hover:text-ink">Features</a><a href="#privacy" className="hover:text-ink">Privacy</a>
          <TrackLink href={INSTALL_GUIDE} event="GitHub click" data={{ link: "install_guide" }} className="hover:text-ink">Install guide</TrackLink>
          <TrackLink href={REPO} event="GitHub click" data={{ link: "repo" }} className="flex items-center gap-1.5 hover:text-ink"><Logo icon={siGithub} size={14} color="currentColor" />GitHub</TrackLink>
        </nav>
      </div>
    </footer>
  );
}
