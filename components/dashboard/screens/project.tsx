"use client";

import { WarmLink } from "../warm-link";
import { useParams, useRouter } from "next/navigation";
import { FolderOutputIcon, MessageSquareIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { noteHref } from "@/convex/lib/notes";
import type { ProjectView } from "@/convex/projects";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { SaveStatus, useAutosave } from "../autosave";
import { EmptyState, List, ListSkeleton, Page, RelativeTime, Section, StatusBadge } from "../common";
import { DeleteProjectDialog, RenameProjectDialog, useMoveChat } from "../projects";
import { MemoryPages } from "./memory";
import { NoteRows } from "./notes";

/**
 * A project's page (convex/projects.ts): the instructions its chats follow,
 * its Brain, as Brain lists it (its Things to remember, its Journey, its
 * pinned pages, its own pages), and its chats. Only its chats see any of it,
 * but its Journey, its running log, which every chat of yours reads.
 */
export function ProjectScreen() {
  const { dashboardKey } = useSession();
  const params = useParams<{ id: string }>()!;
  const id = params.id;
  const project = useQuery(api.projects.get, { key: dashboardKey, id });
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  useEffect(() => { if (project) document.title = `${project.name} · Perry`; }, [project?.name]);

  if (project === undefined) return <Page title="Project"><ListSkeleton rows={3} /></Page>;
  if (project === null) {
    return (
      <Page title="Project">
        <EmptyState mascot title="This project isn't here" action={<Button variant="outline" size="sm" render={<WarmLink href="/chat" />}>New chat</Button>}>
          It may have been deleted.
        </EmptyState>
      </Page>
    );
  }
  return (
    <Page
      title={project.name}
      actions={<>
        <Button render={<WarmLink href={`/chat?project=${project.id}`} />}><PlusIcon />New chat</Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="Project options" />}><MoreHorizontalIcon /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onClick={() => setRenaming(true)}><PencilIcon />Rename</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setRemoving(true)}><Trash2Icon />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
    >
      <Section title="Instructions" tip="Every chat in the project follows them, from your next message.">
        <Instructions key={project.id} project={project} />
      </Section>
      <Section title="Workspace">
        <p className="text-sm text-muted-foreground">{project.workspace ? `${project.workspace.mode === "worktree" ? "Git worktree" : "Folder"}: ${project.workspace.path}${project.workspace.branch ? ` · ${project.workspace.branch}` : ""}` : "Chats in this project share an isolated folder on their computer."}</p>
        <p className="mt-2 text-sm text-muted-foreground">Open Terminal or Git in a project chat to choose a computer, folder, or new Git worktree.</p>
      </Section>
      <Section title="Brain" tip="What Perry remembers here and the pages you keep here. Only this project's chats see them, except its Journey, which all your chats can read." actions={<NewPage project={project} />}>
        <ProjectBrain project={project} />
      </Section>
      <Section title="Chats" tip="They know of each other and can read each other. Chats outside the project can't.">
        <Chats project={project} />
      </Section>
      <RenameProjectDialog project={renaming ? project : null} onClose={() => setRenaming(false)} />
      <DeleteProjectDialog project={removing ? project : null} onClose={() => setRemoving(false)} />
    </Page>
  );
}

/** The project's instructions, saved as you type: a pause, or leaving the field, saves them. */
function Instructions({ project }: { project: ProjectView }) {
  const { dashboardKey } = useSession();
  const save = useMutation(api.projects.setInstructions);
  const instructions = useAutosave({ draftKey: `project.${project.id}`, saved: project.instructions, save: (text, onWritten) => save({ key: dashboardKey, id: project.id, instructions: text }, { onWritten }) });
  return (
    <Field>
      <FieldLabel htmlFor="project-instructions" className="sr-only">Instructions for {project.name}</FieldLabel>
      <Textarea id="project-instructions" value={instructions.value} rows={6} maxLength={8000} className="min-h-36 leading-relaxed" {...instructions.field}
        placeholder={"For example:\nHelp prepare our website launch.\nKeep answers concise and explain technical terms.\nAsk before publishing or changing anything outside this project."}
        onChange={(event) => instructions.change(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void instructions.flush(); } }} />
      <SaveStatus state={instructions.state} idle="Saves as you type." onRetry={() => void instructions.flush()} />
    </Field>
  );
}

function NewPage({ project }: { project: ProjectView }) {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const create = useMutation(api.notes.create);
  const [creating, setCreating] = useState(false);
  const pending = useRef(false);
  const newPage = async () => {
    if (pending.current) return;
    pending.current = true;
    setCreating(true);
    try {
      const id = await create({ key: dashboardKey, projectId: project.id });
      router.push(noteHref(id));
    } catch (cause) {
      toast.error(`Couldn't make it: ${errorText(cause)}`);
      pending.current = false;
      setCreating(false);
    }
  };
  return (
    <Button variant="outline" size="sm" disabled={creating} aria-busy={creating || undefined} onClick={() => void newPage()}>
      <PlusIcon />New page
    </Button>
  );
}

/** The project's Brain, grouped as Brain groups everyone's: its pages of memory, then its own pages. */
function ProjectBrain({ project }: { project: ProjectView }) {
  const { dashboardKey } = useSession();
  const notes = useQuery(api.notes.list, { key: dashboardKey, projectId: project.id });
  // Pinned pages are listed with the pages of memory, above.
  const pages = (notes ?? []).filter((note) => !note.pinned && !note.pinnedSections?.length);
  return (
    <div className="space-y-6">
      <MemoryPages projectId={project.id} />
      <section aria-label="Pages" className="space-y-1">
        <h2 className="text-sm font-medium text-muted-foreground">Pages</h2>
        {notes === undefined ? <ListSkeleton rows={2} /> : pages.length === 0
          ? <EmptyState title="No pages yet">Start one, or ask Perry to write something down.</EmptyState>
          : <NoteRows notes={pages} hideProject />}
      </section>
    </div>
  );
}

function Chats({ project }: { project: ProjectView }) {
  const move = useMoveChat();
  if (!project.chats.length) {
    return (
      <EmptyState title="No chats yet" action={<Button variant="outline" size="sm" render={<WarmLink href={`/chat?project=${project.id}`} />}><PlusIcon />Start one</Button>} />
    );
  }
  return (
    <List label={`${project.name}'s chats`}>
      {project.chats.map((chat) => (
        <li key={chat.id} className="flex items-center gap-3 py-2.5">
          <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <WarmLink href={`/chat/${chat.id}`} className="min-w-0 flex-1 truncate text-md hover:underline underline-offset-2">{chat.title}</WarmLink>
          {(chat.job || chat.task) && <StatusBadge>{chat.job ? "Schedule" : "Task"}</StatusBadge>}
          <RelativeTime at={chat.lastMessageAt} className="shrink-0 text-xs text-muted-foreground" />
          <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" onClick={() => void move(chat.id, null)}>
            <FolderOutputIcon />Take out
          </Button>
        </li>
      ))}
    </List>
  );
}
