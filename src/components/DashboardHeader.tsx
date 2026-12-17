import { Link, useParams } from "@tanstack/react-router";
import { UserButton } from "@clerk/tanstack-react-start";
import { Bot, Moon, Search, Sun } from "lucide-react";
import { useTheme } from "@/components/theme/ThemeToggle";
import React from "react";
import { useConvex } from "convex/react";
import type { Id } from "@convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { useRoutePrewarmIntent } from "@/lib/useRoutePrewarmIntent";
import { useCommandPalette } from "@/lib/commandPalette";
import { useFolderDropTarget } from "@/lib/dnd/useFolderDropTarget";
import type { FolderNode } from "@/lib/folderTree";
import type { DragPayload } from "@/lib/dnd/payload";
import { prewarmDashboardIndex } from "../../app/routes/dashboard/-index.data";
import { TeamSwitcher } from "@/components/teams/TeamSwitcher";

function SearchButton() {
  const palette = useCommandPalette();
  const { mounted } = useTheme();
  const prewarmSearch = useRoutePrewarmIntent(async () => {
    await import("../../app/routes/dashboard/-commandPalette");
  });
  if (!palette) return null;

  // Decided after mount so server and client markup match; the fixed width
  // keeps the header from shifting when it appears.
  const shortcut = !mounted ? "" : /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";

  return (
    <button
      type="button"
      {...prewarmSearch}
      onClick={() => palette.setOpen(true)}
      className="flex h-10 items-center gap-2 border-2 border-(--border-subtle) px-2 font-mono text-xs text-[#888] transition-colors hover:border-(--border)! hover:text-[#1a1a1a]"
      aria-label="Search"
    >
      <Search className="h-3.5 w-3.5" />
      <span className="hidden xl:inline">Search</span>
      <kbd className="hidden w-[6ch] text-center font-mono sm:inline-block">{shortcut}</kbd>
    </button>
  );
}

function ThemeToggleButton() {
  const { theme, toggleTheme, mounted } = useTheme();

  if (!mounted) return <div className="h-8 w-8" />;

  return (
    <button
      onClick={toggleTheme}
      className="flex h-8 w-8 items-center justify-center text-[#888] transition-colors hover:bg-[#e8e8e0] hover:text-[#1a1a1a]"
      title={`Switch to ${theme === "dark" ? "light" : "dark"} mode (⌘⇧L)`}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
    >
      {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

/** Makes a breadcrumb segment a drop target so items can be dragged "up" the
 * tree onto an ancestor (or the team root for top level), file-manager style. */
export type BreadcrumbDrop = {
  teamId: Id<"teams">;
  /** Destination folder; omit for "top level" (folders only). */
  targetProjectId?: Id<"projects">;
  /** Team folder list, for the folder-into-descendant guard. */
  folders?: readonly FolderNode[];
  disabled?: boolean;
  onDropMove: (payload: DragPayload) => void;
};

export type PathSegment = {
  label: React.ReactNode;
  href?: string;
  prewarmIntentHandlers?: ReturnType<typeof useRoutePrewarmIntent>;
  drop?: BreadcrumbDrop;
};

function BreadcrumbSegment({
  path,
  className,
  hideSeparatorOnPhone = false,
}: {
  path: PathSegment;
  className?: string;
  hideSeparatorOnPhone?: boolean;
}) {
  const { ref, isDraggedOver, canDropHere } = useFolderDropTarget<HTMLDivElement>({
    disabled: !path.drop || path.drop.disabled,
    targetProjectId: path.drop?.targetProjectId,
    teamId: path.drop?.teamId as Id<"teams">,
    folders: path.drop?.folders,
    onMove: (payload) => path.drop?.onDropMove(payload),
  });

  return (
    <div
      ref={ref}
      className={cn(
        "flex min-w-0 items-center",
        className,
        isDraggedOver && canDropHere && "bg-[#2d5a2d]/10 text-[#2d5a2d]",
        isDraggedOver && !canDropHere && "bg-[#dc2626]/10",
      )}
    >
      <span
        className={cn("mr-2 flex-shrink-0 text-[#888]", hideSeparatorOnPhone && "hidden sm:inline")}
      >
        /
      </span>
      {path.href ? (
        <Link
          to={path.href}
          title={typeof path.label === "string" ? path.label : undefined}
          preload="intent"
          className={cn(
            "mr-2 truncate transition-colors hover:text-[#2d5a2d]",
            isDraggedOver && canDropHere && "text-[#2d5a2d] underline",
          )}
          {...path.prewarmIntentHandlers}
        >
          {path.label}
        </Link>
      ) : (
        <div className="mr-2 flex min-w-0 items-center gap-3 py-2">
          {typeof path.label === "string" ? (
            <span className="truncate">{path.label}</span>
          ) : (
            path.label
          )}
        </div>
      )}
    </div>
  );
}

export function DashboardHeader({
  children,
  paths = [],
  pageTitle,
}: {
  children?: React.ReactNode;
  paths?: PathSegment[];
  pageTitle?: React.ReactNode;
}) {
  const convex = useConvex();
  const prewarmHomeIntentHandlers = useRoutePrewarmIntent(() => prewarmDashboardIndex(convex));
  // On team routes the first crumb is the team. Phones drop the logo so the team
  // and current crumbs keep the room.
  const onTeamRoute = typeof useParams({ strict: false }).teamSlug === "string";
  const [first, ...rest] = paths;
  const middle = rest.slice(0, -1);
  const current = rest.at(-1);

  return (
    <header
      className={cn(
        "grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center border-b-2 border-[#1a1a1a] bg-[#f0f0e8] lg:grid-cols-[minmax(0,1fr)_auto_auto]",
        pageTitle ? "gap-x-2 px-3 pb-2 sm:px-4 lg:px-6 lg:py-1" : "px-4 sm:px-6",
      )}
    >
      {/* Breadcrumb */}
      <div
        className={cn(
          "flex min-w-0 items-center overflow-hidden font-black tracking-tighter text-[#1a1a1a]",
          pageTitle ? "min-h-11 text-sm lg:min-h-7" : "min-h-11 text-xl sm:min-h-14",
        )}
      >
        <Link
          to="/dashboard"
          preload="intent"
          className={cn(
            "mr-2 flex-shrink-0 transition-colors hover:text-[#2d5a2d]",
            onTeamRoute && "hidden sm:inline",
          )}
          {...prewarmHomeIntentHandlers}
        >
          lawn.
        </Link>
        {first && (
          <BreadcrumbSegment
            path={first}
            hideSeparatorOnPhone={onTeamRoute}
            // Capped instead of flex-shrunk so it never picks up a stray sub-pixel
            // ellipsis; when it is the only crumb it is the current one and shrinks.
            className={
              pageTitle
                ? "max-w-[45%] shrink-0"
                : current
                  ? "max-w-32 shrink-0 sm:max-w-52"
                  : "shrink"
            }
          />
        )}
        {first && <TeamSwitcher />}
        {middle.length > 0 && (
          // Grows from zero into whatever room is left, so middle folders truncate
          // first and the current crumb only shrinks once each is down to "/ X…".
          <div
            className="hidden max-w-max grow basis-0 overflow-hidden sm:flex"
            style={{ minWidth: `${middle.length * 3}rem` }}
          >
            {middle.map((path, index) => (
              <BreadcrumbSegment key={index} path={path} className="min-w-12 shrink" />
            ))}
          </div>
        )}
        {current && <BreadcrumbSegment path={current} className="shrink" />}
      </div>

      {pageTitle && (
        <div className="col-span-full row-start-2 min-w-0 text-base font-black tracking-tighter min-[30rem]:col-span-1 lg:text-lg">
          {pageTitle}
        </div>
      )}

      {/* User controls — pinned top-right */}
      <div
        className={cn(
          "col-start-2 row-start-1 flex h-8 items-center border-l-2 border-[#1a1a1a]/10 lg:col-start-3",
          pageTitle
            ? "gap-2 justify-self-end pl-2 lg:row-span-2 lg:row-start-1 lg:pl-4"
            : "gap-4 pl-4",
        )}
      >
        <SearchButton />
        <ThemeToggleButton />
        <UserButton
          appearance={{
            variables: {
              colorText: "#1a1a1a",
              colorTextSecondary: "#888",
              colorBackground: "#f0f0e8",
            },
            elements: {
              avatarBox: "w-8 h-8 rounded-none border-2 border-[#1a1a1a]",
              userButtonPopoverCard:
                "bg-[#f0f0e8] border-2 border-[#1a1a1a] rounded-none shadow-[8px_8px_0px_0px_var(--shadow-color)]",
              userButtonPopoverActionButton: "!text-[#1a1a1a] hover:!bg-[#e8e8e0] rounded-none",
              userButtonPopoverActionButtonText:
                "!text-[#1a1a1a] hover:!text-[#1a1a1a] font-mono font-bold",
              userButtonPopoverActionButtonIcon: "!text-[#1a1a1a] hover:!text-[#1a1a1a]",
              userButtonPopoverFooter: "hidden",
            },
          }}
        >
          <UserButton.MenuItems>
            <UserButton.Link
              label="Agents"
              labelIcon={<Bot className="size-4" />}
              href="/account"
            />
          </UserButton.MenuItems>
        </UserButton>
      </div>

      {children && (
        <div
          className={cn(
            "col-span-full flex min-w-0 items-center gap-2 sm:gap-3 [&>*]:shrink-0",
            pageTitle
              ? "mt-1 justify-between min-[30rem]:col-span-1 min-[30rem]:col-start-2 min-[30rem]:row-start-2 min-[30rem]:mt-0 lg:row-span-2 lg:row-start-1 lg:pr-3"
              : "scrollbar-hidden overflow-x-auto pb-2 lg:col-span-1 lg:col-start-2 lg:row-start-1 lg:h-14 lg:px-4 lg:pb-0 lg:[&>*:first-child]:ml-auto",
          )}
        >
          {children}
        </div>
      )}
    </header>
  );
}
