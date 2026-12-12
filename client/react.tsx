"use client";

import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { BackendClient, BackendError, functionName } from "./backend";

/**
 * React hooks for Perry's backend, with the names and behaviour the dashboard
 * used from convex/react: useQuery stays current as the data changes, returns
 * undefined while loading, and throws the query's error to the nearest error
 * boundary; "skip" as args runs nothing.
 */

const Context = createContext<BackendClient | null>(null);

export function BackendProvider({ client, children }: { client: BackendClient; children: ReactNode }) {
  return <Context.Provider value={client}>{children}</Context.Provider>;
}

function useClient(): BackendClient {
  const client = useContext(Context);
  if (!client) throw new Error("Wrap the app in <BackendProvider>.");
  return client;
}

/** The client itself, for a one-off call: `useConvex().query(api.x, args)`. */
export const useConvex = useClient;

/** Cached query data remains visible during a reconnect, with an honest transport indicator. */
export function useConnection() {
  const client = useClient();
  return useSyncExternalStore(client.subscribeConnection, client.connectionSnapshot, () => "connecting" as const);
}

/** Moves on whenever the client has let go of what no screen shows: what was made ready ahead can be asked again. */
export function useDropped() {
  const client = useClient();
  return useSyncExternalStore(client.subscribeDropped, client.droppedSnapshot, () => 0);
}

type Query = FunctionReference<"query", "public">;

function useQueryState<Q extends Query>(query: Q, args: FunctionArgs<Q> | "skip") {
  const client = useClient();
  const name = functionName(query);
  const argsKey = args === "skip" ? null : JSON.stringify(args ?? {});
  const subscribe = useCallback((notify: () => void) => argsKey === null ? () => {} : client.subscribe(name, JSON.parse(argsKey), notify), [client, name, argsKey]);
  const read = useCallback(() => argsKey === null ? undefined : client.snapshot(name, JSON.parse(argsKey)), [client, name, argsKey]);
  // Snapshots are new objects each time; keep the last one while nothing in it changed.
  const last = useRef<{ key: string | null; value?: unknown; error?: Error; loaded: boolean } | undefined>(undefined);
  const stable = useCallback(() => {
    const now = read();
    const previous = last.current;
    if (!now) return undefined;
    if (previous && previous.key === argsKey && previous.value === now.value && previous.error === now.error && previous.loaded === now.loaded) return previous;
    last.current = { key: argsKey, ...now };
    return last.current;
  }, [read, argsKey]);
  return useSyncExternalStore(subscribe, stable, () => undefined);
}

export function useQuery<Q extends Query>(query: Q, args: FunctionArgs<Q> | "skip"): FunctionReturnType<Q> | undefined {
  const state = useQueryState(query, args);
  if (state?.error) throw state.error;
  return state?.loaded ? state.value as FunctionReturnType<Q> : undefined;
}

/**
 * Whether what useQuery gives for the same read has come since the screen opened, not from memory: before saying that
 * something is gone, which an older answer can be wrong about.
 */
export function useIsCurrent<Q extends Query>(query: Q, args: FunctionArgs<Q>) {
  const client = useClient();
  const name = functionName(query);
  const argsKey = JSON.stringify(args ?? {});
  const subscribe = useCallback((notify: () => void) => client.subscribe(name, JSON.parse(argsKey), notify), [client, name, argsKey]);
  return useSyncExternalStore(subscribe, () => client.isCurrent(name, JSON.parse(argsKey)), () => false);
}

/**
 * An ancillary read can fail while the page's primary content remains available. With `missingOk`, a Perry too old to
 * have the function (404) leaves it unavailable too, with no value; a refused key still throws.
 */
export function useOptionalQuery<Q extends Query>(query: Q, args: FunctionArgs<Q> | "skip", options?: { missingOk?: boolean }) {
  const state = useQueryState(query, args);
  const error = state?.error;
  if (error && !(error instanceof BackendError && !/dashboard key|DASHBOARD_KEY/i.test(error.message)
    && ([500, 502, 503, 504].includes(error.status) || (options?.missingOk && error.status === 404)
      || (error.status === 400 && /^Argument .* should be an id in /.test(error.message))))) throw error;
  // A function gone from Perry has no current value: what an earlier read gave isn't reported as one. A server error or
  // a lost connection keeps it, as the page keeps what it shows.
  const gone = error instanceof BackendError && error.status === 404;
  return { value: state?.loaded && !gone ? state.value as FunctionReturnType<Q> : undefined, unavailable: Boolean(error) };
}

type Mutation = FunctionReference<"mutation", "public">;
type OptimisticStore = ReturnType<BackendClient["optimisticStore"]>;

export function useMutation<M extends Mutation>(mutation: M) {
  const client = useClient();
  // `api.x.y` is a new reference on every access, so the name is what keeps this stable across renders.
  const name = functionName(mutation);
  return useMemo(() => {
    const make = (optimistic?: (store: OptimisticStore, args: FunctionArgs<M>) => void) => {
      /** Settles once the queries it changed show the change; `onWritten` is called as soon as the server has it. */
      const run = async (args: FunctionArgs<M>, options?: { onWritten?: () => void }): Promise<FunctionReturnType<M>> => {
        const settle = optimistic ? client.beginOptimisticUpdate(store => optimistic(store, args)) : undefined;
        let succeeded = false;
        try {
          const result = await client.mutation(name as unknown as M, args, { onWritten: options?.onWritten });
          succeeded = true;
          return result;
        } finally {
          settle?.(succeeded);
        }
      };
      return Object.assign(run, {
        withOptimisticUpdate: (update: (store: OptimisticStore, args: FunctionArgs<M>) => void) => make(update),
      });
    };
    return make();
  }, [client, name]);
}

type Action = FunctionReference<"action", "public">;

/** `refresh: false`: an action that only reads, or whose writes the change stream announces (client.action). */
export function useAction<A extends Action>(action: A, options: { refresh?: boolean } = {}) {
  const client = useClient();
  const name = functionName(action);
  const refresh = options.refresh;
  return useCallback((args: FunctionArgs<A>): Promise<FunctionReturnType<A>> => client.action(name as unknown as A, args, { refresh }), [client, name, refresh]);
}

type Paginated = FunctionReference<"query", "public", { paginationOpts: { numItems: number; cursor: string | null } }, { page: unknown[]; isDone: boolean; continueCursor: string }>;
type Item<Q extends Paginated> = FunctionReturnType<Q>["page"][number];
export type PaginationStatus = "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";

/**
 * Newest pages first, like convex/react's usePaginatedQuery. It is one live
 * query whose size grows with loadMore, so a message arriving while older ones
 * are shown never opens a gap between pages.
 */
export function usePaginatedQuery<Q extends Paginated>(
  query: Q,
  args: Omit<FunctionArgs<Q>, "paginationOpts"> | "skip",
  options: { initialNumItems: number },
): { results: Item<Q>[]; status: PaginationStatus; loadMore: (numItems: number) => void; trimTo: (numItems: number) => void; isLoading: boolean } {
  const client = useClient();
  const name = functionName(query);
  const generation = client.chatCacheGeneration;
  const argsKey = args === "skip" ? null : JSON.stringify(args);
  const [size, setSize] = useState({ key: argsKey, numItems: options.initialNumItems });
  const numItems = size.key === argsKey ? size.numItems : options.initialNumItems;
  useEffect(() => { if (size.key !== argsKey) setSize({ key: argsKey, numItems: options.initialNumItems }); }, [argsKey, size.key, options.initialNumItems]);
  const shown = useRef<{ client: BackendClient; name: string; key: string | null; generation: number; numItems: number; page: FunctionReturnType<Q> } | undefined>(undefined);
  const page = useQuery(query as unknown as Query, (args === "skip" ? "skip" : { ...args, paginationOpts: { numItems, cursor: null } }) as never) as FunctionReturnType<Q> | undefined;
  const previous = shown.current;
  const sameScope = previous && previous.client === client && previous.name === name && previous.key === argsKey && previous.generation === generation;
  if (args === "skip" || !sameScope) shown.current = undefined;
  if (args !== "skip" && page !== undefined) shown.current = { client, name, key: argsKey, generation, numItems, page };
  // Another size of the same query may stand in while it loads (a larger one, or after trimTo a smaller one);
  // loading another chat or a redacted/session-invalidated query must never carry the old transcript.
  const current = page ?? (sameScope && numItems !== previous.numItems ? previous.page : undefined);
  const loadingMore = current !== undefined && page === undefined;
  const status: PaginationStatus = args === "skip" || current === undefined ? "LoadingFirstPage" : loadingMore ? "LoadingMore" : current.isDone ? "Exhausted" : "CanLoadMore";
  const loadMore = useCallback((more: number) => setSize((previous) => ({ key: argsKey, numItems: (previous.key === argsKey ? previous.numItems : options.initialNumItems) + more })), [argsKey, options.initialNumItems]);
  /** Drop the older pages: the query asks for the newest `keep` again, and the rest is let go once it answers. */
  const trimTo = useCallback((keep: number) => setSize((previous) => previous.key === argsKey && previous.numItems > keep ? { key: argsKey, numItems: keep } : previous), [argsKey]);
  return { results: (current?.page ?? []) as Item<Q>[], status, loadMore, trimTo, isLoading: status === "LoadingFirstPage" || status === "LoadingMore" };
}
