/**
 * After a pairing was just made here, the notifications primer (app/(paired)/notify.tsx) opens once, if the phone hasn't
 * been asked yet. Never for a build that can't get a token (PERRY_IOS_PUSH=off), or once it was answered.
 */
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { takePrimer } from "~/perry/pair-link";
import { usePush } from "./push";

export function NotifyPrimer() {
  const { status } = usePush();
  const router = useRouter();
  const armed = useRef(false);
  useEffect(() => {
    if (!armed.current) armed.current = takePrimer();
    if (!armed.current || status.kind === "checking") return;
    armed.current = false;
    if (status.kind !== "ask") return;
    const frame = requestAnimationFrame(() => router.push("/notify"));
    return () => cancelAnimationFrame(frame);
  }, [status, router]);
  return null;
}
