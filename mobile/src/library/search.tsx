/**
 * Searching meetings on the phone (Library → Meetings), the dashboard's search (convex/meetings.ts search): titles, what
 * Perry wrote and the owner typed, and what was said, with the time of each thing said; a tap on it opens the
 * transcript at that moment.
 *
 * Kept small: the words are asked for once typing has paused, one reading at a time (the one before is cancelled),
 * 20 meetings a page ("Show more" asks for 20 more), and what is found is held only while the search is open: clearing
 * the box, leaving the screen or going offline lets it go. There is no subscription behind it.
 */
import { memo, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { functionName } from "@/client/backend";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { clockOf } from "@/convex/lib/meetings";
import type { MeetingHit, MeetingSearch } from "@/convex/meetings";
import { isMissingFunction } from "~/perry/skew";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { timeOf } from "./list";

/** How long typing pauses before Perry is asked, the fewest letters worth asking about, and the page size. */
export const SEARCH_DELAY_MS = 300;
export const SEARCH_MIN = 2;
const PAGE = 20;
/** The most meetings Perry gives for one search. */
const MOST = 100;
const SEARCH = functionName(api.meetings.search);

export type Found = { hits: MeetingHit[] | null; more: boolean; loading: boolean; failed: boolean; unsupported: boolean; showMore: () => void };

/** What `q` finds in Perry's meetings; nothing is asked (and nothing held) unless it is `on` and long enough. */
export function useMeetingSearch(key: string, q: string, on: boolean): Found {
  const client = useConvex();
  const asked = on && q.length >= SEARCH_MIN;
  const [limit, setLimit] = useState(PAGE);
  const [found, setFound] = useState<{ q: string; result: MeetingSearch } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "failed" | "unsupported">("idle");
  // Another word starts again from the first page; no word lets go of what was found.
  const [lastQ, setLastQ] = useState(q);
  if (lastQ !== q) { setLastQ(q); setLimit(PAGE); }
  useEffect(() => {
    if (!asked) { setFound(null); setState("idle"); return; }
    const stop = new AbortController();
    setState("loading");
    client.call<MeetingSearch>(SEARCH, { key, q, limit }, { signal: stop.signal }).then((answer) => {
      if (stop.signal.aborted) return;
      setFound({ q, result: answer.value });
      setState("idle");
    }, (error) => {
      if (stop.signal.aborted) return;
      setState(isMissingFunction(error) ? "unsupported" : "failed");
    });
    // A newer word, or the screen going, cancels the request still on its way.
    return () => stop.abort();
  }, [client, key, q, limit, asked]);
  return {
    // Only the answer to this word: until it comes, the list shows the titles that match.
    hits: asked && found?.q === q ? found.result.results : null,
    more: asked && found?.q === q && found.result.more && limit < MOST,
    loading: asked && state === "loading",
    failed: asked && state === "failed",
    unsupported: asked && state === "unsupported",
    showMore: () => setLimit((count) => count + PAGE),
  };
}

/** Text with each word searched for marked. */
const Marked = memo(function Marked({ text, q }: { text: string; q: string }) {
  const words = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  return <>{text.split(new RegExp(`(${words.join("|")})`, "iu")).map((part, index) => index % 2 ? <Text key={index} className="bg-warning/25 font-t3-medium text-foreground">{part}</Text> : part)}</>;
});

/** One meeting found: its title and day, where its notes matched, and the moments in the call (each opens the transcript there). */
export const HitRow = memo(function HitRow({ hit, q, first, onOpen, onOpenAt }: {
  hit: MeetingHit; q: string; first: boolean; onOpen: (id: string) => void; onOpenAt: (id: string, startMs: number) => void;
}) {
  const day = new Date(hit.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <>
    {first ? null : <View className="bg-grouped-card"><View className="ml-4 h-px bg-border-subtle" /></View>}
    <View className="bg-grouped-card">
      <Pressable testID="search-meeting" accessibilityRole="button" accessibilityLabel={`${hit.title}, ${day}, ${timeOf(hit.startedAt)}`} onPress={() => onOpen(hit.id)}
        className="gap-0.5 px-4 pb-1.5 pt-3.5 active:bg-row-hover">
        <View className="flex-row items-baseline gap-3">
          <Text numberOfLines={2} className="min-w-0 flex-1 font-t3-medium text-base text-foreground"><Marked text={hit.title} q={q} /></Text>
          <Text className="text-sm tabular-nums text-foreground-muted">{day}</Text>
        </View>
        {hit.note ? <Text numberOfLines={3} className="text-sm text-foreground-tertiary"><Marked text={hit.note} q={q} /></Text> : null}
      </Pressable>
      {hit.said.map((said, index) => (
        <Pressable key={`${said.startMs}-${index}`} testID="search-moment" accessibilityRole="button"
          accessibilityLabel={`${said.source === "you" ? "You" : "Others"} at ${clockOf(said.startMs)}: ${said.snippet}`} accessibilityHint="Opens the transcript at this moment"
          onPress={() => onOpenAt(hit.id, said.startMs)} className="flex-row items-baseline gap-3 px-4 py-1.5 active:bg-row-hover">
          <Text className="w-[62px] text-sm tabular-nums text-primary-text">{clockOf(said.startMs)}</Text>
          <Text numberOfLines={2} className="min-w-0 flex-1 text-sm text-foreground-muted">
            <Text className="font-t3-medium">{said.source === "you" ? "You" : "Others"}: </Text><Marked text={said.snippet} q={q} />
          </Text>
        </Pressable>
      ))}
      {hit.moreSaid > 0 ? <Text className={cn("px-4 pb-1.5 text-xs text-foreground-muted")}>{hit.moreSaid} more in the transcript</Text> : null}
      <View className="h-2" />
    </View>
    </>
  );
});
