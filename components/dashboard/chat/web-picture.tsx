"use client";

import { ImageIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useAction } from "@/client/react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/convex/_generated/api";
import { useDashboardKey } from "@/lib/session";

/** The site a picture is on, or null for one of Perry's own: on this origin, or in the page already. */
export function pictureSite(src: string): string | null {
  const here = typeof location === "undefined" ? "http://perry.invalid" : location.origin;
  try {
    const url = new URL(src, here);
    return url.origin === here || url.protocol === "data:" || url.protocol === "blob:" ? null : url.hostname.replace(/^www\./, "") || src;
  } catch {
    return src;
  }
}

/** A picture's full address, when it is one on the web: a note can hold any words there. */
function webAddress(src: string): string | null {
  try {
    const url = new URL(src, location.href);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * A picture from the web in words Perry or someone else wrote. Asking a site
 * for one tells it whatever the address says, so nothing is asked until the
 * owner does. Perry then gets it for the page (convex/web.ts, picture), which
 * may load none itself (proxy.ts).
 */
export function WebPicture({ src, alt, site, show }: {
  src: string; alt: string; site: string;
  /** How the picture shows once it is here (markdown.tsx: one that opens in the media viewer). */
  show?: (image: string, onError: () => void) => ReactNode;
}) {
  const key = useDashboardKey();
  const load = useAction(api.web.picture, { refresh: false });
  const [state, setState] = useState<"waiting" | "loading" | "failed" | { image: string }>("waiting");
  if (typeof state === "object") return show ? show(state.image, () => setState("failed")) : <img src={state.image} alt={alt} title={src} decoding="async" onError={() => setState("failed")} />;
  const failed = state === "failed";
  return (
    <Button type="button" variant="outline" disabled={state === "loading"} data-web-picture={state} title={src}
      className="h-auto min-h-11 max-w-full gap-2 px-3 py-2 text-left font-normal whitespace-normal text-muted-foreground sm:min-h-9"
      onClick={(event) => {
        // A picture can be a link's words: this is not a click on the link.
        event.preventDefault();
        event.stopPropagation();
        const url = webAddress(src);
        if (!url) { setState("failed"); return; }
        if (failed) { window.open(url, "_blank", "noopener,noreferrer"); return; }
        setState("loading");
        void load({ key, url }).then(({ image }) => setState(image ? { image } : "failed"), () => setState("failed"));
      }}>
      {state === "loading" ? <Spinner /> : <ImageIcon aria-hidden />}
      <span className="min-w-0 [overflow-wrap:anywhere]">{alt || "Picture"} from {site}</span>
      <span className="shrink-0 font-medium text-foreground">{!failed ? "Show" : webAddress(src) ? "Didn’t load. Open" : "Didn’t load"}</span>
    </Button>
  );
}
