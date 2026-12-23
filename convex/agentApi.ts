import { agentTwinMutation, agentTwinQuery } from "./functions";
import * as comments from "./comments";
import * as projects from "./projects";
import * as search from "./search";
import * as shareLinks from "./shareLinks";
import * as teams from "./teams";
import * as videos from "./videos";
import * as workspace from "./workspace";

// The allowlist of what an agent (CLI login or MCP connection) can reach.
//
// Each export is an INTERNAL twin of a public function: same validators, same
// handler, same role and billing checks, but the actor comes from the agent
// connection instead of a browser session. Anything not listed here cannot be
// called by an agent. Billing and team membership are deliberately absent.
//
// Only convex/agentCommands.ts calls these. Mutations name their audit entry.

// --- Read -------------------------------------------------------------------

export const teamsList = agentTwinQuery(teams.list);

export const workspaceResolveContext = agentTwinQuery(workspace.resolveContext);
export const searchSearch = agentTwinQuery(search.search);

export const projectsList = agentTwinQuery(projects.list);
export const projectsListChildren = agentTwinQuery(projects.listChildren);
export const projectsListForMove = agentTwinQuery(projects.listForMove);
export const projectsBreadcrumb = agentTwinQuery(projects.breadcrumb);
export const projectsGet = agentTwinQuery(projects.get);

export const videosList = agentTwinQuery(videos.list);
export const videosGet = agentTwinQuery(videos.get);
export const videosListVersions = agentTwinQuery(videos.listVersions);
export const videosGetVideoForPlayback = agentTwinQuery(videos.getVideoForPlayback);

export const commentsGetThreaded = agentTwinQuery(comments.getThreaded);
export const shareLinksList = agentTwinQuery(shareLinks.list);

// --- Write ------------------------------------------------------------------

export const commentsCreate = agentTwinMutation(comments.create, "comments.create");
export const commentsSetResolved = agentTwinMutation(comments.setResolved, "comments.setResolved");
export const commentsRemove = agentTwinMutation(comments.remove, "comments.remove");

export const videosCreate = agentTwinMutation(videos.create, "videos.create");
export const videosCreateVersion = agentTwinMutation(videos.createVersion, "videos.createVersion");
export const videosUpdate = agentTwinMutation(videos.update, "videos.update");
export const videosUpdateWorkflowStatus = agentTwinMutation(
  videos.updateWorkflowStatus,
  "videos.updateWorkflowStatus",
);
export const videosSetVisibility = agentTwinMutation(videos.setVisibility, "videos.setVisibility");
export const videosMoveMany = agentTwinMutation(videos.moveMany, "videos.moveMany");
export const videosRemove = agentTwinMutation(videos.remove, "videos.remove");
export const videosRemoveStacks = agentTwinMutation(videos.removeStacks, "videos.removeStacks");

export const projectsCreate = agentTwinMutation(projects.create, "projects.create");
export const projectsUpdate = agentTwinMutation(projects.update, "projects.update");
export const projectsMove = agentTwinMutation(projects.move, "projects.move");
export const projectsRemove = agentTwinMutation(projects.remove, "projects.remove");

export const shareLinksCreate = agentTwinMutation(shareLinks.create, "shareLinks.create");
export const shareLinksRemove = agentTwinMutation(shareLinks.remove, "shareLinks.remove");
