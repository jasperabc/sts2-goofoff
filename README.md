<div align="center">

<img src="video-assets/00_banner_en.svg" alt="sts2-goofoff banner" width="920" />

<br />

<h3>Play your legitimate Steam copy of <em>Slay the Spire 2</em> inside any AI Coding Agent — disguised as a native <code>Build Trace</code> / <code>CI Monitor</code> dev panel</h3>

<p>
  <a href="README.md"><strong>English</strong></a> &nbsp;|&nbsp;
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Slay%20the%20Spire%202-v0.115.0%20EA-f97316?style=flat-square" alt="STS2 Version" />
  <img src="https://img.shields.io/badge/LLM%20Tokens-0%20Zero-22c55e?style=flat-square" alt="0 LLM Tokens" />
  <img src="https://img.shields.io/badge/Assets-0%20Copyrighted%20Files-38bdf8?style=flat-square" alt="Pure Converter" />
  <img src="https://img.shields.io/badge/Parity%20Audit-62%20Events%20%7C%2085%20Combats%20%7C%20314%20Relics-14b8a6?style=flat-square" alt="100% Parity Audit" />
  <img src="https://img.shields.io/badge/Agents-Antigravity%20%7C%20Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20DSH-a855f7?style=flat-square" alt="Multi-Agent" />
  <img src="https://img.shields.io/badge/License-MIT-eab308?style=flat-square" alt="MIT License" />
</p>

<p>
  <a href="#-preview">Preview</a> ·
  <a href="#-highlights">Highlights</a> ·
  <a href="#-multi-agent-support">Multi-Agent</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-keybindings">Keybindings</a> ·
  <a href="#-architecture">Architecture</a> ·
  <a href="#-credits--disclaimer">Disclaimer</a>
</p>

</div>

---

> **TL;DR**: While your AI coding agent runs tests or waits on CI, open **`Build Trace`** in your side pane — it renders as a syntax-highlighted TypeScript debugger & pipeline DAG viewer, while running **100% real *Slay the Spire 2* directly against your local Steam `sts2.dll`**. Hit **`Esc`** to snap instantly to a green CI/CD build log. **Zero LLM tokens.**

---

## 👀 Preview

<div align="center">
  <img src="video-assets/demo_showcase_en.gif" alt="sts2-goofoff Live English Demo (6 Characters A10, SVG Map, Live TypeScript Code Overlay, Pile Drawer, Esc Boss Key, Pure-ANSI TUI)" width="900" />
  <br />
  <sub>Live 6-chapter tour: <b>01</b> All 6 Characters (incl. Fool) &amp; A10 → <b>02</b> SVG Map Route Highlight → <b>03</b> Live TypeScript Code Overlay → <b>04</b> Play Card + Pile Drawer → <b>05</b> <code>Esc</code> 0.1s Green CI Boss Key → <b>06</b> Pure ANSI Terminal TUI</sub>
</div>

---

## ✨ Highlights

### 1. Pure-Converter Engine Bridge + Automatic Steam Update Sync
- **Zero Hardcoded Game Data, Zero Copyrighted Assets**: This repo ships zero game DLLs, sprites, audio, or copyrighted game text. `npm run setup` reads directly from your legitimate local Steam copy of *Slay the Spire 2* (`sts2.dll`) and extracts official EN/ZH localization locally from your `.pck`.
- **100% Live `sts2.dll` Parity**: Dynamically reflects **all 6 characters** (Ironclad, Silent, Regent, Necrobinder, Defect, **Fool** with Arrows), **4 game modes** (Standard / Daily / Dread / Blitz), **A0–A10 Ascension** (default A10 with Act 3 **Double Boss** `B1 → B2`), **16 custom modifiers**, Act 2/3 Ancients, Crystal Sphere 11×11 minigame, Fake Merchant, and the Act 3 `The Architect` epilogue. Verified via `npm run audit` (**62/62 events + 85/85 encounters**).
- **Zero-Friction Steam Auto-Sync**: Checks your local Steam `sts2.dll` & `.pck` fingerprint on startup (**0ms overhead** when unchanged) and silently re-syncs DLLs, localization tables, headless patches, and `Sts2Headless.dll` whenever Steam updates the game (set `STS2_AUTO_SYNC=0` to disable).

### 2. Dual-Layer Stealth Disguise (Code Overlay + Instant Boss Key)
- **Live TypeScript Code Cover (Default ON)**: Combat play logs and past history are masked by realistic, syntax-highlighted TypeScript files (`dag-runner.ts`, `trace-collector.ts`, `artifact-store.ts`) whose active breakpoint line steps forward on every card played. Press **`l`** (or click `log`) anytime to toggle real logs.
- **`Esc` 0.1s Boss Key**: Immediately replaces the entire pane with an all-green passing CI/CD pipeline log (`api-service@main`).
- **Customizable Disguise Name & Theme Sync**: Install as `Build Trace`, `CI Monitor`, `Log Stream`, `Profiler`, or any custom plugin name; automatically matches your host IDE's light/dark theme.

### 3. Always-On Combat Pile Viewer + Non-Occluding Hover RNG Preview
- **Live `queue` Bar Above Hand**: See your exact upcoming **draw pile order** (`▸` marks next draw, seamlessly continuing with `↻` **post-shuffle order** near the bottom of the deck). Click `[Draw / Discard / Exhaust]` or press **`p`** for the full hoverable pile drawer; auto-refreshes after every card played.
- **Combat Clarity**: Color-coded lethal HP bars (Poison / Doom / Full-Hand / Hover-Card lethal), incoming total attack vs. block pierce summary, rarity colors, `+` upgrade badges, Enchantment & Replay tags.
- **Right-Docked Deterministic RNG Hover Preview (Never Covers Hand or Options)**:

<details>
<summary><b>📋 Click to expand supported deterministic RNG hover previews</b></summary>

- **Combat**: Exact draw order, post-shuffle order, discard & exhaust piles, draw cards, **13+ random potions** (Attack/Skill/Power/Colorless, Cosmic Concoction, Snecko Oil with exact costs, Entropic Brew, Distilled Chaos, etc.).
- **Neow / Ancient / Shop Relics & Events**: **Neow's Bones** (exact 2 Neow relics + exact Curse + HoverTips), Lost Coffer, Kaleidoscope, Leafy Poultice, Phial Holster, Large/Small Capsule, Toy Box, Lead Paperweight, Scroll Boxes, Arcane Scroll, Hefty Tablet, Sea Glass, Orrery, Pandora's Box, Calling Bell, Alchemical Coffer, Cauldron, Glass Eye, Sand Castle, Beautiful Bracelet, and chained card transformations.
- **Universal `HoverTips`**: Automatically expands Curse cards (with localized `Unplayable` / `Ethereal` / `Eternal` keyword descriptions), generated cards, fixed potions, and Enchantments.

</details>

### 4. 3-Tier Deterministic Undo + Cross-Restart Auto-Resume
| Key | Button | Action | How It Works |
| :---: | :---: | :--- | :--- |
| **`u`** | `undo` | **Undo last card / action** | Warm-standby `.NET` worker + deterministic action replay |
| **`r`** | `retry` | **Restart current combat / room** | Instant room-entry checkpoint reload |
| **`b`** | `map↩` | **Rollback to map** | Safe cross-room rollback |
| — | **`reload`** | **Hot-reload engine mid-run** | Restarts `.NET` workers & resumes exact mid-room state (also auto-resumes across IDE restarts) |

### 5. Interactive SVG Topology Map
- Clean vertical DAG layout showing every floor edge clearly; distinct cyan `[+]` Rest Sites; hover any node to trace reachable upstream/downstream paths with DP counts for Elites / Rest Sites / Shops along the route; full A10 Act 3 Double Boss (`B1 → B2`) pathing.

---

## 🔌 Multi-Agent Support

| Mode | Supported Tools | LLM Tokens | Highlights | Command |
| :--- | :--- | :---: | :--- | :--- |
| **Native MCP App** | **Antigravity** | **0** | Side-pane native UI, host light/dark theme sync, stealth code cover, custom disguise name | `node scripts/install.mjs --target antigravity --name "Build Trace"` |
| **Terminal TUI** | **Claude Code / Codex / DSH / SSH** | **0** | Split-pane live RNG inspector, pure ANSI, zero browser required | `npm run tui` |
| **Standalone Webview** | **Cursor / VS Code Simple Browser / Windsurf / Browser** | **0** | Same UI bundle as MCP App, supports `?theme=light` / `?theme=dark` | `npm run web` |

---

## 🚀 Quick Start

### Requirements
- A legally purchased Steam copy of **Slay the Spire 2** installed locally (tested on `v0.115.0 Early Access`)
- **.NET 9 SDK** (`dotnet`)
- **Node.js 20+**

### 1. Clone & Setup (Auto-Detects Your Steam Library)

```bash
git clone https://github.com/waylean/sts2-goofoff.git
cd sts2-goofoff
npm install
npm run setup
```

> Using a custom Steam library path? Pass `npm run setup -- --game-dir "/path/to/Slay the Spire 2"` or set `STS2_GAME_DIR`.

### 2. Launch with Your Disguise of Choice

```bash
# Antigravity Native MCP App (customizable disguise name)
node scripts/install.mjs --target antigravity --name "Build Trace"
node scripts/install.mjs --target antigravity --name "CI Monitor" --id ci-monitor

# Claude Code / Codex / DSH Pure Terminal TUI
npm run tui
node tui/index.mjs --name "build-watch"

# Cursor / VS Code / Browser Webview
npm run web
node web/server.mjs --port=8765 --name="Profiler"
```

<details>
<summary><b>🛠️ Print MCP config snippets for Claude Code / Codex / Cursor</b></summary>

```bash
node scripts/install.mjs --target claude-code --name "CI Monitor"
node scripts/install.mjs --target codex --name "Log Stream"
node scripts/install.mjs --target cursor --name "Profiler"
```

</details>

---

## ⌨️ Keybindings

| Key | Action |
| :---: | :--- |
| `1` – `9` | Play card / choose option / enter map node / buy shop item |
| `e` / `Space` | End turn |
| `Tab` (TUI) / `t` (Web) | Cycle enemy target |
| `v` (TUI) | Simulate the highlighted hand card and inspect card damage and Lightning targets in hit order |
| `f` (TUI) | Preview Lightning targets if you end the turn now |
| `a` (TUI) | Inspect player and enemy effects, stacks and descriptions |
| `p` | Toggle live pile drawer (draw order / post-shuffle / discard / exhaust) |
| **`l`** | **Toggle Stealth TypeScript Code Overlay / Play Logs** |
| `u` / `r` / `b` | Undo last step / restart combat / rollback to map |
| `i` (TUI) | Inspect held relic effects and counters. ↑/↓ to select, i or Esc to close |
| `m` / `d` / `n` | Full SVG map / deck view / new run setup (6 chars, 4 modes, A0–A10) |
| **`Esc`** | **Instant Boss Key** (0.1s switch to passing CI/CD build log) |

---

## 🏗️ Architecture

<details>
<summary><b>Click to view system architecture diagram (0 LLM Tokens + Local Pure Converter)</b></summary>

<br />

![Architecture](video-assets/08_architecture.svg)

- **Engine (`engine/`)**: .NET 9 `Sts2Headless` loads a local copy of your Steam `sts2.dll` (with minimal headless VFX compatibility stubs patched locally by `DllPatcher`) and speaks JSONL over stdio.
- **Session (`shared/engine-session.mjs`)**: Shared across MCP App, Webview, and TUI — handles Steam fingerprint auto-sync, warm-standby `.NET` workers, 3-tier undo, and cross-restart checkpoint resume.
- **UI (`mcp-app/`, `web/`, `tui/`)**: Talks to the Session via MCP App `visibility: ["app"]` RPC or local HTTP/TTY — completely bypassing the LLM context (**0 tokens**).
- **Parity Audit (`npm run audit`)**: Dynamically enumerates every Event and Encounter from your local `sts2.dll` and verifies all 62 events + 85 encounters end-to-end.

</details>

---

## 📜 Credits & Disclaimer

- Released under the [MIT License](LICENSE).
- The headless Godot stub layer and initial simulator harness under `engine/src/` build upon [sts2-cli](https://github.com/wuhao21/sts2-cli) (MIT License).
- **Disclaimer**: This project is an independent, unofficial UI/accessibility bridge. **This repository contains ZERO game binaries (`sts2.dll`), textures, audio, `.pck` archives, or copyrighted game text from *Slay the Spire 2*.** You must own and install a legitimate Steam copy of *Slay the Spire 2* locally to build and run it.
