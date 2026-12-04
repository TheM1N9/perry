import { useEffect } from "react";
import { useConvex } from "@/client/react";
import { clearCachedChats } from "~/chats/cache";
import { outboxFor } from "~/chats/outbox";
import { usePerry } from "~/perry/provider";
import { TabStack } from "~/ui/tab-stack";

export default function Layout() {
  const client = useConvex();
  const server = usePerry().session!.server;
  const outbox = outboxFor(server, client);
  // The session swaps its client when the phone moves to another of the server's addresses: messages on their way go on over it.
  useEffect(() => outbox.attach(client), [outbox, client]);
  // The tabs go when the session does (unpairing): so do the messages being sent and the chat list kept for offline.
  useEffect(() => () => {
    outbox.close();
    void clearCachedChats();
  }, [outbox]);
  return <TabStack title="Chats" />;
}
