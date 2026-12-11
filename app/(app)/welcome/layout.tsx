import { Fraunces } from "next/font/google";
import type { ReactNode } from "react";

// Headlines of the welcome page only: the rest of the dashboard keeps its own faces, so nothing else downloads this one.
const fraunces = Fraunces({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz", "SOFT"],
  variable: "--font-fraunces",
  display: "swap",
});

export default function WelcomeLayout({ children }: { children: ReactNode }) {
  return <div className={fraunces.variable}>{children}</div>;
}
