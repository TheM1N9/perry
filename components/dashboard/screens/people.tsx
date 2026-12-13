"use client";

import { WarmLink } from "../warm-link";
import { useParams, useRouter } from "next/navigation";
import { useDeferredValue, useRef, useState, type MouseEvent } from "react";
import { ChevronLeftIcon, ChevronRightIcon, ImageUpIcon, PencilIcon, RotateCcwIcon, SearchIcon, ShuffleIcon } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PersonRow, PersonView } from "@/convex/contacts";
import { noteHref } from "@/convex/lib/notes";
import { ago, errorText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { SaveStatus, useAutosave, type AutosaveSave } from "../autosave";
import { ActionButton, APPS, ChannelIcon, EmptyState, List, ListSkeleton, Section, SettingRow, StatusBadge } from "../common";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { KnownPeople, KnownPerson, useKnownPerson } from "./people-directory";
import { PersonAvatar } from "../person-avatar";

const PEOPLE_STATUS = { allowed: { label: "Talks with Perry", tone: "success" }, pending: { label: "Waiting for you", tone: "warning" }, blocked: { label: "Blocked", tone: "neutral" }, known: { label: "Not yet", tone: "neutral" } } as const;
const LIST = "/settings/people";

/** A person's one short line: how they are told apart. */
const handleOf = (person: Pick<PersonRow, "kind" | "handle" | "channel">) => person.kind === "group" ? "Group" : person.handle ?? APPS[person.channel];

/**
 * Settings → People, the one place for everyone Perry knows: who talks with him on WhatsApp and Telegram (allowed once,
 * by the owner, convex/contacts.ts), the people he learned from meetings, calendar and mail (people-directory.tsx), and
 * the Brain pages about anyone else. One search for all three; each person opens on their own page here.
 */
export function People() {
  const { dashboardKey } = useSession();
  const people = useQuery(api.contacts.listForDashboard, { key: dashboardKey });
  const told = useQuery(api.contacts.othersForDashboard, { key: dashboardKey });
  const now = useNow();
  const [query, setQuery] = useState("");
  const typed = useDeferredValue(query.trim());
  const needle = typed.toLocaleLowerCase();
  const matches = (text: string) => !needle || text.toLocaleLowerCase().includes(needle);
  const shown = people?.filter((person) => matches(`${person.name} ${person.handle ?? ""}`));
  const shownOthers = (told ?? []).filter((person) => matches(person.name));

  return (
    <>
      <div className="relative mb-6">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label="Search people" placeholder="Search by name, company, email or number" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-8" />
      </div>
      {people === undefined ? <ListSkeleton /> : shown && shown.length > 0 && (
        <Section title="On WhatsApp and Telegram" tip="People and groups who message Perry. You're asked before he first talks with anyone. What he learns in their chat stays in theirs.">
          <List label="On WhatsApp and Telegram" className="-mx-2 divide-y-0">
            {shown.map((person) => (
              <li key={person.id}>
                <WarmLink href={`${LIST}/${person.id}`} className={ROW}>
                  <PersonAvatar avatar={person.avatar} />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-sm font-medium">{person.name}</span>
                    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <ChannelIcon channel={person.channel} className="size-3" />
                      <span className="truncate">{handleOf(person)}</span>
                    </span>
                  </span>
                  {person.status === "allowed" ? <time dateTime={new Date(person.updatedAt).toISOString()} className="nums shrink-0 text-xs text-muted-foreground">{ago(person.updatedAt, now)}</time>
                    : <StatusBadge tone={PEOPLE_STATUS[person.status].tone}>{PEOPLE_STATUS[person.status].label}</StatusBadge>}
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
                </WarmLink>
              </li>
            ))}
          </List>
        </Section>
      )}
      <KnownPeople search={typed} />
      {shownOthers.length > 0 && <OtherPeople people={shownOthers} open={Boolean(needle)} />}
    </>
  );
}

/** Brain pages about people who are not on the lists above, folded: they are notes, opened in Brain. */
function OtherPeople({ people, open }: { people: Array<{ name: string; pageId: Id<"notes">; remembered: number }>; open: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <Section title="In your Brain" description="Pages about people you've told Perry about.">
      <Collapsible open={open || shown} onOpenChange={setShown}>
        <CollapsibleTrigger className="group flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
          <ChevronRightIcon aria-hidden className="size-4 transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none" />
          {open || shown ? "Hide" : `Show ${people.length} ${people.length === 1 ? "page" : "pages"}`}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <List label="In your Brain" className="-mx-2 divide-y-0">
            {people.map((person) => (
              <li key={person.pageId}>
                <WarmLink href={noteHref(person.pageId)} className={ROW}>
                  <PersonAvatar avatar={{ seed: `page:${person.pageId}` }} className="size-8" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{person.name}</span>
                  {person.remembered > 0 && <span className="nums shrink-0 text-xs text-muted-foreground">{person.remembered} remembered</span>}
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
                </WarmLink>
              </li>
            ))}
          </List>
        </CollapsibleContent>
      </Collapsible>
    </Section>
  );
}

const ROW = "flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 outline-none transition-colors duration-150 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none";

/**
 * Back to the list. Came from it, this is the browser's own back, so the list keeps its place and history no
 * extra step; opened any other way (a link, a reload), it goes to the list.
 */
function useBackToList() {
  const router = useRouter();
  return (event: MouseEvent) => {
    // A new tab or window, as asked for.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const navigation = (window as { navigation?: { currentEntry?: { index: number } | null; entries?: () => Array<{ url: string | null }> } }).navigation;
    const index = navigation?.currentEntry?.index ?? -1;
    const previous = index > 0 ? navigation?.entries?.()[index - 1]?.url : null;
    if (!previous) return;
    const url = new URL(previous);
    if (url.origin === window.location.origin && url.pathname === LIST) { event.preventDefault(); router.back(); }
  };
}

/** One person's own page, /settings/people/<id>. Someone on WhatsApp or Telegram: their picture, who they are, what Perry may share and remembers, and whether Perry talks with them. */
export function PersonScreen() {
  const { dashboardKey } = useSession();
  const { id } = useParams<{ id: string }>()!;
  const person = useQuery(api.contacts.personForDashboard, { key: dashboardKey, id });
  // Not someone on WhatsApp or Telegram: someone Perry learned about from meetings, calendar and mail.
  const known = useKnownPerson(id);
  const set = useMutation(api.contacts.setForDashboard);
  const answer = useMutation(api.contacts.answerForDashboard);
  const back = useBackToList();
  const say = (id: Id<"contacts">, approved: boolean) => async () => {
    if (!await answer({ key: dashboardKey, id, approved })) throw new Error("That was already answered.");
  };

  return (
    <div>
      <WarmLink href={LIST} onClick={back} aria-label="Back to People" className="-ml-2 mb-4 inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
        <ChevronLeftIcon aria-hidden className="size-4" />People
      </WarmLink>
      {person === undefined || (person === null && known === undefined) ? <PersonSkeleton /> : person === null && known ? <KnownPerson person={known} /> : person === null ? (
        <EmptyState title="Not here anymore" action={<Button variant="outline" size="sm" render={<WarmLink href={LIST} />}>All people</Button>} />
      ) : (
        <>
          <header className="flex items-center gap-4">
            <AvatarEditor person={person} />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-lg font-semibold tracking-tight">{person.name}</h2>
              <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                <ChannelIcon channel={person.channel} />
                <span className="truncate">{[APPS[person.channel], person.kind === "group" ? "Group" : person.handle].filter(Boolean).join(" · ")}</span>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {person.chatId && <Button variant="outline" size="sm" render={<WarmLink href={`/chat/${person.chatId}`} />}>Open chat</Button>}
                {person.pageId && <Button variant="outline" size="sm" render={<WarmLink href={noteHref(person.pageId)} />}>Brain page</Button>}
              </div>
            </div>
          </header>

          <Section title="May share" tip="All Perry knows of you in their chat. Nothing else of yours reaches it." className="mt-8 first-of-type:mt-8">
            <Brief key={person.id} id={person.id} name={person.name} brief={person.brief ?? ""} save={(brief, onWritten) => set({ key: dashboardKey, id: person.id, brief }, { onWritten })} />
          </Section>

          <Section title="Remembered">
            {person.memories.length ? <Remembered items={person.memories} /> : <p className="text-sm text-muted-foreground">Nothing yet.</p>}
          </Section>

          <Section title="Permission">
            <SettingRow className="py-0" label={PEOPLE_STATUS[person.status].label}
              description={person.wrote && <span className="[overflow-wrap:anywhere]">{person.wrote}</span>}
              control={person.status === "pending" ? (
                <>
                  <ActionButton variant="outline" size="sm" action={say(person.id, false)} success={`${person.name} is blocked.`}>Decline</ActionButton>
                  <ActionButton size="sm" action={say(person.id, true)} success={`Perry talks with ${person.name} now.`}>Allow</ActionButton>
                </>
              ) : person.status === "blocked"
                ? <ActionButton variant="outline" size="sm" action={() => set({ key: dashboardKey, id: person.id, status: "allowed" })} success={`Perry talks with ${person.name} again.`}>Allow</ActionButton>
                : <ActionButton variant="outline" size="sm" className="text-destructive" action={() => set({ key: dashboardKey, id: person.id, status: "blocked" })} success={`${person.name} is blocked.`}
                    confirm={{ title: `Block ${person.name}?`, body: "Perry stops answering them and will not write to them. You can allow them again here.", label: "Block" }}>Block</ActionButton>} />
          </Section>
        </>
      )}
    </div>
  );
}

/** The page's shape while it loads, so nothing moves when it arrives. */
function PersonSkeleton() {
  return (
    <div aria-busy className="flex items-center gap-4">
      <Skeleton className="size-20 rounded-full" />
      <div className="grid flex-1 gap-2">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-56" />
        <Skeleton className="mt-1 h-8 w-28" />
      </div>
    </div>
  );
}

/** A picture chosen on this computer, cropped square and made small, as an avatar needs: WebP where the browser makes it. */
async function squarePicture(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const size = Math.min(384, side);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser can't resize pictures.");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.88));
    if (!blob) throw new Error("This browser can't resize pictures.");
    return blob;
  } finally {
    bitmap.close();
  }
}

/** Their picture, large, and changing it: upload one, another generated one, or back to theirs. */
function AvatarEditor({ person }: { person: PersonView }) {
  const { dashboardKey } = useSession();
  const uploadUrl = useMutation(api.dashboard.generateUploadUrl);
  const edit = useMutation(api.avatars.editForDashboard);
  const discard = useMutation(api.avatars.discardUpload);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      const answer = await work();
      if (answer && typeof answer === "object" && "error" in answer) throw new Error(String(answer.error));
      if (done) toast.success(done);
    }
    catch (cause) { toast.error(errorText(cause)); }
    finally { setBusy(false); }
  };
  const upload = (file: File) => run(async () => {
    const picture = await squarePicture(file).catch(() => { throw new Error("That picture couldn't be read. Try a JPEG or PNG."); });
    const response = await fetch(await uploadUrl({ key: dashboardKey }), { method: "POST", headers: { "content-type": picture.type }, body: picture });
    const answer = await response.json().catch(() => ({})) as { storageId?: Id<"_storage">; error?: string };
    if (!response.ok || !answer.storageId) throw new Error(answer.error ?? "The picture didn't upload. Try again.");
    const { storageId } = answer;
    const refused = await edit({ key: dashboardKey, id: person.id, change: "upload", storageId }).catch(async (cause: unknown) => {
      await discard({ key: dashboardKey, id: person.id, storageId }).catch(() => {});
      throw cause;
    });
    if (refused) throw new Error(refused.error);
  });
  const app = APPS[person.channel];
  return (
    <div className="relative shrink-0">
      <PersonAvatar avatar={person.avatar} name={person.name} className="size-20" />
      {busy && <span className="absolute inset-0 grid place-items-center rounded-full bg-background/60"><Spinner /></span>}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" hidden aria-hidden tabIndex={-1}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file); }} />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="icon-sm" aria-label="Change picture" disabled={busy} className="absolute -right-1 -bottom-1 rounded-full bg-background shadow-sm hover:bg-muted dark:bg-background dark:hover:bg-muted" />}>
          <PencilIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-44">
          <DropdownMenuItem onClick={() => input.current?.click()}><ImageUpIcon />Upload picture</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void run(() => edit({ key: dashboardKey, id: person.id, change: "shuffle" }))}><ShuffleIcon />New pattern</DropdownMenuItem>
          {person.show && (
            <DropdownMenuItem onClick={() => void run(() => edit({ key: dashboardKey, id: person.id, change: "reset" }))}>
              <RotateCcwIcon />{person.photo ? `Use ${app} photo` : "Reset"}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** What Perry may share with one person, saved as you type. */
function Brief({ id, name, brief, save }: { id: string; name: string; brief: string; save: AutosaveSave }) {
  const text = useAutosave({ draftKey: `contact.${id}`, saved: brief, save });
  return (
    <div className="grid gap-2">
      <Textarea value={text.value} rows={3} aria-label={`What Perry may share with ${name}`} placeholder={`Like “my gym times”`} {...text.field}
        onChange={(event) => text.change(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void text.flush(); } }} />
      <SaveStatus state={text.state} onRetry={() => void text.flush()} className="min-h-4" />
    </div>
  );
}

/** What Perry remembers about one person: from the owner's chats, and from theirs, each forgettable. */
function Remembered({ items }: { items: PersonView["memories"] }) {
  const { dashboardKey } = useSession();
  const forget = useMutation(api.dashboard.deleteMemory);
  return (
    <ul className="grid gap-1">
      {items.map((item) => (
        <li key={item.id} className="group flex items-start justify-between gap-2 rounded-md py-1 text-sm">
          <p className="min-w-0 text-pretty">
            <span className="text-foreground">{item.text}</span>
            <span className="ml-1.5 text-xs text-muted-foreground">{item.from === "you" ? "from your chats" : "from their chat"}</span>
          </p>
          <ActionButton variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-xs text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
            action={() => forget({ key: dashboardKey, id: item.id })} success="Forgotten.">Forget</ActionButton>
        </li>
      ))}
    </ul>
  );
}
