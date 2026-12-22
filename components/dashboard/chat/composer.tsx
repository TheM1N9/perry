"use client";

import { AudioLinesIcon, ArrowUpIcon, MonitorIcon, PaperclipIcon, SlidersHorizontalIcon, SquareIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ACCESS_HINTS, ACCESS_LABELS, ACCESSES, typingSkill, type Access, type ModelOption } from "@/convex/lib/commands";
import { cn } from "@/lib/utils";
import { randomUUID } from "@/lib/uuid";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AttachmentList, PickedFiles, type Attachment } from "./attachments";
import { PromptEditor, type PromptHandle } from "./prompt-editor";
import { ACCESS_ICONS } from "../access-icons";
import { CitationChips, type Citation } from "./citations";
import { readDraft, readDraftJson, writeDraft, writeDraftJson } from "./chat-store";
import { ModelMenu, shortModelName } from "./model-menu";
import { ProviderIcon } from "../provider-icon";
import { DictationNote, MicButton, useDictation } from "./dictation";

export const MAX_FILES = 10;
export const MAX_BYTES = 50 * 1024 * 1024;

export type DraftHandle = { storageKey: string; read: () => string; write: (text: string) => void; citations: () => Citation[]; writeCitations: (citations: Citation[]) => void; cite: (text: string) => void };
/** The composer's box (prompt-editor.tsx): focused, and written at the caret. */
export type ComposerHandle = PromptHandle & {
  /** The message was sent: dictation closes with it and what it still had to write down is dropped. */
  endDictation: () => void;
};

/** Draft/caret updates stop here. Keep this mounted even for a read-only chat. */
export function ComposerDraft({ ref, refreshSkills, storageKey, children }: {
  ref: Ref<DraftHandle>;
  storageKey: string;
  refreshSkills: () => unknown;
  /** `before`: the caret's line up to the caret, where a $name is typed. */
  children: (state: { draft: string; setDraft: (text: string) => void; citations: Citation[]; setCitations: (citations: Citation[]) => void; before: string | undefined; setBefore: (before: string) => void }) => ReactNode;
}) {
  const [draft, setDraftState] = useState("");
  const [citations, setCitationState] = useState<Citation[]>([]);
  // Each chat's draft is saved as it is typed (chat-store.ts), so switching chats, reloading or closing the window keeps it.
  const setCitations = useCallback((items: Citation[]) => {
    setCitationState(items);
    writeDraftJson(`${storageKey}.citations`, items.length ? items : null);
  }, [storageKey]);
  const setDraft = useCallback((text: string) => {
    setDraftState(text);
    writeDraft(storageKey, text);
  }, [storageKey]);
  useEffect(() => {
    setDraftState(readDraft(storageKey));
    const saved = readDraftJson(`${storageKey}.citations`);
    setCitationState(Array.isArray(saved) ? saved.filter((item): item is Citation => Boolean(item) && typeof item.id === "string" && typeof item.text === "string" && typeof item.comment === "string") : []);
  }, [storageKey]);
  const [before, setBefore] = useState<string>();
  useImperativeHandle(ref, () => ({ storageKey, read: () => draft, write: setDraft, citations: () => citations, writeCitations: setCitations,
    cite: (text) => setCitations([...citations, { id: randomUUID(), text, comment: "" }]),
  }), [storageKey, draft, setDraft, citations, setCitations]);
  const mentioning = !draft.startsWith("/") && typingSkill(before ?? draft) !== null;
  useEffect(() => { if (mentioning) void refreshSkills(); }, [mentioning, refreshSkills]);
  return children({ draft, setDraft, citations, setCitations, before, setBefore });
}
const ACCEPT = "image/*,video/*,audio/*,.pdf,.txt,.md,.csv,.json";

/** `typed`: already typed out in full, so Enter sends the message rather than picking it. */
export type Suggestion = { key: string; label: string; hint: string; apply: () => void; typed?: boolean };

/** How the composer names a thinking level: Codex's own ids, capitalised. */
export const levelName = (level: string) => level === "xhigh" ? "Extra high" : `${level[0]?.toUpperCase() ?? ""}${level.slice(1)}`;

type Pickers = {
  models: ModelOption[] | undefined;
  /** The chat's model as "<engine>/<id>" (lib/engines.ts, modelKey). */
  model?: string;
  onModel: (key: string) => void;
  modelInfo?: ModelOption;
  effort?: string;
  onEffort: (effort: string | undefined) => void;
  access: Access;
  onAccess: (access: Access) => void;
  accessDisabled: boolean;
  computer?: {
    items: { id: string; name: string; unavailable?: string }[];
    value?: string;
    disabled: boolean;
    onChange: (id: string) => void;
  };
};

export function Composer({
  ref, assistant, scope, draft, onDraftChange, onCaret, onSubmit, onQueue, onStop, waiting, busy, uploading, files, onAddFiles, onRemoveFile,
  followUp, live, voiceOnly, onLive, suggestions, suggesting = "Commands", completing, pickers, above, editing, editingQueued, citations = [], onCitationsChange, onEditLast,
}: {
  /** Up arrow in an empty box: edit your last message. */
  onEditLast?: () => void;
  ref?: Ref<ComposerHandle>;
  assistant: string;
  /** Which draft the box holds (a chat, or a new one): when it changes, dictation ends and drops what it had not written down. */
  scope?: string;
  draft: string;
  onDraftChange: (draft: string) => void;
  /** The caret's line up to the caret, as it moves: a $name is completed where it is typed. */
  onCaret?: (before: string) => void;
  onSubmit: () => void;
  onQueue?: () => void;
  onStop?: () => void;
  waiting: boolean;
  busy: boolean;
  uploading: { index: number; total: number } | null;
  files: File[];
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (file: File) => void;
  followUp?: { runId: string; text: string };
  live?: (options: ReactNode) => ReactNode;
  voiceOnly?: boolean;
  onLive?: () => void;
  suggestions: Suggestion[];
  /** What the suggestions are, for screen readers: commands, or skills. */
  suggesting?: string;
  /** What Enter finishes instead of sending: a half-typed command name, a half-typed choice ("/think hi"), or a half-typed $skill. */
  completing: "command" | "choice" | "skill" | null;
  pickers?: Pickers;
  editing?: { attachments: Attachment[]; onRemove: (attachment: Attachment) => void; onCancel: () => void };
  /** A queued message's words are in the box (up-next.tsx): sending saves them in its place, and Escape gives the draft back. */
  editingQueued?: { onCancel: () => void };
  above?: ReactNode;
  citations?: Citation[];
  onCitationsChange?: (citations: Citation[]) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const editor = useRef<PromptHandle>(null);
  /** The box has been clicked into or typed in: dictation then writes at its caret, not at the end of an untouched draft. */
  const touched = useRef(false);
  const dictation = useDictation(editor, touched);
  useImperativeHandle(ref, () => ({
    focus: (at) => editor.current?.focus(at),
    get element() { return editor.current?.element ?? null; },
    around: () => editor.current?.around() ?? { before: "", after: "" },
    replaceAroundCaret: (before, after, text) => editor.current?.replaceAroundCaret(before, after, text),
    endDictation: () => dictation.halt(),
  }));
  // Another chat's draft is in the box: the microphone closes, and words not yet written down are not for it.
  const forget = useRef(dictation.forget);
  forget.current = dictation.forget;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    forget.current();
  }, [scope]);
  const [highlight, setHighlight] = useState(0);
  const [arrowed, setArrowed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { setHighlight(0); setArrowed(false); }, [draft]);
  // Escape hides the list until there is nothing to suggest: a command or $name finished, or taken back.
  useEffect(() => { if (!suggestions.length) setDismissed(false); }, [suggestions.length]);

  const typingInVoice = Boolean(live && !voiceOnly);
  useEffect(() => {
    if (typingInVoice) editor.current?.focus();
  }, [typingInVoice]);
  const shown = dismissed || voiceOnly ? [] : suggestions;
  const index = Math.min(highlight, Math.max(0, shown.length - 1));
  /** What is being said, shown dimmed at the caret until it settles. */
  const saying = dictation.speech.interim;
  const empty = !draft.trim() && !saying && citations.length === 0 && files.length === 0 && !editing?.attachments.some((file) => !file.removed);
  const stopping = waiting && empty && onStop;
  const [dismissedRun, setDismissedRun] = useState<string>();
  const hint = !draft && empty && !busy && !waiting && !editing && !editingQueued && !dictation.listening && !dictation.speech.writing
    && followUp?.runId !== dismissedRun ? followUp : undefined;
  function acceptHint() {
    if (!hint) return;
    setDismissedRun(hint.runId);
    editor.current?.replaceAroundCaret(0, 0, hint.text);
  }

  // Sent while words are still coming: they settle first (a tenth of a second), then all of it goes. Each send reads the
  // draft of its own render, so it is called from an effect of the render that has the last words.
  const sends = useRef({ onSubmit, onQueue, scope });
  useLayoutEffect(() => { sends.current = { onSubmit, onQueue, scope }; });
  const settling = useRef(false);
  const [settledFor, setSettledFor] = useState<{ which: "onSubmit" | "onQueue"; scope: typeof scope } | null>(null);
  useEffect(() => {
    if (!settledFor) return;
    setSettledFor(null);
    if (sends.current.scope === settledFor.scope) sends.current[settledFor.which]?.();
  }, [settledFor]);
  const send = (which: "onSubmit" | "onQueue") => {
    if (!dictation.speech.streaming) { sends.current[which]?.(); return; }
    if (settling.current) return;
    settling.current = true;
    void dictation.speech.settled().then((all) => { if (all) setSettledFor({ which, scope }); }).finally(() => { settling.current = false; });
  };

  /** Keys the box gives the composer first; true when one was taken. Enter that is not taken sends (prompt-editor.tsx). */
  function onKey(event: KeyboardEvent) {
    if (hint && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "Tab") { acceptHint(); return true; }
      if (event.key === "Escape") { setDismissedRun(hint.runId); return true; }
    }
    if (editing && event.key === "Escape" && !uploading) { editing.onCancel(); return true; }
    if (editingQueued && event.key === "Escape" && !shown.length) { editingQueued.onCancel(); return true; }
    if (!shown.length && !editing && !editingQueued) {
      // Escape stops the reply being written; Up in an empty box edits your last message, as in other chat apps.
      if (event.key === "Escape" && waiting && onStop) { onStop(); return true; }
      if (event.key === "ArrowUp" && !event.shiftKey && empty && onEditLast) { onEditLast(); return true; }
    }
    if (!shown.length) return false;
    if (event.key === "ArrowDown") { setArrowed(true); setHighlight((index + 1) % shown.length); return true; }
    if (event.key === "ArrowUp") { setArrowed(true); setHighlight((index - 1 + shown.length) % shown.length); return true; }
    if (event.key === "Tab") { shown[index].apply(); return true; }
    if (event.key === "Escape") { setDismissed(true); return true; }
    // Enter takes a suggestion you arrowed to, or finishes a half-typed command or $name; anything typed out in full runs as typed.
    if (event.key === "Enter" && !event.shiftKey && (arrowed || completing === "choice" || (completing === "command" && shown[index].label.trim() !== draft.trim())
      || (completing === "skill" && !shown[index].typed))) {
      shown[index].apply(); return true;
    }
    return false;
  }

  return (
    <div className="relative min-w-0">
      {above}
      {/* The Command menu's look, kept by hand: cmdk gives its list and items ids of its own and runs Enter itself, and
          here the box keeps the focus (aria-activedescendant names the option) and a command typed out in full runs as typed. */}
      {shown.length > 0 && (
        <div role="listbox" id="chat-commands" aria-label={suggesting}
          className="absolute inset-x-0 bottom-full z-10 mb-2 max-h-72 overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
          {shown.map((item, position) => (
            <button type="button" key={item.key} id={`chat-command-${position}`} role="option" aria-selected={position === index} tabIndex={-1}
              onMouseMove={() => setHighlight(position)} onMouseDown={(event) => event.preventDefault()} onClick={() => item.apply()}
              className="flex w-full cursor-default items-baseline gap-3 rounded-lg px-3 py-2 text-left text-sm outline-none select-none aria-selected:bg-muted aria-selected:text-foreground">
              <span className="shrink-0 font-mono font-medium">{item.label}</span>
              <span className="min-w-0 truncate text-muted-foreground">{item.hint}</span>
            </button>
          ))}
        </div>
      )}
      {live?.(pickers && <ModelPickers {...pickers} />)}
      <div data-composer hidden={voiceOnly}
        className={cn(
          "relative rounded-3xl border bg-background shadow-float transition-[border-color,box-shadow] dark:bg-card",
          editing && "rounded-xl shadow-none",
          dragging && "border-primary ring-3 ring-primary/20",
        )}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
        onFocus={(event) => { if (editor.current?.element?.contains(event.target)) touched.current = true; }}
        onDrop={(event) => { setDragging(false); if (event.dataTransfer.files.length) { event.preventDefault(); if (!editingQueued) onAddFiles(Array.from(event.dataTransfer.files)); } }}
      >
        {citations.length > 0 && onCitationsChange && <CitationChips citations={citations} onChange={onCitationsChange} />}
        {editing ? (editing.attachments.length > 0 || files.length > 0) && <div className="flex gap-2 overflow-x-auto px-3 pt-3 pb-1">
          {editing.attachments.length > 0 && <ul aria-label="Current attachments" className="flex gap-2">
            {editing.attachments.map((attachment, index) => <li key={attachment.id ?? index} className="relative shrink-0">
              <AttachmentList attachments={[attachment]} compact />
              <Button type="button" size="icon-xs" variant="secondary" className="absolute top-1 right-1 size-5 rounded-full bg-background/90 shadow-sm" aria-label={`Remove ${attachment.fileName}`} disabled={busy || Boolean(uploading)} onClick={() => editing.onRemove(attachment)}><XIcon /></Button>
            </li>)}
          </ul>}
          <PickedFiles files={files} onRemove={onRemoveFile} disabled={Boolean(uploading || busy)} className="overflow-visible p-0" />
        </div> : <PickedFiles files={files} onRemove={onRemoveFile} disabled={Boolean(uploading)} />}
        {hint && <button type="button" title={hint.text} aria-label={`Use suggestion: ${hint.text}`} onMouseDown={e => e.preventDefault()} onClick={acceptHint}
          className="absolute top-4 left-5 z-10 flex max-w-[calc(100%-2.5rem)] items-center gap-2 text-left text-muted-foreground hover:text-foreground">
          <span className="truncate">{hint.text}</span><Kbd className="shrink-0">Tab</Kbd>
        </button>}
        <PromptEditor
          ref={editor}
          value={draft}
          onChange={onDraftChange}
          onCaret={onCaret}
          onSubmit={() => send("onSubmit")}
          ghost={saying}
          onKeyDown={onKey}
          onFiles={(pasted) => { if (!editingQueued) onAddFiles(pasted); return true; }}
          placeholder={hint || saying ? "" : editingQueued ? "Edit the queued message" : waiting ? "Add to the reply, or stop it" : `Message ${assistant}`}
          attributes={{ id: editing ? "edit-composer" : "composer", role: "combobox", "aria-autocomplete": "list" }}
          aria={{
            "aria-label": editing ? "Edit your message" : editingQueued ? "Edit the queued message" : `Message ${assistant}`,
            "aria-description": hint ? `Suggested follow-up: ${hint.text}. Tab to accept, Escape to dismiss.` : undefined,
            "aria-expanded": String(shown.length > 0),
            "aria-controls": shown.length ? "chat-commands" : undefined,
            "aria-activedescendant": shown.length ? `chat-command-${index}` : undefined,
          }}
          disabled={Boolean(editing && (uploading || busy))}
          autoFocus={Boolean(editing)}
          className="max-h-[40vh] min-h-[52px] w-full overflow-y-auto px-5 pt-4 pb-1"
        />
        <DictationNote dictation={dictation} />
        <div className={cn("flex flex-wrap items-center gap-1 px-2.5 pt-1 pb-2.5", editing && "justify-end")}>
          <Tooltip>
            <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" className="rounded-full text-muted-foreground" aria-label="Attach files"
              onClick={() => picker.current?.click()} disabled={busy || Boolean(uploading) || Boolean(editingQueued) || files.length + (editing?.attachments.length ?? 0) >= MAX_FILES} />}>
              <PaperclipIcon />
            </TooltipTrigger>
            <TooltipContent>Attach images, video, audio or documents (up to 10, 50 MB each)</TooltipContent>
          </Tooltip>
          <input ref={picker} type="file" multiple hidden accept={ACCEPT} onChange={(event) => { onAddFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = ""; }} />
          {pickers && <ModelPickers {...pickers} />}
          <span className="ml-auto" />
          {!live && <MicButton dictation={dictation} disabled={Boolean(editing && (uploading || busy))} />}
          {onLive && !live && <Hint label="Perry Live">
            <Button type="button" size="icon" variant={empty && !waiting ? "default" : "secondary"} className="size-9 shrink-0 rounded-full" aria-label="Perry Live"
              disabled={busy || Boolean(uploading) || dictation.listening || !!dictation.speech.writing || !!dictation.speech.failed}
              onClick={() => { dictation.forget(); onLive(); }}><AudioLinesIcon /></Button>
          </Hint>}
          {uploading && <span className="nums mr-1 flex items-center gap-1.5 text-xs text-muted-foreground" role="status"><Spinner className="size-3" />Uploading {uploading.index} of {uploading.total}</span>}
          {!editing && !editingQueued && waiting && !empty && <>
            {onStop && <Hint label="Stop the reply" keys="Esc"><Button type="button" size="icon" variant="secondary" className="size-9 shrink-0 rounded-full" aria-label="Stop the reply" onClick={onStop}><SquareIcon className="size-3.5 fill-current" /></Button></Hint>}
            {onQueue && <Hint label="Send after this reply finishes"><Button type="button" size="sm" variant="secondary" className="shrink-0 rounded-full" aria-label="Queue message after the reply" onClick={() => send("onQueue")} disabled={busy || Boolean(uploading)}>Queue</Button></Hint>}
          </>}
          {editing ? <>
            <Button type="button" variant="ghost" size="sm" onClick={editing.onCancel} disabled={busy || Boolean(uploading)}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => send("onSubmit")} disabled={empty || busy || waiting || Boolean(uploading)}>Save and resend</Button>
          </> : editingQueued ? <>
            {/* Its files stay with it; only the words change. */}
            <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={editingQueued.onCancel} disabled={busy}>Cancel</Button>
            <Button type="button" size="sm" className="rounded-full" aria-label="Save the queued message" onClick={() => send("onSubmit")} disabled={busy}>Save</Button>
          </> : stopping ? (
            <Hint label="Stop the reply" keys="Esc">
              <Button type="button" size="icon" className="size-9 rounded-full" aria-label="Stop the reply" onClick={onStop}>
                <SquareIcon className="size-3.5 fill-current" />
              </Button>
            </Hint>
          ) : onLive && !live && empty && !uploading ? null : (
            // Nothing to send yet: a quiet grey circle, not a greyed-out teal one.
            <Hint label={waiting ? "Add to the reply" : "Send"} keys="Enter">
              <Button type="button" size="icon" variant={empty ? "secondary" : "default"} className={cn("size-9 rounded-full", empty && "text-muted-foreground disabled:opacity-100")} aria-label={waiting ? "Send into the reply" : "Send message"}
                onClick={() => send("onSubmit")} disabled={empty || busy || Boolean(uploading)}>
                {uploading ? <Spinner /> : <ArrowUpIcon className="size-[18px]" />}
              </Button>
            </Hint>
          )}
        </div>
      </div>
    </div>
  );
}

/** A control's tooltip: what it does, and its key. A disabled button still shows it (the wrapper takes the pointer). */
function Hint({ label, keys, children }: { label: string; keys?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex shrink-0" />}>{children}</TooltipTrigger>
      <TooltipContent>{label}{keys && <Kbd className="ml-1.5">{keys}</Kbd>}</TooltipContent>
    </Tooltip>
  );
}

const pill = "h-8 gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-sm font-medium text-muted-foreground shadow-none hover:bg-muted hover:text-foreground data-popup-open:bg-muted dark:bg-transparent dark:hover:bg-muted [&>svg:last-child]:hidden sm:[&>svg:last-child]:block";

/**
 * Which model, how hard it thinks, and what it may do on your computer. The
 * model and effort apply from the next reply, the access at once. The model and
 * thinking are ModelMenu (model-menu.tsx), the same picker as Riff's; another
 * engine's model moves the chat there.
 */
function ModelPickers({ models, model, onModel, modelInfo, effort, onEffort, access, onAccess, accessDisabled, computer }: Pickers) {
  const accessItems = ACCESSES.map((mode) => ({ value: mode, label: ACCESS_LABELS[mode] }));
  const AccessIcon = ACCESS_ICONS[access];

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
      {computer && (
        <Select items={computer.items.map(({ id, name }) => ({ value: id, label: name }))} value={computer.value ?? null} disabled={computer.disabled} onValueChange={(id) => { if (id) computer.onChange(id); }}>
          <SelectTrigger aria-label="Computer" className={cn(pill, "max-w-44")}>
            <MonitorIcon className="size-3.5" />
            <SelectValue className="truncate" placeholder="Automatic" />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start" side="top" className="max-h-60 w-64">
            {computer.items.map(({ id, name, unavailable }) => (
              <SelectItem key={id} value={id} disabled={Boolean(unavailable)}>
                <span className="truncate">{name}</span>{unavailable && <span className="shrink-0 text-muted-foreground">{unavailable}</span>}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Popover>
        <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" className="h-8 max-w-56 rounded-full text-muted-foreground max-sm:text-xs" aria-label={modelInfo ? `Reply options: ${modelInfo.name}` : "Reply options"} data-model-chip />}>
          {modelInfo?.engine ? <ProviderIcon engine={modelInfo.engine} className="size-3.5" aria-hidden /> : <SlidersHorizontalIcon className="size-3.5" />}<span className="truncate">{modelInfo ? shortModelName(modelInfo.name) : "Reply options"}</span>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-[min(34rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0" aria-label="Reply options">
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">Model and thinking apply from the next reply.</p>
          <ModelMenu models={models} model={model} onModel={onModel} modelInfo={modelInfo} effort={effort} onEffort={onEffort} />
        </PopoverContent>
      </Popover>
      {/* Not modal, so the ⓘ tips, which open outside the menu, get the pointer. */}
      <Select modal={false} items={accessItems} value={access} onValueChange={(value) => { if (value) onAccess(value as Access); }} disabled={accessDisabled}>
        <SelectTrigger aria-label="Access" className={cn(pill, access === "full" && "text-warning hover:text-warning")} title="Access changes apply immediately, including to the reply already running.">
          <AccessIcon className="size-3.5" />
          <span className="text-xs">Access:</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start" side="top" className="w-72">
          <SelectGroup><SelectLabel>Applies immediately, including current work</SelectLabel>
          {accessItems.map((item) => {
            const Icon = ACCESS_ICONS[item.value];
            return (
              <SelectItem key={item.value} value={item.value}>
                <Icon className={cn("size-3.5", item.value === "full" && "text-warning")} />
                <span className="min-w-0 flex-1 whitespace-normal"><span className="block">{item.label}</span><span className="mt-1 block text-xs font-normal text-muted-foreground">{ACCESS_HINTS[item.value]}</span></span>
              </SelectItem>
            );
          })}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

/** A dismissible line above the composer: a command's answer, why something failed, or a heads-up (an engine near its limit). */
export function ComposerNote({ tone, children, onDismiss }: { tone: "info" | "warning" | "error"; children: ReactNode; onDismiss?: () => void }) {
  return (
    <div role={tone === "error" ? "alert" : "status"}
      className={cn("mb-2 flex items-start gap-2 text-sm",
        tone === "error" ? "rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-2.5 text-destructive" : tone === "warning" ? "rounded-2xl border border-warning/40 bg-warning-soft px-4 py-2.5 text-warning" : "px-4 text-muted-foreground")}>
      <div className={cn("min-w-0 flex-1 leading-relaxed whitespace-pre-wrap", tone === "info" && "font-mono text-xs")}>{children}</div>
      {onDismiss && <Button type="button" variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onDismiss} className="-mr-1 shrink-0"><XIcon /></Button>}
    </div>
  );
}
