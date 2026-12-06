import { Suspense } from "react";
import { PersonScreen } from "@/components/dashboard/screens/people";

export const metadata = { title: "Person · People · Settings" };

export default function PersonPage() {
  // The screen reads the person from the address, which only the browser has.
  return <Suspense><PersonScreen /></Suspense>;
}
