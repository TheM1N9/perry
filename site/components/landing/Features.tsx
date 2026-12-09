"use client";

import { Check, Eye, FileVideo, Folder, Loader, MousePointer2 } from "lucide-react";
import Image from "next/image";
import type { ReactNode } from "react";
import { siGmail, siGooglemeet, siWhatsapp } from "simple-icons";
import { Seen } from "@/components/fx/Seen";
import { Chapter } from "./Chapter";
import { Clay, d, Face, Logo, Obj, Sticker, Win } from "./bits";

/** A real screen from the dashboard, in a window, zoomed to where the active note points. */
function Shot({ src, title, focus }: { src: string; title: string; focus: { x: number; y: number; s: number } }) {
  return (
    <Win title={title} className="absolute inset-x-[6%] top-[8%]">
      <div className="relative aspect-[16/10] overflow-hidden bg-white">
        <Image src={src} alt={`Perry's ${title} with demo content`} fill sizes="(max-width: 1024px) 90vw, 760px" className="object-cover object-left-top transition-[transform,transform-origin] duration-[900ms] ease-[var(--ease-in-out)]"
          style={{ transform: `scale(${focus.s})`, transformOrigin: `${focus.x}% ${focus.y}%` }} />
      </div>
    </Win>
  );
}

/** A card that swaps in when its note is active. */
function Show({ when, children, className = "" }: { when: boolean; children: ReactNode; className?: string }) {
  return when ? <div className={`swap absolute z-10 ${className}`}>{children}</div> : null;
}

/* ───────── 01 · all your computers ───────── */
function Computers({ a }: { a: number }) {
  return (
    <>
      <Win title="Perry · MacBook Pro" className="absolute left-[6%] top-[10%] w-[52%]">
        <div className="flex flex-col gap-2.5 p-4 text-[13.5px]">
          <p className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-black/[0.05] px-3 py-2">Render the launch video on my PC and send me the link</p>
          <div className="flex gap-2"><Face size={22} /><p className="rounded-2xl rounded-bl-md bg-white/70 px-3 py-2">Your PC has the GPU. Moving this chat there with the project files.</p></div>
          {a >= 1 ? <span className="swap self-start rounded-full bg-teal-soft px-3 py-1 text-[12.5px] font-semibold text-teal">Continued on Gaming PC →</span> : null}
        </div>
      </Win>
      <Show when={a === 1} className="left-[30%] top-[46%]">
        <Sticker className="w-[230px] shadow-[inset_0_0_0_1.5px_var(--color-teal),0_30px_60px_-20px_rgb(70_50_15/0.45)]">
          <p className="flex items-center gap-2 font-semibold"><Face size={18} />Moving to Gaming PC</p>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3"><FileVideo size={12} className="mr-1 inline" />launch-cut-v4.prproj<br /><Folder size={12} className="mr-1 inline" />footage/ · 1.2 GB</p>
        </Sticker>
      </Show>
      <Win title="Perry · Gaming PC" className="absolute bottom-[9%] right-[6%] w-[52%] transition-[opacity,transform] duration-500" style={{ opacity: a >= 1 ? 1 : 0.55, transform: a >= 1 ? "none" : "translateY(8px)" }}>
        <div className="p-4 text-[13.5px]">
          <div className="flex items-center justify-between font-semibold">
            <span className="flex items-center gap-1.5">{a === 2 ? <Check size={14} className="text-teal" strokeWidth={3} /> : <Loader size={14} className={a === 1 ? "animate-spin text-teal" : "text-ink-3"} />}{a === 2 ? "launch.mp4 · 2.1 GB" : "Rendering launch.mp4"}</span>
            <span className="font-mono text-[12px] text-ink-3">{a === 2 ? "2,400" : a === 1 ? "1,840" : "0"} / 2,400</span>
          </div>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-black/[0.07]"><div className="h-full rounded-full bg-teal transition-[width] duration-[1200ms] ease-[var(--ease-out)]" style={{ width: a === 2 ? "100%" : a === 1 ? "77%" : "2%" }} /></div>
          <p className="mt-2 text-[12px] text-ink-3">{a === 2 ? "Done in 4 min · link sent to your phone" : a === 1 ? "GPU 97% · about a minute left" : "Waiting for the chat"}</p>
        </div>
      </Win>
      <Show when={a === 2} className="right-[8%] top-[8%]">
        <Sticker className="flex w-[250px] gap-2.5"><span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[#25d366]"><Logo icon={siWhatsapp} size={20} color="#fff" /></span>
          <span><b>Perry</b><br /><span className="text-ink-2">Your launch video is ready. Tap to watch.</span></span></Sticker>
      </Show>
    </>
  );
}

/* ───────── 02 · the Pet ───────── */
function Pet({ a }: { a: number }) {
  return (
    <>
      <Win dark title="zsh — perry-shop" className="absolute left-[6%] top-[9%] w-[58%]">
        <div className="p-4 font-mono text-[12.5px] leading-[1.8]">
          <p><span className="text-[#8bd5a0]">~/perry-shop</span> $ pnpm build</p>
          {a < 2 ? <><p className="text-[#ff8a75]">✖ TypeError: Cannot read properties of undefined</p><p className="text-white/40">    at Cart (src/Cart.tsx:42:18)</p></>
            : <p className="swap text-[#8bd5a0]">✓ Compiled in 4.2s · Perry edited src/Cart.tsx</p>}
        </div>
      </Win>
      {a === 1 ? <div aria-hidden className="swap absolute left-[5.4%] top-[8%] z-10 h-[30%] w-[59.2%] rounded-[18px] shadow-[0_0_0_2.5px_var(--color-teal),0_0_40px_rgb(27_156_144/0.35)]"><span className="absolute -top-7 left-0 flex items-center gap-1.5 rounded-full bg-teal px-2.5 py-0.5 text-[11.5px] font-semibold text-white"><Eye size={12} />Perry is looking</span></div> : null}
      <Show when={a === 0} className="bottom-[10%] left-[8%]">
        <Sticker className="flex items-center gap-2.5 rounded-full py-2 pl-2 pr-4"><kbd className="rounded-md bg-ink px-2 py-0.5 font-sans text-[12.5px] font-bold text-white">hold ⌥</kbd><span className="text-ink-2">“what&apos;s wrong with this?”</span></Sticker>
      </Show>
      <Show when={a >= 1} className="right-[30%] top-[44%]">
        <Sticker className="w-[250px] rounded-br-md">{a === 1 ? "Line 42 maps over items before they’ve loaded. Want me to fix it?" : "Fixed. The build passes now."}
          {a === 1 ? <div className="mt-2 flex gap-1.5 text-[12.5px] font-semibold"><span className="rounded-lg bg-ink px-3 py-1 text-white">Fix it</span><span className="rounded-lg bg-black/[0.06] px-2.5 py-1">Not now</span></div> : null}
        </Sticker>
      </Show>
    </>
  );
}

/* ───────── 03 · meetings (real screen) ───────── */
function Meetings({ a }: { a: number }) {
  const focus = [{ x: 0, y: 0, s: 1 }, { x: 0, y: 0, s: 1 }, { x: 40, y: 0, s: 1.45 }][a];
  return (
    <>
      <Shot src="/v7/shot-meeting.png" title="Meetings · Launch sync" focus={focus} />
      <Show when={a === 0} className="bottom-[7%] right-[7%]">
        <div className="flex items-end gap-2"><Sticker className="mb-14 w-[220px] rounded-br-md"><b>You&apos;re in a call. Take notes?</b><p className="flex items-center gap-1.5 text-[12.5px] text-ink-3"><Logo icon={siGooglemeet} size={12} />Launch sync</p>
          <div className="mt-2 flex gap-1.5 text-[12.5px] font-semibold"><span className="rounded-lg bg-ink px-3 py-1 text-white">Take notes</span><span className="rounded-lg bg-black/[0.06] px-2.5 py-1">Not now</span></div></Sticker>
          <Clay width={110} className="w-[110px]" /></div>
      </Show>
      <Show when={a === 1} className="bottom-[7%] left-[9%] right-[9%]">
        <Sticker className="px-4 py-3.5">
          <p className="flex items-center gap-2 text-[12px] font-semibold text-[#c4221a]"><span className="size-2 animate-pulse rounded-full bg-[#e5484d]" />Transcribing on this computer · 12:04</p>
          {[["Dana", "#b25e00", "Can we move the launch to the 14th?"], ["You", "#2f6fb5", "Only if QA signs off on Monday."], ["Sam", "#7a4fc4", "I'll own the QA plan."]].map(([w, c, t], i) => (
            <p key={t} className="swap mt-1.5 text-[13.5px]" style={{ animationDelay: `${i * 350}ms` }}><b style={{ color: c }}>{w}</b> {t}</p>))}
        </Sticker>
      </Show>
    </>
  );
}

/* ───────── 04 · Brain (real screen) ───────── */
function Brain({ a }: { a: number }) {
  const focus = [{ x: 0, y: 0, s: 1 }, { x: 60, y: 60, s: 1.6 }, { x: 60, y: 60, s: 1.6 }][a];
  return (
    <>
      <Shot src="/v7/shot-brain.png" title="Brain" focus={focus} />
      <Show when={a === 2} className="bottom-[7%] right-[7%]">
        <Sticker className="w-[260px] px-4 py-3.5">
          <p className="text-[11px] font-bold tracking-wide text-ink-3">THINGS TO REMEMBER</p>
          <p className="serif mt-1 text-[22px]">Flight preferences</p>
          <p className="mt-2 text-[13.5px]">Aisle seat, near the front.</p><p className="text-[12px] text-ink-3">From chat · just now</p>
          <p className="mt-2 text-[13.5px]">Usually flies TAP to Lisbon.</p><p className="flex items-center gap-1 text-[12px] text-ink-3"><Logo icon={siGmail} size={11} />From Gmail · Nov 18</p>
        </Sticker>
      </Show>
      <Show when={a === 1} className="bottom-[8%] left-[8%]">
        <Sticker className="rounded-full px-4 py-2 text-[13.5px]"><span className="text-ink-3">You:</span> <b>remember I like aisle seats</b></Sticker>
      </Show>
    </>
  );
}

/* ───────── 05 · Board (real screen) ───────── */
function Board({ a }: { a: number }) {
  const focus = [{ x: 0, y: 0, s: 1.35 }, { x: 0, y: 0, s: 1.8 }, { x: 72, y: 0, s: 1.6 }][a];
  return (
    <>
      <Shot src="/v7/shot-board.png" title="Board" focus={focus} />
      <Show when={a === 1} className="bottom-[7%] right-[7%]">
        <Sticker className="w-[270px] px-4 py-3.5">
          <p className="flex items-center gap-2 text-[12.5px] font-semibold"><Logo icon={siWhatsapp} size={14} />Perry<span className="ml-auto font-normal text-ink-3">now</span></p>
          <p className="mt-1">Dana needs the venue by Friday. Send my reply?</p>
          <div className="relative mt-2.5 flex gap-1.5 text-[12.5px] font-semibold"><span className="rounded-lg bg-teal px-3.5 py-1 text-white">Yes</span><span className="rounded-lg bg-black/[0.06] px-2.5 py-1">No</span><span className="rounded-lg bg-black/[0.06] px-2.5 py-1">Reply</span>
            <MousePointer2 aria-hidden size={20} fill="#fff" stroke="#1b1a17" className="absolute left-7 top-3" /></div>
        </Sticker>
      </Show>
      <Show when={a === 2} className="bottom-[7%] left-[7%]">
        <Sticker className="flex items-center gap-2 rounded-full px-4 py-2 text-[13.5px] font-semibold"><Check size={15} className="text-teal" strokeWidth={3} />Sent. Dana replied: “See you on the 14th.”</Sticker>
      </Show>
    </>
  );
}

export function Features() {
  return (
    <div id="features">
      <Seen className="px-5 pb-6 pt-28 text-center md:pt-36">
        <h2 className="serif text-[48px] md:text-[72px]"><span className="rise block">Not a chat window.</span><i className="rise block" style={d(80)}>A second pair of hands.</i></h2>
        <p className="rise mt-5 text-[18px] text-ink-3" style={d(160)}>Perry works on your computer, with your files, apps and accounts.</p>
      </Seen>
      <Chapter id="computers" label="All your computers" backdrop="/v7/panel-sky.jpg" title={<>Start on your Mac.<br /><i>Finish on your PC.</i></>}
        notes={[{ title: "Ask on any of them", line: "Pair your computers once. Each runs all of Perry, synced both ways." },
          { title: "Say “do this on my PC”", line: "The chat moves to the computer that has what the job needs, files and all." },
          { title: "Get the result anywhere", line: "When it's done, the link lands on your phone." }]}
        peek={<Obj i={2} width={170} className="absolute -bottom-10 -left-10 rotate-[-8deg]" />}>
        {(a) => <Computers a={a} />}
      </Chapter>
      <Chapter id="pet" flip label="A Pet on your desktop" backdrop="/v7/panel-desk.jpg" title={<>He sits in the corner<br /><i>of your screen.</i></>}
        notes={[{ title: "Talk to him", line: "Hold a key and speak. Your voice is transcribed on your computer." },
          { title: "Show him what you're stuck on", line: "He looks at the window and tells you what he sees." },
          { title: "Let him fix it", line: "Say yes and he does it, right there." }]}
        peek={<Clay src="/v7/perry-fedora-laptop.png" width={280} className="pointer-events-none absolute -bottom-12 -right-10 w-[clamp(170px,26%,280px)]" />}>
        {(a) => <Pet a={a} />}
      </Chapter>
      <Chapter id="meetings" label="Meeting notes" backdrop="/v7/panel-meadow.jpg" title={<>Your calls,<br /><i>written down.</i></>}
        notes={[{ title: "It notices the call", line: "When your mic is in use, the Pet offers to take notes. You decide." },
          { title: "It transcribes on your computer", line: "Nothing is sent anywhere to be transcribed." },
          { title: "It writes it up", line: "A summary and who's doing what, before you've closed the tab." }]}
        peek={<Obj i={4} width={150} className="absolute -right-8 -top-12 rotate-[10deg]" />}>
        {(a) => <Meetings a={a} />}
      </Chapter>
      <Chapter id="brain" flip label="A memory you can see" backdrop="/v7/panel-dusk.jpg" title={<>It remembers.<br /><i>You can look.</i></>}
        notes={[{ title: "Everything becomes a page", line: "Tell Perry something once and it keeps it, in a page you can read." },
          { title: "Linked to what it's about", line: "People, projects and days, on one map you can explore." },
          { title: "Yours to edit", line: "Open any page, fix it, or take it out." }]}>
        {(a) => <Brain a={a} />}
      </Chapter>
      <Chapter id="board" label="Starts the work itself" backdrop="/v7/panel-paper.jpg" title={<>Hand it the work.<br /><i>Keep the yes.</i></>}
        notes={[{ title: "It finds what needs doing", line: "In your email and calendar, and gets it ready." },
          { title: "Nothing leaves without your yes", line: "Sending, publishing, deleting and spending always ask first, even on WhatsApp." },
          { title: "Then it's done", line: "Every step is on the card. Accept it, or ask for changes." }]}
        peek={<Obj i={6} width={140} className="absolute -left-10 -top-12 rotate-[-8deg]" />}>
        {(a) => <Board a={a} />}
      </Chapter>
    </div>
  );
}
