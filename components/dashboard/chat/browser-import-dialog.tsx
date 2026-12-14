"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { BrowserExport, ImportFileRequest } from "@/lib/browser-export";
import { chooseDesktopPages, macBrowsers } from "./browser-desktop-pages";
import { readBrowserExport } from "./browser-export";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { browserState, nativeImportProfiles, type BrowserRequest, type BrowserState, type NativeImportChoices } from "@/lib/browser-protocol";

const result = z.object({ state: browserState, imported: z.object({ bookmarks: z.number(), cookies: z.number(), passwords: z.number(), history: z.number(), extensions: z.number() }) });
type Found = z.infer<typeof nativeImportProfiles>;
type Profile = Found["profiles"][number];
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const kinds: Array<{ key: keyof NativeImportChoices; name: string; why: string; count: (profile: Profile) => string | null }> = [
  { key: "cookies", name: "Signed-in sessions", why: "Stay signed in to your sites.", count: p => p.cookies === null ? null : `${plural(p.cookies, "cookie")} · ${plural(p.sites ?? 0, "site")}` },
  { key: "passwords", name: "Saved passwords", why: "Fill your logins in Perry’s browser.", count: p => p.passwords === null ? null : plural(p.passwords, "password") },
  { key: "bookmarks", name: "Bookmarks", why: "Copy web links and folders.", count: p => p.bookmarks === null ? null : plural(p.bookmarks, "bookmark") },
  { key: "history", name: "History", why: "Find pages you visited before.", count: p => p.history === null ? null : plural(p.history, "page") },
  { key: "extensions", name: "Extensions", why: "Only compatible ones come across.", count: p => p.extensions === null ? null : plural(p.extensions, "extension") },
];
const where = { mac: "on this Mac", windows: "on this PC", linux: "on Linux" } as const;

export function BrowserImportDialog({ open, onOpenChange, state, call, apply }: { open: boolean; onOpenChange: (open: boolean) => void; state: BrowserState | null; call: (request: BrowserRequest | ImportFileRequest) => Promise<unknown>; apply: (state: BrowserState) => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const [fileMode, setFileMode] = useState(false);
  const [data, setData] = useState<BrowserExport | null>(null);
  const [pickedBrowser, setPickedBrowser] = useState("");
  const [reading, setReading] = useState(false);
  const [profile, setProfile] = useState("");
  const [choices, setChoices] = useState<NativeImportChoices>({ bookmarks: false, cookies: true, passwords: true, history: false, extensions: false });
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setData(null); setPickedBrowser(""); setFileMode(false); setLoading(true); setError(""); setFound(null); setProfile("");
    void call({ action: "nativeProfiles" }).then(value => {
      if (cancelled) return;
      const next = nativeImportProfiles.parse(value); setFound(next); setFileMode(!next.profiles.length); setProfile(next.profiles[0]?.id ?? "");
    }).catch(cause => {
      if (cancelled) return;
      setFileMode(true);
      setError(cause instanceof Error ? cause.message : "Couldn't find your browsers.");
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, call]);
  const source = found?.profiles.find(item => item.id === profile);
  const can = (key: keyof NativeImportChoices) => !!found?.copies[key] && !!source && source[key] !== 0 && (key !== "bookmarks" || source.bookmarks !== null);
  const chosen = kinds.filter(kind => choices[kind.key] && can(kind.key));
  const selected = fileMode ? data ? [data.kind] : [] : chosen.map(kind => kind.key);
  const protectedData = selected.includes("cookies") || selected.includes("passwords");
  const desktop = !loading && typeof window !== "undefined" && typeof window.chooseBrowserPages === "function";
  async function choose(browser: typeof macBrowsers[number]) {
    setData(null); setError(""); setPickedBrowser(""); setReading(true); setFileMode(true);
    try {
      const pages = await chooseDesktopPages(browser);
      if (pages) { setPickedBrowser(browser); setData(pages); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t read that profile."); }
    finally { setReading(false); }
  }
  async function preview(file?: File) {
    setData(null); setError(""); setPickedBrowser("");
    if (!file) return;
    setReading(true);
    try { setData(await readBrowserExport(file)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t read the export."); }
    finally { setReading(false); }
  }
  async function importData() {
    if (!selected.length) return;
    setBusy(true); setError("");
    try {
      // Importing needs Perry's browser open with the owner in control, so the button does that itself.
      const current = state?.identity && state.state === "paused" ? state : browserState.parse(await call({ action: state?.identity ? "takeover" : "start" }));
      if (!current.identity) throw new Error("Perry's browser didn't open. Try again.");
      const picked: NativeImportChoices = { bookmarks: false, cookies: false, passwords: false, history: false, extensions: false };
      for (const kind of chosen) picked[kind.key] = true;
      const next = result.parse(await call(fileMode && data
        ? { action: "importFile", identity: current.identity, data, confirmed: true }
        : { action: "nativeImport", identity: current.identity, profileId: profile, choices: picked, confirmed: true }));
      apply(next.state);
      toast.success(`Imported ${selected.map(key => plural(next.imported[key], key === "history" ? "page" : key.slice(0, -1))).join(", ")}.`);
      onOpenChange(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Import failed."); }
    finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto sm:max-w-md" showCloseButton={!busy}>
      <DialogHeader><DialogTitle>Import from your browser</DialogTitle><DialogDescription>Perry copies what you choose into its own browser. Your browser stays as it is.</DialogDescription></DialogHeader>
      {loading && <p className="text-sm text-muted-foreground">Looking for your browsers…</p>}
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {found && found.blocked.length > 0 && <output className="block text-sm text-muted-foreground">
        Perry couldn’t read {found.blocked.join(", ")}. {found.blockedReason ? found.blockedReason + " " : ""}
        {desktop ? "You can also choose a file directly in Perry.app below." : "You can also use an exported file below."}
      </output>}
      {found && !found.blocked.length && found.blockedReason && <output className="block text-sm text-muted-foreground">Some counts are unknown. {found.blockedReason}</output>}
      {desktop && <div className="space-y-2">
        <p className="text-sm font-medium">Choose bookmarks or history on this Mac</p>
        <p className="text-xs leading-relaxed text-muted-foreground">Quit the browser, then choose Bookmarks or History from its profile. For Safari choose Bookmarks.plist or History.db. Safari sessions and iCloud Keychain passwords can’t be imported.</p>
        <div className="flex flex-wrap gap-2">{macBrowsers.map(browser =>
          <Button key={browser} variant="outline" size="sm" disabled={busy || reading} onClick={() => void choose(browser)}>{browser}</Button>
        )}</div>
      </div>}
      {found && found.profiles.length > 0 && <Button variant="outline" disabled={busy || reading} onClick={() => { setData(null); setPickedBrowser(""); setError(""); setFileMode(!fileMode); }}>
        {fileMode ? "Choose a browser profile" : "Use an exported file"}
      </Button>}
      {fileMode && <div className="space-y-3 text-sm">
        {!pickedBrowser && <><label className="block">Bookmarks HTML or Safari history JSON
          <Input className="mt-2" type="file" accept=".html,.htm,.json" disabled={busy || reading} onChange={event => void preview(event.target.files?.[0])} />
        </label>
        <p className="text-xs leading-relaxed text-muted-foreground">Export bookmarks as HTML from your browser’s bookmark manager. In Safari, choose File → Export Browsing Data to File, select only bookmarks or history, then unzip the download.{!desktop && " Perry can’t import Safari passwords from iCloud Keychain or Safari sessions."}</p></>}
        {reading && <output className="block">Waiting for the file…</output>}
        {data && <output className="block">{pickedBrowser ? `From ${pickedBrowser} · ` : "Quit the source browser before importing. "}{data.kind === "bookmarks" ? plural(data.items.length, "bookmark") : plural(data.items.length, "visit")} will replace the {data.kind} in Perry’s browser.</output>}
        {pickedBrowser && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setPickedBrowser(""); setData(null); }}>Use an exported file</Button>}
      </div>}
      {found && !fileMode && found.profiles.length > 0 && <>
        <RadioGroup aria-label="Profile to import from" value={profile} onValueChange={value => setProfile(String(value))} className="gap-1.5">
          {found.profiles.map(item => <RadioGroupCard key={item.id} value={item.id} disabled={busy} className="items-center p-3">
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.label}</span><span className="block truncate text-xs text-muted-foreground">{item.browser}{item.account ? ` · ${item.account}` : ""}</span></span>
          </RadioGroupCard>)}
        </RadioGroup>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">What to copy</p>
          <div className="divide-y rounded-lg border px-3">{kinds.map(kind => {
            const supported = found.copies[kind.key], count = source ? kind.count(source) : null, empty = !!source && source[kind.key] === 0;
            const note = !supported ? (found.platform === "linux" ? "Not available on Linux yet" : "Can’t be copied " + where[found.platform] + " yet") : count === null ? kind.key === "bookmarks" ? "Export bookmarks as HTML and use an exported file." : "Couldn’t be read. Quit the browser and reopen this." : empty ? "None found" : count;
            return <label key={kind.key} className="flex items-center gap-3 py-2.5">
              <span className="min-w-0 flex-1"><span id={`browser-import-${kind.key}`} className="block text-sm">{kind.name}</span><span className="block text-xs text-muted-foreground">{supported && !empty && count ? `${kind.why} ${note}` : note}</span></span>
              <Switch aria-labelledby={`browser-import-${kind.key}`} checked={choices[kind.key] && can(kind.key)} disabled={busy || !can(kind.key)} onCheckedChange={checked => setChoices(value => ({ ...value, [kind.key]: checked }))} />
            </label>;
          })}</div>
        </div>
        {source && <p className="text-xs leading-relaxed text-muted-foreground">Quit {source.browser} first. This replaces the same kind of data already in Perry’s browser.{protectedData && (found.platform === "mac" ? ` macOS will ask you to allow access to ${source.browser}’s saved key${selected.includes("passwords") ? ". It may also ask for Perry’s browser’s key, so Perry’s browser can fill your passwords" : ""}.` : found.platform === "windows" ? " Windows may ask you to approve access to protected data." : "")}</p>}
      </>}
      <DialogFooter><Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || reading || loading || !selected.length} onClick={() => void importData()}>{busy ? "Importing…" : fileMode && data ? `Import ${data.kind}` : selected.length ? `Import ${plural(selected.length, "item")}` : "Import"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
