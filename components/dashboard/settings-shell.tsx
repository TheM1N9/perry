"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRightIcon, SearchIcon, ActivityIcon, BellIcon, BlocksIcon, BrainIcon, ChartNoAxesCombinedIcon, CpuIcon, GlobeIcon, KeyRoundIcon, LockKeyholeIcon, MessageCircleIcon, MessagesSquareIcon, MonitorIcon, PawPrintIcon, SendIcon, Settings2Icon, ShieldCheckIcon, SmartphoneIcon, UsersIcon } from "lucide-react";
import { ADVANCED_SECTIONS, SETTINGS_GROUPS, SETTINGS_SECTIONS, searchSettings, settingsHref, type SettingsSection } from "@/lib/settings";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Page, PageInPage } from "./common";

const SECTION_ICONS = {
  general: Settings2Icon, engines: CpuIcon, usage: ChartNoAxesCombinedIcon, computers: MonitorIcon, devices: SmartphoneIcon,
  access: ShieldCheckIcon, chats: MessagesSquareIcon, notifications: BellIcon, telegram: SendIcon, whatsapp: MessageCircleIcon,
  "desktop-pet": PawPrintIcon, people: UsersIcon, logins: KeyRoundIcon, security: LockKeyholeIcon,
  internet: GlobeIcon, activity: ActivityIcon,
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
    <Page title="Settings" wide>
      <div className="lg:grid lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-8 xl:gap-10">
        <SectionNav current={current} />
        <SectionSwitcher current={current} />
        <div className="min-w-0 max-w-2xl text-sm [&_input]:text-base [&_textarea]:text-base md:pointer-fine:[&_input]:text-sm md:pointer-fine:[&_textarea]:text-sm">
          {!inside && <h2 className="mb-6 hidden text-xl font-semibold tracking-tight lg:block">{selected?.label}</h2>}
          <PageInPage variant="settings" title={selected?.label}>{children}</PageInPage>
          <Suspense><FindBlock /></Suspense>
        </div>
      </div>
    </Page>
  );
}

/**
 * The sections as plain words under their group's name, the open one marked.
 * Tab goes through them as links do; the arrow keys, Home and End move along
 * them too. A group of one section named as the group shows just the section.
 */
function SectionNav({ current }: { current?: string }) {
  const nav = useRef<HTMLElement>(null);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const hits = searchSettings(query);
  const advancedHere = current !== undefined && ADVANCED_SECTIONS.has(current as SettingsSection);
  const [advanced, setAdvanced] = useState(advancedHere);
  useEffect(() => { if (advancedHere) setAdvanced(true); }, [advancedHere]);
  const move = (event: KeyboardEvent) => {
    const links = [...(nav.current?.querySelectorAll<HTMLElement>("a, [data-settings-search]") ?? [])];
    const at = links.indexOf(document.activeElement as HTMLElement);
    const to = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" && at > 0 ? 0 : event.key === "End" && at > 0 ? links.length - 1 : null;
    if (to === null || at < 0) return;
    event.preventDefault();
    links[Math.max(0, Math.min(links.length - 1, to))]?.focus();
  };
  const link = "flex min-h-10 items-center gap-2.5 rounded-md px-2 text-sm font-medium text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11";
  return (
    <nav ref={nav} aria-label="Settings" className="max-lg:hidden" onKeyDown={move}>
      <div className="relative mb-4">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" data-settings-search aria-label="Search settings" placeholder="Search settings" value={query} className="pl-8"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && hits[0]) { event.preventDefault(); router.push(settingsHref(hits[0])); setQuery(""); }
            if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
          }} />
      </div>
      {query.trim() ? (
        <ul aria-label="Matching settings" className="grid gap-0.5" data-settings-results>
          {hits.length === 0 && <li className="px-2 py-2 text-sm text-muted-foreground">Nothing matches. Try other words, or ⌘K to search everything.</li>}
          {hits.map((hit) => {
            const Icon = SECTION_ICONS[hit.section];
            return (
              <li key={`${hit.section}:${hit.find ?? ""}`}>
                <Link href={settingsHref(hit)} onClick={() => setQuery("")} className={cn(link, "h-auto py-1.5")}>
                  <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
                  <span className="grid min-w-0">
                    <span className="truncate text-foreground">{hit.label}</span>
                    <span className="truncate text-xs font-normal">{hit.group}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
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
                      <Link href={page.href} className={link}>
                        <page.icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
                        {page.label}
                      </Link>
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
      )}
    </nav>
  );
}

function SectionLink({ slug, label, current, className }: { slug: SettingsSection; label: string; current?: string; className: string }) {
  const Icon = SECTION_ICONS[slug];
  return (
    <li>
      <Link href={`/settings/${slug}`} aria-current={slug === current ? "page" : undefined} className={cn(className, slug === current && "bg-muted text-foreground")}>
        <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
        {label}
      </Link>
    </li>
  );
}

/**
 * A link from search (here or ⌘K) names the block it is for, ?find=<its title or setting's name>: it is scrolled to and marked for
 * a moment once it has rendered, then the address is left clean, so reloading does not do it again.
 */
function FindBlock() {
  const params = useSearchParams();
  const find = params?.get("find");
  useEffect(() => {
    if (!find) return;
    let tries = 0;
    let timer: number | undefined;
    let unmark: number | undefined;
    const look = () => {
      // A block is a section, by its title, or one setting's row, by its name.
      const block = [...document.querySelectorAll<HTMLElement>("section[aria-label], [data-find]")].find((element) => (element.getAttribute("aria-label") ?? element.dataset.find) === find);
      if (!block) { if (++tries < 40) timer = window.setTimeout(look, 100); return; }
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      block.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
      block.dataset.found = "";
      unmark = window.setTimeout(() => { delete block.dataset.found; }, 1600);
      const url = new URL(window.location.href);
      url.searchParams.delete("find");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    };
    look();
    return () => { window.clearTimeout(timer); window.clearTimeout(unmark); };
  }, [find]);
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
