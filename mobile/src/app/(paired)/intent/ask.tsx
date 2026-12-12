/** "Ask Perry…" from Siri or Shortcuts (perry://intent/ask?text=…): New chat, with what was said in the box, to read and send. */
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { keepDraft, readDraft } from "~/chats/drafts";
import { openNewChat } from "~/chats/picks";
import { usePerry } from "~/perry/provider";

export default function AskPerry() {
  const { text } = useLocalSearchParams<{ text?: string }>();
  const router = useRouter();
  const { serverId } = usePerry().session!.server;
  useEffect(() => {
    const said = (Array.isArray(text) ? text[0] : text)?.trim();
    if (said) {
      const draft = readDraft(serverId, "new");
      keepDraft(serverId, "new", { ...draft, text: draft.text.trim() ? `${draft.text.trimEnd()}\n${said}` : said });
    }
    openNewChat(serverId);
    router.replace("/chat/new");
  }, [text, serverId, router]);
  return null;
}
