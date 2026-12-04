"use client"

import * as React from "react"
import { cn } from "cn"
import { ChevronRightIcon, RotateCwIcon, TriangleAlertIcon } from "lucide-react"
import { errorText } from "@/lib/format"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Spinner } from "@/components/ui/spinner"

/**
 * Something failed: what happened (`title`, in plain words: "Couldn't load your meetings"), what it means or what
 * to try (`children`), and a way on: Retry (`onRetry`, busy while it runs, and pressed once however often it's
 * clicked) and/or the next step (`action`). The server's own message, when given as `error`, sits folded under
 * "Details" for whoever wants it, never as the headline.
 *
 * `layout="page"` centres it for a view that failed as a whole; `layout="inline"` (the default) fits a section.
 */
function ErrorState({
  title,
  children,
  error,
  onRetry,
  retryLabel = "Try again",
  action,
  layout = "inline",
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  title: React.ReactNode
  error?: unknown
  onRetry?: () => unknown
  retryLabel?: string
  action?: React.ReactNode
  layout?: "page" | "inline"
}) {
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
      // A retry that fails again leaves this state showing; the caller re-renders it with the new error.
    } finally {
      running.current = false
      if (mounted.current) setRetrying(false)
    }
  }
  const detail = error === undefined ? "" : errorText(error)
  const page = layout === "page"
  return (
    <div
      data-slot="error-state"
      data-layout={layout}
      role="alert"
      className={cn(page ? "flex flex-col items-center px-6 py-12 text-center" : "flex items-start gap-3 py-1", className)}
      {...props}
    >
      <span
        className={cn(
          "grid shrink-0 place-items-center text-destructive",
          page ? "mb-4 size-10 rounded-lg bg-destructive/10 [&_svg]:size-5" : "mt-px size-5 [&_svg]:size-4"
        )}
      >
        <TriangleAlertIcon aria-hidden />
      </span>
      <div className={cn("min-w-0", page && "flex flex-col items-center")}>
        <p className={cn("font-medium text-balance", page ? "text-md" : "text-sm")}>{title}</p>
        {children && (
          <div className={cn("text-sm text-pretty text-muted-foreground", page ? "mt-1 max-w-sm" : "mt-0.5 max-w-prose")}>
            {children}
          </div>
        )}
        {(onRetry || action) && (
          <div className={cn("flex flex-wrap items-center gap-2", page ? "mt-4 justify-center" : "mt-3")}>
            {onRetry && (
              <Button
                size="sm"
                variant={action ? "outline" : "default"}
                onClick={() => void retry()}
                disabled={retrying}
                aria-busy={retrying || undefined}
              >
                {retrying ? <Spinner data-icon="inline-start" className="size-3.5" /> : <RotateCwIcon data-icon="inline-start" aria-hidden />}
                {retryLabel}
              </Button>
            )}
            {action}
          </div>
        )}
        {detail && (
          <Collapsible className={cn("mt-3 w-full", page && "max-w-sm")}>
            <CollapsibleTrigger
              render={<Button size="xs" variant="ghost" className="group -ml-2 text-muted-foreground" />}
            >
              <ChevronRightIcon
                data-icon="inline-start"
                className="group-data-panel-open:rotate-90 motion-safe:transition-transform"
                aria-hidden
              />
              Details
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre className="mt-1 max-h-48 overflow-auto rounded-lg bg-muted p-3 text-left font-mono text-xs whitespace-pre-wrap text-muted-foreground">
                {detail.slice(0, 1200)}
              </pre>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  )
}

export { ErrorState }
