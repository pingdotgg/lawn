import { Link, Navigate, useLocation } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { resetComments, reviewer } from "./demo";

const user = {
  id: reviewer.userClerkId,
  fullName: reviewer.userName,
  primaryEmailAddress: { emailAddress: reviewer.userEmail },
};

export const useAuth = () => ({ isLoaded: true, isSignedIn: true, userId: user.id });
export const useUser = () => ({ isLoaded: true, isSignedIn: true, user });
export const SignIn = () => <Navigate to="/dashboard" replace />;
export const SignUp = SignIn;

export function ClerkClientProvider({ children }: { children: ReactNode }) {
  return children;
}

export function ClerkConvexProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  if (/^\/(dashboard|watch|share)(\/|$)/.test(pathname)) return children;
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
    <button
      type="button"
      className="flex size-11 shrink-0 items-center justify-center text-xs font-bold whitespace-nowrap hover:underline sm:w-auto"
      title={`Signed in as ${user.fullName}. Restore the sample discussion.`}
      onClick={() => {
        if (window.confirm("Restore the original comments in this tab?")) resetComments();
      }}
    >
      <RotateCcw aria-hidden="true" className="size-4 sm:hidden" />
      <span className="sr-only sm:not-sr-only">Reset demo</span>
    </button>
  ),
  { MenuItems: () => null, Link: () => null },
);
