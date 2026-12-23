"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ArrowLeftIcon, ArrowRightIcon, ChevronRightIcon, MoreHorizontalIcon, GlobeIcon, PauseIcon, PlayIcon, PlusIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InfoTip } from "../common";
import { Spinner } from "./work";
import type { ImportFileRequest } from "@/lib/browser-export";
import { BrowserImportDialog } from "./browser-import-dialog";
import { BrowserPage } from "./browser-page";
import { BrowserProfiles } from "./browser-profiles";
import { useSession } from "@/lib/session";
import { browserIdentity, browserState, importPreview, importProfile, importResult, type BrowserInput, type BrowserRequest, type BrowserState } from "@/lib/browser-protocol";

const frameSchema = z.object({ image: z.string(), identity: browserIdentity, capturedAt: z.number() });
const sessionsSchema = z.array(z.object({ site: z.string(), source: z.string(), count: z.number(), note: z.string() }));

/** The Browser surface of the chat panel (panel/chat-panel.tsx), which owns opening, closing, resizing and widening it. */
export function BrowserPanel({ conversationId, onClose }: { conversationId: string; onClose?: () => void }) {
  const { dashboardKey } = useSession();
  const [state, setState] = useState<BrowserState | null>(null);
  const stateRef = useRef(state);
  const [frame, setFrame] = useState<z.infer<typeof frameSchema> | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [connection, setConnection] = useState("Connecting");
  const [connectionError, setConnectionError] = useState("");
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const [typing, setTyping] = useState("");
  const [dialogText, setDialogText] = useState("");
  const [settings, setSettings] = useState(false);
  const [profiles, setProfiles] = useState<z.infer<typeof importProfile>[]>([]);
  const [profile, setProfile] = useState("");
  const [preview, setPreview] = useState<z.infer<typeof importPreview> | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [results, setResults] = useState<z.infer<typeof importResult>>([]);
  const [sessions, setSessions] = useState<z.infer<typeof sessionsSchema>>([]);
  const [busy, setBusy] = useState(false);
  const requests = useRef<AbortController | null>(null);
  const manualQueue = useRef(Promise.resolve());
  const currentTab = state?.tabs.find((item) => item.id === state.identity?.tabId);
  const paused = state?.state === "paused";
  const activeIdentity = state?.identity;
  const runningChrome = state?.source === "chrome" && !!activeIdentity;
  const [importOpen, setImportOpen] = useState(false);
  const [chromeOpen, setChromeOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    requests.current = controller;
    return () => { controller.abort(); stateRef.current = null; };
  }, [conversationId, dashboardKey]);

  const call = useCallback(async (request: BrowserRequest | ImportFileRequest, signal?: AbortSignal): Promise<unknown> => {
    const file = request.action === "importFile";
    const response = await fetch(file ? "/api/browser/import-file" : "/api/browser", { method: "POST", headers: { "content-type": "application/json", "x-perry-key": dashboardKey, ...(file ? { "x-perry-chat": conversationId } : {}) }, body: JSON.stringify(file ? request : { conversationId, request }), cache: "no-store", signal: AbortSignal.any([...(signal ? [signal] : []), ...(requests.current ? [requests.current.signal] : [])]) });
    const data: unknown = await response.json();
    if (!response.ok) throw new Error(z.object({ error: z.string() }).parse(data).error);
    return data;
  }, [conversationId, dashboardKey]);
  const apply = useCallback((next: BrowserState) => {
    if (JSON.stringify(next.identity) !== JSON.stringify(stateRef.current?.identity)) setFrame(null);
    stateRef.current = next;
    setState(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, []);

  // The panel's width in device pixels, in steps, so the frames Chrome sends are as sharp as the panel and no bigger.
  const sectionRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = sectionRef.current;
    if (!element) return;
    const measure = () => setWidth(Math.min(2560, Math.max(320, Math.ceil(element.clientWidth * (window.devicePixelRatio || 1) / 160) * 160)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // One open response the server writes the browser's state and its frames to as they change (server/browser-stream.ts);
  // dropped, it is opened again after a second.
  useEffect(() => {
    if (!width) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout>;
    let abort = new AbortController();
    async function listen() {
      abort = new AbortController();
      try {
        const response = await fetch("/api/browser/stream", { method: "POST", headers: { "content-type": "application/json", "x-perry-key": dashboardKey }, body: JSON.stringify({ conversationId, width }), cache: "no-store", signal: abort.signal });
        if (!response.ok || !response.body) throw new Error(z.object({ error: z.string() }).safeParse(await response.json().catch(() => null)).data?.error ?? "Browser connection lost. Retrying.");
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done || !active) break;
          buffer += value;
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line) continue;
            const message = z.union([z.object({ state: browserState }), z.object({ frame: frameSchema })]).parse(JSON.parse(line));
            if ("state" in message) {
              apply(message.state);
              if (!message.state.identity) setFrame(null);
              setConnection(message.state.state === "disconnected" ? "Disconnected" : "Connected"); setConnectionError("");
            } else if (JSON.stringify(message.frame.identity) === JSON.stringify(stateRef.current?.identity)) {
              if (imageRef.current) imageRef.current.src = `data:image/jpeg;base64,${message.frame.image}`;
              setFrame(previous => previous && JSON.stringify(previous.identity) === JSON.stringify(message.frame.identity) ? previous : message.frame);
            }
          }
        }
        if (active) throw new Error("Browser connection lost. Retrying.");
      } catch (cause) {
        if (!active) return;
        setFrame(null); setConnection("Reconnecting"); setConnectionError(cause instanceof Error ? cause.message : "Browser connection lost. Retrying.");
        retry = setTimeout(() => void listen(), 1000);
      }
    }
    void listen();
    return () => { active = false; clearTimeout(retry); abort.abort(); setFrame(null); };
  }, [conversationId, dashboardKey, width, apply]);

  useEffect(() => { setUrl(currentTab?.url === "about:blank" ? "" : currentTab?.url ?? ""); }, [currentTab?.url]);

  function act(request: BrowserRequest): Promise<void> {
    const signal = requests.current?.signal;
    manualQueue.current = manualQueue.current.then(async () => {
      if (signal?.aborted) return;
      setError("");
      const next = browserState.parse(await call(request, signal));
      apply(next);
      if (next.state === "closed" || next.state === "disconnected") setFrame(null);
    }).catch(cause => { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Browser action failed."); });
    return manualQueue.current;
  }
  function manual(input: BrowserInput): Promise<void> {
    // Pointer, wheel and keyboard share one queue and one observed page.
    const expected = stateRef.current?.identity;
    const signal = requests.current?.signal;
    manualQueue.current = manualQueue.current.then(async () => {
      const current = stateRef.current;
      if (!signal?.aborted && current?.state === "paused" && expected && JSON.stringify(current.identity) === JSON.stringify(expected)) await call({ action: "input", input, identity: expected }, signal);
    }).catch(cause => { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Browser input failed."); });
    return manualQueue.current;
  }
  async function run<T>(work: () => Promise<T>) {
    setBusy(true); setError("");
    try { return await work(); } catch (cause) { setError(cause instanceof Error ? cause.message : "Browser operation failed."); }
    finally { setBusy(false); }
  }
  async function openSettings() {
    setSettings((value) => !value);
    if (state?.importEnabled) await run(async () => setProfiles(z.array(importProfile).parse(await call({ action: "profiles" })).filter(item => item.browser === "Firefox")));
    if (paused && activeIdentity && state?.source !== "chrome") await run(async () => setSessions(sessionsSchema.parse(await call({ action: "sessions", identity: activeIdentity }))));
  }
  // A pinch on the page makes the browser's window that much smaller (in) or larger (out): the page lays out as it does when a browser zooms.
  function zoomPage(factor: number) {
    if (!paused || !activeIdentity || !state || !Number.isFinite(factor)) return;
    // One factor for both sides, held so neither leaves what the browser takes: the page keeps its shape.
    const { width: w, height: h } = state.viewport;
    const by = Math.min(Math.max(factor, w / 2560, h / 1600), w / 320, h / 240);
    const width = Math.round(w / by), height = Math.round(h / by);
    if (width !== state.viewport.width || height !== state.viewport.height) void act({ action: "viewport", identity: activeIdentity, width, height });
  }
  const visibleFrame = frame && state?.identity && JSON.stringify(frame.identity) === JSON.stringify(state.identity) && connection === "Connected" ? frame : null;

  const open = Boolean(state?.identity);
  const status = connection !== "Connected" ? { text: connection === "Connecting" ? "Connecting…" : `${connection}…`, tone: "bg-muted-foreground/50" }
    : paused ? { text: "You're in control", tone: "bg-warning" }
    : state?.verification ? { text: state.verification.state === "checking" ? "Checking browser" : "Site verification", tone: "bg-warning" }
    : state?.state === "live" ? { text: "Perry has control", tone: "bg-success" }
    : { text: "Not open", tone: "bg-muted-foreground/40" };

  return <section ref={sectionRef} className="flex h-full min-h-0 flex-col text-sm" aria-label="Live browser" data-browser-state={state?.state ?? "loading"} data-browser-revision={state?.identity?.revision}>
    <div className="flex shrink-0 items-center gap-2 px-3 py-2">
      <span className={`size-2 shrink-0 rounded-full ${status.tone}`} aria-hidden />
      <span role="status" className="mr-auto min-w-0 truncate text-xs font-medium text-muted-foreground">{state?.source === "chrome" ? "Chrome · " : state?.nativeWindow && open ? "Desktop · " : ""}{status.text}{state?.loading ? " · Loading" : ""}</span>
      {open && (paused ? <Button size="sm" onClick={() => activeIdentity && void act({ action: "resume", identity: activeIdentity })}><PlayIcon />Resume Perry</Button>
        : <Button size="sm" variant="outline" onClick={() => { setFrame(null); void act({ action: "takeover" }); }}><PauseIcon />Pause & take over</Button>)}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Browser actions" />}><MoreHorizontalIcon /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          {!open && (state?.nativeWindow
            ? <DropdownMenuItem onClick={() => void run(() => act({ action: "start", nativeWindow: false }))}>Open in panel only</DropdownMenuItem>
            : state?.windowAvailable && <DropdownMenuItem onClick={() => void run(() => act({ action: "start", nativeWindow: true }))}>Open in a desktop window</DropdownMenuItem>)}
          {open && activeIdentity && <>
            <DropdownMenuItem disabled={!paused} onClick={() => void act({ action: "viewport", identity: activeIdentity, width: Math.max(320, Math.min(2560, sectionRef.current?.clientWidth ?? 1280)), height: Math.max(240, Math.min(1600, (sectionRef.current?.clientHeight ?? 1020) - 120)) })}>Fit page to panel</DropdownMenuItem>
            <DropdownMenuItem disabled={!paused} onClick={() => void act({ action: "viewport", identity: activeIdentity, width: 1280, height: 900 })}>Desktop viewport (1280 × 900)</DropdownMenuItem>
            <DropdownMenuItem disabled={!paused} onClick={() => void act({ action: "viewport", identity: activeIdentity, width: 390, height: 844 })}>Phone viewport (390 × 844)</DropdownMenuItem>
          </>}
          {state?.importEnabled && !runningChrome && <DropdownMenuItem onClick={() => setImportOpen(true)}>Import from your browser</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => void openSettings()}>Profiles & connections</DropdownMenuItem>
          {open && <DropdownMenuItem disabled={!paused} onClick={() => activeIdentity && void act({ action: "close", identity: activeIdentity })}>{state?.source === "chrome" ? "Disconnect Chrome" : "Close browser"}</DropdownMenuItem>}
          {onClose && <DropdownMenuItem onClick={onClose}>Return to chat</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {open && <div className="shrink-0 border-y bg-muted/30">
      {state && state.tabs.length > 0 && (paused || state.tabs.length > 1) && <div className="flex items-center gap-1 overflow-x-auto px-2 pt-1.5" aria-label="Browser tabs">
        {state.tabs.map((tab) => {
          const current = tab.id === state.identity?.tabId;
          return <span key={tab.id} className={`flex h-7 max-w-44 shrink-0 items-center rounded-md text-xs ${current ? "bg-background shadow-xs ring-1 ring-border" : "text-muted-foreground"}`}>
            <button type="button" disabled={!paused || current} className="min-w-0 truncate px-2.5 py-1 enabled:cursor-pointer enabled:hover:text-foreground" onClick={() => state.identity && void act({ action: "tab", identity: state.identity, tabId: tab.id })}>{tab.title || "New tab"}</button>
            {current && paused && <Button size="icon-xs" variant="ghost" className="mr-0.5 size-5" aria-label="Close current browser tab" onClick={() => state.identity && void act({ action: "closeTab", identity: state.identity })}><XIcon className="size-3" /></Button>}
          </span>;
        })}
        {paused && <Button size="icon-sm" variant="ghost" className="size-7" aria-label="New browser tab" onClick={() => state.identity && void act({ action: "newTab", identity: state.identity })}><PlusIcon /></Button>}
      </div>}
      <form className="flex items-center gap-1 p-1.5" onSubmit={(event) => { event.preventDefault(); if (state?.identity && url) void act({ action: "navigate", identity: state.identity, url: /^https?:\/\//i.test(url) ? url : `https://${url}` }); }}>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Go back" disabled={!paused || !state?.canGoBack} onClick={() => state?.identity && void act({ action: "back", identity: state.identity })}><ArrowLeftIcon /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Go forward" disabled={!paused || !state?.canGoForward} onClick={() => state?.identity && void act({ action: "forward", identity: state.identity })}><ArrowRightIcon /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={state?.loading ? "Stop loading page" : "Reload browser page"} disabled={!paused} onClick={() => state?.identity && void act({ action: state.loading ? "stop" : "reload", identity: state.identity })}>{state?.loading ? <XIcon /> : <RefreshCwIcon />}</Button>
        <Input aria-label="Browser address" value={url} disabled={!paused} onChange={(event) => setUrl(event.target.value)} onFocus={(event) => event.currentTarget.select()} className="h-8 min-w-0 flex-1 rounded-full bg-background px-3 text-xs disabled:opacity-100 disabled:text-muted-foreground" placeholder={paused ? "Type an address" : ""} />
        <Button type="submit" size="icon-sm" variant="ghost" aria-label="Go to address" className={paused && url && url !== currentTab?.url ? "" : "hidden"}><ArrowRightIcon /></Button>
      </form>
    </div>}
    {connectionError && !error && <p role="status" className="border-b p-3 text-muted-foreground">{connectionError}</p>}
    {error && !chromeOpen && <p role="alert" className="border-b p-3 text-destructive">{error}</p>}
    {state?.error && <p role="alert" className="border-b p-3 text-destructive">{state.error}</p>}
    {runningChrome && <p className="border-b bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground"><span className="font-medium text-foreground">Running Chrome.</span> Perry uses only tabs created for this chat. Downloads stay in Chrome’s normal Downloads folder.</p>}
    {state?.verification && <p role="status" className="border-b bg-warning/5 p-3 text-muted-foreground">{paused ? "Complete the site's verification in the page below, then Resume Perry." : state.verification.message}</p>}
    <div className="min-h-0 flex-1 overflow-auto">
      {!open && state ? <div className="flex flex-col items-center px-6 py-14 text-center" data-browser-empty>
        <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground"><GlobeIcon className="size-5" /></span>
        <p className="mt-3 text-sm font-medium">Perry's browser</p>
        <p className="mt-1 max-w-64 text-xs leading-relaxed text-muted-foreground">Perry browses here while you watch. Pause to take over and sign in yourself.</p>
        <Button size="sm" className="mt-4" disabled={busy} onClick={() => void run(() => act({ action: "start" }))}>{busy ? "Opening…" : "Open browser"}</Button>
        {state.importEnabled && <Button size="sm" variant="ghost" className="mt-2" disabled={busy} onClick={() => setImportOpen(true)}>Import from your browser</Button>}
      </div> : visibleFrame && state ? <BrowserPage key={JSON.stringify(state.identity)} image={visibleFrame.image} imageRef={imageRef} title={currentTab?.title || "Browser"} paused={paused} viewport={state.viewport} onInput={manual} onZoom={zoomPage} />
        : <div className="grid w-full place-items-center bg-muted/40 text-xs text-muted-foreground" style={{ aspectRatio: `${state?.viewport.width ?? 1280}/${state?.viewport.height ?? 900}` }}><p className="flex items-center gap-2"><Spinner />{connection !== "Connected" ? `${connection}...` : "Loading page..."}</p></div>}
      {paused && <Collapsible className="px-3 py-1">
        <CollapsibleTrigger render={<Button size="xs" variant="ghost" className="group -ml-2 text-muted-foreground" />}><ChevronRightIcon className="transition-transform group-data-panel-open:rotate-90" />Type into page</CollapsibleTrigger>
        <CollapsibleContent className="pt-2"><form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (typing) { void manual({ type: "text", text: typing }); setTyping(""); } }}>
          <Input type="password" autoComplete="off" value={typing} onChange={(event) => setTyping(event.target.value)} aria-label="Text for the focused browser field" placeholder="Text for the focused page field" className="min-w-0 flex-1" />
          <Button type="submit" size="sm" variant="outline" disabled={!typing}>Type</Button>
        </form></CollapsibleContent>
      </Collapsible>}
      {state?.dialog && <div className="space-y-2 border-t p-3"><p>Page {state.dialog.type}: {state.dialog.message}</p>{state.dialog.type === "prompt" && <Input aria-label="Page dialog response" type="password" autoComplete="off" value={dialogText} onChange={(event) => setDialogText(event.target.value)} className="w-full" />}<Button size="sm" disabled={!paused} onClick={() => state.identity && void act({ action: "dialog", identity: state.identity, accept: true, text: dialogText })}>Accept dialog</Button>{" "}<Button size="sm" variant="outline" disabled={!paused} onClick={() => state.identity && void act({ action: "dialog", identity: state.identity, accept: false })}>Dismiss</Button></div>}
      {state?.upload && paused && <label className="block border-t p-3">Choose a file for this page<Input type="file" className="mt-2 block max-w-full" onChange={(event) => { const file = event.target.files?.[0]; const identity = state.identity; if (!file || !identity) return; void run(async () => { const response = await fetch("/api/browser/upload", { method: "POST", headers: { "x-perry-key": dashboardKey, "x-perry-chat": conversationId, "x-browser-identity": JSON.stringify(identity), "x-file-name": encodeURIComponent(file.name) }, body: file }); const result: unknown = await response.json(); if (!response.ok) throw new Error(z.object({ error: z.string() }).parse(result).error); apply(browserState.parse(result)); }); }} /></label>}
      {!!state?.downloads.length && <div className="border-t p-3"><p className="font-medium">Downloads</p>{state.downloads.map((download) => <p key={download.id} className="break-words">{download.name} · {download.state === "completed" ? "Saved to this chat’s Files" : download.state}</p>)}</div>}
      {settings && <div className="space-y-3 border-t p-3">
        {!runningChrome && <BrowserProfiles call={call} changed={value => apply(browserState.parse(value))} />}
        <div className="flex items-center justify-between"><p className="font-medium">Connections</p><Button size="icon-sm" variant="ghost" aria-label="Close connections" onClick={() => setSettings(false)}><XIcon /></Button></div>
        {state?.identity && <label className="flex items-center gap-2 text-xs"><Checkbox checked={state.private} disabled={!paused} onCheckedChange={(checked) => activeIdentity && void act({ action: "privacy", identity: activeIdentity, private: checked })} /><span>Hide agent screenshots<InfoTip>Perry can still read page text after you resume.</InfoTip></span></label>}
        {!state?.importEnabled ? <p className="text-xs text-muted-foreground">Open Perry locally to connect your browser.</p> : <>
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-xs font-medium">Use running Chrome</p>
            {runningChrome ? <>
              <p className="text-xs leading-relaxed text-muted-foreground">Your signed-in accounts are available in this chat’s Chrome tabs. Disconnecting leaves Chrome and its tabs open.</p>
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-10" disabled={!paused || busy} onClick={() => activeIdentity && void run(() => act({ action: "close", identity: activeIdentity }))}>Disconnect Chrome</Button>
            </> : <>
              <p className="text-xs leading-relaxed text-muted-foreground">Use your signed-in accounts in separate Chrome tabs.</p>
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-10" disabled={busy} onClick={() => { setError(""); setChromeOpen(true); }}>Use running Chrome</Button>
            </>}
          </div>
          {profiles.length > 0 && state?.source !== "chrome" && <Collapsible>
          <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="group -ml-2" />}><ChevronRightIcon className="group-data-panel-open:rotate-90" />Import from Firefox</CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pt-2">
          <Select value={profile || null} items={profiles.map((item) => ({ value: item.id, label: `${item.browser} · ${item.label}` }))} onValueChange={(value) => { if (typeof value === "string") { setProfile(value); setPreview(null); setConfirmed(false); } }}>
            <SelectTrigger aria-label="Source browser profile" className="w-full"><SelectValue placeholder="Firefox profile" /></SelectTrigger>
            <SelectContent alignItemWithTrigger={false} className="max-w-80">{profiles.map((item) => <SelectItem key={item.id} value={item.id} disabled={!item.supported}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={!profile || !paused || busy} onClick={() => void run(async () => { const next = importPreview.parse(await call({ action: "previewImport", profileId: profile })); setPreview(next); const here = currentTab?.url && /^https?:/.test(currentTab.url) ? new URL(currentTab.url).hostname : ""; setSelected(next.sites.filter((site) => site.site === here && site.supported).map((site) => site.site)); setConfirmed(false); setResults([]); })}>Preview sites</Button>
          {profiles.every(item => !item.supported) && <p className="text-xs text-muted-foreground">Close Firefox to use its profile.</p>}
          {preview && <>
            <Button size="sm" variant="ghost" onClick={() => { setSelected(preview.sites.filter((site) => site.supported).map((site) => site.site)); setConfirmed(false); }}>Select all supported sites</Button>
            <div className="max-h-60 space-y-2 overflow-auto">{preview.sites.map((site) => <label key={site.site} className="flex items-start gap-2"><Checkbox className="mt-1" disabled={!site.supported} checked={selected.includes(site.site)} onCheckedChange={(checked) => { setSelected((items) => checked ? [...items, site.site] : items.filter((item) => item !== site.site)); setConfirmed(false); }} /><span className="min-w-0 flex-1"><span className="block break-all">{site.site}</span><span className="block text-xs leading-relaxed text-muted-foreground">{site.supported} supported · {site.expired} expired · {site.unsupported} unsupported · {site.replaces} destination cookies replaced</span></span></label>)}</div>
            <label className="flex items-start gap-2 text-xs"><Checkbox className="mt-0.5" checked={confirmed} onCheckedChange={setConfirmed} /><span>Allow {selected.length} sites and replace their sessions.</span></label>
            <Button size="sm" disabled={!confirmed || !selected.length || busy || !paused} onClick={() => activeIdentity && void run(async () => { setResults(importResult.parse(await call({ action: "import", identity: activeIdentity, ticket: preview.ticket, sites: selected, confirmed: true }))); setPreview(null); setConfirmed(false); setSessions(sessionsSchema.parse(await call({ action: "sessions", identity: activeIdentity }))); })}>Import</Button>
          </>}
          </CollapsibleContent></Collapsible>}
        </>}
        {results.map((result) => <p key={result.site} role="status" className="text-xs">{result.site} · {result.status} ({result.count}): {result.note}</p>)}
        {!!sessions.length && state?.source !== "chrome" && <><p className="font-medium">Imported sites</p>{sessions.map((item) => <div key={item.site} className="flex items-center justify-between gap-2"><p className="truncate text-xs">{item.site}</p><Button size="sm" variant="outline" disabled={!paused || busy} onClick={() => activeIdentity && void run(async () => { await call({ action: "removeSession", identity: activeIdentity, site: item.site }); setSessions((items) => items.filter((entry) => entry.site !== item.site)); })}>Remove</Button></div>)}</>}
      </div>}
    </div>
    <Dialog open={chromeOpen} onOpenChange={setChromeOpen}>
      <DialogContent data-browser-chrome-setup className="[&>[data-slot=dialog-close]]:min-h-11 [&>[data-slot=dialog-close]]:min-w-11">
        <DialogHeader className="pr-12">
          <DialogTitle>Use running Chrome</DialogTitle>
          <DialogDescription>Perry creates separate tabs in your signed-in browser, without importing your profile.</DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed">
          <li>In Chrome 144 or newer, open <code className="break-all text-xs">chrome://inspect/#remote-debugging</code> and enable remote debugging.</li>
          <li>Connect below and allow Chrome’s connection prompt.</li>
        </ol>
        <p className="text-xs leading-relaxed text-muted-foreground">Downloads stay in Chrome, outside Perry’s Files. Disconnecting leaves Chrome and its tabs open.</p>
        {open && <p className="text-sm text-muted-foreground">Close Perry’s browser before connecting Chrome.</p>}
        {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button className="min-h-11 sm:min-h-10" disabled={busy || open || !state?.importEnabled} onClick={() => void run(async () => {
            const next = browserState.parse(await call({ action: "connectChrome" }, requests.current?.signal));
            apply(next); setChromeOpen(false);
          })}>{busy ? "Connecting…" : "Connect Chrome"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {importOpen && <BrowserImportDialog key={conversationId} open onOpenChange={setImportOpen} state={state} call={call} apply={apply} />}
  </section>;
}
