import { createHash } from "node:crypto";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ArgumentError } from "../server/validate";
import { askPreference } from "./approvals";
import { editProposal } from "./compaction";
import { ENGINE_LABELS, type EngineKind } from "./lib/engines";
import { assertDashboardKey } from "./lib/auth";
import { dropLine, memoryPage, rewordLine, secretIn } from "./pages";

type Writing = Doc<"writing">;
const read = (ctx: QueryCtx) => ctx.db.query("writing").first();
async function save(ctx: MutationCtx, row: Writing | null, patch: Partial<Writing>) {
  if (row) await ctx.db.patch(row._id, patch);
  else await ctx.db.insert("writing", patch);
}

const normalize = (word: string) => word.normalize("NFKC").toLowerCase();
const digest = (word: string) => createHash("sha256").update(normalize(word)).digest("hex");
const compact = (text: string) => text.replace(/\s+/g, " ").trim();
const validWord = (word: string) => word.length <= 48 && /^[\p{L}\p{M}][\p{L}\p{M}\d .’'+#-]*$/u.test(word);

async function answers(ctx: QueryCtx) {
  const rows = await ctx.db.query("memories").withIndex("by_answer", q => q.gt("answerSlot", "")).collect();
  return rows.filter(line => line.pageId && !line.archivedAt && !line.supersededBy && line.origin === "owner" && !line.projectId && !line.conversationId);
}

// Only recognize direct requests. Do not quote the message, paste or attachment into Brain.
const cues: Array<[string, RegExp, string]> = [
  ["length", /^(?:shorter|too (?:long|verbose)|more concise|(?:keep (?:it|answers|replies)|be|make (?:it|answers|replies)) (?:short(?:er)?|brief|concise)|(?:i prefer )?(?:short|concise|brief) (?:answers|replies))\b/i, "Keep answers short."],
  ["length", /^(?:more detail(?:ed)?|too (?:short|brief)|(?:give me |include |add )more detail|(?:i prefer )?(?:detailed|longer) (?:answers|replies))\b/i, "Give detailed answers."],
  ["format", /^(?:(?:use|prefer|i prefer|write in|answer in) )?(?:bullets?|bullet points?|bulleted lists?)\b/i, "Use bullet points."],
  ["format", /^(?:no bullets?|(?:don['’]t|do not) use bullets?|(?:(?:use|i prefer|write in|answer in) )?(?:prose|paragraphs))\b/i, "Write in prose."],
  ["units", /^(?:(?:use|i prefer|switch to) )?metric\b/i, "Use metric units."],
  ["units", /^(?:(?:use|i prefer|switch to) )?imperial\b/i, "Use imperial units."],
];
function explicit(text: string) {
  const found = new Map<string, string>();
  for (const part of text.split(/[,;.!?\n]|\s+and\s+/i).slice(0, 10)) {
    const words = part.trim().replace(/^(?:(?:please|always|from now on) )+/i, "");
    for (const [slot, pattern, answer] of cues) if (pattern.test(words)) found.set(slot, answer);
    const language = /^(?:(?:answer|respond|reply|write|speak)(?: to me)? in|use|switch to|i prefer) (english|spanish|french|german|italian|telugu|hindi|tamil|kannada|marathi|bengali|malayalam|chinese|mandarin|japanese|portuguese|korean|arabic|dutch|russian|polish|turkish|urdu|swedish|indonesian)\b/i.exec(words)?.[1];
    if (language) found.set("language", "Reply in " + language[0].toUpperCase() + language.slice(1).toLowerCase() + ".");
    const units = /^(?:use|i prefer|switch to) (celsius|fahrenheit|kilomet(?:er|re)s|miles|kilograms|pounds)\b/i.exec(words)?.[1];
    if (units) found.set("units", "Use " + (/celsius|fahrenheit/i.test(units) ? units[0].toUpperCase() + units.slice(1).toLowerCase() : units.toLowerCase()) + ".");
    const engine = /^(?:use|switch to|i prefer) (claude|codex|gemini|grok|cursor|opencode)(?: ([a-z0-9.-]{2,36}))? for (.+)$/i.exec(words);
    if (engine) {
      const task = taskOf(engine[3]);
      if (task) found.set("engine-" + task, "Prefer " + ENGINE_LABELS[engine[1].toLowerCase() as EngineKind] + (engine[2] ? " (" + engine[2] + ")" : "") + " for " + task + ".");
    }
    const tone = /^(?:(?:be|sound|keep it|make it|use|i prefer) )?(?:an? )?(?:more )?(formal|casual|direct|friendly|warm|professional|neutral|playful|conversational|informal)(?: tone)?(?: please)?$/i.exec(words)?.[1];
    if (tone) found.set("tone", (/^[aeiou]/i.test(tone) ? "Use an " : "Use a ") + tone.toLowerCase() + " tone.");
  }
  return found;
}

function taskOf(text: string) {
  if (/\b(code|coding|debug|bug|refactor|implement|typescript|python|pull request)\b/i.test(text)) return "coding";
  if (/\b(mail|email|reply|inbox|emails)\b/i.test(text)) return "email";
  if (/\b(research|investigate|look up|sources)\b/i.test(text)) return "research";
  if (/\b(draft|write|writing|rewrite|edit|proofread)\b/i.test(text)) return "writing";
  if (/\b(analysis|analyze|analyse|spreadsheet|data)\b/i.test(text)) return "analysis";
  if (/\b(meeting|meetings|transcript)\b/i.test(text)) return "meetings";
}

export async function proposeAnswer(ctx: MutationCtx, slot: string, words: string, by: "assistant" | "job" = "assistant") {
  const text = compact(words);
  if (!text || text.length > 160 || (await read(ctx))?.learnAnswers === false) return;
  const key = "answer:" + slot;
  const last = await ctx.db.query("brainProposals").withIndex("by_key", q => q.eq("key", key)).order("desc").first();
  if (last?.status === "pending") return last._id;
  if (last?.status !== "stale" && last?.after[0] === text && Date.now() - last.createdAt < 90 * 86_400_000) return;
  const current = (await answers(ctx)).find(line => line.answerSlot === slot);
  if (current?.text === text || await secretIn(ctx, text)) return;
  const page = await memoryPage(ctx, { kind: "about" });
  if (current && current.pageId !== page._id) return;
  const id = await ctx.db.insert("brainProposals", {
    key, answerSlot: slot, pageId: page._id, section: "Answer preferences",
    kind: current ? "condense" : "infer", before: current ? [{ id: current._id, text: current.text }] : [],
    after: [text], by, summary: "How you like answers", status: "pending", createdAt: Date.now(),
  });
  await askPreference(ctx, id, text);
  return id;
}

export async function modelPicked(ctx: MutationCtx, chat: Doc<"conversations">, engine?: EngineKind, model?: string, text = "") {
  if (chat.contactId || chat.jobId || chat.taskId || !engine || (chat.engine === engine && (model || undefined) === chat.model)) return;
  const task = taskOf(text) ?? taskOf(chat.title ?? "");
  if (task) await proposeAnswer(ctx, "engine-" + task, "Prefer " + ENGINE_LABELS[engine] + (model ? " (" + model + ")" : "") + " for " + task + ".");
}

export async function learnWords(ctx: MutationCtx, text: string) {
  // Distinctive product spellings, acronyms and explicit names only. Never retain the surrounding text.
  const matches = text.matchAll(/(?:\b(?:[Nn]icknamed|[Nn]ickname is|[Cc]alled|[Pp]roduct|[Pp]roject|[Cc]odename|[Cc]all me) +)(\p{Lu}[\p{L}\d-]{1,30})\b|\b([A-Z]{3,10}|[a-zA-Z]{1,24}[a-z][A-Z][a-zA-Z\d]{1,22})\b/gu);
  const terms = [...new Set(Array.from(matches, m => m[1] ?? m[2]))]
    .filter(word => validWord(word) && !/^(?:THE|AND|FOR|NOT|YES|YOU|ALL|PLEASE|TODO|FROM|THIS|THAT)$/.test(word)).slice(0, 8);
  if (!terms.length) return;
  const row = await read(ctx);
  if (row?.learnWords === false || await secretIn(ctx, text)) return;
  const fresh = terms.filter(word => !row?.excluded?.includes(digest(word)) && !row?.learned?.includes(word));
  if (fresh.length) await save(ctx, row, { learned: [...fresh, ...row?.learned ?? []].slice(0, 64) });
}

export async function ownerText(ctx: MutationCtx, text: string) {
  const words = text.split(/<!-- attachments:|\n\s*>/)[0].trim();
  if (!words || words.startsWith("/") || words.includes("~~~") || words.includes("```")) return;
  if (words.length <= 320) for (const [slot, answer] of explicit(words)) await proposeAnswer(ctx, slot, answer);
  await learnWords(ctx, words);
}

export async function reaction(ctx: MutationCtx, id: string, text: string, emoji: string) {
  const row = await read(ctx);
  if (row?.learnAnswers === false) return;
  const reactions = (row?.reactions ?? []).filter(item => item.id !== id);
  const like = /👍|❤|😍|👏/.test(emoji);
  if (like || /👎|😡/.test(emoji)) {
    const signal = [like ? "liked" : "disliked", text.length < 350 ? "short" : text.length > 1200 ? "long" : "medium", /^\s*[-*•] /m.test(text) ? "bullets" : "prose"].join(" ");
    reactions.unshift({ id, signal, at: Date.now() });
  }
  await save(ctx, row, { reactions: reactions.slice(0, 32) });
}

export const feedback = internalQuery({
  args: {},
  handler: async ctx => {
    const row = await read(ctx);
    if (row?.learnAnswers === false) return "\nAnswer preference learning is off.";
    const signals = row?.reactions?.filter(r => Date.now() - r.at < 7 * 86_400_000).map(r => r.signal);
    return signals?.length ? "\nOwner feedback on answers this week (weak evidence only): " + signals.join(", ") : "";
  },
});

async function vocabulary(ctx: QueryCtx, row: Writing | null) {
  const manual = row?.words ?? [];
  if (row?.learnWords === false) return manual;
  const contacts = (await Promise.all((["known", "allowed"] as const).map(status =>
    ctx.db.query("contacts").withIndex("by_status", q => q.eq("status", status)).order("desc").take(40)))).flat();
  const names = contacts.flatMap(c => [c.name, ...c.person?.aliases ?? [], c.person?.company ?? ""]);
  const seen = new Set(manual.map(normalize));
  const excluded = new Set(row?.excluded);
  const result = [...manual];
  for (const word of [...(row?.learned ?? []).slice(0, 12), ...names, ...row?.learned ?? []]) {
    if (result.length >= 64) break;
    if (!validWord(word) || seen.has(normalize(word)) || (excluded.size && excluded.has(digest(word)))) continue;
    result.push(word);
    seen.add(normalize(word));
  }
  return result;
}

export async function localWords(ctx: QueryCtx, manual = "") {
  const words = await vocabulary(ctx, await read(ctx));
  return [manual, ...words].filter(Boolean).join(", ").slice(0, 800);
}

export const vocabularyPrompt = internalQuery({
  args: { manual: v.optional(v.string()) },
  handler: async (ctx, { manual }) => localWords(ctx, manual),
});

export const speech = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    assertDashboardKey(key);
    const speech = (await ctx.db.query("installation").first())?.meetingSpeech;
    return { model: speech?.model ?? "small", language: speech?.language ?? "en", vocabulary: await localWords(ctx, speech?.vocabulary) };
  },
});

export async function preferences(ctx: QueryCtx) {
  return { answers: (await answers(ctx)).map(line => line.text), style: (await read(ctx))?.style ?? [] };
}

export const settings = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    assertDashboardKey(key);
    const row = await read(ctx);
    const pending = await ctx.db.query("brainProposals").withIndex("by_status", q => q.eq("status", "pending")).collect();
    return {
      learnAnswers: row?.learnAnswers !== false, learnWords: row?.learnWords !== false, consent: !!row?.consent,
      pending: pending.filter(p => p.answerSlot).map(p => ({ id: p._id, text: p.after[0], before: p.before[0]?.text })),
      answers: (await answers(ctx)).map(line => ({ id: line._id, text: line.text })),
      style: row?.style ?? [], words: await vocabulary(ctx, row),
    };
  },
});

export const decide = mutation({
  args: { key: v.string(), id: v.id("brainProposals"), approved: v.boolean(), text: v.optional(v.string()) },
  handler: async (ctx, args): Promise<void> => {
    assertDashboardKey(args.key);
    const proposal = await ctx.db.get(args.id);
    if (!proposal?.answerSlot || proposal.status !== "pending") throw new ArgumentError("That suggestion has already been answered.");
    const edited = args.approved && args.text && args.text !== proposal.after[0] ? [args.text] : undefined;
    if (proposal.approvalId) {
      const ok = await ctx.runMutation(api.approvals.decide, { key: args.key, id: proposal.approvalId, approved: args.approved, edited });
      if (!ok) throw new ArgumentError("That suggestion expired or the edit could not be kept.");
    } else {
      if (edited && !await editProposal(ctx, args.id, edited)) throw new ArgumentError("Choose a short preference without secrets.");
      await ctx.runMutation(internal.compaction.decided, { id: args.id, approved: args.approved });
    }
  },
});

export const change = mutation({
  args: { key: v.string(), kind: v.union(v.literal("style"), v.literal("words"), v.literal("answer")), old: v.optional(v.string()), text: v.optional(v.string()), id: v.optional(v.id("memories")) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await read(ctx);
    const text = compact(args.text ?? "");
    if (args.text !== undefined && (!text || text.length > 160 || await secretIn(ctx, text))) throw new ArgumentError("Choose a short entry without secrets.");
    if (args.kind === "answer") {
      const line = args.id && await ctx.db.get(args.id);
      if (!line?.answerSlot || line.text !== args.old || !line.pageId || line.supersededBy) throw new ArgumentError("That preference has changed.");
      if (text) await rewordLine(ctx, line, text, { by: "owner" });
      else await dropLine(ctx, line, { by: "owner" });
      return;
    }
    const items = args.kind === "words" ? await vocabulary(ctx, row) : row?.style ?? [];
    if (args.old && !items.includes(args.old)) throw new ArgumentError("That entry has changed.");
    if (text === args.old) return;
    if (text && items.some(item => item !== args.old && normalize(item) === normalize(text))) throw new ArgumentError("Already on the list.");
    if (args.kind === "style") {
      const style = items.filter(item => item !== args.old);
      if (text) style.push(text);
      if (style.length > 8) throw new ArgumentError("Keep up to eight style notes.");
      await save(ctx, row, { style });
    } else {
      if (text && !validWord(text)) throw new ArgumentError("Use a name or term up to 48 characters.");
      const words = (row?.words ?? []).filter(item => item !== args.old);
      const excluded = (row?.excluded ?? []).filter(item => item !== digest(text));
      if (args.old) excluded.push(digest(args.old));
      if (text) words.unshift(text);
      if (words.length > 64) throw new ArgumentError("Keep up to 64 personal terms.");
      await save(ctx, row, { words, excluded, learned: row?.learned?.filter(item => item !== args.old) });
    }
  },
});

export const learning = mutation({
  args: { key: v.string(), kind: v.union(v.literal("learnAnswers"), v.literal("learnWords"), v.literal("consent")), enabled: v.boolean() },
  handler: async (ctx, { key, kind, enabled }): Promise<void> => {
    assertDashboardKey(key);
    const row = await read(ctx);
    if (kind === "consent") {
      if (enabled === !!row?.consent) return;
      const consent = enabled ? crypto.randomUUID() : undefined;
      await save(ctx, row, { consent, style: enabled ? row?.style : undefined });
      if (consent) await ctx.scheduler.runAfter(0, internal.composio.sampleStyle, { consent });
    } else await save(ctx, row, { [kind]: enabled, ...(kind === "learnAnswers" && !enabled ? { reactions: undefined } : {}) });
  },
});

export const allowed = internalQuery({
  args: { consent: v.string() },
  handler: async (ctx, args) => (await read(ctx))?.consent === args.consent,
});
export const sampled = internalMutation({
  args: { consent: v.string(), notes: v.array(v.string()) },
  handler: async (ctx, args) => {
    const row = await read(ctx);
    if (row?.consent === args.consent) await save(ctx, row, { style: [...new Set([...row.style ?? [], ...args.notes])].slice(0, 8) });
  },
});
