"use client";

import { WarmLink } from "./warm-link";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ListChecksIcon, ChevronRightIcon, PenLineIcon, SearchIcon, ActivityIcon, ClockIcon, BellIcon, BlocksIcon, BrainIcon, CpuIcon, GlobeIcon, KeyRoundIcon, LockKeyholeIcon, MessageCircleIcon, MessagesSquareIcon, MonitorSmartphoneIcon, PawPrintIcon, SendIcon, Settings2Icon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import { ADVANCED_SECTIONS, SETTINGS_GROUPS, SETTINGS_SECTIONS, searchSettings, settingsHref, type SettingsSection } from "@/lib/settings";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Page, PageInPage } from "./common";

const SECTION_ICONS = {
  general: Settings2Icon, engines: CpuIcon, devices: MonitorSmartphoneIcon,
  access: ShieldCheckIcon, "approval-rules": ListChecksIcon, chats: MessagesSquareIcon, writing: PenLineIcon, notifications: BellIcon, rhythm: ClockIcon, telegram: SendIcon, whatsapp: MessageCircleIcon,
  "desktop-pet": PawPrintIcon, people: UsersIcon, logins: KeyRoundIcon, security: LockKeyholeIcon,
  knowledge: BrainIcon, composio: BlocksIcon, internet: GlobeIcon, activity: ActivityIcon,
} satisfies Record<SettingsSection, typeof Settings2Icon>;

/** Pages of their own that Settings also lists, so Brain and Apps & skills are found here as well as in the You menu. */
const ELSEWHERE = { label: "Memory and apps", pages: [
  { href: "/brain", label: "Brain", icon: BrainIcon },
  { href: "/apps/connectors", label: "Apps & skills", icon: BlocksIcon },
] };

/**
 * Settings, one page: its sections in groups down the left, and the one open
 * beside them. On a phone the list is a switcher above the section instead.
 * Each section has its own address, /settings/<section>.
 */
export function SettingsShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const selected = SETTINGS_SECTIONS.find((section) => pathname === `/settings/${section.slug}` || pathname?.startsWith(`/settings/${section.slug}/`));
  const current = selected?.slug;
  // A page inside a section (one person in People) heads itself, with its way back.
  const inside = Boolean(selected && pathname !== `/settings/${selected.slug}`);
  return (
    <Page title="Settings" wide="settings" actions={<SettingsSearch />}>
      <div className="lg:grid lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-10">
        <SectionNav current={current} />
        <SectionSwitcher current={current} />
        <div className="min-w-0 text-sm [&_input]:text-base [&_textarea]:text-base md:pointer-fine:[&_input]:text-sm md:pointer-fine:[&_textarea]:text-sm">
          {!inside && <h2 className="mb-6 hidden text-xl font-semibold tracking-tight lg:block">{selected?.label}</h2>}
          <PageInPage variant="settings" title={selected?.label}>{children}</PageInPage>
          <Suspense><FindBlock /></Suspense>
        </div>
      </div>
    </Page>
  );
}

type Hit = ReturnType<typeof searchSettings>[number];

/**
 * Search, level with the page's title: what matches drops down under it, the best one ready for Enter. The arrow
 * keys move along them, Esc clears, and picking one opens its section at that setting (FindBlock).
 */
function SettingsSearch() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const hits = searchSettings(query);
  return (
    <Autocomplete.Root items={hits} mode="none" autoHighlight="always" openOnInputClick={Boolean(query.trim())} open={open && Boolean(query.trim())} value={query} itemToStringValue={(hit: Hit) => hit.label}
      onValueChange={setQuery}
      onOpenChange={(next, details) => { setOpen(next); if (!next && details.reason === "escape-key") setQuery(""); }}>
      <div className="relative w-40 sm:w-64">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Autocomplete.Input render={<Input type="search" />} data-settings-search aria-label="Search settings" placeholder="Search settings" className="pl-8 [@media(pointer:coarse)]:h-11" />
      </div>
      {query.trim() && (
        <Autocomplete.Portal>
          <Autocomplete.Positioner align="end" sideOffset={4} collisionPadding={16} className="isolate z-50">
            <Autocomplete.Popup data-settings-results className="popup-motion max-h-[min(24rem,var(--available-height))] w-72 max-w-(--available-width) origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden">
              <Autocomplete.Empty><p className="px-2 py-2 text-muted-foreground">Nothing matches. Try other words<span className="pointer-coarse:hidden">, or ⌘K to search everything</span>.</p></Autocomplete.Empty>
              <Autocomplete.List aria-label="Matching settings">
                {(hit: Hit) => {
                  const Icon = SECTION_ICONS[hit.section];
                  return (
                    <Autocomplete.Item key={`${hit.section}:${hit.label}:${hit.find ?? ""}`} value={hit} render={<WarmLink href={settingsHref(hit)} />} onClick={() => { setQuery(""); setOpen(false); }}
                      className="flex min-h-10 items-center gap-2.5 rounded-md px-2 py-1.5 font-medium text-muted-foreground outline-none data-highlighted:bg-muted [@media(pointer:coarse)]:min-h-11">
                      <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
                      <span className="grid min-w-0">
                        <span className="truncate text-foreground">{hit.label}</span>
                        <span className="truncate text-xs font-normal">{hit.group}</span>
                      </span>
                    </Autocomplete.Item>
                  );
                }}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      )}
    </Autocomplete.Root>
  );
}

/**
 * The sections as plain words under their group's name, the open one marked.
 * Tab goes through them as links do; the arrow keys, Home and End move along
 * them too. A group of one section named as the group shows just the section.
 */
function SectionNav({ current }: { current?: string }) {
  const nav = useRef<HTMLElement>(null);
  const advancedHere = current !== undefined && ADVANCED_SECTIONS.has(current as SettingsSection);
  const [advanced, setAdvanced] = useState(advancedHere);
  useEffect(() => { if (advancedHere) setAdvanced(true); }, [advancedHere]);
  const move = (event: KeyboardEvent) => {
    const links = [...(nav.current?.querySelectorAll<HTMLElement>("a") ?? [])];
    const at = links.indexOf(document.activeElement as HTMLElement);
    const to = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? links.length - 1 : null;
    if (to === null || at < 0) return;
    event.preventDefault();
    links[Math.max(0, Math.min(links.length - 1, to))]?.focus();
  };
  const link = "flex min-h-10 items-center gap-2.5 rounded-md px-2 text-sm font-medium text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11";
  return (
    <nav ref={nav} aria-label="Settings" className="max-lg:hidden" onKeyDown={move}>
      <div className="grid gap-4">
        {SETTINGS_GROUPS.map((group, index) => {
          const id = `settings-group-${group.label.toLowerCase().replace(/\W+/g, "-")}`;
          const sections = group.sections.filter((section) => !ADVANCED_SECTIONS.has(section.slug));
          if (!sections.length) return null;
          return (
            <Fragment key={group.label}>
            <div>
              <p id={id} className="mb-1 px-2 text-xs font-medium text-muted-foreground">{group.label}</p>
              <ul aria-labelledby={id} className="grid gap-0.5">
                {sections.map((section) => <SectionLink key={section.slug} slug={section.slug} label={section.label} current={current} className={link} />)}
              </ul>
            </div>
            {/* Right under Workspace, where it is seen without scrolling. */}
            {index === 0 && (
              <div>
                <p id="settings-group-elsewhere" className="mb-1 px-2 text-xs font-medium text-muted-foreground">{ELSEWHERE.label}</p>
                <ul aria-labelledby="settings-group-elsewhere" className="grid gap-0.5" data-settings-elsewhere>
                  {ELSEWHERE.pages.map((page) => (
                    <li key={page.href}>
                      <WarmLink href={page.href} className={link}>
                        <page.icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
                        {page.label}
                      </WarmLink>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            </Fragment>
          );
        })}
        {/* The rarely changed ones, folded: one click, and open by itself while one of them is shown. */}
        <div data-settings-advanced={advanced ? "open" : "closed"}>
          <button type="button" aria-expanded={advanced} aria-controls="settings-advanced" onClick={() => setAdvanced((open) => !open)}
            className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
            <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform duration-150 motion-reduce:transition-none", advanced && "rotate-90")} />
            Advanced
          </button>
          {advanced && (
            <ul id="settings-advanced" className="mt-1 grid gap-0.5">
              {SETTINGS_SECTIONS.filter((section) => ADVANCED_SECTIONS.has(section.slug)).map((section) => <SectionLink key={section.slug} slug={section.slug} label={section.label} current={current} className={link} />)}
            </ul>
          )}
        </div>
      </div>
    </nav>
  );
}

function SectionLink({ slug, label, current, className }: { slug: SettingsSection; label: string; current?: string; className: string }) {
  const Icon = SECTION_ICONS[slug];
  return (
    <li>
      <WarmLink href={`/settings/${slug}`} aria-current={slug === current ? "page" : undefined} className={cn(className, slug === current && "bg-muted text-foreground")}>
        <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
        {label}
      </WarmLink>
    </li>
  );
}

/**
 * A link from search (here or ⌘K) names the block it is for, ?find=<its title or setting's name>: it is scrolled to and marked for
 * a moment once it has rendered, then the address is left clean, so reloading does not do it again.
 * /settings/engines#usage, an old address of usage, is the same as ?find=Engines.
 */
function FindBlock() {
  const params = useSearchParams();
  const asked = params?.get("find");
  // The mark outlives `asked`, which goes as soon as the address is cleaned.
  const unmark = useRef<() => void>(undefined);
  useEffect(() => () => unmark.current?.(), []);
  useEffect(() => {
    const moved = window.location.hash === "#usage";
    const find = asked ?? (moved ? "Engines" : null);
    if (!find) return;
    let tries = 0;
    let timer: number | undefined;
    const look = () => {
      // A block is a section, by its title, or one setting's row, by its name.
      const block = [...document.querySelectorAll<HTMLElement>("section[aria-label], [data-find]")].find((element) => (element.getAttribute("aria-label") ?? element.dataset.find) === find);
      // A section still loading is waited for, however long it takes.
      if (!block) { if (document.querySelector("[data-section-loading]") || ++tries < 40) timer = window.setTimeout(look, 100); return; }
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      block.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
      unmark.current?.();
      block.dataset.found = "";
      const marked = window.setTimeout(() => unmark.current?.(), 1600);
      unmark.current = () => { window.clearTimeout(marked); delete block.dataset.found; unmark.current = undefined; };
      const url = new URL(window.location.href);
      url.searchParams.delete("find");
      if (moved) url.hash = "";
      // Not with history.state: Next then takes it as its own change and keeps `find`, so the same link again would do nothing.
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    };
    look();
    return () => window.clearTimeout(timer);
  }, [asked]);
  return null;
}

/** On a phone: the open section, and a list of the others in their groups to go to. */
function SectionSwitcher({ current }: { current?: string }) {
  const router = useRouter();
  return (
    <div className="mb-6 lg:hidden">
      <Select modal={false} items={[...SETTINGS_SECTIONS.map((section) => ({ value: section.slug, label: section.label })), ...ELSEWHERE.pages.map((page) => ({ value: page.href, label: page.label }))]} value={current ?? null}
        onValueChange={(value) => { if (value && value !== current) router.push(value.startsWith("/") ? value : `/settings/${value}`); }}>
        <SelectTrigger aria-label="Settings section" className="min-h-11 w-full"><SelectValue placeholder="Choose a section" /></SelectTrigger>
        <SelectContent>
          {SETTINGS_GROUPS.map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.sections.map((section) => {
                const Icon = SECTION_ICONS[section.slug];
                return <SelectItem key={section.slug} value={section.slug} className="min-h-11"><Icon aria-hidden className="size-4" />{section.label}</SelectItem>;
              })}
            </SelectGroup>
          ))}
          <SelectGroup>
            <SelectLabel>{ELSEWHERE.label}</SelectLabel>
            {ELSEWHERE.pages.map((page) => <SelectItem key={page.href} value={page.href} className="min-h-11"><page.icon aria-hidden className="size-4" />{page.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
