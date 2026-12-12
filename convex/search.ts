import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { searchMeetings, type MeetingSearch } from "./meetings";

/**
 * One search for what lives in the database: meeting titles, notes and transcript moments (the meeting search, meetings.ts
 * `searchMeetings`, which this reads rather than copies), to-dos and library files. Chats and Brain are searched by actions
 * (dashboard.searchChats, pages.search: they read message files and embeddings, which a query cannot), and the screens
 * ask those beside this one. `limit` grows for "Show more", as the meeting search does: each reading is a bounded one,
 * and what the owner deleted is not in the tables to be found.
 */
export type TodoHit = { id: Id<"todos">; title: string; dueAt?: number; done: boolean };
export type FileHit = { id: Id<"library">; name: string; kind: string; createdAt: number };
export type Everything = { meetings: MeetingSearch; todos: { results: TodoHit[]; more: boolean }; files: { results: FileHit[]; more: boolean } };

/** Rows read for the to-dos and files, newest first. */
const TODOS_READ = 500;
const FILES_READ = 2000;
/** Done to-dos this recent are searched; older ones are history. */
const DONE_DAYS = 90;

/** As the library stores its search text: lower-cased by `toLowerCase` (library.ts). */
const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

export const everything = query({
  args: { key: v.string(), q: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<Everything> => {
    assertDashboardKey(args.key);
    const text = args.q.trim().slice(0, 200);
    const limit = Math.min(50, Math.max(1, Math.floor(args.limit ?? 5)));
    if (text.length < 2) return { meetings: { results: [], more: false }, todos: { results: [], more: false }, files: { results: [], more: false } };
    const meetings = await searchMeetings(ctx, text, limit);

    const needles = words(text);
    const todos: TodoHit[] = [];
    let moreTodos = false;
    const open = await ctx.db.query("todos").withIndex("by_done", (q) => q.eq("doneAt", undefined)).take(TODOS_READ);
    const done = await ctx.db.query("todos").withIndex("by_done", (q) => q.gt("doneAt", Date.now() - DONE_DAYS * 86_400_000)).order("desc").take(TODOS_READ);
    for (const todo of [...open, ...done]) {
      const title = todo.title.toLowerCase();
      if (!needles.every((needle) => title.includes(needle))) continue;
      if (todos.length >= limit) { moreTodos = true; break; }
      todos.push({ id: todo._id, title: todo.title, ...(todo.dueAt !== undefined ? { dueAt: todo.dueAt } : {}), done: todo.doneAt !== undefined });
    }

    const files: FileHit[] = [];
    let moreFiles = false;
    let read = 0;
    for await (const item of ctx.db.query("library").withIndex("by_created").order("desc")) {
      if (++read > FILES_READ) break;
      if (!needles.every((needle) => item.search.includes(needle))) continue;
      // A chat with someone else never puts a file here (library.ts listed); this keeps it so whatever wrote the row.
      if (item.conversationId && (await ctx.db.get(item.conversationId))?.contactId) continue;
      if (files.length >= limit) { moreFiles = true; break; }
      files.push({ id: item._id, name: item.name, kind: item.kind, createdAt: item.createdAt });
    }
    return { meetings, todos: { results: todos, more: moreTodos }, files: { results: files, more: moreFiles } };
  },
});
