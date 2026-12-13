"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { errorText } from "@/lib/format";
import { ENGINE_LABELS, RUNNABLE_ENGINES, type EngineKind } from "@/convex/lib/engines";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { TEMPLATES_MAX, TEMPLATE_GUIDANCE_MAX, TEMPLATE_LABEL_MAX } from "@/convex/lib/meetings";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, ListSkeleton, RelativeTime, Section, SettingRow, SettingRows } from "../common";
import { ProviderIcon } from "../provider-icon";
import { isConnected } from "./engine-default";

/**
 * Meeting notes and transcription, in Settings; apart from the Meetings screen so Settings loads without its editors.
 * `groqKey` is the Groq speech key's row, which Settings makes (it would be a circular import here).
 */
export function MeetingSettings({ groqKey }: { groqKey?: ReactNode }) {
  const { dashboardKey: key } = useSession();
  const settings = useQuery(api.meetings.settings, { key });
  const save = useMutation(api.meetings.setSettings);
  return <>
    <Section title="Transcription" tip="Used for your next recording and when you talk to the desktop pet. Local keeps audio on this computer; Groq sends it to the cloud.">
      {settings ? <SpeechSettings key={JSON.stringify(settings.speech)} speech={settings.speech} /> : <ListSkeleton rows={2} />}
      {groqKey}
    </Section>
    <Section title="Meetings">
      <SettingRows>
        {([
          ["headsUp", "Meeting heads-ups", "For Google Calendar and Outlook meetings connected in Apps & skills. You choose when to listen."],
          ["notice", "Notice calls", "Asks when another app uses the microphone. Listening always needs your click."],
        ] as const).map(([field, label, tip]) => (
          <SettingRow key={field} label={label} htmlFor={`meeting-${field}`} tip={tip}
            control={<Switch id={`meeting-${field}`} checked={settings?.[field] ?? true} disabled={!settings}
              onCheckedChange={(value) => void save({ key, [field]: value }).catch((error) => toast.error(errorText(error)))} />} />
        ))}
        <NotesEngine engine={settings?.engine} />
      </SettingRows>
    </Section>
    <Section title="Who said what" tip="Perry tells the voices on a call apart, on this computer. Name someone once and he can name them next time.">
      <SettingRows>
        <SettingRow label="Remember voices" htmlFor="meeting-voiceMemory" description="Voices stay on this computer: never synced to your phone or the cloud, and never sent to an engine."
          control={<Switch id="meeting-voiceMemory" checked={settings?.voiceMemory ?? true} disabled={!settings}
            onCheckedChange={(value) => void save({ key, voiceMemory: value }).catch((error) => toast.error(errorText(error)))} />} />
      </SettingRows>
      <RememberedVoices />
    </Section>
    <Section title="Note templates" tip="How Perry lays out a call's notes. Pick one when a call starts or when you write it up again. The built-in ones stay as they are; add your own beside them.">
      <Templates />
    </Section>
  </>;
}

/** The people Perry knows by voice, as names only: the voiceprints are on the computer and are not sent here. */
function RememberedVoices() {
  const { dashboardKey: key } = useSession();
  const read = useAction(api.speakers.voices, { refresh: false });
  const forget = useAction(api.speakers.forgetVoice);
  const forgetAll = useAction(api.speakers.forgetAllVoices);
  const [voices, setVoices] = useState<Awaited<ReturnType<typeof read>> | null | undefined>(undefined);
  const refresh = useCallback(() => read({ key }).then(setVoices, () => setVoices(null)), [read, key]);
  useEffect(() => { void refresh(); }, [refresh]);
  if (voices === undefined) return <ListSkeleton rows={1} />;
  if (voices === null) return <p className="py-3 text-sm text-muted-foreground">Couldn’t read the remembered voices on this computer.</p>;
  const people = [...(voices.owner ? [{ name: "You", seconds: voices.owner.seconds, at: voices.owner.at, owner: true }] : []), ...voices.people.map((person) => ({ ...person, owner: false }))];
  if (!people.length) return <p className="py-3 text-sm text-muted-foreground">No voices remembered yet. Name a speaker in a meeting’s transcript.</p>;
  return <div className="py-2">
    <ul className="divide-y">
      {people.map((person) => <li key={person.owner ? "@you" : person.name} className="flex items-center gap-3 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate">{person.name}</span>
        <span className="text-xs text-muted-foreground">learned <RelativeTime at={person.at} /></span>
        <ActionButton size="sm" variant="ghost" aria-label={`Forget ${person.name}'s voice`} action={async () => { await forget({ key, ...(person.owner ? {} : { name: person.name }) }); await refresh(); }}>Delete</ActionButton>
      </li>)}
    </ul>
    <div className="flex justify-end pt-2">
      <ActionButton size="sm" variant="outline" confirm={{ title: "Delete all remembered voices?", body: "Perry forgets every voice, including those kept from past meetings. This can’t be undone.", label: "Delete all" }} action={async () => { await forgetAll({ key }); await refresh(); toast.success("All remembered voices deleted."); }}>Delete all</ActionButton>
    </div>
  </div>;
}

type Draft = { id?: string; label: string; guidance: string };

/** The built-in templates, read only, and the owner's own, which can be added, changed and deleted. */
function Templates() {
  const { dashboardKey: key } = useSession();
  const choices = useQuery(api.meetings.templates, { key });
  const save = useMutation(api.meetings.saveTemplate);
  const remove = useMutation(api.meetings.removeTemplate);
  const [draft, setDraft] = useState<Draft | null>(null);
  if (!choices) return <ListSkeleton rows={4} />;
  const own = choices.filter((item) => item.custom).length;
  return <div className="grid gap-3">
    <ul className="divide-y rounded-lg border">
      {choices.map((item) => <li key={item.id} className="flex items-start gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{item.label}{!item.custom && <span className="ml-2 text-xs font-normal text-muted-foreground">Built in</span>}</p>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.guidance}</p>
        </div>
        {item.custom && <>
          <Button size="sm" variant="ghost" onClick={() => setDraft({ id: item.id, label: item.label, guidance: item.guidance })}>Edit</Button>
          <ActionButton size="sm" variant="ghost" className="text-destructive" confirm={{ title: `Delete “${item.label}”?`, body: "Calls that were going to use it are written up as General. Notes already written stay as they are.", label: "Delete" }}
            action={() => remove({ key, id: item.id })}>Delete</ActionButton>
        </>}
      </li>)}
    </ul>
    {draft ? <div className="grid gap-2 rounded-lg border p-3">
      <Input aria-label="Template name" placeholder="Name, such as Customer interview" value={draft.label} maxLength={TEMPLATE_LABEL_MAX} onChange={(event) => setDraft({ ...draft, label: event.target.value })} className="text-base sm:text-sm" />
      <Textarea aria-label="How the notes should be laid out" placeholder="Sections: Context, What they said about the problem, Quotes worth keeping, and Next steps. Leave out any section with nothing in it." value={draft.guidance}
        maxLength={TEMPLATE_GUIDANCE_MAX} onChange={(event) => setDraft({ ...draft, guidance: event.target.value })} className="min-h-28 text-base sm:text-sm" />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-xs tabular-nums text-muted-foreground">{draft.guidance.length}/{TEMPLATE_GUIDANCE_MAX}</span>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
        <ActionButton size="sm" disabled={!draft.label.trim() || !draft.guidance.trim()} action={async () => { await save({ key, ...draft }); setDraft(null); }}>Save template</ActionButton>
      </div>
    </div> : <div className="flex justify-end">
      <Button size="sm" variant="outline" disabled={own >= TEMPLATES_MAX} onClick={() => setDraft({ label: "", guidance: "" })}>New template</Button>
    </div>}
  </div>;
}

const SELECT = "h-11 w-64 max-w-full min-w-0 rounded-md border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-ring md:pointer-fine:h-9 md:pointer-fine:text-sm";

function SpeechSettings({ speech }: { speech: { provider: "local" | "groq"; model: "small" | "large-v3-turbo"; language: string; vocabulary: string } }) {
  const { dashboardKey: key } = useSession();
  const save = useMutation(api.meetings.setSettings);
  const [draft, setDraft] = useState(speech);
  return <SettingRows>
    <SettingRow label="Speech model" htmlFor="speech-provider"
      tip="Local models download once, then work offline. Large v3 Turbo is more accurate but uses more memory."
      description={draft.provider === "groq" ? "Billed by Groq. Needs a Groq speech key." : undefined}
      control={<select id="speech-provider" aria-describedby={draft.provider === "groq" ? "speech-provider-description" : undefined} value={draft.provider === "groq" ? "groq" : draft.model} onChange={(event) => {
        const choice = event.target.value;
        setDraft({ ...draft, provider: choice === "groq" ? "groq" : "local", model: choice === "large-v3-turbo" ? "large-v3-turbo" : "small", language: choice !== "groq" && draft.language === "auto" ? "en" : draft.language });
      }} className={SELECT}><option value="small">Whisper Small (local)</option><option value="large-v3-turbo">Whisper Large v3 Turbo (local)</option><option value="groq">Whisper Large v3 (Groq cloud)</option></select>} />
    <SettingRow label="Language" htmlFor="speech-language"
      control={<select id="speech-language" value={draft.language} onChange={(event) => setDraft({ ...draft, language: event.target.value })} className={SELECT}>{draft.provider === "groq" && <option value="auto">Detect automatically</option>}{[["en", "English"], ["hi", "Hindi"], ["te", "Telugu"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["ja", "Japanese"], ["zh", "Chinese"]].map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select>} />
    {draft.provider === "groq" && (
      <SettingRow label="Names and vocabulary" htmlFor="speech-vocabulary">
        <Textarea id="speech-vocabulary" value={draft.vocabulary} maxLength={800} onChange={(event) => setDraft({ ...draft, vocabulary: event.target.value })} placeholder="Perry, product names, people…" className="mt-2 text-base md:text-sm" />
      </SettingRow>
    )}
    <div data-slot="setting-row" className="flex justify-end py-3">
      <ActionButton size="sm" variant="outline" disabled={JSON.stringify(draft) === JSON.stringify(speech)} action={() => save({ key, speech: draft })}>Save speech settings</ActionButton>
    </div>
  </SettingRows>;
}

/**
 * The engine that writes calls up, among the connected ones; "Default engine" follows Settings → Engines. When it is
 * busy, out of its plan or signed out, the runner hands the write-up to the next one able (runner/index.ts).
 */
function NotesEngine({ engine }: { engine: EngineKind | null | undefined }) {
  const { dashboardKey: key } = useSession();
  const computers = useQuery(api.engines.list, { key });
  const fallback = useQuery(api.dashboard.getDefaultEngine, { key });
  const save = useMutation(api.meetings.setSettings).withOptimisticUpdate((store, args) => {
    const now = store.getQuery(api.meetings.settings, { key: args.key });
    if (now && args.engine !== undefined) store.setQuery(api.meetings.settings, { key: args.key }, { ...now, engine: args.engine });
  });
  const connected = new Set(computers?.flatMap((computer) => computer.engines.filter(isConnected).map((item) => item.kind)) ?? []);
  // The chosen one stays listed, signed out or not, so the setting never reads as something it isn't.
  const kinds = RUNNABLE_ENGINES.filter((kind) => connected.has(kind) || kind === engine).sort((a, b) => ENGINE_LABELS[a].localeCompare(ENGINE_LABELS[b]));
  const items = [{ value: "default", label: fallback ? `Default engine (${ENGINE_LABELS[fallback]})` : "Default engine" }, ...kinds.map((kind) => ({ value: kind, label: ENGINE_LABELS[kind] }))];
  const choose = (value: string | null) => {
    if (!value) return;
    const next = value === "default" ? null : value as EngineKind;
    if (next === (engine ?? null)) return;
    void save({ key, engine: next }).then(
      () => toast.success(next ? `${ENGINE_LABELS[next]} writes your meeting notes now.` : "Your default engine writes your meeting notes now."),
      (error) => toast.error(`Couldn't change who writes meeting notes. ${errorText(error)}`),
    );
  };
  return (
    <SettingRow label="Write notes with" htmlFor="meeting-engine"
      tip="The engine that writes up each call. If it's busy, out of its plan or signed out, the next connected engine writes it instead."
      control={
        <Select modal={false} items={items} value={engine ?? "default"} onValueChange={choose} disabled={engine === undefined || computers === undefined}>
          <SelectTrigger id="meeting-engine" aria-label="Write notes with" className="min-h-11 w-56 sm:min-h-9">
            <SelectValue>{() => engine ? <><ProviderIcon engine={engine} aria-hidden />{ENGINE_LABELS[engine]}</> : items[0].label}</SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="end">
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.value !== "default" && <ProviderIcon engine={item.value as EngineKind} aria-hidden />}
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      } />
  );
}
