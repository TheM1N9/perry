/**
 * The Needs you tab's old address, which older notifications and the Chats tab's "Needs you" banner link to: the
 * Board, with what it names (`approval`, `question`, `chat`, `answering`) carried over, which it then opens; a to-do
 * (`todo`), which has its own tab now, opens the To-dos tab on it.
 *
 * It goes back to the tabs under it rather than replacing itself (what <Redirect> does): opened cold, the stack is
 * already the tabs (the layout's first route) and this, and a replace would add a second set of tabs, kept mounted
 * out of sight, with a back arrow to the first.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";

export default function NeedsYou() {
  const params = useLocalSearchParams<{ approval?: string; question?: string; chat?: string; todo?: string; answering?: string }>();
  useEffect(() => {
    if (params.todo) router.dismissTo({ pathname: "/todos", params: { todo: params.todo } });
    else {
      const carried = Object.fromEntries(Object.entries(params).filter(([name, value]) => ["approval", "question", "chat", "answering"].includes(name) && typeof value === "string" && value));
      router.dismissTo({ pathname: "/board", params: carried });
    }
    // Once, for the address it was opened at.
  }, []);
  return null;
}
