"use client";

import Link from "next/link";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ChevronRightIcon, EyeOffIcon, FileAudioIcon, FileIcon, FileImageIcon, FileTextIcon, FileVideoIcon, FileXIcon, FolderOpenIcon, Grid2X2Icon, ListTreeIcon, MoreHorizontalIcon, PinIcon, PlayIcon, PlusIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { WorkspaceFile } from "@/convex/workspace";
import { useSession } from "@/lib/session";
import { bytes, errorText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { clock } from "@/components/ui/media-player";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import { MediaViewer, type ViewerItem } from "@/components/ui/media-viewer";
import { useFilePrefs } from "./store";
import { boardLink } from "@/lib/board-links";
import { AgentLink, taskTab } from "../agents";

export type Scope = "chat" | "project";

const fileKind = z.enum(["", "image", "media", "document", "other"]);
const fileTypes = [{ value: "", label: "All types" }, { value: "image", label: "Images" }, { value: "media", label: "Audio & video" }, { value: "document", label: "Documents & source" }, { value: "other", label: "Other" }];

function groupFiles(files: WorkspaceFile[], key: (file: WorkspaceFile) => string) {
  const groups = new Map<string, WorkspaceFile[]>();
  for (const file of files) { const name = key(file); const group = groups.get(name) ?? []; group.push(file); groups.set(name, group); }
  return groups;
}

/** The group Perry's working files are listed under: what a run wrote on its way, not yet shared as a result. */
const WORKING = "Working files";
const roleLabel = (role: WorkspaceFile["role"]) => role === "working" ? "Working" : role === "input" ? "Input" : "Result";

function KindIcon({ item }: { item: WorkspaceFile }) {
  const Icon = item.preview === "image" ? FileImageIcon : item.preview === "video" ? FileVideoIcon : item.preview === "audio" ? FileAudioIcon : item.preview === "markdown" || item.preview === "text" || item.preview === "pdf" ? FileTextIcon : FileIcon;
  return <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><Icon className="size-4" /></span>;
}

/** Where a scope's Files keeps how it is shown (store.ts), shared with Work so an output it names opens here. */
export const filesId = (scope: Scope, scopeId: string) => `${scope}:${scopeId}`;

/** A scope picker, for a chat in a project: this chat's files and work, or the whole project's. */
export function ScopePicker({ project, scope, onScope }: { project?: { id: Id<"projects">; name: string }; scope: Scope; onScope: (scope: Scope) => void }) {
  if (!project) return null;
  const scopes = [{ value: "chat", label: "This chat" }, { value: "project", label: project.name }];
  return <div className="shrink-0 px-2 pt-2">
    <Select items={scopes} value={scope} onValueChange={(value) => onScope(value === "project" ? "project" : "chat")}>
      <SelectTrigger aria-label="Scope" className="h-7 max-w-full border-transparent bg-transparent px-2 text-xs text-muted-foreground shadow-none hover:bg-muted dark:bg-transparent"><SelectValue /></SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>{scopes.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

/** The Files surface: the chat's (or its project's) files, as a tree or a gallery, and one at a time in a preview. */
export function FilesSurface({ conversationId, project, scope, onScope }: {
  conversationId: Id<"conversations"> | null; project?: { id: Id<"projects">; name: string }; scope: Scope; onScope: (scope: Scope) => void;
}) {
  const actual = project ? scope : "chat";
  return <div className="flex min-h-0 flex-1 flex-col" data-surface="files">
    <ScopePicker project={project} scope={actual} onScope={onScope} />
    {!conversationId ? <p className="px-4 py-4 text-sm text-muted-foreground">Files you send here, and the ones Perry makes, show up here.</p>
      : <Files key={`${conversationId}:${actual}`} conversationId={conversationId} scope={actual} scopeId={actual === "project" ? project?.id ?? conversationId : conversationId} />}
  </div>;
}

function Files({ conversationId, scope, scopeId }: { conversationId: Id<"conversations">; scope: Scope; scopeId: string }) {
  const { dashboardKey: key } = useSession();
  const [prefs, save] = useFilePrefs(filesId(scope, scopeId));
  const [hidden, setHidden] = useState(false);
  const [kind, setKind] = useState<z.infer<typeof fileKind>>("");
  const [search, setSearch] = useState("");
  const needle = useDeferredValue(search.trim());
  const searchRef = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursors, setCursors] = useState<Array<string | null>>([]);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState("");
  const args = { key, conversationId, scope };
  const latest = useQuery(api.workspace.latest, needle ? "skip" : args);
  // What a run writes is registered as working; it is listed too, in its own group, since often it is all a chat has.
  const page = useQuery(api.workspace.files, { ...args, working: true, hidden, kind: kind || undefined, query: needle || undefined, paginationOpts: { numItems: 50, cursor } });
  // Work names a file to show by leaving it in `selected` (work.tsx); it opens once, and a reload doesn't reopen it.
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => { if (prefs.selected) { setOpened(prefs.selected); save({ selected: undefined }); } }, [prefs.selected, save]);
  const client = useConvex();
  const view = useMutation(api.workspace.setView);
  const items = page?.page ?? [];
  const results = items.filter((item) => item.role !== "working");
  const groups = groupFiles(results, (item) => item.group);
  const working = items.filter((item) => item.role === "working");
  if (working.length) groups.set(WORKING, working);
  // The viewer walks the files as they are listed: the gallery's order, or the tree's groups and versions.
  const listed = prefs.mode === "gallery" ? items : [...groups.values()].flatMap((files) => [...groupFiles(files, (item) => item.versionRoot ?? item.id).values()].flat());
  const inList = opened !== null && listed.some((item) => item.id === opened);
  const single = useQuery(api.workspace.get, opened && page && !inList ? { ...args, id: opened } : "skip");
  const close = () => setOpened(null);
  // A file Work names that is gone: said, not opened.
  useEffect(() => {
    if (single !== null) return;
    setError("That file is no longer in this workspace.");
    setOpened(null);
  }, [single]);
  const viewing = opened === null ? [] : (inList ? listed : single ? [single] : []).map((item) => viewerItem(item, close));
  const at = viewing.findIndex((item) => item.key === opened);
  const select = (item: WorkspaceFile) => { setError(""); setOpened(item.id); };
  const resetPage = () => { setCursor(null); setCursors([]); };
  const changeSearch = (value: string) => { setSearch(value); resetPage(); };
  function metadata(item: WorkspaceFile, patch: { hidden?: boolean; pinned?: boolean }) {
    void view({ ...args, id: item.id, ...patch }).catch((error: unknown) => setError(errorText(error)));
  }
  return <div className="flex min-h-0 flex-1 flex-col">
    <MediaViewer items={viewing} index={at < 0 ? null : at} onIndex={(index) => setOpened(viewing[index]?.key ?? null)} onClose={close}
      onRetry={() => void client.refresh(["library", "workspaceFiles"])} />
      <form role="search" aria-label="Search workspace files" className="shrink-0 px-3 pt-3" onSubmit={(event) => event.preventDefault()}>
        <InputGroup>
          <InputGroupAddon><SearchIcon /></InputGroupAddon>
          <InputGroupInput ref={searchRef} type="search" aria-label="Search files" placeholder="Search files" value={search} autoComplete="off" spellCheck={false} onChange={(event) => changeSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && search) { event.preventDefault(); event.stopPropagation(); changeSearch(""); } }} />
          {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="Clear file search" onClick={() => { changeSearch(""); searchRef.current?.focus(); }}><XIcon /></InputGroupButton></InputGroupAddon>}
        </InputGroup>
      </form>
      {latest && !search.trim() && <Button size="sm" variant="ghost" className="mx-3 mt-3 justify-start overflow-hidden bg-primary/5 text-primary hover:bg-primary/10" onClick={() => select(latest)}><FileIcon /><span className="truncate">Latest result: {latest.name}</span></Button>}
      <div className="flex shrink-0 items-center gap-1 px-3 py-2">
        <ToggleGroup aria-label="File view" value={[prefs.mode]} spacing={0} onValueChange={(values) => { const value = values[0]; if (value === "tree" || value === "gallery") save({ mode: value }); }}>
          <ToggleGroupItem value="tree" size="sm" aria-label="Tree view" className="size-7 p-0"><ListTreeIcon className="size-4" /></ToggleGroupItem>
          <ToggleGroupItem value="gallery" size="sm" aria-label="Gallery view" className="size-7 p-0"><Grid2X2Icon className="size-4" /></ToggleGroupItem>
        </ToggleGroup>
        <Select items={fileTypes} value={kind} onValueChange={(value) => { const next = fileKind.safeParse(value); if (next.success) { setKind(next.data); resetPage(); } }}>
          <SelectTrigger aria-label="File type" className="mr-auto h-7 w-auto min-w-0 border-transparent bg-transparent px-2 text-xs text-muted-foreground shadow-none hover:bg-muted dark:bg-transparent"><SelectValue /></SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>{fileTypes.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant={hidden ? "secondary" : "ghost"} aria-label="File filters" />}><SlidersHorizontalIcon /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuCheckboxItem checked={hidden} onCheckedChange={(value) => { setHidden(value); resetPage(); }}>Show hidden</DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="icon-sm" variant="ghost" aria-label="Attach from Library" onClick={() => setAttaching(true)}><PlusIcon /></Button>
      </div>
      {error && <p role="alert" className="px-3 text-xs text-destructive">{error}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-busy={!page || needle !== search.trim()}>
        {!page ? <p role="status" className="py-4 text-sm text-muted-foreground">Loading files…</p> : !items.length ? <div className="flex flex-col items-center px-4 py-12 text-center" data-files-empty>
            <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><FolderOpenIcon className="size-5" /></span>
            <p className="mt-3 text-sm font-medium">{needle || kind || hidden ? "No files match" : "No files yet"}</p>
            <p className="mt-1 max-w-60 text-xs text-muted-foreground">{needle || kind || hidden ? "Try another name, change the type, or show hidden files." : "Files Perry makes, and the ones you send in this chat, show up here."}</p>
          </div>
          : prefs.mode === "gallery" ? <div className="grid grid-cols-2 gap-x-3 gap-y-4">{items.map((item) => <div key={item.id} className={cn("group/file relative min-w-0", item.hidden && "opacity-50")}>
            <Button variant="ghost" className="block h-auto w-full overflow-hidden p-0 text-left hover:bg-transparent" onClick={() => select(item)}>
              <div className="overflow-hidden rounded-lg"><Thumbnail item={item} /></div>
              <p className="mt-2 truncate pr-6 text-xs font-medium">{item.name}</p>
              <p className="mt-0.5 flex items-center gap-1 truncate text-xs font-normal text-muted-foreground">{item.versionLabel ?? roleLabel(item.role)}{item.status === "ready" && ` · ${bytes(item.size)}`}{item.pinned && <PinIcon className="size-3" aria-label="Pinned" />}</p>
            </Button>
            <div className="absolute top-1 right-1 rounded-md bg-background/90"><FileActions item={item} onChange={(patch) => metadata(item, patch)} /></div>
          </div>)}</div>
          : [...groups].map(([group, files]) => <Collapsible key={`${needle}:${group}`} open={needle ? undefined : prefs.expanded[group] ?? (group !== WORKING || !results.length)} defaultOpen={Boolean(needle)} onOpenChange={(open) => { if (!needle) save({ expanded: { ...prefs.expanded, [group]: open } }); }} className="mb-2" data-file-group={group === WORKING ? "working" : "results"}>
            <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group h-7 w-full justify-start gap-1 px-1 text-xs font-medium text-muted-foreground" />}><ChevronRightIcon className="size-3 transition-transform group-data-panel-open:rotate-90" /><span className="truncate">{group}</span><span className="nums ml-auto font-normal">{files.length}</span></CollapsibleTrigger>
            <CollapsibleContent className="pt-0.5">
              {[...groupFiles(files, (item) => item.versionRoot ?? item.id)].map(([root, versions]) => <div key={root} className={cn(versions.length > 1 && "ml-3 border-l pl-1")}>
                {versions.map((item) => <div key={item.id} className={cn("group/file flex items-center gap-1 rounded-lg pr-1 hover:bg-muted/60", item.hidden && "opacity-50")}>
                  <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-2.5 px-2 py-1.5 text-left hover:bg-transparent" onClick={() => select(item)}>
                    <KindIcon item={item} /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-normal">{item.name}{item.pinned && <PinIcon className="ml-1 inline size-3 text-muted-foreground" aria-label="Pinned" />}</span><span className="block truncate text-xs font-normal text-muted-foreground">{[item.versionLabel ?? roleLabel(item.role), versions.length > 1 && item.latest ? "Latest version" : "", item.status === "ready" ? bytes(item.size) : "Unavailable"].filter(Boolean).join(" · ")}</span></span>
                  </Button>
                  <FileActions item={item} onChange={(patch) => metadata(item, patch)} />
                </div>)}
              </div>)}
            </CollapsibleContent>
          </Collapsible>)}
        {page && (cursors.length > 0 || !page.isDone) && <div className="mt-3 flex items-center justify-between gap-2">
          {cursors.length > 0 && <Button size="sm" variant="outline" disabled={needle !== search.trim()} onClick={() => { setCursor(cursors.at(-1) ?? null); setCursors((was) => was.slice(0, -1)); }}>Previous files</Button>}
          {!page.isDone && <Button size="sm" variant="outline" disabled={needle !== search.trim()} onClick={() => { setCursors((was) => [...was, cursor]); setCursor(page.continueCursor); }}>Next files</Button>}
        </div>}
      </div>
    {attaching && <AttachLibrary conversationId={conversationId} onClose={() => setAttaching(false)} />}
  </div>;
}

function FileActions({ item, onChange }: { item: WorkspaceFile; onChange: (patch: { pinned?: boolean; hidden?: boolean }) => void }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" className="text-muted-foreground transition-opacity [@media(hover:hover)]:opacity-0 group-hover/file:opacity-100 group-focus-within/file:opacity-100 aria-expanded:opacity-100" aria-label={`Actions for ${item.name}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="min-w-32">
      <DropdownMenuItem onClick={() => onChange({ pinned: !item.pinned })}><PinIcon />{item.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>
      <DropdownMenuItem onClick={() => onChange({ hidden: !item.hidden })}><EyeOffIcon />{item.hidden ? "Show in workspace" : "Hide from workspace"}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function Thumbnail({ item }: { item: WorkspaceFile }) {
  const [unavailable, setUnavailable] = useState(false);
  const [duration, setDuration] = useState("");
  const box = "grid aspect-video w-full place-items-center bg-muted text-muted-foreground";
  if (item.status !== "ready" || unavailable) return <div className={box}><FileXIcon className="size-6 stroke-[1.5]" aria-hidden /></div>;
  // eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media
  if (item.preview === "image") return <img src={item.url} alt={item.name} loading="lazy" onError={() => setUnavailable(true)} className="aspect-video w-full bg-muted object-cover" />;
  if (item.preview === "video") return <div className="relative">
    <video src={`${item.url}#t=0.1`} muted playsInline preload="metadata" onError={() => setUnavailable(true)} onLoadedMetadata={(event) => { const seconds = event.currentTarget.duration; if (Number.isFinite(seconds)) setDuration(clock(seconds)); }} className="aspect-video w-full bg-black object-cover" aria-label={item.name} />
    <span className="absolute top-1/2 left-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white" aria-hidden><PlayIcon className="size-3.5 translate-x-px fill-current" /></span>
    {duration && <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 text-2xs text-white nums">{duration}</span>}
  </div>;
  return <div className={box}><FileTypeIcon name={item.name} contentType={item.contentType} className="size-7 stroke-[1.5]" /></div>;
}

const madeBy = (item: WorkspaceFile) => item.provenance === "uploaded" ? "Sent here" : item.provenance === "attached" ? "From Library" : "Made by Perry";

/** A workspace file in the media viewer, with where it came from as one quiet line. */
function viewerItem(item: WorkspaceFile, close: () => void): ViewerItem {
  return {
    key: item.id, name: item.name, url: item.url, download: `${item.url}&download=1`, preview: item.preview, size: item.size,
    contentType: item.contentType, unavailable: item.status !== "ready",
    caption: <p data-file-source>
      {madeBy(item)}{" · "}
      <Link href={`/chat/${item.source.conversationId}${item.source.messageKey ? `?message=${encodeURIComponent(item.source.messageKey)}` : item.source.runId ? `?run=${item.source.runId}` : ""}`} onClick={close} className="underline-offset-2 hover:text-foreground hover:underline">{item.source.title}</Link>
      {item.source.taskId && <>{" · "}<AgentLink tab={taskTab(item.source.taskId, item.source.title)} href={boardLink({ channel: "tasks", thread: `task:${item.source.taskId}` })} className="underline-offset-2 hover:text-foreground hover:underline">Task</AgentLink></>}
    </p>,
  };
}

function AttachLibrary({ conversationId, onClose }: { conversationId: Id<"conversations">; onClose: () => void }) {
  const { dashboardKey: key } = useSession();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string>();
  const library = useQuery(api.library.list, { key, query });
  const attach = useMutation(api.workspace.attach);
  return <div className="flex min-h-0 flex-1 flex-col border-t p-3">
    <div className="flex items-center justify-between"><h3 className="text-sm font-medium">Attach from Library</h3><Button size="icon-sm" variant="ghost" aria-label="Close Library picker" onClick={onClose}><XIcon /></Button></div>
    <Input autoFocus aria-label="Find a Library file" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Library" className="my-3" />
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="min-h-0 max-h-64 overflow-y-auto">{library === undefined ? <p role="status">Loading Library…</p> : library.items.slice(0, 50).map((item) => <Button variant="ghost" key={item.id} disabled={!!pending} className="block w-full truncate text-left text-xs" onClick={() => { setPending(item.id); void attach({ key, conversationId, id: item.id }).then(onClose).catch((error: unknown) => setError(errorText(error))).finally(() => setPending(undefined)); }}>{pending === item.id ? "Attaching… " : ""}{item.name}</Button>)}</div>
  </div>;
}
