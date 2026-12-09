"use client";

import { MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { DELETE_RANGE, SETTLE_RANGE } from "@/lib/settled";
import { Section, SettingRow, SettingRows } from "./common";


type Retention = { autoSettleDays: number | null; deleteSettledDays: number | null; lastCleanup: { at: number; chats: number; bytes: number } | null };

const megabytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * Settings → Chats: settling idle chats by themselves (on, 7 days, as in T3 Code) and deleting settled chats for
 * good after a number of days (off until chosen). Each change saves at once, shown before Perry confirms it.
 */
export function ChatRetention() {
  const { dashboardKey } = useSession();
  const retention = useQuery(api.settle.getRetention, { key: dashboardKey });
  const save = useMutation(api.settle.setRetention).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.settle.getRetention, { key: args.key });
    if (current) store.setQuery(api.settle.getRetention, { key: args.key }, {
      ...current,
      ...(args.autoSettleDays !== undefined ? { autoSettleDays: args.autoSettleDays } : {}),
      ...(args.deleteSettledDays !== undefined ? { deleteSettledDays: args.deleteSettledDays } : {}),
    });
  });
  const change = (next: Partial<Pick<Retention, "autoSettleDays" | "deleteSettledDays">>) =>
    void save({ key: dashboardKey, ...next }).catch((cause) => toast.error(`Couldn't save it: ${errorText(cause)}`));
  const loading = retention === undefined;
  const cleanup = retention?.lastCleanup;
  return (
    <Section title="Settled chats" tip="A settled chat folds under Settled; a new message brings it back. Settle one from its menu or header.">
      <SettingRows data-chat-retention>
        <Setting label="Settle idle chats" detail="days without a new message" range={SETTLE_RANGE} fallback={SETTLE_RANGE.start} loading={loading}
          value={retention?.autoSettleDays ?? null} onChange={(autoSettleDays) => change({ autoSettleDays })} name="settle" />
        <Setting label="Delete settled chats" detail="days after settling" range={DELETE_RANGE} fallback={DELETE_RANGE.start} loading={loading}
          value={retention?.deleteSettledDays ?? null} onChange={(deleteSettledDays) => change({ deleteSettledDays })} name="delete"
          tip="Pinned chats, chats waiting on you, and schedule, task and agent chats are never deleted. Your files elsewhere stay."
          warning={retention?.deleteSettledDays ? <span data-delete-notice>Deleted chats and the files only they had can&apos;t be brought back.</span> : undefined} />
      </SettingRows>
      {cleanup ? (
        <p className="mt-3 text-xs text-muted-foreground tabular-nums" role="status" data-last-cleanup>
          {new Date(cleanup.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}: deleted {cleanup.chats} settled {cleanup.chats === 1 ? "chat" : "chats"} and freed {megabytes(cleanup.bytes)}.
        </p>
      ) : null}
    </Section>
  );
}

/** A switch, and while it is on, its number of days: typed (saved on leaving the field or Enter) or stepped. */
function Setting({ label, detail, range, fallback, value, loading, onChange, name, tip, warning }: {
  label: string; detail: string; range: { min: number; max: number }; fallback: number; value: number | null; loading: boolean;
  onChange: (days: number | null) => void; name: string; tip?: string; warning?: ReactNode;
}) {
  const id = useId();
  const [typed, setTyped] = useState(value === null ? "" : String(value));
  useEffect(() => setTyped(value === null ? "" : String(value)), [value]);
  const days = Number(typed);
  const valid = Number.isInteger(days) && days >= range.min && days <= range.max;
  const commit = (next: number) => {
    const clamped = Math.min(range.max, Math.max(range.min, Math.round(next)));
    setTyped(String(clamped));
    if (clamped !== value) onChange(clamped);
  };
  return (
    <SettingRow label={label} htmlFor={`${id}-on`} tip={tip} description={warning} data-retention={name}
      control={<Switch id={`${id}-on`} aria-describedby={warning ? `${id}-on-description` : undefined} checked={value !== null} disabled={loading} aria-label={label} onCheckedChange={(on) => onChange(on ? fallback : null)} />}>
      {value !== null && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>After</span>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon-sm" aria-label={`One day fewer`} disabled={value <= range.min} onClick={() => commit(value - 1)}><MinusIcon /></Button>
            <Input id={`${id}-days`} aria-label={`${label}: days`} inputMode="numeric" className="h-8 w-16 text-center tabular-nums" value={typed}
              aria-invalid={!valid || undefined} onChange={(event) => setTyped(event.target.value.replace(/[^\d]/g, ""))}
              onBlur={() => valid ? commit(days) : setTyped(String(value))}
              onKeyDown={(event) => { if (event.key === "Enter" && valid) commit(days); }} />
            <Button variant="outline" size="icon-sm" aria-label={`One day more`} disabled={value >= range.max} onClick={() => commit(value + 1)}><PlusIcon /></Button>
          </div>
          <span>{detail}</span>
          {!valid && <span className="w-full text-destructive" role="alert">Pick {range.min} to {range.max} days.</span>}
        </div>
      )}
    </SettingRow>
  );
}
