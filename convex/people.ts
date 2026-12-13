import { createHash } from "node:crypto";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { decisionsIn } from "./lib/brief";
import { emailsOf } from "./lib/meetings";

type Profile = NonNullable<Doc<"contacts">["person"]>;
type Person = Doc<"contacts"> & { person: Profile };
type ContactId = Id<"contacts">;
type Facts = { name: string; email?: string; company?: string; role?: string; birthday?: string };
type Event = Pick<Doc<"meetings">, "eventId" | "attendees" | "attendeeEmails">;
const isPerson = (row: Doc<"contacts"> | null): row is Person => row?.channel === "people" && !!row.person;
const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);
const norm = (s: string) => clean(s).normalize("NFKC").toLowerCase();
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const unique = (items: string[]) => [...new Set(items.filter(Boolean))];
const searchable = (name: string, p: Profile) => [name, ...p.aliases, p.company, p.email, p.role].filter(Boolean).join(" ");
const enabled = async (ctx: QueryCtx) => (await ctx.db.query("installation").first())?.learnPeople !== false;
const MAX_LINKS = 12;

// Addresses no person reads or writes from: no-reply and notification senders, bounces, role inboxes and bots.
const ROLE = /^(?:mailer-?daemon|postmaster|bounces?|notifications?|notify|alerts?|news(?:letters?)?|digest|updates?|automated|robot|bot|daemon|system|calendar-?notification|invitations?|support|help|info|hello|team|squad|marketing|billing|receipts?|orders?|feedback|security|accounts?|admin|reply|service|members?|community|events?)(?:[-_.+].*)?$/;
const SENDER_HOST = /^(?:bounces?|e?mails?|em\d*|mailer|news(?:letters?)?|notifications?|notify|updates|marketing|send(?:er)?|mg|sg|mta|replies)\./;

/** Mail sent by a machine rather than a person: Perry never learns these as people, and hides ones learned before. */
export function automated(email?: string, name = "") {
  if (/\[bot\]$|\bbot$/i.test(name.trim())) return true;
  if (!email) return false;
  const [local, host = ""] = email.toLowerCase().split("@");
  return /no-?reply|do-?not-?reply/.test(email.toLowerCase()) || ROLE.test(local) || SENDER_HOST.test(host);
}

function identity(label: string, address?: string): Facts {
  const parts = label.match(/^(.*?)\s*<([^<>]+)>$/);
  const email = emailsOf([address || parts?.[2] || label])[0]?.toLowerCase();
  const name = clean((parts?.[1] || label).replace(/^"|"$/g, ""));
  const at = name.match(/^(.+?)\s+(?:at |@ |from |\()([^()]+?)\)?$/i);
  return { name: at?.[1] || name || email || "", email, company: at?.[2] };
}

// A first name is meaningful only within its source. Two invitations with
// "Priya" alone never establish that the same person will be there.
function keyOf(f: Facts, scope: string) {
  if (f.email) return "email:" + f.email;
  const name = norm(f.name);
  if (f.company) return JSON.stringify([name, norm(f.company)]);
  return name.includes(" ") ? "name:" + name : JSON.stringify([name, scope]);
}

async function exact(ctx: QueryCtx, key: string) {
  const row = await ctx.db.query("contacts").withIndex("by_channel_external", q => q.eq("channel", "people").eq("externalId", key)).first();
  return isPerson(row) ? row : null;
}

async function root(ctx: QueryCtx, row: Person) {
  const parent = row.mergedInto ? await ctx.db.get(row.mergedInto) : row;
  return isPerson(parent) && !parent.mergedInto ? parent : null;
}

async function family(ctx: QueryCtx, row: Person) {
  const others = await ctx.db.query("contacts").withIndex("by_parent", q => q.eq("mergedInto", row._id)).take(MAX_LINKS);
  return [row, ...others.filter(isPerson)];
}

// A unique exact full name can bridge a speaker/chat and an address. Two
// addresses, or conflicting companies, always need the owner's decision.
async function compatible(ctx: QueryCtx, f: Facts) {
  const name = norm(f.name);
  if ((!name.includes(" ") && !f.company) || name.includes("@")) return null;
  const matches = await ctx.db.query("contacts").withIndex("by_person", q => q.eq("personName", name)).take(MAX_LINKS + 1);
  if (!matches.length || new Set(matches.map(m => m.mergedInto ?? m._id)).size !== 1 || !isPerson(matches[0])) return null;
  const parent = await root(ctx, matches[0]);
  if (!parent) return null;
  const group = await family(ctx, parent);
  if (!name.includes(" ") && !group.some(p => p.person.company && norm(p.person.company) === norm(f.company!))) return null;
  if (group.length >= MAX_LINKS || group.some(({ person: p }) =>
    (f.email && p.email) || (f.company && p.company && norm(f.company) !== norm(p.company)))) return null;
  return parent;
}

async function suppressed(ctx: QueryCtx, key: string) {
  return !!await ctx.db.query("forgottenPeople").withIndex("by_digest", q => q.eq("digest", digest(key))).first();
}

async function learn(ctx: MutationCtx, f: Facts, scope: string, update?: (profile: Profile) => void) {
  if (!f.name || /^(?:you|me|them|others?|speaker ?\d+)$/i.test(f.name) || automated(f.email, f.name)) return;
  const externalId = keyOf(f, scope);
  const existing = await exact(ctx, externalId);
  // Do not suppress a different address or company just because it has
  // the same first name as someone forgotten.
  if (!existing && (await suppressed(ctx, externalId) ||
    ((!f.email && !f.company || norm(f.name).includes(" ")) && await suppressed(ctx, "label:" + norm(f.name))))) return;
  const now = Date.now();
  const person: Profile = existing ? { ...existing.person } : { aliases: [], meetings: [], mail: [], email: f.email };
  const name = existing && (person.edited || existing.name !== person.email) ? existing.name : clean(f.name);
  if (!person.edited) {
    person.company ??= f.company;
    person.birthday ??= f.birthday;
    person.role ??= f.role;
    if (name !== clean(f.name) && f.name !== person.email) person.aliases = unique([...person.aliases, clean(f.name)]).slice(0, 12);
  }
  update?.(person);
  const fields = { name, person, personName: norm(name), personSearch: searchable(name, person), updatedAt: now };
  if (existing) {
    if (existing.name !== name || JSON.stringify(existing.person) !== JSON.stringify(person)) {
      await ctx.db.patch(existing._id, fields);
      if (existing.mergedInto && await root(ctx, existing)) await ctx.db.patch(existing.mergedInto, { updatedAt: now });
    }
    return existing._id;
  }
  const parent = await compatible(ctx, f);
  if (parent) await ctx.db.patch(parent._id, { updatedAt: now });
  return await ctx.db.insert("contacts", {
    ...fields, channel: "people", status: "known", kind: "person", externalId, createdAt: now, mergedInto: parent?._id, linkedTo: parent?._id,
  });
}

const accountEmail = (a: Doc<"connectorAccounts">) => emailsOf([a.profile?.email || a.identity || ""])[0]?.toLowerCase();

export async function ownerEmails(ctx: QueryCtx) {
  const accounts = await ctx.db.query("connectorAccounts").take(100);
  return new Set(accounts.map(accountEmail).filter((address): address is string => !!address));
}

// Outlook may include the owner without marking them as self. Keep the
// display names and their parallel addresses aligned when excluding them.
export function withoutOwner<T extends Event>(event: T, own: Set<string>): T {
  if (!own.size || !event.attendees?.length) return event;
  const attendees = event.attendees;
  const keep = attendees.map((_, i) => i).filter(i => {
    const email = identity(attendees[i], event.attendeeEmails?.[i]).email;
    return !email || !own.has(email);
  });
  if (keep.length === event.attendees.length) return event;
  return { ...event, attendees: keep.map(i => attendees[i]), attendeeEmails: keep.map(i => event.attendeeEmails?.[i] ?? "") };
}

function guests(event: Event, fallback = "") {
  return (event.attendees ?? []).slice(0, 30).map((label, i) => ({
    facts: identity(label, event.attendeeEmails?.[i]), scope: JSON.stringify([event.eventId || fallback, i]),
  }));
}

export async function learnGuests(ctx: MutationCtx, event: Event) {
  for (const { facts, scope } of guests(event)) await learn(ctx, facts, scope);
}

/** Replace just this call's edges on a correction, retry or deletion. The
 * actions and to-do state are read live, never copied into the graph. */
export async function indexMeeting(ctx: MutationCtx, id: Id<"meetings">, removing = false) {
  const m = await ctx.db.get(id);
  if (!m || (!removing && !m.endedAt)) return;
  const ids = new Set<ContactId>();
  if (!removing) {
    const learning = await enabled(ctx);
    if (!learning && !m.peopleIds?.length) return;
    const people = guests(withoutOwner(m, await ownerEmails(ctx)), id);
    for (const [speaker, voice] of Object.entries(m.speakers ?? {}).slice(0, 30)) {
      if (voice.source === "you" || !voice.name) continue;
      const facts = identity(voice.name);
      if (people.some(({ facts: other }) => facts.email ? facts.email === other.email : norm(other.name) === norm(facts.name))) continue;
      people.push({ facts, scope: id + ":" + speaker });
    }
    for (const { facts, scope } of people) {
      // A speaker correction must remove a wrong link even while paused.
      if (!learning) {
        const existing = await exact(ctx, keyOf(facts, scope));
        if (existing && m.peopleIds?.includes(existing._id)) ids.add(existing._id);
        continue;
      }
      const who = await learn(ctx, facts, scope, p => {
        p.meetings = [{ id, at: m.startedAt }, ...p.meetings.filter(item => item.id !== id)].sort((a, b) => b.at - a.at).slice(0, 100);
      });
      if (who) ids.add(who);
    }
  }
  for (const old of m.peopleIds ?? []) {
    if (ids.has(old)) continue;
    const row = await ctx.db.get(old);
    if (isPerson(row)) await ctx.db.patch(old, { person: { ...row.person, meetings: row.person.meetings.filter(item => item.id !== id) } });
  }
  if (!removing) await ctx.db.patch(id, { peopleIds: [...ids] });
}

// Only explicit introductions, calls and birthday statements from the owner's
// own message. A mention is not evidence that they talked with that person.
export async function learnChat(ctx: MutationCtx, text: string) {
  const words = text.slice(0, 4000);
  const names = /(?:\b(?:[Mm]et|[Cc]alled|[Ww]ith|[Aa]sk|[Ee]mail|[Ff]rom|[Tt]o|[Cc]ontact|[Aa]bout|[Mm]y (?:friend|colleague)) +|^)(\p{Lu}\p{L}+(?:['’-](?!s\b)\p{L}+)*(?: +\p{Lu}\p{L}+(?:['’-](?!s\b)\p{L}+)*){0,2})(?: +<?([\w.+-]+@[\w.-]+\.\w+)>?)?/gmu;
  let count = 0;
  for (const hit of words.matchAll(names)) {
    const tail = words.slice(hit.index + hit[0].length, hit.index + hit[0].length + 180);
    // A role needs a copula or comma. Otherwise "Draft an email to
    // Priya at Acme" would give Draft a job and a company.
    const job = tail.match(/^(?:(?: +is|,) +(?:an? |the )?([\p{L} &-]{2,45}?) +| +)(?:at|from|@) +(\p{Lu}[\p{L}\d&-]*(?: +\p{Lu}[\p{L}\d&-]*)?)/u);
    const birthday = tail.match(/^(?:['’]s +birthday (?:is |on )*| +was born (?:on )?)((?:[A-Za-z]{3,9} +\d{1,2}|\d{1,2} +[A-Za-z]{3,9})(?:,? +\d{4})?|\d{4}-\d\d-\d\d)\b/i)?.[1];
    const company = job?.[2];
    // "to New York" and "with Google Drive" are not introductions.
    // A first name plus a birthday still lacks an identity to attach it to.
    const introduced = /^(?:met|called|my (?:friend|colleague)) /i.test(hit[0]);
    if (!hit[2] && !company && (!hit[1].includes(" ") || (!introduced && !birthday))) continue;
    if (/^(?:I|The|We|My|Please|Who|Tell|Call|Ask|Email|Met|Contact|Draft|Schedule|Send|Remind|Write|Book|Meet|Plan|Move|Find|Check|Add)\b/i.test(hit[1])) continue;
    await learn(ctx, { ...identity(hit[1], hit[2]), company, role: job?.[1]?.trim(), birthday }, "chat");
    if (++count >= 8) break;
  }
}

const vParty = v.object({ name: v.string(), email: v.string() });
export const mail = internalMutation({
  args: { account: v.string(), messages: v.array(v.object({
    id: v.string(), thread: v.string(), at: v.number(), subject: v.string(), sent: v.boolean(), inbox: v.boolean(),
    from: v.array(vParty), to: v.array(vParty), bulk: v.optional(v.boolean()),
  })) },
  handler: async (ctx, { account, messages }) => {
    if (!await enabled(ctx)) return;
    const accounts = await ctx.db.query("connectorAccounts").take(100);
    const own = new Set(accounts.map(accountEmail).filter(Boolean));
    const known = accounts.some(a => a.accountId === account && accountEmail(a));
    for (const m of messages.slice(0, 30)) {
      const sent = m.sent || m.from.some(p => own.has(p.email));
      if (!known && !sent && !m.inbox) continue; // No reliable direction, so the sender could be the owner.
      if (m.bulk && !sent) continue; // A newsletter, list or notification: no one wrote it to the owner.
      const id = digest(JSON.stringify([account, m.id]));
      const thread = digest(JSON.stringify([account, m.thread]));
      for (const party of [...m.from, ...m.to].slice(0, 20)) {
        if (own.has(party.email) || (sent && m.from.includes(party))) continue;
        // A fellow recipient may be worth knowing, but they didn't write
        // to the owner. Without the account address it could be the owner.
        if (!sent && !m.from.includes(party)) {
          if (known) await learn(ctx, party, "");
          continue;
        }
        await learn(ctx, party, "", p => {
          if (p.mail.some(item => item.id === id)) return;
          p.mail = [...p.mail, { id, thread, sent, at: m.at, subject: m.subject }].sort((a, b) => b.at - a.at).slice(0, 64);
        });
      }
    }
  },
});

function describe(group: Person[]) {
  const first = group[0];
  const aliases = unique(group.flatMap(p => [p.name, ...p.person.aliases])).filter(s => s !== first.name);
  const emails = unique(group.map(p => p.person.email ?? ""));
  const meetings = [...new Map(group.flatMap(p => p.person.meetings).map(m => [m.id, m])).values()].sort((a, b) => b.at - a.at);
  const mail = [...new Map(group.flatMap(p => p.person.mail).map(m => [m.id, m])).values()].sort((a, b) => b.at - a.at);
  const field = (key: "company" | "role" | "birthday") => first.person.edited ? first.person[key] : group.find(p => p.person[key])?.person[key];
  return {
    id: first._id, name: first.name, aliases, emails, company: field("company"), role: field("role"), birthday: field("birthday"),
    last: Math.max(mail[0]?.at ?? 0, meetings[0]?.at ?? 0), count: meetings.length + mail.length, meetings, mail,
    hidden: hidden(group, meetings.length, mail),
  };
}

/**
 * Not someone the owner knows, so the directory leaves them out: every address is a machine's, or all there is
 * of them is mail they sent, never answered and with no meeting. One the owner edited or merged always shows.
 */
function hidden(group: Person[], meetings: number, mail: Profile["mail"]) {
  if (group.length > 1 || group[0].person.edited) return false;
  const { person, name } = group[0];
  return automated(person.email, name) || (!meetings && mail.length > 0 && !mail.some(item => item.sent));
}

type PromiseView = { text: string; mine: boolean; done: boolean; meeting: Id<"meetings"> };
async function details(ctx: QueryCtx, row: Person, limit = 100) {
  const group = await family(ctx, row);
  const { meetings: refs, mail, ...summary } = describe(group);
  const meetings: Array<{id: Id<"meetings">; title: string; at: number; topic: string}> = [];
  const promises: PromiseView[] = [];
  const ids = new Set(group.map(p => p._id));
  const ours = group.flatMap(p => [p.name, p.person.sourceName, ...p.person.aliases, p.person.email].filter((s): s is string => !!s)).map(norm);
  for (const ref of refs.slice(0, limit)) {
    const m = await ctx.db.get(ref.id);
    if (!m) continue;
    const note = !meetings.length && m.noteId ? await ctx.db.get(m.noteId) : null;
    const topic = note && decisionsIn(note.content, 2).join(", ");
    meetings.push({ id: m._id, title: m.title, at: m.startedAt, topic: topic || m.title });
    const invited = guests(m).map(g => norm(g.facts.name));
    const voices = Object.values(m.speakers ?? {}).filter(v => v.source === "them");
    const names = unique([...invited, ...voices.flatMap(v => v.name ? [norm(identity(v.name).name)] : [])]);
    // "You" names the promisor, not the recipient. Only a one-to-one call
    // identifies the other party. Never tell every guest they are owed a task.
    const unknownVoice = voices.some(v => !v.name) && (voices.length !== 1 || invited.length !== 1);
    const alone = !unknownVoice && m.peopleIds?.every(id => ids.has(id)) && names.length > 0 && names.every(label => ours.includes(label));
    const matches = (s: string) => {
      if (s.includes("@")) return ours.includes(s);
      const possible = names.filter(n => n === s || n.startsWith(s + " "));
      if (possible.length !== 1 || !ours.includes(possible[0])) return false;
      return invited.filter(name => name === possible[0]).length <= 1;
    };
    for (const action of m.actions ?? []) {
      if (!action.owner || promises.length >= 100) continue;
      const mine = norm(action.owner) === "you";
      if (mine ? !alone : !matches(norm(action.owner))) continue;
      const todo = action.todoId ? await ctx.db.get(action.todoId) : null;
      promises.push({ text: action.text, mine, done: !!action.todoId && (!todo || todo.doneAt !== undefined), meeting: m._id });
    }
  }
  // The latest inbound message on a thread is a possible reply, never
  // interpreted as a request or an instruction.
  const threads = [...new Map([...mail].reverse().map(item => [item.thread, item])).values()]
    .filter(item => !item.sent && item.subject).sort((a, b) => b.at - a.at).slice(0, 10)
    .map(({ subject, at }) => ({ subject, at }));
  return { ...summary, meetings, promises, threads, identities: group.filter(p => !p.linkedTo || p.linkedTo === row._id).map(p => ({ id: p._id, name: p.name, email: p.person.email, company: p.person.company })) };
}

export async function attendeeLines(ctx: QueryCtx, event: Event, headsUp: boolean) {
  const lines: string[] = [];
  const seen = new Set<ContactId>();
  for (const { facts, scope } of guests(event)) {
    const match = await exact(ctx, keyOf(facts, scope));
    const row = match && await root(ctx, match);
    if (!row || seen.has(row._id)) continue;
    seen.add(row._id);
    const p = await details(ctx, row, 8);
    const last = p.meetings[0]?.topic || p.threads[0]?.subject;
    const open = p.promises.filter(a => !a.done);
    const owed = open.find(a => a.mine);
    const due = open.find(a => !a.mine);
    const parts = [last?.slice(0, 130), owed && "Your next step: " + owed.text.slice(0, 100), due && "Theirs: " + due.text.slice(0, 100)].filter(Boolean);
    const label = [p.name, p.company].filter(Boolean).join(" · ");
    if (parts.length) lines.push("Last time with " + label + ": " + parts.join(" · "));
    else if (!headsUp) lines.push([label, p.role || "No previous meeting"].join(" · "));
  }
  return lines;
}

async function search(ctx: QueryCtx, text: string, limit: number) {
  const rows = await ctx.db.query("contacts").withSearchIndex("search_people", q => q.search("personSearch", text)).take(100);
  const matches = new Map<ContactId, Person>();
  const words = norm(text).split(/\s+/);
  for (const row of rows) {
    if (!isPerson(row) || !words.every(w => row.personSearch?.toLowerCase().includes(w)) || automated(row.person.email, row.name)) continue;
    const parent = await root(ctx, row);
    if (parent) matches.set(parent._id, parent);
    if (matches.size >= limit) break;
  }
  return [...matches.values()];
}

export const lookup = internalQuery({
  args: { query: v.string() },
  handler: async (ctx, args) => {
    const found = await search(ctx, args.query, 6);
    return await Promise.all(found.map(async row => {
      const { identities: _identities, meetings, promises, last, ...rest } = await details(ctx, row, 10);
      return { ...rest, last: last ? new Date(last).toISOString() : undefined, meetings: meetings.slice(0, 3), promises: promises.slice(0, 10) };
    }));
  },
});

/** Page the directory without a search limit. Return editable fields only,
 * so a phone doesn't need the person's entire meeting and mail history. */
export const known = query({
  args: { key: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { key, paginationOpts }) => {
    assertDashboardKey(key);
    const result = await ctx.db.query("contacts").withIndex("by_people", q =>
      q.eq("channel", "people").eq("mergedInto", undefined)).order("desc").paginate(paginationOpts);
    const page = await Promise.all(result.page.filter(isPerson).map(async row => describe(await family(ctx, row))));
    return { ...result, page: page.filter(p => !p.hidden).map(({ id, name, aliases, emails, company, role, birthday }) => ({ id, name, aliases, emails, company, role, birthday })) };
  },
});

export const list = query({
  args: { key: v.string(), search: v.string(), limit: v.number() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const limit = Math.min(500, Math.max(1, Math.floor(args.limit)));
    const shown: Array<ReturnType<typeof describe>> = [];
    if (args.search.trim()) {
      for (const row of await search(ctx, args.search.trim(), 100)) {
        const person = describe(await family(ctx, row));
        if (!person.hidden) shown.push(person);
        if (shown.length > limit) break;
      }
    } else {
      // Read past the hidden ones, within a bound, so a page is full however many newsletters came first.
      let read = 0;
      for await (const row of ctx.db.query("contacts").withIndex("by_people", q => q.eq("channel", "people").eq("mergedInto", undefined)).order("desc")) {
        if (shown.length > limit || ++read > limit * 10 + 500) break;
        if (!isPerson(row)) continue;
        const person = describe(await family(ctx, row));
        if (!person.hidden) shown.push(person);
      }
    }
    return { learning: await enabled(ctx), more: shown.length > limit, rows: shown.slice(0, limit).map(({ name, id, emails, company, role, last }) => ({ name, id, emails, company, role, last })) };
  },
});

export const get = query({
  args: { key: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("contacts", args.id);
    const row = id && await ctx.db.get(id);
    const parent = isPerson(row) && await root(ctx, row);
    return parent ? await details(ctx, parent) : null;
  },
});

export const setLearning = mutation({
  args: { key: v.string(), learning: v.boolean() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Finish setting up Perry first.");
    await ctx.db.patch(install._id, { learnPeople: args.learning });
    if (args.learning && install.learnPeople === false) {
      const own = await ownerEmails(ctx);
      const now = Date.now();
      for (const event of await ctx.db.query("upcomingMeetings").collect()) {
        if (event.endsAt > now) await learnGuests(ctx, withoutOwner(event, own));
      }
    }
  },
});

async function editable(ctx: QueryCtx, id: ContactId) {
  const row = await ctx.db.get(id);
  if (!isPerson(row) || row.mergedInto) throw new Error("This person changed. Reopen People and try again.");
  return row;
}

export const edit = mutation({
  args: { key: v.string(), id: v.id("contacts"), name: v.string(), aliases: v.string(), company: v.string(), role: v.string(), birthday: v.string() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await editable(ctx, args.id);
    const name = clean(args.name);
    if (!name) throw new Error("Enter a name.");
    const person = { ...row.person, sourceName: row.person.sourceName ?? row.name, edited: true, aliases: unique(args.aliases.split(",").map(clean)).slice(0, 12),
      company: clean(args.company), role: clean(args.role), birthday: clean(args.birthday) };
    await ctx.db.patch(row._id, { name, person, personName: norm(name), personSearch: searchable(name, person), updatedAt: Date.now() });
  },
});

export const link = mutation({
  args: { key: v.string(), id: v.id("contacts"), other: v.id("contacts"), split: v.boolean() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await editable(ctx, args.id);
    const other = await ctx.db.get(args.other);
    if (!isPerson(other) || row._id === other._id) throw new Error("Choose a different person.");
    if (args.split) {
      if (other.linkedTo !== row._id) throw new Error("That identity is no longer linked.");
      const group = await family(ctx, row);
      const branch = new Set([other._id]);
      // Walk only this small group. Restore any identities the other person
      // already had before this merge, including earlier merges of their own.
      for (const parent of branch) {
        for (const member of group) if (member.linkedTo === parent) branch.add(member._id);
      }
      for (const id of branch) {
        if (id === other._id) await ctx.db.patch(id, { mergedInto: undefined, linkedTo: undefined, updatedAt: Date.now() });
        else await ctx.db.patch(id, { mergedInto: other._id });
      }
    } else {
      const group = await family(ctx, await editable(ctx, args.other));
      if (group.length + (await family(ctx, row)).length > MAX_LINKS) throw new Error("Too many linked identities.");
      for (const member of group) await ctx.db.patch(member._id, {
        mergedInto: row._id, linkedTo: member.linkedTo ?? row._id,
      });
    }
    await ctx.db.patch(row._id, { updatedAt: Date.now() });
  },
});

export const forget = mutation({
  args: { key: v.string(), id: v.id("contacts") },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    for (const member of await family(ctx, await editable(ctx, args.id))) {
      const names = [member.person.sourceName || "", member.name, ...member.person.aliases].filter(Boolean);
      const keys = names.flatMap(name => [
        "label:" + norm(name),
        ...(member.person.company ? [keyOf({ name, company: member.person.company }, "")] : []),
      ]);
      for (const key of unique([member.externalId, ...keys])) {
        if (!await suppressed(ctx, key)) await ctx.db.insert("forgottenPeople", { digest: digest(key) });
      }
      await ctx.db.delete(member._id);
    }
  },
});

/** Rank the saved graph for a single year, folding merged identities before counting shared calls and mail. */
export async function peopleOfYear(ctx: QueryCtx, from: number, until: number) {
  const top: Array<{ id: ContactId; name: string; meetings: number; messages: number }> = [];
  const within = ({ at }: { at: number }) => at >= from && at < until;
  // Descending by parent puts all merged identities before roots (no parent). Hold only the
  // matching edge ids of those aliases until their root arrives, never mail subjects or whole profiles.
  const aliases = new Map<ContactId, { meetings: Set<Id<"meetings">>; mail: Set<string>; wrote: boolean; merged: boolean }>();
  for await (const row of ctx.db.query("contacts").withIndex("by_people", q => q.eq("channel", "people")).order("desc")) {
    if (!isPerson(row)) continue;
    const id = row.mergedInto ?? row._id;
    const edges = aliases.get(id) ?? { meetings: new Set<Id<"meetings">>(), mail: new Set<string>(), wrote: false, merged: false };
    for (const m of row.person.meetings) if (within(m)) edges.meetings.add(m.id);
    for (const m of row.person.mail) if (within(m)) { edges.mail.add(m.id); edges.wrote ||= m.sent; }
    if (row.mergedInto) {
      edges.merged = true;
      aliases.set(id, edges);
      continue;
    }
    aliases.delete(id);
    const meetings = edges.meetings.size;
    const messages = edges.mail.size;
    if (!meetings && !messages) continue;
    // As in the directory: not a machine, and not only mail the owner never answered.
    if (!edges.merged && !row.person.edited && (automated(row.person.email, row.name) || (!meetings && !edges.wrote))) continue;
    top.push({ id: row._id, name: row.name, meetings, messages });
    top.sort((a, b) => b.meetings + b.messages - a.meetings - a.messages || a.name.localeCompare(b.name));
    if (top.length > 3) top.pop();
  }
  return top;
}
