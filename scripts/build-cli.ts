// Builds the lawn CLI into standalone binaries under dist/cli:
//   bun scripts/build-cli.ts          all release platforms
//   bun scripts/build-cli.ts local    just this machine's platform
// Each binary is gzipped, and SHA256SUMS lists the archives so the installer
// (public/install.sh) can verify what it downloads.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { version } from "../cli/package.json";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "dist/cli");
const targets = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
const localPlatform = `${process.platform}-${process.arch}`;

const local = process.argv[2] === "local";
const platforms = local ? [localPlatform] : targets;
if (local && !targets.includes(localPlatform)) {
  throw new Error(`No CLI build for ${localPlatform}. Supported: ${targets.join(", ")}.`);
}

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

const checksums = platforms.map((platform) => {
  // Bun embeds the executable's name, so every platform builds to `lawn` in
  // its own temporary directory.
  const directory = join(output, platform);
  const binary = join(directory, "lawn");
  // Baseline x64 builds run on older CPUs too.
  const target = platform.endsWith("-x64") ? `${platform}-baseline` : platform;
  execFileSync(
    "bun",
    [
      "build",
      "--compile",
      // The CLI runs inside other people's projects. It must never pick up
      // their .env or bunfig.toml.
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      `--target=bun-${target}`,
      "--define",
      `LAWN_BUILD_VERSION=${JSON.stringify(version)}`,
      "cli/src/index.ts",
      "--outfile",
      binary,
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (platform === localPlatform) execFileSync(binary, ["--version"], { stdio: "inherit" });

  const file = `lawn-${platform}.gz`;
  const archive = gzipSync(readFileSync(binary));
  writeFileSync(join(output, file), archive);
  rmSync(directory, { recursive: true });
  return `${createHash("sha256").update(archive).digest("hex")}  ${file}`;
});

writeFileSync(join(output, "SHA256SUMS"), `${checksums.join("\n")}\n`);
console.log(`Built lawn ${version} for ${platforms.join(", ")} in dist/cli`);
