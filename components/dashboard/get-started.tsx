"use client";

import Link from "next/link";
import { CheckIcon, XIcon } from "lucide-react";
import { useMemo } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { hasUserMd } from "@/convex/lib/pages";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { SidebarGroup, useSidebar } from "@/components/ui/sidebar";
import { PerryMark } from "./common";

export type ChecklistItem = { id: "engine" | "persona" | "app" | "phone" | "hello" | "permissions"; label: string; done: boolean; href: string };

/** What a desktop pet reports for a permission when it is on: true, or a word that says so. Anything else is not yet. */
const granted = (value: unknown) => value === true || (typeof value === "string" && /^(granted|allowed|authorized|authorised|ok|yes|on)$/i.test(value));

/**
 * What the welcome page set up and what is left, from the real state of things: the engine chosen, the owner written
 * down, an app connected, a phone paired, the pet having heard a voice, and the pet's permissions where it reports
 * them (`pet.status` may carry `permissions`; it is optional). Undefined while it loads. `desktop` says whether a pet
 * can run here, since saying hello needs one.
 */
export function useChecklist(): { items: ChecklistItem[]; begun: boolean; dismissed: boolean } | undefined {
  const { dashboardKey } = useSession();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const persona = useQuery(api.dashboard.getPersona, { key: dashboardKey });
  const whatsapp = useQuery(api.whatsapp.status, { key: dashboardKey });
  const devices = useQuery(api.devices.list, { key: dashboardKey });
  const pet = useQuery(api.pet.status, { key: dashboardKey });
  return useMemo(() => {
    if (!status || !persona || !whatsapp || !devices || !pet) return undefined;
    const permissions = (pet as { permissions?: Record<string, unknown> }).permissions;
    const missing = permissions ? Object.entries(permissions).filter(([, value]) => !granted(value)).length : 0;
    const items: ChecklistItem[] = [
      { id: "engine", label: status.defaultEngine ? "Chose a brain" : "Choose a brain", done: Boolean(status.defaultEngine), href: "/settings/engines" },
      { id: "persona", label: "Make Perry yours", done: hasUserMd(persona.user) || persona.name !== persona.defaultName || Boolean(persona.personality), href: "/settings/desktop-pet" },
      { id: "app", label: "Connect an app", done: whatsapp.paired || status.telegramPaired || Boolean(status.getStarted?.appConnected), href: "/apps/connectors" },
      { id: "phone", label: "Pair your phone", done: devices.devices.some((device) => device.kind === "phone"), href: "/settings/devices" },
      // Saying hello needs the pet: without one on this computer there is nothing to ask for.
      ...(pet.running || pet.heardVoice || pet.setup ? [{ id: "hello" as const, label: "Say hello", done: pet.heardVoice, href: "/settings/desktop-pet" }] : []),
      ...(permissions ? [{ id: "permissions" as const, label: "Allow permissions", done: missing === 0, href: "/settings/desktop-pet" }] : []),
    ];
    return { items, begun: Boolean(status.getStarted), dismissed: Boolean(status.getStarted?.dismissed) };
  }, [status, persona, whatsapp, devices, pet]);
}

/**
 * The sidebar's "Get started" card, after the welcome page: what is done and what is left, each left item a link to
 * where it is done. It is the owner's to dismiss, and goes by itself when everything is done. An install from before
 * the welcome page never gets one.
 */
export function GetStarted() {
  const { dashboardKey } = useSession();
  const { state } = useSidebar();
  const list = useChecklist();
  const update = useMutation(api.dashboard.updateGetStarted);
  if (!list || !list.begun || list.dismissed || state === "collapsed") return null;
  const left = list.items.filter((item) => !item.done);
  if (left.length === 0) return null;
  const done = list.items.length - left.length;
  return (
    <SidebarGroup className="p-0" data-get-started>
      <section aria-label="Get started" className="rounded-xl border bg-background p-3 shadow-xs">
        <div className="flex items-center gap-2">
          <PerryMark art="sm" className="size-6" />
          <h2 className="flex-1 text-sm font-semibold">Get started</h2>
          <span className="nums text-xs text-muted-foreground">{done} of {list.items.length}</span>
          <button type="button" aria-label="Dismiss Get started" className="-mr-1 grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => void update({ key: dashboardKey, dismissed: true }).catch((cause) => toast.error(errorText(cause)))}>
            <XIcon className="size-3.5" />
          </button>
        </div>
        <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={list.items.length} aria-valuenow={done}>
          <div className="h-full origin-left rounded-full bg-brand transition-transform duration-700 ease-out" style={{ transform: `scaleX(${done / list.items.length})` }} />
        </div>
        <ul className="mt-2.5 grid gap-0.5 text-xs">
          {list.items.map((item) => (
            <li key={item.id}>
              {item.done
                ? <span className="flex items-center gap-1.5 px-1 py-1 text-muted-foreground"><CheckIcon className="size-3.5 text-brand" aria-hidden /><s>{item.label}</s></span>
                : <Link href={item.href} className={cn("flex items-center gap-1.5 rounded-md px-1 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50")}><span className="size-3.5 rounded-full border border-muted-foreground/40" aria-hidden />{item.label}</Link>}
            </li>
          ))}
        </ul>
      </section>
    </SidebarGroup>
  );
}
