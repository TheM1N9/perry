/**
 * The server functions the chats need that are newer than this checkout's
 * backend (the apps plan, contract C7 and C8). They are named here with the
 * contract's shapes, so the app builds before they land; once they are in
 * convex/, `api.dashboard.listChatsPage` and `api.dashboard.attachStorage`
 * take their place.
 */
import { makeFunctionReference } from "convex/server";
import type { ChatSummary } from "@/convex/dashboard";
import type { Id } from "@/convex/_generated/dataModel";

export type ChatListItem = ChatSummary & {
  /** With a search: the words around the match in one of its messages. */
  snippet?: string;
  /** Asked for with `preview`: its last message in a line. */
  preview?: string;
};

export type ChatsPage = { page: ChatListItem[]; isDone: boolean; continueCursor: string };

/** C7: the chat list a page at a time, newest first (pinned on top), optionally only the chats a search finds. */
export const listChatsPage = makeFunctionReference<"query", { key: string; cursor: string | null; numItems: number; search?: string; settled?: boolean; personal?: boolean; preview?: boolean; projectId?: Id<"projects"> | null }, ChatsPage>("dashboard:listChatsPage");

/** C8: a file uploaded to generateUploadUrl's address, attached to the message sent with this messageKey. */
export const attachStorage = makeFunctionReference<"mutation", {
  key: string; conversationId: Id<"conversations">; messageKey: string; storageId: Id<"_storage">; name: string; mime: string;
}, Id<"chatAttachments">>("dashboard:attachStorage");
