import { useEffect } from "react";
import { useConvex } from "@/client/react";
import { clearCachedChats } from "~/chats/cache";
import { outboxFor } from "~/chats/outbox";
import { usePerry } from "~/perry/provider";
import { TabStack } from "~/ui/tab-stack";

export default function Layout() {
  const client = useConvex();
  const key = usePerry().session?.server.key ?? "";
  // The tabs go when the session does (unpairing): so do the messages being sent and the chat list kept for offline.
  useEffect(() => () => {
    outboxFor(client, key).close();
    void clearCachedChats();
  }, [client, key]);
  return <TabStack title="Chats" />;
}
