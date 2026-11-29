import type { Metadata } from "next";
import { PetScreen } from "@/components/pet/pet";

export const metadata: Metadata = {
  title: "Desktop pet",
  description: "Perry’s desktop companion for chats, reminders, and meeting notes.",
  robots: { index: false, follow: false },
};

/** What the desktop pet's window shows (pet/main.js). */
export default function PetPage() {
  return <PetScreen />;
}
