"use client";

import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  ActivityIcon, ArrowDownIcon, ArrowUpIcon, BookHeartIcon, BookUserIcon, BrainIcon, LibraryIcon, CableIcon, CalendarClockIcon, CheckCircle2Icon, EyeIcon, FolderIcon, FolderPlusIcon, TargetIcon, CpuIcon, FilePlusIcon, FileTextIcon, InboxIcon, KeyboardIcon, KeyRoundIcon, LayoutDashboardIcon, ListChecksIcon, LockIcon, HeadphonesIcon,
  MessageSquareIcon, MicIcon, MonitorSmartphoneIcon, MoonIcon, PanelLeftIcon, PuzzleIcon, SettingsIcon, ShieldCheckIcon, SmartphoneIcon, SquarePenIcon, SunIcon, TextSearchIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { clockOf } from "@/convex/lib/meetings";
import { noteHref } from "@/convex/lib/notes";
import type { Found as BrainHit } from "@/convex/pages";
import { boardLink, NEEDS_YOU } from "@/lib/board-links";
import { useSession } from "@/lib/session";
import { SETTINGS_SECTIONS, searchSettings, settingsHref } from "@/lib/settings";
import { useShortcuts } from "@/hooks/use-shortcuts";
import {
  Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { useSidebar } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { useChatList } from "./chat-list";
import { NewProjectDialog } from "./projects";
import { readRecent } from "./recent";
import { stepChat } from "./shortcuts-nav";
import { useRemoving } from "./undo-remove";

const PAGES = [
  // Riff is retired (issue #557): hidden, its pages kept.
  // { href: "/live", label: "Riff", icon: FileTextIcon },
  { href: "/year", label: "A year with Perry", icon: BookHeartIcon },
  { href: "/people", label: "People", icon: BookUserIcon },
  { href: "/meetings", label: "Meetings", icon: HeadphonesIcon },
  { href: "/board", label: "Board", icon: LayoutDashboardIcon },
  // What Needs you and Work were, now on the Board, under the names they had.
  { href: boardLink({ tab: NEEDS_YOU }), label: "Needs you", icon: InboxIcon },
  { href: boardLink({ channel: "tasks" }), label: "Tasks", icon: ListChecksIcon },
  { href: boardLink({ channel: "jobs" }), label: "Schedules", icon: CalendarClockIcon },
  { href: boardLink({ channel: "goals" }), label: "Goals", icon: TargetIcon },
  { href: boardLink({ channel: "watches" }), label: "Watches", icon: EyeIcon },
  { href: "/todos", label: "To-dos", icon: CheckCircle2Icon },
  { href: "/brain", label: "Brain", icon: BrainIcon },
  { href: "/library", label: "Library", icon: LibraryIcon },
  { href: "/apps/connectors", label: "Connectors", icon: CableIcon },
  { href: "/apps/skills", label: "Skills", icon: PuzzleIcon },
  { href: "/settings/general", label: "Settings", icon: SettingsIcon },
  { href: "/settings/engines", label: "Engines and usage", icon: CpuIcon },
  { href: "/settings/devices", label: "Devices and computers", icon: MonitorSmartphoneIcon },
  { href: "/settings/access", label: "Access & approvals", icon: ShieldCheckIcon },
  { href: "/settings/logins", label: "Logins & secrets", icon: KeyRoundIcon },
  { href: "/settings/activity", label: "Activity log", icon: ActivityIcon },
  { href: "/settings/desktop-pet?find=Keyboard%20shortcuts", label: "Keyboard shortcuts", icon: KeyboardIcon },
];

/** What a recent address is called now, or null for one whose chat, page or project is gone. */
function recentLabel(href: string, names: { chats: Map<string, string>; notes: Map<string, string>; projects: Map<string, string> }): { label: string; icon: typeof FileTextIcon } | null {
  const [, kind, id] = href.split("/");
  if (kind === "chat" && id) { const title = names.chats.get(id); return title ? { label: title, icon: MessageSquareIcon } : null; }
  if (kind === "brain" && id) { const title = names.notes.get(id); return title ? { label: title, icon: FileTextIcon } : null; }
  if (kind === "projects" && id) { const name = names.projects.get(id); return name ? { label: name, icon: FolderIcon } : null; }
  if (kind === "settings" && id) { const section = SETTINGS_SECTIONS.find((item) => item.slug === id); return section ? { label: `Settings › ${section.label}`, icon: SettingsIcon } : null; }
  const page = PAGES.find((item) => item.href === href);
  return page ? { label: page.label, icon: page.icon } : null;
}

const everyChat = <T,>(chats: T) => chats;
const nothing = () => undefined;

type Found = { id: Id<"conversations">; title: string; snippet: string };
type Recalled = { term: string; results: BrainHit[] };

/** Where a hit opens: its page, or for a memory not yet in one, Brain's search. */
const hrefOf = (hit: BrainHit) => hit.page ? noteHref(hit.page.id) : `/brain?q=${encodeURIComponent(hit.text)}`;
const MEMORY_KIND = { profile: "Profile", core: "Long-term", daily: "Daily note", page: "Note" } as const;

/**
 * Search (⌘K unless changed in Settings): every chat by title, what was said in them, notes by title, memory and notes by words and meaning, every page, and the few
 * things you do from anywhere. Titles filter as you type; message text is
 * searched on the server once you pause.
 */
export function CommandPaletteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { dashboardKey, lock } = useSession();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const { toggleSidebar } = useSidebar();
  const { label: shortcutLabel, mac } = useShortcuts();
  // The chat list the sidebar already keeps, not a fetch of its own (chat-list.ts).
  // Only while open: closed, a chat changing does not re-render the palette.
  const listed = useChatList(open ? everyChat : nothing);
  const removing = useRemoving();
  const notes = useQuery(api.notes.list, open ? { key: dashboardKey } : "skip");
  const projects = useQuery(api.projects.list, open ? { key: dashboardKey } : "skip");
  const createNote = useMutation(api.notes.create);
  const searchChats = useAction(api.dashboard.searchChats, { refresh: false });
  const searchBrain = useAction(api.pages.search, { refresh: false });
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{ term: string; results: Found[] } | null>(null);
  const [recalled, setRecalled] = useState<Recalled | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  // Meetings, to-dos and files, one query once typing pauses (search.ts).
  const [settled, setSettled] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  // ">" first lists actions alone, as in T3 Code and VS Code.
  const actionsOnly = search.startsWith(">");
  const term = (actionsOnly ? search.slice(1) : search).trim();

  useEffect(() => {
    if (!open) { setSearch(""); setFound(null); setRecalled(null); return; }
    setRecent(readRecent());
  }, [open]);
  // Memory and notes, one search by words and by meaning (pages.search), once typing pauses.
  useEffect(() => {
    if (actionsOnly || term.length < 2) { setRecalled(null); return; }
    let current = true;
    const timer = window.setTimeout(() => {
      void searchBrain({ key: dashboardKey, query: term, limit: 8 })
        .then((results) => { if (current) setRecalled({ term, results }); })
        .catch(() => { if (current) setRecalled({ term, results: [] }); });
    }, 220);
    return () => { current = false; window.clearTimeout(timer); };
  }, [dashboardKey, searchBrain, term, actionsOnly]);
  useEffect(() => {
    if (actionsOnly || term.length < 2) { setFound(null); return; }
    let current = true;
    const timer = window.setTimeout(() => {
      void searchChats({ key: dashboardKey, search: term })
        .then((results) => { if (current) setFound({ term, results: results.filter((item) => item.snippet) }); })
        .catch(() => { if (current) setFound({ term, results: [] }); });
    }, 220);
    return () => { current = false; window.clearTimeout(timer); };
  }, [dashboardKey, searchChats, term, actionsOnly]);

  useEffect(() => {
    if (!open || actionsOnly || term.length < 2) { setSettled(""); return; }
    const timer = window.setTimeout(() => setSettled(term), 220);
    return () => window.clearTimeout(timer);
  }, [open, term, actionsOnly]);
  const everything = useQuery(api.search.everything, settled ? { key: dashboardKey, q: settled, limit: 5 } : "skip");

  const chats = useMemo(() => (listed ?? []).filter((chat) => !removing.has(chat.id)), [listed, removing]);
  const run = (action: () => void) => { onOpenChange(false); action(); };
  const needle = term.toLocaleLowerCase();
  const matches = (...texts: string[]) => !needle || texts.some((text) => text.toLocaleLowerCase().includes(needle));
  // A match at the start of a word ("auth" in "Auth tokens") ranks above one inside a word ("OAuth"); recency breaks ties.
  const startsWord = (text: string) => {
    const lower = text.toLocaleLowerCase();
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) if (!at || !/[\p{L}\p{N}]/u.test(lower[at - 1])) return true;
    return false;
  };
  const ranked = <T extends { title: string }>(items: T[]) => needle ? items.sort((a, b) => Number(startsWord(b.title)) - Number(startsWord(a.title))) : items;
  const themeLabel = `Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`;
  const keys = (accelerator: string) => (mac ? accelerator.replace("CommandOrControl", "⌘").replace("Alt", "⌥").replace(/\+/g, "") : accelerator.replace("CommandOrControl", "Ctrl"));
  // Verb first, one verb per action, the same words the sidebar and menus use.
  const allActions = [
    { id: "new", label: "New chat", icon: SquarePenIcon, shortcut: shortcutLabel("newChat"), words: "start", run: () => router.push("/chat") },
    { id: "note", label: "New page", icon: FilePlusIcon, words: "note write brain", run: () => void createNote({ key: dashboardKey }).then((id) => router.push(noteHref(id))) },
    { id: "project", label: "New project", icon: FolderPlusIcon, words: "folder", run: () => setCreatingProject(true) },
    { id: "pair", label: "Pair a phone or computer", icon: SmartphoneIcon, words: "device qr app iphone android desktop", run: () => router.push("/settings/devices?pair=1") },
    { id: "next", label: "Next chat", icon: ArrowDownIcon, shortcut: keys("Alt+↓"), words: "down below", run: () => stepChat(1, router) },
    { id: "previous", label: "Previous chat", icon: ArrowUpIcon, shortcut: keys("Alt+↑"), words: "up above", run: () => stepChat(-1, router) },
    { id: "sidebar", label: "Show or hide the sidebar", icon: PanelLeftIcon, shortcut: keys("CommandOrControl+B"), words: "toggle collapse", run: toggleSidebar },
    { id: "theme", label: themeLabel, icon: resolvedTheme === "dark" ? SunIcon : MoonIcon, words: "theme dark light appearance", run: () => setTheme(resolvedTheme === "dark" ? "light" : "dark") },
    { id: "shortcuts", label: "Change keyboard shortcuts", icon: KeyboardIcon, words: "keys hotkeys", run: () => router.push("/settings/desktop-pet?find=Keyboard%20shortcuts") },
    { id: "lock", label: "Sign out", icon: LockIcon, words: "lock log out", run: lock },
  ];
  const actions = allActions.filter((action) => matches(action.label, action.words));
  // Before anything is typed, the few people reach for most; the rest are a word away.
  const shownActions = needle || actionsOnly ? actions : actions.filter((action) => ["new", "note", "project", "pair"].includes(action.id));
  const chatHits = actionsOnly ? [] : ranked(chats.filter((chat) => !chat.systemJob && matches(chat.title))).slice(0, needle ? 30 : 0);
  const pages = actionsOnly ? [] : PAGES.filter((page) => matches(page.label));
  const settingHits = actionsOnly || !needle ? [] : searchSettings(term).filter((hit) => hit.find).slice(0, 6);
  const titled = new Set(chats.map((chat) => chat.id));
  const searching = !actionsOnly && term.length >= 2 && (found?.term !== term || recalled?.term !== term || settled !== term || everything === undefined);
  const shownChats = new Set(chatHits.map((chat) => chat.id));
  const messageHits = (found?.term === term ? found.results : []).filter((item) => titled.has(item.id) && !shownChats.has(item.id));
  // Notes by title as you type; then what memory and notes say, by words and by meaning.
  const noteTitles = actionsOnly ? [] : ranked(needle ? (notes ?? []).filter((note) => matches(note.title) && !removing.has(note.id)) : []).slice(0, 5);
  const brainHits = actionsOnly ? [] : (recalled?.term === term ? recalled.results : []).slice(0, 8);
  // What the same words find in meetings (titles, notes, the moments said), to-dos and files, while they still match what is typed.
  const elsewhere = actionsOnly || settled !== term ? undefined : everything;
  const meetingHits = (elsewhere?.meetings.results ?? []).filter((meeting) => !removing.has(meeting.id));
  const todoHits = elsewhere?.todos.results ?? [];
  const fileHits = elsewhere?.files.results ?? [];
  // Where you went last, newest first, as each is called now; then, to fill up, the newest chats.
  const recentItems = useMemo(() => {
    if (!open) return [];
    const names = {
      chats: new Map(chats.map((chat) => [chat.id as string, chat.title])),
      notes: new Map((notes ?? []).map((note) => [note.id as string, note.title])),
      projects: new Map((projects ?? []).map((project) => [project.id as string, project.name])),
    };
    const seen = new Set<string>();
    const items: Array<{ href: string; label: string; icon: typeof FileTextIcon }> = [];
    for (const href of recent) {
      const named = recentLabel(href, names);
      if (named && !seen.has(href)) { seen.add(href); items.push({ href, ...named }); }
    }
    for (const chat of [...chats].filter((item) => !item.systemJob && !item.isAgent).sort((a, b) => b.lastMessageAt - a.lastMessageAt)) {
      if (items.length >= 8) break;
      const href = `/chat/${chat.id}`;
      if (!seen.has(href)) { seen.add(href); items.push({ href, label: chat.title, icon: MessageSquareIcon }); }
    }
    return items.slice(0, 8);
  }, [open, recent, chats, notes, projects]);

  return (
    <>
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search Perry" description="Chats, meetings, memory, notes, to-dos, files, settings, pages and actions" className="top-[12vh] origin-top translate-y-0 sm:max-w-xl">
      <Command loop shouldFilter={false}>
        <CommandInput placeholder={actionsOnly ? "Run an action…" : "Search chats, meetings, notes, files… or > for actions"} value={search} onValueChange={setSearch} />
        <CommandList className="max-h-[min(60vh,440px)]">
          <CommandEmpty>{searching ? <span className="inline-flex items-center gap-2"><Spinner />Searching…</span> : "Nothing matches."}</CommandEmpty>
          {!needle && !actionsOnly && recentItems.length > 0 && (
            <CommandGroup heading="Recent">
              {recentItems.map((item) => (
                <CommandItem key={item.href} value={`recent-${item.href}`} data-recent={item.href} onSelect={() => run(() => router.push(item.href))}>
                  <item.icon />
                  <span className="truncate">{item.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {shownActions.length > 0 && (
            <CommandGroup heading="Actions">
              {shownActions.map((action) => (
                <CommandItem key={action.id} value={action.id} data-action={action.id} onSelect={() => run(action.run)}>
                  <action.icon />{action.label}{action.shortcut && <CommandShortcut>{action.shortcut}</CommandShortcut>}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {chatHits.length > 0 && (
            <CommandGroup heading="Chats">
              {chatHits.map((chat) => (
                <CommandItem key={chat.id} value={`chat-${chat.id}`} onSelect={() => run(() => router.push(`/chat/${chat.id}`))}>
                  <MessageSquareIcon />
                  <span className="truncate">{chat.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {settingHits.length > 0 && (
            <CommandGroup heading="Settings">
              {settingHits.map((hit) => (
                <CommandItem key={`${hit.section}:${hit.label}`} value={`setting-${hit.section}-${hit.label}`} data-setting={hit.find} onSelect={() => run(() => router.push(settingsHref(hit)))}>
                  <SettingsIcon />
                  <span className="grid min-w-0">
                    <span className="truncate">{hit.label}</span>
                    <span className="truncate text-xs text-muted-foreground">Settings › {hit.group}</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {(noteTitles.length > 0 || brainHits.length > 0) && (
            <CommandGroup heading="Brain">
              {noteTitles.map((note) => (
                <CommandItem key={note.id} value={`note-${note.id}`} onSelect={() => run(() => router.push(noteHref(note.id)))}>
                  <FileTextIcon />
                  <span className="grid min-w-0">
                    <span className="truncate">{note.title}</span>
                    {note.preview && <span className="truncate text-xs text-muted-foreground">{note.preview}</span>}
                  </span>
                </CommandItem>
              ))}
              {brainHits.map((hit) => (
                <CommandItem key={hit.id} value={`recalled-${hit.id}`} data-recalled={hit.kind} onSelect={() => run(() => router.push(hrefOf(hit)))}>
                  {hit.page ? <FileTextIcon /> : <BookUserIcon />}
                  <span className="grid min-w-0">
                    <span className="truncate">{hit.text}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {hit.page ? `${hit.page.title}${hit.section ? ` › ${hit.section}` : ""}` : `${MEMORY_KIND[hit.kind]}${hit.day ? ` · ${hit.day}` : ""}`}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {meetingHits.length > 0 && (
            <CommandGroup heading="Meetings">
              {meetingHits.flatMap((meeting) => [
                <CommandItem key={meeting.id} value={`meeting-${meeting.id}`} data-meeting={meeting.id} onSelect={() => run(() => router.push(`/meetings/${meeting.id}`))}>
                  <MicIcon />
                  <span className="grid min-w-0">
                    <span className="truncate">{meeting.title}</span>
                    {meeting.note && <span className="truncate text-xs text-muted-foreground">{meeting.note}</span>}
                  </span>
                </CommandItem>,
                ...meeting.said.slice(0, 2).map((said, index) => (
                  <CommandItem key={`${meeting.id}-${said.startMs}-${index}`} value={`moment-${meeting.id}-${said.startMs}-${index}`} data-moment={said.startMs} onSelect={() => run(() => router.push(`/meetings/${meeting.id}?t=${said.startMs}`))}>
                    <span className="w-4 shrink-0" aria-hidden />
                    <span className="grid min-w-0">
                      <span className="truncate text-xs text-muted-foreground">{clockOf(said.startMs)} · {meeting.title}</span>
                      <span className="truncate">{said.snippet}</span>
                    </span>
                  </CommandItem>
                )),
              ])}
            </CommandGroup>
          )}
          {todoHits.length > 0 && (
            <CommandGroup heading="To-dos">
              {todoHits.map((todo) => (
                <CommandItem key={todo.id} value={`todo-${todo.id}`} data-todo={todo.id} onSelect={() => run(() => router.push("/todos"))}>
                  <CheckCircle2Icon />
                  <span className={todo.done ? "truncate text-muted-foreground line-through" : "truncate"}>{todo.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {fileHits.length > 0 && (
            <CommandGroup heading="Files">
              {fileHits.map((file) => (
                <CommandItem key={file.id} value={`file-${file.id}`} data-file={file.id} onSelect={() => run(() => router.push(`/library/${file.id}`))}>
                  <LibraryIcon />
                  <span className="truncate">{file.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {messageHits.length > 0 && (
            <CommandGroup heading="In messages">
              {messageHits.map((item) => (
                <CommandItem key={item.id} value={`message-${item.id}`} onSelect={() => run(() => router.push(`/chat/${item.id}`))}>
                  <TextSearchIcon />
                  <span className="grid min-w-0">
                    <span className="truncate">{item.title}</span>
                    <span className="truncate text-xs text-muted-foreground">{item.snippet}</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {searching && (chatHits.length > 0 || actions.length > 0 || pages.length > 0) && (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground" role="status"><Spinner className="size-3" />Searching…</div>
          )}
          {pages.length > 0 && (
            <CommandGroup heading="Go to">
              {pages.map((page) => (
                <CommandItem key={page.href} value={`page-${page.href}`} onSelect={() => run(() => router.push(page.href))}>
                  <page.icon />{page.label}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
        {/* The keys, where the eye already is: how to move, open, narrow to actions and leave. */}
        <div className="flex items-center gap-3 border-t px-3 py-2 text-xs text-muted-foreground max-sm:hidden" aria-hidden data-palette-keys>
          <span className="inline-flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd>Move</span>
          <span className="inline-flex items-center gap-1"><Kbd>↵</Kbd>Open</span>
          <span className="inline-flex items-center gap-1"><Kbd>&gt;</Kbd>Actions</span>
          <span className="ml-auto inline-flex items-center gap-1"><Kbd>Esc</Kbd>Close</span>
        </div>
      </Command>
    </CommandDialog>
    <NewProjectDialog open={creatingProject} onClose={() => setCreatingProject(false)} />
    </>
  );
}
