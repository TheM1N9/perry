import { Skeleton } from "@/components/ui/skeleton";

/*
 * What Board and Library show while their own code is still on the way. Both read the address, so their pages wrap
 * them in Suspense, and without a fallback the screen stayed blank until the code arrived. Server components on
 * purpose: a fallback inside the screen's own client module would wait for that same code.
 */

export function BoardSkeleton() {
  return (
    <div className="flex h-svh min-w-0 flex-1 flex-col" role="status" aria-label="Loading">
      {/* The Board's 3rem top bar with its title, its row of views, then the search row. */}
      <div className="shrink-0 border-b">
        <div className="flex h-12 items-center gap-2 pl-[calc(0.75rem+var(--desktop-inset-left,0px))] pr-[calc(0.75rem+var(--desktop-inset-right,0px))]">
          <span className="size-7 shrink-0" />{/* where the sidebar toggle goes */}
          <span className="text-sm font-medium">Board</span>
        </div>
        <div className="flex gap-2 px-4 pb-2 sm:px-6">{[0, 1, 2].map((index) => <Skeleton key={index} className="h-8 w-20" />)}</div>
      </div>
      <div className="shrink-0 border-b px-4 py-3 sm:px-6"><Skeleton className="h-9 w-full max-w-md" /></div>
      <div className="space-y-3 px-4 py-4">{[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-9" />)}</div>
    </div>
  );
}

/** The Library's page frame (the top bar's room, title and line), its search box and the gallery. */
export function LibrarySkeleton() {
  return (
    <div className="flex-1" role="status" aria-label="Loading">
      <div className="h-12" />
      <div className="mx-auto w-full max-w-5xl px-4 pt-4 pb-24 sm:px-8 sm:pt-8">
        <div className="mb-8">
          <h1 className="text-2xl font-semibold tracking-[-0.02em]">Library</h1>
          <p className="mt-1.5 max-w-prose text-md text-muted-foreground">Your files: uploads, working documents and things Perry made.</p>
        </div>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="mt-3 h-8 w-80 max-w-full" />
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-xl" />)}
        </div>
      </div>
    </div>
  );
}
