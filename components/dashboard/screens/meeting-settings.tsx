"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { errorText } from "@/lib/format";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton } from "../common";

/** Meeting notes and transcription, in Settings; apart from the Meetings screen so Settings loads without its editors. */
export function MeetingSettings() {
  const { dashboardKey: key } = useSession();
  const settings = useQuery(api.meetings.settings, { key });
  const save = useMutation(api.meetings.setSettings);
  return <div className="mt-5 space-y-4">
    {settings && <SpeechSettings key={JSON.stringify(settings.speech)} speech={settings.speech} />}
    {([
    ["headsUp", "Meeting heads-ups", "Suggest taking notes for upcoming Google Calendar and Outlook meetings connected through Composio. You choose when to listen."],
    ["notice", "Notice calls", "Ask to listen when another app uses the microphone. Listening always needs your click."],
  ] as const).map(([field, label, detail]) => <div key={field} className="flex items-start gap-3">
    <Switch id={`meeting-${field}`} checked={settings?.[field] ?? true} disabled={!settings} className="mt-0.5" onCheckedChange={(value) => void save({ key, [field]: value }).catch((error) => toast.error(errorText(error)))} />
    <div className="text-sm"><label htmlFor={`meeting-${field}`} className="font-medium">{label}</label><p className="mt-0.5 text-pretty text-muted-foreground">{detail}</p></div>
  </div>)}</div>;
}

function SpeechSettings({ speech }: { speech: { provider: "local" | "groq"; model: "small" | "large-v3-turbo"; language: string; vocabulary: string } }) {
  const { dashboardKey: key } = useSession();
  const save = useMutation(api.meetings.setSettings);
  const [draft, setDraft] = useState(speech);
  return <div className="mb-6 space-y-4 border-b pb-6">
    <div><h3 className="font-medium">Transcription</h3><p className="mt-1 text-sm text-muted-foreground">Applies to your next recording. The language is also used when you talk to the desktop pet. Cloud mode sends meeting audio to Groq; local mode keeps audio on your computer.</p></div>
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="grid min-w-0 gap-2"><label htmlFor="speech-provider" className="text-sm">Speech model</label><select id="speech-provider" value={draft.provider === "groq" ? "groq" : draft.model} onChange={(event) => {
          const choice = event.target.value;
          setDraft({ ...draft, provider: choice === "groq" ? "groq" : "local", model: choice === "large-v3-turbo" ? "large-v3-turbo" : "small", language: choice !== "groq" && draft.language === "auto" ? "en" : draft.language });
        }} className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-ring"><option value="small">Whisper Small (local, balanced)</option><option value="large-v3-turbo">Whisper Large v3 Turbo (local, higher accuracy)</option><option value="groq">Whisper Large v3 (Groq cloud, optional)</option></select></div>
      <div className="grid min-w-0 gap-2"><label htmlFor="speech-language" className="text-sm">Language</label><select id="speech-language" value={draft.language} onChange={(event) => setDraft({ ...draft, language: event.target.value })} className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-ring">{draft.provider === "groq" && <option value="auto">Detect automatically</option>}{[["en", "English"], ["hi", "Hindi"], ["te", "Telugu"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["ja", "Japanese"], ["zh", "Chinese"]].map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></div>
    </div>
    {draft.provider === "local" && <p className="text-xs text-muted-foreground">Models download once and then run offline. Large v3 Turbo uses more memory and may finish behind the conversation on slower computers. Local transcription needs a chosen language.</p>}
    {draft.provider === "groq" && <><div className="grid min-w-0 gap-2"><label htmlFor="speech-vocabulary" className="text-sm">Names and vocabulary</label><Textarea id="speech-vocabulary" value={draft.vocabulary} maxLength={800} onChange={(event) => setDraft({ ...draft, vocabulary: event.target.value })} placeholder="Perry, Composio, product names, people…" className="text-base" /></div><p className="text-xs text-muted-foreground">Add your Groq speech key below. Groq bills transcription separately from your chat subscription.</p></>}
    <ActionButton size="sm" variant="outline" disabled={JSON.stringify(draft) === JSON.stringify(speech)} action={() => save({ key, speech: draft })}>Save speech settings</ActionButton>
  </div>;
}
