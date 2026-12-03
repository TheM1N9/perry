import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { usePerry } from "~/perry/provider";
import { Empty, Loading, Row, Screen } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** The newest chats, read only. The paged list, search and threads are the chats stream's (M2). */
const SHOWN = 20;

export default function Chats() {
  const key = usePerry().session!.server.key;
  const chats = useQuery(api.dashboard.listChats, { key });
  return (
    <Screen>
      {chats === undefined ? <Loading label="Loading chats" />
        : chats.length === 0 ? <Empty title="No chats yet" message="Chats you have with Perry show up here." />
        : chats.slice(0, SHOWN).map((chat) => <Row key={chat.id} title={chat.title} detail={new Date(chat.lastMessageAt).toLocaleString()} />)}
    </Screen>
  );
}
