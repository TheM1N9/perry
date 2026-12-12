"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { PerryFigure } from "@/components/dashboard/perry-image";
import { Button } from "@/components/ui/button";

/**
 * The browser's end of a sign-in the desktop app started (app/connected/page.tsx): opens the app with `link` as
 * the page loads, and keeps a button for when the browser asks first, or the app isn't installed to answer.
 */
export function ConnectedReturn({ slug, failed, link, again }: { slug: string; failed: boolean; link: string; again: string }) {
  const opened = useRef(false);
  useEffect(() => {
    // Once: development's second run of an effect would ask the browser twice.
    if (opened.current) return;
    opened.current = true;
    window.location.assign(link);
  }, [link]);
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-16 text-center">
      <div className="flex max-w-sm flex-col items-center">
        <PerryFigure pose={failed ? "failed" : "cheer"} className="w-28" />
        <h1 className="mt-6 text-2xl font-semibold tracking-[-0.02em]">{failed ? "Sign-in didn’t finish" : "Connected"}</h1>
        <p className="mt-1.5 text-md text-muted-foreground">
          {failed ? `Signing in to ${slug} didn’t go through. You can try again in Perry.` : `${slug} is connected. You can go back to Perry.`}
        </p>
        <Button size="lg" className="mt-6 px-4" render={<a href={link} />} nativeButton={false}>Open Perry</Button>
        <p className="mt-4 text-sm text-muted-foreground">
          Nothing opened? Switch to the Perry app yourself, or{" "}
          <Link href={again} className="underline underline-offset-4">continue in this browser</Link>.
        </p>
      </div>
    </main>
  );
}
