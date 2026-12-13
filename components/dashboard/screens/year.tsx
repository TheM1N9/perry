"use client";

import Link from "next/link";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { EmptyState, ListSkeleton, Page, Section } from "../common";
import { recapStats, ShareRecap } from "../share-recap";

type Story = FunctionReturnType<typeof api.recap.year>;
const number = (n: number, one: string, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function Highlight({ item }: { item: Story["months"][number] }) {
  const { counts: c, meeting, todo, routine } = item;
  const month = new Date(2000, item.month - 1, 1).toLocaleDateString(undefined, { month: "long" });
  const memory = item.promise ? `You followed through on “${item.promise}”`
    : meeting ? `Notes from “${meeting}”`
    : todo ? `You finished “${todo}”`
    : routine ? `Perry ran “${routine}”`
    : item.days === 1 ? "A day to catch up" : `We talked on ${number(item.days, "day")}`;
  const details = [
    c.replies && number(c.replies, "reply", "replies"), c.jobs && number(c.jobs, "job run"),
    c.meetings && number(c.meetings, "meeting"), c.todos && number(c.todos, "to-do cleared", "to-dos cleared"),
    c.promises && number(c.promises, "promise kept", "promises kept"),
  ].filter(Boolean);
  return <li className="grid gap-1 py-4 sm:grid-cols-[7rem_1fr]">
    <h3 className="font-medium">{month}</h3>
    <div className="min-w-0">
      <p className="text-pretty [overflow-wrap:anywhere]">{memory}</p>
      <p className="mt-1 text-sm text-muted-foreground">{details.join(" · ")}</p>
    </div>
  </li>;
}

function StoryBody({ story }: { story: Story }) {
  const { days, counts, people, months, routines } = story;
  if (!days && !people.length) return <EmptyState mascot title="A fresh page">
    Your conversations, meetings and finished to-dos will tell the story here.
  </EmptyState>;
  const stats = recapStats(counts).filter(([n]) => n > 0);
  return <>
    <div className="flex min-h-48 items-center justify-between overflow-hidden rounded-2xl bg-white/30 bg-blend-screen bg-[url('/onboarding/meadow.webp')] bg-cover bg-center px-5 dark:bg-slate-900/55 dark:bg-blend-multiply dark:bg-[url('/onboarding/dusk.webp')] sm:px-8">
      <div className="min-w-0 text-slate-900 dark:text-white">
        <p className="text-sm font-medium tracking-wide">{story.year}</p>
        <h2 className="mt-2 font-serif text-3xl text-balance sm:text-4xl">{days ? `${number(days, "day")} together` : "In good company"}</h2>
        <p className="mt-2 text-sm text-pretty">{counts.promises ? `You kept ${number(counts.promises, "promise")} from your meetings.` : "Thanks for letting me lend a hand."}</p>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- the same local still as the welcome page */}
      <img src="/onboarding/perry-cheer.webp" alt="" width={180} height={180} className="size-28 shrink-0 sm:size-44" />
    </div>
    {!!days && <dl className="mt-6 grid grid-cols-2 gap-5 sm:flex sm:flex-wrap sm:justify-between">
      {stats.map(([n, label]) => <div key={label} className="flex flex-col-reverse gap-1">
        <dt className="text-sm text-muted-foreground">{label}</dt>
        <dd className="text-2xl font-semibold tracking-tight tabular-nums">{n.toLocaleString()}</dd>
      </div>)}
    </dl>}
    {(people.length > 0 || routines.length > 0) && <div className="mt-9 grid gap-7 border-t pt-6 sm:grid-cols-2">
      {people.length > 0 && <section>
        <h2 className="font-semibold">People you worked with most</h2>
        <ul className="mt-4 space-y-3">{people.map(p => <li key={p.id}>
          <Link href={`/settings/people/${p.id}`} className="group flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted" aria-hidden>{p.name[0]?.toUpperCase()}</span>
            <div className="min-w-0 text-sm">
              <p className="truncate font-medium group-hover:underline">{p.name}</p>
              <p className="text-muted-foreground">{[p.meetings && number(p.meetings, "meeting"), p.messages && number(p.messages, "email")].filter(Boolean).join(" · ")}</p>
            </div>
          </Link>
        </li>)}</ul>
      </section>}
      {routines.length > 0 && <section>
        <h2 className="font-semibold">Favourite routines</h2>
        <ul className="mt-4 space-y-3">{routines.map((routine, i) => <li key={i} className="flex min-h-9 items-center justify-between gap-4 text-sm">
          <span className="truncate">{routine.name}</span><span className="shrink-0 text-muted-foreground">{number(routine.runs, "run")}</span>
        </li>)}</ul>
      </section>}
    </div>}
    {!!months.length && <Section title="Month by month">
      <ol className="divide-y border-t">{months.map(item => <Highlight key={item.month} item={item} />)}</ol>
    </Section>}
    <p className="mt-8 text-sm text-muted-foreground">Based on activity still saved in your Perry. Only you see the names and details here.</p>
  </>;
}

export function Year() {
  const client = useConvex();
  const { dashboardKey: key } = useSession();
  const [year, select] = useState<number>();
  const [story, setStory] = useState<Story>();
  const [error, setError] = useState<Error>();
  // One snapshot per visit or year change. A chat streaming elsewhere mustn't reread a year of activity.
  useEffect(() => {
    let current = true;
    client.query(api.recap.year, { key, year }).then(
      data => { if (current) setStory(data); },
      cause => { if (current) setError(cause); },
    );
    return () => { current = false; };
  }, [client, key, year]);
  if (error) throw error;
  const selected = year ?? story?.year;
  const ready = story?.year === selected;
  return <Page title="A year with Perry" actions={story && selected !== undefined && <>
    <Button variant="ghost" size="icon" aria-label="Previous year" disabled={selected <= 2000} onClick={() => select(selected - 1)}><ChevronLeftIcon /></Button>
    <span className="text-sm tabular-nums">{selected}</span>
    <Button variant="ghost" size="icon" aria-label="Next year" disabled={selected >= story.current} onClick={() => select(selected + 1)}><ChevronRightIcon /></Button>
    {story.days > 0 && <div className={ready ? undefined : "invisible"}><ShareRecap key={story.year} counts={story.counts} year={story.year} /></div>}
  </>}>
    {ready && story ? <StoryBody story={story} /> : <ListSkeleton />}
  </Page>;
}
