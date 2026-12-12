"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeftIcon, ChevronRightIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ActionButton, attempt, EmptyState, List, ListSkeleton, Page, RelativeTime, Section } from "../common";

const job = (p: { role?: string; company?: string }) => [p.role, p.company].filter(Boolean).join(" at ");
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

export function People() {
  const { dashboardKey: key } = useSession();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(50);
  const data = useQuery(api.people.list, { key, search, limit });
  const setLearning = useMutation(api.people.setLearning);
  return <Page title="People" description={data?.learning === false ? "Learning is paused. Your saved people stay here." : "Perry learns from your meetings, calendar, mail and chats."}
    actions={data && <ActionButton variant="outline" action={() => setLearning({ key, learning: !data.learning })}>
      {data.learning ? "Pause learning" : "Resume learning"}
    </ActionButton>}>
    <Input type="search" aria-label="Search people" placeholder="Search by name, company or email" value={search}
      onChange={e => { setSearch(e.target.value); setLimit(50); }} />
    <div className="mt-4">
      {!data ? <ListSkeleton /> : !data.rows.length ?
        <EmptyState title={search ? "No matches" : "No people yet"}>{search ? "Try another name or email." : "When Perry learns about someone, they’ll appear here."}</EmptyState> :
        <List>{data.rows.map(p => <li key={p.id}>
          <Link href={"/people/" + p.id} className="group flex items-center gap-3 py-3">
            <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-medium">
              {p.name.split(" ").slice(0, 2).map(word => word[0]).join("").toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium group-hover:underline">{p.name}</p>
              <p className="truncate text-sm text-muted-foreground">{job(p) || p.emails[0]}</p>
            </div>
            {!!p.last && <RelativeTime at={p.last} className="text-xs text-muted-foreground" />}
            <ChevronRightIcon className="size-4 text-muted-foreground" />
          </Link>
        </li>)}</List>}
      {data?.more && limit < 500 && <Button variant="ghost" onClick={() => setLimit(limit + 50)}>Show more</Button>}
    </div>
  </Page>;
}

function Merge({ id, close }: { id: Id<"contacts">; close: () => void }) {
  const { dashboardKey: key } = useSession();
  const [search, setSearch] = useState("");
  const data = useQuery(api.people.list, { key, search, limit: 20 });
  const link = useMutation(api.people.link);
  const rows = data?.rows.filter(p => p.id !== id);
  return <>
    <Input type="search" aria-label="Find someone" placeholder="Name or email" value={search} onChange={e => setSearch(e.target.value)} />
    <List className="max-h-64 overflow-y-auto">
      {rows?.map(p => <li key={p.id} className="flex items-center gap-2 py-2">
        <div className="min-w-0 flex-1"><p className="truncate">{p.name}</p><p className="truncate text-sm text-muted-foreground">{p.emails[0] || job(p)}</p></div>
        <ActionButton size="sm" variant="outline" action={async () => { await link({ key, id, other: p.id, split: false }); close(); }}>Merge</ActionButton>
      </li>)}
    </List>
    {rows?.length === 0 && <p>No other people found.</p>}
  </>;
}

export function Person() {
  const { dashboardKey: key } = useSession();
  const id = useParams<{ id: string }>()?.id ?? "";
  const router = useRouter();
  const p = useQuery(api.people.get, { key, id });
  const edit = useMutation(api.people.edit);
  const link = useMutation(api.people.link);
  const forget = useMutation(api.people.forget);
  const [dialog, setDialog] = useState<"edit" | "merge" | null>(null);
  const back = <Link className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" href="/people"><ArrowLeftIcon className="size-4" /> People</Link>;
  if (!p) return <Page title="People">{p === undefined ? <ListSkeleton /> : <EmptyState title="This person is no longer here" action={back} />}</Page>;
  const fields = { name: p.name, aliases: p.aliases.join(", "), role: p.role, company: p.company, birthday: p.birthday };
  return <Page title={p.name} description={job(p)} actions={<>
    <Button variant="outline" onClick={() => setDialog("edit")}><PencilIcon /> Edit</Button>
    <Button variant="outline" onClick={() => setDialog("merge")}>Merge</Button>
  </>}>
    {back}
    <div className="mt-5 space-y-1 text-sm [overflow-wrap:anywhere]">
      {p.emails.map(email => <p key={email}>{email}</p>)}
      {!!p.aliases.length && <p>Also known as {p.aliases.join(", ")}</p>}
      {p.birthday && <p>Birthday · {p.birthday}</p>}
      <p className="text-muted-foreground">{p.last ? <>Last in touch {date(p.last)} · {p.count} recorded {p.count === 1 ? "interaction" : "interactions"}</> : "No conversations recorded"}</p>
    </div>
    {p.promises.length > 0 && <Section title="Promises">
      <List>{p.promises.map((a, i) => <li className="flex gap-3 py-2 text-sm" key={i}>
        <span className="w-20 shrink-0 text-muted-foreground">{a.mine ? "You" : "Them"}</span>
        <Link className="flex-1 hover:underline" href={"/meetings/" + a.meeting}>{a.text}</Link>
        {a.done && <span className="text-muted-foreground">Closed</span>}
      </li>)}</List>
    </Section>}
    {p.threads.length > 0 && <Section title="Open threads" description="Recent emails where they wrote last.">
      <List>{p.threads.map((thread, i) => <li key={i} className="flex justify-between gap-4 py-2 text-sm"><span>{thread.subject}</span><span className="shrink-0 text-muted-foreground">{date(thread.at)}</span></li>)}</List>
    </Section>}
    {!!p.meetings.length && <Section title="Meetings together">
      <List>{p.meetings.map(m => <li key={m.id}>
        <Link className="flex items-start justify-between gap-4 py-2 text-sm hover:underline" href={"/meetings/" + m.id}>
          <div>{m.title}{m.topic !== m.title && <p className="text-muted-foreground">{m.topic}</p>}</div>
          <span className="shrink-0 text-muted-foreground">{date(m.at)}</span>
        </Link>
      </li>)}</List>
    </Section>}
    {p.identities.length > 1 && <Section title="Linked identities">
      <List>{p.identities.slice(1).map(item => <li className="flex items-center justify-between gap-2 py-2 text-sm" key={item.id}>
        <span>{[item.name, item.email, item.company].filter(Boolean).join(" · ")}</span>
        <ActionButton variant="outline" size="sm" action={() => link({ key, id: p.id, other: item.id, split: true })}>Split</ActionButton>
      </li>)}</List>
    </Section>}
    <ActionButton className="mt-10" variant="destructive" confirm={{ title: "Forget " + p.name + "?", label: "Forget",
      body: "Perry will delete this profile and stop learning these identities. The original meetings, mail and chats stay where they are." }}
      action={async () => { await forget({ key, id: p.id }); router.replace("/people"); }}>Forget this person</ActionButton>
    <Dialog open={!!dialog} onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{dialog === "edit" ? "Edit person" : "Merge with " + p.name}</DialogTitle>
          <DialogDescription>{dialog === "edit" ? "Separate aliases with commas." : "Combine their history. You can split them again here."}</DialogDescription>
        </DialogHeader>
        {dialog === "merge" ? <Merge id={p.id} close={() => setDialog(null)} /> :
          <form key={JSON.stringify(fields)} className="grid gap-3" onSubmit={async event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const value = (field: string) => String(data.get(field) ?? "");
            if (await attempt(() => edit({ key, id: p.id, name: value("name"), aliases: value("aliases"), role: value("role"), company: value("company"), birthday: value("birthday") }))) setDialog(null);
          }}>
            {Object.entries(fields).map(([name, value]) => <label key={name} className="grid gap-1 text-sm capitalize">{name}
              <Input className="normal-case" name={name} defaultValue={value} required={name === "name"} maxLength={name === "aliases" ? 500 : 120} />
            </label>)}
            <Button type="submit" className="mt-2 justify-self-end">Save</Button>
          </form>}
      </DialogContent>
    </Dialog>
  </Page>;
}
