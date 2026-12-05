"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { errorText } from "@/lib/format";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, ListSkeleton, Section, SettingRow, SettingRows } from "../common";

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
      </SettingRows>
    </Section>
  </>;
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
