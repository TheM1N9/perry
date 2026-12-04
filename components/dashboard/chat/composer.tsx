"use client";

import { ArrowUpIcon, BrainIcon, CpuIcon, MonitorIcon, PaperclipIcon, SlidersHorizontalIcon, SquareIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { ACCESS_HINTS, ACCESS_LABELS, ACCESSES, enginesOf, modelKey, modelsOf, typingSkill, type Access, type ModelOption } from "@/convex/lib/commands";
import { ENGINE_LABELS } from "@/convex/lib/engines";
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

export const MAX_FILES = 10;
export const MAX_BYTES = 50 * 1024 * 1024;

export type DraftHandle = { storageKey: string; read: () => string; write: (text: string) => void; citations: () => Citation[]; writeCitations: (citations: Citation[]) => void; cite: (text: string) => void };
/** The composer's box (prompt-editor.tsx): focused, and written at the caret. */
export type ComposerHandle = PromptHandle;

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
  ref, assistant, draft, onDraftChange, onCaret, onSubmit, onQueue, onStop, waiting, busy, uploading, files, onAddFiles, onRemoveFile,
  suggestions, suggesting = "Commands", completing, pickers, above, editing, editingQueued, citations = [], onCitationsChange, onEditLast,
}: {
  /** Up arrow in an empty box: edit your last message. */
  onEditLast?: () => void;
  ref?: Ref<ComposerHandle>;
  assistant: string;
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
  const [highlight, setHighlight] = useState(0);
  const [arrowed, setArrowed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { setHighlight(0); setArrowed(false); }, [draft]);
  // Escape hides the list until there is nothing to suggest: a command or $name finished, or taken back.
  useEffect(() => { if (!suggestions.length) setDismissed(false); }, [suggestions.length]);

  const shown = dismissed ? [] : suggestions;
  const index = Math.min(highlight, Math.max(0, shown.length - 1));
  const empty = !draft.trim() && citations.length === 0 && files.length === 0 && !editing?.attachments.some((file) => !file.removed);
  const stopping = waiting && empty && onStop;

  /** Keys the box gives the composer first; true when one was taken. Enter that is not taken sends (prompt-editor.tsx). */
  function onKey(event: KeyboardEvent) {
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
      <div data-composer
        className={cn(
          "rounded-3xl border bg-background shadow-float transition-[border-color,box-shadow] dark:bg-card",
          editing && "rounded-xl shadow-none",
          dragging && "border-primary ring-3 ring-primary/20",
        )}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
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
        <PromptEditor
          ref={ref}
          value={draft}
          onChange={onDraftChange}
          onCaret={onCaret}
          onSubmit={onSubmit}
          onKeyDown={onKey}
          onFiles={(pasted) => { if (!editingQueued) onAddFiles(pasted); return true; }}
          placeholder={editingQueued ? "Edit the queued message" : waiting ? "Add to the reply, or stop it" : `Message ${assistant}`}
          attributes={{ id: editing ? "edit-composer" : "composer", role: "combobox", "aria-autocomplete": "list" }}
          aria={{
            "aria-label": editing ? "Edit your message" : editingQueued ? "Edit the queued message" : `Message ${assistant}`,
            "aria-expanded": String(shown.length > 0),
            "aria-controls": shown.length ? "chat-commands" : undefined,
            "aria-activedescendant": shown.length ? `chat-command-${index}` : undefined,
          }}
          disabled={Boolean(editing && (uploading || busy))}
          autoFocus={Boolean(editing)}
          className="max-h-[40vh] min-h-[52px] w-full overflow-y-auto px-5 pt-4 pb-1"
        />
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
          {uploading && <span className="nums mr-1 flex items-center gap-1.5 text-xs text-muted-foreground" role="status"><Spinner className="size-3" />Uploading {uploading.index} of {uploading.total}</span>}
          {!editing && !editingQueued && waiting && !empty && <>
            {onStop && <Hint label="Stop the reply" keys="Esc"><Button type="button" size="icon" variant="secondary" className="size-9 shrink-0 rounded-full" aria-label="Stop the reply" onClick={onStop}><SquareIcon className="size-3.5 fill-current" /></Button></Hint>}
            {onQueue && <Hint label="Send after this reply finishes"><Button type="button" size="sm" variant="secondary" className="shrink-0 rounded-full" aria-label="Queue message after the reply" onClick={onQueue} disabled={busy || Boolean(uploading)}>Queue</Button></Hint>}
          </>}
          {editing ? <>
            <Button type="button" variant="ghost" size="sm" onClick={editing.onCancel} disabled={busy || Boolean(uploading)}>Cancel</Button>
            <Button type="button" size="sm" onClick={onSubmit} disabled={empty || busy || waiting || Boolean(uploading)}>Save and resend</Button>
          </> : editingQueued ? <>
            {/* Its files stay with it; only the words change. */}
            <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={editingQueued.onCancel} disabled={busy}>Cancel</Button>
            <Button type="button" size="sm" className="rounded-full" aria-label="Save the queued message" onClick={onSubmit} disabled={busy}>Save</Button>
          </> : stopping ? (
            <Hint label="Stop the reply" keys="Esc">
              <Button type="button" size="icon" className="size-9 rounded-full" aria-label="Stop the reply" onClick={onStop}>
                <SquareIcon className="size-3.5 fill-current" />
              </Button>
            </Hint>
          ) : (
            // Nothing to send yet: a quiet grey circle, not a greyed-out teal one.
            <Hint label={waiting ? "Add to the reply" : "Send"} keys="Enter">
              <Button type="button" size="icon" variant={empty ? "secondary" : "default"} className={cn("size-9 rounded-full", empty && "text-muted-foreground disabled:opacity-100")} aria-label={waiting ? "Send into the reply" : "Send message"}
                onClick={onSubmit} disabled={empty || busy || Boolean(uploading)}>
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
 * model and effort apply from the next reply, the access at once. Models are
 * grouped by engine once there is more than one; another engine's model moves
 * the chat there.
 */
function ModelPickers({ models, model, onModel, modelInfo, effort, onEffort, access, onAccess, accessDisabled, computer }: Pickers) {
  // An engine can name its own default as an effort level ("default", from
  // ACP); the picker's own Default option already covers it, so it is not
  // offered twice.
  const efforts = (modelInfo?.efforts ?? []).filter((level) => level !== "default");
  const defaultEffort = modelInfo?.defaultEffort && modelInfo.defaultEffort !== "default" ? modelInfo.defaultEffort : undefined;
  const keyOf = (item: ModelOption) => modelKey(item.engine, item.id);
  const engines = enginesOf(models ?? []);
  const modelItems = (models ?? []).map((item) => ({ value: keyOf(item), label: item.name }));
  const modelItem = (item: ModelOption) => (
    <SelectItem key={keyOf(item)} value={keyOf(item)} className="max-w-[18rem]">
      <span className="truncate">{item.name}</span>
      {item.isDefault && <span className="shrink-0 text-muted-foreground">· default</span>}
    </SelectItem>
  );
  const effortItems = [
    { value: "default", label: defaultEffort ? `Default (${levelName(defaultEffort)})` : "Default" },
    ...efforts.map((level) => ({ value: level, label: levelName(level) })),
  ];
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
        <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" className="h-8 rounded-full text-muted-foreground max-sm:text-xs" aria-label="Reply options" />}>
          <SlidersHorizontalIcon className="size-3.5" />Reply options
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-80 gap-4 p-4" aria-label="Reply options">
          <div><h3 className="text-sm font-medium">Reply options</h3><p className="mt-1 text-xs text-muted-foreground">Model and thinking choices apply to the next reply.</p></div>
          <div className="grid gap-3">
          <div className="grid gap-2"><span className="text-xs text-muted-foreground">Model</span>
      <Select items={modelItems} value={model ?? null} onValueChange={(value) => { if (value) onModel(value); }} disabled={!models?.length}>
        <SelectTrigger aria-label="Model" className={cn(pill, "max-w-64")}>
          <CpuIcon className="size-3.5" />
          <SelectValue className="truncate" placeholder={models === undefined ? "Loading…" : "Default model"} />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start" side="top" className="max-h-80 w-72">
          {engines.length > 1
            ? engines.map((engine) => (
                <SelectGroup key={engine}>
                  <SelectLabel>{ENGINE_LABELS[engine]}</SelectLabel>
                  {modelsOf(models ?? [], engine).map(modelItem)}
                </SelectGroup>
              ))
            : (models ?? []).map(modelItem)}
        </SelectContent>
      </Select>
          </div>
      {efforts.length > 0 && (
        <div className="grid gap-2"><span className="text-xs text-muted-foreground">Thinking</span>
        <Select items={effortItems} value={effort ?? "default"} onValueChange={(value) => onEffort(!value || value === "default" ? undefined : value)}>
          <SelectTrigger aria-label="Thinking" className={pill}>
            <BrainIcon className="size-3.5" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start" side="top">
            {effortItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        </div>
      )}
          </div>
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
