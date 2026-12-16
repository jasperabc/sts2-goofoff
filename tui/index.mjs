#!/usr/bin/env node
/**
 * Universal Pure-Terminal TUI for sts2-goofoff.
 * Full feature parity with the Antigravity MCP App & Standalone Webview:
 *   - All decision screens (combat, map + WingedBoots, event, card_reward + alternatives + pending potions,
 *     card_select single/multi + transform peek, shop + Blitz + foul potion, rest_site + MiniatureTent,
 *     bundle_select, crystal_sphere, game_over)
 *   - Live split-pane RNG Inspector, Deck/Map/Pile/Potion overlays, Command bar (:/),
 *     Custom Seed, Live ZH/EN switch, 3-tier Undo, Hot Reload, and Instant Esc Boss Key.
 *
 * Usage:
 *   node tui/index.mjs [--name="build-watch"] [--seed=00002H9ZA7] [--character=Silent] [--ascension=10] [--lang=zh|en]
 *   node tui/index.mjs --snapshot --seed=S028   (prints one ANSI frame and exits)
 */
import readline from "node:readline";
import { HeadlessEngine } from "../shared/engine-session.mjs";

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
      if (i + 1 < argv.length && !argv[i + 1].startsWith("--") && k !== "snapshot") {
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
  console.log(`sts2-goofoff tui — Pure Terminal TUI (0 LLM tokens)

Usage:
  node tui/index.mjs [options]

Options:
  --name <title>         Disguise header title (default: "build-watch")
  --character <id>       Initial character (Ironclad/Silent/Regent/Necrobinder/Defect/Fool)
  --ascension <0-10>     Ascension level (default: saved pref or 10)
  --mode <Standard|...>  Game mode (default: saved pref or Standard)
  --seed <SEED>          Custom run seed (e.g. 00002H9ZA7)
  --lang <zh|en>         Force language (default: auto-detect system/saved pref)
  --data-dir <path>      Custom save/prefs directory
  --engine-dir <path>    Custom engine directory
  --snapshot             Render a single ANSI frame and exit`);
  process.exit(0);
}

const DISGUISE = String(CLI.name || process.env.STS2_DISGUISE_NAME || "build-watch");

function normalizeSeed(raw) {
  if (raw == null) return "";
  return String(raw).trim().replace(/\s+/g, "").toUpperCase().replace(/O/g, "0").replace(/I/g, "1");
}

/* ---------- ANSI helpers ---------- */
const mapColors = {
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  brightWhite: "\x1b[97m",
  brightCyan: "\x1b[96m",
  brightGreen: "\x1b[92m",
  brightYellow: "\x1b[93m",
  brightMagenta: "\x1b[95m",
  brightRed: "\x1b[91m",
};

// Use the terminal default foreground outside the map, including on light themes.
const A = {
  ...Object.fromEntries(Object.keys(mapColors).map(key => [key, ""])),
  rst: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  inv: "\x1b[7m",
  cls: "\x1b[2J\x1b[H",
};

const stripAnsi = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");
const stripRich = (s) =>
  String(s == null ? "" : s)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\[\/?[a-zA-Z0-9_=#]+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const engine = new HeadlessEngine({
  dataDir: CLI.data_dir,
  engineDir: CLI.engine_dir,
  lang: CLI.lang,
  disguise: { name: DISGUISE },
});

const isEn = () => engine.lang === "en";
const L = (zh, en) => (isEn() ? en : zh);

function splitTopPipe(str) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "|" && depth === 0) { parts.push(str.slice(start, i)); start = i + 1; }
  }
  parts.push(str.slice(start));
  return parts;
}

function fillVars(text, vars, ctx) {
  const clean = stripRich(text);
  const lower = {};
  if (vars) for (const [k, v] of Object.entries(vars)) lower[k.toLowerCase()] = v;
  const getVal = (k) => {
    if (!k) return undefined;
    if (vars && vars[k] != null) return vars[k];
    const lk = k.toLowerCase();
    if (lower[lk] != null) return lower[lk];
    const dot = k.indexOf(".");
    if (dot > 0) {
      const base = k.slice(0, dot);
      if (vars && vars[base] != null) return vars[base];
      const lb = base.toLowerCase();
      if (lower[lb] != null) return lower[lb];
    }
    return undefined;
  };
  const fmtPlain = (v) => (typeof v === "number" ? String(Math.trunc(v)) : String(v));
  const isTruthy = (v) => {
    if (v === undefined || v === null || v === false || v === "" || v === 0) return false;
    if (typeof v === "string" && (v === "0" || v.toLowerCase() === "false")) return false;
    return true;
  };
  const evalTpl = (s, depth = 0, scopeVal = undefined) => {
    if (depth > 8 || !s || !s.includes("{")) return s;
    let out = "", i = 0;
    while (i < s.length) {
      const open = s.indexOf("{", i);
      if (open < 0) { out += s.slice(i); break; }
      out += s.slice(i, open);
      let d = 1, j = open + 1;
      while (j < s.length && d > 0) { if (s[j] === "{") d++; else if (s[j] === "}") d--; j++; }
      if (d !== 0) { out += s.slice(open); break; }
      const inner = s.slice(open + 1, j - 1);
      const colon = inner.indexOf(":");
      const key = colon < 0 ? inner : inner.slice(0, colon);
      const fmt = colon < 0 ? "" : inner.slice(colon + 1);
      let val = key === "" ? scopeVal : getVal(key);
      if (key === "IfUpgraded") {
        const br = splitTopPipe(fmt.startsWith("show:") ? fmt.slice(5) : fmt);
        out += evalTpl(ctx?.upgraded ? (br[0] || "") : (br[1] || ""), depth + 1, Boolean(ctx?.upgraded));
      } else if (key === "InCombat") {
        const br = splitTopPipe(fmt.startsWith("show:") ? fmt.slice(5) : fmt);
        out += evalTpl(ctx?.inCombat ? (br[0] || "") : (br[1] || ""), depth + 1, Boolean(ctx?.inCombat));
      } else if (fmt.startsWith("show:")) {
        const br = splitTopPipe(fmt.slice(5));
        out += evalTpl(isTruthy(val) ? (br[0] || "") : (br[1] || ""), depth + 1, val);
      } else if (fmt.startsWith("plural:")) {
        const br = splitTopPipe(fmt.slice(7));
        const pick = Number(val) === 1 ? (br[0] || "") : (br[1] ?? br[0] ?? "");
        out += evalTpl(pick, depth + 1, val);
      } else if (fmt.startsWith("choose(")) {
        const m = fmt.match(/^choose\(([^)]*)\):(.*)$/s);
        if (m) {
          const keys = m[1].split("|");
          const br = splitTopPipe(m[2]);
          const vStr = val != null ? (typeof val === "number" ? String(Math.trunc(val)) : String(val)) : "";
          const idx = val != null ? keys.findIndex((k) => vStr.toLowerCase() === k.toLowerCase()) : -1;
          const pick = idx >= 0 ? (br[idx] || "") : (br[keys.length] ?? br[br.length - 1] ?? "");
          out += evalTpl(pick, depth + 1, val);
        } else out += val != null ? fmtPlain(val) : s.slice(open, j);
      } else if (fmt.startsWith("cond:")) {
        const br = splitTopPipe(fmt.slice(5));
        out += evalTpl(isTruthy(val) ? (br[0] || "") : (br[1] || ""), depth + 1, val);
      } else if (fmt.startsWith("energyIcons")) {
        const em = fmt.match(/energyIcons\((\d+)\)/);
        const cnt = val != null ? Math.trunc(Number(val)) : (em ? em[1] : null);
        out += isEn() ? (cnt != null ? `${cnt} Energy` : "Energy") : (cnt != null ? `${cnt}点能量` : "能量");
      } else if (fmt.startsWith("starIcons")) {
        const sm = fmt.match(/starIcons\((\d+)\)/);
        const cnt = val != null ? Math.trunc(Number(val)) : (sm ? sm[1] : null);
        out += cnt != null ? `${cnt}★` : "★";
      } else if (fmt.startsWith("percentLess")) {
        out += val != null ? String(Math.round((1 - Number(val)) * 100)) : s.slice(open, j);
      } else if (fmt.startsWith("percentMore")) {
        out += val != null ? String(Math.round((Number(val) - 1) * 100)) : s.slice(open, j);
      } else if (fmt.startsWith("abs")) {
        out += val != null ? String(Math.abs(Math.trunc(Number(val)))) : s.slice(open, j);
      } else if (fmt.startsWith("diff") || fmt.startsWith("inverseDiff")) {
        out += val != null ? fmtPlain(val) : s.slice(open, j);
      } else if (fmt && splitTopPipe(fmt).length > 1) {
        if (val === undefined) {
          if (key === "IsMultiplayer") val = false;
          else if (key === "OnPlayer") val = true;
          else if (key === "IsTargeting") val = Boolean(ctx?.inCombat);
        }
        const br = splitTopPipe(fmt);
        out += evalTpl(isTruthy(val) ? (br[0] || "") : (br[1] || ""), depth + 1, val);
      } else if (val != null) {
        out += fmtPlain(val);
      } else {
        out += s.slice(open, j);
      }
      i = j;
    }
    return out;
  };
  return evalTpl(clean).replace(/\s{2,}/g, " ").trim();
}

function charWidth(ch) {
  const cp = ch.codePointAt(0);
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6)
  ) {
    return 2;
  }
  return 1;
}

function displayWidth(str) {
  let w = 0;
  for (const ch of stripAnsi(str)) w += charWidth(ch);
  return w;
}

/** ANSI-safe display-width truncation so left pane never overflows into the right divider. */
function truncateAnsi(str, maxW) {
  if (maxW <= 0) return "";
  if (displayWidth(str) <= maxW) return str;
  const target = Math.max(1, maxW - 1);
  let out = "";
  let w = 0;
  let i = 0;
  let sawAnsi = false;
  while (i < str.length) {
    if (str[i] === "\x1b" && str[i + 1] === "[") {
      const m = str.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (m) {
        out += m[0];
        i += m[0].length;
        sawAnsi = true;
        continue;
      }
    }
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = charWidth(ch);
    if (w + cw > target) break;
    out += ch;
    w += cw;
    i += ch.length;
  }
  return out + "…" + (sawAnsi ? A.rst : "");
}

function fitWidth(str, width) {
  const cut = truncateAnsi(str, width);
  const cur = displayWidth(cut);
  if (cur >= width) return cut;
  return cut + " ".repeat(width - cur);
}

function wrapText(text, maxW) {
  const clean = String(text || "");
  if (maxW < 8) return [clean];
  const lines = [];
  for (const para of clean.split("\n")) {
    let cur = "";
    let w = 0;
    for (const ch of para) {
      const cw = charWidth(ch);
      if (w + cw > maxW) {
        lines.push(cur);
        cur = ch;
        w = cw;
      } else {
        cur += ch;
        w += cw;
      }
    }
    lines.push(cur);
  }
  return lines;
}

function rarityColor(rar, type) {
  if (type === "Curse" || rar === "Curse") return A.brightMagenta;
  if (type === "Status" || rar === "Status") return A.red;
  if (rar === "Rare") return A.brightYellow;
  if (rar === "Uncommon") return A.cyan;
  if (rar === "Ancient" || rar === "Event") return A.brightGreen;
  return A.brightWhite;
}

const KW_CN = {
  Unplayable: "不可用",
  Ethereal: "虚无",
  Eternal: "永恒",
  Exhaust: "消耗",
  Innate: "固有",
  Retain: "保留",
  Sly: "奇巧",
};
const KW_DESC_ZH = {
  Unplayable: "不能被打出。",
  Ethereal: "回合结束时若在手牌中，则被消耗。",
  Eternal: "不能从牌组中移除或变化。",
};
const KW_DESC_EN = {
  Unplayable: "Cannot be played.",
  Ethereal: "Exhausts at the end of turn if in hand.",
  Eternal: "Cannot be removed or transformed from your deck.",
};

function cardCost(c, explicitCost) {
  if (c?.costs_x) return isEn() ? "X" : "X费";
  const cost = explicitCost != null ? explicitCost : c?.cost;
  if ((c?.keywords || []).includes("Unplayable") || (cost != null && cost < 0)) return isEn() ? "Unplayable" : "不可用";
  return cost != null ? (isEn() ? `${cost}E` : `${cost}费`) : "";
}

function upgStr(c) {
  if (!c) return "";
  if (c.upgrade_level > 1) return `${A.brightGreen}+${c.upgrade_level}${A.rst}`;
  if (c.upgraded || c.upgrade_level === 1) return `${A.brightGreen}+${A.rst}`;
  return "";
}

function fmtCard(c, tgtIdx = 0, explicitCost = null) {
  const rc = rarityColor(c.rarity, c.type);
  let dmg = "";
  if (Array.isArray(c.damage_by_target) && c.damage_by_target.length) {
    const row = c.damage_by_target.find((r) => r.target_index === tgtIdx) || c.damage_by_target[0];
    if (row && row.damage != null) {
      const unit = isEn() ? " dmg" : "伤";
      dmg = row.repeat > 1 ? ` ${A.brightRed}${row.damage}×${row.repeat}${unit}${A.rst}` : ` ${A.brightRed}${row.damage}${unit}${A.rst}`;
    }
  } else if (c.stats?.damage != null) {
    dmg = ` ${A.dim}${c.stats.damage}${isEn() ? "d" : "伤"}${A.rst}`;
  } else if (c.stats?.block != null) {
    dmg = ` ${A.dim}${c.stats.block}${isEn() ? "b" : "挡"}${A.rst}`;
  }
  const tags = [];
  if (c.replay_count > 0) tags.push(`${A.brightCyan}[${isEn() ? "Replay" : "重放"}×${c.replay_count + 1}]${A.rst}`);
  if (c.enchantment) tags.push(`${A.yellow}[${c.enchantment}]${A.rst}`);
  if (c.affliction) tags.push(`${A.red}[${c.affliction}]${A.rst}`);
  const unplay = c.can_play === false ? A.dim : "";
  const costTxt = cardCost(c, explicitCost);
  return `${unplay}${rc}${c.name}${A.rst}${upgStr(c)}${costTxt ? ` ${A.dim}(${costTxt})${A.rst}` : ""}${dmg}${tags.length ? " " + tags.join("") : ""}`;
}

/* ---------- TUI State ---------- */
const T = {
  catalog: null,
  st: null,
  phase: "setup", // "setup" | "play"
  overlay: null,  // null | "deck" | "map" | "piles" | "potions" | "relics" | "inspect"
  overlayCursor: 0,
  overlayData: null,
  cursor: 0,
  targetIdx: 0,
  pendingSel: [], // multi-select indices for card_select
  sphereX: 0,
  sphereY: 0,
  shopItems: [],
  rewardItems: [],
  panic: false,
  statusMsg: "",
  statusIsErr: false,
  upgradeNotice: "",
  peekTitle: "RNG Inspector",
  peekLines: [],
  cfg: {
    character: CLI.character || "Ironclad",
    gameMode: CLI.mode || "Standard",
    ascension: CLI.ascension != null ? Number(CLI.ascension) : 10,
    seed: normalizeSeed(CLI.seed || ""),
  },
  charIdx: 0,
  busy: false,
  cmdMode: false,
  cmdBuf: "",
};

function setStatus(msg, isErr = false) {
  T.statusMsg = msg || "";
  T.statusIsErr = Boolean(isErr);
}

function getChars() {
  return T.catalog?.characters || [
    { id: "Ironclad", name: "铁甲战士", starting_hp: 80 },
    { id: "Silent", name: "静默猎手", starting_hp: 70 },
    { id: "Regent", name: "储君", starting_hp: 75 },
    { id: "Necrobinder", name: "亡灵契约师", starting_hp: 35 },
    { id: "Defect", name: "故障机器人", starting_hp: 75 },
    { id: "Fool", name: "愚者", starting_hp: 70 },
  ];
}

function getModes() {
  return T.catalog?.game_modes || [{ id: "Standard", title: L("标准", "Standard") }];
}

function findCharByToken(tok) {
  if (!tok) return null;
  const low = tok.toLowerCase();
  const alias = {
    ic: "ironclad", iron: "ironclad", 战士: "ironclad", 铁甲: "ironclad", 铁甲战士: "ironclad",
    sl: "silent", silent: "silent", 猎人: "silent", 猎手: "silent", 静默: "silent", 静默猎手: "silent",
    rg: "regent", regent: "regent", 储君: "regent",
    nb: "necrobinder", necro: "necrobinder", 骨妹: "necrobinder", 亡灵: "necrobinder", 亡灵契约师: "necrobinder",
    df: "defect", defect: "defect", 鸡煲: "defect", 机器人: "defect", 故障机器人: "defect",
    fl: "fool", fool: "fool", 愚者: "fool",
  };
  const norm = alias[low] || low;
  return getChars().find(
    (c) =>
      c.id.toLowerCase() === norm ||
      (c.name || "").toLowerCase() === norm ||
      (c.title || "").toLowerCase() === norm
  ) || null;
}

function clampTargetIdx(enemies) {
  if (!Array.isArray(enemies) || !enemies.length) { T.targetIdx = 0; return 0; }
  if (enemies[T.targetIdx] && enemies[T.targetIdx].hp > 0) return T.targetIdx;
  const firstAlive = enemies.findIndex((e) => e && e.hp > 0);
  T.targetIdx = firstAlive >= 0 ? firstAlive : 0;
  return T.targetIdx;
}

function buildShopItems(st) {
  const items = [];
  for (const c of st.cards || []) {
    items.push({ kind: "buy_card", index: c.index, cost: c.cost, stocked: c.is_stocked !== false, card: c, label: c.name, onSale: c.on_sale });
  }
  for (const r of st.relics || []) {
    items.push({ kind: "buy_relic", index: r.index, cost: r.cost, stocked: r.is_stocked !== false, relic: r, label: r.name });
  }
  for (const pt of st.potions || []) {
    items.push({ kind: "buy_potion", index: pt.index, cost: pt.cost, stocked: pt.is_stocked !== false, potion: pt, label: pt.name });
  }
  for (const b of st.blitz_entries || []) {
    items.push({ kind: "buy_blitz_entry", index: b.index, cost: b.cost, stocked: b.is_stocked !== false, blitz: b, label: b.title });
  }
  if (st.card_removal_cost != null) {
    items.push({
      kind: "remove_card",
      cost: st.card_removal_cost,
      stocked: st.card_removal_available !== false,
      label: L("移除一张牌", "Remove a Card"),
      desc: L("从牌组永久删除一张牌", "Permanently remove a card from your deck"),
    });
  }
  if (st.can_throw_foul_potion) {
    items.push({
      kind: "throw_foul_potion",
      cost: 0,
      stocked: true,
      label: L("投掷臭药水", "Throw Foul Potion"),
      desc: st.is_fake_merchant
        ? L("向假商人投掷臭药水开战，胜后获得全部剩余假遗物", "Throw at Fake Merchant to fight for all remaining relics")
        : L("向商人投掷臭药水，获得 100 金币", "Throw at Merchant to gain 100 Gold"),
    });
  }
  return items;
}

function buildRewardItems(st) {
  const items = [];
  (st.cards || []).forEach((c, i) => items.push({ kind: "card", index: i, card: c }));
  (st.alternatives || []).forEach((alt) => items.push({ kind: "alt", index: alt.index, option_id: alt.option_id, alt }));
  (st.pending_potions || []).forEach((pp) => items.push({ kind: "potion", index: pp.index, potion: pp }));
  return items;
}

function getCurrentListLen() {
  if (T.phase === "setup") return getChars().length;
  const st = T.st;
  if (!st) return 0;
  const d = st.decision;
  if (d === "event_choice" || d === "rest_site") return (st.options || []).length;
  if (d === "map_select") return (st.choices || st.next_nodes || []).length;
  if (d === "combat_play") return (st.hand || []).length;
  if (d === "card_reward") return T.rewardItems.length;
  if (d === "card_select") return (st.cards || []).length;
  if (d === "bundle_select") return (st.bundles || []).length;
  if (d === "shop") return T.shopItems.length;
  return 0;
}

/** Apply new engine state safely — NEVER wipes T.st on error! */
function applyState(res, okStatus = "") {
  if (!res) return false;
  if (res.type === "error") {
    setStatus(res.message || L("操作失败", "Action failed"), true);
    return false;
  }
  const prevDec = T.st?.decision;
  T.st = res;
  T.phase = "play";
  T.overlay = null;
  if (Array.isArray(res.upgraded_cards) && res.upgraded_cards.length) {
    const names = res.upgraded_cards.map((c) => `${c.name}${c.upgrade_level > 1 ? "+" + c.upgrade_level : "+"}`).join(" · ");
    T.upgradeNotice = `${L("卡牌升级", "Upgraded")} (${res.upgraded_cards.length}): ${names}`;
  } else {
    T.upgradeNotice = "";
  }
  if (res.decision === "shop") T.shopItems = buildShopItems(res);
  else T.shopItems = [];
  if (res.decision === "card_reward") T.rewardItems = buildRewardItems(res);
  else T.rewardItems = [];
  if (res.decision !== prevDec) {
    T.cursor = 0;
    T.pendingSel = [];
    if (res.decision === "crystal_sphere" && res.rows?.length) {
      T.sphereY = Math.min(T.sphereY, res.rows.length - 1);
      T.sphereX = Math.min(T.sphereX, (res.rows[0]?.length || 1) - 1);
    }
  } else {
    const len = getCurrentListLen();
    T.cursor = len > 0 ? Math.max(0, Math.min(T.cursor, len - 1)) : 0;
  }
  if (res.decision === "combat_play") clampTargetIdx(res.enemies || []);
  if (okStatus) setStatus(okStatus, false);
  else setStatus("", false);
  return true;
}

function formatPeekSections(sections, maxW) {
  const out = [];
  for (const sec of sections || []) {
    const prefix = sec.source === "info" ? L("附带详情", "Details") : L("RNG 预测", "RNG Peek");
    out.push(`${A.brightCyan}▸ ${prefix} · ${sec.label || ""}${A.rst}`);
    if (sec.kind === "relics" && sec.relics) {
      sec.relics.forEach((r, i) => {
        out.push(`  ${A.brightYellow}${i + 1}. ${r.name}${A.rst} ${A.dim}[${r.rarity || ""}]${A.rst}`);
        for (const l of wrapText(fillVars(r.description, r.vars), maxW - 4)) {
          out.push(`     ${A.dim}${l}${A.rst}`);
        }
      });
    } else if (sec.kind === "cards" && sec.cards) {
      const kwDesc = isEn() ? KW_DESC_EN : KW_DESC_ZH;
      for (const c of sec.cards) {
        const kws = (c.keywords || []).map((k) => (isEn() ? k : KW_CN[k] || k)).join("·");
        out.push(`  ${fmtCard(c)}${kws ? ` ${A.dim}[${kws}]${A.rst}` : ""}`);
        let desc = c.description ? fillVars(c.description, c.stats, { upgraded: c.upgraded }) : "";
        if (!desc && c.keywords?.length) {
          desc = c.keywords.map((k) => (kwDesc[k] ? `${isEn() ? k : KW_CN[k] || k}${isEn() ? ": " : "："}${kwDesc[k]}` : (isEn() ? k : KW_CN[k] || k))).join(" ");
        }
        if (desc) {
          for (const l of wrapText(desc, maxW - 4)) out.push(`     ${A.dim}${l}${A.rst}`);
        }
      }
    } else if (sec.kind === "transforms" && sec.pairs) {
      for (const p of sec.pairs) {
        out.push(`  ${fmtCard(p.src)} ${A.dim}⇒${A.rst} ${fmtCard(p.dst)}`);
      }
    } else if (sec.kind === "potions" && sec.potions) {
      for (const p of sec.potions) {
        out.push(`  ${A.brightMagenta}${p.name}${A.rst}`);
        if (p.description) {
          for (const l of wrapText(fillVars(p.description, p.vars), maxW - 4)) {
            out.push(`     ${A.dim}${l}${A.rst}`);
          }
        }
      }
    } else if (sec.kind === "tips" && sec.tips) {
      for (const t of sec.tips) {
        out.push(`  ${A.brightYellow}${t.title}${A.rst}`);
        for (const l of wrapText(fillVars(t.description, t.vars), maxW - 4)) {
          out.push(`     ${A.dim}${l}${A.rst}`);
        }
      }
    }
    out.push("");
  }
  return out;
}

function describeCardLines(c, rightW, inCombat = false, explicitCost = null) {
  const lines = [fmtCard(c, T.targetIdx, explicitCost)];
  const kwDesc = isEn() ? KW_DESC_EN : KW_DESC_ZH;
  const kws = (c.keywords || []).map((k) => (isEn() ? k : KW_CN[k] || k));
  if (kws.length) lines.push(`${A.dim}[${kws.join(" · ")}]${A.rst}`);
  let desc = c.description ? fillVars(c.description, c.stats, { upgraded: c.upgraded, inCombat }) : "";
  if (!desc && c.keywords?.length) {
    desc = c.keywords.map((k) => (kwDesc[k] ? `${isEn() ? k : KW_CN[k] || k}${isEn() ? ": " : "："}${kwDesc[k]}` : (isEn() ? k : KW_CN[k] || k))).join(" ");
  }
  if (desc) {
    for (const l of wrapText(desc, rightW)) lines.push(`${A.dim}${l}${A.rst}`);
  }
  return lines;
}

function powerDetails(st) {
  const items = [];
  function add(owner, powers) {
    for (const pw of powers || []) {
      const amount = pw.amount == null ? "" : " ×" + pw.amount;
      const desc = fillVars(pw.description || "", { ...pw.vars, Amount: pw.amount });
      items.push({ name: owner + " · " + pw.name + amount,
        detail: desc || L("暂无效果说明", "No description available") });
    }
  }
  add(L("我方", "Player"), st.player_powers);
  (st.enemies || []).forEach((e, i) => add("#" + (i + 1) + " " + e.name, e.powers));
  return items;
}

async function inspectCombat(key) {
  const st = T.st;
  T.overlay = "inspect";
  T.overlayCursor = 0;
  const panel = T.overlayData = { key, items: [], title: "", note: "" };
  if (key === "a") {
    panel.title = L("状态与能力", "Effects & Powers");
    panel.items = powerDetails(st);
    panel.note = L("双方均无状态", "No active effects");
    return;
  }
  const end = key === "f";
  const card = st.hand?.[T.cursor];
  panel.title = end ? L("结束回合 · 闪电球", "End turn · Lightning") : (card?.name || L("出牌", "Play"));
  if (!end && !card) { panel.note = L("没有选中手牌", "No card selected"); return; }
  panel.note = L("正在独立模拟…", "Simulating…");
  await draw();
  const result = await engine.handleCommand({
    cmd: "preview_targets", action: end ? "end_turn" : "play_card",
    args: end ? {} : { card_index: T.cursor, target_index: clampTargetIdx(st.enemies || []) },
  });
  if (result.type !== "target_preview") {
    panel.note = L("无法预测：", "Preview unavailable: ") + (result.message || "");
    return;
  }
  const sources = { lightning: L("闪电放电", "Lightning"), evoke: L("闪电激发", "Lightning evoke") };
  for (const hit of result.hits) {
    if (end && !sources[hit.source]) continue;
    const source = sources[hit.source] || (card?.id?.endsWith(hit.source) ? card.name : hit.source);
    const enemy = st.enemies[hit.index];
    const target = enemy ? "#" + (hit.index + 1) + " " + enemy.name : L("新增敌人", "New enemy");
    panel.items.push({ name: source + " → " + target,
      detail: enemy ? "HP " + enemy.hp + "/" + enemy.max_hp + " · " + L("当前格挡 ", "Current block ") + (enemy.block || 0) : target });
  }
  panel.note = result.decision === "card_select" ? L("后续需要选牌", "Further selection required")
    : end ? L("未触发闪电球", "No Lightning triggered") : L("未记录到卡牌或闪电球伤害", "No card or Lightning hits recorded");
}

async function refreshRightPeek(rightW) {
  const st = T.st;

  if (T.overlay === "inspect") {
    const item = T.overlayData.items[T.overlayCursor];
    T.peekTitle = item?.name || T.overlayData.title;
    T.peekLines = wrapText(item?.detail || T.overlayData.note, rightW);
    return;
  }

  if (T.overlay === "relics") {
    const relic = st?.player?.relics?.[T.overlayCursor];
    T.peekTitle = L("遗物详情", "Relic Details") + (relic ? " · " + relic.name : "");
    T.peekLines = [];
    if (!relic) return;
    if (relic.used_up) T.peekLines.push(L("已耗尽", "Used up"));
    if (relic.show_counter) T.peekLines.push(L("当前计数", "Counter") + ": " + relic.counter);
    const desc = fillVars(relic.description || "", relic.vars);
    T.peekLines.push(...wrapText(desc || L("暂无效果说明", "No description available"), rightW));
    return;
  }

  if (T.overlay === "potions") {
    const pts = st?.player?.potions || [];
    const pt = pts[T.overlayCursor];
    T.peekTitle = pt ? `${L("药水透视", "Potion Peek")} · ${pt.name}` : L("药水栏", "Potions");
    if (!pt) {
      T.peekLines = [`${A.dim}${L("当前没有药水", "No potions")}${A.rst}`];
      return;
    }
    const lines = [];
    if (pt.description) {
      for (const l of wrapText(fillVars(pt.description, pt.vars), rightW)) lines.push(`${A.dim}${l}${A.rst}`);
      lines.push("");
    }
    const r = await engine.handleCommand({ cmd: "peek_potion", potion_index: T.overlayCursor });
    if (r?.supported) {
      lines.push(`${A.brightCyan}▸ ${L("RNG 预测", "RNG Peek")} · ${r.label || ""}${A.rst}`);
      if (r.kind === "potions" && r.potions?.length) {
        lines.push("  " + r.potions.map((p) => `${A.brightMagenta}${p.name}${A.rst}`).join(" · "));
      } else if (r.kind === "snecko" && r.cards?.length) {
        for (const c of r.cards) {
          const nc = c.new_cost != null ? c.new_cost : c.cost;
          lines.push(`  ${rarityColor(c.rarity, c.type)}${c.name}${A.rst} ${A.brightYellow}(${nc}${isEn() ? "E" : "费"})${A.rst}`);
        }
      } else if (r.cards?.length) {
        for (const c of r.cards) lines.push(`  ${fmtCard(c)}`);
      }
      lines.push("");
    }
    lines.push(`${A.dim}${L("按 Enter/1-3 使用 · x 丢弃 · Esc 关闭", "Enter/1-3 Use · x Discard · Esc Close")}${A.rst}`);
    T.peekLines = lines;
    return;
  }

  if (T.overlay === "deck") {
    const cards = st?.player?.deck || [];
    const c = cards[T.overlayCursor];
    T.peekTitle = c ? `${L("卡牌详情", "Card Details")} · ${c.name}` : L("牌组详情", "Deck");
    T.peekLines = c ? describeCardLines(c, rightW, false) : [`${A.dim}${L("牌组为空", "Deck is empty")}${A.rst}`];
    return;
  }

  if (T.overlay === "piles" || T.overlay === "map") {
    T.peekTitle = L("操作提示", "Controls");
    T.peekLines = [
      `${A.dim}${L("↑/↓ 滚动查看 · Esc 或对应快捷键关闭", "↑/↓ Scroll · Esc or toggle key to close")}${A.rst}`,
      `${A.dim}${L("按 : 输入命令（如 seed/lang/new/p1）", "Press : for commands (seed/lang/new/p1)")}${A.rst}`,
    ];
    return;
  }

  if (!st || T.phase === "setup") {
    const chars = getChars();
    const ch = chars[T.charIdx] || chars[0];
    const ascInfo = (T.catalog?.ascensions || []).find((a) => a.level === T.cfg.ascension);
    T.peekTitle = `${ch?.name || ch?.title || ch?.id || "Catalog"} · A${T.cfg.ascension}`;
    const lines = [];
    if (ch?.relics?.length) {
      lines.push(`${A.brightYellow}${L("初始遗物", "Starting Relic")}: ${ch.relics.map((r) => r.name).join(" / ")}${A.rst}`);
      for (const r of ch.relics) {
        if (r.description) {
          for (const l of wrapText(fillVars(r.description, r.vars), rightW)) lines.push(`  ${A.dim}${l}${A.rst}`);
        }
      }
      lines.push("");
    }
    if (ascInfo) {
      lines.push(`${A.brightCyan}A${ascInfo.level} · ${stripRich(ascInfo.title || "")}${A.rst}`);
      for (const l of wrapText(stripRich(ascInfo.description || ""), rightW)) lines.push(`  ${A.dim}${l}${A.rst}`);
      lines.push("");
    }
    lines.push(`${A.dim}${L("g 切换模式 · -/+ 调进阶 · s 输入种子 · L 切换中/英", "g Mode · -/+ Ascension · s Set Seed · L Lang")}${A.rst}`);
    lines.push(`${A.dim}${L(": 打开命令栏 (例: new silent a10 00002H9ZA7)", ": Command bar (e.g. new silent a10 00002H9ZA7)")}${A.rst}`);
    lines.push(`${A.dim}${L("Esc 随时秒切工作编译日志界面", "Esc toggles passing CI build log in 0.1s")}${A.rst}`);
    T.peekLines = lines;
    return;
  }

  const dec = st.decision;
  if (dec === "event_choice" || dec === "rest_site") {
    const opts = st.options || [];
    const idx = Math.max(0, Math.min(T.cursor, opts.length - 1));
    const opt = opts[idx];
    T.peekTitle = `${L("选项", "Option")} #${idx + 1} · ${fillVars(opt?.title || opt?.label || "", opt?.vars)}`;
    if (dec === "event_choice" && opt) {
      const r = await engine.handleCommand({ cmd: "peek_event_option", option_index: opt.index != null ? opt.index : idx });
      if (r?.supported && r.sections?.length) {
        T.peekLines = formatPeekSections(r.sections, rightW);
        return;
      }
    }
    const desc = fillVars(opt?.description || L("该选项无随机分支", "Deterministic option"), opt?.vars);
    T.peekLines = wrapText(desc, rightW).map((l) => `${A.dim}${l}${A.rst}`);
    return;
  }

  if (dec === "map_select") {
    const choices = st.choices || st.next_nodes || [];
    const n = choices[Math.max(0, Math.min(T.cursor, choices.length - 1))];
    T.peekTitle = n ? `F${n.row} c${n.col} · ${n.type}` : L("地图透视", "Map Inspector");
    const lines = [];
    const boss = st.context?.boss?.name || st.context?.boss_name;
    const secondBoss = st.context?.second_boss?.name;
    if (boss) {
      lines.push(`${A.brightRed}${L("本层 Boss", "Act Boss")}: ${boss}${secondBoss ? ` + ${secondBoss}` : ""}${A.rst}`);
      lines.push("");
    }
    if (n && (n.type === "Treasure" || n.type === "Elite")) {
      const pr = await engine.handleCommand({ cmd: "peek_relics" });
      if (pr?.type === "peek_relics") {
        if (n.type === "Treasure") {
          const trs = Array.isArray(pr.treasure_relics) && pr.treasure_relics.length
            ? pr.treasure_relics
            : (pr.treasure_next ? [pr.treasure_next] : []);
          if (trs.length) {
            lines.push(`${A.brightCyan}▸ ${L("RNG 预测 · 宝箱必出遗物", "RNG Peek · Treasure Relic")}${A.rst}`);
            trs.forEach((r, i) => {
              lines.push(`  ${A.brightYellow}${i + 1}. ${r.name}${A.rst}`);
              if (r.description) {
                for (const l of wrapText(fillVars(r.description, r.vars), rightW - 4)) lines.push(`     ${A.dim}${l}${A.rst}`);
              }
            });
            lines.push("");
          }
        } else {
          const br = pr.by_rarity || {};
          const entries = [
            [L("普通", "Common"), br.Common],
            [L("罕见", "Uncommon"), br.Uncommon],
            [L("稀有", "Rare"), br.Rare],
          ].filter(([, r]) => r?.name);
          if (entries.length) {
            lines.push(`${A.brightCyan}▸ ${L("RNG 预测 · 精英遗物队首", "RNG Peek · Elite Relic Fronts")}${A.rst}`);
            for (const [tier, r] of entries) {
              lines.push(`  ${A.dim}[${tier}]${A.rst} ${A.brightYellow}${r.name}${A.rst}`);
            }
            lines.push("");
          } else if (pr.next_reward?.name) {
            lines.push(`${A.brightCyan}▸ ${L("下件遗物", "Next Relic")}: ${A.brightYellow}${pr.next_reward.name}${A.rst}`);
            lines.push("");
          }
        }
      }
    }
    if (n?.is_free_travel) {
      lines.push(`${A.brightCyan}▸ ${L("飞靴直飞节点（跨路线自由移动）", "Winged Boots free travel node")}${A.rst}`);
    }
    lines.push(`${A.dim}${L("按 m 查看完整本层地图 · d 查看牌组", "Press m for full Act map · d for deck")}${A.rst}`);
    T.peekLines = lines;
    return;
  }

  if (dec === "combat_play") {
    const hand = st.hand || [];
    const idx = Math.max(0, Math.min(T.cursor, hand.length - 1));
    const card = hand[idx];
    T.peekTitle = card ? `${L("手牌", "Card")} #${idx + 1} · ${card.name}` : L("战斗透视", "Combat Inspector");
    const lines = [];
    if (card) {
      lines.push(...describeCardLines(card, rightW, true));
      lines.push("");
      if (card.has_draw_peek) {
        const r = await engine.handleCommand({ cmd: "peek_hand_card", card_index: idx });
        if (r?.supported && r.sections?.length) lines.push(...formatPeekSections(r.sections, rightW));
      }
    }
    const piles = await engine.handleCommand({ cmd: "peek" });
    if (piles?.type === "peek") {
      lines.push(`${A.brightCyan}▸ ${L("抽牌堆顺序", "Draw Pile")} (${piles.draw_count}) · ${L("弃", "Dis")} ${piles.discard_count} · ${L("消", "Exh")} ${piles.exhaust_count}${A.rst}`);
      const names = (piles.draw || []).slice(0, 8).map((c, i) => `${i === 0 ? A.brightYellow + "▸" + A.rst : ""}${rarityColor(c.rarity, c.type)}${c.name}${A.rst}`);
      if (names.length) lines.push("  " + names.join(" · "));
      if (piles.next_shuffle?.length) {
        lines.push(`${A.dim}▸ ${L("洗牌后前 6 张:", "Next Shuffle:")}${A.rst}`);
        lines.push("  " + piles.next_shuffle.slice(0, 6).map((c) => `${A.dim}${c.name}${A.rst}`).join(" · "));
      }
    }
    T.peekLines = lines;
    return;
  }

  if (dec === "card_reward") {
    const it = T.rewardItems[Math.max(0, Math.min(T.cursor, T.rewardItems.length - 1))];
    if (it?.kind === "card") {
      T.peekTitle = `${L("奖励卡牌", "Reward Card")} · ${it.card.name}`;
      T.peekLines = describeCardLines(it.card, rightW, false);
    } else if (it?.kind === "alt") {
      T.peekTitle = `${L("遗物替代选项", "Relic Alternative")} · ${it.alt.title || it.option_id}`;
      T.peekLines = wrapText(fillVars(it.alt.description || L("点击执行该遗物提供的替代奖励", "Execute relic alternative reward"), it.alt.vars), rightW).map((l) => `${A.dim}${l}${A.rst}`);
    } else if (it?.kind === "potion") {
      T.peekTitle = `${L("掉落药水", "Dropped Potion")} · ${it.potion.name}`;
      T.peekLines = wrapText(fillVars(it.potion.description || "", it.potion.vars), rightW).map((l) => `${A.dim}${l}${A.rst}`);
    } else {
      T.peekTitle = L("选牌奖励", "Card Reward");
      T.peekLines = [`${A.dim}${L("1-3 选牌 · 0 跳过", "1-3 Pick · 0 Skip")}${A.rst}`];
    }
    return;
  }

  if (dec === "card_select") {
    const cards = st.cards || [];
    const c = cards[Math.max(0, Math.min(T.cursor, cards.length - 1))];
    T.peekTitle = c ? `${L("选牌预览", "Select Preview")} · ${c.name}` : L("选牌", "Card Select");
    const lines = c ? describeCardLines(c, rightW, false) : [];
    const isTransform = /transform|变化/i.test(`${st.prompt || ""} ${st.title || ""} ${st.reason || ""}`);
    if (c && isTransform) {
      const idxArg = String(c.index != null ? c.index : T.cursor);
      const tr = await engine.handleCommand({ cmd: "peek_transform", selected_indices: T.pendingSel || [] });
      if (tr?.type === "peek_transform") {
        const pred = (tr.selected && tr.selected[idxArg]) || (tr.next && tr.next[idxArg]);
        if (pred) {
          lines.push("");
          lines.push(`${A.brightCyan}▸ ${L("RNG 预测 · 变化结果", "RNG Peek · Transform Result")}${A.rst}`);
          lines.push(`  ${fmtCard(c)} ${A.dim}⇒${A.rst} ${fmtCard(pred)}`);
          if (pred.description) {
            for (const l of wrapText(fillVars(pred.description, pred.stats, { upgraded: pred.upgraded }), rightW - 2)) {
              lines.push(`  ${A.dim}${l}${A.rst}`);
            }
          }
        }
      }
    }
    T.peekLines = lines;
    return;
  }

  if (dec === "bundle_select") {
    const bundles = st.bundles || [];
    const b = bundles[Math.max(0, Math.min(T.cursor, bundles.length - 1))];
    T.peekTitle = `${L("卡包详情", "Bundle")} #${T.cursor + 1}`;
    const lines = [];
    for (const c of b?.cards || []) {
      lines.push(...describeCardLines(c, rightW, false));
      lines.push("");
    }
    T.peekLines = lines.length ? lines : [`${A.dim}${L("选择卡包", "Select a card bundle")}${A.rst}`];
    return;
  }

  if (dec === "shop") {
    const it = T.shopItems[Math.max(0, Math.min(T.cursor, T.shopItems.length - 1))];
    T.peekTitle = it ? `${L("商品详情", "Shop Item")} · ${it.label}` : L("商店", "Shop");
    if (!it) {
      T.peekLines = [`${A.dim}${L("按 0 离开商店", "Press 0 to leave shop")}${A.rst}`];
      return;
    }
    if (it.kind === "buy_card") {
      T.peekLines = describeCardLines(it.card, rightW, false, it.card.card_cost);
    } else if (it.kind === "buy_relic") {
      const lines = wrapText(fillVars(it.relic.description || "", it.relic.vars), rightW).map((l) => `${A.dim}${l}${A.rst}`);
      if (it.stocked) {
        const r = await engine.handleCommand({ cmd: "peek_shop_relic", relic_index: it.index });
        if (r?.supported && r.sections?.length) {
          lines.push("");
          lines.push(...formatPeekSections(r.sections, rightW));
        }
      }
      T.peekLines = lines;
    } else if (it.kind === "buy_potion") {
      T.peekLines = wrapText(fillVars(it.potion.description || "", it.potion.vars), rightW).map((l) => `${A.dim}${l}${A.rst}`);
    } else if (it.kind === "buy_blitz_entry") {
      T.peekLines = wrapText(stripRich(it.blitz.description || ""), rightW).map((l) => `${A.dim}${l}${A.rst}`);
    } else {
      T.peekLines = wrapText(it.desc || "", rightW).map((l) => `${A.dim}${l}${A.rst}`);
    }
    return;
  }

  if (dec === "crystal_sphere") {
    T.peekTitle = `${L("水晶球占卜", "Crystal Sphere")} (${T.sphereX},${T.sphereY})`;
    T.peekLines = [
      `${A.dim}${L("方向键 / hjkl 移动准星", "Arrows / hjkl to move cursor")}${A.rst}`,
      `${A.dim}${L("Enter / Space 占卜当前格子", "Enter / Space to divine cell")}${A.rst}`,
      `${A.dim}${L("t 切换大范围(3×3) / 小范围(1×1)", "t to toggle 3×3 / 1×1 tool")}${A.rst}`,
      "",
      `${A.dim}■=${L("未揭开", "Hidden")}  ·=${L("空", "Empty")}  R=${L("遗物", "Relic")}  C=${L("卡牌", "Card")}  P=${L("药水", "Potion")}  $=${L("金币", "Gold")}  !=${L("诅咒", "Curse")}${A.rst}`,
    ];
    return;
  }

  T.peekTitle = L("实时状态", "Live Inspector");
  T.peekLines = [
    `${A.dim}${L("u 撤回 · r 重打 · b 回图 · d 牌组 · m 地图 · p 牌堆 · o 药水", "u Undo · r Retry · b Map · d Deck · m Map · p Piles · o Potions")}${A.rst}`,
    `${A.dim}${L(": 命令栏 · R 热重启引擎 · L 切换语言 · Esc 老板键", ": Cmd bar · R Reload engine · L Lang · Esc Boss key")}${A.rst}`,
  ];
}

function renderBossKey() {
  return [
    `${A.cls}${A.bold}${A.brightYellow}✻${A.rst} ${A.bold}${DISGUISE}${A.rst} ${A.dim}· api-service@main · watching 184 files${A.rst}`,
    `${A.dim}${"─".repeat(78)}${A.rst}`,
    `  ${A.brightGreen}✓${A.rst} stage/typecheck   ${A.green}done${A.rst}   ${A.dim}0.94s · tsc --noEmit · 0 errors${A.rst}`,
    `  ${A.brightGreen}✓${A.rst} stage/bundle      ${A.green}done${A.rst}   ${A.dim}0.38s · dist/server.mjs 184.2 kB${A.rst}`,
    `  ${A.brightGreen}✓${A.rst} stage/unit-test   ${A.green}done${A.rst}   ${A.dim}1.82s · 48 passed · 0 skipped · 92.1% cov${A.rst}`,
    `  ${A.brightGreen}✓${A.rst} stage/lint        ${A.green}done${A.rst}   ${A.dim}0.31s · eslint 0 warnings${A.rst}`,
    "",
    `  ${A.dim}Waiting for file changes... (press Esc to toggle)${A.rst}`,
  ].join("\n");
}

function sliceWindow(total, cursor, maxVisible) {
  if (total <= maxVisible) return { start: 0, end: total };
  const half = Math.floor(maxVisible / 2);
  let start = Math.max(0, cursor - half);
  if (start + maxVisible > total) start = Math.max(0, total - maxVisible);
  return { start, end: Math.min(total, start + maxVisible) };
}

function renderOverlayLeft(leftW, maxRows) {
  const out = [];
  if (T.overlay === "inspect") {
    const { items, title, key, note } = T.overlayData;
    out.push(A.bold + title + A.rst + "  ↑/↓ · " + key + "/Esc");
    if (!items.length) return [...out, ...wrapText(note, leftW)];
    const win = sliceWindow(items.length, T.overlayCursor, Math.max(1, maxRows - 1));
    for (let i = win.start; i < win.end; i++)
      out.push((i === T.overlayCursor ? "▸ " : "  ") + (i + 1) + ". " + items[i].name);
    return out;
  }
  if (T.overlay === "relics") {
    const relics = T.st?.player?.relics || [];
    out.push(`${A.bold}${L("遗物", "Relics")} (${relics.length})${A.rst}  ${L("↑/↓ 选择 · i/Esc 关闭", "↑/↓ Select · i/Esc Close")}`);
    if (!relics.length) out.push(L("当前没有遗物", "No relics held"));
    const win = sliceWindow(relics.length, T.overlayCursor, Math.max(1, maxRows - 1));
    for (let i = win.start; i < win.end; i++) {
      const r = relics[i];
      const prefix = i === T.overlayCursor ? A.brightYellow + "▸ " : "  ";
      out.push(`${prefix}${i + 1}. ${r.name}${r.show_counter ? ` [${r.counter}]` : ""}${A.rst}`);
    }
    return out;
  }
  if (T.overlay === "deck") {
    const cards = T.st?.player?.deck || [];
    out.push(`${A.bold}${A.brightCyan}${L(`当前牌组 (${cards.length} 张)`, `Current Deck (${cards.length} cards)`)}${A.rst} ${A.dim}(${L("↑/↓ 查看详情 · d/Esc 关闭", "↑/↓ Inspect · d/Esc Close")})${A.rst}`);
    out.push("");
    const win = sliceWindow(cards.length, T.overlayCursor, Math.max(8, maxRows - 4));
    if (win.start > 0) out.push(`  ${A.dim}▲ +${win.start}${A.rst}`);
    for (let i = win.start; i < win.end; i++) {
      const sel = i === T.overlayCursor;
      out.push(`${sel ? A.brightYellow + "▸" + A.rst : " "} ${A.dim}${String(i + 1).padStart(2, " ")}.${A.rst} ${fmtCard(cards[i])}`);
    }
    if (win.end < cards.length) out.push(`  ${A.dim}▼ +${cards.length - win.end}${A.rst}`);
    return out;
  }

  if (T.overlay === "potions") {
    const pts = T.st?.player?.potions || [];
    out.push(`${A.bold}${A.brightMagenta}${L(`药水栏 (${pts.length}/${T.st?.player?.max_potions ?? 3})`, `Potions (${pts.length}/${T.st?.player?.max_potions ?? 3})`)}${A.rst} ${A.dim}(${L("Enter/1-3 使用 · x 丢弃 · Esc 关闭", "Enter/1-3 Use · x Discard · Esc Close")})${A.rst}`);
    out.push("");
    if (!pts.length) {
      out.push(`  ${A.dim}${L("当前没有持有药水", "No potions held")}${A.rst}`);
    } else {
      pts.forEach((pt, i) => {
        const sel = i === T.overlayCursor;
        out.push(`${sel ? A.brightYellow + "▸" + A.rst : " "} ${A.bold}[${i + 1}]${A.rst} ${A.brightMagenta}${pt.name}${A.rst}`);
      });
    }
    return out;
  }

  if (T.overlay === "piles") {
    const r = T.overlayData || {};
    function addPile(label, cards = [], count = cards.length) {
      out.push(A.bold + label + " (" + count + ")" + A.rst);
      if (!cards.length) out.push("  " + L("空", "Empty"));
      let line = "";
      for (const card of cards) {
        const name = card.name || card.id || "?";
        if (line && displayWidth(line + " · " + name) > leftW) {
          out.push(...wrapText(line, leftW));
          line = "";
        }
        line += (line ? " · " : "") + name;
      }
      if (line) out.push(...wrapText(line, leftW));
    }
    const draw = r.draw || [];
    out.push(L("抽牌堆", "Draw Pile") + " (" + (r.draw_count ?? draw.length) + ") ▸=" + L("下一张", "next"));
    for (let i = 0; i < draw.length; i += 2) {
      const pair = draw.slice(i, i + 2).map((c, k) => (i + k === 0 ? "▸" : "") + fmtCard(c));
      out.push(...(displayWidth(pair.join("   ")) <= leftW ? [pair.join("   ")] : pair));
    }
    T.discardRow = out.length;
    addPile(L("弃牌堆", "Discard"), r.discard || [], r.discard_count);
    if (r.exhaust?.length) addPile(L("消耗堆", "Exhaust"), r.exhaust, r.exhaust_count);
    if (r.next_shuffle?.length) addPile(L("洗牌后顺序预测", "Next Shuffle Order"), r.next_shuffle);

    const height = Math.max(1, maxRows - 1);
    T.pileMaxScroll = Math.max(0, out.length - height);
    T.overlayCursor = Math.min(T.overlayCursor, T.pileMaxScroll);
    const start = T.overlayCursor;
    const hint = L("↓↑ 滚动 · c 弃牌 · p/Esc 关闭", "↓↑ Scroll · c Discard · p/Esc Close");
    return [hint, ...out.slice(start, start + height)];

  }

  if (T.overlay === "map") {
    const m = T.overlayData || {};
    const nodes = (m.rows?.flat() ?? m.nodes ?? []).concat(
      [m.boss, m.second_boss].filter(n => n?.row != null && n.col != null)
    );
    const cur = m.current_coord;
    const bossName = m.boss?.name || T.st?.context?.boss?.name || "";
    const secondBoss = m.second_boss?.name || T.st?.context?.second_boss?.name || "";
    out.push(`${A.bold}${mapColors.brightCyan}${L("本层完整地图", "Full Act Map")}${A.rst}${bossName ? ` · Boss: ${mapColors.brightRed}${bossName}${secondBoss ? " + " + secondBoss : ""}${A.rst}` : ""} ${A.dim}(m/Esc)${A.rst}`);
    const SYM = { Monster: "M", Elite: "E", RestSite: "+", Shop: "$", Treasure: "T", Event: "?", Boss: "B", Ancient: "A" };
    const COL = { Monster: mapColors.white, Elite: mapColors.brightRed, RestSite: mapColors.brightCyan, Shop: mapColors.brightGreen, Treasure: mapColors.brightYellow, Event: mapColors.magenta, Boss: mapColors.brightRed, Ancient: mapColors.brightYellow };
    const byRow = new Map();
    for (const n of nodes) {
      if (!byRow.has(n.row)) byRow.set(n.row, []);
      byRow.get(n.row).push(n);
    }
    const rows = Array.from(byRow.keys()).sort((a, b) => b - a);
    const selSet = new Set((T.st?.choices || []).map((c) => `${c.col},${c.row}`));
    const columns = Array.from({ length: 7 }, (_, i) => ` C${i}`);
    out.push(`${A.dim}     ${columns.join(" ")}${A.rst}`);
    const lines = rows.map((r) => {
      const cells = Array(columns.length).fill("   ");
      for (const n of byRow.get(r)) {
        const key = `${n.col},${n.row}`;
        const sym = SYM[n.type] || ".";
        const col = COL[n.type] || mapColors.white;
        if (cur && cur.row === n.row && cur.col === n.col) cells[n.col] = ` ${A.inv}${mapColors.brightYellow}${sym}${A.rst} `;
        else if (selSet.has(key)) cells[n.col] = `${A.bold}${mapColors.brightGreen}[${sym}]${A.rst}`;
        else cells[n.col] = ` ${col}${sym}${A.rst} `;
      }
      return `F${String(r).padStart(2, "0")}  ${cells.join(" ")}`;
    });
    const win = sliceWindow(lines.length, T.overlayCursor, Math.max(1, maxRows - 3));
    out.push(...lines.slice(win.start, win.end));
    out.push(`${A.dim}M=${L("怪", "Mon")} E=${L("精", "Elt")} +=${L("火", "Rest")} $=${L("商", "Shop")} T=${L("箱", "Trs")} ?=${L("事", "Evt")} B=Boss${A.rst}`);
    return out;
  }

  return out;
}

function buildLeftLines(leftW, maxRows) {
  const out = [];
  if (T.overlay) return renderOverlayLeft(leftW, maxRows);

  if (T.phase === "setup" || !T.st) {
    const chars = getChars();
    const modes = getModes();
    const modeObj = modes.find((m) => m.id === T.cfg.gameMode) || modes[0];
    const modeLabel = stripRich(modeObj?.title || T.cfg.gameMode);
    out.push(`${A.bold}${L(`选择角色 (本体动态提取 · ${chars.length} 位)`, `Select Character (${chars.length} live from sts2.dll)`)}${A.rst}`);
    out.push("");
    chars.forEach((c, i) => {
      const sel = i === T.charIdx;
      const mark = sel ? `${A.brightYellow}▸${A.rst}` : " ";
      out.push(`${mark} ${A.dim}[${i + 1}]${A.rst} ${sel ? A.bold + A.brightWhite : ""}${c.name || c.title || c.id}${A.rst} ${A.dim}(${c.id} · HP ${c.starting_hp ?? "?"})${A.rst}`);
    });
    out.push("");
    out.push(`${L("模式", "Mode")}: ${A.brightCyan}${modeLabel}${A.rst} ${A.dim}(g)${A.rst}   ${L("进阶", "Asc")}: ${A.brightYellow}A${T.cfg.ascension}${A.rst} ${A.dim}(-/+)${A.rst}   ${L("语言", "Lang")}: ${A.brightGreen}${isEn() ? "EN" : "中文"}${A.rst} ${A.dim}(L)${A.rst}`);
    out.push(`${L("种子", "Seed")}: ${T.cfg.seed ? `${A.brightYellow}${T.cfg.seed}${A.rst}` : `${A.dim}${L("随机", "Random")}${A.rst}`} ${A.dim}(${L("按 s 输入/清空", "s to set/clear")})${A.rst}`);
    out.push(`${A.brightGreen}${L(`按 Enter 或 1-${chars.length} 开局`, `Press Enter or 1-${chars.length} to launch`)}${A.rst}${T.st?.decision && T.st.decision !== "game_over" ? `  ${A.dim}(${L("0 返回当前战局", "0 cancel")})${A.rst}` : ""}`);
    return out;
  }

  const st = T.st;
  const p = st.player || {};
  const ctx = st.context || {};
  out.push(
    `${A.bold}${p.name || p.character || T.cfg.character}${A.rst} ${A.dim}Act${ctx.act ?? 1}·F${ctx.floor ?? 0}·A${ctx.ascension ?? T.cfg.ascension}${A.rst}  ` +
      `${A.brightRed}HP ${p.hp ?? "?"}/${p.max_hp ?? "?"}${A.rst}  ${A.brightYellow}$${p.gold ?? 0}${A.rst}`
  );
  if (st.decision === "combat_play") {
    const stats = [
      L("回合", "Round") + " " + st.round,
      L("格挡", "Block") + " " + (p.block ?? 0),
      L("能量", "Energy") + " " + st.energy + "/" + st.max_energy,
    ];
    if (st.stars > 0) stats.push("★" + st.stars);
    if (st.arrows?.length) stats.push(L("箭", "Arrows") + " " + st.available_arrows + "/" + st.arrow_slots);
    out.push(...wrapText(stats.join("  "), leftW));

    const powers = (st.player_powers ?? []).map(pw =>
      pw.amount == null ? pw.name : pw.name + "×" + pw.amount
    );
    const effects = powers.length ? powers.join(" · ") : L("无", "None");
    out.push(...wrapText(L("状态与能力(a): ", "Effects & Powers(a): ") + effects, leftW));
  }
  if (st.orbs?.length) {
    let line = `${L("充能球", "Orbs")} ${st.orbs.length}/${st.orb_slots ?? st.orbs.length}`;
    for (const orb of st.orbs) {
      const item = `[${orb.name || orb.type} ${orb.passive}/${orb.evoke}]`;
      if (displayWidth(line + " " + item) > leftW) {
        out.push(A.brightCyan + line + A.rst);
        line = item;
      } else {
        line += " " + item;
      }
    }
    out.push(A.brightCyan + line + A.rst);
  }
  if (p.relics?.length) {
    out.push(
      `${A.dim}${L("遗物(i):", "Relics(i):")}${A.rst} ` +
        p.relics.map((r) => `${A.yellow}${r.name}${r.show_counter ? `[${r.counter}]` : ""}${A.rst}`).join(" · ")
    );
  }
  if (p.potions?.length) {
    out.push(
      `${A.dim}${L("药水(o):", "Potions(o):")}${A.rst} ` +
        p.potions.map((pt, i) => `${A.brightMagenta}[${i + 1}]${pt.name}${A.rst}`).join(" · ")
    );
  }
  out.push(`${A.dim}${"─".repeat(Math.max(20, leftW - 2))}${A.rst}`);
  if (T.upgradeNotice) {
    out.push(`${A.brightGreen}↑ ${T.upgradeNotice}${A.rst}`);
  }

  const dec = st.decision;
  const listBudget = Math.max(6, maxRows - out.length - 4);

  if (dec === "event_choice" || dec === "rest_site") {
    const title = dec === "rest_site" ? L("休息处", "Rest Site") : (st.event_name || L("事件", "Event"));
    out.push(`${A.bold}${dec === "rest_site" ? A.brightCyan : A.brightYellow}${title}${A.rst}`);
    const evDesc = st.description || st.event_description;
    if (evDesc) {
      for (const l of wrapText(fillVars(evDesc, st.event_vars || st.options?.[0]?.vars), leftW - 2).slice(0, 3)) {
        out.push(`${A.dim}${l}${A.rst}`);
      }
    }
    out.push("");
    const opts = st.options || [];
    opts.forEach((o, i) => {
      const sel = i === T.cursor;
      const mark = sel ? `${A.brightYellow}▸${A.rst}` : " ";
      const disabled = o.is_locked || o.is_enabled === false;
      const ot = fillVars(o.title || o.label || "", o.vars);
      out.push(`${mark} ${A.bold}[${i + 1}]${A.rst} ${disabled ? A.dim : (sel ? A.brightWhite + A.bold : "")}${ot}${disabled ? ` (${L("不可用", "Locked")})` : ""}${A.rst}`);
      const d = fillVars(o.description || "", o.vars);
      if (d) {
        for (const l of wrapText(d, leftW - 6).slice(0, 2)) out.push(`      ${A.dim}${l}${A.rst}`);
      }
    });
    if (dec === "rest_site") {
      out.push(`  ${A.dim}[0] ${L("离开休息处（返回地图）", "Leave Rest Site")}${A.rst}`);
    }
  } else if (dec === "map_select") {
    const freeCharges = st.free_travel_charges > 0 ? ` ${A.brightCyan}[${L(`飞靴×${st.free_travel_charges}`, `Fly×${st.free_travel_charges}`)}]${A.rst}` : "";
    out.push(`${A.bold}${L("地图路线选择", "Map Route")}${A.rst}${freeCharges} ${A.dim}(${L("m 查看全图", "m Full Map")})${A.rst}`);
    out.push("");
    const NODE_LBL = isEn()
      ? { Monster: "Monster", Elite: "Elite", RestSite: "Rest [+]", Shop: "Shop", Treasure: "Treasure", Event: "Event", Boss: "Boss" }
      : { Monster: "战斗", Elite: "精英", RestSite: "休息[+]", Shop: "商店", Treasure: "宝箱", Event: "事件", Boss: "Boss" };
    const mapChoices = st.choices || st.next_nodes || [];
    const win = sliceWindow(mapChoices.length, T.cursor, listBudget);
    for (let i = win.start; i < win.end; i++) {
      const n = mapChoices[i];
      const sel = i === T.cursor;
      const mark = sel ? `${mapColors.brightYellow}▸${A.rst}` : " ";
      const nc = n.type === "RestSite" ? mapColors.brightCyan : n.type === "Elite" || n.type === "Boss" ? mapColors.brightRed : n.type === "Shop" ? mapColors.brightGreen : n.type === "Treasure" ? mapColors.brightYellow : mapColors.white;
      const flyTag = n.is_free_travel ? ` ${mapColors.brightCyan}[${L("飞靴", "Fly")}]${A.rst}` : "";
      out.push(`${mark} ${A.bold}[${i + 1}]${A.rst} ${nc}${NODE_LBL[n.type] || n.type}${A.rst}${flyTag} ${A.dim}(F${n.row}, c${n.col})${A.rst}`);
    }
  } else if (dec === "combat_play") {
    let totalInc = 0;
    for (const e of st.enemies || []) {
      if (e.hp <= 0) continue;
      for (const it of e.intents || []) {
        if (!/attack/i.test(it.type || "")) continue;
        if (it.total_damage != null) totalInc += it.total_damage;
        else if (it.damage != null) totalInc += it.damage * (it.hits || 1);
      }
    }
    const incTag = totalInc > 0 ? `  ${A.brightRed}${L("来袭", "Inc")} ${totalInc}${A.rst}` : "";
    out.push(`${A.bold}${L("敌人", "Enemies")}${A.rst}${incTag} ${A.dim}(${L("Tab 切换目标", "Tab target")})${A.rst}`);
    (st.enemies || []).forEach((e, i) => {
      if (e.hp <= 0) return;
      const tgt = i === T.targetIdx ? `${A.brightRed}◎${A.rst}` : " ";
      const intent = (e.intents || []).map((it) => (/attack/i.test(it.type || "") && it.damage != null ? `${L("攻", "ATK ")}${it.damage}${it.hits > 1 ? "×" + it.hits : ""}` : it.type)).join("+");
      let hpCol = A.brightRed;
      let killTag = "";
      if (e.poison_lethal) { hpCol = A.brightGreen; killTag = ` ${A.brightGreen}[${L("毒杀", "POISON")}]${A.rst}`; }
      else if (e.doom_lethal) { hpCol = A.brightMagenta; killTag = ` ${A.brightMagenta}[${L("灾厄杀", "DOOM")}]${A.rst}`; }
      else {
        const maxD = (st.hand || []).reduce((acc, c) => {
          if (c.can_play === false) return acc;
          const row = (c.damage_by_target || []).find((r) => r.target_index === i);
          if (!row || row.damage == null) return acc;
          const d = (row.total_damage != null ? row.total_damage : row.damage * (row.repeat || 1)) * ((c.replay_count || 0) + 1);
          return acc + d;
        }, 0);
        if (maxD >= e.hp + (e.block || 0)) { hpCol = A.brightYellow; killTag = ` ${A.brightYellow}[${L("可斩杀", "LETHAL")}]${A.rst}`; }
      }
      const pws = (e.powers || []).slice(0, 4).map((pw) => `${pw.name}${pw.amount != null ? pw.amount : ""}`).join(" ");
      out.push(` ${tgt} #${i + 1} ${A.brightWhite}${e.name}${A.rst} ${hpCol}${e.hp}/${e.max_hp}${A.rst}${e.block ? ` ${A.cyan}${L("挡", "Blk ")}${e.block}${A.rst}` : ""}${killTag} ${A.yellow}[${intent}]${A.rst}${pws ? ` ${A.dim}${pws}${A.rst}` : ""}`);
    });
    out.push("");
    out.push(`${A.bold}${L("手牌", "Hand")}${A.rst} ${A.dim}(${L("v 出牌预测 · f 闪电预测 · e 结束", "v Preview · f Lightning · e End")})${A.rst}`);
    const hand = st.hand || [];
    const win = sliceWindow(hand.length, T.cursor, Math.max(5, maxRows - out.length - 2));
    for (let i = win.start; i < win.end; i++) {
      const sel = i === T.cursor;
      const mark = sel ? `${A.brightYellow}▸${A.rst}` : " ";
      out.push(`${mark} ${A.bold}[${i + 1}]${A.rst} ${fmtCard(hand[i], T.targetIdx)}`);
    }
  } else if (dec === "card_reward") {
    if (Array.isArray(st.rewards_collected) && st.rewards_collected.length) {
      const loot = st.rewards_collected.map((rw) => {
        if (rw.kind === "gold") return `+${rw.amount}g`;
        if (rw.kind === "relic") return L(`遗物「${rw.name}」`, `Relic: ${rw.name}`);
        if (rw.kind === "potion") return L(`药水「${rw.name}」`, `Potion: ${rw.name}`);
        if (rw.kind === "special_card") return L(`${rw.returned ? "取回被偷走的牌" : "特殊牌"}「${rw.name}」`, `${rw.returned ? "Returned" : "Special"}: ${rw.name}`);
        return "";
      }).filter(Boolean).join(" · ");
      if (loot) out.push(`${A.brightGreen}${L("战利品", "Loot")}: ${loot}${A.rst}`);
    }
    out.push(`${A.bold}${L("卡牌奖励 (1-9/Enter 领取 · 0 跳过)", "Card Reward (1-9/Enter Pick · 0 Skip)")}${A.rst}`);
    T.rewardItems.forEach((it, i) => {
      const sel = i === T.cursor;
      const mark = sel ? `${A.brightYellow}▸${A.rst}` : " ";
      if (it.kind === "card") out.push(`${mark} ${A.bold}[${i + 1}]${A.rst} ${fmtCard(it.card)}`);
      else if (it.kind === "alt") out.push(`${mark} ${A.bold}[${i + 1}]${A.rst} ${A.brightYellow}★ ${it.alt.title || it.option_id}${A.rst} ${A.dim}(${L("遗物选项", "Alt")})${A.rst}`);
      else if (it.kind === "potion") out.push(`${mark} ${A.bold}[${i + 1}]${A.rst} ${A.brightMagenta}+ ${L("领取药水", "Claim Potion")}「${it.potion.name}」${A.rst}`);
    });
    out.push(`  ${A.dim}[0] ${L("跳过选牌", "Skip Card Reward")}${A.rst}`);
  } else if (dec === "card_select") {
    const minSel = st.min_select ?? 1;
    const maxSel = st.max_select ?? 1;
    const multi = maxSel > 1;
    out.push(`${A.bold}${A.brightCyan}${stripRich(st.prompt || st.title || L("选择卡牌", "Select Cards"))}${A.rst}` +
      (multi ? ` ${A.brightYellow}(${T.pendingSel.length}/${minSel === maxSel ? maxSel : minSel + "-" + maxSel})${A.rst}` : ""));
    if (multi) {
      out.push(`${A.dim}${L("↑↓ 移动 · x/空格勾选 · Enter 提交", "↑↓ Move · x/Space Toggle · Enter Submit")}${A.rst}`);
      out.push(`${A.dim}${L("1-9 快选 · :10 回车勾选第10张", "1-9 Quick pick · :10 Enter toggles #10")}${st.can_skip !== false ? ` · ${L("0 跳过", "0 Skip")}` : ""}${A.rst}`);
    } else if (st.can_skip !== false) {
      out.push(`${A.dim}${L("1-9/Enter 选择 · 0 跳过", "1-9/Enter Pick · 0 Skip")}${A.rst}`);
    }
    const cards = st.cards || [];
    const win = sliceWindow(cards.length, T.cursor, listBudget);
    if (win.start > 0) out.push(`  ${A.dim}▲ +${win.start}${A.rst}`);
    for (let i = win.start; i < win.end; i++) {
      const sel = i === T.cursor;
      const checked = T.pendingSel.includes(i);
      const box = multi ? (checked ? `${A.brightGreen}[✓]${A.rst} ` : `${A.dim}[ ]${A.rst} `) : "";
      const num = `[${i + 1}]`;
      out.push(`${sel ? A.brightYellow + "▸" + A.rst : " "} ${A.bold}${num}${A.rst} ${box}${fmtCard(cards[i])}`);
    }
    if (win.end < cards.length) out.push(`  ${A.dim}▼ +${cards.length - win.end}${A.rst}`);
  } else if (dec === "bundle_select") {
    out.push(`${A.bold}${A.brightYellow}${L("选择卡包 (1-9/Enter 领取)", "Select Bundle (1-9/Enter)")}${A.rst}`);
    (st.bundles || []).forEach((b, i) => {
      const sel = i === T.cursor;
      const names = (b.cards || []).map((c) => `${rarityColor(c.rarity, c.type)}${c.name}${A.rst}`).join(" · ");
      out.push(`${sel ? A.brightYellow + "▸" + A.rst : " "} ${A.bold}[${i + 1}]${A.rst} ${names}`);
    });
  } else if (dec === "shop") {
    const gold = p.gold ?? 0;
    out.push(`${A.bold}${A.brightGreen}${st.is_fake_merchant ? L("假商人商店", "Fake Merchant") : L("商店", "Merchant")}${A.rst}  ${A.brightYellow}$${gold}${A.rst} ${A.dim}(${L("↑/↓/Enter 购买 · 0 离开", "↑/↓/Enter Buy · 0 Leave")})${A.rst}`);
    const win = sliceWindow(T.shopItems.length, T.cursor, listBudget);
    if (win.start > 0) out.push(`  ${A.dim}▲ +${win.start}${A.rst}`);
    for (let i = win.start; i < win.end; i++) {
      const it = T.shopItems[i];
      const sel = i === T.cursor;
      const mark = sel ? `${A.brightYellow}▸${A.rst}` : " ";
      const num = i < 9 ? `[${i + 1}]` : `(${i + 1})`;
      const costStr = !it.stocked
        ? `${A.dim}[${L("已售出", "SOLD")}]${A.rst}`
        : it.cost > 0
          ? `${gold >= it.cost ? A.brightYellow : A.red}$${it.cost}${A.rst}`
          : `${A.brightGreen}FREE${A.rst}`;
      let label = it.label;
      if (it.kind === "buy_card") label = fmtCard(it.card, 0, it.card.card_cost) + (it.onSale ? ` ${A.brightGreen}[${L("特价", "SALE")}]${A.rst}` : "");
      else if (it.kind === "buy_relic") label = `${A.brightYellow}${it.label}${A.rst}`;
      else if (it.kind === "buy_potion") label = `${A.brightMagenta}${it.label}${A.rst}`;
      else if (it.kind === "remove_card") label = `${A.brightRed}${it.label}${A.rst}`;
      else if (it.kind === "throw_foul_potion") label = `${A.brightMagenta}${it.label}${A.rst}`;
      out.push(`${mark} ${A.bold}${num}${A.rst} ${costStr} ${it.stocked ? label : A.dim + stripAnsi(label) + A.rst}`);
    }
    if (win.end < T.shopItems.length) out.push(`  ${A.dim}▼ +${T.shopItems.length - win.end}${A.rst}`);
    out.push(`  ${A.dim}[0] ${L("离开商店", "Leave Shop")}${A.rst}`);
  } else if (dec === "crystal_sphere") {
    out.push(`${A.bold}${A.brightCyan}${L("水晶球占卜", "Crystal Sphere")}${A.rst} ${L("剩余", "Left")} ${A.brightYellow}${st.divination_count ?? 0}${A.rst} · ${L("工具", "Tool")}: ${A.brightGreen}${st.tool === "small" ? "1×1" : "3×3"}${A.rst} ${A.dim}(t)${A.rst}`);
    const G = { hidden: "■", empty: "·", relic: "R", potion: "P", card: "C", gold: "$", curse: "!", item: "?" };
    const C = { hidden: A.dim, empty: A.dim, relic: A.brightYellow, potion: A.brightMagenta, card: A.brightCyan, gold: A.yellow, curse: A.brightRed, item: A.green };
    (st.rows || []).forEach((row, y) => {
      const cells = row.map((c, x) => {
        const g = G[c.kind] || "·";
        const col = C[c.kind] || A.white;
        return x === T.sphereX && y === T.sphereY ? `${A.inv}${A.brightYellow}${g}${A.rst}` : `${col}${g}${A.rst}`;
      }).join(" ");
      out.push(` ${A.dim}${String(y).padStart(2, " ")}${A.rst} ${cells}`);
    });
  } else if (dec === "game_over") {
    const win = st.victory || st.is_victory;
    out.push(`${A.bold}${win ? A.brightGreen + L("胜利！登顶成功！", "VICTORY!") : A.brightRed + L("战败 · 爬塔结束", "GAME OVER")}${A.rst}`);
    out.push(`${L("到达", "Reached")}: Act ${ctx.act ?? "?"} · F${ctx.floor ?? "?"} · A${ctx.ascension ?? T.cfg.ascension}`);
    out.push(`${A.brightGreen}${L("按 n 开始新一局 · 按 q 退出", "Press n for New Run · q to Quit")}${A.rst}`);
  } else {
    out.push(`${A.bold}${L("当前阶段", "Stage")}: ${dec}${A.rst}`);
    const list = st.options || st.cards || [];
    list.forEach((x, i) => {
      out.push(`  [${i + 1}] ${x.title || x.name || x.label || JSON.stringify(x).slice(0, 40)}`);
    });
  }
  return out;
}

function getTermSize() {
  return {
    cols: process.stdout.columns || Number(process.env.COLUMNS) || 112,
    rows: process.stdout.rows || Number(process.env.LINES) || 32,
  };
}

function renderScreen() {
  if (T.panic) return renderBossKey();
  const { cols, rows } = getTermSize();
  const split = cols >= 88;
  const leftW = split ? Math.floor(cols * 0.54) : cols - 2;
  const rightW = split ? cols - leftW - 3 : cols - 2;
  const maxBodyRows = Math.max(12, rows - 5);

  const left = buildLeftLines(leftW, !split && ["relics", "inspect"].includes(T.overlay) ? Math.floor(maxBodyRows / 2) : maxBodyRows);
  const right = [
    `${A.bold}${A.brightCyan}${T.peekTitle}${A.rst}`,
    `${A.dim}${"─".repeat(Math.max(12, rightW - 1))}${A.rst}`,
    ...T.peekLines,
  ];

  const statusColor = T.statusIsErr ? A.brightRed : A.brightGreen;
  const hdr =
    `${A.bold}${A.brightYellow}✻${A.rst} ${A.bold}${DISGUISE}${A.rst} ${A.dim}· universal terminal · 0 LLM tokens${A.rst}` +
    (T.statusMsg ? `  ${statusColor}${T.statusMsg}${A.rst}` : "");

  const body = [];
  if (split) {
    const h = Math.min(maxBodyRows, Math.max(left.length, right.length, 14));
    for (let i = 0; i < h; i++) {
      body.push(`${fitWidth(left[i] || "", leftW)} ${A.dim}│${A.rst} ${truncateAnsi(right[i] || "", rightW)}`);
    }
  } else {
    if (T.overlay === "piles") body.push(...left);
    else body.push(...left.map((l) => truncateAnsi(l, leftW)), `${A.dim}${"─".repeat(leftW)}${A.rst}`, ...right.slice(0, 10).map((l) => truncateAnsi(l, rightW)));
  }

  const footer = T.cmdMode
    ? `${A.dim}${"─".repeat(Math.min(cols - 1, 118))}${A.rst}\n${A.brightYellow}:${A.rst} ${T.cmdBuf}${A.inv} ${A.rst}  ${A.dim}(${L("Enter 执行 · Esc 取消", "Enter run · Esc cancel")})${A.rst}`
    : `${A.dim}${"─".repeat(Math.min(cols - 1, 118))}${A.rst}\n` +
      `${A.dim}${truncateAnsi(
        L(
          "[↑/↓] 透视 [1-9/Enter] 执行 [0] 跳过/离开 [e] 结束 [Tab] 目标 [o] 药水 [d] 牌组 [m] 全图 [p] 牌堆 [u/r/b] 撤/重/退 [:] 命令 [Esc] 老板键 [q] 退出",
          "[↑/↓] Peek [1-9/Enter] Act [0] Skip/Leave [e] End [Tab] Target [o] Potions [d] Deck [m] Map [p] Piles [u/r/b] Undo/Retry/Back [:] Cmd [Esc] Boss [q] Quit"
        ),
        cols - 1
      )}${A.rst}`;

  return `${A.cls}${truncateAnsi(hdr, cols - 1)}\n${A.dim}${"─".repeat(Math.min(cols - 1, 118))}${A.rst}\n${body.join("\n")}\n${footer}\n`;
}

async function draw() {
  const { cols } = getTermSize();
  const rightW = cols >= 88 ? cols - Math.floor(cols * 0.54) - 3 : cols - 2;
  if (!T.panic) await refreshRightPeek(rightW);
  process.stdout.write(renderScreen());
}

async function startNewRun(charId, asc, mode, seedOverride) {
  const ch = charId || T.cfg.character;
  const maxAsc = T.catalog?.max_ascension ?? 10;
  const clampedAsc = Math.max(0, Math.min(maxAsc, asc != null ? Number(asc) : T.cfg.ascension));
  const gm = mode || T.cfg.gameMode || "Standard";
  const effectiveSeed = normalizeSeed(seedOverride !== undefined ? seedOverride : T.cfg.seed);

  T.cfg.character = ch;
  T.cfg.ascension = clampedAsc;
  T.cfg.gameMode = gm;
  setStatus(L(`正在开局 ${ch} A${clampedAsc}${effectiveSeed ? " · " + effectiveSeed : ""}...`, `Starting ${ch} A${clampedAsc}...`));
  process.stdout.write(renderScreen());
  const res = await engine.handleCommand({
    cmd: "start_run",
    character: ch,
    game_mode: gm,
    ascension: clampedAsc,
    ...(effectiveSeed ? { seed: effectiveSeed } : {}),
    lang: engine.lang,
  });
  applyState(res, effectiveSeed ? `Seed: ${effectiveSeed}` : "");
}

async function doActionAt(idx) {
  if (T.overlay === "potions") {
    const pts = T.st?.player?.potions || [];
    if (!pts[idx]) return;
    const args = { potion_index: idx };
    if (T.st?.enemies?.length) args.target_index = clampTargetIdx(T.st.enemies);
    const res = await engine.handleCommand({ cmd: "action", action: "use_potion", args });
    applyState(res, L(`已使用 ${pts[idx].name}`, `Used ${pts[idx].name}`));
    return;
  }

  if (T.phase === "setup") {
    if (idx < 0) {
      if (T.st?.decision && T.st.decision !== "game_over") {
        T.phase = "play";
        setStatus(L("已返回当前战局", "Resumed active run"));
      }
      return;
    }
    const c = getChars()[idx];
    if (c) await startNewRun(c.id);
    return;
  }

  const st = T.st;
  if (!st) return;
  const dec = st.decision;

  if (dec === "event_choice" || dec === "rest_site") {
    if (idx < 0) {
      if (dec === "rest_site") {
        const r = await engine.handleCommand({ cmd: "action", action: "leave_room" });
        applyState(r);
      }
      return;
    }
    const o = (st.options || [])[idx];
    if (!o) return;
    if (o.is_locked || o.is_enabled === false) {
      setStatus(L("该选项当前不可用", "Option is locked"), true);
      return;
    }
    const r = await engine.handleCommand({
      cmd: "action",
      action: "choose_option",
      args: { option_index: o.index != null ? o.index : idx },
    });
    applyState(r);
    return;
  }

  if (dec === "map_select") {
    const n = (st.choices || st.next_nodes || [])[idx];
    if (!n) return;
    const r = await engine.handleCommand({
      cmd: "action",
      action: "select_map_node",
      args: { col: n.col, row: n.row },
    });
    applyState(r);
    return;
  }

  if (dec === "combat_play") {
    const card = (st.hand || [])[idx];
    if (!card) return;
    const r = await engine.handleCommand({
      cmd: "action",
      action: "play_card",
      args: { card_index: idx, target_index: clampTargetIdx(st.enemies || []) },
    });
    applyState(r);
    return;
  }

  if (dec === "card_reward") {
    if (idx < 0) {
      const r = await engine.handleCommand({ cmd: "action", action: "skip_card_reward" });
      applyState(r);
      return;
    }
    const it = T.rewardItems[idx];
    if (!it) return;
    let r;
    if (it.kind === "card") {
      r = await engine.handleCommand({ cmd: "action", action: "select_card_reward", args: { card_index: it.index } });
    } else if (it.kind === "alt") {
      r = await engine.handleCommand({ cmd: "action", action: "select_card_reward_alternative", args: { index: it.index, option_id: it.option_id } });
    } else if (it.kind === "potion") {
      r = await engine.handleCommand({ cmd: "action", action: "claim_pending_potion", args: { potion_index: it.index } });
    }
    applyState(r);
    return;
  }

  if (dec === "card_select") {
    if (idx < 0) {
      if (st.can_skip === false) {
        setStatus(L("本次选牌不可跳过", "Cannot skip this selection"), true);
        return;
      }
      const r = await engine.handleCommand({ cmd: "action", action: "skip_select" });
      applyState(r);
      return;
    }
    const cards = st.cards || [];
    const o = cards[idx];
    if (!o) return;
    const max = st.max_select || 1;
    if (max <= 1) {
      const r = await engine.handleCommand({
        cmd: "action",
        action: "select_cards",
        args: { indices: String(o.index != null ? o.index : idx) },
      });
      applyState(r);
      return;
    }
    const at = T.pendingSel.indexOf(idx);
    if (at >= 0) T.pendingSel.splice(at, 1);
    else if (T.pendingSel.length < max) T.pendingSel.push(idx);
    else setStatus(L(`最多选择 ${max} 张牌（按 Enter 确认）`, `Max ${max} cards (press Enter to confirm)`), false);
    return;
  }

  if (dec === "bundle_select") {
    const b = (st.bundles || [])[idx];
    if (!b) return;
    const r = await engine.handleCommand({
      cmd: "action",
      action: "select_bundle",
      args: { bundle_index: b.index != null ? b.index : idx },
    });
    applyState(r);
    return;
  }

  if (dec === "shop") {
    if (idx < 0) {
      const r = await engine.handleCommand({ cmd: "action", action: "leave_room" });
      applyState(r);
      return;
    }
    const it = T.shopItems[idx];
    if (!it) return;
    if (!it.stocked) {
      setStatus(L("该商品已售罄", "Already sold out"), true);
      return;
    }
    let r;
    if (it.kind === "buy_card") r = await engine.handleCommand({ cmd: "action", action: "buy_card", args: { card_index: it.index } });
    else if (it.kind === "buy_relic") r = await engine.handleCommand({ cmd: "action", action: "buy_relic", args: { relic_index: it.index } });
    else if (it.kind === "buy_potion") r = await engine.handleCommand({ cmd: "action", action: "buy_potion", args: { potion_index: it.index } });
    else if (it.kind === "buy_blitz_entry") r = await engine.handleCommand({ cmd: "action", action: "buy_blitz_entry", args: { index: it.index } });
    else if (it.kind === "remove_card") r = await engine.handleCommand({ cmd: "action", action: "remove_card" });
    else if (it.kind === "throw_foul_potion") r = await engine.handleCommand({ cmd: "action", action: "throw_foul_potion" });
    applyState(r);
  }
}

async function submitMultiSelect() {
  const st = T.st;
  if (!st || st.decision !== "card_select") return;
  const minSel = st.min_select ?? 1;
  if (T.pendingSel.length < minSel) {
    setStatus(L(`至少需要选择 ${minSel} 张牌（已选 ${T.pendingSel.length}）`, `Select at least ${minSel} cards (${T.pendingSel.length} chosen)`), true);
    return;
  }
  const cards = st.cards || [];
  const indices = T.pendingSel.map((i) => (cards[i]?.index != null ? cards[i].index : i)).join(",");
  const r = await engine.handleCommand({ cmd: "action", action: "select_cards", args: { indices } });
  applyState(r);
}

async function runTextCommand(raw) {
  const t = String(raw || "").trim();
  if (!t) return;
  if (T.phase === "play" && !T.overlay && T.st?.decision === "card_select" && /^[1-9]\d*$/.test(t)) {
    const idx = Number(t) - 1;
    if (!T.st.cards?.[idx]) {
      setStatus(L("没有这个编号的牌", "Invalid card number"), true);
      return;
    }
    T.cursor = idx;
    await doActionAt(idx);
    return;
  }
  const low = t.toLowerCase();

  const langM = low.match(/^\/?lang\s+(zh|cn|en)$/);
  if (langM) {
    const nextLang = langM[1] === "en" ? "en" : "zh";
    setStatus(L("正在切换语言...", "Switching language..."));
    process.stdout.write(renderScreen());
    const r = await engine.handleCommand({ cmd: "set_lang", lang: nextLang });
    if (r?.type === "reload_ok") {
      if (r.catalog) T.catalog = r.catalog;
      if (r.resumed && r.state) applyState(r.state, L("已切换语言并保留当前战局", "Language switched (progress kept)"));
      else setStatus(L("已切换语言", "Language switched"));
    } else setStatus(r?.message || "Failed", true);
    return;
  }

  const seedM = t.match(/^\/?seed(?:\s*[:=]?\s*(.*))?$/i);
  if (seedM) {
    const val = (seedM[1] || "").trim();
    if (!val || /^(clear|reset|none|random|清空|随机)$/i.test(val)) {
      T.cfg.seed = "";
      setStatus(L("已清空自定义种子", "Seed cleared"));
    } else {
      T.cfg.seed = normalizeSeed(val);
      setStatus(L(`已设置种子: ${T.cfg.seed}`, `Seed set: ${T.cfg.seed}`));
    }
    return;
  }

  const pM = low.match(/^\/?p(\d)$/);
  if (pM) {
    const idx = Number(pM[1]) - 1;
    const args = { potion_index: idx };
    if (T.st?.enemies?.length) args.target_index = clampTargetIdx(T.st.enemies);
    const r = await engine.handleCommand({ cmd: "action", action: "use_potion", args });
    applyState(r);
    return;
  }

  const dpM = low.match(/^\/?(?:dp|discard)\s*(\d)$/);
  if (dpM) {
    const idx = Number(dpM[1]) - 1;
    const r = await engine.handleCommand({ cmd: "action", action: "discard_potion", args: { potion_index: idx } });
    applyState(r, L("已丢弃药水", "Potion discarded"));
    return;
  }

  const newM = t.match(/^\/?(?:new|start|restart)(?:\s+(.*))?$/i);
  if (newM) {
    const rest = (newM[1] || "").trim();
    if (!rest) { T.phase = "setup"; T.overlay = null; return; }
    let ch = null, asc = null, gm = null, seedArg = undefined;
    for (const tok of rest.split(/\s+/)) {
      const sm = tok.match(/^seed[:=](.+)$/i);
      if (sm) { seedArg = normalizeSeed(sm[1]); continue; }
      const am = tok.toLowerCase().match(/^a(\d{1,2})$/);
      if (am) { asc = Number(am[1]); continue; }
      const mFound = getModes().find((m) => m.id.toLowerCase() === tok.toLowerCase() || stripRich(m.title) === tok);
      if (mFound) { gm = mFound.id; continue; }
      const cFound = findCharByToken(tok);
      if (cFound) { ch = cFound; continue; }
      if (/^[0-9a-zA-Z]{4,24}$/.test(tok)) { seedArg = normalizeSeed(tok); }
    }
    if (seedArg !== undefined) T.cfg.seed = seedArg;
    if (ch) { await startNewRun(ch.id, asc, gm, seedArg); return; }
    if (asc != null) T.cfg.ascension = asc;
    if (gm) T.cfg.gameMode = gm;
    T.phase = "setup";
    T.overlay = null;
    return;
  }

  if (/^\/?reload$/.test(low)) {
    const r = await engine.handleCommand({ cmd: "reload" });
    if (r?.type === "reload_ok") {
      if (r.catalog) T.catalog = r.catalog;
      if (r.resumed && r.state) applyState(r.state, L("已热重启引擎并续档", "Engine reloaded & resumed"));
      else setStatus(L("已热重启引擎", "Engine reloaded"));
    } else setStatus(r?.message || "Reload failed", true);
    return;
  }

  const playTgt = t.match(/^([1-9])\s+([1-9])$/);
  if (playTgt && T.st?.decision === "combat_play") {
    const r = await engine.handleCommand({
      cmd: "action",
      action: "play_card",
      args: { card_index: Number(playTgt[1]) - 1, target_index: Number(playTgt[2]) - 1 },
    });
    applyState(r);
    return;
  }

  setStatus(L(`未知命令: ${t}`, `Unknown command: ${t}`), true);
}

function cleanupAndExit(code = 0) {
  try {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  } catch {
    // ignore
  }
  engine.shutdown();
  process.stdout.write(`${A.rst}\n`);
  process.exit(code);
}

async function main() {
  const init = await engine.handleCommand({ cmd: "get_init" });
  if (init?.type === "error") {
    console.error(`[${DISGUISE}] Engine init error: ${init.message}`);
    engine.shutdown();
    process.exit(1);
  }
  T.catalog = init.catalog;
  if (init.sync_notice?.text) setStatus(init.sync_notice.text, init.sync_notice.level !== "ok");
  if (init.prefs && !CLI.character) T.cfg.character = init.prefs.character || "Ironclad";
  if (init.prefs && !CLI.mode) T.cfg.gameMode = init.prefs.gameMode || "Standard";
  if (init.prefs && CLI.ascension == null) T.cfg.ascension = init.prefs.ascension ?? 10;
  const chars = getChars();
  const ci = chars.findIndex((c) => c.id.toLowerCase() === T.cfg.character.toLowerCase());
  T.charIdx = ci >= 0 ? ci : 0;

  // Non-interactive snapshot mode (for testing & demo capture)
  if (CLI.snapshot) {
    const res = await engine.handleCommand({
      cmd: "start_run",
      character: T.cfg.character,
      game_mode: T.cfg.gameMode,
      ascension: T.cfg.ascension,
      seed: normalizeSeed(CLI.seed || "S028"),
      lang: CLI.lang || engine.lang,
    });
    applyState(res);
    T.cursor = CLI.cursor != null ? Number(CLI.cursor) : 0;
    await draw();
    engine.shutdown();
    process.exit(0);
  }

  if (init.state && init.state.decision) {
    applyState(init.state, init.sync_notice?.text || "");
  }

  await draw();

  if (!process.stdin.isTTY) {
    engine.shutdown();
    return;
  }

  process.on("SIGINT", () => cleanupAndExit(0));
  process.on("SIGTERM", () => cleanupAndExit(0));
  process.stdout.on("resize", () => { if (!T.busy) draw().catch(() => {}); });

  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);

  const keyQueue = [];
  let draining = false;

  async function processKey(str, key) {
    // Command bar mode (: or / or s-for-seed)
    const isEnter = key?.name === "return" || key?.name === "enter" || str === "\r" || str === "\n";
    const isBackspace = key?.name === "backspace" || str === "\x7f" || str === "\b";
    if (T.cmdMode) {
      if (key?.name === "escape") {
        T.cmdMode = false;
        T.cmdBuf = "";
        process.stdout.write(renderScreen());
        return;
      }
      if (isEnter) {
        const cmdText = T.cmdBuf;
        T.cmdMode = false;
        T.cmdBuf = "";
        await runTextCommand(cmdText);
        await draw();
        return;
      }
      if (isBackspace) {
        T.cmdBuf = T.cmdBuf.slice(0, -1);
        process.stdout.write(renderScreen());
        return;
      }
      if (str && !key?.ctrl && !key?.meta && str >= " ") {
        T.cmdBuf += str;
        process.stdout.write(renderScreen());
      }
      return;
    }

    if (key?.name === "escape") {
      if (T.overlay) {
        T.overlay = null;
        await draw();
        return;
      }
      T.panic = !T.panic;
      await draw();
      return;
    }
    if (T.panic) return;

    if (str === "q") {
      cleanupAndExit(0);
      return;
    }

    if (str === ":" || str === "/") {
      T.cmdMode = true;
      T.cmdBuf = "";
      process.stdout.write(renderScreen());
      return;
    }

    // Overlay handling
    if (T.overlay) {
      if (T.overlay === "inspect" && str === T.overlayData.key) { T.overlay = null; await draw(); return; }
      if (str === "i" && T.overlay === "relics") { T.overlay = null; await draw(); return; }
      if (str === "d" && T.overlay === "deck") { T.overlay = null; await draw(); return; }
      if (str === "m" && T.overlay === "map") { T.overlay = null; await draw(); return; }
      if (str === "c" && T.overlay === "piles") {
        T.overlayCursor = T.discardRow;
        await draw();
        return;
      }
      if (str === "p" && T.overlay === "piles") { T.overlay = null; await draw(); return; }
      if (str === "o" && T.overlay === "potions") { T.overlay = null; await draw(); return; }
      if (key?.name === "up" || str === "k") {
        T.overlayCursor = Math.max(0, T.overlayCursor - 1);
        await draw();
        return;
      }
      if (key?.name === "down" || str === "j") {
        const maxLen = T.overlay === "deck" ? (T.st?.player?.deck?.length || 1)
          : T.overlay === "relics" ? (T.st?.player?.relics?.length || 1)
          : T.overlay === "inspect" ? T.overlayData.items.length
          : T.overlay === "piles" ? T.pileMaxScroll + 1
          : T.overlay === "potions" ? (T.st?.player?.potions?.length || 1)
          : 40;
        T.overlayCursor = Math.min(Math.max(0, maxLen - 1), T.overlayCursor + 1);
        await draw();
        return;
      }
      if (T.overlay === "potions") {
        if (isEnter) { await doActionAt(T.overlayCursor); await draw(); return; }
        if (/^[1-9]$/.test(str || "")) { await doActionAt(Number(str) - 1); await draw(); return; }
        if (str === "x") {
          const pts = T.st?.player?.potions || [];
          if (pts[T.overlayCursor]) {
            const r = await engine.handleCommand({ cmd: "action", action: "discard_potion", args: { potion_index: T.overlayCursor } });
            applyState(r, L("已丢弃药水", "Potion discarded"));
          }
          await draw();
          return;
        }
      }
      return;
    }

    // Crystal sphere directional controls
    if (T.phase === "play" && T.st?.decision === "crystal_sphere") {
      const rows = T.st.rows || [];
      const h = rows.length || 1;
      const w = rows[0]?.length || 1;
      if (key?.name === "up" || str === "k") { T.sphereY = Math.max(0, T.sphereY - 1); await draw(); return; }
      if (key?.name === "down" || str === "j") { T.sphereY = Math.min(h - 1, T.sphereY + 1); await draw(); return; }
      if (key?.name === "left" || str === "h") { T.sphereX = Math.max(0, T.sphereX - 1); await draw(); return; }
      if (key?.name === "right" || str === "l") { T.sphereX = Math.min(w - 1, T.sphereX + 1); await draw(); return; }
      if (str === "t") {
        const nextTool = T.st.tool === "big" ? "small" : "big";
        const r = await engine.handleCommand({ cmd: "action", action: "crystal_sphere_tool", args: { tool: nextTool } });
        applyState(r);
        await draw();
        return;
      }
      if (isEnter || str === " ") {
        const r = await engine.handleCommand({ cmd: "action", action: "crystal_sphere_click", args: { x: T.sphereX, y: T.sphereY } });
        applyState(r);
        await draw();
        return;
      }
    }

    // Setup-specific controls
    if (T.phase === "setup") {
      if (str === "g") {
        const modes = getModes();
        const curIdx = modes.findIndex((m) => m.id === T.cfg.gameMode);
        T.cfg.gameMode = modes[(curIdx + 1) % modes.length].id;
        await draw();
        return;
      }
      if (str === "s") {
        T.cmdMode = true;
        T.cmdBuf = "seed ";
        process.stdout.write(renderScreen());
        return;
      }
      if (str === "-" || str === "_") {
        T.cfg.ascension = Math.max(0, T.cfg.ascension - 1);
        await draw();
        return;
      }
      if (str === "+" || str === "=") {
        T.cfg.ascension = Math.min(T.catalog?.max_ascension ?? 10, T.cfg.ascension + 1);
        await draw();
        return;
      }
    }

    // Navigation & selection
    if (key?.name === "up" || str === "k") {
      if (T.phase === "setup") T.charIdx = Math.max(0, T.charIdx - 1);
      else T.cursor = Math.max(0, T.cursor - 1);
    } else if (key?.name === "down" || str === "j") {
      if (T.phase === "setup") {
        T.charIdx = Math.min(Math.max(0, getChars().length - 1), T.charIdx + 1);
      } else {
        const len = getCurrentListLen();
        T.cursor = Math.min(Math.max(0, len - 1), T.cursor + 1);
      }
    } else if (isEnter) {
      if (T.phase === "play" && T.st?.decision === "card_select" && (T.st.max_select || 1) > 1) {
        await submitMultiSelect();
      } else {
        await doActionAt(T.phase === "setup" ? T.charIdx : T.cursor);
      }
    } else if ((str === "x" || str === " " || key?.name === "space") && T.phase === "play" && T.st?.decision === "card_select" && (T.st.max_select || 1) > 1) {
      await doActionAt(T.cursor);
    } else if (str === "0") {
      await doActionAt(-1);
    } else if (/^[1-9]$/.test(str || "")) {
      await doActionAt(Number(str) - 1);
    } else if (str === "e" || str === " ") {
      if (T.phase === "play" && T.st?.decision === "combat_play") {
        const r = await engine.handleCommand({ cmd: "action", action: "end_turn" });
        applyState(r);
      }
    } else if (key?.name === "tab" && T.phase === "play" && T.st?.decision === "combat_play") {
      const enemies = T.st.enemies || [];
      if (enemies.length > 1) {
        for (let s = 1; s <= enemies.length; s++) {
          const cand = (T.targetIdx + s) % enemies.length;
          if (enemies[cand]?.hp > 0) { T.targetIdx = cand; break; }
        }
      }
    } else if (["a", "v", "f"].includes(str) && T.phase === "play" && T.st?.decision === "combat_play") {
      await inspectCombat(str);
    } else if (str === "i" && T.phase === "play" && T.st) {
      T.overlay = "relics";
      T.overlayCursor = 0;
    } else if (str === "d" && T.phase === "play" && T.st) {
      T.overlay = "deck";
      T.overlayCursor = 0;
    } else if (str === "o" && T.phase === "play" && T.st) {
      T.overlay = "potions";
      T.overlayCursor = 0;
    } else if (str === "p" && T.phase === "play" && T.st) {
      T.overlayData = await engine.handleCommand({ cmd: "peek" });
      T.overlay = "piles";
      T.overlayCursor = 0;
    } else if (str === "m" && T.phase === "play" && T.st) {
      T.overlayData = await engine.handleCommand({ cmd: "get_map" });
      T.overlay = "map";
      T.overlayCursor = 0;
    } else if (str === "u") {
      const r = await engine.handleCommand({ cmd: "undo" });
      applyState(r, L("已撤回上一步", "Undid last step"));
    } else if (str === "r") {
      const r = await engine.handleCommand({ cmd: "restart_combat" });
      applyState(r, L("已重打本场", "Restarted room"));
    } else if (str === "b") {
      const r = await engine.handleCommand({ cmd: "rollback" });
      applyState(r, L("已退回地图", "Rolled back to map"));
    } else if (str === "R") {
      setStatus(L("正在热重启引擎...", "Reloading engine..."));
      process.stdout.write(renderScreen());
      const r = await engine.handleCommand({ cmd: "reload" });
      if (r?.type === "reload_ok") {
        if (r.catalog) T.catalog = r.catalog;
        if (r.resumed && r.state) applyState(r.state, L("已热重启引擎并续档", "Reloaded & resumed"));
        else setStatus(L("已热重启引擎", "Engine reloaded"));
      } else setStatus(r?.message || "Reload failed", true);
    } else if (str === "L") {
      const nextLang = isEn() ? "zh" : "en";
      setStatus(L("正在切换语言...", "Switching language..."));
      process.stdout.write(renderScreen());
      const r = await engine.handleCommand({ cmd: "set_lang", lang: nextLang });
      if (r?.type === "reload_ok") {
        if (r.catalog) T.catalog = r.catalog;
        if (r.resumed && r.state) applyState(r.state, L("已切换语言并保留进度", "Language switched"));
        else setStatus(L("已切换语言", "Language switched"));
      } else setStatus(r?.message || "Failed", true);
    } else if (str === "n") {
      T.phase = "setup";
      T.overlay = null;
      setStatus("");
    }

    await draw();
  }

  async function drainKeys() {
    if (draining) return;
    draining = true;
    T.busy = true;
    try {
      while (keyQueue.length) {
        const next = keyQueue.shift();
        await processKey(next.str, next.key);
      }
    } finally {
      draining = false;
      T.busy = false;
    }
  }

  process.stdin.on("keypress", (str, key) => {
    if (key?.ctrl && key.name === "c") {
      cleanupAndExit(0);
      return;
    }
    // Esc boss-key jumps ahead of queued gameplay keys when not in command mode
    if (key?.name === "escape" && !T.cmdMode && !T.overlay) {
      keyQueue.length = 0;
    }
    if (keyQueue.length < 32) keyQueue.push({ str, key });
    drainKeys().catch((err) => {
      setStatus(err?.message || String(err), true);
      draw().catch(() => {});
    });
  });
}

main().catch((err) => {
  console.error(err);
  cleanupAndExit(1);
});
