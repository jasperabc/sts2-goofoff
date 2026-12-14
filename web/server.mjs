#!/usr/bin/env node
/**
 * Standalone Browser & IDE Webview server for sts2-goofoff.
 * Works with Cursor / VS Code Simple Browser / DSH / any browser — zero Python needed.
 *
 * Usage:
 *   node web/server.mjs [--port=8765] [--name="Build Trace"] [--theme=dark|light] [--lang=zh|en] [--seed=...] [--open]
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HeadlessEngine } from "../shared/engine-session.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out.help = true;
      continue;
    }
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq > 0) {
      const k = a.slice(2, eq).replace(/-/g, "_");
      out[k] = a.slice(eq + 1);
    } else {
      const k = a.slice(2).replace(/-/g, "_");
      if (i + 1 < argv.length && !argv[i + 1].startsWith("--") && k !== "open") {
        out[k] = argv[++i];
      } else {
        out[k] = true;
      }
    }
  }
  return out;
}

const CLI = parseArgs(process.argv);
if (CLI.help) {
  console.log(`sts2-goofoff web — Standalone Browser & IDE Webview Server

Usage:
  node web/server.mjs [options]

Options:
  --port <num>           HTTP port (default: 8765; auto-increments if default port is busy)
  --host <addr>          Bind address (default: 127.0.0.1)
  --name <title>         Disguise title (default: "Build Trace")
  --theme <dark|light>   Initial theme (default: follow system)
  --lang <zh|en>         Force language (default: auto-detect system/saved pref)
  --seed <SEED>          Pre-fill custom run seed in setup screen
  --data-dir <path>      Custom save/prefs directory
  --engine-dir <path>    Custom engine directory
  --open                 Open default browser automatically on startup`);
  process.exit(0);
}

const EXPLICIT_PORT = CLI.port != null || process.env.PORT != null;
const BASE_PORT = Number(CLI.port || process.env.PORT || 8765);
if (!Number.isInteger(BASE_PORT) || BASE_PORT < 1 || BASE_PORT > 65535) {
  console.error(`[ERROR] Invalid port: ${CLI.port || process.env.PORT}`);
  process.exit(1);
}
const HOST = String(CLI.host || "127.0.0.1");
const NAME = String(CLI.name || process.env.STS2_DISGUISE_NAME || "Build Trace");
const PANIC_PIPELINE = String(CLI.panic_pipeline || "api-service@main");
const HTML_PATH = path.join(REPO_ROOT, "web/dist/index.html");
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function ensureWebBundle() {
  if (fs.existsSync(HTML_PATH)) return true;
  const buildScript = path.join(REPO_ROOT, "mcp-app/build.mjs");
  if (!fs.existsSync(buildScript)) return false;
  console.log(`[${NAME}] web/dist/index.html missing — building UI bundle...`);
  const res = spawnSync(process.execPath, [buildScript], { cwd: REPO_ROOT, stdio: "inherit" });
  return res.status === 0 && fs.existsSync(HTML_PATH);
}

function openBrowser(targetUrl) {
  try {
    if (process.platform === "darwin") {
      spawn("open", [targetUrl], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", targetUrl], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [targetUrl], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // ignore browser launch errors
  }
}

ensureWebBundle();

const engine = new HeadlessEngine({
  dataDir: CLI.data_dir,
  engineDir: CLI.engine_dir,
  lang: CLI.lang,
  disguise: { name: NAME, panicPipeline: PANIC_PIPELINE },
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${BASE_PORT}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    if (!fs.existsSync(HTML_PATH) && !ensureWebBundle()) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Web UI bundle not built yet. Run: npm run setup");
      return;
    }
    let html = fs.readFileSync(HTML_PATH, "utf8");
    const theme = url.searchParams.get("theme") || (typeof CLI.theme === "string" ? CLI.theme : "");
    const seed = url.searchParams.get("seed") || (typeof CLI.seed === "string" ? CLI.seed : "");
    const inject = `<script>window.__GOOFOFF_CONFIG__=${JSON.stringify({
      name: NAME,
      transport: "http",
      theme,
      seed,
      panicPipeline: PANIC_PIPELINE,
    })};</script>`;
    html = html.replace("</head>", `${inject}</head>`);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(html);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/cmd") {
    const chunks = [];
    let total = 0;
    let aborted = false;
    try {
      for await (const chunk of req) {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          aborted = true;
          res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ type: "error", message: "Request body too large" }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      }
    } catch {
      return;
    }
    if (aborted) return;

    const body = Buffer.concat(chunks).toString("utf8");
    let payload;
    try {
      payload = JSON.parse(body || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ type: "error", message: "Invalid JSON payload" }));
      return;
    }

    try {
      const out = await engine.handleCommand(payload);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(out || {}));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ type: "error", message: err?.message || String(err) }));
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, name: NAME, lang: engine.lang }));
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  engine.shutdown();
  try {
    server.closeAllConnections?.();
  } catch {
    // ignore
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function listenWithFallback(port, retriesLeft) {
  const onListening = () => {
    server.removeListener("error", onErr);
    const actualPort = server.address()?.port ?? port;
    const listenUrl = `http://${HOST}:${actualPort}`;
    console.log(`[${NAME}] Webview server listening at ${listenUrl}`);
    console.log(`  • Tip: open in browser or IDE Simple Browser (?theme=light / ?theme=dark / ?seed=...)`);
    if (CLI.open) openBrowser(listenUrl);
  };
  const onErr = (err) => {
    server.removeListener("listening", onListening);
    if (err.code === "EADDRINUSE" && !EXPLICIT_PORT && retriesLeft > 0) {
      listenWithFallback(port + 1, retriesLeft - 1);
      return;
    }
    console.error(`[${NAME}] Failed to bind http://${HOST}:${port}: ${err.message}`);
    if (err.code === "EADDRINUSE") {
      console.error(`  • Try another port: node web/server.mjs --port=${port + 1}`);
    }
    engine.shutdown();
    process.exit(1);
  };
  server.once("error", onErr);
  server.once("listening", onListening);
  server.listen(port, HOST);
}

listenWithFallback(BASE_PORT, 20);
