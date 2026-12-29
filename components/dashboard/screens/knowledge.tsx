"use client";

import { useState } from "react";
import { DownloadIcon } from "lucide-react";
import { ScheduleConflict } from "./schedule-conflict";
import { editDraft, routineConflict, useKnowledge, type Draft, type Item } from "@/client/knowledge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { ActionButton, attempt, ListSkeleton, Section, SettingRow, SettingRows } from "../common";

/** Settings → General: everything Perry holds, as a ZIP. */
export function ExportData() {
  return <Section title="Export your data" description="Chats, meetings, notes and more in JSON and Markdown. Keep the ZIP private."
    actions={<Button variant="outline" size="sm" nativeButton={false} render={<a href="/api/export" download />}><DownloadIcon />Export</Button>}>{null}</Section>;
}

/** Settings → What Perry knows about you. Perry's own name and personality are edited in General (Assistant). */
export function Knowledge() {
  const { dashboardKey } = useSession();
  const groups = useKnowledge(dashboardKey);
  const { value: filing, unavailable } = useOptionalQuery(api.pages.checkpointFiling, { key: dashboardKey }, { missingOk: true });
  const setFiling = useMutation(api.pages.setCheckpointFiling);
  if (!groups) return <ListSkeleton />;
  return <>
    {filing !== undefined && <Section title="Outside reports">
      <SettingRows>
        <SettingRow label="File progress updates" htmlFor="file-progress"
          description="File reports like “The upload finished” as unverified facts."
          tip="Perry can save short reports about uploads, approval buttons and rules pages in your journal, a project’s Journey or Things to remember. Turn this off to keep new reports in Imported references."
          control={<Switch id="file-progress" aria-describedby="file-progress-description" checked={filing} disabled={unavailable}
            onCheckedChange={enabled => void attempt(() => setFiling({ key: dashboardKey, enabled }))} />} />
      </SettingRows>
    </Section>}
    {groups.map(group => ({ ...group, items: group.items.filter(item => item.id !== "identity") })).map(group => <Section key={group.title} title={group.title}>
      {group.items.length ? <SettingRows>{group.items.map(item => <KnowledgeRow key={item.id} item={item} />)}</SettingRows>
        : <p className="text-muted-foreground">{group.empty}</p>}
      {group.more && <Button className="mt-3" size="sm" variant="outline" onClick={group.more}>Show more</Button>}
    </Section>)}
  </>;
}

function KnowledgeRow({ item }: { item: Item }) {
  const [draft, setDraft] = useState<Draft>();
  const controls = <>
    {item.action && <ActionButton size="sm" variant="outline" action={item.action.run}>{item.action.label}</ActionButton>}
    {(item.fields || item.load) && <ActionButton size="sm" variant="outline" action={async () => setDraft(await editDraft(item))}>Edit</ActionButton>}
    {item.remove && <ActionButton size="sm" variant="ghost" action={item.remove} confirm={{
      title: (item.removeLabel ?? "Delete") + "?", label: item.removeLabel ?? "Delete", body: item.warning ?? item.title,
    }}>{item.removeLabel ?? "Delete"}</ActionButton>}
  </>;
  return <SettingRow className="[overflow-wrap:anywhere]" label={item.title}
    description={!draft && <span className="line-clamp-3 whitespace-pre-line">{item.detail}</span>} control={!draft && controls}>
    {draft && <div className="mt-2 grid gap-3">
      {Object.entries(draft.values).map(([name, value]) => {
        const props = { value, onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) =>
          setDraft({ ...draft, values: { ...draft.values, [name]: event.target.value } }) };
        const conflict = routineConflict(draft, item, name);
        return <div key={name} className="grid gap-1">
          <label className="grid gap-1 text-xs text-muted-foreground">{name}
            {["Start", "End", "Time"].includes(name) ? <Input type="time" {...props} /> : <Textarea className="min-h-9 text-foreground" {...props} />}
          </label>
          {conflict && <ScheduleConflict label={name} {...conflict} choose={mine => setDraft(conflict.choose(mine))} />}
        </div>;
      })}
      <div className="flex gap-2">
        <ActionButton size="sm" action={async () => { await draft.save(draft.values, draft.original); setDraft(undefined); }}>Save</ActionButton>
        <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>Cancel</Button>
      </div>
    </div>}
  </SettingRow>;
}
