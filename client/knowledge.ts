"use client";

import { useEffect, useState } from "react";
import { makeFunctionReference } from "convex/server";
import { isSettingsSection } from "../lib/settings";
import { NOTICE_HEADING } from "../lib/notice-actions";
import { describeSchedule } from "../lib/when";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { SkillView } from "../convex/skills";
import { useAction, useMutation, useOptionalQuery, usePaginatedQuery, useQuery } from "./react";

// These features arrive independently. Older Perrys omit rhythm in getManners,
// have no writing settings and don't mark any skills as personal.
type Rhythm = {
  enabled: boolean; start?: string; stop?: string; custom: boolean; briefRead?: string; fixedBrief: boolean;
  offer?: { id: string; start: string; end: string };
  changes: { id: string; label: string; less: boolean }[];
};
const rhythmEdit = makeFunctionReference<"mutation", { key: string; action: "hours" | "reset" | "enable" | "disable" | "autoBrief"; start?: string; stop?: string }, void>("rhythm:edit");
const undoNotice = makeFunctionReference<"mutation", { key: string; id: string; choice: boolean }, void>("notices:respond");
type Writing = { answers: { id: Id<"memories">; text: string }[]; style: string[]; words: string[] };
const writingSettings = makeFunctionReference<"query", { key: string }, Writing>("writing:settings");
const writingChange = makeFunctionReference<"mutation", { key: string; kind: "answer" | "style" | "words"; old: string; text?: string; id?: Id<"memories"> }, void>("writing:change");

export type Draft = {
  values: Record<string, string>;
  original?: Record<string, string>;
  save: (values: Record<string, string>, original?: Record<string, string>) => Promise<unknown>;
};
export type Item = {
  load?: () => Promise<Draft>;
  id: string; title: string; detail?: string;
  fields?: Record<string, string>;
  routine?: boolean;
  save?: Draft["save"];
  action?: { label: string; run: () => Promise<unknown> };
  remove?: () => Promise<unknown>; removeLabel?: string; warning?: string;
};
export async function editDraft(item: Item): Promise<Draft> {
  if (item.load) return item.load();
  return { values: item.fields!, save: item.save!, ...(item.routine ? { original: item.fields } : {}) };
}

/** A choice acknowledges this field's latest version only. Another edit can still arrive before Save. */
export function routineConflict(edit: Draft, item: Item, name: string) {
  const original = edit.original?.[name];
  const saved = item.fields?.[name];
  const draft = edit.values[name].trim();
  if (original === undefined || saved === undefined || saved === original || draft === original || draft === saved) return;
  const choose = (mine: boolean): Draft => ({
    ...edit, original: { ...edit.original, [name]: saved },
    values: mine ? edit.values : { ...edit.values, [name]: saved },
  });
  return { original, saved, draft, choose };
}

export type Group = { title: string; items: Item[]; empty?: string; more?: () => void };
const page = { initialNumItems: 5 };
const hours = (start?: string, stop?: string) => start && stop ? start + " – " + stop : "Not set";

export function useKnowledge(key: string) {
  const persona = useQuery(api.dashboard.getPersona, { key });
  const profile = useMutation(api.dashboard.saveUserMd);
  const identity = useMutation(api.dashboard.saveIdentity);
  const memories = usePaginatedQuery(api.dashboard.knownMemories, { key }, page);
  const change = useMutation(api.dashboard.editMemory);
  const forget = useMutation(api.dashboard.deleteMemory);
  const people = usePaginatedQuery(api.people.known, { key }, page);
  const editPerson = useMutation(api.people.edit);
  const forgetPerson = useMutation(api.people.forget);
  const rules = usePaginatedQuery(api.approvals.knownRules, { key }, page);
  const pause = useMutation(api.approvals.pauseRule);
  const revoke = useMutation(api.approvals.deleteRule);
  const manners = useQuery(api.dashboard.getManners, { key });
  const quiet = useMutation(api.dashboard.setManners);
  const notices = useMutation(api.dashboard.setNotices);
  const rhythm = (manners as { rhythm?: Rhythm } | undefined)?.rhythm;
  const editRhythm = useMutation(rhythmEdit);
  const undo = useMutation(undoNotice);
  const writing = useOptionalQuery(writingSettings, isSettingsSection("writing") ? { key } : "skip", { missingOk: true }).value;
  const editWriting = useMutation(writingChange);
  const jobs = usePaginatedQuery(api.jobs.knownRoutines, { key }, page);
  const enableJob = useMutation(api.jobs.setEnabled);
  const saveJob = useMutation(api.jobs.saveFromDashboard);
  const removeJob = useMutation(api.jobs.removeFromDashboard);
  const skills = usePersonalSkills(key);

  if (!persona || !manners || [memories, people, rules, jobs].some(list => list.status === "LoadingFirstPage")) return;
  const rhythmItems: Item[] = [];
  const groups: Group[] = [{
    title: "About you",
    items: [
      { id: "profile", title: "Your profile", detail: persona.user || "Add a little about yourself.",
        fields: { Profile: persona.user }, save: v => profile({ key, text: v.Profile, previous: persona.user }),
        remove: persona.user ? () => profile({ key, text: "", previous: persona.user }) : undefined,
        warning: "Clear About me, including preferences on that page? Earlier versions remain in Brain history." },
      { id: "identity", title: persona.name, detail: persona.personality || "Default personality",
        fields: { Name: persona.name, Personality: persona.personality },
        save: v => identity({ key, name: v.Name, personality: v.Personality }),
        remove: persona.personality || persona.name !== persona.defaultName ? () => identity({ key, name: persona.defaultName, personality: "" }) : undefined,
        removeLabel: "Reset", warning: "Restore Perry’s original name and personality?" },
    ],
  }, {
    title: "Memories", empty: "No memories yet.",
    items: memories.results.filter(m => !writing?.answers.some(a => a.id === m.id)).map(m => ({
      id: m.id, title: m.text, detail: [m.archived && "Archived", m.outside && "Outside source", m.scope, m.section, m.day].filter(Boolean).join(" · "),
      fields: { Memory: m.text },
      save: async v => { const error = await change({ key, id: m.id, text: v.Memory }); if (error) throw new Error(error); },
      remove: () => forget({ key, id: m.id }), warning: "Forget this memory and remove its line in Brain?",
    })),
    more: memories.status === "CanLoadMore" ? () => memories.loadMore(20) : undefined,
  }, {
    title: "Rhythm and notices", items: rhythmItems,
  }];
  rhythmItems.push(
      { id: "quiet", title: "Quiet hours", detail: hours(manners.quietHours?.start, manners.quietHours?.end),
        fields: { Start: manners.quietHours?.start ?? "22:00", End: manners.quietHours?.end ?? "07:00" },
        save: v => quiet({ key, quietHours: { start: v.Start, end: v.End }, setting: "quietHours" }),
        remove: manners.quietHours ? () => quiet({ key, setting: "quietHours" }) : undefined },
      { id: "brief", title: "Daily brief", detail: [manners.notices.brief ? manners.briefAt : "Off", rhythm?.briefRead && "Usually read at " + rhythm.briefRead].filter(Boolean).join(" · "),
        fields: { Time: manners.briefAt }, save: v => notices({ key, briefAt: v.Time }),
        action: { label: manners.notices.brief ? "Turn off" : "Turn on", run: () => notices({ key, notices: { brief: !manners.notices.brief } }) },
        remove: rhythm?.fixedBrief ? () => editRhythm({ key, action: "autoBrief" }) : undefined, removeLabel: "Use automatic time" },
  );
  for (const kind of ["headsUp", "news", "health"] as const) {
    const on = manners.notices[kind];
    rhythmItems.push({ id: kind, title: NOTICE_HEADING[kind], detail: on ? "On" : "Off",
      action: { label: on ? "Turn off" : "Turn on", run: () => notices({ key, notices: { [kind]: !on } }) } });
  }
  if (rhythm) {
    const items = rhythmItems;
    items.unshift({ id: "work", title: "Work hours", detail: hours(rhythm.start, rhythm.stop),
      fields: { Start: rhythm.start ?? "09:00", End: rhythm.stop ?? "18:00" },
      save: v => editRhythm({ key, action: "hours", start: v.Start, stop: v.End }),
      remove: rhythm.custom ? () => editRhythm({ key, action: "hours" }) : undefined, removeLabel: "Use learned hours" });
    const offer = rhythm.offer;
    if (rhythm.enabled && offer) items.push({ id: offer.id, title: "Suggested quiet hours", detail: hours(offer.start, offer.end),
      action: { label: "Use hours", run: () => undo({ key, id: offer.id, choice: true }) },
      remove: () => undo({ key, id: offer.id, choice: false }), removeLabel: "Dismiss" });
    if (rhythm.enabled) for (const item of rhythm.changes) items.push({ id: item.id, title: item.label, detail: item.less ? "Cards only" : "Shown first",
      action: { label: "Undo", run: () => undo({ key, id: item.id, choice: true }) } });
    items.push({ id: "learning", title: "Learn my rhythm", detail: rhythm.enabled ? "On" : "Off",
      action: { label: rhythm.enabled ? "Turn off" : "Turn on", run: () => editRhythm({ key, action: rhythm.enabled ? "disable" : "enable" }) },
      remove: () => editRhythm({ key, action: "reset" }), removeLabel: "Reset", warning: "Forget activity patterns, work hours and learned notice priorities?" });
  }
  const preferences: Item[] = [];
  function preference(kind: "answer" | "style" | "words", old: string, id?: Id<"memories">) {
    const args = { key, kind, old, id };
    preferences.push({ id: id ?? kind + old, title: old, detail: kind === "answer" ? "Answer preference" : kind === "words" ? "Vocabulary" : "Writing style",
      fields: { Text: old }, save: v => editWriting({ ...args, text: v.Text }), remove: () => editWriting(args) });
  }
  for (const a of writing?.answers ?? []) preference("answer", a.text, a.id);
  for (const style of writing?.style ?? []) preference("style", style);
  for (const word of writing?.words ?? []) preference("words", word);
  groups.push({
    title: "Answers, style and vocabulary", items: preferences,
    empty: writing ? "No preferences saved yet." : "Your writing preferences will appear here when available.",
  }, {
    title: "People", empty: "No people yet.",
    items: people.results.map(p => ({
      id: p.id, title: p.name, detail: [p.role, p.company, ...p.emails].filter(Boolean).join(" · "),
      fields: { Name: p.name, Aliases: p.aliases.join(", "), Company: p.company ?? "", Role: p.role ?? "", Birthday: p.birthday ?? "" },
      save: v => editPerson({ key, id: p.id, name: v.Name, aliases: v.Aliases, company: v.Company, role: v.Role, birthday: v.Birthday }),
      remove: () => forgetPerson({ key, id: p.id }), warning: "Forget this person and their linked profiles? Your chats and meetings stay.",
    })),
    more: people.status === "CanLoadMore" ? () => people.loadMore(20) : undefined,
  }, {
    title: "Approval rules", empty: "No saved approvals.",
    items: rules.results.map(r => ({
      id: r.id, title: r.description, detail: r.runner + (r.paused ? " · Paused" : " · Always allowed"),
      action: { label: r.paused ? "Resume" : "Pause", run: () => pause({ key, id: r.id, paused: !r.paused }) },
      remove: () => revoke({ key, id: r.id }), warning: "Remove this permission?",
    })),
    more: rules.status === "CanLoadMore" ? () => rules.loadMore(20) : undefined,
  }, {
    title: "Routines and personal skills", empty: "No routines or personal skills yet.",
    items: [...jobs.results.map((job): Item => ({
      id: job.id, title: job.name, detail: [job.trigger || (job.schedule && (describeSchedule(job.schedule) ?? job.schedule)), !job.enabled && "Paused"].filter(Boolean).join(" · "),
      action: { label: job.enabled ? "Pause" : "Resume", run: () => enableJob({ key, id: job.id, enabled: !job.enabled }) },
      routine: true, fields: { Name: job.name, Instructions: job.prompt },
      save: async (v, base) => {
        try {
          return await saveJob({ key, id: job.id, name: v.Name, prompt: v.Instructions,
            original: { name: base?.Name ?? job.name, prompt: base?.Instructions ?? job.prompt } });
        } catch (error) {
          if (error instanceof Error && /Unexpected argument original\./.test(error.message)) {
            throw new Error("Update Perry on your computer to save routine edits from this app.");
          }
          throw error;
        }
      },
      remove: () => removeJob({ key, id: job.id }), warning: "Delete this routine and stop future runs?",
    })), ...skills],
    more: jobs.status === "CanLoadMore" ? () => jobs.loadMore(20) : undefined,
  });
  return groups;
}

function usePersonalSkills(key: string): Item[] {
  const list = useAction(api.skills.list, { refresh: false });
  const read = useAction(api.skills.read, { refresh: false });
  const edit = useAction(api.skills.edit);
  const remove = useAction(api.skills.remove);
  const [items, setItems] = useState<SkillView[]>([]);
  useEffect(() => {
    let active = true;
    void list({ key }).then(rows => {
      if (active) setItems(rows.filter(s => s.personal));
    }).catch(() => { if (active) setItems([]); });
    return () => { active = false; };
  }, [list, key]);
  return items.map(({ name, folder, tooLongToEdit }) => ({
    id: folder, title: name, detail: tooLongToEdit ? "Personal skill · Too long to edit here" : "Personal skill",
    load: tooLongToEdit ? undefined : async () => {
      const { skill } = await read({ key, folder });
      return {
        values: { Instructions: skill },
        save: async v => {
          const updated = await edit({ key, folder, before: skill, text: v.Instructions });
          setItems(rows => rows.map(row => row.folder === folder ? { ...row, name: updated.name } : row));
        },
      };
    },
    remove: async () => { await remove({ key, folder }); setItems(rows => rows.filter(row => row.folder !== folder)); },
    warning: "Delete this skill and its files?",
  }));
}
