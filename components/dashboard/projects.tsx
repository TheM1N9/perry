"use client";

import { WarmLink } from "./warm-link";
import { usePathname, useRouter } from "next/navigation";
import {
  CheckIcon, FolderIcon, FolderInputIcon, FolderOpenIcon, FolderOutputIcon, FolderPlusIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, SquarePenIcon, Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatStatus, ChatSummary } from "@/convex/dashboard";
import type { ProjectSummary } from "@/convex/projects";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { StatusIndicator, statusLabel } from "@/components/dashboard/status-indicator";
import { removeWithUndo, useRemoving } from "./undo-remove";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  SidebarGroup, SidebarGroupAction, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub,
} from "@/components/ui/sidebar";

/**
 * Projects in the dashboard (convex/projects.ts): folders of chats in the
 * sidebar, moving a chat in or out, and making, renaming and deleting one.
 */

type ProjectId = Id<"projects">;
type ChatId = Id<"conversations">;

/**
 * The sidebar's folders, each with its chats (drawn by `row`, as in the chat
 * list) and a way to start a new one in it. A folder is open while one of its
 * chats or its page is.
 */
export function ProjectFolders({ chats, row, onNewProject }: {
  chats: ChatSummary[] | undefined;
  row: (chat: ChatSummary) => ReactNode;
  onNewProject: () => void;
}) {
  const { dashboardKey } = useSession();
  const projects = useQuery(api.projects.list, { key: dashboardKey });
  const [renaming, setRenaming] = useState<ProjectSummary | null>(null);
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  const deleting = useRemoving();
  if (!projects) return null;
  return (
    <SidebarGroup className="py-1 group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>Projects</SidebarGroupLabel>
      <Tooltip>
        <TooltipTrigger render={<SidebarGroupAction aria-label="New project" onClick={onNewProject} />}><PlusIcon /></TooltipTrigger>
        <TooltipContent side="right">New project</TooltipContent>
      </Tooltip>
      <SidebarMenu aria-label="Projects">
        {projects.filter((project) => !deleting.has(project.id)).map((project) => (
          <Folder key={project.id} project={project} chats={(chats ?? []).filter((chat) => chat.projectId === project.id)} row={row}
            onRename={() => setRenaming(project)} onDelete={() => setRemoving(project)} />
        ))}
        {projects.length === 0 && (
          <SidebarMenuItem>
            <SidebarMenuButton onClick={onNewProject} className="text-sidebar-foreground/70"><FolderPlusIcon />New project</SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
      <RenameProjectDialog project={renaming} onClose={() => setRenaming(null)} />
      <DeleteProjectDialog project={removing} onClose={() => setRemoving(null)} />
    </SidebarGroup>
  );
}

function Folder({ project, chats, row, onRename, onDelete }: {
  project: ProjectSummary; chats: ChatSummary[]; row: (chat: ChatSummary) => ReactNode; onRename: () => void; onDelete: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const here = pathname === `/projects/${project.id}` || chats.some((chat) => pathname === `/chat/${chat.id}`);
  const status: ChatStatus = chats.some((chat) => chat.status === "needs-approval") ? "needs-approval"
    : chats.some((chat) => chat.status === "running") ? "running"
    : chats.some((chat) => chat.status === "error") ? "error" : "idle";
  const unseen = chats.some((chat) => chat.unseen && pathname !== `/chat/${chat.id}`);
  const label = statusLabel(status, unseen);
  const [open, setOpen] = useState(here);
  useEffect(() => { if (here) setOpen(true); }, [here]);
  return (
    <Collapsible open={open} onOpenChange={setOpen} render={<SidebarMenuItem />}>
      <CollapsibleTrigger render={<SidebarMenuButton className="group-has-data-[sidebar=menu-action]/menu-item:pr-14" isActive={pathname === `/projects/${project.id}`} aria-label={`${project.name}, a project${label ? `, ${label}` : ""}`} />}>
        {open ? <FolderOpenIcon /> : <FolderIcon />}
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        {/* Closed, it says what its chats are doing, in the chats' column; open, each chat says it. Its menu covers it on hover. */}
        {!open && <StatusIndicator status={status} unseen={unseen} tip={false}
          className="-mr-6 transition-opacity group-hover/menu-item:opacity-0 group-has-focus-visible/menu-item:opacity-0 motion-reduce:transition-none" />}
      </CollapsibleTrigger>
      <Tooltip>
        <TooltipTrigger render={<SidebarMenuAction showOnHover className="right-7 after:inset-x-0" aria-label={`New chat in ${project.name}`} render={<WarmLink href={`/chat?project=${project.id}`} />} />}>
          <SquarePenIcon />
        </TooltipTrigger>
        <TooltipContent side="right">New chat in {project.name}</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuAction showOnHover className="after:inset-x-0" aria-label={`Options for ${project.name}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="w-48">
          <DropdownMenuItem onClick={() => router.push(`/projects/${project.id}`)}><FolderOpenIcon />Open project</DropdownMenuItem>
          <DropdownMenuItem onClick={() => router.push(`/chat?project=${project.id}`)}><PlusIcon />New chat in it</DropdownMenuItem>
          <DropdownMenuItem onClick={onRename}><PencilIcon />Rename</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}><Trash2Icon />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CollapsibleContent>
        <SidebarMenuSub aria-label={`Chats in ${project.name}`} className="mr-0 gap-0.5 pr-0">
          <SidebarMenuItem>
            <SidebarMenuButton size="sm" render={<WarmLink href={`/chat?project=${project.id}`} />} className="text-sidebar-foreground/70">
              <PlusIcon />New chat
            </SidebarMenuButton>
          </SidebarMenuItem>
          {chats.map(row)}
        </SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * "Move to project" in a chat's menu: into any project, out of the one it is
 * in, or into a new one. Only for the owner's own web chats.
 */
export function MoveToProject({ chat, onNewProject }: { chat: { id: ChatId; projectId?: ProjectId }; onNewProject: () => void }) {
  const { dashboardKey } = useSession();
  const projects = useQuery(api.projects.list, { key: dashboardKey });
  const move = useMoveChat();
  const current = projects?.find((project) => project.id === chat.projectId);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger><FolderInputIcon />{current ? "Move to another project" : "Move to project"}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-52">
        {projects?.filter((project) => project.id !== chat.projectId).map((project) => (
          <DropdownMenuItem key={project.id} onClick={() => move(chat.id, project)}><FolderIcon />{project.name}</DropdownMenuItem>
        ))}
        {current && <DropdownMenuItem disabled><CheckIcon />{current.name}</DropdownMenuItem>}
        {Boolean(projects?.length) && <DropdownMenuSeparator />}
        <DropdownMenuItem onClick={onNewProject}><FolderPlusIcon />New project…</DropdownMenuItem>
        {current && <DropdownMenuItem onClick={() => move(chat.id, null)}><FolderOutputIcon />Take out of {current.name}</DropdownMenuItem>}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Move a chat into a project, or with null out of its own, and say so. */
export function useMoveChat() {
  const { dashboardKey } = useSession();
  const moveChat = useMutation(api.projects.moveChat).withOptimisticUpdate((store, args) => {
    const list = store.getQuery(api.dashboard.listChats, { key: args.key });
    if (list) store.setQuery(api.dashboard.listChats, { key: args.key }, list.map((item) => item.id === args.id ? { ...item, projectId: args.projectId ?? undefined } : item));
  });
  return (id: ChatId, project: { id: ProjectId; name: string } | null) => moveChat({ key: dashboardKey, id, projectId: project?.id ?? null })
    .then(() => toast.success(project
      ? `Moved into ${project.name}.`
      : "Taken out of the project. Its memories stay with the project."))
    .catch((cause) => toast.error(`Couldn't move it: ${errorText(cause)}`));
}

/** Make a project; with `chat`, that chat moves into it. Without, the new project's page opens. */
export function NewProjectDialog({ open, chat, onClose }: { open: boolean; chat?: ChatId; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const create = useMutation(api.projects.create);
  const move = useMoveChat();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setName(""); }, [open]);

  const save = async () => {
    const clean = name.trim();
    if (!clean || saving) return;
    setSaving(true);
    try {
      const id = await create({ key: dashboardKey, name: clean });
      onClose();
      if (chat) await move(chat, { id, name: clean });
      else router.push(`/projects/${id}`);
    } catch (cause) {
      toast.error(`Couldn't make it: ${errorText(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>Chats in it share instructions and memory.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="contents">
          <Input aria-label="Project name" placeholder="Website launch" value={name} maxLength={80} autoFocus required pattern=".*\S.*" title="Enter a project name with at least one non-space character." onChange={(event) => setName(event.target.value)} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving || !name.trim()} aria-busy={saving || undefined}>{saving && <Spinner />}Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RenameProjectDialog({ project, onClose }: { project: { id: ProjectId; name: string } | null; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const rename = useMutation(api.projects.rename);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (project) setName(project.name); }, [project]);

  const save = async () => {
    if (!project || !name.trim()) return;
    setSaving(true);
    try {
      await rename({ key: dashboardKey, id: project.id, name });
      onClose();
    } catch (cause) {
      toast.error(`Couldn't rename it: ${errorText(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={project !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Rename project</DialogTitle></DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="contents">
          <Input aria-label="Project name" value={name} maxLength={80} autoFocus required pattern=".*\S.*" title="Enter a project name with at least one non-space character." onChange={(event) => setName(event.target.value)} onFocus={(event) => event.currentTarget.select()} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving || !name.trim()} aria-busy={saving || undefined}>{saving && <Spinner />}Rename</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete a project with Undo (undo-remove.ts). Its chats come back to the chat list and what Perry remembered
 * for it goes, once the Undo runs out; until then nothing has changed on the server.
 */
export function useDeleteProject() {
  const { dashboardKey } = useSession();
  const client = useConvex();
  const router = useRouter();
  const pathname = usePathname();
  return useCallback((project: { id: ProjectId; name: string }) => {
    const open = pathname === `/projects/${project.id}`;
    if (open) router.replace("/chat");
    removeWithUndo(client, {
      id: project.id,
      path: "projects:remove",
      args: { key: dashboardKey, id: project.id },
      message: `Deleted “${project.name}”. Its chats are back in your list.`,
      onUndo: () => { if (open) router.push(`/projects/${project.id}`); },
    });
  }, [client, dashboardKey, pathname, router]);
}

/** A project's Delete, in the sidebar and on its page: no question first any more, it goes with Undo. */
export function DeleteProjectDialog({ project, onClose }: { project: { id: ProjectId; name: string } | null; onClose: () => void }) {
  const remove = useDeleteProject();
  const asked = project?.id;
  const latest = useRef({ project, remove, onClose });
  latest.current = { project, remove, onClose };
  useEffect(() => {
    if (!asked) return;
    const { project: now, remove: run, onClose: close } = latest.current;
    if (now) run(now);
    close();
  }, [asked]);
  return null;
}
