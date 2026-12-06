"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/format";
import { toastPlace } from "../undo-remove";

/** `onAnswered`: the chat's last question went through. */
export function NativeQuestions({ conversationId, onSending, onAnswered }: { conversationId: Id<"conversations">; onSending?: () => void; onAnswered?: (text: string) => void }) {
  const { dashboardKey: key } = useSession();
  const requests = useQuery(api.questions.pending, { key, conversationId });
  return <>{requests?.map(request => <QuestionForm key={request._id} request={request} {...(requests.length === 1 ? { onSending, onAnswered } : {})} />)}</>;
}
function QuestionForm({ request, onSending, onAnswered }: { request: Doc<"userQuestions">; onSending?: () => void; onAnswered?: (text: string) => void }) {
  const { dashboardKey: key } = useSession();
  const submit = useMutation(api.questions.answer);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const selected = Object.assign(Object.create(null) as Record<string, string[]>, request.answers, answers);
  const textFor = (question: Doc<"userQuestions">["questions"][number]) => Object.hasOwn(other, question.id) ? other[question.id] : selected[question.id]?.some(value => !question.options.some(option => option.label === value)) ? selected[question.id].join(", ") : "";
  return <form className="mb-3 max-h-80 space-y-3 overflow-y-auto rounded-lg border p-3" data-native-questions onSubmit={async event => {
    event.preventDefault(); setBusy(true); setError(""); onSending?.();
    try { await submit({ key, id: request._id, answers: Object.fromEntries(request.questions.map(question => [question.id, textFor(question).trim() ? [textFor(question).trim()] : selected[question.id] ?? []])) }); if (onAnswered) { const said = "Answered. It carries on."; toast.success(said, toastPlace()); onAnswered(said); } }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }}>
    {request.questions.map(question => <fieldset key={question.id} disabled={busy} className="space-y-2">
      <legend className="text-sm font-medium">{question.header}</legend><p className="text-sm">{question.question}</p>
      <div className="flex flex-wrap gap-2">{question.options.map(option => <Button type="button" key={option.label} variant={selected[question.id]?.includes(option.label) ? "secondary" : "outline"} size="sm" aria-pressed={selected[question.id]?.includes(option.label) ?? false} title={option.description} onClick={() => {
        setOther(current => ({ ...current, [question.id]: "" }));
        setAnswers(current => {
          const saved = Object.hasOwn(current, question.id) ? current[question.id] : selected[question.id] ?? [];
          const before = saved.filter(value => question.options.some(option => option.label === value));
          return { ...current, [question.id]: question.multiple ? before.includes(option.label) ? before.filter(label => label !== option.label) : [...before, option.label] : [option.label] };
        });
      }}>{option.label}</Button>)}</div>
      <label className="block text-xs text-muted-foreground" htmlFor={`${request._id}-${question.id}`}>Your answer{question.options.length ? " (or choose above)" : ""}</label>
      <Textarea id={`${request._id}-${question.id}`} rows={2} maxLength={4000} value={textFor(question)} onChange={event => {
        setAnswers(current => ({ ...current, [question.id]: [] }));
        setOther(current => ({ ...current, [question.id]: event.target.value }));
      }} />
    </fieldset>)}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" size="sm" disabled={busy || request.questions.some(question => !textFor(question).trim() && !selected[question.id]?.length)}>{busy ? "Sending…" : "Continue"}</Button>
  </form>;
}
