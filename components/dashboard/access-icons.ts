import { ShieldAlertIcon, ShieldCheckIcon, SparklesIcon } from "lucide-react";
import type { Access } from "@/convex/lib/commands";

/** Each access by its look: Ask shielded, Auto with the reviewer's sparkle, Full access as a warning. */
export const ACCESS_ICONS: Record<Access, typeof ShieldCheckIcon> = { supervised: ShieldCheckIcon, auto: SparklesIcon, full: ShieldAlertIcon };
