"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { ACTIVE_CHAT, useSession } from "@/lib/session";
import { useChatSummary } from "./chat-list";

/**
 * The root opens where you are needed: a new install on the welcome page, a
 * Telegram bot waiting to be claimed on its pairing, and otherwise the chat
 * you had open last.
 */
export function Home() {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const client = useConvex();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const [last] = useState(() => {
    try { return window.localStorage.getItem(ACTIVE_CHAT); }
    catch { return null; }
  });
  const found = useChatSummary(last);
  const restore = last && found === undefined ? undefined : found?.id ?? null;

  useEffect(() => {
    if (!status) return;
    if (status.onboarding === "pending") return router.replace("/welcome");
    if (status.telegramConfigured && !status.claimed) return router.replace("/settings/telegram");
    // Only restoring a previous chat needs the list. Load its first page while Next fetches the route.
    if (restore === undefined) return;
    if (restore) {
      client.prefetchChat(dashboardKey, restore);
      return router.replace(`/chat/${restore}`);
    }
    router.replace("/chat");
  }, [status, restore, router, client, dashboardKey]);

  return null;
}
