/**
 * One search for everything the phone can open: chats and what was said in them, meetings (titles, notes and the moments
 * said), to-dos and files. The same queries the desktop's ⌘K asks (convex/search.ts, and dashboard.searchChats beside it);
 * each result opens its thing, a meeting's moment at its place in the transcript. Brain's pages have no screen on the phone.
 * `?q=` starts it from what was typed in the Chats search.
 */
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, View, type TextInputInstance } from "react-native";
import { useAction, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { clockOf } from "@/convex/lib/meetings";
import { prepareChat } from "~/chats/warm";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListSection } from "~/t3/components/ui/ListSection";
import { NavigationRow } from "~/t3/components/ui/NavigationRow";
import { SearchField } from "~/t3/components/ui/SearchField";
import { ConnectionBanner } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** How long typing must pause before Perry is asked. */
const PAUSE_MS = 250;
const PER_TYPE = 5;
/** The most the server gives of each type (convex/search.ts). */
const MAX_LIMIT = 50;

type ChatHit = { id: string; title: string; snippet: string };

export default function Search() {
  const { q = "" } = useLocalSearchParams<{ q?: string }>();
  const { session } = usePerry();
  const { key } = session!.server;
  const field = useRef<TextInputInstance>(null);
  const [typed, setTyped] = useState(q);
  const [term, setTerm] = useState(q.trim());
  const [limit, setLimit] = useState(PER_TYPE);
  const [chats, setChats] = useState<{ term: string; hits: ChatHit[] } | null>(null);
  // A read-only search can show its hits without waiting for every open screen to refresh.
  const searchChats = useAction(api.dashboard.searchChats, { refresh: false });
  useEffect(() => {
    const timer = setTimeout(() => { setTerm(typed.trim()); setLimit(PER_TYPE); }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useOptionalQuery(api.search.everything, term.length >= 2 ? { key, q: term, limit } : "skip", { missingOk: true });
  useEffect(() => {
    if (term.length < 2) { setChats(null); return; }
    let current = true;
    searchChats({ key, search: term })
      .then((hits) => { if (current) setChats({ term, hits: hits.filter((hit) => hit.snippet).slice(0, 8) }); })
      .catch(() => { if (current) setChats({ term, hits: [] }); });
    return () => { current = false; };
  }, [key, term, searchChats]);
  // "Show more" asks again with a larger limit: what was shown stays until the answer comes.
  const last = useRef(found.value);
  useEffect(() => { if (found.value) last.current = found.value; }, [found.value]);
  const everything = found.value ?? (term.length >= 2 ? last.current : undefined);
  const chatHits = chats?.term === term ? chats.hits : [];
  const more = limit < MAX_LIMIT && Boolean(everything?.meetings.more || everything?.todos.more || everything?.files.more);
  const empty = term.length >= 2 && everything !== undefined && chats?.term === term && !chatHits.length
    && !everything.meetings.results.length && !everything.todos.results.length && !everything.files.results.length;
  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: "Search" }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerClassName="w-full max-w-[640px] gap-4 self-center px-4 pb-10 pt-3">
        <ConnectionBanner />
        <View className="flex-row"><SearchField inputRef={field} autoFocus={!q} accessibilityLabel="Search everything" clearAccessibilityLabel="Clear search" placeholder="Chats, meetings, to-dos, files" value={typed} onChangeText={setTyped} /></View>
        {found.unavailable && everything === undefined ? <Text textRole="footnote" className="px-2 text-foreground-muted">Search needs a newer Perry on your computer.</Text> : null}
        {chatHits.length > 0 ? (
          <ListSection title="Chats">
            {chatHits.map((hit) => <NavigationRow key={hit.id} title={hit.title} subtitle={hit.snippet} subtitleNumberOfLines={2} onPress={() => { prepareChat(session!.client, key, hit); router.push(`/chat/${hit.id}`); }} />)}
          </ListSection>
        ) : null}
        {everything?.meetings.results.length ? (
          <ListSection title="Meetings">
            {everything.meetings.results.flatMap((meeting) => [
              <NavigationRow key={meeting.id} title={meeting.title} subtitle={meeting.note} subtitleNumberOfLines={2} onPress={() => router.push(`/meeting/${meeting.id}`)} />,
              ...meeting.said.slice(0, 2).map((said, index) => (
                <NavigationRow key={`${meeting.id}-${said.startMs}-${index}`} title={said.snippet} titleClassName="text-sm" subtitle={`${clockOf(said.startMs)} · ${meeting.title}`}
                  onPress={() => router.push({ pathname: "/meeting/[id]/transcript", params: { id: meeting.id, at: String(said.startMs) } })} />
              )),
            ])}
          </ListSection>
        ) : null}
        {everything?.todos.results.length ? (
          <ListSection title="To-dos">
            {everything.todos.results.map((todo) => <NavigationRow key={todo.id} title={todo.title} subtitle={todo.done ? "Done" : undefined} onPress={() => router.push({ pathname: "/todos", params: { todo: todo.id } })} />)}
          </ListSection>
        ) : null}
        {everything?.files.results.length ? (
          <ListSection title="Files">
            {everything.files.results.map((file) => <NavigationRow key={file.id} title={file.name} onPress={() => router.push(`/file/${file.id}`)} />)}
          </ListSection>
        ) : null}
        {more ? <NavigationRow title="Show more" onPress={() => setLimit((count) => Math.min(MAX_LIMIT, count + PER_TYPE * 4))} /> : null}
        {empty ? <Text textRole="footnote" className="px-2 text-foreground-muted">Nothing found for “{term}”.</Text> : null}
      </ScrollView>
    </View>
  );
}
