"use client";

import { useState, type ReactNode } from "react";
import { ArchiveIcon, CalendarIcon, ChevronDownIcon, InboxIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton, SkeletonText } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { StaleNotice } from "@/components/ui/stale-notice";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { doWithUndo } from "@/components/ui/undo-toast";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** A fixed moment, so screenshots don't change between runs: 3:04 PM today. */
const at = (() => { const day = new Date(); day.setHours(15, 4, 0, 0); return day.getTime(); })();

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section data-gallery={id} className="flex flex-col gap-3 border-t py-6 first:border-t-0">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h2>
      {children}
    </section>
  );
}

export function Gallery() {
  const { resolvedTheme, setTheme } = useTheme();
  const [archived, setArchived] = useState(0);
  const [failures, setFailures] = useState(0);
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <header className="flex items-center justify-between gap-4 pb-4">
        <h1 className="text-xl font-semibold tracking-tight">UI gallery</h1>
        {/* The label doesn't name the theme: the server can't know it, and a label that changes on hydration is a mismatch. */}
        <Button variant="outline" size="sm" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>Switch theme</Button>
      </header>

      <Section id="buttons" title="Buttons">
        <div className="flex flex-wrap items-center gap-2">
          <Button><PlusIcon data-icon="inline-start" />New chat</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="destructive"><Trash2Icon data-icon="inline-start" />Delete</Button>
          <Button size="sm">Small</Button>
          <Button size="xs">Extra small</Button>
          <Button size="icon" variant="outline" aria-label="Archive"><ArchiveIcon /></Button>
          <Button size="sm" disabled><Spinner data-icon="inline-start" />Saving…</Button>
        </div>
        <InputGroup className="max-w-sm" data-gallery-part="input-group">
          <InputGroupAddon><SearchIcon /></InputGroupAddon>
          <InputGroupInput placeholder="Search chats" />
          <InputGroupAddon align="inline-end"><InputGroupButton size="xs">Go</InputGroupButton></InputGroupAddon>
        </InputGroup>
      </Section>

      <Section id="popups" title="Menu, popover, dialog">
        <div className="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" data-gallery-part="menu-trigger" />}>Options<ChevronDownIcon data-icon="inline-end" /></DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>Rename</DropdownMenuItem>
              <DropdownMenuItem>Pin</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive">Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Popover>
            <PopoverTrigger render={<Button variant="outline" data-gallery-part="popover-trigger" />}><CalendarIcon data-icon="inline-start" />Remind me</PopoverTrigger>
            <PopoverContent side="top" align="start">
              <PopoverHeader>
                <PopoverTitle>Remind me</PopoverTitle>
                <PopoverDescription>Perry pings you about this chat at the time you pick.</PopoverDescription>
              </PopoverHeader>
            </PopoverContent>
          </Popover>
          <Dialog>
            <DialogTrigger render={<Button variant="outline" className="ml-auto" data-gallery-part="dialog-trigger" />}>Open dialog</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Rename chat</DialogTitle>
                <DialogDescription>It grows from the button that opened it.</DialogDescription>
              </DialogHeader>
              <DialogFooter><Button>Save</Button></DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </Section>

      <Section id="tabs" title="Tabs">
        <Tabs defaultValue="all">
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="mine">Mine <span className="text-muted-foreground nums">12</span></TabsTrigger>
            <TabsTrigger value="done">Done <span className="text-muted-foreground nums">108</span></TabsTrigger>
          </TabsList>
        </Tabs>
      </Section>

      <Section id="numbers" title="Numbers">
        <p className="text-sm">
          Sent <time data-gallery-part="time" dateTime="2026-12-04T15:04">3:04 PM</time> · <span data-numeric data-gallery-part="count">1,111</span> messages ·{" "}
          <Kbd>⌘K</Kbd>
        </p>
      </Section>

      <Section id="skeleton" title="Skeleton">
        <div className="flex items-start gap-3" role="status" aria-label="Loading">
          <Skeleton shape="circle" className="size-8" />
          <div className="flex-1 text-sm">
            <Skeleton shape="text" className="w-40" />
            <SkeletonText lines={2} />
          </div>
        </div>
      </Section>

      <Section id="empty" title="Empty state">
        <EmptyState icon={InboxIcon} title="No meetings yet" action={<Button size="sm">Record a meeting</Button>}>
          Perry writes up each call here once it ends.
        </EmptyState>
        <div className="rounded-xl border">
          <EmptyState layout="page" icon={InboxIcon} title="Nothing needs you" action={<Button size="sm">Open Board</Button>}>
            Approvals and questions from Perry show up here.
          </EmptyState>
        </div>
      </Section>

      <Section id="error" title="Error state">
        <ErrorState title="Couldn't load your meetings" onRetry={() => wait(800)} error={new Error("Server Error\nUncaught Error: database is locked")}>
          Perry's server didn't answer. Your meetings are safe.
        </ErrorState>
      </Section>

      <Section id="stale" title="Stale or offline">
        <StaleNotice at={at} offline />
        <StaleNotice at={at} offline={false} onRetry={() => wait(800)} />
      </Section>

      <Section id="undo" title="Undo toast">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" data-gallery-part="undo-ok" onClick={() => void doWithUndo(
            async () => { await wait(300); setArchived((count) => count + 1); return archived + 1; },
            async () => { await wait(300); setArchived((count) => count - 1); },
            "Archived “Trip plan”",
          )}><ArchiveIcon data-icon="inline-start" />Archive</Button>
          <Button variant="outline" data-gallery-part="undo-fail" onClick={() => void doWithUndo(
            async () => { await wait(300); setFailures((count) => count + 1); throw new Error("Perry's server is offline"); },
            () => undefined,
            "Archived “Old notes”",
            { failed: "Couldn't archive “Old notes”" },
          )}>Archive (fails)</Button>
          <span className="text-sm text-muted-foreground" data-numeric data-gallery-part="archived">{archived} archived · {failures} failed</span>
        </div>
      </Section>
    </main>
  );
}
