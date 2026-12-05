"use client"

import * as React from "react"
import { cn } from "cn"
import { CloudOffIcon, HistoryIcon } from "lucide-react"
import { fullDate, timeOf } from "@/lib/format"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange)
  window.addEventListener("offline", onChange)
  return () => {
    window.removeEventListener("online", onChange)
    window.removeEventListener("offline", onChange)
  }
}

/** Whether the browser thinks it has a network, from its own online/offline events. The server render says yes. */
function useOnline(): boolean {
  return React.useSyncExternalStore(subscribe, () => navigator.onLine, () => true)
}

/** "3:04 PM" today, else the date as well. */
function when(at: number) {
  return new Date(at).toDateString() === new Date().toDateString() ? timeOf(at) : fullDate(at)
}

/**
 * Data shown from the last time Perry answered, said in plain words above it: "Offline — showing what Perry had
 * at 3:04 PM", or, online but not refreshed, "Couldn't refresh — showing what Perry had at 3:04 PM". Keep the data
 * readable under it; this only says how old it is. `offline` defaults to the browser's own online state.
 * `onRetry` adds a quiet Retry, busy while it runs (offline too: the browser can be wrong about Perry's network).
 */
function StaleNotice({
  at,
  offline,
  onRetry,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  /** When the data shown was last fresh (ms since the epoch). */
  at: number
  offline?: boolean
  onRetry?: () => unknown
}) {
  const online = useOnline()
  const isOffline = offline ?? !online
  const [retrying, setRetrying] = React.useState(false)
  const running = React.useRef(false)
  const mounted = React.useRef(true)
  React.useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const retry = async () => {
    if (!onRetry || running.current) return
    running.current = true
    setRetrying(true)
    try {
      await onRetry()
    } catch {
      // Still stale: the notice stays, and the caller moves `at` when a refresh lands.
    } finally {
      running.current = false
      if (mounted.current) setRetrying(false)
    }
  }
  const Icon = isOffline ? CloudOffIcon : HistoryIcon
  return (
    <div
      data-slot="stale-notice"
      data-offline={isOffline || undefined}
      role="status"
      className={cn(
        "flex min-h-8 items-center gap-2 rounded-lg bg-warning-soft px-2.5 py-1 text-sm text-warning",
        className
      )}
      {...props}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 text-pretty">
        {isOffline ? "Offline" : "Couldn't refresh"} — showing what Perry had at{" "}
        <time dateTime={new Date(at).toISOString()} title={fullDate(at)} suppressHydrationWarning>{when(at)}</time>
      </p>
      {onRetry && (
        <Button
          size="xs"
          variant="ghost"
          className="-my-0.5 -mr-1.5 text-current hover:bg-warning/10 hover:text-current"
          onClick={() => void retry()}
          disabled={retrying}
          aria-busy={retrying || undefined}
        >
          {retrying && <Spinner data-icon="inline-start" />}
          Retry
        </Button>
      )}
    </div>
  )
}

export { StaleNotice, useOnline }
