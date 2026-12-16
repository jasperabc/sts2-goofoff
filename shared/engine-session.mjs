/**
 * Shared HeadlessEngine session manager for sts2-goofoff.
 * Powers Antigravity MCP App, Standalone Web/IDE Webview, and Pure Terminal TUI
 * with Warm Standby .NET worker pooling and deterministic 3-tier undo.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { findDotnet, ensureGameSynced } from "../scripts/detect-sts2.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_PREFS = {
  character: "Ironclad",
  gameMode: "Standard",
  isCustom: false,
  modifiers: [],
  ascension: 10,
  mapMode: "full",
};

export function resolveEnginePaths(explicitEngineDir = null) {
  const engineBase =
    explicitEngineDir ||
    process.env.STS2_ENGINE_DIR ||
    process.env.SPIRE_ENGINE_DIR ||
    path.join(REPO_ROOT, "engine");
  const engineDll =
    process.env.STS2_HEADLESS_DLL ||
    path.join(engineBase, "src/Sts2Headless/bin/Release/net9.0/Sts2Headless.dll");
  const engineLib = process.env.STS2_LIB || path.join(engineBase, "lib");
  return { engineBase, engineDll, engineLib };
}

class EngineWorker {
  constructor({ engineBase, engineDll, engineLib }, preview = false) {
    this.preview = preview;
    this.engineBase = engineBase;
    this.engineDll = engineDll;
    this.engineLib = engineLib;
    this.proc = null;
    this.logs = [];
    this.noise = [];
    this._waiters = [];
    this.readyPromise = this._spawn();
  }

  _env() {
    const dotnetBin = findDotnet();
    const dotnetDir = path.dirname(dotnetBin);
    const hasDir = dotnetDir && dotnetDir !== "." && fs.existsSync(dotnetDir);
    return {
      ...process.env,
      ...(hasDir
        ? {
            DOTNET_ROOT: process.env.DOTNET_ROOT || dotnetDir,
            PATH: `${dotnetDir}${path.delimiter}${process.env.PATH || ""}`,
          }
        : {}),
      STS2_LIB: this.engineLib,
      STS2_PREVIEW_WORKER: this.preview ? "1" : "0",
      STS2_GAME_DIR: this.engineLib,
      DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    };
  }

  _readNextJson(timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const idx = this._waiters.indexOf(entry);
        if (idx >= 0) this._waiters.splice(idx, 1);
        reject(new Error("Engine response timeout"));
      }, timeoutMs);
      this._waiters.push(entry);
    });
  }

  _failWaiters(err) {
    while (this._waiters.length) {
      const w = this._waiters.shift();
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  async _spawn() {
    if (!fs.existsSync(this.engineDll)) {
      throw new Error(
        `Engine binary not found: ${this.engineDll}\nRun 'npm run setup' first to build against your local Steam Slay the Spire 2.`
      );
    }
    const dotnetBin = findDotnet();
    const proc = spawn(dotnetBin, [this.engineDll], {
      cwd: this.engineBase,
      env: this._env(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;

    const home = os.homedir();
    const stderrRl = readline.createInterface({ input: proc.stderr });
    stderrRl.on("line", (line) => {
      const s = line.trim().replaceAll(home, "~");
      if (!s) return;
      this.logs.push(s);
      if (this.logs.length > 2000) this.logs.splice(0, 500);
    });

    const stdoutRl = readline.createInterface({ input: proc.stdout });
    stdoutRl.on("line", (line) => {
      const text = line.trim();
      if (!text) return;
      if (text.startsWith("{")) {
        try {
          const obj = JSON.parse(text);
          if (this._waiters.length) {
            const w = this._waiters.shift();
            clearTimeout(w.timer);
            w.resolve(obj);
          }
          return;
        } catch {
          // ignore non-json line
        }
      }
      this.noise.push(text);
    });

    proc.on("exit", (code, signal) => {
      if (this.proc === proc) {
        this.proc = null;
        this._failWaiters(new Error(`Engine exited (code=${code}, signal=${signal})`));
      }
    });
    proc.on("error", (err) => {
      if (this.proc === proc) {
        this.proc = null;
        this._failWaiters(err);
      }
    });

    await this._readNextJson(25000); // {"type":"ready"}
    return this;
  }

  isAlive() {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  async send(payload) {
    await this.readyPromise;
    if (!this.isAlive()) throw new Error("Engine worker not alive");
    const p = this._readNextJson(25000);
    this.proc.stdin.write(JSON.stringify(payload) + "\n");
    return await p;
  }

  kill() {
    const proc = this.proc;
    this.proc = null;
    this._failWaiters(new Error("Engine worker killed"));
    if (proc && !proc.killed) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }
}

function isGenericPosixLocale(loc) {
  if (!loc) return true;
  const base = loc.split(".")[0].toLowerCase();
  return base === "c" || base === "posix";
}

function detectMacSystemLang() {
  if (process.platform !== "darwin") return "";
  try {
    const out = execFileSync("defaults", ["read", "-g", "AppleLanguages"], {
      encoding: "utf8",
      timeout: 500,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const m = out.match(/"([^"]+)"/);
    return (m ? m[1] : "").toLowerCase();
  } catch {
    return "";
  }
}

function resolveDefaultLang(explicit, savedLang) {
  const raw = (explicit || process.env.STS2_LANG || savedLang || "").toLowerCase();
  if (raw.startsWith("en")) return "en";
  if (raw.startsWith("zh")) return "zh";
  const envLocale = (process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "").trim();
  if (envLocale && !isGenericPosixLocale(envLocale)) {
    return envLocale.toLowerCase().startsWith("zh") ? "zh" : "en";
  }
  const macLang = detectMacSystemLang();
  if (macLang) return macLang.startsWith("zh") ? "zh" : "en";
  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
    return intlLocale.startsWith("zh") ? "zh" : "en";
  } catch {
    return "en";
  }
}

export class HeadlessEngine {
  constructor(options = {}) {
    this.paths = resolveEnginePaths(options.engineDir);
    this.dataDir = options.dataDir || path.join(os.homedir(), ".sts2-goofoff");
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.prefsPath = path.join(this.dataDir, "prefs.json");
    this.checkpointPath = path.join(this.dataDir, "checkpoint.json");
    const savedPrefs = this.loadPrefs();
    this.lang = resolveDefaultLang(options.lang, savedPrefs?.lang);
    this.disguise = {
      name: options.disguise?.name || "Build Trace",
      subtitle: options.disguise?.subtitle || "pipeline inspector",
      panicPipeline: options.disguise?.panicPipeline || "api-service@main",
    };

    this.active = null;
    this.standby = null;
    this.catalog = null;
    this.logs = [];
    this.lastState = null;
    this.meta = null;
    this._autoSyncChecked = false;
    this._resumeAttempted = false;
    this._dllMtimeMs = 0;
    this.syncNotice = null;

    this.roomCheckpoint = null;
    this.enterAction = null;
    this.actionLog = [];
    this.fallbackCheckpoint = null;

    this._queue = Promise.resolve();
  }

  loadPrefs() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.prefsPath, "utf8"));
      const rawLang = typeof parsed.lang === "string" ? parsed.lang.toLowerCase() : "";
      const lang = rawLang === "zh" || rawLang === "en" ? rawLang : undefined;
      return {
        character: typeof parsed.character === "string" ? parsed.character : DEFAULT_PREFS.character,
        gameMode: typeof parsed.gameMode === "string" ? parsed.gameMode : DEFAULT_PREFS.gameMode,
        isCustom: Boolean(parsed.isCustom),
        modifiers: Array.isArray(parsed.modifiers) ? parsed.modifiers : [],
        ascension: Number.isInteger(parsed.ascension)
          ? Math.max(0, Math.min(20, parsed.ascension))
          : DEFAULT_PREFS.ascension,
        mapMode: parsed.mapMode === "local" ? "local" : "full",
        ...(lang ? { lang } : {}),
      };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  savePrefs(patch) {
    const next = { ...this.loadPrefs(), ...patch };
    next.ascension = Math.max(0, Math.min(20, Number(next.ascension ?? 10)));
    next.mapMode = next.mapMode === "local" ? "local" : "full";
    next.isCustom = Boolean(next.isCustom);
    next.modifiers = Array.isArray(next.modifiers) ? next.modifiers : [];
    if (next.lang !== "zh" && next.lang !== "en") delete next.lang;
    try {
      fs.writeFileSync(this.prefsPath, JSON.stringify(next, null, 2), "utf8");
    } catch {
      // ignore write failure
    }
    return next;
  }

  _enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  _warmStandby() {
    const nowFp = this._getDllFingerprint();
    if (this.standby && this.standby.isAlive()) {
      if (!this.standby._dllFp || this.standby._dllFp === nowFp) return;
      this.standby.kill();
      this.standby = null;
    }
    try {
      const w = new EngineWorker(this.paths);
      w._dllFp = nowFp;
      w.readyPromise
        .then(() => {
          if (!this.catalog && w.isAlive()) {
            w.send({ cmd: "get_catalog", lang: this.lang })
              .then((c) => {
                if (c?.type === "catalog") this.catalog = c;
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
      this.standby = w;
    } catch {
      // ignore
    }
  }

  _runAutoSyncIfNeeded(force = false) {
    if (this._autoSyncChecked && !force) return null;
    this._autoSyncChecked = true;
    try {
      const res = ensureGameSynced(this.paths.engineBase, { repoRoot: REPO_ROOT, force });
      if (res.status === "synced") {
        this.syncNotice = {
          level: "ok",
          text:
            res.reason === "steam_updated"
              ? "检测到 Steam 游戏本体更新，已自动同步最新数据、翻译表与引擎补丁。"
              : "已自动完成本地 Steam 游戏数据与引擎同步。",
        };
      } else if (res.status === "stale") {
        this.syncNotice = {
          level: "warn",
          text: "检测到 Steam 游戏本体已更新（已禁用自动同步），请运行 npm run setup 同步最新版本。",
        };
      } else if (res.status === "failed") {
        this.syncNotice = {
          level: "warn",
          text: `检测到 Steam 游戏本体更新，自动同步失败（可能为大版本接口变更），请手动运行 npm run setup：${res.error || ""}`,
        };
      }
      return res;
    } catch (err) {
      this.syncNotice = {
        level: "warn",
        text: `检查 Steam 游戏更新失败：${err?.message || err}`,
      };
      return { status: "failed", error: err?.message || String(err) };
    }
  }

  _getDllFingerprint() {
    const binDir = path.dirname(this.paths.engineDll);
    const files = [
      this.paths.engineDll,
      path.join(binDir, "GodotSharp.dll"),
      path.join(this.paths.engineLib, "sts2.dll"),
    ];
    return files
      .map((f) => {
        try { return Math.floor(fs.statSync(f).mtimeMs); } catch { return 0; }
      })
      .join(":");
  }

  _isDllUpdated() {
    if (!this._dllMtimeMs) return false;
    const nowFp = this._getDllFingerprint();
    return Boolean(nowFp) && nowFp !== this._dllMtimeMs;
  }

  async _ensureActive() {
    this._runAutoSyncIfNeeded(false);
    const nowFp = this._getDllFingerprint();
    if (this.active && this.active.isAlive()) {
      await this.active.readyPromise;
      return this.active;
    }
    if (this.standby) {
      const w = this.standby;
      this.standby = null;
      if (w._dllFp && nowFp && w._dllFp !== nowFp) {
        // Discard stale pre-update standby worker (prevents BadImageFormatException after Steam/DLL rebuild)
        w.kill();
      } else {
        await w.readyPromise;
        if (w.isAlive()) {
          this.active = w;
          this._dllMtimeMs = w._dllFp || nowFp;
          this._warmStandby();
          return this.active;
        }
      }
    }
    this._dllMtimeMs = nowFp;
    this.active = new EngineWorker(this.paths);
    this.active._dllFp = nowFp;
    await this.active.readyPromise;
    this._warmStandby();
    return this.active;
  }

  async _hardRestartWorkers() {
    const oldActive = this.active;
    const oldStandby = this.standby;
    this.active = null;
    this.standby = null;
    if (oldActive) {
      if (oldActive.logs.length) this.logs = oldActive.logs.slice(-300);
      oldActive.kill();
    }
    if (oldStandby) oldStandby.kill();
    this.catalog = null;
    this._autoSyncChecked = false;
    return await this._ensureActive();
  }

  async _reloadEngine() {
    // Preserve active run state before killing workers (exact mid-room replay if available,
    // otherwise live checkpoint or last saved checkpoint on disk).
    const hadMidRoom = Boolean(this.roomCheckpoint && this.enterAction);
    const savedRoomCp = this.roomCheckpoint;
    const savedEnter = this.enterAction;
    const savedLog = [...this.actionLog];
    let savedCp = this.fallbackCheckpoint || this.roomCheckpoint || null;

    if (!hadMidRoom && this.lastState && this.lastState.decision !== "game_over" && this.active?.isAlive()) {
      try {
        const freshCp = await this._captureCheckpoint(this.active);
        if (freshCp) savedCp = freshCp;
      } catch {
        // fall back to cached/disk checkpoint
      }
    }
    if (!savedCp && fs.existsSync(this.checkpointPath)) {
      try {
        const raw = fs.readFileSync(this.checkpointPath, "utf8");
        if (raw && raw.length >= 20) savedCp = raw;
      } catch {
        // ignore
      }
    }

    const w = await this._hardRestartWorkers();
    try {
      const cat = await w.send({ cmd: "get_catalog", lang: this.lang });
      if (cat?.type === "catalog") this.catalog = cat;
    } catch {
      // ignore
    }

    let state = null;
    if (hadMidRoom && savedRoomCp && savedEnter) {
      const actions = [savedEnter, ...savedLog];
      const replayed = await w.send({
        cmd: "replay_actions",
        json: savedRoomCp,
        actions,
        lang: this.lang,
      });
      if (replayed && replayed.type === "decision" && replayed.decision) {
        state = replayed;
        this.roomCheckpoint = savedRoomCp;
        this.enterAction = savedEnter;
        this.actionLog = savedLog;
        this.fallbackCheckpoint = savedCp || savedRoomCp;
      }
    }
    if (!state && savedCp) {
      const loaded = await w.send({ cmd: "load_save", json: savedCp, lang: this.lang });
      if (loaded && loaded.type === "decision" && loaded.decision && loaded.decision !== "game_over") {
        state = loaded;
        this.roomCheckpoint = savedCp;
        this.fallbackCheckpoint = savedCp;
        this.enterAction = null;
        this.actionLog = [];
      }
    }

    if (state) {
      const prefs = this.loadPrefs();
      this.lastState = state;
      this.meta = this.meta || {
        character: state.player?.character || prefs.character || "Ironclad",
        gameMode: state.context?.game_mode ?? prefs.gameMode ?? "Standard",
        isCustom: prefs.isCustom,
        modifiers: prefs.modifiers || [],
        ascension: state.context?.ascension ?? prefs.ascension ?? 10,
      };
    }

    return {
      type: "reload_ok",
      resumed: Boolean(state),
      state: state ? this._attachMeta(state) : null,
      meta: this.meta,
      catalog: this.catalog,
      sync_notice: this.syncNotice,
    };
  }

  async _swapFreshWorker() {
    const old = this.active;
    this.active = null;
    if (old) {
      if (old.logs.length) this.logs = old.logs.slice(-300);
      old.kill();
    }
    return await this._ensureActive();
  }

  _attachMeta(state) {
    if (!state || typeof state !== "object") return state;
    return {
      ...state,
      _meta: {
        ...(this.meta || {}),
        undo_depth: this.actionLog.length,
        can_undo: this.actionLog.length > 0 && Boolean(this.roomCheckpoint && this.enterAction),
        can_retry: Boolean(this.roomCheckpoint && this.enterAction),
        can_back_map: Boolean(this.roomCheckpoint || this.fallbackCheckpoint),
      },
    };
  }

  async _captureCheckpoint(worker) {
    const res = await worker.send({
      cmd: "write_continue_save",
      path: this.checkpointPath,
    });
    if (res?.success) {
      try {
        return fs.readFileSync(this.checkpointPath, "utf8");
      } catch {
        return null;
      }
    }
    return null;
  }

  _clearUndoHistory() {
    this.roomCheckpoint = null;
    this.enterAction = null;
    this.actionLog = [];
    this.fallbackCheckpoint = null;
  }

  _removeDiskCheckpoint() {
    try {
      if (fs.existsSync(this.checkpointPath)) fs.unlinkSync(this.checkpointPath);
    } catch {
      // ignore
    }
  }

  async _tryResumeFromDisk(worker) {
    if (this._resumeAttempted || this.lastState) return;
    this._resumeAttempted = true;
    if (!fs.existsSync(this.checkpointPath)) return;
    let raw = "";
    try {
      raw = fs.readFileSync(this.checkpointPath, "utf8");
    } catch {
      return;
    }
    if (!raw || raw.length < 20) return;
    try {
      const state = await worker.send({ cmd: "load_save", json: raw, lang: this.lang });
      if (state && state.type === "decision" && state.decision && state.decision !== "game_over") {
        const prefs = this.loadPrefs();
        this.lastState = state;
        this.roomCheckpoint = raw;
        this.fallbackCheckpoint = raw;
        this.meta = {
          character: state.player?.character || prefs.character || "Ironclad",
          gameMode: state.context?.game_mode ?? prefs.gameMode ?? "Standard",
          isCustom: prefs.isCustom,
          modifiers: prefs.modifiers || [],
          ascension: state.context?.ascension ?? prefs.ascension ?? 10,
        };
        if (!this.syncNotice) {
          const act = state.context?.act ?? "?";
          const floor = state.context?.floor ?? "?";
          this.syncNotice = { level: "ok", text: `已自动读取上次存档续关 · Act ${act} F${floor}` };
        }
        return;
      }
      // Finished or invalid checkpoint — clean up so next boot doesn't retry it
      if (state?.decision === "game_over") this._removeDiskCheckpoint();
    } catch (err) {
      this.logs.push(`[WARN] Auto-resume from checkpoint skipped: ${err?.message || err}`);
    }
  }

  async _previewTargets({ action, args }) {
    const state = this.lastState;
    if (state?.decision !== "combat_play" || !this.roomCheckpoint || !this.enterAction)
      return { type: "error", message: "No combat checkpoint" };
    // A preview consumes a whole action. Never use the active or undo worker.
    const worker = new EngineWorker(this.paths, true);
    try {
      const copy = await worker.send({
        cmd: "replay_actions", json: this.roomCheckpoint,
        actions: [this.enterAction, ...this.actionLog], lang: this.lang,
      });
      if (copy.type === "error") return copy;
      const fields = ["decision", "round", "energy", "hand", "enemies", "orbs",
        "player_powers", "draw_pile_count", "discard_pile_count", "target_rng"];
      if (!state.target_rng || fields.some(k => JSON.stringify(state[k]) !== JSON.stringify(copy[k])))
        return { type: "error", message: "Combat replay mismatch" };
      return await worker.send({ cmd: "preview_action", action, args });
    } catch (err) {
      return { type: "error", message: err.message };
    } finally {
      worker.kill();
    }
  }

  async handleCommand(payload) {
    return this._enqueue(async () => {
      const cmd = payload?.cmd;
      if (cmd === "preview_targets") return this._previewTargets(payload);

      if (cmd === "get_init") {
        try {
          if (this.active && this._isDllUpdated()) {
            await this._reloadEngine();
          }
          const w = await this._ensureActive();
          if (!this.catalog) {
            const cat = await w.send({ cmd: "get_catalog", lang: this.lang });
            if (cat?.type === "catalog") this.catalog = cat;
          }
          if (!this.lastState) {
            await this._tryResumeFromDisk(w);
          }
          const logs = (w.logs.length ? w.logs : this.logs).slice(-200);
          return {
            type: "init",
            disguise: this.disguise,
            state: this.lastState ? this._attachMeta(this.lastState) : null,
            meta: this.meta,
            sync_notice: this.syncNotice,
            catalog: this.catalog,
            prefs: this.loadPrefs(),
            logs,
          };
        } catch (err) {
          return {
            type: "error",
            disguise: this.disguise,
            message: err.message,
            prefs: this.loadPrefs(),
            logs: this.logs.slice(-200),
          };
        }
      }

      if (cmd === "reload") {
        try {
          return await this._reloadEngine();
        } catch (err) {
          return { type: "error", message: `热重启引擎失败: ${err?.message || err}` };
        }
      }

      if (cmd === "set_lang") {
        const nextLang = String(payload.lang || "").toLowerCase().startsWith("en") ? "en" : "zh";
        this.lang = nextLang;
        this.savePrefs({ lang: nextLang });
        try {
          return await this._reloadEngine();
        } catch (err) {
          return { type: "error", message: `切换语言失败: ${err?.message || err}` };
        }
      }

      if (cmd === "get_catalog") {
        const w = await this._ensureActive();
        const cat = await w.send({ cmd: "get_catalog", lang: payload.lang || this.lang });
        if (cat?.type === "catalog") this.catalog = cat;
        return cat;
      }

      if (cmd === "get_logs") {
        const logs = this.active?.logs?.length ? this.active.logs : this.logs;
        return { type: "logs", logs: logs.slice(-200) };
      }

      if (cmd === "set_prefs") {
        return { type: "prefs_ok", prefs: this.savePrefs(payload.prefs || {}) };
      }

      if (cmd === "reset") {
        await this._swapFreshWorker();
        this._clearUndoHistory();
        this._removeDiskCheckpoint();
        this.lastState = null;
        this.meta = null;
        return { type: "reset_ok" };
      }

      if (cmd === "checkpoint") {
        const w = await this._ensureActive();
        const saved = await this._captureCheckpoint(w);
        if (saved) {
          this.fallbackCheckpoint = saved;
          return { success: true, stored: true, size: saved.length };
        }
        return { success: false, stored: false, message: "checkpoint failed" };
      }

      if (cmd === "undo") {
        if (!this.roomCheckpoint || !this.enterAction) {
          return { type: "error", message: "当前没有可撤回的步骤" };
        }
        if (this.actionLog.length === 0) {
          return { type: "error", message: "已回到本房间最初状态（按 b 可退回地图）" };
        }
        const popped = this.actionLog.pop();
        const w = await this._swapFreshWorker();
        const state = await w.send({
          cmd: "replay_actions",
          json: this.roomCheckpoint,
          actions: [this.enterAction, ...this.actionLog],
          lang: this.lang,
        });
        if (state?.type === "error") {
          this.actionLog.push(popped);
          return state;
        }
        this.lastState = state;
        return this._attachMeta(state);
      }

      if (cmd === "restart_combat") {
        if (!this.roomCheckpoint || !this.enterAction) {
          return { type: "error", message: "还没有房间起点存档" };
        }
        this.actionLog = [];
        const w = await this._swapFreshWorker();
        const state = await w.send({
          cmd: "replay_actions",
          json: this.roomCheckpoint,
          actions: [this.enterAction],
          lang: this.lang,
        });
        if (state?.type === "error") return state;
        this.lastState = state;
        return this._attachMeta(state);
      }

      if (cmd === "rollback") {
        const cp = this.roomCheckpoint || this.fallbackCheckpoint;
        if (!cp) return { type: "error", message: "还没有存档点" };
        this.actionLog = [];
        this.enterAction = null;
        const w = await this._swapFreshWorker();
        const state = await w.send({ cmd: "load_save", json: cp, lang: this.lang });
        this.lastState = state;
        return this._attachMeta(state);
      }

      if (cmd === "start_run") {
        const prefs = this.loadPrefs();
        const character = payload.character || prefs.character || "Ironclad";
        const gameMode = payload.game_mode || prefs.gameMode || "Standard";
        const isCustom = payload.is_custom != null ? Boolean(payload.is_custom) : prefs.isCustom;
        const modifiers = Array.isArray(payload.modifiers) ? payload.modifiers : prefs.modifiers || [];
        const rawAsc = payload.ascension != null ? Number(payload.ascension) : prefs.ascension;
        const maxAsc = this.catalog?.max_ascension ?? 10;
        const clampedAsc = Math.max(0, Math.min(maxAsc, Number.isFinite(rawAsc) ? rawAsc : 10));

        this.savePrefs({ character, gameMode, isCustom, modifiers, ascension: clampedAsc });

        const w = await this._swapFreshWorker();
        this._clearUndoHistory();
        this._removeDiskCheckpoint();
        this._resumeAttempted = true;
        this.lastState = null;

        const state = await w.send({
          cmd: "start_run",
          character,
          game_mode: gameMode,
          is_custom: isCustom,
          modifiers,
          ascension: clampedAsc,
          seed: payload.seed || undefined,
          lang: payload.lang || this.lang,
        });

        this.meta = {
          character,
          gameMode: state?.context?.game_mode ?? gameMode,
          isCustom,
          modifiers,
          ascension: state?.context?.ascension ?? clampedAsc,
        };
        this.lastState = state;
        return this._attachMeta(state);
      }

      if (
        cmd === "get_map" ||
        cmd === "peek" ||
        cmd === "peek_potion" ||
        cmd === "peek_transform" ||
        cmd === "peek_hand_card" ||
        cmd === "peek_event_option" ||
        cmd === "peek_relics" ||
        cmd === "peek_shop_relic"
      ) {
        const w = await this._ensureActive();
        return await w.send(payload);
      }

      const w = await this._ensureActive();
      if (cmd === "action" && payload.action === "select_map_node") {
        const cp = await this._captureCheckpoint(w);
        if (cp) {
          this.roomCheckpoint = cp;
          this.enterAction = { action: "select_map_node", args: payload.args || {} };
          this.actionLog = [];
        }
      }

      const res = await w.send(payload);
      if (res && res.type !== "error") {
        if (cmd === "action" && payload.action !== "select_map_node") {
          if (res.decision === "map_select") {
            this.actionLog = [];
            this.enterAction = null;
            const mapCp = await this._captureCheckpoint(w);
            if (mapCp) this.fallbackCheckpoint = mapCp;
          } else if (res.decision === "game_over") {
            this._clearUndoHistory();
            this._removeDiskCheckpoint();
          } else if (this.roomCheckpoint && this.enterAction) {
            this.actionLog.push({ action: payload.action, args: payload.args || {} });
          }
        } else if (res.decision === "game_over") {
          this._clearUndoHistory();
          this._removeDiskCheckpoint();
        }
        this.lastState = res;
      }
      return this._attachMeta(res);
    });
  }

  shutdown() {
    if (this.active) this.active.kill();
    if (this.standby) this.standby.kill();
  }
}
