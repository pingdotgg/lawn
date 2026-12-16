import { Link, Navigate, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";

const user = { id: "reviewer", fullName: "Demo Reviewer" };

export const useAuth = () => ({ isLoaded: true, userId: user.id });
export const useUser = () => ({ isLoaded: true, user });
export const SignIn = () => <Navigate to="/dashboard" replace />;
export const SignUp = SignIn;

export function ClerkClientProvider({ children }: { children: ReactNode }) {
  return children;
}

export function ClerkConvexProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  if (pathname.startsWith("/dashboard")) return children;
  return (
    <main className="p-8">
      This page needs a live account.{" "}
      <Link to="/dashboard" className="underline">
        Back to the local demo
      </Link>
    </main>
  );
}

export const UserButton = Object.assign(
  () => (
    <span className="text-xs font-bold uppercase" title="Local demo. Reload to reset comments.">
      Demo
    </span>
  ),
  { MenuItems: () => null, Link: () => null },
);
