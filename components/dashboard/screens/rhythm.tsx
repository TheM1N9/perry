"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { Switch } from "@/components/ui/switch";
import { TimePicker } from "@/components/ui/time-picker";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { ActionButton, attempt, ListSkeleton, Section, SettingRow, SettingRows } from "../common";

export function YourRhythm() {
  const { dashboardKey: key } = useSession();
  const manners = useQuery(api.dashboard.getManners, { key });
  const edit = useMutation(api.rhythm.edit);
  const respond = useMutation(api.notices.respond);
  const [draft, setDraft] = useState<{ start: string; stop: string }>();
  if (!manners?.rhythm) return <ListSkeleton />;
  const { enabled, start, stop, briefRead, custom, fixedBrief, offer, changes, days } = manners.rhythm;
  const quiet = manners.quietHours ?? offer;
  const notifications = <Button nativeButton={false} render={<Link href="/settings/notifications" />} variant="ghost" size="sm">Edit</Button>;
  return (
    <Section title="Your rhythm">
      <SettingRows>
        <SettingRow label="Learn my rhythm" htmlFor="learn-rhythm"
          description="Perry uses recent activity, meetings and notice responses. Everything stays in your Perry."
          control={<Switch id="learn-rhythm" checked={enabled} onCheckedChange={on => {
            setDraft(undefined);
            void attempt(() => edit({ key, action: on ? "enable" : "disable" }));
          }} />} />
        {enabled && <>
          <SettingRow label="Work hours"
            description={custom ? "You chose these hours." : days < 3 ? "Perry needs three days of activity to learn your hours." : `Based on ${days} days of activity. Heads-ups can wait for a break.`}
            control={draft ? <>
              <TimePicker aria-label="Work starts" value={draft.start} onValueChange={value => setDraft({ ...draft, start: value })} />
              <span>to</span>
              <TimePicker aria-label="Work ends" value={draft.stop} onValueChange={value => setDraft({ ...draft, stop: value })} />
              <ActionButton size="sm" action={async () => { await edit({ key, action: "hours", ...draft }); setDraft(undefined); }}>Save</ActionButton>
              <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>Cancel</Button>
            </> : <>
              <span className="tabular-nums">{start ?? "—"} – {stop ?? "—"}</span>
              {custom && <ActionButton size="sm" variant="ghost" action={() => edit({ key, action: "hours" })}>Use learned</ActionButton>}
              <Button size="sm" variant="ghost" onClick={() => setDraft({ start: start ?? "09:00", stop: stop ?? "18:00" })}>Edit</Button>
            </>} />
          <SettingRow label="Daily brief"
            description={!manners.notices.brief ? "Off" : [
              fixedBrief ? "Fixed time" : start ? "At the start of your day" : "At 08:00 until Perry learns your start time",
              briefRead && `Usually opened around ${briefRead}`,
            ].filter(Boolean).join(" · ")}
            control={<>
              {manners.notices.brief && <span className="tabular-nums">{manners.briefAt}</span>}
              {fixedBrief && <ActionButton variant="ghost" size="sm" action={() => edit({ key, action: "autoBrief" })}>Use my start</ActionButton>}
              {notifications}
            </>} />
          <SettingRow label={offer ? "Suggested quiet hours" : "Quiet hours"}
            description={offer ? "You rarely respond during this time." : undefined}
            control={<>
              <span className="tabular-nums">{quiet ? `${quiet.start} – ${quiet.end}` : "Off"}</span>
              {offer ? <>
                <ActionButton size="sm" action={() => respond({ key, id: offer.id, choice: true })}>Use hours</ActionButton>
                <ActionButton size="sm" variant="ghost" action={() => respond({ key, id: offer.id, choice: false })}>No thanks</ActionButton>
              </> : notifications}
            </>} />
          {changes.length ? changes.map(change => (
            <SettingRow key={change.id} label={change.label} description={change.less ? "Cards only, without alerts" : "Shown first"}
              control={<ActionButton variant="outline" size="sm" action={() => respond({ key, id: change.id, choice: true })}>Undo</ActionButton>} />
          )) : <SettingRow label="Notice priority" description="No changes yet." />}
        </>}
        <SettingRow label="Reset learning" description="Forget patterns and work hours. Keep your notification settings."
          control={<ActionButton size="sm" variant="outline" confirm={{ title: "Reset learning?", body: "Perry will forget your activity patterns, work hours and notice preferences. Your notification switches, fixed brief time and quiet hours stay as they are.", label: "Reset" }}
            action={async () => { await edit({ key, action: "reset" }); setDraft(undefined); }}>Reset</ActionButton>} />
      </SettingRows>
    </Section>
  );
}
