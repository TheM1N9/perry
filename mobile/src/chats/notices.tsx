import { router, type Href } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { NoticeAction } from "@/convex/lib/notices";
import { errorText } from "@/lib/format";
import { Button, Notice } from "~/ui";

/** The screen on this phone for an "open" action; where there is none (Engines, Apps, Devices, a schedule) the words say where to go. */
function hrefOf(action: Extract<NoticeAction, { kind: "open" }>): Href | null {
  if (action.to === "todos") return "/todos" as Href;
  if (action.to === "meeting") return (action.id ? { pathname: "/meeting/[id]", params: { id: action.id } } : { pathname: "/library", params: { view: "meetings" } }) as Href;
  return null;
}

/**
 * What Perry raised on his own and is still open (convex/notices.ts): a heads-up, the brief, good news, a failing
 * schedule, each with the one next step it carries as a button. The health card above it shows the live state of the
 * default engine, the computer and connections with a one-tap fix; this is what Perry said about them, which also covers
 * the other engines and plan limits. A Perry from before it says nothing, and nothing shows.
 */
export function Notices({ serverKey }: { serverKey: string }) {
  const found = useOptionalQuery(api.notices.open, { key: serverKey }, { missingOk: true }).value;
  const respond = useMutation(api.notices.respond);
  const accept = useMutation(api.routines.accept);
  const dismiss = useMutation(api.notices.dismiss);
  const setDone = useMutation(api.todos.setDone);
  const pushBack = useMutation(api.todos.pushBack);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  if (!found?.length) return null;
  const run = async (id: string, label: string, work: () => Promise<unknown>) => {
    setBusy(`${id}:${label}`);
    setFailed(null);
    try { await work(); } catch (cause) { setFailed({ id, text: errorText(cause) }); } finally { setBusy(null); }
  };
  return (
    <View className="gap-3">
      {found.map((notice) => (
        <Notice key={notice.id} tone="quiet" message={`${notice.text}${notice.offer?.kind === "skill" ? `\nInputs · ${notice.offer.inputs}\n${notice.offer.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}` : ""}${failed?.id === notice.id ? `\n${failed.text}` : ""}`}>
          {notice.offer && <Button label={notice.offer.kind === "job" ? "Yes" : "Save skill"} busy={busy === `${notice.id}:accept`}
            onPress={() => void run(notice.id, "accept", () => accept({ key: serverKey, id: notice.id }))} />}
          {notice.choice && <Button variant="secondary" label={notice.choice} onPress={() => void run(notice.id, "choice", () => respond({ key: serverKey, id: notice.id, choice: true }))} />}
          {notice.actions.map((action) => {
            if (action.kind === "open") {
              const href = hrefOf(action);
              return href ? <Button key={action.label} variant="secondary" label={action.label} onPress={() => {
                void respond({ key: serverKey, id: notice.id }).catch(() => {});
                router.push(href);
              }} /> : null;
            }
            return (
              <Button key={action.label} variant="secondary" label={action.label} busy={busy === `${notice.id}:${action.label}`}
                onPress={() => void run(notice.id, action.label, () => action.kind === "done"
                  ? setDone({ key: serverKey, id: action.todoId, done: true })
                  : pushBack({ key: serverKey, id: action.todoId, minutes: action.minutes }))} />
            );
          })}
          <Button variant="secondary" label={notice.offer ? "No" : "Dismiss"} onPress={() => void run(notice.id, "Dismiss", () => dismiss({ key: serverKey, id: notice.id }))} />
        </Notice>
      ))}
    </View>
  );
}
