"use client";

import { randomUUID } from "@/lib/uuid";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { useSession } from "@/lib/session";
import { draftKey, readDraft, readDraftJson, useDraft, writeDraftJson } from "@/components/dashboard/chat/chat-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";

const LABELS: Record<string, string> = {
  pending: "Accepted · waiting for engine acknowledgement",
  applied: "Delivered into the running turn",
  queued: "Accepted · queued for the next turn",
  running: "Follow-up turn running",
  finished: "Follow-up turn finished",
  stopped: "Delivery stopped",
  failed: "Follow-up turn failed",
  missing: "Delivery record unavailable",
};

const sentRequest = (value: unknown): { text: string; id: string } | null =>
  value && typeof value === "object" && "text" in value && "id" in value && typeof value.text === "string" && typeof value.id === "string" ? { text: value.text, id: value.id } : null;

/** Lives beside the plan so an agent's later set_plan cannot erase the owner's updates. */
/** `compact`: the input alone, as a thread's composer (the Board), where the updates already show in its conversation. */
export function TaskSteering({ task, compact = false }: { task: Doc<"tasks">; compact?: boolean }) {
  const { dashboardKey } = useSession();
  const inputId = useId();
  const send = useMutation(api.tasks.steerFromDashboard);
  const updates = useQuery(api.tasks.steeringFromDashboard, compact ? "skip" : { key: dashboardKey, id: task._id });
  const scope = `task.${task._id}.update`;
  const [text, setText] = useDraft(scope);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // Kept beside the words until the task has them, so a box closed mid-send and opened again never sends them twice.
  const requestKey = `${draftKey(scope)}.request`;
  const request = useRef<{ text: string; id: string } | null | undefined>(undefined);
  if (request.current === undefined) request.current = sentRequest(readDraftJson(requestKey));
  const keep = (next: { text: string; id: string } | null) => { request.current = next; writeDraftJson(requestKey, next); };
  const busy = useRef(false);
  useEffect(() => {
    const sent = request.current;
    if (!sent || busy.current || !task.steering?.some((update) => update.requestId === sent.id)) return;
    keep(null);
    setError("");
    if (text.trim() === sent.text) setText("");
  }, [task.steering]);
  const canSteer = task.status === "running" && Boolean(task.conversationId && task.turns);

  return (
    <div className={compact ? "space-y-1.5" : "mt-3 max-w-md space-y-2"} data-task-steering>
      {!compact && updates && updates.length > 0 && <ol className="space-y-2 text-sm" aria-label="Owner updates">
        {updates.map((update) => <li key={update.requestId}>
          <p className="whitespace-pre-wrap">{update.text}</p>
          <p className="text-muted-foreground" role="status">{LABELS[update.state] ?? "Delivery status unavailable"}</p>
        </li>)}
      </ol>}
      {canSteer && <form className="space-y-2" onSubmit={async (event) => {
        event.preventDefault();
        const value = text.trim();
        if (!value || busy.current) return;
        // Retain the id after an ambiguous response; edits represent a different request.
        const asked = request.current?.text === value ? request.current : { text: value, id: randomUUID() };
        keep(asked);
        busy.current = true;
        setSending(true);
        setError("");
        try {
          await send({ key: dashboardKey, id: task._id, text: value, requestId: asked.id });
          // Closed meanwhile and opened again, the box may hold newer words: only what was sent goes.
          if ((sentRequest(readDraftJson(requestKey)) ?? asked).id === asked.id) keep(null);
          if ((readDraft(draftKey(scope)).trim() || value) === value) setText("");
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "The update could not be sent. Retry it.");
        } finally {
          busy.current = false;
          setSending(false);
        }
      }}>
        <label htmlFor={inputId} className={compact ? "sr-only" : "block text-sm font-medium"}>Update instructions</label>
        {compact ? (
          <InputGroup className="h-9">
            <InputGroupInput id={inputId} value={text} maxLength={4000} disabled={sending} className="text-sm"
              aria-describedby={error ? `${inputId}-error` : undefined} aria-invalid={Boolean(error)}
              onChange={(event) => setText(event.target.value)} placeholder="Tell Perry something as it works…" />
            {text.trim() && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton type="submit" size="xs" className="text-primary hover:text-primary" disabled={sending} aria-busy={sending || undefined}>{sending ? "sending…" : "send"}</InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        ) : (
          <Input id={inputId} value={text} maxLength={4000} disabled={sending}
            aria-describedby={error ? `${inputId}-error` : undefined} aria-invalid={Boolean(error)}
            onChange={(event) => setText(event.target.value)} placeholder="What should Perry change as it works?" />
        )}
        {error && <p id={`${inputId}-error`} className={compact ? "text-xs text-destructive" : "text-sm text-destructive"} role="alert">{error}</p>}
        {!compact && <Button size="sm" type="submit" disabled={sending || !text.trim()}>{sending ? "Sending…" : "Send update"}</Button>}
      </form>}
    </div>
  );
}
