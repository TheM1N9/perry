/**
 * The Needs you tab's old address, which older notifications and the Chats tab's "Needs you" banner link to: the
 * Board, with what it names (`approval`, `question`, `chat`, `todo`, `answering`) carried over, which it then opens.
 */
import { Redirect, useLocalSearchParams } from "expo-router";

export default function NeedsYou() {
  const params = useLocalSearchParams<{ approval?: string; question?: string; chat?: string; todo?: string; answering?: string }>();
  const carried = Object.fromEntries(Object.entries(params).filter(([name, value]) => ["approval", "question", "chat", "todo", "answering"].includes(name) && typeof value === "string" && value));
  return <Redirect href={{ pathname: "/board", params: carried }} />;
}
