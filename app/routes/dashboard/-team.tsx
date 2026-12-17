import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Folder, FolderPlus, Plus, UserPlus } from "lucide-react";
import { MemberInvite } from "@/components/teams/MemberInvite";
import { cn } from "@/lib/utils";
import { projectPath, teamSettingsPath } from "@/lib/routes";
import { Id } from "@convex/_generated/dataModel";
import { ProjectCard } from "@/components/projects/ProjectCard";
import { MoveProjectDialog } from "@/components/projects/MoveProjectDialog";
import { useTeamData } from "./-team.data";
import { DashboardHeader } from "@/components/DashboardHeader";
import { useMoveActions } from "@/lib/dnd/useMoveActions";
import { useFolderDropTarget } from "@/lib/dnd/useFolderDropTarget";
import type { DragPayload } from "@/lib/dnd/payload";
import { DashboardSortControl } from "@/components/DashboardSortControl";
import { sortDashboardItems } from "@/lib/dashboardSort";
import { useDashboardSort } from "@/lib/useDashboardSort";
import { usePreloadRouteCode } from "@/lib/useRoutePrewarmIntent";
import { useRegisterPaletteCommands, type PaletteCommand } from "@/lib/commandPalette";

export default function TeamPage() {
  const params = useParams({ strict: false });
  const navigate = useNavigate({});
  const pathname = useLocation().pathname;
  const teamSlug = typeof params.teamSlug === "string" ? params.teamSlug : "";

  const { context, team, projects, billing, isHeld } = useTeamData({ teamSlug });
  const createProject = useMutation(api.projects.create);
  const deleteProject = useMutation(api.projects.remove);
  const { moveFromDrop } = useMoveActions();
  const [dndError, setDndError] = useState<string | null>(null);
  const [sort, setSort] = useDashboardSort();
  const sortedProjects = useMemo(() => sortDashboardItems(projects ?? [], sort), [projects, sort]);

  const handleDropMove = (payload: DragPayload, destProjectId?: Id<"projects">) => {
    void moveFromDrop(payload, destProjectId).then((result) => {
      setDndError(result.error ?? null);
    });
  };

  // Auto-dismiss the drop error, matching the share-toast behavior.
  useEffect(() => {
    if (!dndError) return;
    const timeout = window.setTimeout(() => setDndError(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [dndError]);

  // Empty background of the team grid = move a folder to the top level.
  const teamId = team?._id;
  const canMoveProject = !isHeld && !!team && team.role !== "viewer";
  const canCreateProject = canMoveProject && billing?.hasActiveSubscription === true;
  const canManageMembers = !isHeld && (team?.role === "owner" || team?.role === "admin");
  const {
    ref: gridDropRef,
    isDraggedOver: gridDraggedOver,
    canDropHere: gridCanDrop,
  } = useFolderDropTarget<HTMLDivElement>({
    disabled: !canMoveProject,
    targetProjectId: undefined, // top level
    teamId: teamId as Id<"teams">,
    onMove: (payload) => handleDropMove(payload, undefined),
  });

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  // Mount on first open, then keep the generated invite link across dismissals.
  const [memberDialogOpen, setMemberDialogOpen] = useState<boolean>();
  const [newProjectName, setNewProjectName] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [moveTarget, setMoveTarget] = useState<{
    _id: Id<"projects">;
    name: string;
  } | null>(null);

  const shouldCanonicalize =
    !!context && !isHeld && !context.isCanonical && pathname !== context.canonicalPath;

  useEffect(() => {
    if (shouldCanonicalize && context) {
      navigate({ to: context.canonicalPath, replace: true });
    }
  }, [shouldCanonicalize, context, navigate]);

  const isLoadingData = context === undefined || projects === undefined || shouldCanonicalize;
  usePreloadRouteCode(
    "/dashboard/$teamSlug/$projectId/",
    !isLoadingData && !isHeld && !!team && !!sortedProjects[0]?._id,
  );

  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      ...(canCreateProject
        ? [
            {
              id: "new-folder",
              label: "New folder",
              keywords: ["project", "create"],
              icon: FolderPlus,
              run: () => setCreateDialogOpen(true),
            },
          ]
        : []),
      ...(canManageMembers
        ? [
            {
              id: "invite-member",
              label: "Invite member",
              keywords: ["people", "add", "team"],
              icon: UserPlus,
              run: () => setMemberDialogOpen(true),
            },
          ]
        : []),
    ],
    [canCreateProject, canManageMembers],
  );
  useRegisterPaletteCommands(paletteCommands);

  // Not found state
  if (context === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-[#888]">Team not found</div>
      </div>
    );
  }

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim() || !team || !canCreateProject) return;

    setIsLoading(true);
    try {
      const projectId = await createProject({
        teamId: team._id,
        name: newProjectName.trim(),
      });
      setCreateDialogOpen(false);
      setNewProjectName("");
      navigate({ to: projectPath(team.slug, projectId) });
    } catch (error) {
      console.error("Failed to create project:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteProject = async (projectId: Id<"projects">) => {
    if (
      !confirm(
        "Delete this project and everything inside it (sub-folders and videos)? This can't be undone.",
      )
    )
      return;
    try {
      await deleteProject({ projectId });
    } catch (error) {
      console.error("Failed to delete project:", error);
    }
  };

  const unpaid = canMoveProject && billing?.hasActiveSubscription === false;
  const needsBilling = unpaid && team.role === "owner";
  const billingPath = team ? teamSettingsPath(team.slug) : null;

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <DashboardHeader paths={[{ label: team?.slug ?? teamSlug }]}>
        <DashboardSortControl value={sort} onChange={setSort} />
        {canCreateProject && (
          <Button variant="flat" onClick={() => setCreateDialogOpen(true)}>
            <Plus className="h-4 w-4 sm:mr-1.5" />
            <span className="hidden sm:inline">New project</span>
          </Button>
        )}
      </DashboardHeader>

      {/* Content */}
      <div className="flex-1 overflow-auto p-6">
        {!isLoadingData && projects.length > 0 && needsBilling && (
          <Card className="mb-6 border-[#1a1a1a]">
            <CardHeader>
              <CardTitle>Set up billing to create projects</CardTitle>
              <CardDescription>
                This team has no active subscription. Go to Billing to start Basic or Pro before
                creating projects.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button
                variant="primary"
                onClick={() => {
                  if (!billingPath) return;
                  navigate({ to: billingPath });
                }}
              >
                Go to Billing
              </Button>
            </CardContent>
          </Card>
        )}
        {isLoadingData ? (
          <p role="status" className="text-sm text-[#888]">
            Loading projects…
          </p>
        ) : projects.length === 0 ? (
          <div className="animate-in fade-in flex h-full items-center justify-center duration-300">
            <Card className="max-w-sm text-center">
              <CardHeader>
                <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center bg-[#e8e8e0]">
                  <Folder className="h-6 w-6 text-[#888]" />
                </div>
                <CardTitle className="text-lg">No projects yet</CardTitle>
                {canMoveProject && billing === undefined && (
                  <CardDescription role="status">Checking subscription…</CardDescription>
                )}
                {canCreateProject && (
                  <CardDescription>
                    Create your first project to start uploading videos.
                  </CardDescription>
                )}
                {needsBilling && (
                  <CardDescription>
                    Activate billing first, then create your first project.
                  </CardDescription>
                )}
                {unpaid && team.role !== "owner" && (
                  <CardDescription>
                    Ask the team owner to set up billing before you create a project.
                  </CardDescription>
                )}
              </CardHeader>
              {canCreateProject && (
                <CardContent>
                  <Button className="w-full" onClick={() => setCreateDialogOpen(true)}>
                    <Plus className="mr-1.5 h-4 w-4" />
                    Create project
                  </Button>
                </CardContent>
              )}
              {needsBilling && (
                <CardContent>
                  <Button
                    variant="primary"
                    className="w-full"
                    onClick={() => {
                      if (!billingPath) return;
                      navigate({ to: billingPath });
                    }}
                  >
                    Go to Billing
                  </Button>
                </CardContent>
              )}
            </Card>
          </div>
        ) : (
          <div
            ref={gridDropRef}
            className={cn(
              "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
              gridDraggedOver &&
                gridCanDrop &&
                "outline-2 outline-offset-4 outline-[#2d5a2d] outline-dashed",
            )}
          >
            {sortedProjects.map((project) => (
              <ProjectCard
                key={project._id}
                teamSlug={team.slug}
                project={project}
                onOpen={() => navigate({ to: projectPath(team.slug, project._id) })}
                onDelete={canCreateProject ? handleDeleteProject : undefined}
                onMove={canMoveProject ? (p) => setMoveTarget(p) : undefined}
                dnd={
                  teamId
                    ? {
                        teamId,
                        currentParentId: undefined,
                        // `folders` is intentionally omitted: the team root only
                        // renders root folders, so a folder's own descendants are
                        // never visible here as drop targets. `projects.move`
                        // still enforces the cycle guard server-side.
                        disabled: !canMoveProject,
                        onDropMove: handleDropMove,
                      }
                    : undefined
                }
              />
            ))}
          </div>
        )}
      </div>

      {dndError ? (
        <div className="fixed top-16 right-4 z-50" aria-live="polite">
          <button
            type="button"
            onClick={() => setDndError(null)}
            className="border-2 border-[#dc2626] bg-[#fef2f2] px-3 py-2 text-sm font-bold text-[#dc2626] shadow-[4px_4px_0px_0px_var(--shadow-color)]"
          >
            {dndError}
          </button>
        </div>
      ) : null}

      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent>
          <form onSubmit={handleCreateProject}>
            <DialogHeader>
              <DialogTitle>Create project</DialogTitle>
              <DialogDescription>
                Projects help you organize related videos together.
              </DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <Input
                placeholder="Project name"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!canCreateProject || !newProjectName.trim() || isLoading}
              >
                {isLoading ? "Creating..." : "Create"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {canManageMembers && team && memberDialogOpen !== undefined && (
        <MemberInvite
          key={team._id}
          teamId={team._id}
          open={memberDialogOpen}
          onOpenChange={setMemberDialogOpen}
        />
      )}

      {team && (
        <MoveProjectDialog
          teamId={team._id}
          project={moveTarget}
          open={moveTarget !== null}
          onOpenChange={(open) => {
            if (!open) setMoveTarget(null);
          }}
        />
      )}
    </div>
  );
}
