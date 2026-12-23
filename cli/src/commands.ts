import { parseArgs } from "node:util";
import { message, serviceOrigin } from "./client";

const flags = {
  team: { type: "string", help: "Team slug, name or id. Needed when you belong to several." },
  parent: {
    type: "string",
    help: 'Parent folder id. For update-folder, "root" moves it to the top.',
  },
  folder: {
    type: "string",
    help: 'Folder to upload into: a path like "Campaigns/Spring", an id or a URL.',
  },
  to: { type: "string", help: "Destination folder id." },
  sort: { type: "string", help: "last-uploaded (default) or alphabetical." },
  limit: { type: "string", help: "Page size, 1 to 100. Default 50." },
  cursor: { type: "string", help: "nextCursor from the previous page." },
  unresolved: { type: "boolean", help: "Only comments that are not resolved yet." },
  at: { type: "string", help: "Timestamp for the comment: seconds, or a timecode like 1:23." },
  "reply-to": { type: "string", help: "Comment id to reply to." },
  reopen: { type: "boolean", help: "Mark the comment unresolved again." },
  title: { type: "string", help: "Video title." },
  name: { type: "string", help: "Folder name." },
  description: { type: "string", help: "Description text." },
  status: { type: "string", help: "Review status: review, rework or done." },
  visibility: { type: "string", help: "public (watchable by link) or private." },
  "expires-days": { type: "string", help: "Days until the share link expires. Default: never." },
  password: { type: "string", help: "Require this password to open the share link." },
  "allow-download": { type: "boolean", help: "Let share link viewers download the original." },
  "version-only": { type: "boolean", help: "Delete just this version, not the whole video." },
  resume: { type: "string", help: "Video id of an interrupted upload to continue." },
  output: { type: "string", short: "o", help: "Exact output path. Never overwrites." },
  dir: { type: "string", help: "Directory to download into. Default: current directory." },
  "read-only": { type: "boolean", help: "Ask for a connection that cannot change anything." },
  yes: {
    type: "boolean",
    help: "Confirms a permanent deletion. Pass it only after the user explicitly said yes.",
  },
} as const;

type Flag = keyof typeof flags;
type CommandInfo = { args: string; flags: readonly Flag[]; help: string };

const commands = {
  login: {
    args: "",
    flags: ["read-only"],
    help: "Connect this machine. Prints an approval URL on stderr: send it to the user and keep the process running until they approve.",
  },
  logout: { args: "", flags: [], help: "Revoke this connection and forget it on this machine." },
  whoami: {
    args: "",
    flags: [],
    help: "Check the connection: who you act as, access level, teams.",
  },
  teams: { args: "", flags: [], help: "List your teams." },
  folders: {
    args: "",
    flags: ["team", "parent"],
    help: "List a team's top-level folders, or a folder's subfolders with --parent.",
  },
  videos: {
    args: "<folder>",
    flags: ["sort", "limit", "cursor"],
    help: "List the videos in a folder.",
  },
  search: { args: "<query>", flags: ["team"], help: "Search folders and videos by title." },
  video: { args: "<video>", flags: [], help: "Show one video: status, links and versions." },
  comments: {
    args: "<video>",
    flags: ["unresolved"],
    help: "Read the timestamped feedback on a video.",
  },
  comment: {
    args: "<video> <text>",
    flags: ["at", "reply-to"],
    help: "Post a comment at a timestamp, or reply to one.",
  },
  resolve: { args: "<comment>", flags: ["reopen"], help: "Mark a comment resolved." },
  update: {
    args: "<video>",
    flags: ["title", "description", "status", "visibility"],
    help: "Change a video's title, description, review status or visibility.",
  },
  move: { args: "<video>...", flags: ["to"], help: "Move videos into another folder." },
  shares: { args: "<video>", flags: [], help: "List a video's share links." },
  share: {
    args: "<video>",
    flags: ["expires-days", "password", "allow-download"],
    help: "Create a share link.",
  },
  download: {
    args: "<video>",
    flags: ["output", "dir"],
    help: "Save a video's original file. Returns the absolute path.",
  },
  upload: {
    args: "<file>...",
    flags: ["folder", "team", "title", "description", "resume"],
    help: "Upload videos into a folder, named by path or id. Large files upload in parts and can be resumed.",
  },
  version: {
    args: "<video> <file>",
    flags: [],
    help: "Upload a file as a new version of an existing video.",
  },
  retry: {
    args: "<video>",
    flags: [],
    help: "Start processing again for an uploaded video, without uploading it again.",
  },
  mkdir: {
    args: "<name>",
    flags: ["team", "parent", "description"],
    help: "Create a folder.",
  },
  "update-folder": {
    args: "<folder>",
    flags: ["name", "description", "parent"],
    help: "Rename a folder, change its description or move it.",
  },
  delete: {
    args: "<video>...",
    flags: ["version-only", "yes"],
    help: "Permanently delete videos with all their versions. Needs --yes.",
  },
  "delete-comment": {
    args: "<comment>",
    flags: ["yes"],
    help: "Permanently delete a comment and its replies. Needs --yes.",
  },
  unshare: {
    args: "<link>",
    flags: ["yes"],
    help: "Permanently revoke a share link. Needs --yes.",
  },
  rmdir: {
    args: "<folder>",
    flags: ["yes"],
    help: "Permanently delete a folder and everything in it. Needs --yes.",
  },
  skill: { args: "", flags: [], help: "Print the agent guide as Markdown." },
  "self-update": {
    args: "",
    flags: [],
    help: "Replace this binary with the latest production release.",
  },
} satisfies Record<string, CommandInfo>;

const table: Record<string, CommandInfo> = commands;

export const isCommand = (value: string) => Object.hasOwn(table, value);

const examples = `Example: upload a cut to a folder by its path
  lawn upload ./cut.mp4 --folder "Campaigns/Spring launch"

Example: answer the feedback on a cut and ship the next version
  lawn search "spring launch"
  lawn comments <video> --unresolved
  lawn version <video> ./spring-launch-v2.mp4
  lawn comment <new-video> "Fixed the logo timing" --at 0:42
  lawn update <new-video> --status review`;

function resources() {
  try {
    const origin = serviceOrigin();
    return `Guide: ${origin}/skill.md`;
  } catch (error) {
    return message(error);
  }
}

export function help(name?: string) {
  const guide = `Commands print JSON on stdout and errors on stderr. Ids come from earlier output; lawn URLs work too.
Deleting is permanent: get an explicit yes from the user first, then pass --yes.
Use --team <slug> when you belong to several teams.

Agent guide: lawn skill · ${resources()}
Help: lawn <command> --help · Version: lawn --version`;

  if (!name) {
    const list = Object.entries(table)
      .map(([key, info]) => `  ${key.padEnd(15)} ${info.help}`)
      .join("\n");
    return `lawn: video review from the terminal\n\nRun lawn login once, then lawn whoami.\n\n${list}\n\n${examples}\n\n${guide}`;
  }

  // Own entries only, so a name like "constructor" is just an unknown command.
  const info = isCommand(name) ? table[name] : undefined;
  if (!info) return help();
  const options = info.flags.map((key) => {
    const flag = flags[key];
    const short = "short" in flag ? `-${flag.short}, ` : "";
    return `  ${short}--${key}${flag.type === "string" ? " <value>" : ""}  ${flag.help}`;
  });
  return [`lawn ${name} ${info.args}`.trim(), info.help, options.join("\n"), guide]
    .filter(Boolean)
    .join("\n\n");
}

const positionalCounts: Record<string, { min: number; max: number }> = {
  comment: { min: 2, max: 2 },
  version: { min: 2, max: 2 },
  move: { min: 1, max: 100 },
  delete: { min: 1, max: 100 },
  upload: { min: 1, max: 100 },
};

export function parse(name: string, args: string[]) {
  const info = table[name];
  if (!info) throw new Error("Unknown command. Run lawn --help.");

  const { positionals, values } = parseArgs({ args, options: flags, allowPositionals: true });
  const allowed: readonly string[] = info.flags;
  for (const [key, value] of Object.entries(values)) {
    if (!allowed.includes(key)) throw new Error(`Unexpected --${key}. See lawn ${name} --help.`);
    // An empty description is how one is cleared. Nothing else may be empty.
    if (value === "" && key !== "description") throw new Error(`Missing value for --${key}.`);
  }

  const expected = info.args.split(" ").filter(Boolean).length;
  const count = positionalCounts[name] ?? { min: expected, max: expected };
  if (positionals.length < count.min || positionals.length > count.max) {
    throw new Error(`Usage: lawn ${name} ${info.args}`.trim() + `. See lawn ${name} --help.`);
  }
  return { positionals, values };
}

export function integer(value: string | undefined, flag: string) {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`--${flag} takes a whole number.`);
  return parsed;
}
