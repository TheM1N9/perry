"use client";

import { CheckIcon, HistoryIcon, SearchIcon } from "lucide-react";
import { Radio } from "@base-ui/react/radio";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { RadioGroup } from "@/components/ui/radio-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { enginesOf, modelKey, modelsOf, type ModelOption } from "@/convex/lib/commands";
import { ENGINE_LABELS, parseModelKey, type EngineKind } from "@/convex/lib/engines";
import { cn } from "@/lib/utils";
import { ProviderIcon } from "../provider-icon";
import { levelName } from "./composer";

/** Models picked on this computer, newest first: a per-viewer convenience, so browser storage and nothing more. */
const RECENT_KEY = "perry.models.recent";
const RECENT_MAX = 5;
/** Rows the list shows before it scrolls. */
const MAX_ROWS = 7;

function readRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string").slice(0, RECENT_MAX) : [];
  } catch { return []; /* storage blocked or damaged: no recents, the picker still works */ }
}
/** Put a model first among the recents; returns the new list. */
function remember(key: string): string[] {
  const next = [key, ...readRecent().filter((item) => item !== key)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); }
  catch { /* storage full or blocked: recents are a convenience */ }
  return next;
}

/** Every word typed is somewhere in the model's name, id or engine; names that start with the first word come first. */
function search(models: ModelOption[], query: string, current: EngineKind | undefined): ModelOption[] {
  const flat = (text: string) => text.toLowerCase().replace(/[\s._/-]+/g, "");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return models;
  const scored: Array<{ item: ModelOption; score: number; at: number }> = [];
  models.forEach((item, at) => {
    const hay = flat(`${item.name} ${item.id} ${ENGINE_LABELS[item.engine]}`);
    if (!words.every((word) => hay.includes(flat(word)))) return;
    const name = item.name.toLowerCase();
    const score = (name.startsWith(words[0]) ? 0 : name.split(/[\s._/-]+/).some((part) => part.startsWith(words[0])) ? 1 : 2) + (item.engine === current ? 0 : 0.5);
    scored.push({ item, score, at });
  });
  return scored.sort((a, b) => a.score - b.score || a.at - b.at).map(({ item }) => item);
}

type Tab = "recent" | EngineKind;

/**
 * Which model, and how hard it thinks, on one surface. Laid out as T3 Code's
 * model picker is (github.com/pingdotgg/t3code, MIT: apps/web/src/components/chat/
 * ModelPickerContent.tsx and ModelPickerSidebar.tsx): a rail of engines on the
 * left, opening on the current one; models used lately under the clock; a search
 * box that looks through every engine at once; then the thinking levels of the
 * model picked. The caller puts it in a popover or a bottom sheet (the chat
 * composer's Reply options; Riff's dock, live-documents.tsx).
 */
export function ModelMenu({ models, model, onModel, modelInfo, effort, onEffort }: {
  models: ModelOption[] | undefined;
  /** "<engine>/<id>" (lib/engines.ts, modelKey). */
  model?: string;
  onModel: (key: string) => void;
  modelInfo?: ModelOption;
  effort?: string;
  onEffort: (effort: string | undefined) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Tab | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [active, setActive] = useState(-1);
  useEffect(() => setRecent(readRecent()), []);
  // Typing straight away where there is a keyboard; on a phone the keyboard would cover the list.
  useEffect(() => {
    if (!matchMedia("(pointer: fine)").matches) return;
    const frame = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  const all = models ?? [];
  const engines = enginesOf(all);
  const current = model ? parseModelKey(model).engine : undefined;
  const byKey = new Map(all.map((item) => [modelKey(item.engine, item.id), item]));
  const recentModels = recent.flatMap((key) => byKey.get(key) ?? []);
  const tabs: Tab[] = [...(recentModels.length > 1 ? ["recent" as const] : []), ...engines];
  const tab: Tab | undefined = picked && tabs.includes(picked) ? picked : current && engines.includes(current) ? current : engines[0];
  const searching = query.trim().length > 0;
  const shown = searching ? search(all, query, current) : tab === "recent" ? recentModels : modelsOf(all, tab);
  const selectedIndex = shown.findIndex((item) => modelKey(item.engine, item.id) === model);
  const highlighted = active >= 0 && active < shown.length ? active : selectedIndex >= 0 ? selectedIndex : searching && shown.length ? 0 : -1;
  // The list keeps the height of its longest tab, so it does not jump as tabs change.
  const rows = Math.min(MAX_ROWS, Math.max(1, recentModels.length, ...engines.map((engine) => modelsOf(all, engine).length)));
  const rail = tabs.length > 1;
  const loaded = models !== undefined;

  // On open, a new tab or a new search: the chosen model in view, or the top of the results. Not on hover.
  useEffect(() => {
    if (searching) list.current?.scrollTo({ top: 0 });
    else list.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [tab, query, searching, loaded]);

  if (models === undefined) return <p className="px-2.5 py-2 text-sm text-muted-foreground">Loading…</p>;
  if (!models.length) return <p className="px-2.5 py-2 text-sm text-muted-foreground">No engine is signed in on a connected computer.</p>;

  const pick = (item: ModelOption) => {
    const key = modelKey(item.engine, item.id);
    setRecent(remember(key));
    onModel(key);
  };
  const go = (next: Tab) => { setPicked(next); setQuery(""); setActive(-1); };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!shown.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = highlighted < 0 ? (step > 0 ? 0 : shown.length - 1) : (highlighted + step + shown.length) % shown.length;
      setActive(next);
      // Only the keyboard scrolls the list: a row the pointer rests on stays where it is.
      list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = shown[highlighted];
      if (item) pick(item);
    } else if (event.key === "Escape" && query) {
      // The first Escape clears the search; the next one closes the menu.
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setActive(-1);
    }
  };

  // An engine can name its own default as a level ("default", from ACP); Default already covers it.
  const efforts = (modelInfo?.efforts ?? []).filter((level) => level !== "default");
  const defaultEffort = modelInfo?.defaultEffort && modelInfo.defaultEffort !== "default" ? modelInfo.defaultEffort : undefined;
  const levels = [{ value: undefined, label: "Default", title: defaultEffort ? `The model's default, ${levelName(defaultEffort)}` : "The model's default" },
    ...efforts.map((level) => ({ value: level as string | undefined, label: levelName(level), title: undefined }))];
  const heading = searching ? `${shown.length} ${shown.length === 1 ? "model" : "models"}` : tab === "recent" ? "Recent" : tab ? ENGINE_LABELS[tab] : "";
  const listId = `${id}-models`;
  /** The rail is one stop on Tab; the arrow keys, Home and End move between engines. */
  const railKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tab ? tabs.indexOf(tab) : -1;
    const next = event.key === "ArrowDown" ? (at + 1) % tabs.length : event.key === "ArrowUp" ? (at - 1 + tabs.length) % tabs.length
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    go(tabs[next]);
    event.currentTarget.querySelector<HTMLElement>(`[data-model-tab="${tabs[next]}"]`)?.focus();
  };

  return (
    <div data-model-menu className="flex w-full min-w-0 flex-col md:flex-row">
      <div className="flex min-h-0 min-w-0 md:flex-1">
        {rail && (
          <div role="tablist" aria-orientation="vertical" aria-label="Engines" onKeyDown={railKeys} className="flex shrink-0 flex-col gap-1 border-r bg-muted/40 p-1.5">
            {tabs.map((item) => {
              const label = item === "recent" ? "Recent" : ENGINE_LABELS[item];
              const on = !searching && item === tab;
              return (
                <Tooltip key={item}>
                  <TooltipTrigger render={
                    <button type="button" role="tab" aria-selected={on} aria-controls={listId} aria-label={label} data-model-tab={item} tabIndex={item === tab ? 0 : -1} onClick={() => go(item)}
                      className={cn("relative flex size-11 items-center justify-center rounded-md text-muted-foreground outline-none transition-[background-color,color,translate] duration-150 ease-out motion-reduce:transition-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:translate-y-px md:size-9",
                        on && "bg-background text-foreground shadow-xs hover:bg-background")} />
                  }>
                    {item === "recent" ? <HistoryIcon className="size-4" aria-hidden /> : <ProviderIcon engine={item} aria-hidden />}
                    {item === current && <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
                  </TooltipTrigger>
                  <TooltipContent side="left">{label}{item === current ? " · in use" : ""}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <label className="flex items-center gap-2 border-b px-3">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <input ref={input} type="search" value={query} placeholder="Search models" data-model-search
              role="combobox" aria-label="Search models" aria-expanded aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={highlighted >= 0 ? `${id}-option-${highlighted}` : undefined}
              onChange={(event) => { setQuery(event.target.value); setActive(-1); }} onKeyDown={keys}
              className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:h-10 md:text-sm [&::-webkit-search-cancel-button]:hidden" />
          </label>
          <p className="truncate px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground" aria-hidden>{heading}</p>
          <div ref={list} id={listId} role="listbox" aria-label={searching ? "Matching models" : `${heading} models`} data-model-list
            style={{ "--rows": rows } as CSSProperties}
            className="min-h-[calc(var(--rows)*2.75rem+0.25rem)] max-h-[calc(7.5*2.75rem)] overflow-y-auto overscroll-contain px-1 pb-1 md:min-h-[calc(var(--rows)*2.25rem+0.25rem)] md:max-h-[calc(7.5*2.25rem)]">
            {shown.map((item, index) => {
              const key = modelKey(item.engine, item.id);
              const on = key === model;
              return (
                <div key={key} id={`${id}-option-${index}`} role="option" aria-selected={on} data-model={key} data-index={index}
                  onClick={() => pick(item)} onPointerMove={() => { if (highlighted !== index) setActive(index); }}
                  className={cn("flex min-h-11 w-full cursor-default select-none items-center gap-2.5 rounded-md px-2.5 text-left text-sm md:min-h-9",
                    index === highlighted && "bg-accent text-accent-foreground")}>
                  {(searching || tab === "recent") && <ProviderIcon engine={item.engine} aria-hidden className="text-muted-foreground" />}
                  <span className="min-w-0 truncate">{item.name}{(searching || tab === "recent") && <span className="sr-only">, {ENGINE_LABELS[item.engine]}</span>}</span>
                  {item.isDefault && <span className="shrink-0 text-xs text-muted-foreground">Default</span>}
                  <span className="flex-1" />
                  {on && <CheckIcon className="size-4 shrink-0" aria-hidden />}
                </div>
              );
            })}
            {!shown.length && <p className="px-2.5 py-2 text-sm text-muted-foreground" role="status">No models match “{query.trim()}”.</p>}
          </div>
        </div>
      </div>
      {/* Thinking: a column beside the models where there is room (as T3 Code's effort column), under them on a phone. */}
      <div data-model-thinking className={cn("border-t px-3 pb-3 pt-2.5 md:flex md:w-44 md:shrink-0 md:flex-col md:border-l md:border-t-0 md:p-0", !efforts.length && "max-md:hidden")}>
        <p className="pb-2 text-xs font-medium text-muted-foreground md:flex md:h-10 md:items-center md:border-b md:px-3 md:pb-0 md:text-sm md:font-normal">Thinking</p>
        <p className="hidden truncate px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground md:block" aria-hidden>{modelInfo ? shortModelName(modelInfo.name) : "\u00a0"}</p>
        {efforts.length > 0 ? (
          <RadioGroup aria-label="Thinking" value={effort ?? "default"} onValueChange={(value) => { if (typeof value === "string") onEffort(value === "default" ? undefined : value); }}
            className="grid grid-cols-3 gap-1.5 md:flex md:flex-col md:gap-0 md:px-1 md:pb-1">
            {levels.map((level) => (
              <Radio.Root key={level.label} value={level.value ?? "default"} title={level.title} data-effort={level.value ?? "default"}
                className="group/level inline-flex min-h-11 min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-2 text-sm text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-checked:border-foreground/20 data-checked:bg-accent data-checked:font-medium data-checked:text-foreground md:min-h-9 md:justify-start md:rounded-md md:border-transparent md:px-2.5 md:data-checked:border-transparent md:data-checked:bg-transparent md:data-checked:hover:bg-accent">
                <span className="truncate">{level.label}</span>
                {level.value === undefined && defaultEffort && <span className="hidden text-xs font-normal text-muted-foreground md:inline">{levelName(defaultEffort)}</span>}
                <CheckIcon aria-hidden className="ml-auto hidden size-4 shrink-0 md:group-data-checked/level:block" />
              </Radio.Root>
            ))}
          </RadioGroup>
        ) : <p className="px-3 py-2 text-sm text-muted-foreground">No thinking levels for this model.</p>}
      </div>
    </div>
  );
}

/** A model's name short enough for a chip: "Claude Opus 5.5" reads "Opus 5.5"; "GPT-5.5" stays. */
export const shortModelName = (name: string) => name.replace(/^Claude\s+/i, "").trim() || name;
