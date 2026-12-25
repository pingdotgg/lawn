type WorkspaceContext = object | null | undefined;

type DashboardAccessInput = {
  clerkLoaded: boolean;
  hasClerkUser: boolean;
  convexAuthLoading: boolean;
  convexAuthenticated: boolean;
  contextRequired: boolean;
  workspaceContext: WorkspaceContext;
  publicLookupRequired: boolean;
  publicId: string | null | undefined;
};

export type DashboardAccessState =
  | { kind: "loading" }
  | { kind: "dashboard" }
  | { kind: "redirect-public"; publicId: string }
  | { kind: "redirect-sign-in" }
  | { kind: "not-found" }
  | { kind: "auth-unavailable" };

function resolvePublicLink(input: DashboardAccessInput): DashboardAccessState | null {
  if (!input.publicLookupRequired) return null;
  if (input.publicId === undefined) return { kind: "loading" };
  return input.publicId ? { kind: "redirect-public", publicId: input.publicId } : null;
}

export function resolveDashboardAccess(input: DashboardAccessInput): DashboardAccessState {
  if (!input.clerkLoaded) {
    return { kind: "loading" };
  }

  if (!input.hasClerkUser) {
    return resolvePublicLink(input) ?? { kind: "redirect-sign-in" };
  }

  if (input.convexAuthLoading) {
    return { kind: "loading" };
  }

  if (!input.convexAuthenticated) {
    return resolvePublicLink(input) ?? { kind: "auth-unavailable" };
  }

  if (!input.contextRequired) {
    return { kind: "dashboard" };
  }

  if (input.workspaceContext === undefined) {
    return { kind: "loading" };
  }

  if (input.workspaceContext !== null) {
    return { kind: "dashboard" };
  }

  return resolvePublicLink(input) ?? { kind: "not-found" };
}
