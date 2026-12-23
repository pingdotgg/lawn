import { spawnSync } from "node:child_process";
import { basename, dirname } from "node:path";
import skill from "../../public/skill.md" with { type: "text" };
import { version } from "../package.json";
import {
  CliError,
  type Json,
  login,
  logout,
  message,
  PRODUCTION_ORIGIN,
  readToken,
  request,
} from "./client";
import { help, integer, isCommand, parse } from "./commands";
import { describeFile, download, upload } from "./files";

declare const LAWN_BUILD_VERSION: string | undefined;
const buildVersion = typeof LAWN_BUILD_VERSION === "string" ? LAWN_BUILD_VERSION : version;

async function selfUpdate() {
  if (basename(process.execPath) !== "lawn") {
    throw new Error(
      `Run lawn self-update from an installed binary. Install with: curl -fsSL ${PRODUCTION_ORIGIN}/install.sh | sh`,
    );
  }
  // Executable code only ever comes from production, never from LAWN_URL.
  const installer = await fetch(`${PRODUCTION_ORIGIN}/install.sh`, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!installer.ok) throw new Error(`Installer unavailable (${installer.status}). Try later.`);
  const script = await installer.text();
  if (!script.startsWith("#!/bin/sh\n")) throw new Error("Unexpected installer. Nothing changed.");
  const result = spawnSync("sh", ["-s"], {
    input: script,
    stdio: ["pipe", 2, 2],
    // Latest release, from the official source, into the directory this binary
    // runs from. Nothing in the caller's environment may point it elsewhere.
    env: {
      ...process.env,
      LAWN_VERSION: "",
      LAWN_RELEASES_URL: "",
      LAWN_INSTALL_DIR: dirname(process.execPath),
    },
  });
  if (result.status !== 0) throw new Error("Update failed. Check the installer output.");
  return { installed: process.execPath, next: "lawn --version" };
}

// Deletions need the user's explicit yes. The server enforces it too.
function confirmed(yes: boolean | undefined) {
  if (yes) return true;
  throw new Error(
    "This is permanent. Ask the user for an explicit yes, then run it again with --yes.",
  );
}

async function run([name, ...args]: string[]) {
  if (name === "--version" || name === "-v") return { version: buildVersion };
  if (!name || name === "--help" || name === "-h") return help();
  if (name === "help") return help(args[0]);
  if (!isCommand(name)) throw new Error("Unknown command. Run lawn --help or lawn skill.");
  // Only before "--": after it, "--help" is the user's own text.
  const terminator = args.indexOf("--");
  const options = terminator === -1 ? args : args.slice(0, terminator);
  if (options.includes("--help") || options.includes("-h")) return help(name);

  const { positionals, values } = parse(name, args);
  const [first = "", second = ""] = positionals;

  switch (name) {
    case "skill":
      return skill.trimEnd();
    case "login":
      return login(values["read-only"] ?? false);
    case "self-update":
      return selfUpdate();
  }

  const token = await readToken();
  const send = (command: string, body: Record<string, unknown> = {}) =>
    request(command, body, token);

  switch (name) {
    case "logout":
      return logout(token);
    case "whoami":
    case "teams":
      return send(name);
    case "folders":
      return send(name, { team: values.team, parent: values.parent });
    case "videos":
      return send(name, {
        folder: first,
        sort: values.sort,
        limit: integer(values.limit, "limit"),
        cursor: values.cursor,
      });
    case "search":
      return send(name, { query: first, team: values.team });
    case "video":
    case "shares":
      return send(name, { video: first });
    case "comments":
      return send(name, { video: first, unresolved: values.unresolved });
    case "comment":
      return send(name, { video: first, text: second, at: values.at, replyTo: values["reply-to"] });
    case "resolve":
      return send(name, { comment: first, resolved: !values.reopen });
    case "update":
      return send(name, {
        video: first,
        title: values.title,
        description: values.description,
        status: values.status,
        visibility: values.visibility,
      });
    case "move":
      if (!values.to) throw new Error("Pass the destination with --to <folder>.");
      return send(name, { videos: positionals, folder: values.to });
    case "share":
      return send(name, {
        video: first,
        expiresInDays: integer(values["expires-days"], "expires-days"),
        password: values.password,
        allowDownload: values["allow-download"],
      });
    case "download":
      return download(token, first, { output: values.output, dir: values.dir });
    case "mkdir":
      return send(name, {
        name: first,
        team: values.team,
        parent: values.parent,
        description: values.description,
      });
    case "update-folder":
      return send(name, {
        folder: first,
        name: values.name,
        description: values.description,
        parent: values.parent,
      });
    case "delete":
      return send(name, {
        videos: positionals,
        versionOnly: values["version-only"],
        confirm: confirmed(values.yes),
      });
    case "delete-comment":
      return send(name, { comment: first, confirm: confirmed(values.yes) });
    case "unshare":
      return send(name, { link: first, confirm: confirmed(values.yes) });
    case "rmdir":
      return send(name, { folder: first, confirm: confirmed(values.yes) });
    case "version":
      return upload(token, second, { newVersionOf: first });
    case "retry":
      return send("upload-complete", { video: first });
    case "upload": {
      if (values.resume) {
        if (positionals.length !== 1) throw new Error("--resume continues one file at a time.");
        if (Object.keys(values).length > 1) {
          throw new Error("--resume keeps the video's folder and details. Pass no other options.");
        }
        return upload(token, first, { resume: values.resume });
      }
      const { folder } = values;
      if (!folder) throw new Error("Pass the destination with --folder <path or id>.");
      if (values.title && positionals.length > 1) {
        throw new Error("--title names one video. Upload files one at a time to title them.");
      }
      // Check every file before sending any, so a typo in the last path does
      // not surface after the first ones are already uploaded.
      for (const path of positionals) await describeFile(path);

      // One at a time: each file already uploads its parts in parallel.
      const uploaded: Json[] = [];
      let target: { folder: string; team?: string } = { folder, team: values.team };
      for (const path of positionals) {
        try {
          const details = { title: values.title, description: values.description };
          uploaded.push(
            await upload(token, path, target, details, (started) => {
              // The rest go to this same folder by id, even if its path changes
              // or this video is moved meanwhile.
              if (typeof started.folder === "string") target = { folder: started.folder };
            }),
          );
        } catch (error) {
          // Report what did finish, so nothing gets uploaded twice on a retry.
          throw new CliError(message(error), { uploaded, failed: path });
        }
      }
      return { uploaded };
    }
    default:
      throw new Error("Unknown command. Run lawn --help.");
  }
}

try {
  const result = await run(process.argv.slice(2));
  console.log(typeof result === "string" ? result : JSON.stringify(result));
} catch (error) {
  const details = error instanceof CliError ? error.details : {};
  console.error(JSON.stringify({ error: message(error), ...details }));
  process.exitCode = 1;
}
