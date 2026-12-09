import { Skeleton } from "@/components/ui/skeleton";

/*
 * What Board and Library show while their own code is still on the way. Both read the address, so their pages wrap
 * them in Suspense, and without a fallback the screen stayed blank until the code arrived. Server components on
 * purpose: a fallback inside the screen's own client module would wait for that same code.
 */

/** The Board's columns while its work loads, under the toolbar. */
export function BoardColumnsSkeleton() {
  return <div role="status" aria-label="Loading" className="flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pt-2.5 pb-3">{[4, 3, 2, 3].map((cards, index) => <div key={index} className="max-w-82.5 min-w-60 flex-1 space-y-1.5 rounded-xl bg-sidebar p-1.5">
    <Skeleton className="m-1.5 h-4 w-24" />{Array.from({ length: cards }, (_, card) => <Skeleton key={card} className="h-21 rounded-lg" />)}
  </div>)}</div>;
}

export function BoardSkeleton() {
  return (
    <div className="flex h-svh min-w-0 flex-1 flex-col">
      {/* The Board's one toolbar, then its columns. */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pl-[calc(0.75rem+var(--desktop-inset-left,0px))] pr-[calc(0.75rem+var(--desktop-inset-right,0px))]">
        <span className="size-7 shrink-0" />{/* where the sidebar toggle goes */}
        <span className="rounded-lg bg-accent px-2.25 py-1 text-sm leading-5 font-medium">Board</span>
      </div>
      <BoardColumnsSkeleton />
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
