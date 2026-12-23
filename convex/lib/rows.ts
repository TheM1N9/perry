/**
 * What Perry's own store (server/db.ts) does that Convex's query types don't
 * name, so a long table is never read whole for a number or a few matches.
 */

/** How many documents an index range (or a whole table) holds, without reading them. */
export async function countRows(range: { collect(): Promise<unknown[]> }): Promise<number> {
  return await (range as unknown as { count(): Promise<number> }).count();
}

/** Inside a query's filter: the field's text holds `words` as written. SQLite rules the other rows out, so they are never parsed. */
export function contains<T>(q: { field(name: never): unknown; eq(a: never, b: never): T }, field: string, words: string): T {
  const own = q as unknown as { field(name: string): unknown; contains(a: unknown, b: string): T };
  return own.contains(own.field(field), words);
}
