import type * as React from "react"
import { cn } from "cn"

/**
 * Nothing here yet, and what to do about it: an icon, what is missing (`title`), one line on why or what will
 * show up here (`children`), and the one thing to do next (`action`, usually a Button).
 *
 * `layout="page"` centres it for a view that is empty as a whole; `layout="inline"` (the default) lays it on the
 * page like a row, for an empty section among others. It takes no more height than the content it stands in for
 * would at a glance, so the page doesn't jump when the first item arrives.
 */
function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  layout = "inline",
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  /** A lucide icon (the component, not an element). */
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  title: React.ReactNode
  action?: React.ReactNode
  layout?: "page" | "inline"
}) {
  const page = layout === "page"
  return (
    <div
      data-slot="empty-state"
      data-layout={layout}
      data-empty
      className={cn(
        page ? "flex flex-col items-center px-6 py-12 text-center" : "flex items-start gap-3 py-1",
        className
      )}
      {...props}
    >
      {Icon && (
        <span
          className={cn(
            "grid shrink-0 place-items-center text-muted-foreground",
            page ? "mb-4 size-10 rounded-lg bg-muted [&_svg]:size-5" : "mt-px size-5 [&_svg]:size-4"
          )}
        >
          <Icon aria-hidden />
        </span>
      )}
      <div className={cn("min-w-0", page && "flex flex-col items-center")}>
        <p className={cn("font-medium text-balance", page ? "text-md" : "text-sm")}>{title}</p>
        {children && (
          <div className={cn("text-sm text-pretty text-muted-foreground", page ? "mt-1 max-w-sm" : "mt-0.5 max-w-prose")}>
            {children}
          </div>
        )}
        {action && <div className={cn("flex flex-wrap items-center gap-2", page ? "mt-4 justify-center" : "mt-3")}>{action}</div>}
      </div>
    </div>
  )
}

export { EmptyState }
