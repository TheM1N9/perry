"use client";

import { PencilIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ActionButton, attempt, ListSkeleton, Section, SettingRow, SettingRows } from "../common";

type ItemProps = {
  text?: string;
  before?: string;
  suggestion?: boolean;
  add?: string;
  save: (value: string) => Promise<unknown>;
  remove?: () => Promise<unknown>;
};

function Item({ text, before, suggestion, add, save, remove }: ItemProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const edit = () => { setDraft(text ?? ""); setEditing(true); };
  if (editing) return (
    <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={async event => {
      event.preventDefault();
      if (saving || !draft.trim()) return;
      setSaving(true);
      if (await attempt(() => save(draft.trim()))) setEditing(false);
      setSaving(false);
    }}>
      <Input autoFocus aria-label={add ?? "Edit entry"} value={draft} maxLength={160} className="min-w-40 flex-1"
        onKeyDown={event => { if (event.key === "Escape") setEditing(false); }} onChange={event => setDraft(event.target.value)} />
      <Button type="submit" size="sm" disabled={saving || !draft.trim()}>{suggestion ? "Confirm" : "Save"}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(false)}>Cancel</Button>
    </form>
  );
  if (add) return <Button className="mt-2 -ml-2" size="sm" variant="ghost" onClick={edit}><PlusIcon />{add}</Button>;
  return (
    <div className="flex items-center gap-1 py-1.5 text-sm">
      <div className="min-w-0 flex-1 wrap-anywhere">
        {suggestion && <p className="text-xs text-muted-foreground">{before ? "Replaces “" + before + "”" : "Suggested"}</p>}
        {text}
      </div>
      {suggestion && text && <ActionButton size="sm" variant="outline" action={() => save(text)}>Confirm</ActionButton>}
      <Button variant="ghost" size="icon-sm" aria-label={"Edit " + text} onClick={edit}><PencilIcon /></Button>
      {remove && <ActionButton variant="ghost" size="icon-sm" aria-label={(suggestion ? "Decline " : "Remove ") + text} action={remove}><XIcon /></ActionButton>}
    </div>
  );
}

export function Writing() {
  const { dashboardKey: key } = useSession();
  const settings = useQuery(api.writing.settings, { key });
  const learn = useMutation(api.writing.learning);
  const decide = useMutation(api.writing.decide);
  const change = useMutation(api.writing.change);
  if (!settings) return <div aria-busy data-section-loading><ListSkeleton rows={4} /></div>;
  const toggle = (kind: "learnWords" | "learnAnswers" | "consent", label: string, description: string) =>
    <SettingRow label={label} description={description} htmlFor={kind}
      control={<Switch id={kind} aria-describedby={kind + "-description"} checked={settings[kind]}
        onCheckedChange={enabled => void attempt(() => learn({ key, kind, enabled }))} />} />;
  // One switch per section: off keeps the list for editing and stops using it.
  const master = (kind: "useStyle" | "useWords", label: string) =>
    <Switch aria-label={label} checked={settings[kind]} onCheckedChange={enabled => void attempt(() => learn({ key, kind, enabled }))} />;
  const off = (what: string) => <p className="pb-1 text-sm text-muted-foreground">Off. {what} Your list below is kept.</p>;
  const list = (kind: "words" | "style", label: string) => <>
    <div className="divide-y">
      {settings[kind].map(old => <Item key={old} text={old} save={text => change({ key, kind, old, text })} remove={() => change({ key, kind, old })} />)}
    </div>
    <Item add={label} save={text => change({ key, kind, text })} />
  </>;
  return <>
    <Section title="Answer preferences">
      <SettingRows>
        {toggle("learnAnswers", "Suggest preferences", "Perry learns from your corrections, reactions and model choices. Only confirmed suggestions go into Brain.")}
        {settings.pending.map(({ id, text, before }) => <Item key={id} text={text} before={before} suggestion
          save={async value => {
            const error = await decide({ key, id, approved: true, text: value });
            if (error) throw new Error(error);
          }} remove={() => decide({ key, id, approved: false })} />)}
        {settings.answers.map(({ id, text: old }) => <Item key={id} text={old}
          save={text => change({ key, kind: "answer", id, old, text })} remove={() => change({ key, kind: "answer", id, old })} />)}
      </SettingRows>
    </Section>
    <Section title="Writing style" description="For email drafts, replies and meeting follow-ups. You approve before anything is sent."
      actions={master("useStyle", "Write drafts in my style")}>
      {!settings.useStyle ? off("Drafts use Perry’s default style.") : <>
      {toggle("consent", "Learn from sent mail", "Read up to eight sent messages once from a connected Gmail or Outlook account. Perry keeps only style notes on this computer. Turning this off removes learned notes and keeps your edits.")}
      {settings.sampling && <output className="block text-sm text-muted-foreground">Looking for patterns in sent mail…</output>}
      {settings.sampleFailed && <output className="block text-sm text-muted-foreground">Perry couldn’t find usable sent mail. Check your connection, then switch learning off and on to retry.</output>}
      </>}
      {list("style", "Add style note")}
    </Section>
    <Section title="Vocabulary" description="Names and terms local voice notes, dictation and meeting transcripts should get right."
      actions={master("useWords", "Use my vocabulary in speech")}>
      {settings.useWords ? toggle("learnWords", "Learn names and terms", "Add names from People and terms from chats and meetings.") : off("Speech is transcribed without your words.")}
      {list("words", "Add word or name")}
    </Section>
  </>;
}
