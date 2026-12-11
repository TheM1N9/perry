"use client";

import { Download as DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { siApple, siLinux } from "simple-icons";
import { TrackLink } from "@/components/fx/TrackLink";
import { DESKTOP_INSTALL, DOWNLOADS, type DownloadKey } from "@/lib/site";
import { Logo } from "./bits";

type From = "nav" | "hero" | "close";

/** The visitor's system, guessed once after load; a Mac until then (and on a phone, where any is a guess). */
export function useSystem(): "mac" | "windows" | "linux" {
  const [os, setOs] = useState<"mac" | "windows" | "linux">("mac");
  useEffect(() => {
    const ua = navigator.userAgent;
    if (/Windows/i.test(ua)) setOs("windows");
    else if (/Linux/i.test(ua) && !/Android/i.test(ua)) setOs("linux");
  }, []);
  return os;
}

function Mark({ os, size }: { os: DownloadKey; size: number }) {
  if (os === "mac") return <Logo icon={siApple} size={size} color="currentColor" />;
  if (os === "linux" || os === "deb") return <Logo icon={siLinux} size={size} color="currentColor" />;
  return <DownloadIcon size={size} strokeWidth={2.4} />;
}

/** One link straight to an installer file. */
export function DownloadLink({ os, from, className, children }: { os: DownloadKey; from: From; className: string; children: React.ReactNode }) {
  return (
    <TrackLink href={DOWNLOADS[os].url} download event="Download" data={{ os, from }} className={className}>
      {children}
    </TrackLink>
  );
}

/** The nav's button: the installer for this computer. */
export function NavDownload() {
  const os = useSystem();
  return (
    <DownloadLink os={os} from="nav" className="press inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-ink px-[18px] text-[14.5px] font-semibold text-paper hover:bg-black">
      <Mark os={os} size={14} />Download
    </DownloadLink>
  );
}

/** The big button for this computer, the other systems under it, and how to open an unsigned app. */
export function Downloads({ from }: { from: Exclude<From, "nav"> }) {
  const os = useSystem();
  const others = (Object.keys(DOWNLOADS) as DownloadKey[]).filter((k) => k !== os);
  return (
    <div className="flex flex-col items-center">
      <DownloadLink os={os} from={from} className="press inline-flex h-[52px] items-center gap-2.5 rounded-full bg-ink px-7 text-[16px] font-semibold text-paper hover:bg-black">
        <Mark os={os} size={17} />Download for {DOWNLOADS[os].label}
      </DownloadLink>
      <p className="mt-2.5 text-[13px] text-ink-3">{DOWNLOADS[os].note} · free</p>
      <p className="mt-3 flex flex-wrap items-center justify-center gap-x-1 gap-y-1 text-[14px] text-ink-3">
        Also for
        {others.map((k, i) => (
          <span key={k} className="inline-flex items-center">
            <DownloadLink os={k} from={from} className="rounded-md pl-1 font-semibold text-ink-2 underline decoration-ink-3/40 underline-offset-4 hover:text-ink hover:decoration-ink">{DOWNLOADS[k].label}</DownloadLink>
            {i < others.length - 1 ? "," : ""}
          </span>
        ))}
        <span className="mx-1 text-hair">|</span>
        <a href={`${DESKTOP_INSTALL}#macos`} className="rounded-md px-1 underline decoration-ink-3/40 underline-offset-4 hover:text-ink">First time opening it?</a>
      </p>
    </div>
  );
}
