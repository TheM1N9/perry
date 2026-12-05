/**
 * The Needs you tab's old address, which older notifications and the Chats tab's "Needs you" banner link to: the
 * Board, with what it names (`approval`, `question`, `chat`, `answering`) carried over, which it then opens; a to-do
 * (`todo`), which has its own tab now, opens the To-dos tab on it.
 */
import { Redirect, useLocalSearchParams } from "expo-router";

export default function NeedsYou() {
  const params = useLocalSearchParams<{ approval?: string; question?: string; chat?: string; todo?: string; answering?: string }>();
  if (params.todo) return <Redirect href={{ pathname: "/todos", params: { todo: params.todo } }} />;
  const carried = Object.fromEntries(Object.entries(params).filter(([name, value]) => ["approval", "question", "chat", "answering"].includes(name) && typeof value === "string" && value));
  return <Redirect href={{ pathname: "/board", params: carried }} />;
}
