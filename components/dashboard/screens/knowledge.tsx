"use client";

import { useState } from "react";
import { DownloadIcon } from "lucide-react";
import { useKnowledge, type Item } from "@/client/knowledge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session";
import { ActionButton, ListSkeleton, Section, SettingRow, SettingRows } from "../common";

export function Knowledge() {
  const { dashboardKey } = useSession();
  const groups = useKnowledge(dashboardKey);
  if (!groups) return <ListSkeleton />;
  return <>
    <Section title="Export your data" description="Chats, meetings, notes and more in JSON and Markdown. Keep the ZIP private."
      actions={<Button variant="outline" size="sm" nativeButton={false} render={<a href="/api/export" download />}><DownloadIcon />Export</Button>}>{null}</Section>
    {groups.map(group => <Section key={group.title} title={group.title}>
      {group.items.length ? <SettingRows>{group.items.map(item => <KnowledgeRow key={item.id} item={item} />)}</SettingRows>
        : <p className="text-muted-foreground">{group.empty}</p>}
      {group.more && <Button className="mt-3" size="sm" variant="outline" onClick={group.more}>Show more</Button>}
    </Section>)}
  </>;
}

function KnowledgeRow({ item }: { item: Item }) {
  const [draft, setDraft] = useState<{ item: Item; values: Record<string, string> }>();
  const controls = <>
    {item.action && <ActionButton size="sm" variant="outline" action={item.action.run}>{item.action.label}</ActionButton>}
    {item.fields && <Button size="sm" variant="outline" onClick={() => setDraft({ item, values: item.fields! })}>Edit</Button>}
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
        return <label key={name} className="grid gap-1 text-xs text-muted-foreground">{name}
          {["Start", "End", "Time"].includes(name) ? <Input type="time" {...props} /> : <Textarea className="min-h-9 text-foreground" {...props} />}
        </label>;
      })}
      <div className="flex gap-2">
        <ActionButton size="sm" action={async () => { await draft.item.save!(draft.values); setDraft(undefined); }}>Save</ActionButton>
        <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>Cancel</Button>
      </div>
    </div>}
  </SettingRow>;
}
