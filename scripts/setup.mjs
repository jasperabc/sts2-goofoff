#!/usr/bin/env node
/**
 * One-command setup for sts2-goofoff:
 *   1. Auto-detects local Steam Slay the Spire 2 (or uses --game-dir / STS2_GAME_DIR)
 *   2. Copies required DLL references into gitignored engine/lib/
 *   3. Extracts eng/zhs localization tables from local SlayTheSpire2.pck
 *   4. Builds Sts2Headless (.NET 9 Release)
 *   5. Builds unified UI bundles for MCP App (mcp-app/ui/app.html) & Webview (web/dist/index.html)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  detectSts2,
  syncGameDlls,
  extractLocalizationFromPck,
  findDotnet,
  computeSteamFingerprint,
  writeSyncedFingerprint,
} from "./detect-sts2.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const ENGINE_ROOT = path.join(REPO_ROOT, "engine");

const args = process.argv.slice(2);
const skipExtract = args.includes("--skip-extract");
const skipUi = args.includes("--skip-ui");
let explicitGameDir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--game-dir" && i + 1 < args.length) {
    explicitGameDir = args[++i];
  } else if (args[i].startsWith("--game-dir=")) {
    explicitGameDir = args[i].slice("--game-dir=".length);
  }
}
let detectedSteam = null;

function run(cmd, cmdArgs, cwd, extraEnv = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${cmdArgs.join(" ")}`);
  }
}

console.log("=== sts2-goofoff setup ===");

if (!skipExtract) {
  const detected = detectSts2(explicitGameDir);
  detectedSteam = detected;
  if (!detected) {
    console.error("\n[ERROR] Could not locate your local Steam copy of Slay the Spire 2.");
    console.error("Please pass --game-dir \"/path/to/Slay the Spire 2\" or set STS2_GAME_DIR.");
    process.exit(1);
  }
  console.log(`[1/5] Detected STS2 DLL dir: ${detected.dllDir}`);
  const dlls = syncGameDlls(detected.dllDir, path.join(ENGINE_ROOT, "lib"));
  console.log(`      Synced ${dlls.length} DLL references into engine/lib/ (gitignored)`);

  if (detected.pckPath) {
    const count = extractLocalizationFromPck(detected.pckPath, ENGINE_ROOT);
    console.log(`[2/5] Extracted ${count} localization tables from ${path.basename(detected.pckPath)}`);
  } else {
    console.warn("[2/5] Warning: SlayTheSpire2.pck not found; continuing without refreshing localization.");
  }
} else {
  console.log("[1-2/5] Skipping DLL & PCK extraction (--skip-extract)");
}

// 3. Build GodotStubs, apply headless IL patch to local copy of sts2.dll, then build Sts2Headless
const dotnet = findDotnet();
const dotnetRoot = path.dirname(dotnet);
const dotnetEnv = fs.existsSync(dotnetRoot)
  ? { DOTNET_ROOT: dotnetRoot, PATH: `${dotnetRoot}${path.delimiter}${process.env.PATH || ""}` }
  : {};

console.log(`[3/5] Building GodotStubs & applying headless patch to local engine/lib/sts2.dll ...`);
run(
  dotnet,
  ["build", path.join("src", "GodotStubs", "GodotStubs.csproj"), "-c", "Release"],
  ENGINE_ROOT,
  dotnetEnv
);
if (!skipExtract) {
  run(
    dotnet,
    [
      "run",
      "--project",
      path.join("src", "DllPatcher", "DllPatcher.csproj"),
      "-c",
      "Release",
      "--",
      path.join(ENGINE_ROOT, "lib", "sts2.dll"),
    ],
    ENGINE_ROOT,
    dotnetEnv
  );
}

console.log(`[4/5] Building Sts2Headless with ${dotnet} ...`);
run(
  dotnet,
  ["build", path.join("src", "Sts2Headless", "Sts2Headless.csproj"), "-c", "Release"],
  ENGINE_ROOT,
  dotnetEnv
);

if (detectedSteam) {
  const fp = computeSteamFingerprint(detectedSteam);
  if (fp) writeSyncedFingerprint(ENGINE_ROOT, fp);
}

// 5. Build UI bundles (MCP App + standalone Web/IDE Webview)
if (!skipUi) {
  console.log("[5/5] Building UI bundles ...");
  run(process.execPath, [path.join(REPO_ROOT, "mcp-app", "build.mjs")], REPO_ROOT);
}

console.log("\nSetup complete! Next steps:");
console.log("  • Antigravity MCP plugin : node scripts/install.mjs --target antigravity --name \"Build Trace\"");
console.log("  • Terminal TUI (Claude Code / Codex / DSH): npm run tui");
console.log("  • Standalone Web / IDE Webview            : npm run web");
