import type { z } from "zod";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import type { MessagePage, StoredMessage } from "../agentStore";

/**
 * Chat history and tool definitions, called as the code called them when they
 * came from @convex-dev/agent, minus its component argument. The data is in
 * agentStore.ts.
 */

type Runner = Pick<ActionCtx, "runQuery"> & Partial<Pick<ActionCtx, "runMutation">>;
type Writer = Pick<ActionCtx, "runQuery" | "runMutation">;

export async function createThread(ctx: Writer, args: { userId?: string; title?: string }): Promise<string> {
  return await ctx.runMutation(internal.agentStore.createThread, args);
}

/** A fresh engine session's view of the chat so far: its last messages, as lines. */
export function handoffText(messages: Array<{ message?: { role: string }; text?: string }>, chatId?: string): string | undefined {
  const lines = messages.filter(item => item.message?.role === "user" || item.message?.role === "assistant")
    .map(item => `${item.message!.role}: ${item.text ?? ""}`);
  const complete = lines.join("\n\n");
  if (!complete) return undefined;
  if (complete.length <= 96_000) return complete;
  const opening = lines.slice(0, 8).map(line => line.slice(0, 3000)).join("\n\n");
  const tail = lines.slice(8).join("\n\n").slice(-64_000);
  return `${opening}\n\n[Context handoff shortened. Earlier requirements above are retained. Full messages and attachment references remain available through read_chat with chatId ${chatId ?? "this chat"}; use its cursor to read older pages. Read the original record before relying on omitted details.]\n\n${tail}`;
}

export async function historyOf(ctx: Runner, conversation: Pick<Doc<"conversations">, "threadId"> & { _id?: string }): Promise<string | undefined> {
  const page = await listMessages(ctx, {
    threadId: conversation.threadId,
    excludeToolMessages: true,
    paginationOpts: { cursor: null, numItems: 150 },
  });
  if (page.isDone) return handoffText(page.page.reverse(), conversation._id);
  const first = await ctx.runQuery(internal.agentStore.firstMessages, { threadId: conversation.threadId });
  return handoffText([...first, { message: { role: "assistant" }, text: `[Older messages available using read_chat, chatId ${conversation._id}, cursor ${page.continueCursor}.]` }, ...page.page.reverse()], conversation._id);
}

export async function listMessages(
  ctx: Runner,
  args: { threadId: string; excludeToolMessages?: boolean; paginationOpts: { numItems: number; cursor: string | null } },
): Promise<MessagePage> {
  return await ctx.runQuery(internal.agentStore.listMessages, {
    threadId: args.threadId,
    excludeToolMessages: args.excludeToolMessages,
    paginationOpts: { numItems: args.paginationOpts.numItems, cursor: args.paginationOpts.cursor ?? null },
  });
}

export async function saveMessages(
  ctx: Writer,
  args: {
    threadId: string;
    userId?: string;
    order?: "next";
    runId?: Id<"runs">;
    messages: Array<{ role: "user" | "assistant" | "system" | "tool"; content: string; perryReaction?: string }>;
    metadata?: Array<{ provider?: string; model?: string }>;
  },
) {
  return await ctx.runMutation(internal.agentStore.saveMessages, {
    threadId: args.threadId,
    userId: args.userId,
    messages: args.messages,
    ...(args.runId ? { runId: args.runId } : {}),
    metadata: args.metadata?.map((item) => ({ provider: item.provider, model: item.model })),
  });
}

export async function searchMessages(ctx: Runner, args: { userId: string; text: string; limit?: number }): Promise<StoredMessage[]> {
  return await ctx.runQuery(internal.agentStore.searchMessages, args);
}

export async function deleteThread(ctx: Writer, threadId: string): Promise<void> {
  await ctx.runMutation(internal.agentStore.deleteThread, { threadId });
}

export async function deleteMessages(ctx: Writer, messageIds: string[]): Promise<void> {
  await ctx.runMutation(internal.agentStore.deleteMessages, { messageIds });
}

/** What a tool's execute receives: the backend's context, plus who and which chat the call is for. */
/** conversationId: the chat the turn is in, so what a tool sets up can report back there. */
/**
 * readOnly is server-owned: it carries preparation/provenance restrictions into the account executor, never tool arguments.
 * What a tool call is made with (mcp.ts): who, which chat, whether a scheduled job's turn, and `outside`, whether
 * the turn read something from outside before it (a web page, an app's data, someone else's message), so what it
 * writes to Brain is marked as from outside and cannot instruct later turns (issue #136).
 */
export type ToolCtx = ActionCtx & { userId?: string; threadId?: string; fromJob?: boolean; conversationId?: Id<"conversations">; turnId?: Id<"codexTurns">; outside?: boolean; firstOutside?: boolean; readOnly?: boolean; signal?: AbortSignal };

/**
 * A tool the assistant can call: a description, a zod input schema and an
 * execute that receives the context the caller binds (see mcp.ts).
 */
export function createTool<Schema extends z.ZodType, Output>(definition: {
  description: string;
  inputSchema: Schema;
  execute: (ctx: ToolCtx, input: z.infer<Schema>, options: { toolCallId: string; messages: unknown[] }) => Promise<Output>;
}) {
  return {
    description: definition.description,
    inputSchema: definition.inputSchema,
    ctx: undefined as ToolCtx | undefined,
    execute(this: { ctx?: ToolCtx }, input: z.infer<Schema>, options: { toolCallId: string; messages: unknown[] }): Promise<Output> {
      if (!this.ctx) throw new Error("A tool runs with the context its caller binds.");
      return definition.execute(this.ctx, input, options);
    },
  };
}
