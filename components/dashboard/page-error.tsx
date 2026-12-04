"use client";

import { catchError, type ErrorInfo } from "next/error";
import { DashboardVersionError } from "@/client/backend";
import { TriangleAlertIcon } from "lucide-react";
import { errorText } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { TopBar } from "./common";

/**
 * A query that fails throws while rendering. The usual cause is a session that
 * ended (signed out, or the key rotated), so that case offers to unlock again; otherwise the rest of the
 * dashboard keeps working around the page that failed.
 */
function PageErrorFallback({ onLock, wholeDashboard }: { onLock: () => void; wholeDashboard?: boolean }, { error, reset }: ErrorInfo) {
  const message = errorText(error);
  const keyProblem = /dashboard key|DASHBOARD_KEY/i.test(message);
  const updated = error instanceof DashboardVersionError;
  const stale = /No (public )?(function|query|mutation|action) named/i.test(message);
  // A paired phone or desktop app's dashboard view (server/devices.ts): a page it may not use, or the device was removed.
  const denied = /^Not available on this device/.test(message);
  const removed = /^This device was removed from Perry/.test(message);
  if (denied || removed) {
    return (
      <>
        {!wholeDashboard && <TopBar />}
        <main className="mx-auto w-full max-w-xl px-6 py-16" role="alert" data-device-refused>
          <TriangleAlertIcon className="size-6 text-muted-foreground" aria-hidden />
          <h1 className="mt-4 text-xl font-semibold tracking-tight">{removed ? "This device was removed from Perry" : "Not available on this device"}</h1>
          <p className="mt-2 text-md text-pretty text-muted-foreground">
            {removed ? "Pair it again from Settings → Devices on Perry's computer." : "Do this in the dashboard on Perry's computer."}
          </p>
          {denied && !wholeDashboard && <p className="mt-2 text-sm text-muted-foreground">You can still use the sidebar to open another page.</p>}
        </main>
      </>
    );
  }
  return (
    <>
      {!wholeDashboard && <TopBar />}
      <main className="mx-auto w-full max-w-xl px-6 py-16" role="alert">
        <TriangleAlertIcon className="size-6 text-destructive" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold tracking-tight">{keyProblem ? "This browser was signed out" : updated ? "Reload Perry" : "This page couldn't load"}</h1>
        <p className="mt-2 text-md text-pretty text-muted-foreground">
          {keyProblem
            ? "This browser's session ended: it signed out elsewhere, or the dashboard key was rotated. Unlock again with the current key."
            : updated ? message : stale
              ? "Perry's server is running older code than this page. Choose Update Perry in the Perry app's menu on his computer, then reload."
              : wholeDashboard
                ? "Perry's server returned an error. Try again, or reload the dashboard."
                : "Perry's server returned an error. You can still use the sidebar to open another page."}
        </p>
        {!keyProblem && !updated && <pre className="mt-4 max-h-48 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap text-muted-foreground">{message.slice(0, 1200)}</pre>}
        <div className="mt-6 flex gap-2">
          {keyProblem
            ? <Button onClick={onLock}>Unlock again</Button>
            : !updated && <Button onClick={() => reset()}>Try again</Button>}
          <Button variant={updated ? "default" : "outline"} onClick={() => window.location.reload()}>Reload</Button>
        </div>
      </main>
    </>
  );
}

export const PageErrorBoundary = catchError(PageErrorFallback);
