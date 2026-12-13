"use client";

import { useRouter } from "next/navigation";
import { ChevronRightIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useSession } from "@/lib/session";
import { errorText } from "@/lib/format";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { WarmLink } from "../warm-link";
import { PersonAvatar } from "../person-avatar";
import { ActionButton, attempt, List, ListSkeleton, RelativeTime, Section } from "../common";

const LIST = "/settings/people";
const job = (p: { role?: string; company?: string }) => [p.role, p.company].filter(Boolean).join(" at ");
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const count = (n: number, noun: string) => n ? `${n} ${noun}${n === 1 ? "" : "s"}` : "";
const ROW = "flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 outline-none transition-colors duration-150 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none";

/**
 * Settings → People, the people Perry has met through your meetings, calendar, mail and chats (convex/people.ts).
 * Newsletters, notifications and other automated senders are left out. `search` is the page's one search box.
 */
export function KnownPeople({ search }: { search: string }) {
  const { dashboardKey: key } = useSession();
  const [limit, setLimit] = useState(50);
  const data = useQuery(api.people.list, { key, search, limit });
  const setLearning = useMutation(api.people.setLearning);
  const learning = data?.learning !== false;
  return (
    <Section title="People you know" description={learning ? "From your meetings, calendar, mail and chats. Automated mail is left out." : "Learning is paused. The people saved here stay."}
      actions={<Switch aria-label="Learn about people" checked={learning} disabled={!data}
        onCheckedChange={(on) => void setLearning({ key, learning: on }).then(() => toast.success(on ? "Perry learns about people again." : "Perry stopped learning about people."), (cause) => toast.error(errorText(cause)))} />}>
      {!data ? <ListSkeleton /> : !data.rows.length ? (
        <p className="py-3 text-sm text-muted-foreground">{search ? "Nobody matches." : "Nobody yet. People you meet and write to appear here."}</p>
      ) : (
        <List label="People you know" className="-mx-2 divide-y-0">
          {data.rows.map((p) => (
            <li key={p.id}>
              <WarmLink href={`${LIST}/${p.id}`} className={ROW}>
                <PersonAvatar avatar={{ seed: `person:${p.id}` }} />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate text-sm font-medium">{p.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{job(p) || p.emails[0]}</span>
                </span>
                {!!p.last && <RelativeTime at={p.last} className="nums shrink-0 text-xs text-muted-foreground" />}
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
              </WarmLink>
            </li>
          ))}
        </List>
      )}
      {data?.more && limit < 500 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setLimit(limit + 50)}>Show more</Button>}
    </Section>
  );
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
        <div className="min-w-0 flex-1"><p className="truncate text-sm">{p.name}</p><p className="truncate text-xs text-muted-foreground">{p.emails[0] || job(p)}</p></div>
        <ActionButton size="sm" variant="outline" action={async () => { await link({ key, id, other: p.id, split: false }); close(); }}>Merge</ActionButton>
      </li>)}
    </List>
    {rows?.length === 0 && <p className="text-sm text-muted-foreground">No one else matches.</p>}
  </>;
}

type Known = NonNullable<ReturnType<typeof useKnownPerson>>;
export const useKnownPerson = (id: string) => useQuery(api.people.get, { key: useSession().dashboardKey, id });

/** One person Perry learned about, inside Settings → People: who they are, what is open between you, and editing them. */
export function KnownPerson({ person: p }: { person: Known }) {
  const { dashboardKey: key } = useSession();
  const router = useRouter();
  const edit = useMutation(api.people.edit);
  const link = useMutation(api.people.link);
  const forget = useMutation(api.people.forget);
  const [dialog, setDialog] = useState<"edit" | "merge" | null>(null);
  const fields = { name: p.name, aliases: p.aliases.join(", "), role: p.role, company: p.company, birthday: p.birthday };
  return <>
    <header className="flex items-center gap-4">
      <PersonAvatar avatar={{ seed: `person:${p.id}` }} name={p.name} className="size-20" />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-lg font-semibold tracking-tight">{p.name}</h2>
        {(job(p) || p.emails[0]) && <p className="mt-0.5 truncate text-sm text-muted-foreground">{job(p) || p.emails[0]}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setDialog("edit")}><PencilIcon />Edit</Button>
          <Button variant="outline" size="sm" onClick={() => setDialog("merge")}>Merge</Button>
        </div>
      </div>
    </header>
    <div className="mt-6 mb-8 space-y-1 text-sm [overflow-wrap:anywhere]">
      {p.emails.map(email => <p key={email}>{email}</p>)}
      {!!p.aliases.length && <p>Also known as {p.aliases.join(", ")}</p>}
      {p.birthday && <p>Birthday · {p.birthday}</p>}
      <p className="text-muted-foreground">{p.last ? ["Last in touch " + date(p.last), count(p.meetings.length, "meeting"), count(p.count - p.meetings.length, "email")].filter(Boolean).join(" · ") : "No meetings or email yet"}</p>
    </div>
    {p.promises.length > 0 && <Section title="Promises">
      <List>{p.promises.map((a, i) => <li className="flex gap-3 py-2 text-sm" key={i}>
        <span className="w-12 shrink-0 text-muted-foreground">{a.mine ? "You" : "Them"}</span>
        <WarmLink className="flex-1 hover:underline" href={"/meetings/" + a.meeting}>{a.text}</WarmLink>
        {a.done && <span className="text-muted-foreground">Done</span>}
      </li>)}</List>
    </Section>}
    {p.threads.length > 0 && <Section title="Waiting on you" description="Recent emails where they wrote last.">
      <List>{p.threads.map((thread, i) => <li key={i} className="flex justify-between gap-4 py-2 text-sm"><span className="min-w-0">{thread.subject}</span><span className="shrink-0 text-muted-foreground">{date(thread.at)}</span></li>)}</List>
    </Section>}
    {!!p.meetings.length && <Section title="Meetings together">
      <List>{p.meetings.map(m => <li key={m.id}>
        <WarmLink className="flex items-start justify-between gap-4 py-2 text-sm hover:underline" href={"/meetings/" + m.id}>
          <div className="min-w-0">{m.title}{m.topic !== m.title && <p className="text-muted-foreground">{m.topic}</p>}</div>
          <span className="shrink-0 text-muted-foreground">{date(m.at)}</span>
        </WarmLink>
      </li>)}</List>
    </Section>}
    {p.identities.length > 1 && <Section title="Merged with">
      <List>{p.identities.slice(1).map(item => <li className="flex items-center justify-between gap-2 py-2 text-sm" key={item.id}>
        <span className="min-w-0 [overflow-wrap:anywhere]">{[item.name, item.email, item.company].filter(Boolean).join(" · ")}</span>
        <ActionButton variant="outline" size="sm" action={() => link({ key, id: p.id, other: item.id, split: true })}>Split</ActionButton>
      </li>)}</List>
    </Section>}
    <div className="mt-10">
      <ActionButton variant="outline" size="sm" className="text-destructive" confirm={{ title: "Forget " + p.name + "?", label: "Forget",
        body: "Perry deletes what he learned about them and stops learning it again. Your meetings, mail and chats stay as they are." }}
        action={async () => { await forget({ key, id: p.id }); router.replace(LIST); }}>Forget {p.name}</ActionButton>
    </div>
    <Dialog open={!!dialog} onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{dialog === "edit" ? "Edit " + p.name : "Merge into " + p.name}</DialogTitle>
          <DialogDescription>{dialog === "edit" ? "Separate other names with commas." : "For the same person under another name or address. You can split them again."}</DialogDescription>
        </DialogHeader>
        {dialog === "merge" ? <Merge id={p.id} close={() => setDialog(null)} /> :
          <form key={JSON.stringify(fields)} className="grid gap-3" onSubmit={async event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const value = (field: string) => String(data.get(field) ?? "");
            if (await attempt(() => edit({ key, id: p.id, name: value("name"), aliases: value("aliases"), role: value("role"), company: value("company"), birthday: value("birthday") }))) setDialog(null);
          }}>
            {([["name", "Name"], ["aliases", "Other names"], ["role", "Role"], ["company", "Company"], ["birthday", "Birthday"]] as const).map(([name, label]) => <label key={name} className="grid gap-1 text-sm">{label}
              <Input name={name} defaultValue={fields[name]} required={name === "name"} maxLength={name === "aliases" ? 500 : 120} />
            </label>)}
            <Button type="submit" className="mt-2 justify-self-end">Save</Button>
          </form>}
      </DialogContent>
    </Dialog>
  </>;
}
