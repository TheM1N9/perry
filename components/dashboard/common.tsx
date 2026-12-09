"use client";

import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, InfoIcon, MessageCircleIcon, SendIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ago, copyText, errorText, fullDate, useNow } from "@/lib/format";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PlatypusArt } from "./platypus-art";

/** Perry's face: the logo, and the mark on empty states. */
export function PerryMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("grid shrink-0 place-items-center overflow-hidden rounded-full bg-brand-soft", className)}>
      <PlatypusArt head className="w-[92%] translate-y-[6%]" />
    </span>
  );
}

/** The owner's messaging apps, as a chat in the web app is marked. */
export const APPS = { telegram: "Telegram", whatsapp: "WhatsApp" } as const;

/** Which app a Telegram or WhatsApp chat is in; nothing for a web chat. */
export function ChannelIcon({ channel, className }: { channel: "web" | "telegram" | "whatsapp"; className?: string }) {
  if (channel === "web") return null;
  const Icon = channel === "telegram" ? SendIcon : MessageCircleIcon;
  return <Icon role="img" aria-label={APPS[channel]} className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
}

/** Copy with a brief check, and a toast when the browser refuses. */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(undefined);
  const copy = useCallback((text: string) => {
    copyText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    }, (cause) => toast.error(`Couldn't copy: ${errorText(cause)}`));
  }, []);
  return { copied, copy };
}

/**
 * An ⓘ that explains a choice on hover or focus, so a menu can list just the
 * names. Screen readers get the explanation with the name.
 */
export function InfoTip({ children, className }: { children: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} />} className={cn("inline-grid size-4 shrink-0 cursor-help place-items-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", className)}
        aria-label={children} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
        <InfoIcon className="size-3.5" aria-hidden />
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-pretty">{children}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Words that say more on hover or focus: a time's full date, a cron behind its
 * reading, the rest of a cut-off path. The tip is in the words for screen
 * readers too (`spoken`, when it adds to them). Its popup is data-solid, for
 * the pet's window, which takes the pointer only there.
 */
export function TextTip({ tip, spoken, children, className }: { tip: ReactNode; spoken?: string; children: ReactNode; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} />} className={cn("min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50", className)}>
        {children}{spoken && <span className="sr-only">{` (${spoken})`}</span>}
      </TooltipTrigger>
      <TooltipContent data-solid className="max-w-80 text-pretty [overflow-wrap:anywhere]">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** A code to read off the screen and type elsewhere (a sign-in or pairing code): big, spaced monospace, and a button that copies it. */
export function CodeDisplay({ children, label, className, ...props }: { children: string; label?: string; className?: string } & ComponentProps<"span">) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span translate="no" aria-label={label} className="font-mono text-2xl font-semibold tracking-[0.2em] sm:text-3xl" {...props}>{children}</span>
      <CopyButton value={children} label="Copy code" />
    </span>
  );
}

export function CopyButton({ value, label = "Copy", className, size = "icon-sm" }: {
  value: string; label?: string; className?: string; size?: "icon-xs" | "icon-sm" | "icon";
}) {
  const { copied, copy } = useCopy();
  return (
    <Tooltip>
      <TooltipTrigger render={<Button type="button" variant="ghost" size={size} className={cn("text-muted-foreground", className)} aria-label={copied ? "Copied" : label} onClick={() => copy(value)} />}>
        {copied ? <CheckIcon /> : <CopyIcon />}
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : label}</TooltipContent>
    </Tooltip>
  );
}

/** A time as "5 min. ago", with the full date on hover. */
export function RelativeTime({ at, className }: { at: number; className?: string }) {
  const now = useNow();
  return (
    <time dateTime={new Date(at).toISOString()} title={fullDate(at)} className={cn("nums", className)}>
      {ago(at, now)}
    </time>
  );
}

/** The bar across the top of a page: the sidebar toggle, and where you are. */
/** `solid`: an opaque bar, for a page whose large text scrolls under it (Riff), where the blur reads as a smudge. */
export function TopBar({ children, actions, solid }: { children?: ReactNode; actions?: ReactNode; solid?: boolean }) {
  return (
    // In the desktop app, the window is dragged by it, clear of the window's own buttons (app/globals.css).
    <header data-desktop-bar="" className={cn("sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-transparent pl-[calc(0.75rem+var(--desktop-inset-left,0px))] pr-[calc(0.75rem+var(--desktop-inset-right,0px))]",
      solid ? "bg-background" : "bg-background/85 backdrop-blur-md supports-[backdrop-filter]:bg-background/70")}>
      <SidebarTrigger className="text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">{children}</div>
      {actions && <div className="flex items-center gap-1">{actions}</div>}
    </header>
  );
}

const InPage = createContext<boolean | "settings">(false);
/** The open Settings section's name, which the page shows above it: a section of the same name doesn't say it twice. */
const PageTitle = createContext<string | undefined>(undefined);

/**
 * A screen shown inside another page, as a section of Settings or a tab of
 * Apps & skills: its Page is then its words and rows, without a top bar, a
 * column or a title of its own, since the page around it has them.
 */
export function PageInPage({ children, variant, title }: { children: ReactNode; variant?: "settings"; title?: string }) {
  return <InPage.Provider value={variant ?? true}><PageTitle.Provider value={title}>{children}</PageTitle.Provider></InPage.Provider>;
}

/** A page: its top bar, then a readable column with a title. */
export function Page({ title, description, actions, children, wide }: {
  title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode;
  /** "settings": the nav and a 42rem column, no wider, so what is at the title's right ends where the column does. */
  wide?: boolean | "full" | "settings";
}) {
  const inPage = useContext(InPage);
  if (inPage) {
    return (
      <div className="[&>section:first-of-type]:mt-0">
        {/* The page around it says where you are; the title stays for a screen reader. */}
        <h2 className="sr-only">{title}</h2>
        {(description || actions) && (
          <div className={cn("flex flex-wrap items-end justify-between gap-4", inPage === "settings" ? "mb-4" : "mb-8")}>
            {description && <p className="min-w-0 max-w-prose flex-1 text-sm text-pretty text-muted-foreground">{description}</p>}
            {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
          </div>
        )}
        {children}
      </div>
    );
  }
  return (
    <>
      <TopBar />
      <main id="content" tabIndex={-1} className="flex-1 outline-none">
        <div className={cn("mx-auto w-full px-4 pb-24 pt-4 sm:px-8 sm:pt-8", wide === "full" ? "max-w-none" : wide === "settings" ? "max-w-[46rem] lg:max-w-[60.5rem]" : wide ? "max-w-5xl" : "max-w-3xl")}>
          <div className={cn("mb-8 flex flex-wrap justify-between gap-4", wide === "settings" ? "items-center" : "items-end")}>
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">{title}</h1>
              {description && <p className="mt-1.5 max-w-prose text-md text-pretty text-muted-foreground">{description}</p>}
            </div>
            {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
          </div>
          {children}
        </div>
      </main>
    </>
  );
}

/**
 * A titled group of rows on a page. A `description` is one short line at most;
 * what is worth knowing but not worth a line goes in `tip`, an ⓘ by the title.
 */
export function Section({ title, description, tip, icon, actions, children, className, id }: {
  title: string; description?: ReactNode; tip?: string; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string;
}) {
  const settings = useContext(InPage) === "settings";
  // Under a page heading of the same name, a section with nothing else in its header goes without one.
  const pageTitle = useContext(PageTitle);
  const repeated = settings && pageTitle === title && !description && !tip && !actions;
  return (
    <section id={id} className={cn("scroll-mt-16 rounded-sm outline-offset-8 outline-primary/50 first:mt-0 data-found:outline-2", settings ? "mt-6 border-t pt-6 first-of-type:mt-0 first-of-type:border-t-0 first-of-type:pt-0" : "mt-10", className)} aria-label={title}>
      <div className={cn("mb-3 flex items-end justify-between gap-4", repeated && "sr-only")}>
        <div className="min-w-0">
          {/* In Settings a title is plain words, as in T3 Code: the nav beside it has the icons. */}
          <h2 className={cn("flex items-center gap-2 font-semibold", settings ? "min-h-7 text-base" : "text-md tracking-[-0.01em]")}>{icon && !settings && <span aria-hidden className="text-muted-foreground [&>svg]:size-4 [&>svg]:stroke-[1.75]">{icon}</span>}{title}{tip && <InfoTip>{tip}</InfoTip>}</h2>
          {description && <p className={cn("mt-0.5 text-pretty text-muted-foreground", settings ? "text-xs" : "text-sm")}>{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/**
 * One setting, as T3 Code lays them out: its name (and at most one short line,
 * or a tip) on the left, its control on the right. In a narrow column the
 * control wraps under the name. Whatever it opens (a field, a list) goes below.
 * Rows in a `SettingRows` are divided by hairlines.
 */
export function SettingRow({ label, htmlFor, description, tip, control, children, className, ...props }: {
  label: ReactNode; htmlFor?: string; description?: ReactNode; tip?: string; control?: ReactNode; children?: ReactNode; className?: string;
} & Omit<ComponentProps<"div">, "children">) {
  const Label = htmlFor ? "label" : "p";
  return (
    <div data-slot="setting-row" data-find={typeof label === "string" ? label : undefined} className={cn("scroll-mt-16 rounded-sm py-3 outline-offset-4 outline-primary/50 data-found:outline-2", className)} {...props}>
      {/* A switch stays beside its name at any width, the name wrapping instead; a wide control wraps under it when the two don't fit. */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 has-[>[data-slot=setting-control]_[role=switch]]:flex-nowrap has-[>[data-slot=setting-control]_[role=switch]]:gap-x-4">
        <div className="min-w-0 flex-[1_1_12rem]">
          <div className="flex min-h-5 items-center gap-1.5">
            <Label {...(htmlFor ? { htmlFor } : {})} className="text-sm font-medium">{label}</Label>
            {tip && <InfoTip>{tip}</InfoTip>}
          </div>
          {/* With htmlFor, the line is <htmlFor>-description, for the control's aria-describedby. */}
          {description && <div id={htmlFor && `${htmlFor}-description`} className="mt-0.5 text-xs text-pretty text-muted-foreground">{description}</div>}
        </div>
        {control && <div data-slot="setting-control" className="flex max-w-full min-w-0 flex-wrap items-center gap-2 has-[[role=switch]]:shrink-0 has-[[role=switch]]:flex-nowrap">{control}</div>}
      </div>
      {children}
    </div>
  );
}

/** Setting rows, divided by hairlines, the first and last flush with the section around them. */
export function SettingRows({ children, className, ...props }: ComponentProps<"div">) {
  return <div className={cn("divide-y [&>[data-slot=setting-row]:first-child]:pt-0 [&>[data-slot=setting-row]:last-child]:pb-0", className)} {...props}>{children}</div>;
}

/**
 * Rows on the page, divided by hairlines and nothing else: no box around them,
 * so each row lines up with the section's title above it.
 */
export function List({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return <ul aria-label={label} className={cn("divide-y *:px-0", className)}>{children}</ul>;
}

/**
 * Nothing here yet: what is missing in a few words, and the one thing to do
 * about it, laid on the page like the rest. With `mascot`, for a page that is
 * empty as a whole: Perry, centred, as the pet's empty tabs have him.
 */
export function EmptyState({ title, children, action, mascot }: { title: string; children?: ReactNode; action?: ReactNode; mascot?: boolean }) {
  if (mascot) {
    return (
      <div className="flex flex-col items-center px-6 py-12 text-center" data-empty>
        <PerryMark className="mb-4 size-14" />
        <p className="text-md font-medium">{title}</p>
        {children && <p className="mt-1 max-w-sm text-sm text-pretty text-muted-foreground">{children}</p>}
        {action && <div className="mt-4">{action}</div>}
      </div>
    );
  }
  return (
    <div className="py-1" data-empty>
      <p className="text-sm font-medium">{title}</p>
      {children && <p className="mt-0.5 max-w-prose text-sm text-pretty text-muted-foreground">{children}</p>}
      {action && <div className="mt-3 max-w-md">{action}</div>}
    </div>
  );
}

/**
 * A secret field: hidden until asked, never autofilled. With `save`, it keeps
 * its own quiet Save inside, there only once something is typed: a key is
 * stored when you say so (that or Enter, which submits its form), never half
 * typed.
 */
export function SecretInput({ value, onChange, id, placeholder, autoFocus, invalid, describedBy, name, save }: {
  value: string; onChange: (value: string) => void; id?: string; placeholder?: string; autoFocus?: boolean;
  invalid?: boolean; describedBy?: string; name?: string;
  save?: { label?: string; busy?: boolean };
}) {
  const [shown, setShown] = useState(false);
  return (
    <InputGroup className="h-10">
      <InputGroupInput
        id={id}
        name={name}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className="font-mono text-sm"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" aria-label={shown ? "Hide" : "Show"} aria-pressed={shown} onClick={() => setShown(!shown)}>
          {shown ? <EyeOffIcon /> : <EyeIcon />}
        </InputGroupButton>
        {save && (value.trim() || save.busy) && (
          <InputGroupButton type="submit" size="xs" className="text-primary hover:text-primary" disabled={save.busy} aria-busy={save.busy || undefined}>
            {save.busy && <Spinner />}{save.label ?? "Save"}
          </InputGroupButton>
        )}
      </InputGroupAddon>
    </InputGroup>
  );
}

/** A shell command to copy, in the monospace it will be typed in. */
export function CommandLine({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted/60 py-1 pr-1 pl-3 font-mono text-sm" data-command-line>
      <span className="select-none text-muted-foreground">$</span>
      <code className="min-w-0 flex-1 truncate">{children}</code>
      <CopyButton value={children} label="Copy command" size="icon-xs" />
    </div>
  );
}

/** Run an async action with a toast for the outcome. Returns whether it worked. */
export async function attempt(action: () => Promise<unknown>, messages: { success?: string; error?: string } = {}): Promise<boolean> {
  try {
    await action();
    if (messages.success) toast.success(messages.success);
    return true;
  } catch (cause) {
    toast.error(messages.error ? `${messages.error}: ${errorText(cause)}` : errorText(cause));
    return false;
  }
}

export type Tone = "neutral" | "success" | "warning" | "danger" | "info";
const TONES: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success/12 text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-destructive/10 text-destructive",
  info: "bg-brand-soft text-primary",
};

/**
 * A short state. Only what wants a look gets a tinted pill: a warning, a
 * failure, something that needs you, or work going on now (`pulse`). Anything
 * else (Paused, Signed in, a plan's name) is a few muted words, and a row that
 * is simply fine is better off saying nothing.
 */
export function StatusBadge({ tone = "neutral", children, pulse }: { tone?: Tone; children: ReactNode; pulse?: boolean }) {
  if (!pulse && tone !== "warning" && tone !== "danger") {
    return <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground" data-status={tone}>{children}</span>;
  }
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", TONES[tone])} data-status={tone} data-pill>
      {pulse && <span className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" aria-hidden />}
      {children}
    </span>
  );
}

type ButtonProps = Omit<ComponentProps<typeof Button>, "onClick" | "children">;

/**
 * A button that runs something on the server: busy while it runs, a toast for
 * how it went, and for anything that can't be undone, a question first.
 */
export function ActionButton({ action, success, error, confirm, children, ...props }: ButtonProps & {
  action: () => Promise<unknown>;
  success?: string;
  error?: string;
  confirm?: { title: string; body: ReactNode; label: string };
  children: ReactNode;
}) {
  const [running, setRunning] = useState(false);
  const [asking, setAsking] = useState(false);
  const run = async () => {
    setAsking(false);
    setRunning(true);
    await attempt(action, { success, error });
    setRunning(false);
  };
  return (
    <>
      <Button {...props} disabled={props.disabled || running} aria-busy={running || undefined} onClick={() => confirm ? setAsking(true) : void run()}>
        {running && <Spinner />}{children}
      </Button>
      {confirm && (
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
              <AlertDialogDescription>{confirm.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => void run()}>{confirm.label}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/** Long text, a few lines with the rest a click away. */
export function Clamp({ children, lines = false }: { children: ReactNode; lines?: boolean }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const node = box.current; if (node && !open) setLong(node.scrollHeight > node.clientHeight + 2); }, [children, open]);
  return (
    <div>
      <div ref={box} className={cn(!open && (lines ? "max-h-[7.5rem]" : "max-h-40"), "overflow-hidden")}>{children}</div>
      {(long || open) && <button type="button" className="mt-0.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "show less" : "show all"}</button>}
    </div>
  );
}

/** A value kept in the address, like a tab or a filter, so it survives a reload and can be linked to. */
export function useSearchParam(name: string, fallback: string): [string, (value: string) => void] {
  const params = useSearchParams()!;
  const router = useRouter();
  const pathname = usePathname()!;
  const value = params.get(name) ?? fallback;
  const set = (next: string) => {
    const query = new URLSearchParams(params);
    if (next === fallback) query.delete(name);
    else query.set(name, next);
    const search = query.toString();
    router.replace(`${pathname}${search ? `?${search}` : ""}`, { scroll: false });
  };
  return [value, set];
}

/** A page's tab, as ?tab=. */
export function useTab<T extends string>(tabs: readonly T[], fallback: T): [T, (tab: T) => void] {
  const [asked, set] = useSearchParam("tab", fallback);
  return [(tabs as readonly string[]).includes(asked) ? asked as T : fallback, set];
}

/** A tab's label with how many are in it. */
export function TabCount({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <>
      {children}
      {count !== undefined && count > 0 && <span className="nums font-normal text-muted-foreground">{count}</span>}
    </>
  );
}

/** Rows standing in for a list that is still loading. */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="divide-y" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="space-y-2 py-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}
