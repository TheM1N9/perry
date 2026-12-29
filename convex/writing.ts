import { createHash } from "node:crypto";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ArgumentError } from "../server/validate";
import { saveAnswer } from "./compaction";
import { ENGINES, ENGINE_LABELS, type EngineKind } from "./lib/engines";
import { assertDashboardKey } from "./lib/auth";
import { dropLines, memoryPage, rewordLine, secretIn } from "./pages";

type Writing = Doc<"writing">;
export const styleNotes = (row: Writing | null) => [...row?.style ?? [], ...row?.mailStyle ?? []];
/** The notes drafts are written with: none while the owner has switched them off. */
export const draftStyle = (row: Writing | null) => row?.useStyle === false ? [] : styleNotes(row);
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
  ["length", /^(?:shorter|too (?:long|verbose)|more concise|(?:(?:keep|make) (?:it|(?:your )?(?:answers|replies|responses))|be) (?:short(?:er)?|brief|concise)|(?:(?:i prefer|write|give(?: me)?) )?(?:short(?:er)?|concise|brief) (?:answers|replies|responses))$/i, "Keep answers short."],
  ["length", /^(?:more detail(?:ed)?|too (?:short|brief)|(?:give(?: me)?|include|add) more detail|(?:be|make it) (?:more )?detailed|(?:(?:i prefer|write|give(?: me)?) )?(?:detailed|longer) (?:answers|replies|responses))$/i, "Give detailed answers."],
  ["format", /^(?:(?:use|prefer|i prefer|write in|answer in|respond in|reply in) )?(?:bullet points?|bullets?|bulleted lists?)$/i, "Use bullet points."],
  ["format", /^(?:(?:no|(?:don['’]t|do not) use) (?:bullets?|bullet points?)|(?:(?:use|i prefer|write in|answer in) )?(?:prose|paragraphs))$/i, "Write in prose."],
  ["units", /^(?:(?:use|i prefer|switch to) )?metric(?: units?)?$/i, "Use metric units."],
  ["units", /^(?:(?:use|i prefer|switch to) )?imperial(?: units?)?$/i, "Use imperial units."],
];
const clauses = (text: string) => text.split(/[,;!?\n]|\.(?!\d)| and /i);
function answerCue(part: string): [string, string] | undefined {
  const words = part.trim().replace(/^(?:(?:please|always|from now on) )+/i, "");
  for (const [slot, pattern, answer] of cues) if (pattern.test(words)) return [slot, answer];
  const language = /^(?:(?:answer|respond|reply|write|speak)(?: to me)? in|i prefer (?:answers|replies|responses) in|use|switch to) (english|spanish|french|german|italian|telugu|hindi|tamil|kannada|marathi|bengali|malayalam|chinese|mandarin|japanese|portuguese|korean|arabic|dutch|russian|polish|turkish|urdu|swedish|indonesian)$/i.exec(words)?.[1];
  if (language) return ["language", "Reply in " + language[0].toUpperCase() + language.slice(1).toLowerCase() + "."];
  const units = /^(?:use|i prefer measurements in|switch to) (celsius|fahrenheit|kilomet(?:er|re)s|miles|kilograms|pounds)$/i.exec(words)?.[1];
  if (units) return ["units", "Use " + (/celsius|fahrenheit/i.test(units) ? units[0].toUpperCase() + units.slice(1).toLowerCase() : units.toLowerCase()) + "."];
  const engine = /^(?:use|switch to|(?:i )?prefer) (.+?) for (.+)$/i.exec(words);
  if (engine) {
    const task = taskOf(engine[2]);
    const pick = engine[1].toLowerCase();
    const kind = ENGINES.find(k => [k, ENGINE_LABELS[k].toLowerCase()].some(label => pick === label || pick.startsWith(label + " ")));
    if (task && kind) {
      const name = ENGINE_LABELS[kind];
      const model = engine[1].slice(pick.startsWith(name.toLowerCase()) ? name.length : kind.length).trim().replace(/^\((.+)\)$/, "$1");
      if (!model || /^[a-z0-9._/-]{1,50}$/i.test(model)) return ["engine-" + task, enginePreference(kind, task, model)];
    }
  }
  const tone = /^(?:(?:be|sound|keep it|make it|use|i prefer) )?(?:an? )?(?:more )?(formal|casual|direct|friendly|warm|professional|neutral|playful|conversational|informal)(?: tone)?(?: please)?$/i.exec(words)?.[1];
  if (tone && (/\btone$/i.test(words) || /^(?:be|sound|keep it|make it) /i.test(words))) return ["tone", (/^[aeiou]/i.test(tone) ? "Use an " : "Use a ") + tone.toLowerCase() + " tone."];
}

// Require complete clauses so "I prefer French toast" stays a profile fact.
// Repetition is harmless. A conflict or unknown clause cancels the whole request.
function explicit(text: string) {
  const found = new Map<string, string>();
  const parts = clauses(text).filter(part => part.trim());
  if (parts.length > 10) return found;
  for (const part of parts) {
    const cue = answerCue(part);
    if (!cue) return new Map<string, string>();
    const [slot, answer] = cue;
    if (found.has(slot) && found.get(slot) !== answer) return new Map<string, string>();
    found.set(slot, answer);
  }
  return found;
}

function requestOf(text: string) {
  return compact(text).replace(/[.!]+$/, "").replace(/[,!. ]+(?:please|thanks|thank you)$/i, "")
    .replace(/^please,? /i, "")
    // "Short and concise" is one length cue. Keep unrelated clauses separate.
    .replace(/\b(short|brief|concise)(?:(?:, | and | & )(?:short|brief|concise))+\b/gi, "$1")
    .replace(/^i(?:['’]d| would) like (?=.*\b(?:answers|replies|responses)\b)/i, "I prefer ")
    .replace(/^(?:from now on|going forward|in (?:the )?future|by default),? /i, "Always ")
    .replace(/^(.+?),? (?:from now on|going forward|by default)$/i, "Always $1")
    .replace(/ (?:(?:in|for) (?:your )?(?:answers|replies|responses)|when (?:answering|responding|replying))$/i, "");
}

/** A moved sentence needs a recognizable answer category before it can
 * inherit a setting. Sharing a verb with the old line is not enough. */
export function answerCategory(text: string) {
  return text.length <= 160 ? answerCue(requestOf(text))?.[0] : undefined;
}

const styleWord = /\b(?:short(?:er)?|long(?:er)?|brief|concise|detailed|length|verbose|direct|formal|casual|friendly|warm|professional|neutral|playful|conversational|informal|bullets?|bulleted|prose|paragraphs?|tone|format|language|units|metric|imperial)\b/i;
// Ignore just the call. A singular phone or call needs a determiner or
// modifier so "keep answers phone-friendly" still describes replies.
const phoneObject = /(?:(?:(?:the|an?|my|our|his|her|their|your|short|brief|long|incoming|mobile|cell|work) ){1,2}(?:(?:phone )?calls?|phones?)|(?:phone )?calls|phones)\b(?![-‐‑])/;
// In "I always answer calls with brief replies" the reply is the caller's.
// Stop at the noun so another instruction in the sentence remains visible.
const callManner = String.raw`( with (?:an? )?${styleWord.source} (?:answers?|repl(?:y|ies)|responses?)\b(?! (?:from|by)\b))?`;
const takingCall = new RegExp(String.raw`\b(answer(?:s|ing)?) ${phoneObject.source}${callManner}`, "gi");
const beforeAnswer = /\b(?:i|we|they|to|can|will|would|should)$/i;
const beforeAnswers = /\b(?:he|she|owner|user)$/i;
const frequency = /\b(?:always|generally|usually|typically|often|sometimes|rarely|never|normally)/i;
const afterFrequency = new RegExp(frequency.source + "$", "i");
const impliedSubject = new RegExp(`^(?:(?:please|${frequency.source}),? )+`, "i");
// An adverb can modify the call or the next verb. Require a boundary after
// it too. A comma alone can introduce another device in a list of subjects.
const afterCall = /^(?: [a-z]+ly)?(?:\s*$|[):–—]| (?:if|when|while|whenever|after|before|at|on|in|for|with|to|from|during|within|by|until|unless|except|once|only|first|last|every|each)\b)/i;
const nextPredicate = /(?:,? (?:and|but) |, )(?:(?:then|also|usually|generally|often|sometimes) ){0,2}(?=(?:prefers?|wants?|likes?|keep|use|make|give|write|reply|respond|answer|i|the|owner|user|perry|always) )/i;

// Model summaries can combine several adjectives before the noun, e.g.
// "Prefers concise, direct answers". Keep the sentence intact for this check.
// A channel or another audience gives the preference a different scope.
function describesAnswerStyle(sentence: string, original = sentence) {
  const answer = /\b(?:answers?|answering|repl(?:y|ies|ying)|responses?|respond(?:ing)?)\b/i.exec(sentence);
  if (!answer) return false;
  const style = styleWord.exec(sentence);
  if (!style) return false;
  // For separated words require an actual preference or direction. A person
  // who "works long hours and rarely answers the phone" is stating a fact.
  const adjacent = style.index + style[0].length + 1 === answer.index;
  // Retain the original imperative even when its first object was a phone:
  // "Answer calls, then keep replies detailed."
  if (!adjacent && !/\b(?:prefers?|preferred|preference|wants?|likes?|should|always|by default)\b/i.test(original)
    && !/^(?:please )?(?:keep|make|use|avoid|write|give|be|answer|respond|reply) /i.test(original.trim())) return false;
  if (/\b(?:e-?mails?|drafts?|texts?|sms|whatsapp|telegram|slack)\b/i.test(sentence)) return false;
  const subject = /^(.+?) (?:generally )?(?:prefers?|wants?|likes?) /i.exec(sentence.trim())?.[1];
  if (subject && !/^(?:i|(?:the )?(?:owner|user))$/i.test(subject)) return false;
  const rest = sentence.slice(answer.index + answer[0].length);
  return !/^ (?:from|by|to|for) (?!you\b|perry\b|me\b|the (?:owner|assistant)\b)/i.test(rest);
}

/** Only the owner's message can write a structured default. Also keep tagged
 * guesses and recognizable paraphrases out of the general About me page. */
export function isAnswerPreference(text: string, tags: string[], preference: boolean) {
  if (tags.some(tag => /^answer:(length|format|language|units|tone|engine-[a-z]{2,24})$/.test(tag))) return true;
  if (!preference) return false;
  // Owner instructions must match in full. A tool writes the entire line to
  // About me, so even one answer default mixed into other facts matters.
  const line = text.replace(/[^\S\n]+/g, " ");
  if (line.split(/[;!?\n]|\.(?!\d)/).some(sentence => {
    if (sentence.search(takingCall) < 0) return describesAnswerStyle(sentence);
    const owner = /^(?:i|(?:the )?(?:owner|user)) /i;
    const personal = owner.test(sentence.trim()) || /^(?:prefers?|wants?|likes?) /i.test(sentence.trim());
    // The addressee can be several clauses away. Find it once, even if
    // there are many phone phrases in the same sentence.
    const addressed = sentence.search(/\b(?:perry|you|me|assistant)\b/i);
    const rest = sentence.replace(takingCall, (phrase, verb: string, manner: string | undefined, at: number) => {
      // Preserve directions to Perry, including model summaries in the
      // first person ("the owner wants me to...") and bare imperatives.
      if (addressed >= 0 && addressed < at) return phrase;
      if (!personal && (manner || /^answer$/i.test(verb))) return phrase;
      const lead = sentence.slice(Math.max(0, at - 32), at).trimEnd();
      if (!lead || afterFrequency.test(lead) || /^answering$/i.test(verb)) return "";
      const thirdPerson = /^answers$/i.test(verb);
      if ((thirdPerson ? beforeAnswers : beforeAnswer).test(lead)) return "";
      // After a conjunction or "only", "answers" can be a noun. Keep it
      // unless the phone clearly ends the object, as in "answers the phone
      // after work" versus "answers the phone or tablet can read".
      if (!/\b(?:and|but|then|only)$/i.test(lead)) return phrase;
      return thirdPerson && !afterCall.test(sentence.slice(at + phrase.length)) ? phrase : "";
    });
    // Excluding a call can disprove an existing match. It must not create
    // one by exposing "brief replies" in "I answer calls with brief replies".
    if (describesAnswerStyle(sentence) && describesAnswerStyle(rest, sentence)) return true;
    // "The owner answers the phone and prefers concise, direct answers."
    // Check the second predicate without splitting up its adjectives or
    // attributing someone else's preference to the owner.
    const [, ...later] = rest.split(nextPredicate);
    if (!later.length) return false;
    // A polite or recurring direction can still have an implied subject.
    const subject = requestOf(sentence).replace(impliedSubject, "");
    const aboutOwner = owner.test(subject) || /^(?:prefers?|wants?|likes?) /i.test(subject) || subject.search(takingCall) === 0;
    return later.some(part => (aboutOwner || owner.test(part.trim())) && describesAnswerStyle(part));
  })) return true;
  return clauses(line).some(part => {
    if (!part.trim() || part.length > 320) return false;
    const words = part.trim()
      .replace(/^(?:(?:the )?(?:owner|user) )?(?:generally )?(?:prefers?|wants|likes) /i, "I prefer ")
      .replace(/^(?:perry|the assistant) should /i, "")
      .replace(/ (?:in general|generally)$/i, "");
    return !!answerCue(requestOf(words));
  });
}

function enginePreference(engine: EngineKind, task: string, model?: string) {
  return "Prefer " + ENGINE_LABELS[engine] + (model ? " (" + model + ")" : "") + " for " + task + ".";
}

function taskOf(text: string) {
  if (/^(code|coding|debug|bug|refactor|implement|typescript|python|pull request)$/i.test(text)) return "coding";
  if (/^(mail|email|reply|inbox|emails)$/i.test(text)) return "email";
  if (/^(research|investigate|look up|sources)$/i.test(text)) return "research";
  if (/^(draft|write|writing|rewrite|edit|proofread)$/i.test(text)) return "writing";
  if (/^(analysis|analyze|analyse|spreadsheet|data)$/i.test(text)) return "analysis";
  if (/^(meeting|meetings|transcript)$/i.test(text)) return "meetings";
}

async function learnDefaults(ctx: MutationCtx, text: string) {
  // "Shorter" and "use bullets for this draft" apply to this reply only.
  if (text.length > 320 || /[?\r\n]/.test(text)) return;
  const request = requestOf(text);
  if (!/^(?:always |i prefer |(?:keep|make) (?:your )?(?:answers|replies|responses) )/i.test(request)) return;
  const defaults = explicit(request);
  if (!defaults.size || (await read(ctx))?.learnAnswers === false) return;
  const current = await answers(ctx);
  for (const [slot, words] of defaults) {
    const previous = current.find(line => line.answerSlot === slot);
    if (previous?.text === words || await secretIn(ctx, words)) continue;
    const page = await memoryPage(ctx, { kind: "about" });
    if (!previous || previous.pageId === page._id) await saveAnswer(ctx, page, slot, words, previous);
  }
}

export async function learnWords(ctx: MutationCtx, text: string) {
  // Distinctive product spellings, acronyms and explicit names only. Never retain the surrounding text.
  const matches = text.matchAll(/(?:\b(?:[Nn]icknamed|[Nn]ickname is|[Cc]alled|[Pp]roduct|[Pp]roject|[Cc]odename|[Cc]all me) +)(\p{Lu}[\p{L}\d-]{1,30})\b|\b([A-Z]{3,10}|[a-zA-Z]{1,24}[a-z][A-Z][a-zA-Z\d]{1,22})\b/gu);
  const terms = [...new Set(Array.from(matches, m => m[1] ?? m[2]))]
    .filter(word => validWord(word) && !/^(?:THE|AND|FOR|NOT|YES|YOU|ALL|PLEASE|TODO|FROM|THIS|THAT)$/.test(word)).slice(0, 8);
  if (!terms.length) return;
  const row = await read(ctx);
  if (row?.learnWords === false) return;
  const fresh = terms.filter(word => !row?.excluded?.includes(digest(word)) && !row?.learned?.includes(word) && !row?.words?.includes(word));
  if (fresh.length && !await secretIn(ctx, text)) await save(ctx, row, { learned: [...fresh, ...row?.learned ?? []].slice(0, 64) });
}

export async function ownerText(ctx: MutationCtx, text: string, skipAnswerDefaults = false) {
  const words = text.split(/<!-- attachments:|\n\s*>/)[0].trim();
  if (!words || words.startsWith(">") || words.startsWith("/") || words.includes("~~~") || words.includes("```")) return;
  if (!skipAnswerDefaults && words === text.trim()) await learnDefaults(ctx, words);
  await learnWords(ctx, words);
}

async function vocabulary(ctx: QueryCtx, row: Writing | null) {
  const manual = row?.words ?? [];
  if (row?.learnWords === false) return manual;
  const contacts = await ctx.db.query("contacts").withIndex("by_people", q => q.eq("channel", "people").eq("mergedInto", undefined)).order("desc").take(40);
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

export async function localWords(ctx: QueryCtx) {
  const row = await read(ctx);
  if (row?.useWords === false) return "";
  const words = await vocabulary(ctx, row);
  return words.join(", ").slice(0, 800);
}

export const vocabularyPrompt = internalQuery({
  args: {},
  handler: localWords,
});

export const speech = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    assertDashboardKey(key);
    const speech = (await ctx.db.query("installation").first())?.meetingSpeech;
    return { model: speech?.model ?? "small", language: speech?.language ?? "en", vocabulary: await localWords(ctx) };
  },
});

export async function preferences(ctx: QueryCtx) {
  return { answers: (await answers(ctx)).map(line => line.text), style: draftStyle(await read(ctx)) };
}

export const settings = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    assertDashboardKey(key);
    const row = await read(ctx);
    return {
      learnAnswers: row?.learnAnswers !== false, learnWords: row?.learnWords !== false, consent: !!row?.consent,
      useStyle: row?.useStyle !== false, useWords: row?.useWords !== false,
      pending: [], // Older dashboards still render this array after a server update.
      answers: (await answers(ctx)).map(line => ({ id: line._id, text: line.text })),
      sampling: row?.sampling, sampleFailed: row?.sampleFailed, style: styleNotes(row), words: await vocabulary(ctx, row),
    };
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
      if (text && (await answers(ctx)).some(other => other._id !== line._id && normalize(other.text) === normalize(text))) throw new ArgumentError("Already on the list.");
      if (text) await rewordLine(ctx, line, text, { by: "owner" });
      else await dropLines(ctx, [line], { by: "owner" });
      return;
    }
    const items = args.kind === "words" ? await vocabulary(ctx, row) : styleNotes(row);
    if (args.old && !items.includes(args.old)) throw new ArgumentError("That entry has changed.");
    if (text === args.old) return;
    if (text && items.some(item => item !== args.old && normalize(item) === normalize(text))) throw new ArgumentError("Already on the list.");
    if (args.kind === "style") {
      const style = (row?.style ?? []).filter(item => item !== args.old);
      const mailStyle = row?.mailStyle?.filter(item => item !== args.old);
      if (text) style.push(text);
      if (style.length + (mailStyle?.length ?? 0) > 8) throw new ArgumentError("Keep up to eight style notes.");
      await save(ctx, row, { style, mailStyle });
    } else {
      if (text && !validWord(text)) throw new ArgumentError("Use a name or term up to 48 characters.");
      const words = (row?.words ?? []).filter(item => item !== args.old);
      const excluded = (row?.excluded ?? []).filter(item => item !== digest(text));
      if (args.old && normalize(args.old) !== normalize(text)) excluded.push(digest(args.old));
      if (text) words.unshift(text);
      if (words.length > 64) throw new ArgumentError("Keep up to 64 personal terms.");
      await save(ctx, row, { words, excluded, learned: row?.learned?.filter(item => item !== args.old) });
    }
  },
});

export const learning = mutation({
  args: { key: v.string(), kind: v.union(v.literal("learnAnswers"), v.literal("learnWords"), v.literal("consent"), v.literal("useStyle"), v.literal("useWords")), enabled: v.boolean() },
  handler: async (ctx, { key, kind, enabled }): Promise<void> => {
    assertDashboardKey(key);
    const row = await read(ctx);
    if (kind === "consent") {
      if (enabled === !!row?.consent) return;
      const consent = enabled ? crypto.randomUUID() : undefined;
      await save(ctx, row, { consent, sampling: enabled, sampleFailed: undefined, mailStyle: undefined });
      if (consent) {
        await ctx.scheduler.runAfter(0, internal.composio.sampleStyle, { consent });
        // A crash can interrupt a connector action. End the wait without
        // repeating the read. A finished or revoked sample ignores this.
        await ctx.scheduler.runAfter(60_000, internal.writing.sampled, { consent, notes: [] });
      }
    } else await save(ctx, row, { [kind]: enabled, ...(kind === "learnAnswers" && !enabled ? { reactions: undefined } : {}) });
  },
});

export const allowed = internalQuery({
  args: { consent: v.string() },
  handler: async (ctx, args) => {
    const row = await read(ctx);
    return row?.consent === args.consent && row.sampling === true;
  },
});
export const sampled = internalMutation({
  args: { consent: v.string(), notes: v.array(v.string()) },
  handler: async (ctx, args) => {
    const row = await read(ctx);
    // A read already in flight can complete after the timeout. Only that
    // same opt-in can recover, never one the owner revoked or replaced.
    if (row?.consent !== args.consent || (!row.sampling && !(row.sampleFailed && args.notes.length))) return;
    const manual = row.style ?? [];
    const mailStyle = args.notes.filter(note => !manual.includes(note)).slice(0, 8 - manual.length);
    await save(ctx, row, { sampling: false, sampleFailed: !args.notes.length, mailStyle });
  },
});
