/**
 * Words typed in a box that goes with its screen: an answer, a note, a title, a question about a meeting. While there are any, the
 * app back after a long time stays where it is, rather than opening on New chat without them (place.tsx). What a chat's
 * composer holds is kept on its own (chats/drafts.ts).
 */
import { useEffect } from "react";

const boxes = new Set<object>();
export const hasUnsent = () => boxes.size > 0;

export function useUnsent(words: string) {
  const some = words.trim().length > 0;
  useEffect(() => {
    if (!some) return;
    const box = {};
    boxes.add(box);
    return () => { boxes.delete(box); };
  }, [some]);
}
