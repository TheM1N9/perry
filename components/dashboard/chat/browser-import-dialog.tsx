"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { browserState, nativeImportProfiles, type BrowserRequest, type BrowserState, type NativeImportChoices } from "@/lib/browser-protocol";

const result = z.object({ state: browserState, imported: z.object({ cookies: z.number(), passwords: z.number(), history: z.number(), extensions: z.number() }) });
type Found = z.infer<typeof nativeImportProfiles>;
type Profile = Found["profiles"][number];
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const kinds: Array<{ key: keyof NativeImportChoices; name: string; why: string; count: (profile: Profile) => string | null }> = [
  { key: "cookies", name: "Signed-in sessions", why: "Stay signed in to your sites.", count: p => p.cookies === null ? null : `${plural(p.cookies, "cookie")} · ${plural(p.sites ?? 0, "site")}` },
  { key: "passwords", name: "Saved passwords", why: "Fill your logins in Perry’s browser.", count: p => p.passwords === null ? null : plural(p.passwords, "password") },
  { key: "history", name: "History", why: "Find pages you visited before.", count: p => p.history === null ? null : plural(p.history, "page") },
  { key: "extensions", name: "Extensions", why: "Only compatible ones come across.", count: p => p.extensions === null ? null : plural(p.extensions, "extension") },
];
const where = { mac: "on this Mac", windows: "on this PC", linux: "on Linux" } as const;

export function BrowserImportDialog({ open, onOpenChange, state, call, apply }: { open: boolean; onOpenChange: (open: boolean) => void; state: BrowserState | null; call: (request: BrowserRequest) => Promise<unknown>; apply: (state: BrowserState) => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const [profile, setProfile] = useState("");
  const [choices, setChoices] = useState<NativeImportChoices>({ cookies: true, passwords: true, history: false, extensions: false });
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true); setError(""); setFound(null); setProfile("");
    void call({ action: "nativeProfiles" }).then(value => {
      if (cancelled) return;
      const next = nativeImportProfiles.parse(value); setFound(next); setProfile(next.profiles[0]?.id ?? "");
    }).catch(cause => { if (!cancelled) setError(cause instanceof Error ? cause.message : "Couldn't find your browsers."); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, call]);
  const source = found?.profiles.find(item => item.id === profile);
  const can = (key: keyof NativeImportChoices) => !!found?.copies[key] && !!source && source[key] !== 0;
  const chosen = kinds.filter(kind => choices[kind.key] && can(kind.key));
  const canImport = !!found && Object.values(found.copies).some(Boolean);
  async function importData() {
    if (!source) return;
    setBusy(true); setError("");
    try {
      // Importing needs Perry's browser open with the owner in control, so the button does that itself.
      const current = state?.identity && state.state === "paused" ? state : browserState.parse(await call({ action: state?.identity ? "takeover" : "start" }));
      if (!current.identity) throw new Error("Perry's browser didn't open. Try again.");
      const picked: NativeImportChoices = { cookies: false, passwords: false, history: false, extensions: false };
      for (const kind of chosen) picked[kind.key] = true;
      const next = result.parse(await call({ action: "nativeImport", identity: current.identity, profileId: source.id, choices: picked, confirmed: true }));
      apply(next.state);
      toast.success(`Imported ${chosen.map(kind => kind.key === "cookies" ? plural(next.imported.cookies, "cookie") : kind.key === "history" ? plural(next.imported.history, "page") : plural(next.imported[kind.key], kind.key.slice(0, -1))).join(", ")}.`);
      onOpenChange(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Import failed."); }
    finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto sm:max-w-md" showCloseButton={!busy}>
      <DialogHeader><DialogTitle>Import from your browser</DialogTitle><DialogDescription>Perry copies what you choose into its own browser. Your browser stays as it is.</DialogDescription></DialogHeader>
      {loading && <p className="text-sm text-muted-foreground">Looking for your browsers…</p>}
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {found && !found.profiles.length && !error && <p className="text-sm text-muted-foreground">Perry found no browser profile to import from {where[found.platform]}.</p>}
      {found && found.profiles.length > 0 && <>
        <RadioGroup aria-label="Profile to import from" value={profile} onValueChange={value => setProfile(String(value))} className="gap-1.5">
          {found.profiles.map(item => <RadioGroupCard key={item.id} value={item.id} disabled={busy} className="items-center p-3">
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.label}</span><span className="block truncate text-xs text-muted-foreground">{item.browser}{item.account ? ` · ${item.account}` : ""}</span></span>
          </RadioGroupCard>)}
        </RadioGroup>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">What to copy</p>
          <div className="divide-y rounded-lg border px-3">{kinds.map(kind => {
            const supported = found.copies[kind.key], count = source ? kind.count(source) : null, empty = !!source && source[kind.key] === 0;
            const note = !supported ? (found.platform === "linux" ? "Not available on Linux yet" : "Can’t be copied " + where[found.platform] + " yet") : count === null ? "Couldn’t be read. Quit the browser and reopen this." : empty ? "None found" : count;
            return <label key={kind.key} className="flex items-center gap-3 py-2.5">
              <span className="min-w-0 flex-1"><span id={`browser-import-${kind.key}`} className="block text-sm">{kind.name}</span><span className="block text-xs text-muted-foreground">{supported && !empty && count ? `${kind.why} ${note}` : note}</span></span>
              <Switch aria-labelledby={`browser-import-${kind.key}`} checked={choices[kind.key] && can(kind.key)} disabled={busy || !can(kind.key)} onCheckedChange={checked => setChoices(value => ({ ...value, [kind.key]: checked }))} />
            </label>;
          })}</div>
        </div>
        {canImport && source && <p className="text-xs leading-relaxed text-muted-foreground">Quit {source.browser} first. This replaces the same kind of data already in Perry’s browser.{found.platform === "mac" ? ` macOS will ask you to allow access to ${source.browser}’s saved key.` : found.platform === "windows" ? " Windows may ask you to approve access to protected data." : ""}</p>}
        {found.platform === "linux" && <p className="text-xs leading-relaxed text-muted-foreground">Importing isn’t available on Linux yet. Sign in once in Perry’s browser and it stays signed in.</p>}
      </>}
      <DialogFooter><Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || loading || !source || !chosen.length || !canImport} onClick={() => void importData()}>{busy ? "Importing…" : chosen.length ? `Import ${plural(chosen.length, "item")}` : "Import"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
