// From T3 Code's apps/mobile/src/features/threads/thread-search-match.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: it shows Perry's snippet (the words around a match, src/chats/contract.ts), which doesn't say who
// wrote them, so there is no "You:" or "Agent:" before it; the searched words light up wherever they appear, case
// aside (the longest word first), in place of T3's folded and ranked token ranges; it takes up to two lines, as Perry's snippet did.
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

type SearchTextPart = { readonly text: string; readonly highlighted: boolean; readonly start: number };

/** The snippet in parts, the query's words lit up. */
function splitSearchText(text: string, query: string): SearchTextPart[] {
  // Longest first: the regex takes the first word that matches, so a shorter one would cut a longer one short.
  const words = query.trim().split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return [{ text, highlighted: false, start: 0 }];
  const parts: SearchTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(new RegExp(words.join("|"), "gi"))) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push({ text: text.slice(cursor, start), highlighted: false, start: cursor });
    parts.push({ text: match[0], highlighted: true, start });
    cursor = start + match[0].length;
  }
  if (cursor < text.length || parts.length === 0) parts.push({ text: text.slice(cursor), highlighted: false, start: cursor });
  return parts;
}

export function ThreadSearchMatchExcerpt(props: {
  readonly snippet: string;
  readonly query: string;
  readonly selected?: boolean;
  readonly compact?: boolean;
}) {
  const parts = splitSearchText(props.snippet, props.query);
  return (
    <Text
      className={cn(
        props.compact ? "text-sm" : "text-xs",
        props.selected ? "text-thread-selected-foreground-muted" : "text-foreground-muted",
      )}
      numberOfLines={2}
    >
      {parts.map((part) => (
        <Text
          className={cn(
            props.compact ? "text-sm" : "text-xs",
            part.highlighted && "font-t3-bold",
            props.selected
              ? "text-thread-selected-foreground"
              : part.highlighted
                ? "text-foreground"
                : "text-foreground-muted",
          )}
          key={part.start}
        >
          {part.text}
        </Text>
      ))}
    </Text>
  );
}
