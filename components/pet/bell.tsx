"use client";

import { BellIcon, ChevronRightIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import type { OpenNotice } from "@/convex/notices";
import { NOTICE_HEADING } from "@/lib/notice-actions";
import { ago } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PetNeedsYou } from "./needs-you";
import type { CalendarMeeting } from "./notes-page";

/**
 * What needs you, as one short list behind the header's bell: approvals and questions (as the old Needs you tab
 * had them), Perry's own notices with their buttons, the meeting about to start, and notes that were just written.
 * Each item does its one thing where it is.
 */
export type BellMeeting = CalendarMeeting & { attendees?: string[] };

export function PetBell({ count, now, brief, ready, notices, onChat, open, onTakeNotes, onNotNow, onOpenReady, onNotice, onChoice, onDismissNotice, shown, onShown }: {
  /** Everything waiting, for the badge. */
  count: number;
  now: number;
  /** The meeting about to start (or just started), with a way to take its notes. */
  brief?: BellMeeting;
  ready?: { id: string; title: string };
  notices: OpenNotice[];
  onChat: (id: Id<"conversations"> | null, draft?: string) => void;
  open: (path: string) => void;
  onTakeNotes: (meeting: BellMeeting) => void;
  onNotNow: (meeting: BellMeeting) => void;
  onOpenReady: (id: string) => void;
  onNotice: (notice: OpenNotice, action: OpenNotice["actions"][number]) => void;
  onChoice: (notice: OpenNotice) => void;
  onDismissNotice: (notice: OpenNotice) => void;
  /** Whether the list is open, and a change of it: the pet closes it for Esc and for the notes page. */
  shown: boolean;
  onShown: (shown: boolean) => void;
}) {
  // Under the whole header, at its right edge, rather than under the bell, which moves as the buttons beside it come and go.
  const bell = useRef<HTMLButtonElement | null>(null);
  const headerOf = () => bell.current?.closest("header") ?? null;
  const extra = (brief ? 1 : 0) + (ready ? 1 : 0) + notices.length;
  const items: ReactNode = extra > 0 ? (
    <div className="divide-y [&>*]:px-1.5 [&>*]:py-2.5">
      {brief && (
        <section aria-label="Meeting about to start">
          <p className="text-2xs text-muted-foreground">{brief.title} · {brief.startsAt > now ? `in ${Math.max(1, Math.ceil((brief.startsAt - now) / 60_000))} min` : "now"}</p>
          <p className="mt-px text-sm font-semibold">Take notes for it?</p>
          {brief.attendees?.length ? <p className="mt-0.5 text-xs text-pretty text-muted-foreground">With {brief.attendees.slice(0, 4).join(", ")}.</p> : null}
          <div className="mt-2 flex gap-1.5">
            <Button size="sm" className="px-3" onClick={() => { onShown(false); onTakeNotes(brief); }}>Take notes</Button>
            <Button size="sm" variant="outline" className="px-3" onClick={() => onNotNow(brief)}>Not now</Button>
          </div>
        </section>
      )}
      {ready && (
        <button type="button" onClick={() => { onShown(false); onOpenReady(ready.id); }}
          className="flex w-full items-center gap-2 rounded-xl text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/40">
          <span className="min-w-0 flex-1"><span className="block text-2xs text-muted-foreground">Just now</span><b className="block text-sm font-semibold">{ready.title} notes are ready</b></span>
          <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
        </button>
      )}
      {notices.map((notice) => (
        <section key={notice.id} aria-label={notice.choice ? "Your rhythm" : NOTICE_HEADING[notice.kind]}>
          <p className="text-2xs text-muted-foreground">{notice.choice ? "Your rhythm" : NOTICE_HEADING[notice.kind]} · {ago(notice.at, now)}</p>
          <p className="mt-0.5 line-clamp-4 text-sm text-pretty">{notice.text}</p>
          <div className="mt-2 flex gap-1.5">
            {notice.choice && <Button size="sm" onClick={() => onChoice(notice)}>{notice.choice}</Button>}
            {notice.offer && <Button size="sm" onClick={() => { onShown(false); open("/chat"); }}>Review</Button>}
            {notice.actions.map((action, index) => (
              <Button key={action.label} size="sm" variant={index === 0 ? "default" : "outline"} className="px-3" onClick={() => { onShown(false); onNotice(notice, action); }}>{action.label}</Button>
            ))}
            <Button size="sm" variant="ghost" className="px-3 font-normal text-muted-foreground" onClick={() => onDismissNotice(notice)}>Dismiss</Button>
          </div>
        </section>
      ))}
    </div>
  ) : null;
  return (
    <Popover open={shown} onOpenChange={onShown}>
      <PopoverTrigger ref={bell} render={<Button variant="ghost" size="icon" className="relative text-muted-foreground" title="Needs you" aria-label={count ? `Needs you, ${count} waiting` : "Needs you"} />}>
        <BellIcon aria-hidden />
        {count > 0 && <span aria-hidden className="pointer-events-none absolute top-px -right-px grid h-[15px] min-w-[15px] place-items-center rounded-full bg-warning px-1 text-[10px] leading-none font-bold text-background nums">{count}</span>}
      </PopoverTrigger>
      <PopoverContent data-solid anchor={headerOf} align="end" alignOffset={10} side="bottom" sideOffset={-2} aria-label="Needs you" className="max-h-[min(420px,var(--available-height))] w-[min(320px,calc(100vw-2rem))] gap-0 overflow-hidden rounded-2xl p-1">
        {shown && <PetNeedsYou now={now} onChat={(id, draft) => { onShown(false); onChat(id, draft); }} open={(path) => { onShown(false); open(path); }} before={items} extra={extra} />}
      </PopoverContent>
    </Popover>
  );
}
