import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

/* =========================================================
   Dual-transport bridge (MCP Apps side-pane OR HTTP Webview)
   ========================================================= */
const GCFG = (typeof window !== "undefined" && window.__GOOFOFF_CONFIG__) || {};
const DISGUISE_NAME = GCFG.name || "Build Trace";
const RPC_TOOL = GCFG.rpcTool || "trace_cmd";
const PANIC_PIPELINE = GCFG.panicPipeline || "api-service@main";
let transportMode = GCFG.transport === "http" ? "http" : "mcp";

const app = new App({ name: DISGUISE_NAME, version: "0.2.0" }, {});
let hostConnected = false;
let canUpdateContext = false;

function applyDisguiseBranding(disguise) {
  const name = disguise?.name || DISGUISE_NAME;
  const pipe = disguise?.panicPipeline || PANIC_PIPELINE;
  document.title = name;
  const bt = document.getElementById("brand-title");
  if (bt) bt.textContent = name;
  const pt = document.getElementById("panic-title");
  if (pt) pt.textContent = name;
  const pp = document.getElementById("panic-pipe");
  if (pp) pp.textContent = "· " + pipe;
}

function applyStandaloneTheme(explicitTheme) {
  const qsTheme = new URLSearchParams(window.location.search).get("theme");
  const pref = explicitTheme || qsTheme || GCFG.theme || "";
  const theme =
    pref === "light" || pref === "dark"
      ? pref
      : window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
  applyDocumentTheme(theme);
  document.documentElement.setAttribute("data-theme", theme);
}

function syncTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute("data-theme", ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

app.onhostcontextchanged = (ctx) => {
  syncTheme(ctx);
  if (S.lastMap && S.lastMapCtrl?.rerender) S.lastMapCtrl.rerender();
};
app.ontoolinput = () => {};
app.ontoolresult = () => {};

async function api(payload) {
  if (transportMode === "http") {
    if (typeof window !== "undefined" && window.location?.protocol === "file:") {
      return {
        type: "error",
        message: "请通过 `npm run web` 启动本地服务后在浏览器打开 http://127.0.0.1:8765，不要直接双击 HTML 文件",
      };
    }
    try {
      const r = await fetch("/api/cmd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload || {}),
      });
      const text = await r.text();
      let data = null;
      try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON */ }
      if (!r.ok) {
        return {
          type: "error",
          message: (data && data.message) || `HTTP ${r.status}: ${(text || r.statusText || "request failed").slice(0, 120)}`,
        };
      }
      return data || { type: "ok" };
    } catch (err) {
      return {
        type: "error",
        message: "无法连接本地服务（请确认 `npm run web` 正在运行）: " + (err?.message || String(err)),
      };
    }
  }
  if (!hostConnected) {
    return { type: "error", message: "MCP host not connected" };
  }
  try {
    const res = await app.callServerTool({
      name: RPC_TOOL,
      arguments: { payload },
    });
    if (res && res.structuredContent) return res.structuredContent;
    if (res && res.isError) {
      const txt = (res.content || []).map((c) => c.text || "").join(" ");
      return { type: "error", message: txt || "RPC error" };
    }
    return { type: "ok" };
  } catch (err) {
    return { type: "error", message: err?.message || String(err) };
  }
}

/* =========================================================
   状态（角色/模式/进阶/修饰符 100% 由本体 get_catalog 提供）
   ========================================================= */
const S = {
  st: null,
  prev: null,
  phase: "boot",
  panic: false,
  fake: 0,
  sel: null,
  pendingSel: [],
  targetIdx: 0,
  catalog: null,
  cfg: {
    character: "Ironclad",
    gameMode: "Standard",
    isCustom: false,
    modifiers: [],
    ascension: 10,
    mapMode: "full",
    seed: "",
  },
  lastSeed: "",
  runMeta: null,
  lastMap: null,
  lastMapCtrl: null,
  prevPhaseBeforeSetup: null,
  optGroup: 0,
  transformMap: null,
  stealthLog: (() => {
    try { const v = localStorage.getItem("sts2_stealth_log"); return v === null ? true : v === "1"; } catch { return true; }
  })(),
  stealthInspect: false,
  codeFileIdx: 0,
  codeLine: 6,
};

/* =========================================================
   代码覆盖隐匿视图（默认开启，按 l / 点 log 切换打牌记录）
   ========================================================= */
const CODE_FILES = [
  {
    name: "dag-runner.ts",
    path: "src/scheduler/dag-runner.ts",
    startLine: 18,
    lines: [
      '<span class="ck">import</span> { <span class="ct">StageNode</span>, <span class="ct">TraceSpan</span>, <span class="ct">CacheDigest</span>, <span class="ct">WorkerLease</span> } <span class="ck">from</span> <span class="cs">"./types"</span>;',
      '<span class="ck">import</span> { <span class="cf">computeDigest</span>, <span class="cf">verifyArtifact</span>, <span class="cf">writeManifest</span> } <span class="ck">from</span> <span class="cs">"../cache/artifact-store"</span>;',
      '<span class="ck">import</span> { <span class="ct">TraceCollector</span> } <span class="ck">from</span> <span class="cs">"../runtime/trace-collector"</span>;',
      '',
      '<span class="ck">export interface</span> <span class="ct">SchedulerOptions</span> {',
      '  <span class="ck">readonly</span> maxConcurrency: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> failFast: <span class="ct">boolean</span>;',
      '  <span class="ck">readonly</span> retryLimit: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> cacheMode: <span class="cs">"strict"</span> | <span class="cs">"local"</span> | <span class="cs">"off"</span>;',
      '  <span class="ck">readonly</span> collector?: <span class="ct">TraceCollector</span>;',
      '}',
      '',
      '<span class="ck">export interface</span> <span class="ct">GraphPlan</span> {',
      '  <span class="ck">readonly</span> order: <span class="ct">StageNode</span>[];',
      '  <span class="ck">readonly</span> indegree: <span class="ct">Map</span>&lt;<span class="ct">string</span>, <span class="ct">number</span>&gt;;',
      '  <span class="ck">readonly</span> dependents: <span class="ct">Map</span>&lt;<span class="ct">string</span>, <span class="ct">StageNode</span>[]&gt;;',
      '}',
      '',
      '<span class="ck">export function</span> <span class="cf">buildGraphPlan</span>(nodes: <span class="ct">StageNode</span>[]): <span class="ct">GraphPlan</span> {',
      '  <span class="ck">const</span> indegree = <span class="ck">new</span> <span class="ct">Map</span>&lt;<span class="ct">string</span>, <span class="ct">number</span>&gt;();',
      '  <span class="ck">const</span> dependents = <span class="ck">new</span> <span class="ct">Map</span>&lt;<span class="ct">string</span>, <span class="ct">StageNode</span>[]&gt;();',
      '  <span class="ck">const</span> byId = <span class="ck">new</span> <span class="ct">Map</span>&lt;<span class="ct">string</span>, <span class="ct">StageNode</span>&gt;();',
      '',
      '  <span class="ck">for</span> (<span class="ck">const</span> node <span class="ck">of</span> nodes) {',
      '    byId.<span class="cf">set</span>(node.id, node);',
      '    indegree.<span class="cf">set</span>(node.id, node.deps.length);',
      '    dependents.<span class="cf">set</span>(node.id, []);',
      '  }',
      '  <span class="ck">for</span> (<span class="ck">const</span> node <span class="ck">of</span> nodes) {',
      '    <span class="ck">for</span> (<span class="ck">const</span> depId <span class="ck">of</span> node.deps) {',
      '      <span class="ck">const</span> list = dependents.<span class="cf">get</span>(depId);',
      '      <span class="ck">if</span> (!list) <span class="ck">throw new</span> <span class="ct">Error</span>(`Unknown dependency: ${depId} -&gt; ${node.id}`);',
      '      list.<span class="cf">push</span>(node);',
      '    }',
      '  }',
      '  <span class="ck">return</span> { order: [...byId.<span class="cf">values</span>()], indegree, dependents };',
      '}',
      '',
      '<span class="ck">async function</span> <span class="cf">runWithRetry</span>(stage: <span class="ct">StageNode</span>, digest: <span class="ct">CacheDigest</span>, limit: <span class="ct">number</span>): <span class="ct">Promise</span>&lt;<span class="ct">number</span>&gt; {',
      '  <span class="ck">let</span> attempt = <span class="cn">0</span>;',
      '  <span class="ck">let</span> lastErr: <span class="ct">unknown</span>;',
      '  <span class="ck">while</span> (attempt &lt;= limit) {',
      '    <span class="ck">try</span> {',
      '      <span class="ck">await</span> stage.<span class="cf">run</span>({ digest, attempt, signal: stage.abortSignal });',
      '      <span class="ck">return</span> attempt;',
      '    } <span class="ck">catch</span> (err) {',
      '      lastErr = err;',
      '      attempt++;',
      '      <span class="ck">if</span> (attempt &gt; limit || stage.abortSignal?.aborted) <span class="ck">break</span>;',
      '      <span class="ck">const</span> backoffMs = <span class="ct">Math</span>.<span class="cf">min</span>(<span class="cn">4000</span>, <span class="cn">120</span> * (<span class="cn">1</span> &lt;&lt; attempt));',
      '      <span class="ck">await new</span> <span class="ct">Promise</span>((r) =&gt; <span class="cf">setTimeout</span>(r, backoffMs));',
      '    }',
      '  }',
      '  <span class="ck">throw</span> lastErr;',
      '}',
      '',
      '<span class="ck">export async function</span> <span class="cf">executeDag</span>(nodes: <span class="ct">StageNode</span>[], opts: <span class="ct">SchedulerOptions</span>): <span class="ct">Promise</span>&lt;<span class="ct">TraceSpan</span>[]&gt; {',
      '  <span class="ck">const</span> plan = <span class="cf">buildGraphPlan</span>(nodes);',
      '  <span class="ck">const</span> ready: <span class="ct">StageNode</span>[] = [];',
      '  <span class="ck">const</span> spans: <span class="ct">TraceSpan</span>[] = [];',
      '  <span class="ck">const</span> active = <span class="ck">new</span> <span class="ct">Set</span>&lt;<span class="ct">Promise</span>&lt;<span class="ct">void</span>&gt;&gt;();',
      '  <span class="ck">let</span> aborted = <span class="ck">false</span>;',
      '',
      '  <span class="ck">for</span> (<span class="ck">const</span> node <span class="ck">of</span> plan.order) {',
      '    <span class="ck">if</span> ((plan.indegree.<span class="cf">get</span>(node.id) ?? <span class="cn">0</span>) === <span class="cn">0</span>) ready.<span class="cf">push</span>(node);',
      '  }',
      '',
      '  <span class="cc">// Drain frontier with bounded worker pool and content-addressed cache</span>',
      '  <span class="ck">while</span> (!aborted &amp;&amp; (ready.length &gt; <span class="cn">0</span> || active.size &gt; <span class="cn">0</span>)) {',
      '    <span class="ck">while</span> (!aborted &amp;&amp; ready.length &gt; <span class="cn">0</span> &amp;&amp; active.size &lt; opts.maxConcurrency) {',
      '      <span class="ck">const</span> stage = ready.<span class="cf">shift</span>()!;',
      '      <span class="ck">const</span> task = (<span class="ck">async</span> () =&gt; {',
      '        <span class="ck">const</span> t0 = performance.<span class="cf">now</span>();',
      '        <span class="ck">const</span> digest: <span class="ct">CacheDigest</span> = <span class="ck">await</span> <span class="cf">computeDigest</span>(stage.inputs);',
      '        <span class="ck">const</span> hit = opts.cacheMode !== <span class="cs">"off"</span> &amp;&amp; <span class="ck">await</span> <span class="cf">verifyArtifact</span>(digest);',
      '        <span class="ck">let</span> retries = <span class="cn">0</span>;',
      '        <span class="ck">if</span> (!hit) {',
      '          retries = <span class="ck">await</span> <span class="cf">runWithRetry</span>(stage, digest, opts.retryLimit);',
      '          <span class="ck">if</span> (opts.cacheMode !== <span class="cs">"off"</span>) <span class="ck">await</span> <span class="cf">writeManifest</span>(digest, stage.outputs);',
      '        }',
      '        <span class="ck">const</span> durationMs = <span class="ct">Math</span>.<span class="cf">round</span>(performance.<span class="cf">now</span>() - t0);',
      '        <span class="ck">const</span> span: <span class="ct">TraceSpan</span> = { id: stage.id, cached: hit, retries, ms: durationMs };',
      '        spans.<span class="cf">push</span>(span);',
      '        opts.collector?.<span class="cf">record</span>({ stageId: stage.id, ts: <span class="ct">Date</span>.<span class="cf">now</span>(), durationMs, cached: hit });',
      '        <span class="ck">for</span> (<span class="ck">const</span> next <span class="ck">of</span> plan.dependents.<span class="cf">get</span>(stage.id) ?? []) {',
      '          <span class="ck">const</span> rem = (plan.indegree.<span class="cf">get</span>(next.id) ?? <span class="cn">1</span>) - <span class="cn">1</span>;',
      '          plan.indegree.<span class="cf">set</span>(next.id, rem);',
      '          <span class="ck">if</span> (rem === <span class="cn">0</span>) ready.<span class="cf">push</span>(next);',
      '        }',
      '      })().<span class="cf">catch</span>((err) =&gt; {',
      '        <span class="ck">if</span> (opts.failFast) aborted = <span class="ck">true</span>;',
      '        <span class="ck">throw</span> err;',
      '      });',
      '      active.<span class="cf">add</span>(task);',
      '      task.<span class="cf">finally</span>(() =&gt; active.<span class="cf">delete</span>(task));',
      '    }',
      '    <span class="ck">if</span> (active.size &gt; <span class="cn">0</span>) <span class="ck">await</span> <span class="ct">Promise</span>.<span class="cf">race</span>(active);',
      '  }',
      '',
      '  <span class="ck">if</span> (spans.length !== nodes.length &amp;&amp; !aborted) {',
      '    <span class="ck">throw new</span> <span class="ct">Error</span>(`Cycle detected: settled ${spans.length}/${nodes.length} stages`);',
      '  }',
      '  <span class="ck">return</span> spans;',
      '}',
    ],
  },
  {
    name: "trace-collector.ts",
    path: "src/runtime/trace-collector.ts",
    startLine: 44,
    lines: [
      '<span class="ck">export interface</span> <span class="ct">MetricSample</span> {',
      '  <span class="ck">readonly</span> stageId: <span class="ct">string</span>;',
      '  <span class="ck">readonly</span> ts: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> durationMs: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> cached: <span class="ct">boolean</span>;',
      '}',
      '',
      '<span class="ck">export interface</span> <span class="ct">WindowReport</span> {',
      '  <span class="ck">readonly</span> count: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> hitRate: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> p50: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> p95: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> p99: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> dropped: <span class="ct">number</span>;',
      '}',
      '',
      '<span class="ck">function</span> <span class="cf">quantile</span>(sorted: <span class="ct">number</span>[], q: <span class="ct">number</span>): <span class="ct">number</span> {',
      '  <span class="ck">if</span> (sorted.length === <span class="cn">0</span>) <span class="ck">return</span> <span class="cn">0</span>;',
      '  <span class="ck">const</span> pos = (sorted.length - <span class="cn">1</span>) * q;',
      '  <span class="ck">const</span> base = <span class="ct">Math</span>.<span class="cf">floor</span>(pos);',
      '  <span class="ck">const</span> rest = pos - base;',
      '  <span class="ck">const</span> next = sorted[base + <span class="cn">1</span>] ?? sorted[base];',
      '  <span class="ck">return</span> <span class="ct">Math</span>.<span class="cf">round</span>(sorted[base] + rest * (next - sorted[base]));',
      '}',
      '',
      '<span class="ck">export class</span> <span class="ct">TraceCollector</span> {',
      '  <span class="ck">private readonly</span> ring: <span class="ct">MetricSample</span>[] = [];',
      '  <span class="ck">private readonly</span> byStage = <span class="ck">new</span> <span class="ct">Map</span>&lt;<span class="ct">string</span>, <span class="ct">number</span>[]&gt;();',
      '  <span class="ck">private</span> head = <span class="cn">0</span>;',
      '  <span class="ck">private</span> dropped = <span class="cn">0</span>;',
      '  <span class="ck">private</span> lastFlushTs = <span class="ct">Date</span>.<span class="cf">now</span>();',
      '',
      '  <span class="cf">constructor</span>(<span class="ck">private readonly</span> capacity = <span class="cn">2048</span>) {}',
      '',
      '  <span class="ck">public</span> <span class="cf">record</span>(span: <span class="ct">MetricSample</span>): <span class="ct">void</span> {',
      '    <span class="ck">if</span> (this.ring.length &lt; this.capacity) {',
      '      this.ring.<span class="cf">push</span>(span);',
      '    } <span class="ck">else</span> {',
      '      this.ring[this.head] = span;',
      '      this.head = (this.head + <span class="cn">1</span>) % this.capacity;',
      '      this.dropped++;',
      '    }',
      '    <span class="ck">const</span> bucket = this.byStage.<span class="cf">get</span>(span.stageId) ?? [];',
      '    bucket.<span class="cf">push</span>(span.durationMs);',
      '    <span class="ck">if</span> (bucket.length &gt; <span class="cn">128</span>) bucket.<span class="cf">shift</span>();',
      '    this.byStage.<span class="cf">set</span>(span.stageId, bucket);',
      '  }',
      '',
      '  <span class="cc">// Compute streaming percentiles over active sliding window</span>',
      '  <span class="ck">public</span> <span class="cf">summarize</span>(windowMs = <span class="cn">60_000</span>): <span class="ct">WindowReport</span> {',
      '    <span class="ck">const</span> cutoff = <span class="ct">Date</span>.<span class="cf">now</span>() - windowMs;',
      '    <span class="ck">const</span> recent = this.ring.<span class="cf">filter</span>((s) =&gt; s.ts &gt;= cutoff);',
      '    <span class="ck">const</span> values = recent.<span class="cf">map</span>((s) =&gt; s.durationMs).<span class="cf">sort</span>((a, b) =&gt; a - b);',
      '    <span class="ck">const</span> hits = recent.<span class="cf">reduce</span>((acc, s) =&gt; acc + (s.cached ? <span class="cn">1</span> : <span class="cn">0</span>), <span class="cn">0</span>);',
      '    <span class="ck">return</span> {',
      '      count: recent.length,',
      '      hitRate: recent.length ? <span class="ct">Number</span>((hits / recent.length).<span class="cf">toFixed</span>(<span class="cn">3</span>)) : <span class="cn">0</span>,',
      '      p50: <span class="cf">quantile</span>(values, <span class="cn">0.5</span>),',
      '      p95: <span class="cf">quantile</span>(values, <span class="cn">0.95</span>),',
      '      p99: <span class="cf">quantile</span>(values, <span class="cn">0.99</span>),',
      '      dropped: this.dropped,',
      '    };',
      '  }',
      '',
      '  <span class="ck">public</span> <span class="cf">slowestStages</span>(limit = <span class="cn">5</span>): <span class="ct">Array</span>&lt;{ id: <span class="ct">string</span>; avgMs: <span class="ct">number</span> }&gt; {',
      '    <span class="ck">const</span> rows: <span class="ct">Array</span>&lt;{ id: <span class="ct">string</span>; avgMs: <span class="ct">number</span> }&gt; = [];',
      '    <span class="ck">for</span> (<span class="ck">const</span> [id, samples] <span class="ck">of</span> this.byStage.<span class="cf">entries</span>()) {',
      '      <span class="ck">if</span> (samples.length === <span class="cn">0</span>) <span class="ck">continue</span>;',
      '      <span class="ck">const</span> sum = samples.<span class="cf">reduce</span>((a, b) =&gt; a + b, <span class="cn">0</span>);',
      '      rows.<span class="cf">push</span>({ id, avgMs: <span class="ct">Math</span>.<span class="cf">round</span>(sum / samples.length) });',
      '    }',
      '    <span class="ck">return</span> rows.<span class="cf">sort</span>((a, b) =&gt; b.avgMs - a.avgMs).<span class="cf">slice</span>(<span class="cn">0</span>, limit);',
      '  }',
      '',
      '  <span class="ck">public</span> <span class="cf">shouldFlush</span>(intervalMs = <span class="cn">15_000</span>): <span class="ct">boolean</span> {',
      '    <span class="ck">return</span> this.ring.length &gt; <span class="cn">0</span> &amp;&amp; (<span class="ct">Date</span>.<span class="cf">now</span>() - this.lastFlushTs) &gt;= intervalMs;',
      '  }',
      '',
      '  <span class="ck">public</span> <span class="cf">markFlushed</span>(): <span class="ct">void</span> {',
      '    this.lastFlushTs = <span class="ct">Date</span>.<span class="cf">now</span>();',
      '  }',
      '}',
    ],
  },
  {
    name: "artifact-store.ts",
    path: "src/cache/artifact-store.ts",
    startLine: 26,
    lines: [
      '<span class="ck">import</span> { <span class="cf">createHash</span> } <span class="ck">from</span> <span class="cs">"node:crypto"</span>;',
      '<span class="ck">import</span> fs <span class="ck">from</span> <span class="cs">"node:fs/promises"</span>;',
      '<span class="ck">import</span> path <span class="ck">from</span> <span class="cs">"node:path"</span>;',
      '',
      '<span class="ck">export interface</span> <span class="ct">ArtifactManifest</span> {',
      '  <span class="ck">readonly</span> digest: <span class="ct">string</span>;',
      '  <span class="ck">readonly</span> path: <span class="ct">string</span>;',
      '  <span class="ck">readonly</span> bytes: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> lastAccessMs: <span class="ct">number</span>;',
      '  <span class="ck">readonly</span> outputs: <span class="ct">string</span>[];',
      '}',
      '',
      '<span class="ck">const</span> CACHE_ROOT = process.env.BUILD_CACHE_DIR ?? <span class="cs">".cache/artifacts"</span>;',
      '',
      '<span class="ck">export async function</span> <span class="cf">computeDigest</span>(files: <span class="ct">string</span>[]): <span class="ct">Promise</span>&lt;<span class="ct">string</span>&gt; {',
      '  <span class="ck">const</span> hash = <span class="cf">createHash</span>(<span class="cs">"sha256"</span>);',
      '  <span class="ck">for</span> (<span class="ck">const</span> file <span class="ck">of</span> [...files].<span class="cf">sort</span>()) {',
      '    <span class="ck">const</span> stat = <span class="ck">await</span> fs.<span class="cf">stat</span>(file);',
      '    hash.<span class="cf">update</span>(`${file}:${stat.size}:${stat.mtimeMs}`);',
      '  }',
      '  <span class="ck">return</span> hash.<span class="cf">digest</span>(<span class="cs">"hex"</span>).<span class="cf">slice</span>(<span class="cn">0</span>, <span class="cn">16</span>);',
      '}',
      '',
      '<span class="ck">export async function</span> <span class="cf">verifyArtifact</span>(digest: <span class="ct">string</span>): <span class="ct">Promise</span>&lt;<span class="ct">boolean</span>&gt; {',
      '  <span class="ck">const</span> manifestPath = path.<span class="cf">join</span>(CACHE_ROOT, digest, <span class="cs">"manifest.json"</span>);',
      '  <span class="ck">try</span> {',
      '    <span class="ck">const</span> raw = <span class="ck">await</span> fs.<span class="cf">readFile</span>(manifestPath, <span class="cs">"utf8"</span>);',
      '    <span class="ck">const</span> meta = <span class="ct">JSON</span>.<span class="cf">parse</span>(raw) <span class="ck">as</span> <span class="ct">ArtifactManifest</span>;',
      '    <span class="ck">if</span> (meta.digest !== digest) <span class="ck">return false</span>;',
      '    <span class="ck">for</span> (<span class="ck">const</span> rel <span class="ck">of</span> meta.outputs) {',
      '      <span class="ck">await</span> fs.<span class="cf">access</span>(path.<span class="cf">join</span>(CACHE_ROOT, digest, rel));',
      '    }',
      '    <span class="ck">const</span> now = <span class="ck">new</span> <span class="ct">Date</span>();',
      '    <span class="ck">await</span> fs.<span class="cf">utimes</span>(manifestPath, now, now);',
      '    <span class="ck">return true</span>;',
      '  } <span class="ck">catch</span> {',
      '    <span class="ck">return false</span>;',
      '  }',
      '}',
      '',
      '<span class="ck">export async function</span> <span class="cf">writeManifest</span>(digest: <span class="ct">string</span>, outputs: <span class="ct">string</span>[]): <span class="ct">Promise</span>&lt;<span class="ct">void</span>&gt; {',
      '  <span class="ck">const</span> dir = path.<span class="cf">join</span>(CACHE_ROOT, digest);',
      '  <span class="ck">await</span> fs.<span class="cf">mkdir</span>(dir, { recursive: <span class="ck">true</span> });',
      '  <span class="ck">let</span> bytes = <span class="cn">0</span>;',
      '  <span class="ck">for</span> (<span class="ck">const</span> out <span class="ck">of</span> outputs) {',
      '    <span class="ck">const</span> st = <span class="ck">await</span> fs.<span class="cf">stat</span>(out).<span class="cf">catch</span>(() =&gt; <span class="ck">null</span>);',
      '    <span class="ck">if</span> (st) bytes += st.size;',
      '  }',
      '  <span class="ck">const</span> manifest: <span class="ct">ArtifactManifest</span> = {',
      '    digest, path: dir, bytes, lastAccessMs: <span class="ct">Date</span>.<span class="cf">now</span>(), outputs,',
      '  };',
      '  <span class="ck">const</span> tmp = path.<span class="cf">join</span>(dir, <span class="cs">".manifest.tmp"</span>);',
      '  <span class="ck">await</span> fs.<span class="cf">writeFile</span>(tmp, <span class="ct">JSON</span>.<span class="cf">stringify</span>(manifest, <span class="ck">null</span>, <span class="cn">2</span>));',
      '  <span class="ck">await</span> fs.<span class="cf">rename</span>(tmp, path.<span class="cf">join</span>(dir, <span class="cs">"manifest.json"</span>));',
      '}',
      '',
      '<span class="ck">async function</span> <span class="cf">listManifests</span>(rootDir: <span class="ct">string</span>): <span class="ct">Promise</span>&lt;<span class="ct">ArtifactManifest</span>[]&gt; {',
      '  <span class="ck">const</span> dirs = <span class="ck">await</span> fs.<span class="cf">readdir</span>(rootDir).<span class="cf">catch</span>(() =&gt; []);',
      '  <span class="ck">const</span> out: <span class="ct">ArtifactManifest</span>[] = [];',
      '  <span class="ck">for</span> (<span class="ck">const</span> d <span class="ck">of</span> dirs) {',
      '    <span class="ck">const</span> p = path.<span class="cf">join</span>(rootDir, d, <span class="cs">"manifest.json"</span>);',
      '    <span class="ck">const</span> raw = <span class="ck">await</span> fs.<span class="cf">readFile</span>(p, <span class="cs">"utf8"</span>).<span class="cf">catch</span>(() =&gt; <span class="ck">null</span>);',
      '    <span class="ck">if</span> (raw) out.<span class="cf">push</span>(<span class="ct">JSON</span>.<span class="cf">parse</span>(raw));',
      '  }',
      '  <span class="ck">return</span> out;',
      '}',
      '',
      '<span class="ck">export async function</span> <span class="cf">evictLruEntries</span>(rootDir: <span class="ct">string</span>, limitBytes: <span class="ct">number</span>): <span class="ct">Promise</span>&lt;<span class="ct">number</span>&gt; {',
      '  <span class="ck">const</span> entries = <span class="ck">await</span> <span class="cf">listManifests</span>(rootDir);',
      '  entries.<span class="cf">sort</span>((a, b) =&gt; a.lastAccessMs - b.lastAccessMs);',
      '  <span class="ck">let</span> total = entries.<span class="cf">reduce</span>((acc, e) =&gt; acc + e.bytes, <span class="cn">0</span>);',
      '  <span class="ck">let</span> removed = <span class="cn">0</span>;',
      '  <span class="ck">for</span> (<span class="ck">const</span> entry <span class="ck">of</span> entries) {',
      '    <span class="ck">if</span> (total &lt;= limitBytes) <span class="ck">break</span>;',
      '    <span class="ck">await</span> fs.<span class="cf">rm</span>(entry.path, { recursive: <span class="ck">true</span>, force: <span class="ck">true</span> });',
      '    total -= entry.bytes;',
      '    removed++;',
      '  }',
      '  <span class="ck">return</span> removed;',
      '}',
    ],
  },
];

function renderCodeCover() {
  const tabsEl = $("cc-files");
  const bodyEl = $("cc-body");
  if (!tabsEl || !bodyEl) return;
  const f = CODE_FILES[S.codeFileIdx % CODE_FILES.length];
  tabsEl.innerHTML = "";
  CODE_FILES.forEach((cf, idx) => {
    const t = document.createElement("span");
    t.className = "cc-tab" + (idx === S.codeFileIdx ? " on" : "");
    t.textContent = cf.name;
    t.title = cf.path;
    t.onclick = () => { S.codeFileIdx = idx; S.codeLine = 12; renderCodeCover(); };
    tabsEl.appendChild(t);
  });
  const curIdx = S.codeLine % f.lines.length;
  let html = "";
  for (let i = 0; i < f.lines.length; i++) {
    const lnNo = f.startLine + i;
    html += '<div class="cln' + (i === curIdx ? " cur" : "") + '">' +
      '<span class="lnno">' + lnNo + '</span>' +
      '<span class="src">' + (f.lines[i] || " ") + "</span></div>";
  }
  bodyEl.innerHTML = html;
  const curRow = bodyEl.querySelector(".cln.cur");
  if (curRow && bodyEl.clientHeight > 0) {
    const targetTop = Math.max(0, curRow.offsetTop - Math.floor(bodyEl.clientHeight * 0.42));
    bodyEl.scrollTop = targetTop;
  }
  const bp = $("cc-bp");
  if (bp) {
    const mem = (61.4 + ((S.codeLine * 1.7) % 14)).toFixed(1);
    bp.textContent = "● step · " + f.path + ":" + (f.startLine + curIdx) + " · heap=" + mem + "MB · 0 errors";
  }
}

function stepCodeCover() {
  const f = CODE_FILES[S.codeFileIdx % CODE_FILES.length];
  let next = (S.codeLine + 1) % f.lines.length;
  for (let tries = 0; tries < 4 && !f.lines[next]; tries++) next = (next + 1) % f.lines.length;
  S.codeLine = next;
  if (S.stealthLog) renderCodeCover();
}

function clearCurView() {
  const box = $("log");
  if (!box) return;
  box.querySelectorAll(".cur-view").forEach((el) => el.classList.remove("cur-view"));
}

function markCurViewSince(anchor) {
  const box = $("log");
  if (!box) return;
  let n = anchor ? anchor.nextElementSibling : box.firstElementChild;
  while (n) {
    if (!n.classList.contains("usr")) n.classList.add("cur-view");
    n = n.nextElementSibling;
  }
}

function syncStealthView() {
  const btn = $("btn-log");
  document.body.classList.remove("stealth-full", "stealth-compact");
  if (!S.stealthLog) {
    if (btn) {
      btn.classList.add("on");
      btn.textContent = "log●";
      btn.title = "点击隐藏打牌记录并覆盖代码 (l)";
    }
    scrollBottom();
    return;
  }
  if (btn) {
    btn.classList.remove("on");
    btn.textContent = "log";
    btn.title = "已隐匿打牌记录 · 点击或按 l 查看完整记录";
  }
  const inCombatFull = S.phase === "combat" && !S.stealthInspect;
  document.body.classList.add(inCombatFull ? "stealth-full" : "stealth-compact");
  renderCodeCover();
  if (!inCombatFull) scrollBottom();
}

function toggleStealthLog(forceState) {
  S.stealthLog = forceState != null ? Boolean(forceState) : !S.stealthLog;
  S.stealthInspect = false;
  try { localStorage.setItem("sts2_stealth_log", S.stealthLog ? "1" : "0"); } catch {}
  syncStealthView();
}

function persistPrefs(patch) {
  Object.assign(S.cfg, patch);
  api({ cmd: "set_prefs", prefs: patch }).catch(() => {});
}

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/* 清理游戏本地化文本里的 Godot BBCode 标签（如 [gold]...[/gold], [blue]...[/blue]） */
function stripRich(s) {
  return String(s == null ? "" : s)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\[\/?[a-zA-Z0-9_=#]+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function now() {
  const d = new Date();
  return (
    String(d.getHours()).padStart(2, "0") +
    ":" +
    String(d.getMinutes()).padStart(2, "0") +
    ":" +
    String(d.getSeconds()).padStart(2, "0")
  );
}

function line(tag, body, cls) {
  const el = document.createElement("div");
  el.className = "ln";
  el.innerHTML =
    '<span class="ts">' + now() + "</span>" +
    '<span class="tag ' + (cls || "t-io") + '">[' + tag + "]</span>" +
    '<span class="body">' + body + "</span>";
  $("log").appendChild(el);
  trim();
  return el;
}
function say(mark, body, cls) {
  const el = document.createElement("div");
  el.className = "ln";
  el.innerHTML =
    '<span class="' + (mark === "⏺" ? "dot" : "pipe") + '">' + mark + "</span>" +
    '<span class="body ' + (cls || "") + '">' + body + "</span>";
  $("log").appendChild(el);
  trim();
  return el;
}
function userLine(text) {
  const el = document.createElement("div");
  el.className = "ln usr";
  el.innerHTML = '<span class="gt">&gt;</span>' + esc(text);
  $("log").appendChild(el);
  trim();
}
let _scrollQueued = false;
function scrollBottom() {
  if (_scrollQueued) return;
  _scrollQueued = true;
  requestAnimationFrame(() => {
    const box = $("log");
    box.scrollTop = box.scrollHeight;
    _scrollQueued = false;
  });
}
function trim() {
  const box = $("log");
  while (box.childElementCount > 450) box.removeChild(box.firstChild);
  scrollBottom();
}

/* =========================================================
   卡牌珍稀度着色（白 / 蓝 / 金 / 紫）
   ========================================================= */
function rarityClass(rarity, type) {
  const r = String(rarity || "").toLowerCase();
  const t = String(type || "").toLowerCase();
  if (r === "curse" || t === "curse") return "rar-purple";
  if (r === "status" || t === "status") return "rar-status";
  if (r === "rare" || r === "ancient") return "rar-gold";
  if (r === "uncommon") return "rar-blue";
  if (r === "event" || r === "quest" || t === "quest") return "rar-event";
  return "rar-white"; // Basic / Common / Token / fallback
}

function rarityCn(rarity) {
  return {
    Basic: "基础", Common: "普通", Uncommon: "罕见", Rare: "稀有",
    Ancient: "先古", Event: "事件", Token: "衍生", Status: "状态",
    Curse: "诅咒", Quest: "任务",
  }[rarity] || rarity || "";
}

function upgText(c) {
  if (!c) return "";
  if (c.upgrade_level > 1) return "+" + c.upgrade_level;
  if (c.upgraded || c.upgrade_level === 1) return "+";
  return "";
}

function upgBadge(c) {
  const s = upgText(c);
  return s ? '<span class="upg">' + s + "</span>" : "";
}

function kwTitle(k) {
  const fromCat = S.catalog?.keywords?.[k]?.title;
  if (fromCat) return stripRich(fromCat);
  return {
    Exhaust: "消耗", Ethereal: "虚无", Innate: "固有", Retain: "保留",
    Unplayable: "不可用", XCost: "X费", Sly: "奇巧", Eternal: "永恒",
  }[k] || k;
}

function cardCostText(c, overrideCost) {
  if (c && c.costs_x) return "X费";
  if (overrideCost == null && Array.isArray(c?.keywords) && c.keywords.includes("Unplayable")) return "不可用";
  const v = overrideCost != null ? overrideCost : c?.cost;
  if (v != null && v < 0) return "不可用";
  return v != null ? v + "费" : "";
}

function kwDesc(k) {
  const fromCat = S.catalog?.keywords?.[k]?.description;
  if (fromCat) return stripRich(fromCat);
  return {
    Unplayable: "不能被打出。",
    Ethereal: "回合结束时若在手牌中，则被消耗。",
    Eternal: "不能从牌组中移除或变化。",
    Exhaust: "打出后消耗。",
    Innate: "每场战斗开始时位于手牌中。",
    Retain: "回合结束时不会被弃置。",
    Sly: "若在你的回合中被弃置，则免费打出。",
  }[k] || "";
}

function cardTagsHtml(c) {
  if (!c) return "";
  let h = "";
  if (c.replay_count > 0) {
    h += '<span class="tag-replay">重放×' + (c.replay_count + 1) + "</span>";
  }
  if (c.enchantment) {
    h += '<span class="tag-ench">' + esc(c.enchantment) + (c.enchantment_amount ? c.enchantment_amount : "") + "</span>";
  }
  if (c.affliction) {
    h += '<span class="tag-affl">' + esc(c.affliction) + (c.affliction_amount ? c.affliction_amount : "") + "</span>";
  }
  return h;
}

function formatUpgradeDiff(c) {
  const u = c?.after_upgrade;
  if (!u) return "";
  const diffs = [];
  if (!c.costs_x && u.cost != null && c.cost != null && u.cost !== c.cost) {
    diffs.push(c.cost + "费→" + u.cost + "费");
  }
  const s0 = c.stats || {}, s1 = u.stats || {};
  const keys = Array.from(new Set([...Object.keys(s0), ...Object.keys(s1)]));
  keys.forEach((k) => {
    if (k === "calculateddamage" && (s0.damage != null || s1.damage != null)) return;
    if (s0[k] !== s1[k] && s1[k] != null) {
      const bit = STAT_BITS.find((b) => b[0] === k);
      const unit = bit ? bit[1] : "";
      diffs.push((s0[k] != null ? s0[k] + "→" : "+") + s1[k] + unit);
    }
  });
  (u.added_keywords || []).forEach((k) => diffs.push("+" + kwTitle(k)));
  (u.removed_keywords || []).forEach((k) => diffs.push("-" + kwTitle(k)));
  return diffs.join(" · ");
}

function cardTipHtml(c, overrideCost) {
  const rc = rarityClass(c.rarity, c.type);
  const starStr = c.star_cost ? "·" + c.star_cost + "★" : "";
  const costStr = cardCostText(c, overrideCost);
  let html = '<div class="tt"><span class="' + rc + '">' + esc(c.name) + "</span>" + upgBadge(c) +
    (costStr ? " · " + costStr + starStr : "") +
    " · " + esc(rarityCn(c.rarity)) + "/" + esc(TYPE_CN[c.type] || c.type) + "</div>" +
    '<div class="td">' + esc(fillVars(c.description, c.stats, { upgraded: c.upgraded })) + "</div>";
  const extras = [];
  if (c.replay_count > 0) extras.push('<span class="c">重放×' + (c.replay_count + 1) + "（本牌将额外打出 " + c.replay_count + " 次）</span>");
  if (c.enchantment) {
    extras.push('<span class="y">附魔「' + esc(c.enchantment) + (c.enchantment_amount ? " " + c.enchantment_amount : "") + "」</span>" +
      (c.enchantment_desc ? " " + esc(stripRich(c.enchantment_desc)) : ""));
  }
  if (c.affliction) {
    extras.push('<span class="r">折磨「' + esc(c.affliction) + (c.affliction_amount ? " " + c.affliction_amount : "") + "」</span>" +
      (c.affliction_desc ? " " + esc(stripRich(c.affliction_desc)) : ""));
  }
  const upgDiff = formatUpgradeDiff(c);
  if (upgDiff) extras.push('<span class="g">升级后: ' + esc(upgDiff) + "</span>");
  if (extras.length) html += '<div class="tp">' + extras.join("\n") + "</div>";
  return html;
}

function cardStatDynamicHtml(c, tgtIdx) {
  const s = c.stats || {};
  const out = [];
  const seen = {};

  // 优先用引擎实时计算好的 damage_by_target（已计入力量/虚弱/目标易伤/遗物加成）
  let dynDmgUsed = false;
  if (Array.isArray(c.damage_by_target) && c.damage_by_target.length) {
    const row = c.damage_by_target.find((r) => r.target_index === tgtIdx) || c.damage_by_target[0];
    if (row && row.damage != null) {
      const baseDmg = s.damage ?? s.calculateddamage;
      const cls = baseDmg != null ? (row.damage > baseDmg ? "dmg-up" : row.damage < baseDmg ? "dmg-dn" : "") : "";
      const txt = row.repeat && row.repeat > 1 ? (row.damage + "×" + row.repeat + "伤") : (row.damage + "伤");
      out.push(cls ? '<span class="' + cls + '">' + txt + "</span>" : txt);
      dynDmgUsed = true;
    }
  }

  STAT_BITS.forEach(([k, unit]) => {
    if (s[k] == null) return;
    if (dynDmgUsed && (k === "damage" || k === "calculateddamage" || k === "repeat")) return;
    if (k === "calculateddamage" && s.damage != null) return;
    const label = unit === "伤" ? s[k] + "伤" : s[k] + unit;
    if (seen[label]) return;
    seen[label] = 1;
    out.push(esc(label));
  });
  return out.join("·");
}

function cardNameHtml(c) {
  const rc = rarityClass(c.rarity, c.type);
  return '<span class="' + rc + '">' + esc(c.name) + "</span>" + upgBadge(c);
}

/* =========================================================
   渲染辅助
   ========================================================= */
const NODE_NAME = {
  Monster: "战斗", Elite: "精英", RestSite: "休息", Rest: "休息", Shop: "商店",
  Treasure: "宝箱", Event: "事件", Boss: "Boss", Ancient: "事件", Unknown: "事件",
};
const NODE_CHAR = {
  Monster: "*", Elite: "E", RestSite: "+", Rest: "+", Shop: "$",
  Treasure: "%", Event: "?", Boss: "B", Ancient: "?", Unknown: "?",
};
const NODE_CN = NODE_NAME;

function isLightTheme() {
  return document.documentElement.getAttribute("data-theme") === "light";
}

function getNodePalette(type) {
  const light = isLightTheme();
  const darkMap = {
    Monster:  { fg: "#bcc5cf", bd: "#4c5764", bg: "#14181e" },
    Elite:    { fg: "#e57d7d", bd: "#874347", bg: "#1f1417" },
    RestSite: { fg: "#4ce6e0", bd: "#2a9d9f", bg: "#0e282b" },
    Rest:     { fg: "#4ce6e0", bd: "#2a9d9f", bg: "#0e282b" },
    Shop:     { fg: "#8ec97a", bd: "#3e693c", bg: "#121d15" },
    Treasure: { fg: "#e8be6d", bd: "#7a6330", bg: "#1e1a11" },
    Event:    { fg: "#b09ff2", bd: "#564982", bg: "#171423" },
    Ancient:  { fg: "#b09ff2", bd: "#564982", bg: "#171423" },
    Unknown:  { fg: "#b09ff2", bd: "#564982", bg: "#171423" },
    Boss:     { fg: "#f08585", bd: "#9a474c", bg: "#221316" },
  };
  const lightMap = {
    Monster:  { fg: "#334155", bd: "#94a3b8", bg: "#f8fafc" },
    Elite:    { fg: "#b91c1c", bd: "#dc2626", bg: "#fef2f2" },
    RestSite: { fg: "#0f766e", bd: "#14b8a6", bg: "#ccfbf1" },
    Rest:     { fg: "#0f766e", bd: "#14b8a6", bg: "#ccfbf1" },
    Shop:     { fg: "#15803d", bd: "#4ade80", bg: "#f0fdf4" },
    Treasure: { fg: "#a16207", bd: "#eab308", bg: "#fefce8" },
    Event:    { fg: "#6d28d9", bd: "#a78bfa", bg: "#f5f3ff" },
    Ancient:  { fg: "#6d28d9", bd: "#a78bfa", bg: "#f5f3ff" },
    Unknown:  { fg: "#6d28d9", bd: "#a78bfa", bg: "#f5f3ff" },
    Boss:     { fg: "#991b1b", bd: "#ef4444", bg: "#fee2e2" },
  };
  const table = light ? lightMap : darkMap;
  return table[type] || table.Monster;
}

function splitTopPipe(str) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "|" && depth === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

function fillVars(text, vars, ctx) {
  const clean = stripRich(text);
  const lower = {};
  if (vars) Object.keys(vars).forEach((k) => { lower[k.toLowerCase()] = vars[k]; });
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
  const isUpgraded = Boolean(ctx?.upgraded);
  const inCombat = ctx?.inCombat != null ? Boolean(ctx.inCombat) : (S.st?.decision === "combat_play");
  const fmtPlain = (v) => (typeof v === "number" ? String(Math.trunc(v)) : String(v));
  const isTruthy = (v) => {
    if (v === undefined || v === null || v === false || v === "" || v === 0) return false;
    if (typeof v === "string" && (v === "0" || v.toLowerCase() === "false")) return false;
    return true;
  };

  function evalTpl(s, depth = 0, scopeVal = undefined) {
    if (depth > 8 || !s || !s.includes("{")) return s;
    let out = "";
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf("{", i);
      if (open < 0) { out += s.slice(i); break; }
      out += s.slice(i, open);
      let d = 1, j = open + 1;
      while (j < s.length && d > 0) {
        if (s[j] === "{") d++;
        else if (s[j] === "}") d--;
        j++;
      }
      if (d !== 0) { out += s.slice(open); break; }
      const inner = s.slice(open + 1, j - 1);
      const colon = inner.indexOf(":");
      const key = colon < 0 ? inner : inner.slice(0, colon);
      const fmt = colon < 0 ? "" : inner.slice(colon + 1);
      let val = key === "" ? scopeVal : getVal(key);

      if (key === "IfUpgraded") {
        const body = fmt.startsWith("show:") ? fmt.slice(5) : fmt;
        const br = splitTopPipe(body);
        out += evalTpl(isUpgraded ? (br[0] || "") : (br[1] || ""), depth + 1, isUpgraded);
      } else if (key === "InCombat") {
        const body = fmt.startsWith("show:") ? fmt.slice(5) : fmt;
        const br = splitTopPipe(body);
        out += evalTpl(inCombat ? (br[0] || "") : (br[1] || ""), depth + 1, inCombat);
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
        } else {
          out += val != null ? fmtPlain(val) : s.slice(open, j);
        }
      } else if (fmt.startsWith("cond:")) {
        const br = splitTopPipe(fmt.slice(5));
        out += evalTpl(isTruthy(val) ? (br[0] || "") : (br[1] || ""), depth + 1, val);
      } else if (fmt.startsWith("energyIcons")) {
        const em = fmt.match(/energyIcons\((\d+)\)/);
        const cnt = val != null ? Math.trunc(Number(val)) : (em ? em[1] : null);
        out += cnt != null ? cnt + "点能量" : "能量";
      } else if (fmt.startsWith("starIcons")) {
        const sm = fmt.match(/starIcons\((\d+)\)/);
        const cnt = val != null ? Math.trunc(Number(val)) : (sm ? sm[1] : null);
        out += cnt != null ? cnt + "★" : "★";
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
          else if (key === "IsTargeting") val = inCombat;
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
  }

  return evalTpl(clean).replace(/\s{2,}/g, " ").trim();
}

function bar(cur, max, w = 8, extraCls = "") {
  const n = Math.max(0, Math.min(w, Math.round((cur / Math.max(1, max)) * w)));
  const cls = extraCls ? "bar " + extraCls : "bar";
  return (
    '<span class="' + cls + '">' + "█".repeat(n) + "</span>" +
    '<span class="dim" style="opacity:.3">' + "░".repeat(w - n) + "</span>"
  );
}

function getCardDamageForEnemy(card, enemyIdx, st) {
  if (!card || !Array.isArray(card.damage_by_target) || !card.damage_by_target.length) return 0;
  const row = card.damage_by_target.find((r) => r.target_index === enemyIdx);
  if (!row || row.damage == null) return 0;
  let dmg = row.total_damage != null ? row.total_damage : (row.damage * (row.repeat || 1));
  if (card.costs_x && st?.energy != null) {
    // X-cost cards scale by current energy when damage_by_target reports per-hit damage
    if (row.repeat == null && row.total_damage == null) dmg = row.damage * Math.max(0, st.energy);
  }
  const replayMult = (card.replay_count || 0) + 1;
  return Math.max(0, dmg * replayMult);
}

function computeEnemyLethal(e, enemyIdx, st, hoverCardIdx = -1) {
  if (!e || e.hp <= 0) return { barCls: "", tagHtml: "", hoverKill: false };
  const poisonDmg = e.poison_damage || 0;
  const doomAmt = e.doom_amount || 0;
  const poisonLethal = Boolean(e.poison_lethal || (poisonDmg > 0 && poisonDmg >= e.hp));
  const doomLethal = Boolean(e.doom_lethal || (doomAmt > 0 && (e.hp - poisonDmg) <= doomAmt));

  const effHp = e.hp + (e.block || 0);
  const hand = st?.hand || [];
  const energy = Math.max(0, st?.energy ?? 0);
  const stars = Math.max(0, st?.stars ?? 0);

  // Check if the currently hovered hand card alone kills this enemy
  let hoverKill = false;
  let hoverDirectKill = false;
  if (hoverCardIdx >= 0 && hand[hoverCardIdx]) {
    const hc = hand[hoverCardIdx];
    const hcCost = hc.costs_x ? 0 : Math.max(0, hc.cost ?? 0);
    const hcStars = hc.star_cost || 0;
    if (hc.can_play !== false && hcCost <= energy && hcStars <= stars) {
      const hdmg = getCardDamageForEnemy(hc, enemyIdx, st);
      if (hdmg > 0) {
        if (hdmg >= effHp) { hoverKill = true; hoverDirectKill = true; }
        else {
          const hpAfter = e.hp - Math.max(0, hdmg - (e.block || 0));
          if ((poisonDmg > 0 && hpAfter <= poisonDmg) || (doomAmt > 0 && (hpAfter - poisonDmg) <= doomAmt)) {
            hoverKill = true;
          }
        }
      }
    }
  }

  // Exact 0-1 knapsack DP over playable cards in hand within current energy
  const dp = new Array(energy + 1).fill(0);
  let freeDmg = 0;
  for (const c of hand) {
    if (c.can_play === false) continue;
    if ((c.star_cost || 0) > stars) continue;
    const dmg = getCardDamageForEnemy(c, enemyIdx, st);
    if (dmg <= 0) continue;
    const cost = c.costs_x ? energy : Math.max(0, c.cost ?? 0);
    if (cost > energy) continue;
    if (cost === 0) {
      freeDmg += dmg;
    } else {
      for (let en = energy; en >= cost; en--) {
        if (dp[en - cost] + dmg > dp[en]) dp[en] = dp[en - cost] + dmg;
      }
    }
  }
  const maxBurst = freeDmg + dp[energy];
  const directLethal = maxBurst >= effHp;
  const hpAfterBurst = e.hp - Math.max(0, maxBurst - (e.block || 0));
  const comboPoisonKill = !poisonLethal && poisonDmg > 0 && maxBurst > 0 && hpAfterBurst <= poisonDmg;
  const comboDoomKill = !doomLethal && doomAmt > 0 && maxBurst > 0 && (hpAfterBurst - poisonDmg) <= doomAmt;

  if (hoverDirectKill) {
    return { barCls: "bar-lethal", tagHtml: '<span class="kill-tag kill-lethal">单卡斩</span>', hoverKill: true };
  }
  if (poisonLethal) {
    return { barCls: "bar-poison", tagHtml: '<span class="kill-tag kill-poison">毒杀</span>', hoverKill };
  }
  if (doomLethal) {
    return { barCls: "bar-doom", tagHtml: '<span class="kill-tag kill-doom">灾厄杀</span>', hoverKill };
  }
  if (directLethal) {
    return { barCls: "bar-lethal", tagHtml: '<span class="kill-tag kill-lethal">可斩杀</span>', hoverKill };
  }
  if (hoverKill || comboPoisonKill || comboDoomKill) {
    const lbl = hoverKill ? "单卡补斩" : comboPoisonKill ? "补毒斩" : "补灾斩";
    return { barCls: "bar-combo", tagHtml: '<span class="kill-tag kill-combo">' + lbl + "</span>", hoverKill };
  }
  return { barCls: "", tagHtml: "", hoverKill: false };
}
function pips(cur, max) {
  let s = "";
  const total = Math.max(cur, max);
  for (let i = 0; i < total; i++) s += i < cur ? "●" : "○";
  return '<span class="pips">' + s + "</span>";
}

const KEYWORD_CN = {
  Exhaust: "消耗", Ethereal: "虚无", Innate: "固有", Retain: "保留",
  Unplayable: "不可用", XCost: "X费", Sly: "诡计", Eternal: "永恒",
};
const TYPE_CN = { Attack: "攻击", Skill: "技能", Power: "能力", Status: "状态", Curse: "诅咒", Basic: "基础", Quest: "任务" };
const STAT_BITS = [
  ["damage", "伤"], ["calculateddamage", "伤"], ["block", "挡"],
  ["vulnerablepower", "易伤"], ["weakpower", "虚弱"], ["strengthpower", "力量"],
  ["dexteritypower", "敏捷"], ["focuspower", "集中"],
  ["cards", "抽"], ["energy", "+能"], ["stars", "+星"],
  ["magicnumber", "次"], ["repeat", "次"],
  ["hppower", "回血"], ["poisonpower", "毒"], ["doompower", "灾厄"],
  ["ostydamage", "奥伤"],
];

function cardStat(c) {
  const s = c.stats || {};
  const out = [];
  const seen = {};
  STAT_BITS.forEach(([k, unit]) => {
    if (s[k] == null) return;
    if (k === "calculateddamage" && s.damage != null) return;
    const label = unit === "伤" ? s[k] + "伤" : s[k] + unit;
    if (seen[label]) return;
    seen[label] = 1;
    out.push(label);
  });
  return out.join("·");
}

function intentOne(it) {
  const t = String(it.type || "");
  const dmg = it.damage != null ? it.damage : "?";
  const hitStr = it.hits && it.hits > 1 ? dmg + "×" + it.hits : String(dmg);
  if (t === "Attack") return '<span class="r">攻' + hitStr + "</span>";
  if (t === "Defend") return '<span class="b">防' + (it.block || "") + "</span>";
  if (t === "Buff") return '<span class="y">增益</span>';
  if (t === "Debuff") return '<span class="p">削弱</span>';
  if (t === "Heal") return '<span class="g">治疗</span>';
  if (/Status/i.test(t)) return '<span class="p">塞牌</span>';
  if (/Attack|DeathBlow/i.test(t)) return '<span class="r">攻' + hitStr + "</span>";
  if (/Defend|Block|Blocking/i.test(t)) return '<span class="b">防</span>';
  if (/Stun/i.test(t)) return '<span class="y">眩晕</span>';
  if (/Escape/i.test(t)) return '<span class="y">逃跑</span>';
  if (/Summon/i.test(t)) return '<span class="y">召唤</span>';
  if (/Sleep/i.test(t)) return '<span class="dim">睡眠</span>';
  return '<span class="dim">—</span>';
}
function intentTxt(e) {
  return ((e && e.intents) || []).map(intentOne).join(" ") || '<span class="dim">—</span>';
}
function intentPlain(e) {
  return ((e && e.intents) || []).map((it) => {
    const t = String(it.type || "");
    const dmg = it.damage != null ? it.damage : "?";
    const hitStr = it.hits && it.hits > 1 ? dmg + "x" + it.hits : String(dmg);
    if (t === "Attack") return "攻" + hitStr;
    if (t === "Defend") return "防";
    if (t === "Buff") return "增益";
    if (t === "Debuff") return "削弱";
    if (/Status/i.test(t)) return "塞牌";
    if (/Attack/i.test(t)) return "攻" + hitStr;
    return "—";
  }).join("+");
}

function renderPowersHtml(powers) {
  if (!powers || !powers.length) return "";
  return powers.map((pw) => {
    const tip = '<div class="tt">' + esc(pw.name) + (pw.amount ? " (" + pw.amount + ")" : "") +
      '</div><div class="td">' + esc(stripRich(pw.description || "")) + "</div>";
    return '<span class="pwr" data-tip="' + tip.replace(/"/g, "&quot;") + '">' +
      esc(pw.name) + (pw.amount ? pw.amount : "") + "</span>";
  }).join("");
}

function clampTargetIdx(enemies) {
  if (!enemies || !enemies.length) { S.targetIdx = 0; return 0; }
  if (S.targetIdx >= 0 && S.targetIdx < enemies.length && enemies[S.targetIdx].hp > 0) {
    return S.targetIdx;
  }
  const firstAlive = enemies.findIndex((e) => e.hp > 0);
  S.targetIdx = firstAlive >= 0 ? firstAlive : 0;
  return S.targetIdx;
}

function getCatalogCharacters() {
  return S.catalog?.characters || [];
}
function getCatalogModes() {
  return S.catalog?.game_modes || [];
}
function getMaxAscension() {
  return S.catalog?.max_ascension ?? 10;
}
function getAscInfo(level) {
  return (S.catalog?.ascensions || []).find((a) => a.level === level) || null;
}
function getModeTitle(modeId) {
  const m = getCatalogModes().find((x) => x.id.toLowerCase() === String(modeId || "").toLowerCase());
  return m ? stripRich(m.title) : (modeId || "Standard");
}

function findCharacter(query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return null;
  const chars = getCatalogCharacters();
  for (const ch of chars) {
    if (ch.id.toLowerCase() === q || (ch.entry || "").toLowerCase() === q) return ch;
    if ((ch.name || "").toLowerCase() === q || (ch.short_name || "").toLowerCase() === q) return ch;
    if ((ch.name || "").includes(query)) return ch;
  }
  return null;
}

function syncUndoButtons(meta) {
  const depth = meta?.undo_depth || 0;
  const btnUndo = $("btn-undo");
  const btnRetry = $("btn-retry");
  const btnBack = $("btn-back");
  btnUndo.textContent = depth > 0 ? "undo(" + depth + ")" : "undo";
  btnUndo.classList.toggle("ready", depth > 0);
  btnUndo.disabled = !meta?.can_undo;
  btnRetry.disabled = !meta?.can_retry;
  btnBack.disabled = !meta?.can_back_map;
}

/* =========================================================
   底部常驻状态栏
   ========================================================= */
function renderFoeLine(st, enemies, multi, tgt, hoverCardIdx = -1) {
  $("foe-line").innerHTML = '<span class="dim">foe    </span>' +
    enemies.map((e, i) => {
      const dead = e.hp <= 0;
      const isTgt = multi && i === tgt && !dead;
      const pwrHtml = renderPowersHtml(e.powers);
      const lth = dead ? { barCls: "", tagHtml: "", hoverKill: false } : computeEnemyLethal(e, i, st, hoverCardIdx);
      const hpNumCls = dead ? "dim" : (lth.barCls || (multi ? "r" : ""));
      const head = (isTgt ? '<span class="o">▸</span>' : "") +
        (multi ? '<span class="dim">' + ("①②③④⑤⑥"[i] || (i + 1)) + "</span>" : "") +
        '<span class="' + (dead ? "dim" : "") + '">' + esc(e.name) + "</span>";
      const inner = multi
        ? head + " " + bar(e.hp, e.max_hp, 5, lth.barCls) + ' <span class="' + hpNumCls + '">' + e.hp + "</span>/" + e.max_hp +
          (e.block ? ' <span class="b">(' + e.block + ")</span>" : "") + lth.tagHtml + " " + intentTxt(e) + pwrHtml
        : head + "  hp " + bar(e.hp, e.max_hp, 8, lth.barCls) + ' <b class="' + hpNumCls + '">' + e.hp + "/" + e.max_hp + "</b>" +
          (e.block ? '  <span class="b">blk ' + e.block + "</span>" : "") + lth.tagHtml +
          '  <span class="dim">intent</span> ' + intentTxt(e) + pwrHtml;
      return '<span class="foe-item' + (isTgt ? " tgt" : "") + (lth.hoverKill ? " kill-hover" : "") + '" data-enemy-idx="' + i + '">' + inner + "</span>";
    }).join("  ");
}

function renderPanel(st) {
  syncUndoButtons(st?._meta || S.runMeta);

  if (S.phase === "setup" && (!st || !st.player)) {
    $("hdr-sub").textContent = "idle · profile setup";
    const modeLabel = getModeTitle(S.cfg.gameMode) + (S.cfg.isCustom ? "+自定义" : "");
    $("self-line").innerHTML = '<span class="dim">setup  </span>' +
      '<span>选择人物开局</span>  <span class="p">' + esc(modeLabel) +
      '</span>  <span class="o">A' + S.cfg.ascension +
      '</span>  <span class="dim">· 1–' + Math.max(6, getCatalogCharacters().length) + " 选角 · -/+ 调进阶</span>";
    $("row-foe").style.display = "none";
    $("row-mech").style.display = "none";
    $("row-relic").style.display = "none";
    $("row-potion").style.display = "none";
    $("row-piles").style.display = "none";
    $("pile-drawer").style.display = "none";
    S.pileTab = null;
    S.pileData = null;
    $("hand").innerHTML = "";
    return;
  }

  st = st || {};
  const p = st.player || {};
  const enemies = st.enemies || [];
  const isCombat = st.decision === "combat_play";
  const asc = st.context?.ascension ?? S.runMeta?.ascension ?? S.cfg.ascension;
  const gMode = st.context?.game_mode || S.runMeta?.gameMode || S.cfg.gameMode;
  const modeTag = gMode && gMode !== "Standard" ? getModeTitle(gMode) + "·" : "";

  if (st.context) {
    $("hdr-sub").textContent =
      "stage " + st.context.act + "." + st.context.floor + " · " + modeTag + "A" + asc;
  }

  let self = '<span class="dim">self   </span>' +
    "<b>" + esc(p.name || "—") + "</b>" +
    ' <span class="o">[' + esc(modeTag) + "A" + asc + "]</span>" +
    "  hp " + bar(p.hp || 0, p.max_hp || 1) + " <b>" +
    (p.hp || 0) + "/" + (p.max_hp || 0) + "</b>";
  if (p.block) self += '  <span class="b">blk ' + p.block + "</span>";
  if (isCombat) {
    self += "  energy " + pips(st.energy || 0, st.max_energy || 0);
    if (st.stars != null) self += '  <span class="y">★' + st.stars + "</span>";
    if (st.osty) {
      self += st.osty.alive
        ? '  <span class="p">' + esc(st.osty.name || "奥斯提") + " " + st.osty.hp + "/" + st.osty.max_hp +
          (st.osty.block ? "(" + st.osty.block + ")" : "") + "</span>"
        : '  <span class="dim">奥斯提(阵亡)</span>';
    }
    self += '  <span class="dim">r' + (st.round || 0) + "</span>";
    // 汇总本回合所有存活敌人的合计来袭伤害 vs 当前格挡（显式按攻击意图类型过滤）
    let totalInc = 0;
    for (const en of enemies) {
      if (!en || en.hp <= 0) continue;
      for (const it of (en.intents || [])) {
        if (!/attack|deathblow/i.test(it.type || "")) continue;
        if (it.total_damage != null) totalInc += it.total_damage;
        else if (it.damage != null) totalInc += it.damage * (it.hits || 1);
      }
    }
    if (totalInc > 0) {
      const blk = p.block || 0;
      const pierce = Math.max(0, totalInc - blk);
      self += pierce === 0
        ? '<span class="inc-safe">来袭' + totalInc + "(已全挡)</span>"
        : '<span class="inc-dmg">来袭' + totalInc + "(穿防-" + pierce + ")</span>";
    }
    if (st.player_powers && st.player_powers.length) self += " " + renderPowersHtml(st.player_powers);
  } else {
    self += '  <span class="y">' + (p.gold || 0) + "g</span>" +
      (st.context ? '  <span class="dim">act ' + st.context.act + " · F" + st.context.floor +
        (st.context.boss?.name ? " · boss " + esc(st.context.boss.name) +
          (st.context.second_boss?.name ? " → " + esc(st.context.second_boss.name) : "") : "") + "</span>" : "");
  }
  $("self-line").innerHTML = self;

  /* --- foe --- */
  if (isCombat && enemies.length) {
    const multi = enemies.length > 1;
    const tgt = clampTargetIdx(enemies);
    $("row-foe").style.display = "";
    renderFoeLine(st, enemies, multi, tgt, S.hoverCardIdx ?? -1);
  } else {
    const phaseTxt = {
      setup: "setup · 选择角色 / 模式 / 进阶开局",
      reward: "reward · 选一张牌带进下一场",
      event: "event · 选择要继续的分支（输入 tr 可预览变化牌结果）",
      map: "map · 点击地图节点或按 1–9 前进（m 重绘全图）",
      rest: "rest · 休息点",
      shop: "shop · 商店",
      select: "select · 点牌选择，Enter 确认",
      bundle: "select · 选一包",
      over: "run over · 按 n 或点 new 选人重开",
    }[S.phase] || "";
    $("row-foe").style.display = phaseTxt ? "" : "none";
    $("foe-line").innerHTML = '<span class="dim">' + esc(phaseTxt) +
      (S.sel && S.sel.length ? "  ·  " + S.sel.length + " options" : "") + "</span>";
  }

  /* --- character mechanics row: Defect Orbs / Fool Arrows --- */
  const mechParts = [];
  if (isCombat && (st.orb_slots || (st.orbs && st.orbs.length))) {
    const orbs = st.orbs || [];
    const slots = Math.max(st.orb_slots || 0, orbs.length);
    const items = [];
    for (let i = 0; i < slots; i++) {
      const o = orbs[i];
      if (o) {
        const tip = '<div class="tt">' + esc(o.name) + '</div><div class="td">被动 ' + o.passive + " · 激发 " + o.evoke + "</div>";
        items.push('<span class="orb orb-' + esc(o.type || "") + '" data-tip="' + tip.replace(/"/g, "&quot;") + '">[' + esc(o.name) + " " + o.passive + "/" + o.evoke + "]</span>");
      } else {
        items.push('<span class="orb orb-empty">[·]</span>');
      }
    }
    mechParts.push('<span class="dim">orbs   </span>' + items.join(""));
  }
  if (isCombat && (st.arrow_slots || (st.arrows && st.arrows.length))) {
    const arrows = st.arrows || [];
    const aItems = arrows.map((a) =>
      '<span class="orb ' + (a.available ? "arrow-ok" : "arrow-used") + '">' +
      (a.available ? "[箭:就绪]" : "[箭:" + esc(a.status || "已射") + "]") + "</span>"
    );
    mechParts.push('<span class="dim">arrows </span>' + aItems.join("") +
      '<span class="dim">(' + (st.available_arrows ?? 0) + "/" + (st.arrow_slots ?? arrows.length) + ")</span>");
  }
  $("row-mech").style.display = mechParts.length ? "" : "none";
  $("mech-line").innerHTML = mechParts.join("   ");

  /* --- relic（带计数、激活高亮、已耗尽态） --- */
  const relics = p.relics || [];
  $("row-relic").style.display = relics.length ? "" : "none";
  $("relic-line").innerHTML = '<span class="dim">relic  </span>' +
    relics.map((r) => {
      const cntTxt = r.show_counter && r.counter != null ? "(" + r.counter + ")" : "";
      const stTxt = r.used_up || r.status === "Disabled" ? " · 已耗尽" : r.status === "Active" ? " · 就绪" : "";
      const tip = '<div class="tt">' + esc(r.name) + esc(cntTxt) + esc(stTxt) +
        '</div><div class="td">' + esc(fillVars(r.description, r.vars)) + "</div>";
      const cls = "y relic" +
        (r.used_up || r.status === "Disabled" ? " relic-used" : r.status === "Active" ? " relic-active" : "");
      return '<span class="' + cls + '" data-tip="' + tip.replace(/"/g, "&quot;") + '">' +
        esc(r.name) + (cntTxt ? '<span class="relic-cnt">' + esc(cntTxt) + "</span>" : "") + "</span>";
    }).join(" · ");

  /* --- potion（区分 CombatOnly/AnyTime/Automatic + 悬停实时 RNG Peek + 丢弃按钮） --- */
  const potions = p.potions || [];
  const maxPots = p.max_potion_slots || Math.max(potions.length, 2);
  $("row-potion").style.display = potions.length ? "" : "none";
  $("potion-line").innerHTML = '<span class="dim">potion(' + potions.length + "/" + maxPots + ") </span>" +
    potions.map((pt, i) => {
      const usage = pt.usage || "CombatOnly";
      const usableNow = usage === "AnyTime" || (isCombat && usage !== "Automatic" && usage !== "None");
      const usageHint = usage === "Automatic" ? " · 自动触发" : (usage === "AnyTime" ? " · 随时可用" : (!isCombat ? " · 仅限战斗中使用" : ""));
      const ptip = '<div class="tt">' + esc(pt.name) + '<span class="dim">' + esc(usageHint) +
        '</span></div><div class="td">' + esc(fillVars(pt.description, pt.vars)) + "</div>";
      const cls = "potion" + (usableNow ? "" : " potion-off");
      return '<span class="potion-wrap"><span class="' + cls + '" data-potion="' + i + '" data-peek-potion="' + i + '" data-tip="' +
        ptip.replace(/"/g, "&quot;") + '">[p' + i + "]" + esc(pt.name) + "</span>" +
        '<span class="potion-drop" data-discard-potion="' + i + '" title="丢弃此药水">×</span></span>';
    }).join("");

  /* --- hand（珍稀度 + 升级+ + 实时目标伤害 + 附魔/折磨/重放 + 条件金框） --- */
  const hand = $("hand");
  if (st.decision === "combat_play" && st.hand && st.hand.length) {
    const tgtIdx = clampTargetIdx(enemies);
    hand.innerHTML = '<span class="dim" style="margin-right:4px">hand</span>' +
      st.hand.map((c, i) => {
        const t = String(c.type || "").toLowerCase();
        const kw = (c.keywords || []).map(kwTitle).join("/");
        const statHtml = cardStatDynamicHtml(c, tgtIdx);
        const isStatus = t === "status";
        const isCurse = t === "curse" || String(c.rarity || "").toLowerCase() === "curse";
        const rc = rarityClass(c.rarity, c.type);
        const tipHtml = cardTipHtml(c);
        const glowCls = c.can_play ? (c.glow_gold ? " glow-gold" : c.glow_red ? " glow-red" : "") : "";
        return '<span class="card' + (isStatus ? " status" : "") + (isCurse ? " curse" : "") +
          (c.can_play ? "" : " dead") + glowCls + '" data-i="' + i + '"' +
          (c.has_draw_peek ? ' data-peek-card="' + i + '"' : "") +
          ' data-tip="' + tipHtml.replace(/"/g, "&quot;") + '">' +
          '<span class="c">[' + (i + 1) + "]</span>" +
          '<span class="n ' + rc + '">' + esc(c.name) + "</span>" + upgBadge(c) +
          (statHtml ? '<span class="s"> ' + statHtml + "</span>" : "") +
          '<span class="c"> ' + cardCostText(c) + "</span>" +
          (c.star_cost ? '<span class="y"> ' + c.star_cost + "★</span>" : "") +
          cardTagsHtml(c) +
          (kw ? '<span class="p"> ' + esc(kw) + "</span>" : "") +
          "</span>";
      }).join("");
  } else {
    hand.innerHTML = "";
  }

  // 战斗内常驻牌堆组件（抽牌堆顺序 / 弃牌堆 / 消耗堆 + 实时 Peek 同步）
  if (isCombat) {
    $("row-piles").style.display = "";
    renderPileWidget(st);
    refreshPileWidget();
  } else {
    $("row-piles").style.display = "none";
    $("pile-drawer").style.display = "none";
    S.pileTab = null;
    S.pileData = null;
  }
}

/* =========================================================
   动态选人 / 模式 / 难度 / 修饰符（100% 源自游戏本体 catalog）
   ========================================================= */
function setAscension(val, quiet) {
  const maxAsc = getMaxAscension();
  const n = Math.max(0, Math.min(maxAsc, parseInt(val, 10)));
  if (isNaN(n)) return;
  persistPrefs({ ascension: n });
  const info = getAscInfo(n);
  document.querySelectorAll("[data-asc-val]").forEach((el) => { el.textContent = "A" + n; });
  document.querySelectorAll("[data-asc-desc]").forEach((el) => {
    el.textContent = info ? (stripRich(info.title) + ": " + stripRich(info.description)) : "";
  });
  document.querySelectorAll("[data-asc-preset]").forEach((el) => {
    el.classList.toggle("on", Number(el.dataset.ascPreset) === n);
  });
  if (S.phase === "setup") renderPanel(S.st);
  if (!quiet) line("cfg", "默认进阶已设为 <span class='o'>A" + n + "</span>" + (info ? " · " + esc(stripRich(info.title)) : ""), "t-cfg");
}

function setGameMode(modeId, isCustom) {
  const patch = { gameMode: modeId };
  if (isCustom != null) patch.isCustom = Boolean(isCustom);
  if (modeId === "Dread") patch.ascension = getMaxAscension();
  persistPrefs(patch);
  if (S.phase === "setup") {
    showCharSelect(Boolean(S.st && S.st.decision && S.st.decision !== "game_over"));
  }
}

function toggleModifier(modId) {
  const mods = new Set(S.cfg.modifiers || []);
  if (mods.has(modId)) {
    mods.delete(modId);
  } else {
    // 遵守本体的互斥修饰符规则 (ModelDb.MutuallyExclusiveModifiers)
    const groups = S.catalog?.mutually_exclusive_modifiers || [];
    groups.forEach((grp) => {
      if (grp.includes(modId)) grp.forEach((other) => mods.delete(other));
    });
    mods.add(modId);
  }
  const arr = Array.from(mods);
  persistPrefs({ isCustom: true, modifiers: arr });
  document.querySelectorAll("[data-mod-id]").forEach((btn) => {
    btn.classList.toggle("on", mods.has(btn.dataset.modId));
  });
}

function showCharSelect(allowCancel) {
  if (S.phase !== "setup") S.prevPhaseBeforeSetup = S.phase;
  S.phase = "setup";
  S.stealthInspect = false;
  clearCurView();
  const viewAnchor = $("log").lastElementChild;
  const chars = getCatalogCharacters();
  S.sel = chars;
  const canCancel = !!allowCancel && !!(S.st && S.st.decision && S.st.decision !== "game_over");
  const maxAsc = getMaxAscension();
  const ascInfo = getAscInfo(S.cfg.ascension);
  const modes = getCatalogModes();
  const curMode = modes.find((m) => m.id === S.cfg.gameMode) || modes[0];

  line("run", "new session · 本体提取 " + chars.length + " 角色 · 模式 <span class='p'>" +
    esc(getModeTitle(S.cfg.gameMode)) + (S.cfg.isCustom ? "+自定义" : "") +
    "</span> · <span class='o' data-asc-val>A" + S.cfg.ascension + "</span>", "t-run");

  /* 1. 动态角色列表（含愚者！） */
  chars.forEach((ch, i) => {
    const isLast = ch.id === S.cfg.character;
    const relicNames = (ch.relics || []).map((r) => r.name).join(" / ");
    const mechTag = ch.base_orb_slots > 0 ? "充能球×" + ch.base_orb_slots
      : ch.base_arrow_slots > 0 ? "箭槽×" + ch.base_arrow_slots
      : "";
    const shortDesc = stripRich(ch.description || "").split(/[。\n]/)[0];
    const el = document.createElement("div");
    el.className = "ln optline";
    el.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-run">[char]</span>' +
      '<span class="body"><span class="k">' + (i + 1) + ".</span>" +
      "<b>" + esc(ch.name) + "</b>" +
      ' <span class="dim">(' + esc(ch.id) + ")</span>" +
      '  <span class="g">' + ch.starting_hp + "HP</span>" +
      (relicNames ? ' · <span class="y">' + esc(relicNames) + "</span>" : "") +
      (mechTag ? ' · <span class="c">' + esc(mechTag) + "</span>" : "") +
      (shortDesc ? ' <span class="d">· ' + esc(shortDesc) + "</span>" : "") +
      (isLast ? '  <span class="o">[上次]</span>' : "") +
      "</span>";
    el.onclick = () => startRun(ch.id);
    $("log").appendChild(el);
  });

  /* 2. 动态游戏模式行（来自本体 GameMode + Custom） */
  const modeEl = document.createElement("div");
  modeEl.className = "ln";
  const modeBtns = modes.map((m) =>
    '<span class="cfg-btn' + (S.cfg.gameMode === m.id && !S.cfg.isCustom ? " on" : "") +
    '" data-mode-id="' + esc(m.id) + '" title="' + esc(stripRich(m.description || "")) + '">' +
    esc(stripRich(m.title)) + "</span>"
  ).join("");
  const customTitle = stripRich(S.catalog?.custom_mode?.title || "自定义");
  modeEl.innerHTML = '<span class="ts">' + now() + "</span>" +
    '<span class="tag t-cfg">[mode]</span>' +
    '<span class="body cfg-row">' + modeBtns +
      '<span class="cfg-btn' + (S.cfg.isCustom ? " on" : "") + '" data-toggle-custom="1">' +
      esc(customTitle) + (S.cfg.modifiers?.length ? "(" + S.cfg.modifiers.length + ")" : "") + "</span>" +
      (curMode?.description ? '<span class="dim">' + esc(stripRich(curMode.description).slice(0, 64)) + "</span>" : "") +
    "</span>";
  modeEl.querySelectorAll("[data-mode-id]").forEach((btn) => {
    btn.onclick = () => setGameMode(btn.dataset.modeId, false);
  });
  modeEl.querySelector("[data-toggle-custom]").onclick = () => {
    setGameMode(S.cfg.gameMode, !S.cfg.isCustom);
  };
  $("log").appendChild(modeEl);

  /* 2b. 自定义修饰符列表（仅在开启自定义时展开） */
  if (S.cfg.isCustom && S.catalog?.modifiers?.length) {
    const modBox = document.createElement("div");
    modBox.className = "mod-box";
    const activeMods = new Set(S.cfg.modifiers || []);
    S.catalog.modifiers.forEach((m) => {
      const btn = document.createElement("span");
      btn.className = "cfg-btn " + (m.kind === "good" ? "mod-good" : "mod-bad") + (activeMods.has(m.id) ? " on" : "");
      btn.dataset.modId = m.id;
      btn.textContent = stripRich(m.title);
      const tip = '<div class="tt">' + esc(stripRich(m.title)) + '</div><div class="td">' + esc(stripRich(m.description)) + "</div>";
      btn.setAttribute("data-tip", tip);
      btn.onclick = () => toggleModifier(m.id);
      modBox.appendChild(btn);
    });
    $("log").appendChild(modBox);
  }

  /* 3. 动态进阶调节行（0..maxAsc，带本体官方说明） */
  const cfgEl = document.createElement("div");
  cfgEl.className = "ln";
  cfgEl.innerHTML = '<span class="ts">' + now() + "</span>" +
    '<span class="tag t-cfg">[asc]</span>' +
    '<span class="body cfg-row">' +
      '<span class="o" data-asc-val>A' + S.cfg.ascension + "</span>" +
      '<span class="cfg-btn" data-asc-step="-1">−</span>' +
      '<span class="cfg-btn" data-asc-step="1">+</span>' +
      '<span class="cfg-btn' + (S.cfg.ascension === 0 ? " on" : "") + '" data-asc-preset="0">A0</span>' +
      '<span class="cfg-btn' + (S.cfg.ascension === 5 ? " on" : "") + '" data-asc-preset="5">A5</span>' +
      '<span class="cfg-btn' + (S.cfg.ascension === maxAsc ? " on" : "") + '" data-asc-preset="' + maxAsc + '">A' + maxAsc + "</span>" +
      '<span class="dim" data-asc-desc>' +
      esc(ascInfo ? (stripRich(ascInfo.title) + ": " + stripRich(ascInfo.description)) : "") + "</span>" +
    "</span>";
  cfgEl.querySelectorAll("[data-asc-step]").forEach((btn) => {
    btn.onclick = () => setAscension(S.cfg.ascension + Number(btn.dataset.ascStep), true);
  });
  cfgEl.querySelectorAll("[data-asc-preset]").forEach((btn) => {
    btn.onclick = () => setAscension(Number(btn.dataset.ascPreset), true);
  });
  $("log").appendChild(cfgEl);

  /* 4. 种子输入行（留空随机，兼容官方本体 0-9A-Z 种子） */
  const seedEl = document.createElement("div");
  seedEl.className = "ln";
  seedEl.innerHTML = '<span class="ts">' + now() + "</span>" +
    '<span class="tag t-cfg">[seed]</span>' +
    '<span class="body cfg-row">' +
      '<input id="seed-input" class="seed-inp" type="text" maxlength="24" spellcheck="false" autocomplete="off" placeholder="留空随机 / 输入种子" />' +
      '<span class="cfg-btn" data-seed-clear="1">清空</span>' +
      '<span class="dim">输入后直接点击上方角色或按 1-' + chars.length + " 开局</span>" +
    "</span>";
  const seedInput = seedEl.querySelector("#seed-input");
  seedInput.value = S.cfg.seed || "";
  seedInput.addEventListener("input", () => {
    S.cfg.seed = normalizeSeed(seedInput.value);
  });
  seedInput.addEventListener("blur", () => {
    S.cfg.seed = normalizeSeed(seedInput.value);
    seedInput.value = S.cfg.seed;
  });
  seedInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      S.cfg.seed = normalizeSeed(seedInput.value);
      seedInput.value = S.cfg.seed;
      seedInput.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      seedInput.blur();
    }
  });
  seedEl.querySelector("[data-seed-clear]").onclick = () => {
    S.cfg.seed = "";
    seedInput.value = "";
    seedInput.focus();
  };
  $("log").appendChild(seedEl);

  if (canCancel) {
    const cancelEl = document.createElement("div");
    cancelEl.className = "ln optline";
    cancelEl.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-io">[char]</span>' +
      '<span class="body"><span class="k">0.</span><span class="dim">取消 · 返回当前对局</span></span>';
    cancelEl.onclick = () => cancelCharSelect();
    $("log").appendChild(cancelEl);
  }
  markCurViewSince(viewAnchor);
  syncStealthView();

  trim();
  renderPanel(S.st);
}

function cancelCharSelect() {
  if (S.phase !== "setup" || !S.st || !S.st.decision) return;
  S.phase = S.prevPhaseBeforeSetup || "map";
  line("io", "已取消重开 · 继续当前对局", "t-io");
  apply(S.st);
}

/* =========================================================
   选项渲染（含卡牌珍稀度着色 + 变化牌实时预览）
   ========================================================= */
function formatTransformBadge(trCard) {
  if (!trCard) return "";
  const rc = rarityClass(trCard.rarity, trCard.type);
  const stat = cardStat(trCard);
  return '<span class="tr-preview"><span class="dim">⇒</span> <span class="' + rc + '">' +
    esc(trCard.name) + "</span>" +
    '<span class="dim">(' + trCard.cost + "费" + (stat ? "·" + esc(stat) : "") + ")</span></span>";
}

/* =========================================================
   商店完整渲染（卡牌 / 遗物 / 药水 / 删牌 / 离开）
   ========================================================= */
function renderShop(st) {
  S.optGroup = (S.optGroup || 0) + 1;
  const gold = st.player?.gold || 0;
  const actions = [];
  let num = 0;

  function addSection(title) {
    const sec = document.createElement("div");
    sec.className = "ln shop-sec";
    sec.innerHTML = '<span class="ts">' + now() + '</span><span class="tag t-io">[shop]</span><span class="body dim">── ' + esc(title) + " ──</span>";
    $("log").appendChild(sec);
  }

  function addShopRow(itemAction, nameHtml, price, stocked, descHtml, tipHtml, extraTag, extraDataset) {
    const canAfford = price == null || gold >= price;
    const active = stocked !== false;
    const idx = active ? num++ : -1;
    if (active) actions.push(itemAction);
    const el = document.createElement("div");
    el.className = "ln optline" + (!active ? " sold" : !canAfford ? " cant-afford" : "");
    if (tipHtml) el.setAttribute("data-tip", tipHtml);
    if (extraDataset) {
      Object.keys(extraDataset).forEach((k) => { el.dataset[k] = String(extraDataset[k]); });
    }
    el.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-io">[shop]</span>' +
      '<span class="body"><span class="k">' + (active ? (idx + 1) + "." : "—") + "</span>" +
      nameHtml +
      (price != null ? ' <span class="' + (canAfford ? "y" : "r") + '">' + price + "g</span>" : "") +
      (extraTag || "") +
      (!active ? ' <span class="dim">[已售]</span>' : "") +
      (descHtml ? '<span class="d">  ' + descHtml + "</span>" : "") + "</span>";
    if (active) el.onclick = () => choose(idx);
    $("log").appendChild(el);
  }

  const cards = st.cards || [];
  if (cards.length) {
    addSection("卡牌 (当前 " + gold + "g)");
    cards.forEach((c) => {
      const stat = cardStat(c);
      const nh = cardNameHtml(c) +
        '<span class="dim"> ' + cardCostText(c, c.card_cost) + "</span>" +
        (stat ? '<span class="dim"> ' + esc(stat) + "</span>" : "") +
        cardTagsHtml(c);
      const sale = c.on_sale ? ' <span class="g">[特价]</span>' : "";
      addShopRow(
        { kind: "buy_card", index: c.index, label: c.name },
        nh, c.cost, c.is_stocked,
        esc(fillVars(c.description, c.stats, { upgraded: c.upgraded })),
        cardTipHtml(c, c.card_cost),
        sale
      );
    });
  }

  const relics = st.relics || [];
  if (relics.length) {
    addSection("遗物");
    relics.forEach((r) => {
      const desc = fillVars(r.description, r.vars);
      const tip = r.is_stocked !== false ? '<div class="tt">' + esc(r.name) + '</div><div class="td">' + esc(desc) + "</div>" : "";
      addShopRow(
        { kind: "buy_relic", index: r.index, label: r.name, cost: r.cost },
        '<span class="y">' + esc(r.name) + "</span>",
        r.cost, r.is_stocked, esc(desc), tip, "",
        r.is_stocked ? { peekShopRelic: r.index } : null
      );
    });
  }

  const potions = st.potions || [];
  if (potions.length) {
    addSection("药水");
    potions.forEach((pt) => {
      const desc = fillVars(pt.description, pt.vars);
      const tip = pt.is_stocked !== false ? '<div class="tt">' + esc(pt.name) + '</div><div class="td">' + esc(desc) + "</div>" : "";
      addShopRow(
        { kind: "buy_potion", index: pt.index, label: pt.name, cost: pt.cost },
        '<span class="p">' + esc(pt.name) + "</span>",
        pt.cost, pt.is_stocked, esc(desc), tip, ""
      );
    });
  }

  const blitz = st.blitz_entries || [];
  if (blitz.length) {
    addSection("闪电战礼包");
    blitz.forEach((b) => {
      const tag = b.is_cursed ? ' <span class="p">[诅咒]</span>' : (b.is_rare ? ' <span class="y">[稀有]</span>' : "");
      const tip = b.is_stocked !== false ? '<div class="tt">' + esc(b.title) + '</div><div class="td">' + esc(b.description || "") + "</div>" : "";
      addShopRow(
        { kind: "buy_blitz_entry", index: b.index, label: b.title, cost: b.cost },
        '<span class="b">' + esc(b.title) + "</span>",
        b.cost, b.is_stocked, esc(b.description || ""), tip, tag
      );
    });
  }

  if (st.card_removal_cost != null) {
    addSection("服务");
    const avail = st.card_removal_available !== false;
    addShopRow(
      { kind: "remove_card", label: "移除卡牌" },
      '<span class="r">移除一张牌</span>',
      st.card_removal_cost, avail, "从牌组永久删除一张牌", "", ""
    );
  }

  if (st.can_throw_foul_potion) {
    addSection("特殊动作");
    const foulDesc = st.is_fake_merchant
      ? "向假商人投掷臭药水并开战，击杀后获得全部剩余假遗物 + 假地毯"
      : "向商人投掷臭药水，获得 100 金币";
    addShopRow(
      { kind: "throw_foul_potion", label: "投掷臭药水" },
      '<span class="p">投掷臭药水</span>',
      0, true, foulDesc, '<div class="tt">投掷臭药水</div><div class="td">' + esc(foulDesc) + "</div>", ""
    );
  }

  S.sel = actions;
  const leave = document.createElement("div");
  leave.className = "ln optline";
  leave.innerHTML = '<span class="ts">' + now() + "</span>" +
    '<span class="tag t-io">[shop]</span>' +
    '<span class="body"><span class="k">0.</span><span class="dim">离开商店 / leave</span></span>';
  leave.onclick = () => choose(-1);
  $("log").appendChild(leave);
  trim();
}

function renderCrystalSphere(st) {
  const tool = st.tool === "small" ? "small" : "big";
  const rev = (st.revealed_items || []).map((it) => it.name).join(" · ");
  line(
    "event",
    '水晶球占卜 · 剩余次数 <span class="y">' + (st.divination_count ?? 0) +
    '</span> · 当前工具 <span class="b">' + (tool === "big" ? "大范围 3×3" : "小范围 1×1") +
    "</span>" + (rev ? ' · 已发掘 <span class="g">' + esc(rev) + "</span>" : "") +
    ' <span class="dim">(点击格子或输入 x,y；输入 tool 切换大小)</span>',
    "t-reward"
  );

  const ctrl = document.createElement("div");
  ctrl.className = "ln optline";
  ctrl.innerHTML = '<span class="ts">' + now() + '</span><span class="tag t-event">[tool]</span>' +
    '<span class="body"><span class="k">T.</span>切换范围 → <b>' + (tool === "big" ? "小范围 (1×1)" : "大范围 (3×3)") + "</b></span>";
  ctrl.onclick = async () => {
    const r = await api({ cmd: "action", action: "crystal_sphere_tool", args: { tool: tool === "big" ? "small" : "big" } });
    await apply(r);
  };
  $("log").appendChild(ctrl);

  const GLYPH = { hidden: "■", empty: "·", relic: "R", potion: "P", card: "C", gold: "$", curse: "!", item: "?" };
  const CLS = { hidden: "dim", empty: "dim", relic: "y", potion: "p", card: "b", gold: "y", curse: "r", item: "g" };

  const wrap = document.createElement("div");
  wrap.className = "ln";
  const body = document.createElement("span");
  body.className = "body";
  const gridEl = document.createElement("div");
  gridEl.style.cssText = "display:inline-grid;grid-template-columns:repeat(" + (st.width || 11) + ",22px);gap:2px;margin:4px 0;font-family:var(--mono);font-size:12px;";
  (st.rows || []).forEach((row) => {
    row.forEach((cell) => {
      const btn = document.createElement("span");
      const k = cell.kind || (cell.hidden ? "hidden" : "empty");
      btn.className = CLS[k] || "dim";
      btn.textContent = GLYPH[k] || "·";
      btn.title = "(" + cell.x + "," + cell.y + ") " + k;
      btn.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:22px;height:20px;border:1px solid var(--border);border-radius:3px;cursor:pointer;user-select:none;" +
        (cell.hidden ? "background:rgba(255,255,255,0.04);" : "background:transparent;");
      btn.onclick = async () => {
        userLine("divine (" + cell.x + "," + cell.y + ")");
        const r = await api({ cmd: "action", action: "crystal_sphere_click", args: { x: cell.x, y: cell.y } });
        await apply(r);
      };
      gridEl.appendChild(btn);
    });
  });
  body.appendChild(gridEl);
  wrap.innerHTML = '<span class="ts">' + now() + '</span><span class="tag t-event">[grid]</span>';
  wrap.appendChild(body);
  $("log").appendChild(wrap);
  trim();
}

function renderOptions(st, kind) {
  if (st.decision === "shop") {
    renderShop(st);
    return;
  }
  S.optGroup = (S.optGroup || 0) + 1;
  const group = S.optGroup;
  const items = st.options || st.choices || st.cards || st.bundles || [];
  S.sel = items;
  const multi = st.decision === "card_select" && (st.max_select || 1) > 1;
  const isMap = st.decision === "map_select";
  const isCardList = st.decision === "card_reward" || st.decision === "card_select";
  const isCampfire = st.decision === "card_select" && st.context?.room_type === "RestSite";

  items.forEach((o, i) => {
    const isLocked = Boolean(o.is_locked || o.is_enabled === false);
    const el = document.createElement("div");
    el.className = "ln optline" + (isLocked ? " locked" : "");
    let nameHtml, desc;
    if (o.cards && o.cards.length) {
      nameHtml = "<b>" + esc(o.bundle_name || ("卡包 #" + (i + 1))) + "</b>";
      desc = o.cards.map((c) => {
        const stat = cardStat(c);
        const cTip = cardTipHtml(c).replace(/"/g, "&quot;");
        return '<span data-tip="' + cTip + '">' + cardNameHtml(c) +
          '<span class="dim">(' + cardCostText(c) + (stat ? "·" + esc(stat) : "") + ")</span>" +
          cardTagsHtml(c) + "</span>";
      }).join('<span class="dim"> / </span>');
    } else if (isMap) {
      const nKey = o.col + "," + o.row;
      const glyph = NODE_CHAR[o.type] || "?";
      const flyBadge = o.is_free_travel
        ? ' <span class="c">[' + (st.free_travel_charges != null ? "飞靴" : "飞行") + "]</span>"
        : "";
      nameHtml = "<span>[" + glyph + "] " + esc(NODE_NAME[o.type] || o.type) + "</span>" + flyBadge;
      const preview = S.lastMapCtrl?.summaryOf ? S.lastMapCtrl.summaryOf(nKey) : "";
      desc = esc("F" + String(o.row).padStart(2, "0") + " · c" + o.col + (preview ? "  ·  " + preview : ""));
    } else if (isCardList || o.rarity) {
      const stat = cardStat(o);
      const kw = (o.keywords || []).map(kwTitle).join("/");
      nameHtml = cardNameHtml(o) +
        '<span class="dim"> ' + cardCostText(o) + "</span>" +
        (stat ? '<span class="dim"> ' + esc(stat) + "</span>" : "") +
        cardTagsHtml(o) +
        (kw ? '<span class="p"> ' + esc(kw) + "</span>" : "") +
        (o.rarity ? '<span class="dim"> [' + esc(rarityCn(o.rarity)) + "]</span>" : "");
      if (isCampfire) {
        const upgDiff = formatUpgradeDiff(o);
        if (upgDiff) nameHtml += '<span class="upg-preview">↑ ' + esc(upgDiff) + "</span>";
      }
      let cTip = cardTipHtml(o);
      if (st.decision === "card_select" && o.after_transform && !isCampfire) {
        const tr = o.after_transform;
        const trStat = cardStat(tr);
        cTip += '<div class="tp"><div class="tp-lbl">RNG 预测 · 若执行变化</div><div>' +
          cardNameHtml(tr) + '<span class="dim"> · ' + cardCostText(tr) + (trStat ? " · " + esc(trStat) : "") +
          '</span><div class="td">' + esc(fillVars(tr.description, tr.stats, { upgraded: tr.upgraded })) + "</div></div></div>";
        el.dataset.peekSelect = String(i);
      }
      el.setAttribute("data-tip", cTip);
      desc = esc(fillVars(o.description, o.vars || o.stats, { upgraded: o.upgraded }) || "");
    } else {
      const lockBadge = isLocked ? ' <span class="r">[已锁定]</span>' : "";
      const optTitle = fillVars(o.title || o.name || o.label || NODE_NAME[o.type] || o.type || ("option " + i), o.vars || o.stats);
      nameHtml = "<span>" + esc(optTitle) + "</span>" + lockBadge;
      desc = esc(fillVars(o.description, o.vars || o.stats) || (o.cost != null ? o.cost + " 费" : "") || "");
      if (st.decision === "event_choice") {
        const evTip = '<div class="tt">' + esc(optTitle || ("选项 " + (i + 1))) + (isLocked ? " [已锁定]" : "") +
          '</div><div class="td">' + esc(fillVars(o.description, o.vars || o.stats) || "") + "</div>";
        el.setAttribute("data-tip", evTip);
        el.dataset.peekEvent = String(o.index != null ? o.index : i);
      }
    }
    const picked = S.pendingSel && S.pendingSel.indexOf(i) >= 0;
    el.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-' + kind + '">[' + kind + "]</span>" +
      '<span class="body"><span class="k">' + (isLocked ? "×" : picked ? "✓" : (i + 1) + ".") + "</span>" +
      nameHtml +
      (desc ? '<span class="d">  ' + desc.replace(/\n/g, " ") + "</span>" : "") + "</span>";
    if (!isLocked) el.onclick = () => choose(i);
    if (isMap) {
      const nKey = o.col + "," + o.row;
      el.onmouseenter = () => S.lastMapCtrl?.highlight(nKey);
      el.onmouseleave = () => S.lastMapCtrl?.clear();
    }
    el.dataset.optIndex = i;
    el.dataset.g = String(group);
    $("log").appendChild(el);
  });

  // 选牌替代项（佩尔之翼献祭 / 漂流木重随 / 颂钵 等）
  if (st.decision === "card_reward" && Array.isArray(st.alternatives) && st.alternatives.length) {
    st.alternatives.forEach((alt) => {
      const altEl = document.createElement("div");
      altEl.className = "ln optline";
      altEl.innerHTML = '<span class="ts">' + now() + "</span>" +
        '<span class="tag t-relic">[alt]</span>' +
        '<span class="body"><span class="k">★</span><span class="y">' + esc(alt.title || alt.option_id) +
        '</span><span class="d">  (遗物替代选项 · 点击执行)</span></span>';
      altEl.onclick = async () => {
        userLine("alt " + (alt.title || alt.option_id));
        const r = await api({ cmd: "action", action: "select_card_reward_alternative", args: { index: alt.index, option_id: alt.option_id } });
        await apply(r);
      };
      $("log").appendChild(altEl);
    });
  }

  // 药水栏满时保留的待领取药水（先点底部药水 × 丢弃，再点此领取）
  if (st.decision === "card_reward" && Array.isArray(st.pending_potions) && st.pending_potions.length) {
    st.pending_potions.forEach((pp) => {
      const pEl = document.createElement("div");
      pEl.className = "ln optline";
      const pDesc = fillVars(pp.description, pp.vars);
      pEl.innerHTML = '<span class="ts">' + now() + "</span>" +
        '<span class="tag t-reward">[potion]</span>' +
        '<span class="body"><span class="k">+</span><span class="p">领取掉落药水「' + esc(pp.name) +
        '」</span><span class="d">  ' + esc(pDesc) + " (药水栏满时先点底部 × 丢弃旧药水再点此领取)</span></span>";
      pEl.onclick = async () => {
        userLine("claim_potion " + pp.name);
        const r = await api({ cmd: "action", action: "claim_pending_potion", args: { potion_index: pp.index } });
        await apply(r);
      };
      $("log").appendChild(pEl);
    });
  }

  if (multi) {
    const conf = document.createElement("div");
    conf.className = "ln optline";
    const n = (S.pendingSel || []).length;
    const minS = st.min_select || 0;
    const maxS = st.max_select || 1;
    conf.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-' + kind + '">[' + kind + "]</span>" +
      '<span class="body"><span class="k">↵</span><span class="g">确认已选 ' + n +
      ' 张</span><span class="d">  (需选 ' + minS + '–' + maxS + ' 张 · 回车提交)</span></span>';
    conf.dataset.g = String(group);
    conf.onclick = () => submitSelect();
    $("log").appendChild(conf);
  }

  if (st.decision === "rest_site") {
    const lv = document.createElement("div");
    lv.className = "ln optline";
    lv.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-' + kind + '">[' + kind + "]</span>" +
      '<span class="body"><span class="k">0.</span><span class="dim">离开休息处 / leave</span></span>';
    lv.onclick = () => choose(-1);
    $("log").appendChild(lv);
  }

  const allowSkip =
    (st.decision === "card_reward" && st.can_skip !== false) ||
    (st.decision === "card_select" && st.can_skip === true);
  if (allowSkip) {
    const skip = document.createElement("div");
    skip.className = "ln optline";
    skip.innerHTML = '<span class="ts">' + now() + "</span>" +
      '<span class="tag t-' + kind + '">[' + kind + "]</span>" +
      '<span class="body"><span class="k">' + (items.length + 1) + ".</span>" +
      '<span class="dim">跳过 / skip</span></span>';
    skip.onclick = () => choose(-1);
    $("log").appendChild(skip);
  }
  trim();
}

async function refreshMultiTransformPreviews() {
  if (!S.st || S.st.decision !== "card_select") return;
  const r = await api({ cmd: "peek_transform", selected_indices: S.pendingSel || [] });
  if (!r || r.type !== "peek_transform") return;
  $("log").querySelectorAll(".optline").forEach((el) => {
    if (String(S.optGroup) !== el.dataset.g) return;
    const idx = el.dataset.optIndex;
    const slot = el.querySelector("[data-tr-idx]");
    if (!slot || idx == null) return;
    const pred = (r.selected && r.selected[idx]) || (r.next && r.next[idx]);
    slot.innerHTML = pred ? formatTransformBadge(pred) : "";
  });
}

/* =========================================================
   决策状态机
   ========================================================= */
function hideNoticeBar() {
  const nb = $("notice-bar");
  if (!nb) return;
  nb.style.display = "none";
  nb.innerHTML = "";
}

function emitUpgradeNotice(st) {
  const nb = $("notice-bar");
  if (!Array.isArray(st?.upgraded_cards) || !st.upgraded_cards.length) {
    hideNoticeBar();
    return;
  }
  const items = st.upgraded_cards.map((c) => {
    const stat = cardStat(c);
    const tip = cardTipHtml(c).replace(/"/g, "&quot;");
    const meta = [cardCostText(c), stat].filter(Boolean).join("·");
    return '<span data-tip="' + tip + '">' + cardNameHtml(c) +
      (meta ? '<span class="dim">(' + esc(meta) + ")</span>" : "") + "</span>";
  }).join('<span class="dim"> · </span>');
  const cnt = st.upgraded_cards.length;
  const html = '<span class="g">↑ 卡牌升级' + (cnt > 1 ? " (" + cnt + "张)" : "") + ":</span> " + items;
  if (nb) {
    nb.innerHTML = '<span class="nb-body">' + html + '</span><button class="nb-close" title="关闭提示">×</button>';
    nb.style.display = "flex";
    const closeBtn = nb.querySelector(".nb-close");
    if (closeBtn) closeBtn.onclick = hideNoticeBar;
  }
  line("upgrade", html, "t-reward");
}

async function apply(st) {
  S.prev = S.st;
  S.st = st;
  S.stealthInspect = false;
  if (st && st._meta) S.runMeta = st._meta;
  const d = st.decision || st.type;
  if (S.prev) afterCombat(S.prev, st);
  stepCodeCover();

  if (st.type === "error") {
    S.phase = "error";
    clearCurView();
    const anchor = $("log").lastElementChild;
    line("err", esc(st.message || "engine error"), "t-err");
    markCurViewSince(anchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "combat_play") {
    const wasCombat = S.phase === "combat";
    S.phase = "combat";
    if (!wasCombat) {
      S.targetIdx = 0;
      S.codeFileIdx = (S.codeFileIdx + 1) % CODE_FILES.length;
      S.codeLine = 5;
      checkpoint();
      line("combat", "enter combat · round " + st.round + " · energy " + st.energy + "/" + st.max_energy, "t-combat");
      (st.enemies || []).forEach((e) => {
        line("combat", esc(e.name) + "  hp=" + e.hp + "/" + e.max_hp + "  intent=" + esc(intentPlain(e)), "t-combat");
      });
    } else {
      clampTargetIdx(st.enemies || []);
    }
    emitUpgradeNotice(st);
    renderPanel(st);
    syncStealthView();
    return;
  }

  clearCurView();
  const viewAnchor = $("log").lastElementChild;
  emitUpgradeNotice(st);

  if (d === "event_choice") {
    S.phase = "event";
    line("event", "<b>" + esc(st.event_name || "event") + "</b> · " + ((st.options || []).length) + " options", "t-io");
    if (st.description) {
      line("event", '<span class="event-desc">' + esc(fillVars(st.description, st.event_vars || st.options?.[0]?.vars)) + "</span>", "t-io");
    }
    renderOptions(st, "event");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "map_select") {
    S.phase = "map";
    if (Array.isArray(st.treasure_loot) && st.treasure_loot.length) {
      const tl = st.treasure_loot.map((x) => {
        if (x.kind === "relic") return '<span class="y">遗物「' + esc(x.name) + "」</span>";
        if (x.kind === "gold") return '<span class="y">+' + x.amount + "g</span>";
        return "";
      }).filter(Boolean).join(" · ");
      if (tl) line("chest", "开启宝箱获得: " + tl, "t-reward");
    }
    line("map", "act " + (st.act || st.context?.act || 1) + " · " + esc(st.act_name || st.context?.act_name || "") +
      " · floor " + (st.context?.floor || "?") + " · select next node", "t-map");
    await showMap();
    renderOptions(st, "map");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "card_reward") {
    S.phase = "reward";
    if (st.rewards_collected && st.rewards_collected.length) {
      const loot = st.rewards_collected.map((rw) => {
        if (rw.kind === "gold") return '<span class="y">+' + rw.amount + "g</span>";
        if (rw.kind === "relic") return '<span class="y">遗物「' + esc(rw.name) + "」</span>";
        if (rw.kind === "potion") return '<span class="p">药水「' + esc(rw.name) + "」</span>";
        if (rw.kind === "special_card") return '<span class="g">' + (rw.returned ? "取回被偷走的牌" : "特殊牌") + '「' + esc(rw.name) + "」</span>";
        return "";
      }).filter(Boolean).join(" · ");
      if (loot) line("reward", "战利品: " + loot, "t-reward");
    }
    const remTxt = st.remaining_card_rewards > 0 ? " (后续还有 " + st.remaining_card_rewards + " 组选牌)" : "";
    const hasCards = (st.cards || []).length > 0;
    line("reward", (hasCards ? "card reward · choose one" : "待领取战利品（药水栏已满）") + esc(remTxt), "t-reward");
    renderOptions(st, "reward");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "card_select") {
    S.phase = "select";
    const cards = st.cards || [];
    const minS = st.min_select ?? 1;
    const max = st.max_select || 1;
    S.pendingSel = [];
    const isCamp = st.context?.room_type === "RestSite";
    const promptTxt = st.prompt ? "「" + esc(stripRich(st.prompt)) + "」· " : "";
    line("select", promptTxt + "需选 " + minS + "–" + max + " 张 · 共 " + cards.length +
      " 张 <span class='dim'>" + (isCamp ? "(↑ 为升级对比，悬停看详情)" : "(悬停卡牌自动显示升级/变化预测)") + "</span>", "t-reward");
    renderOptions(st, "select");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "bundle_select") {
    S.phase = "bundle";
    line("select", "bundle_select · " + ((st.bundles || []).length) + " bundles", "t-reward");
    renderOptions(st, "select");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "rest_site") {
    S.phase = "rest";
    line("rest", "rest site", "t-io");
    renderOptions(st, "rest");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "shop") {
    S.phase = "shop";
    const title = st.shop_title || (st.is_blitz_shop ? "闪电战商店" : "merchant");
    line("shop", esc(title) + (st.is_fake_merchant ? ' <span class="dim">· 假遗物商店（可购买或扔臭药水开战）</span>' : ""), "t-io");
    renderOptions(st, "shop");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "crystal_sphere") {
    S.phase = "crystal_sphere";
    renderCrystalSphere(st);
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  if (d === "game_over") {
    S.phase = "over";
    const p = st.player || {};
    const won = Boolean(st.victory);
    const gm = st.context?.game_mode || S.cfg.gameMode;
    const asc = st.context?.ascension ?? S.cfg.ascension;
    line("run", (won ? '<span class="g">VICTORY 通关!</span>' : '<span class="r">DEFEAT 阵亡</span>') +
      " · " + esc(p.name || "") + " [" + esc(getModeTitle(gm)) + "·A" + asc + "]" +
      " · Act " + (st.act || st.context?.act || "?") + " F" + (st.floor || st.context?.floor || "?"), won ? "t-ok" : "t-err");
    line("run", "结算 · hp " + (p.hp ?? 0) + "/" + (p.max_hp ?? "?") +
      " · gold " + (p.gold ?? 0) + "g · 牌组 " + (p.deck_size ?? 0) + " 张 · 遗物 " + ((p.relics || []).length) + " 件" +
      ' · <span class="o">按 n 或点 new 选人重开</span>', "t-io");
    markCurViewSince(viewAnchor);
    renderPanel(st);
    syncStealthView();
    return;
  }

  line("io", esc(d), "t-io");
  markCurViewSince(viewAnchor);
  renderPanel(st);
  syncStealthView();
}

function afterCombat(prev, next) {
  if (!prev || prev.decision !== "combat_play" || next.decision === "combat_play") return;
  const a = prev.player || {}, b = next.player || {};
  const heal = (b.hp || 0) - (a.hp || 0);
  line("ok", "战斗结束 · hp " + (b.hp || "?") + "/" + (b.max_hp || "?") +
    (heal > 0 ? '  <span class="g">+' + heal + "</span>" : ""), "t-ok");
  if (heal > 0) {
    const relicNames = (b.relics || []).map((r) => r.name).join(" · ");
    line("relic", "战后回复 " + heal + " hp" + (relicNames ? "  <span class='dim'>[" + esc(relicNames) + "]</span>" : ""), "t-relic");
  }
}

/* =========================================================
   游戏动作
   ========================================================= */
async function send(payload, note) {
  if (note) userLine(note);
  const st = await api(payload);
  await apply(st);
  return st;
}

function normalizeSeed(raw) {
  if (raw == null) return "";
  return String(raw).trim().replace(/\s+/g, "").toUpperCase().replace(/O/g, "0").replace(/I/g, "1");
}

function startRun(character, ascension, gameMode, seed) {
  const chars = getCatalogCharacters();
  const chObj = findCharacter(character) || findCharacter(S.cfg.character) || chars[0] || { id: "Ironclad" };
  const maxAsc = getMaxAscension();
  const asc = (ascension != null && !isNaN(Number(ascension)))
    ? Math.max(0, Math.min(maxAsc, Number(ascension)))
    : S.cfg.ascension;
  const mode = gameMode || S.cfg.gameMode || "Standard";
  const effectiveSeed = normalizeSeed(seed !== undefined ? seed : S.cfg.seed);

  S.cfg.character = chObj.id;
  S.cfg.ascension = asc;
  S.cfg.gameMode = mode;
  S.lastSeed = effectiveSeed;
  S.st = null;
  S.prev = null;
  S.targetIdx = 0;

  return send(
    {
      cmd: "start_run",
      character: chObj.id,
      game_mode: mode,
      is_custom: Boolean(S.cfg.isCustom),
      modifiers: S.cfg.isCustom ? (S.cfg.modifiers || []) : [],
      ascension: asc,
      ...(effectiveSeed ? { seed: effectiveSeed } : {}),
    },
    "trace --profile=" + chObj.id.toLowerCase() + " --mode=" + mode.toLowerCase() + " --level=a" + asc +
      (effectiveSeed ? " --seed=" + effectiveSeed : "")
  );
}

async function play(i, explicitTarget) {
  const st = S.st;
  if (!st || st.decision !== "combat_play") return;
  const card = st.hand[i];
  if (!card || !card.can_play) return;
  const before = st;
  const enemies = before.enemies || [];
  const tgtIdx = explicitTarget != null ? explicitTarget : clampTargetIdx(enemies);
  const tgtEnemy = enemies[tgtIdx] || enemies[0] || {};
  const needsTarget = card.target_type === "AnyEnemy";
  userLine(card.name + upgText(card) + (needsTarget && tgtEnemy.name ? " → " + tgtEnemy.name : ""));
  const next = await api({
    cmd: "action",
    action: "play_card",
    args: { card_index: i, target_index: tgtIdx },
  });
  if (next && next.decision === "combat_play") {
    const e0 = tgtEnemy;
    const e1 = (next.enemies || [])[tgtIdx] || (next.enemies || [])[0] || {};
    const dmg = (e0.hp || 0) - (e1.hp || 0);
    line("play", cardNameHtml(card) + (needsTarget && e0.name ? " → " + esc(e0.name) : "") +
      "  " + cardCostText(card) + (card.star_cost ? "·" + card.star_cost + "★" : "") +
      (card.replay_count > 0 ? ' <span class="c">重放×' + (card.replay_count + 1) + "</span>" : "") +
      (dmg > 0 ? '  <span class="r">-' + dmg + "</span>" : "") +
      "  energy=" + next.energy + "/" + next.max_energy, "t-play");
    if (dmg > 0) {
      line("hit", esc(e1.name || "") + "  hp " + e0.hp + " → " + e1.hp +
        (e1.block ? "  block=" + e1.block : "") +
        '  <span class="dim">draw ' + (next.draw_pile_count || 0) + " / disc " + (next.discard_pile_count || 0) + "</span>", "t-combat");
    }
  }
  await apply(next);
}

async function discardPotion(i) {
  const st = S.st;
  if (!st) return;
  const pt = ((st.player || {}).potions || [])[i];
  if (!pt) return;
  userLine("discard [p" + i + "] " + pt.name);
  const r = await api({ cmd: "action", action: "discard_potion", args: { potion_index: i } });
  line("potion", "已丢弃 " + esc(pt.name), "t-io");
  await apply(r);
}

async function usePotion(i) {
  const st = S.st;
  if (!st) return;
  const pt = ((st.player || {}).potions || [])[i];
  if (!pt) return;
  const usage = pt.usage || "CombatOnly";
  if (usage === "Automatic") {
    line("potion", esc(pt.name) + " 为自动触发药水，无需手动饮用", "t-io");
    return;
  }
  if (st.decision !== "combat_play" && usage !== "AnyTime") {
    line("potion", esc(pt.name) + " 仅限战斗中使用（点击右侧 × 可丢弃）", "t-io");
    return;
  }
  userLine("[p" + i + "] " + pt.name);
  const args = { potion_index: i };
  if (st.enemies && st.enemies.length) args.target_index = clampTargetIdx(st.enemies);
  const r = await api({ cmd: "action", action: "use_potion", args });
  if (r?.type !== "error") line("potion", "used " + esc(pt.name), "t-hand");
  await apply(r);
}

async function endTurn() {
  const st = S.st;
  if (!st || st.decision !== "combat_play") return;
  const before = st;
  userLine("e");
  const next = await api({ cmd: "action", action: "end_turn" });
  if (next && next.decision === "combat_play") {
    const p0 = before.player || {}, p1 = next.player || {};
    const lost = (p0.hp || 0) - (p1.hp || 0);
    line("turn", "end turn · round " + next.round + " · energy " + next.energy + "/" + next.max_energy, "t-turn");
    if (lost > 0) {
      line("enemy", "incoming " + lost + "  hp=" + p1.hp + "/" + p1.max_hp + "  block=" + (p1.block || 0), "t-enemy");
    }
  }
  await apply(next);
}

async function choose(i) {
  if (S.phase === "setup") {
    if (i < 0) { cancelCharSelect(); return; }
    const ch = getCatalogCharacters()[i];
    if (ch) await startRun(ch.id);
    return;
  }
  const st = S.st;
  if (!st) return;
  const d = st.decision;
  const items = st.options || st.choices || st.cards || [];

  if (d === "card_select") {
    const max = st.max_select || 1;
    const items2 = st.cards || [];
    if (i < 0) {
      userLine("skip");
      const r = await api({ cmd: "action", action: "skip_select" });
      line("select", "skipped", "t-reward");
      await apply(r);
      return;
    }
    const o = items2[i];
    if (!o) return;
    if (max <= 1) {
      userLine(o.name);
      const r = await api({ cmd: "action", action: "select_cards", args: { indices: String(o.index != null ? o.index : i) } });
      line("select", "picked " + cardNameHtml(o), "t-reward");
      await apply(r);
      return;
    }
    S.pendingSel = S.pendingSel || [];
    const at = S.pendingSel.indexOf(i);
    if (at >= 0) {
      S.pendingSel.splice(at, 1);
    } else {
      if (S.pendingSel.length >= max) {
        line("select", "最多只能选择 " + max + " 张牌（再点已选牌可取消）", "t-io");
        return;
      }
      S.pendingSel.push(i);
    }
    line("select", "toggle " + cardNameHtml(o) + " · selected " + S.pendingSel.length + "/" + max, "t-reward");
    refreshOptions();
    refreshMultiTransformPreviews();
    return;
  }

  if (d === "bundle_select") {
    const o = (st.bundles || [])[i];
    if (!o) return;
    userLine("bundle " + i);
    const r = await api({ cmd: "action", action: "select_bundle", args: { bundle_index: o.index != null ? o.index : i } });
    await apply(r);
    return;
  }

  if (d === "shop") {
    if (i < 0) {
      userLine("leave shop");
      const r = await api({ cmd: "action", action: "leave_room" });
      await apply(r);
      return;
    }
    const act = (S.sel || [])[i];
    if (!act) return;
    userLine(act.kind + " " + (act.label || ""));
    let r;
    if (act.kind === "buy_card") r = await api({ cmd: "action", action: "buy_card", args: { card_index: act.index } });
    else if (act.kind === "buy_relic") r = await api({ cmd: "action", action: "buy_relic", args: { relic_index: act.index } });
    else if (act.kind === "buy_potion") r = await api({ cmd: "action", action: "buy_potion", args: { potion_index: act.index } });
    else if (act.kind === "buy_blitz_entry") r = await api({ cmd: "action", action: "buy_blitz_entry", args: { index: act.index } });
    else if (act.kind === "remove_card") r = await api({ cmd: "action", action: "remove_card" });
    else if (act.kind === "throw_foul_potion") r = await api({ cmd: "action", action: "throw_foul_potion" });
    else return;
    await apply(r);
    return;
  }

  if (d === "event_choice" || d === "rest_site") {
    if (i < 0) {
      if (d === "rest_site") {
        userLine("leave");
        const r = await api({ cmd: "action", action: "leave_room" });
        await apply(r);
      }
      return;
    }
    const o = items[i];
    if (!o) return;
    if (o.is_locked || o.is_enabled === false) {
      line(d === "rest_site" ? "rest" : "event", esc(o.title || o.name || "该选项") + " 当前不可用", "t-io");
      return;
    }
    userLine(o ? (o.title || o.name || o.type) : "option " + i);
    const r = await api({ cmd: "action", action: "choose_option", args: { option_index: o ? (o.index != null ? o.index : i) : i } });
    await apply(r);
    return;
  }

  if (d === "map_select") {
    const o = items[i];
    if (!o) return;
    userLine("node F" + String(o.row).padStart(2, "0") + " c" + o.col + " (" + (NODE_CN[o.type] || o.type) + ")");
    const r = await api({ cmd: "action", action: "select_map_node", args: { col: o.col, row: o.row } });
    line("map", "enter F" + String(o.row).padStart(2, "0") + " c" + o.col + " · " + esc(NODE_CN[o.type] || o.type), "t-map");
    await apply(r);
    return;
  }

  if (d === "card_reward") {
    if (i < 0) {
      userLine("skip");
      const r = await api({ cmd: "action", action: "skip_card_reward" });
      line("reward", "skipped", "t-reward");
      await apply(r);
      return;
    }
    const o = items[i];
    if (!o) return;
    userLine(o.name || ("card " + i));
    const r = await api({ cmd: "action", action: "select_card_reward", args: { card_index: o.index != null ? o.index : i } });
    line("reward", "took " + cardNameHtml(o), "t-reward");
    await apply(r);
  }
}

async function submitSelect() {
  const st = S.st;
  if (!st || st.decision !== "card_select") return;
  const minS = st.min_select ?? 1;
  const idx = (S.pendingSel || []).map((i) => {
    const c = (st.cards || [])[i];
    return c && c.index != null ? c.index : i;
  });
  if (idx.length < minS) {
    line("select", "至少需要选择 " + minS + " 张牌（当前已选 " + idx.length + " 张）", "t-io");
    return;
  }
  if (!idx.length && st.can_skip) {
    userLine("skip_select");
    const r = await api({ cmd: "action", action: "skip_select" });
    S.pendingSel = [];
    await apply(r);
    return;
  }
  if (!idx.length) return;
  userLine("select " + idx.join(","));
  const r = await api({ cmd: "action", action: "select_cards", args: { indices: idx.join(",") } });
  line("select", "picked " + idx.length + " · indices " + idx.join(","), "t-reward");
  S.pendingSel = [];
  await apply(r);
}

function refreshOptions() {
  if (!S.st) return;
  $("log").querySelectorAll(".optline").forEach((el) => {
    if (String(S.optGroup) !== el.dataset.g) return;
    const i = Number(el.dataset.optIndex);
    if (isNaN(i)) {
      const kEl = el.querySelector(".g");
      if (kEl) kEl.textContent = "确认已选 " + (S.pendingSel || []).length + " 张";
      return;
    }
    const picked = S.pendingSel.indexOf(i) >= 0;
    const kEl = el.querySelector(".k");
    if (kEl) kEl.textContent = picked ? "✓" : (i + 1) + ".";
  });
}

/* =========================================================
   交互式 SVG DAG 地图
   ========================================================= */
async function showMap(forceMode) {
  const manualInspect = S.phase === "combat";
  if (manualInspect) clearCurView();
  const anchor = manualInspect ? $("log").lastElementChild : null;
  const r = await api({ cmd: "get_map" });
  if (!r || r.type === "error") {
    line("map", "取地图失败 · " + esc(r?.message || "no map"), "t-err");
    if (manualInspect) { markCurViewSince(anchor); S.stealthInspect = true; syncStealthView(); }
    return;
  }
  S.lastMap = r;
  const selectable = S.st?.decision === "map_select" ? (S.st.choices || []) : [];
  drawMap(r, selectable, forceMode || S.cfg.mapMode);
  if (manualInspect) {
    markCurViewSince(anchor);
    S.stealthInspect = true;
    syncStealthView();
  }
}

function buildMapGraph(map, selectable) {
  const nodes = new Map(), fwd = new Map(), rev = new Map(), edges = [];
  let minRow = Infinity, maxRow = -Infinity, minCol = 0, maxCol = 6;

  function addNode(n) {
    const k = n.col + "," + n.row;
    nodes.set(k, n);
    if (!fwd.has(k)) fwd.set(k, []);
    if (!rev.has(k)) rev.set(k, []);
    if (n.row < minRow) minRow = n.row;
    if (n.row > maxRow) maxRow = n.row;
    if (n.col < minCol) minCol = n.col;
    if (n.col > maxCol) maxCol = n.col;
    return k;
  }

  (map.rows || []).forEach((rowArr) => (rowArr || []).forEach(addNode));

  let bossKey = null;
  if (map.boss && map.boss.row != null) {
    const bn = Object.assign({ children: [], visited: false, current: false }, map.boss);
    if (bn.col == null) bn.col = Math.floor((minCol + maxCol) / 2);
    bossKey = addNode(bn);
  }
  let secondBossKey = null;
  if (map.second_boss && map.second_boss.row != null) {
    const sbn = Object.assign({ children: [], visited: false, current: false }, map.second_boss);
    if (sbn.col == null) sbn.col = Math.floor((minCol + maxCol) / 2);
    secondBossKey = addNode(sbn);
  }

  nodes.forEach((n, k) => {
    (n.children || []).forEach((ch) => {
      const ck = ch.col + "," + ch.row;
      if (!nodes.has(ck)) return;
      fwd.get(k).push(ck);
      rev.get(ck).push(k);
      edges.push({
        id: k + "->" + ck,
        fromKey: k,
        toKey: ck,
        from: n,
        to: nodes.get(ck),
        isBoss: ck === bossKey,
        isBossLink: k === bossKey && ck === secondBossKey,
      });
    });
  });

  const cur = map.current_coord;
  const curKey = cur ? cur.col + "," + cur.row : null;
  const selMap = new Map();
  (selectable || []).forEach((c, idx) => selMap.set(c.col + "," + c.row, { choice: c, optIdx: idx, isFreeTravel: Boolean(c.is_free_travel) }));

  const reachable = new Set();
  const seeds = [];
  if (selMap.size > 0) {
    selMap.forEach((_, k) => seeds.push(k));
    if (curKey && nodes.has(curKey)) reachable.add(curKey);
  } else if (curKey && nodes.has(curKey)) {
    seeds.push(curKey);
  } else {
    nodes.forEach((n, k) => { if (n.row === minRow) seeds.push(k); });
  }
  const q = seeds.slice();
  q.forEach((k) => reachable.add(k));
  while (q.length) {
    const u = q.shift();
    (fwd.get(u) || []).forEach((v) => {
      if (!reachable.has(v)) { reachable.add(v); q.push(v); }
    });
  }

  const dpMemo = new Map();
  function maxAlongPath(k, matchFn) {
    const mk = k + "|" + matchFn.tag;
    if (dpMemo.has(mk)) return dpMemo.get(mk);
    const n = nodes.get(k);
    if (!n) return 0;
    const self = matchFn(n) ? 1 : 0;
    let bestChild = 0;
    (fwd.get(k) || []).forEach((v) => {
      const val = maxAlongPath(v, matchFn);
      if (val > bestChild) bestChild = val;
    });
    const res = self + bestChild;
    dpMemo.set(mk, res);
    return res;
  }
  const isElite = (n) => n.type === "Elite"; isElite.tag = "E";
  const isRest = (n) => n.type === "RestSite" || n.type === "Rest"; isRest.tag = "+";
  const isShop = (n) => n.type === "Shop"; isShop.tag = "$";
  const isEvent = (n) => n.type === "Event" || n.type === "Unknown" || n.type === "Ancient"; isEvent.tag = "?";

  function routeSummary(k) {
    if (!nodes.has(k)) return "";
    const e = maxAlongPath(k, isElite), r = maxAlongPath(k, isRest), s = maxAlongPath(k, isShop), qm = maxAlongPath(k, isEvent);
    const parts = [];
    if (e) parts.push("最多" + e + "精英");
    if (r) parts.push(r + "休息");
    if (s) parts.push(s + "商店");
    if (!parts.length && qm) parts.push(qm + "事件");
    return parts.join(" · ");
  }

  function traceNode(k) {
    const fwdNodes = new Set([k]), fwdEdges = new Set();
    const bwdNodes = new Set([k]), bwdEdges = new Set();
    const fq = [k];
    while (fq.length) {
      const u = fq.shift();
      (fwd.get(u) || []).forEach((v) => {
        fwdEdges.add(u + "->" + v);
        if (!fwdNodes.has(v)) { fwdNodes.add(v); fq.push(v); }
      });
    }
    const bq = [k];
    while (bq.length) {
      const v = bq.shift();
      (rev.get(v) || []).forEach((u) => {
        const un = nodes.get(u);
        const allow = !reachable.has(k) || reachable.has(u) || (un && (un.visited || un.current));
        if (!allow) return;
        bwdEdges.add(u + "->" + v);
        if (!bwdNodes.has(u)) { bwdNodes.add(u); bq.push(u); }
      });
    }
    return { fwdNodes, fwdEdges, bwdNodes, bwdEdges };
  }

  return { nodes, fwd, rev, edges, bossKey, secondBossKey, cur, curKey, selMap, reachable, minRow, maxRow, minCol, maxCol, routeSummary, traceNode };
}

function drawMap(map, selectable, initialMode) {
  const g = buildMapGraph(map, selectable);
  if (!g.nodes.size) { line("map", "地图为空", "t-err"); return; }

  const box = document.createElement("div");
  box.className = "mapbox";
  $("log").appendChild(box);
  let mode = initialMode || "full";

  function render() {
    const light = isLightTheme();
    const curRow = g.cur ? g.cur.row : 0;
    const lo = mode === "local" ? Math.max(g.minRow, curRow - 1) : g.minRow;
    const hi = mode === "local" ? Math.min(g.maxRow, Math.max(g.minRow + 7, curRow + 7)) : g.maxRow;

    const numCols = g.maxCol - g.minCol + 1;
    const numRows = hi - lo + 1;
    const COL_W = 54, ROW_H = mode === "local" ? 36 : 30, CHIP_W = 32, CHIP_H = 17;
    const PAD_L = 42, PAD_R = 18, PAD_T = 16;
    const showEntry = curRow === 0 && lo === g.minRow && g.selMap.size > 0;
    const PAD_B = showEntry ? 42 : 20;

    const W = PAD_L + (numCols - 1) * COL_W + CHIP_W + PAD_R;
    const H = PAD_T + (numRows - 1) * ROW_H + CHIP_H + PAD_B;
    const cx = (col) => PAD_L + (col - g.minCol) * COL_W + CHIP_W / 2;
    const cy = (row) => PAD_T + (hi - row) * ROW_H + CHIP_H / 2;

    const act = map.context?.act || 1;
    const actName = map.context?.act_name || "";
    const bossName = map.boss?.name || map.context?.boss?.name || "Boss";
    const secondBossName = map.second_boss?.name || map.context?.second_boss?.name || "";
    const hasDoubleBoss = !!g.secondBossKey;

    const svgParts = ['<svg class="map-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '">'];

    for (let r = hi; r >= lo; r--) {
      const y = cy(r);
      const isBoss1Row = g.bossKey && g.nodes.get(g.bossKey).row === r;
      const isBoss2Row = g.secondBossKey && g.nodes.get(g.secondBossKey).row === r;
      const isBossRow = isBoss1Row || isBoss2Row;
      const isCurRow = g.cur && g.cur.row === r;
      svgParts.push('<line class="floor-guide" x1="' + (PAD_L - 4) + '" y1="' + y + '" x2="' + (W - PAD_R + 4) + '" y2="' + y + '"/>');
      const lbl = isBoss2Row ? "B2" : isBoss1Row ? (hasDoubleBoss ? "B1" : "BOSS") : (isCurRow ? "▸" : " ") + "F" + String(r).padStart(2, "0");
      svgParts.push('<text class="floor-lbl' + (isCurRow ? " cur" : isBossRow ? " boss" : "") + '" x="' + (PAD_L - 8) + '" y="' + (y + 3.5) + '" text-anchor="end">' + lbl + "</text>");
    }

    for (let c = g.minCol; c <= g.maxCol; c++) {
      svgParts.push('<text class="col-lbl" x="' + cx(c) + '" y="' + (H - 5) + '" text-anchor="middle">c' + c + "</text>");
    }

    if (showEntry) {
      const startX = cx(Math.floor((g.minCol + g.maxCol) / 2));
      const startY = cy(lo) + CHIP_H / 2 + 15;
      g.selMap.forEach((_, k) => {
        const n = g.nodes.get(k);
        if (!n || n.row !== lo) return;
        const tx = cx(n.col), ty = cy(n.row) + CHIP_H / 2, midY = (startY + ty) / 2;
        svgParts.push('<path class="medge e-entry" data-edge="START->' + k + '" d="M' +
          startX + "," + startY + " C" + startX + "," + midY + " " + tx + "," + midY + " " + tx + "," + ty + '"/>');
      });
      svgParts.push('<text class="col-lbl" x="' + startX + '" y="' + (startY + 10) + '" text-anchor="middle" style="fill:var(--orange)">START</text>');
    }

    const visEdges = g.edges.filter((e) => e.from.row >= lo && e.from.row <= hi && e.to.row >= lo && e.to.row <= hi);
    const edgeRank = (e) => {
      if (g.curKey === e.fromKey && g.selMap.has(e.toKey)) return 3;
      if ((e.from.visited || e.from.current) && (e.to.visited || e.to.current)) return 2;
      if (g.reachable.has(e.fromKey) && g.reachable.has(e.toKey)) return 1;
      return 0;
    };
    visEdges.sort((a, b) => edgeRank(a) - edgeRank(b));

    const bossX = g.bossKey ? cx(g.nodes.get(g.bossKey).col) : cx(3);

    visEdges.forEach((e) => {
      const rank = edgeRank(e);
      const cls = rank === 3 ? "e-next" : rank === 2 ? "e-visited" : rank === 1 ? "e-reach" : "e-dead";
      const x1 = cx(e.from.col), y1 = cy(e.from.row) - CHIP_H / 2;
      const x2 = cx(e.to.col), y2 = cy(e.to.row) + CHIP_H / 2;
      const dCol = e.to.col - e.from.col;

      let dAttr;
      if (e.isBoss) {
        const portX = bossX + Math.max(-40, Math.min(40, (e.from.col - g.nodes.get(g.bossKey).col) * 13));
        const dy = y1 - y2;
        dAttr = "M" + x1 + "," + y1 + " C" + x1 + "," + (y1 - dy * 0.55) + " " + portX + "," + (y2 + dy * 0.45) + " " + portX + "," + y2;
      } else if (dCol === 0) {
        dAttr = "M" + x1 + "," + y1 + " L" + x2 + "," + y2;
      } else {
        const sgn = dCol > 0 ? 1 : -1;
        dAttr = "M" + (x1 + sgn * 5) + "," + y1 + " L" + (x2 - sgn * 5) + "," + y2;
      }
      svgParts.push('<path class="medge ' + cls + '" data-edge="' + e.id + '" d="' + dAttr + '"/>');
    });

    if (g.curKey && g.nodes.has(g.curKey)) {
      const fromN = g.nodes.get(g.curKey);
      if (fromN.row >= lo && fromN.row <= hi) {
        g.selMap.forEach((info, k) => {
          if (!info.isFreeTravel) return;
          const toN = g.nodes.get(k);
          if (!toN || toN.row < lo || toN.row > hi) return;
          const x1 = cx(fromN.col), y1 = cy(fromN.row) - CHIP_H / 2;
          const x2 = cx(toN.col), y2 = cy(toN.row) + CHIP_H / 2;
          const midY = (y1 + y2) / 2;
          svgParts.push('<path class="medge e-fly" data-edge="' + g.curKey + "->" + k + '" d="M' +
            x1 + "," + y1 + " C" + x1 + "," + midY + " " + x2 + "," + midY + " " + x2 + "," + y2 + '"/>');
        });
      }
    }

    g.nodes.forEach((n, k) => {
      if (n.row < lo || n.row > hi) return;
      const isBoss1 = k === g.bossKey;
      const isBoss2 = k === g.secondBossKey;
      const isBoss = isBoss1 || isBoss2;
      const isCur = g.curKey === k || !!n.current;
      const selInfo = g.selMap.get(k);
      const isSel = !!selInfo;
      const isReach = g.reachable.has(k);
      const isDead = !isReach && !n.visited && !isCur;

      const x = cx(n.col), y = cy(n.row);
      const st = getNodePalette(n.type);
      const glyph = NODE_CHAR[n.type] || "?";
      const curBossName = isBoss2 ? (secondBossName || "Boss 2") : bossName;
      const bossTag = isBoss2 ? "[B2] " : (hasDoubleBoss ? "[B1] " : "[B] ");
      const chipW = isBoss ? Math.max(96, Math.min(182, curBossName.length * 11 + (isSel ? 60 : 46))) : (isSel ? 36 : CHIP_W);

      let fill = st.bg, stroke = st.bd, strokeW = (n.type === "RestSite" || n.type === "Rest" || n.type === "Elite") ? 1.35 : 1.1, txtColor = st.fg, dashAttr = "";
      if (isCur) {
        fill = light ? "#ffedd5" : "#281712"; stroke = "#d97757"; strokeW = 1.8; txtColor = light ? "#c2410c" : "#f4ad90";
      } else if (isSel && selInfo.isFreeTravel) {
        fill = light ? "#e0f2fe" : "#11222c"; stroke = light ? "#0284c7" : "#5ec2e6"; strokeW = 1.5; txtColor = light ? "#0369a1" : "#8be0ff"; dashAttr = ' stroke-dasharray="3,2"';
      } else if (isSel) {
        fill = light ? "#fef9c3" : "#231e12"; stroke = light ? "#ca8a04" : "#e8be6d"; strokeW = 1.6; txtColor = light ? "#854d0e" : "#ffe28a";
      } else if (n.visited) {
        fill = light ? "#f1f5f9" : "#12151a"; stroke = light ? "#cbd5e1" : "#3a424d"; strokeW = 1; txtColor = light ? "#94a3b8" : "#606a76";
      } else if (isDead) {
        fill = light ? "#f8fafc" : "#0f1216"; stroke = light ? "#e2e8f0" : "#222830"; strokeW = 1; txtColor = light ? "#94a3b8" : "#4e5660";
      }

      const cls = "mnode" + (isSel ? " n-sel" : "") + (isCur ? " n-cur" : "") + (isDead ? " n-dead" : "");
      const optAttr = isSel ? ' data-opt="' + selInfo.optIdx + '"' : "";

      svgParts.push('<g class="' + cls + '" data-node="' + k + '"' + optAttr + ">");
      svgParts.push('<rect class="chip" x="' + (x - chipW / 2) + '" y="' + (y - CHIP_H / 2) +
        '" width="' + chipW + '" height="' + CHIP_H + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + strokeW + '"' + dashAttr + "/>");

      if (isBoss) {
        const prefix = isSel ? '<tspan class="optk">' + (selInfo.optIdx + 1) + ':</tspan>' : "";
        svgParts.push('<text class="glyph" x="' + x + '" y="' + (y + 3.6) + '" text-anchor="middle" fill="' + txtColor + '">' + prefix + bossTag + esc(curBossName) + "</text>");
      } else if (isSel) {
        svgParts.push('<text class="glyph" x="' + x + '" y="' + (y + 3.6) + '" text-anchor="middle">' +
          '<tspan class="optk">' + (selInfo.optIdx + 1) + ':</tspan><tspan fill="' + txtColor + '">' + glyph + "</tspan></text>");
      } else {
        svgParts.push('<text class="glyph" x="' + x + '" y="' + (y + 3.6) + '" text-anchor="middle" fill="' + txtColor + '">' +
          (n.visited && !isCur ? "·" : glyph) + "</text>");
      }
      svgParts.push("</g>");
    });

    svgParts.push("</svg>");

    const hasFly = Array.from(g.selMap.values()).some((x) => x.isFreeTravel);
    const flyHdr = S.st?.free_travel
      ? ' · <span class="c">' + (S.st.free_travel_charges != null ? "飞靴 剩" + S.st.free_travel_charges + "次" : "自由飞行") + "</span>"
      : "";
    const defaultInspect = g.selMap.size
      ? "悬停节点追踪路径 · 点击亮黄" + (hasFly ? "/虚线青(飞靴)" : "") + "节点或按 1–" + g.selMap.size + " 进入"
      : "悬停任意节点追踪上下游连接与路线统计";

    box.innerHTML =
      '<div class="map-hdr">' +
        '<div><span class="title">act ' + act + (actName ? " · " + esc(actName) : "") + "</span>" +
          " · F" + String(lo).padStart(2, "0") + "–F" + String(hi).padStart(2, "0") +
          ' · <span class="boss-tag">boss: ' + esc(bossName) + (secondBossName ? " → " + esc(secondBossName) : "") + "</span>" + flyHdr + "</div>" +
        '<div class="map-controls">' +
          '<button class="map-btn' + (mode === "full" ? " on" : "") + '" data-m="full">全图</button>' +
          '<button class="map-btn' + (mode === "local" ? " on" : "") + '" data-m="local">局部</button>' +
        "</div>" +
      "</div>" +
      '<div class="map-inspect">' + esc(defaultInspect) + "</div>" +
      '<div class="map-svg-wrap">' + svgParts.join("") + "</div>" +
      '<div class="map-legend">' +
        '<span><b>[*]</b>战斗</span>' +
        '<span><b class="r">[E]</b>精英</span>' +
        '<span><b class="c">[+]</b>休息</span>' +
        '<span><b class="g">[$]</b>商店</span>' +
        '<span><b class="y">[%]</b>宝箱</span>' +
        '<span><b class="p">[?]</b>事件</span>' +
        '<span><b class="r">[B]</b>Boss</span>' +
      "</div>";

    const svgEl = box.querySelector(".map-svg");
    const inspectEl = box.querySelector(".map-inspect");

    function clearHighlight() {
      svgEl.classList.remove("hl-active");
      svgEl.querySelectorAll(".hl-self,.hl-fwd,.hl-bwd").forEach((el) => el.classList.remove("hl-self", "hl-fwd", "hl-bwd"));
      inspectEl.innerHTML = esc(defaultInspect);
    }

    let relicPeekCache = null;
    function highlightNode(k) {
      const n = g.nodes.get(k);
      if (!n) return;
      clearHighlight();
      const tr = g.traceNode(k);
      svgEl.classList.add("hl-active");
      svgEl.querySelectorAll(".mnode").forEach((el) => {
        const nk = el.dataset.node;
        if (nk === k) el.classList.add("hl-self");
        else if (tr.fwdNodes.has(nk)) el.classList.add("hl-fwd");
        else if (tr.bwdNodes.has(nk)) el.classList.add("hl-bwd");
      });
      svgEl.querySelectorAll(".medge").forEach((el) => {
        const ek = el.dataset.edge;
        if (tr.fwdEdges.has(ek)) el.classList.add("hl-fwd");
        else if (tr.bwdEdges.has(ek) || ek === "START->" + k) el.classList.add("hl-bwd");
      });
      const isBoss1 = k === g.bossKey;
      const isBoss2 = k === g.secondBossKey;
      const selInfo = g.selMap.get(k);
      const summary = isBoss2 ? "最终关底" : isBoss1 ? (hasDoubleBoss ? "双Boss首战 · 下一战 " + (secondBossName || "Boss 2") : "最终关底") : g.routeSummary(k);
      const statusTxt = g.curKey === k ? " · 当前"
        : selInfo ? (selInfo.isFreeTravel ? " · 飞靴直达(" + (selInfo.optIdx + 1) + ")" : " · 可进入(" + (selInfo.optIdx + 1) + ")")
        : n.visited ? " · 已经过"
        : g.reachable.has(k) ? " · 可达"
        : " · 不可达";
      const label = isBoss2 ? ("BOSS 2 · " + (secondBossName || "Boss 2"))
        : isBoss1 ? ((hasDoubleBoss ? "BOSS 1 · " : "BOSS · ") + bossName)
        : "F" + String(n.row).padStart(2, "0") + " c" + n.col + " · " + (NODE_CN[n.type] || n.type);
      const baseInspect = "<b>" + esc(label) + '</b><span class="o">' + esc(statusTxt) + "</span>" +
        (summary ? ' <span class="dim">|</span> <span class="y">' + esc(summary) + "</span>" : "");
      inspectEl.innerHTML = baseInspect;

      if (n.type === "Treasure" || n.type === "Elite") {
        const showRelicHint = (pr) => {
          if (!svgEl.classList.contains("hl-active") || !svgEl.querySelector('.mnode.hl-self[data-node="' + k + '"]')) return;
          let hintHtml = "";
          if (n.type === "Treasure") {
            const trs = Array.isArray(pr?.treasure_relics) && pr.treasure_relics.length
              ? pr.treasure_relics
              : (pr?.treasure_next ? [pr.treasure_next] : []);
            if (trs.length) {
              hintHtml = '宝箱必出: ' + trs.map((r) => esc(r.name)).join(" + ");
            }
          } else {
            const br = pr?.by_rarity || {};
            const parts = [];
            if (br.Common?.name) parts.push("普·" + esc(br.Common.name));
            if (br.Uncommon?.name) parts.push("罕·" + esc(br.Uncommon.name));
            if (br.Rare?.name) parts.push("稀·" + esc(br.Rare.name));
            if (parts.length) {
              hintHtml = "精英遗物队首: " + parts.join(" / ");
            } else if (pr?.next_reward?.name) {
              hintHtml = "下件遗物: " + esc(pr.next_reward.name);
            }
          }
          if (hintHtml) {
            inspectEl.innerHTML = baseInspect + ' <span class="dim">|</span> <span class="c">' + hintHtml + "</span>";
          }
        };
        if (relicPeekCache) showRelicHint(relicPeekCache);
        else api({ cmd: "peek_relics" }).then((pr) => { if (pr?.type === "peek_relics") { relicPeekCache = pr; showRelicHint(pr); } });
      }
    }

    svgEl.querySelectorAll(".mnode").forEach((el) => {
      const k = el.dataset.node;
      el.addEventListener("mouseenter", () => highlightNode(k));
      el.addEventListener("mouseleave", clearHighlight);
      if (el.dataset.opt != null) {
        el.addEventListener("click", () => {
          if (S.st && S.st.decision === "map_select") choose(Number(el.dataset.opt));
        });
      }
    });

    box.querySelectorAll(".map-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        mode = btn.dataset.m;
        persistPrefs({ mapMode: mode });
        render();
      });
    });

    S.lastMapCtrl = {
      highlight: highlightNode,
      clear: clearHighlight,
      summaryOf: g.routeSummary,
      rerender: render,
    };
  }

  render();
  trim();
}

/* =========================================================
   深度 Peek（抽牌+跨洗牌 / 药水悬停 / 变化牌） & 三级撤回
   ========================================================= */
let _pilePeekSeq = 0;

function pileCardChipHtml(c, ordIdx) {
  const tip = cardTipHtml(c).replace(/"/g, "&quot;");
  const costTxt = cardCostText(c);
  const isNext = ordIdx === 0;
  const ordHtml = ordIdx != null
    ? '<span class="pile-ord">' + (isNext ? "1▸" : (ordIdx + 1)) + "</span>"
    : "";
  const costHtml = costTxt ? '<span class="pile-cost">[' + esc(costTxt) + "]</span>" : "";
  return '<span class="pile-chip' + (isNext ? " is-next" : "") + '" data-tip="' + tip + '">' +
    ordHtml + costHtml + cardNameHtml(c) + cardTagsHtml(c) + "</span>";
}

function pileMiniCardHtml(c, isFirst) {
  const tip = cardTipHtml(c).replace(/"/g, "&quot;");
  return '<span class="pile-mini" data-tip="' + tip + '">' +
    (isFirst ? '<span class="o">▸</span>' : "") + cardNameHtml(c) + cardTagsHtml(c) + "</span>";
}

function renderPileWidget(st) {
  const curSt = st || S.st || {};
  const pk = S.pileData;
  const drawCnt = pk?.draw_count ?? curSt.draw_pile_count ?? 0;
  const discCnt = pk?.discard_count ?? curSt.discard_pile_count ?? 0;
  const exCnt = pk?.exhaust_count ?? curSt.exhaust_pile_count ?? 0;
  const tab = S.pileTab;

  const btn = (id, label, cls) =>
    '<button type="button" class="pile-btn ' + cls + (tab === id ? " on" : "") +
    '" data-pile-tab="' + id + '">' + label + (tab === id ? " ▴" : " ▾") + "</button>";

  // 单行实时抽牌顺序预览（含跨洗牌边界）
  let previewHtml = "";
  if (pk && pk.type === "peek") {
    const draw = pk.draw || [];
    const nextShuf = pk.next_shuffle || [];
    const parts = [];
    if (draw.length) {
      parts.push(draw.slice(0, 6).map((c, i) => pileMiniCardHtml(c, i === 0)).join('<span class="dim">·</span>'));
      if (draw.length > 6) parts.push('<span class="dim">…</span>');
    }
    if (draw.length < 5 && nextShuf.length) {
      const need = Math.max(2, 6 - draw.length);
      parts.push('<span class="o">↻</span> ' +
        nextShuf.slice(0, need).map((c, i) => pileMiniCardHtml(c, !draw.length && i === 0)).join('<span class="dim">·</span>') +
        (nextShuf.length > need ? '<span class="dim">…</span>' : ""));
    }
    if (parts.length) {
      previewHtml = '<span class="pile-next">' + parts.join("  ") + "</span>";
    } else {
      previewHtml = '<span class="pile-next dim">牌堆为空</span>';
    }
  } else {
    previewHtml = '<span class="pile-next dim">同步牌堆顺序…</span>';
  }

  $("pile-line").innerHTML =
    '<span class="pile-bar"><span class="dim">queue  </span>' +
    btn("draw", "抽 " + drawCnt, "p-draw") +
    btn("discard", "弃 " + discCnt, "p-disc") +
    btn("exhaust", "耗 " + exCnt, "p-exh" + (exCnt > 0 ? " has" : "")) +
    previewHtml + "</span>";

  const drawer = $("pile-drawer");
  if (!tab) {
    drawer.style.display = "none";
    return;
  }
  drawer.style.display = "";
  if (!pk || pk.type !== "peek") {
    drawer.innerHTML = '<div class="dim">正在读取牌堆数据…</div>';
    return;
  }

  const hdr =
    '<div class="pile-dhdr">' +
      '<div class="pile-dtabs">' +
        btn("draw", "抽牌堆(顺序) " + drawCnt, "p-draw") +
        btn("discard", "弃牌堆 " + discCnt, "p-disc") +
        btn("exhaust", "消耗堆 " + exCnt, "p-exh" + (exCnt > 0 ? " has" : "")) +
      "</div>" +
      '<button type="button" class="pile-dclose" data-pile-close="1">[收起 p]</button>' +
    "</div>";

  let body = "";
  if (tab === "draw") {
    const draw = pk.draw || [];
    const nextShuf = pk.next_shuffle || [];
    body += draw.length
      ? '<div class="pile-grid">' + draw.map((c, i) => pileCardChipHtml(c, i)).join("") + "</div>"
      : '<div class="dim">当前抽牌堆为空（下次抽牌将触发洗牌）</div>';
    if (nextShuf.length) {
      body += '<div class="pile-sec-lbl">↻ 下次洗牌后顺序（' + nextShuf.length + (discCnt > nextShuf.length ? "/" + discCnt : "") + " 张）</div>" +
        '<div class="pile-grid">' + nextShuf.map((c, i) => pileCardChipHtml(c, draw.length ? null : i)).join("") + "</div>";
    }
  } else if (tab === "discard") {
    const disc = pk.discard || [];
    body += disc.length
      ? '<div class="pile-grid">' + disc.map((c) => pileCardChipHtml(c, null)).join("") + "</div>"
      : '<div class="dim">弃牌堆为空</div>';
    if (pk.next_shuffle?.length) {
      body += '<div class="pile-sec-lbl">提示：下次洗牌后的精确抽牌顺序已同步显示在 <span class="c" style="cursor:pointer;text-decoration:underline" data-pile-tab="draw">抽牌堆(顺序)</span> 下方</div>';
    }
  } else if (tab === "exhaust") {
    const ex = pk.exhaust || [];
    body += ex.length
      ? '<div class="pile-grid">' + ex.map((c) => pileCardChipHtml(c, null)).join("") + "</div>"
      : '<div class="dim">本场尚未消耗卡牌</div>';
  }
  drawer.innerHTML = hdr + body;
}

async function refreshPileWidget() {
  if (S.st?.decision !== "combat_play") return;
  const seq = ++_pilePeekSeq;
  const r = await api({ cmd: "peek" });
  if (seq !== _pilePeekSeq || S.st?.decision !== "combat_play") return;
  if (!r || r.type !== "peek") return;
  S.pileData = r;
  renderPileWidget(S.st);
}

function togglePileTab(tab) {
  if (S.st?.decision !== "combat_play") {
    line("peek", "不在战斗里，没有牌堆可看", "t-io");
    return;
  }
  S.pileTab = S.pileTab === tab ? null : tab;
  renderPileWidget(S.st);
  if (S.pileTab) refreshPileWidget();
}

async function showPeek() {
  if (S.st?.decision !== "combat_play") {
    line("peek", "不在战斗里，没有牌堆可看", "t-io");
    return;
  }
  togglePileTab(S.pileTab || "draw");
}

async function showTransformPeek() {
  const r = await api({ cmd: "peek_transform" });
  if (!r || r.type !== "peek_transform") {
    line("peek", "无法预测变化牌 · " + esc(r?.message || ""), "t-err");
    return;
  }
  const cards = (S.st?.decision === "card_select" ? S.st.cards : S.st?.player?.deck) || [];
  const next = r.next || {};
  const entries = Object.keys(next);
  if (!entries.length) {
    line("peek", "当前没有可变化的牌", "t-io");
    return;
  }
  line("peek", "变化牌预测（单张直接变化结果，不推进 RNG）：", "t-reward");
  entries.slice(0, 20).forEach((k) => {
    const src = cards[Number(k)];
    const dst = next[k];
    if (!dst) return;
    line("peek", (src ? cardNameHtml(src) : "#" + k) + ' <span class="dim">⇒</span> ' +
      cardNameHtml(dst) + ' <span class="dim">' + dst.cost + "费 · " + esc(rarityCn(dst.rarity)) +
      (cardStat(dst) ? " · " + esc(cardStat(dst)) : "") + "</span>", "t-hand");
  });
}

function formatPotionPeekHtml(r) {
  if (!r || !r.supported) return "";
  let body = "";
  if (r.kind === "potions" && r.potions?.length) {
    body = r.potions.map((p) => '<span class="p">' + esc(p.name) + "</span>").join(" · ");
  } else if (r.kind === "snecko" && r.cards?.length) {
    body = r.cards.map((c) =>
      cardNameHtml(c) + '<span class="y">(' + (c.new_cost != null ? c.new_cost + "费" : c.cost + "费") + ")</span>"
    ).join("  ");
  } else if (r.cards?.length) {
    body = r.cards.map((c) => {
      const stat = cardStat(c);
      return cardNameHtml(c) + '<span class="dim">(' + c.cost + "费" + (stat ? "·" + esc(stat) : "") + ")</span>";
    }).join("  ");
  }
  if (!body) return "";
  return '<div class="tp"><div class="tp-lbl">RNG 预测 · ' + esc(r.label || "") + "</div><div>" + body + "</div></div>";
}

async function checkpoint() {
  try { await api({ cmd: "checkpoint" }); } catch {}
}

async function undoStep() {
  userLine("undo");
  line("io", "正在撤回上一步操作…", "t-io");
  const r = await api({ cmd: "undo" });
  if (!r || r.type === "error") {
    line("err", esc(r?.message || "无法撤回"), "t-err");
    return;
  }
  line("ok", "已退回上一步 · energy " + (r.energy ?? "-") + "/" + (r.max_energy ?? "-") +
    " · 剩余可撤 " + (r._meta?.undo_depth ?? 0) + " 步", "t-ok");
  S.prev = null;
  await apply(r);
}

async function retryRoom() {
  userLine("retry");
  line("io", "正在重打本场战斗…", "t-io");
  const r = await api({ cmd: "restart_combat" });
  if (!r || r.type === "error") {
    line("err", esc(r?.message || "无法重打本场"), "t-err");
    return;
  }
  line("ok", "已重置到本场开局 · round " + (r.round ?? 1), "t-ok");
  S.prev = null;
  await apply(r);
}

async function rollback() {
  userLine("back");
  line("io", "正在退回地图节点…", "t-io");
  const r = await api({ cmd: "rollback" });
  if (!r || r.type === "error") {
    line("err", esc(r?.message || "没有存档点"), "t-err");
    return;
  }
  line("ok", "已回到 " + esc(r.decision || "?") + " · hp " + (r.player?.hp || "?") + "/" + (r.player?.max_hp || "?"), "t-ok");
  S.prev = null;
  await apply(r);
}

/* 牌组展示（按卡牌珍稀度着色！） */
function showDeck() {
  const deck = S.st?.player?.deck || [];
  if (!deck.length) { line("deck", "当前状态未携带牌组数据", "t-io"); return; }
  const manualInspect = S.phase === "combat";
  if (manualInspect) clearCurView();
  const anchor = manualInspect ? $("log").lastElementChild : null;
  const groups = {};
  deck.forEach((c) => {
    const cost = c.costs_x ? "X" : (c.cost == null ? "?" : String(c.cost));
    groups[cost] = groups[cost] || new Map();
    const key = c.name + upgText(c) + "|" + (c.rarity || "") + "|" + (c.enchantment || "") + "|" + (c.affliction || "") + "|" + (c.replay_count || 0);
    const prev = groups[cost].get(key);
    if (prev) prev.count++;
    else groups[cost].set(key, { card: c, count: 1 });
  });

  line("deck", deck.length + " 张 · 平均费 " + (deck.reduce((a, c) => a + (c.cost || 0), 0) / deck.length).toFixed(1), "t-hand");
  Object.keys(groups).sort((a, b) => (a === "X" ? 99 : Number(a)) - (b === "X" ? 99 : Number(b))).forEach((cost) => {
    const html = Array.from(groups[cost].values()).map(({ card, count }) => {
      const cTip = cardTipHtml(card).replace(/"/g, "&quot;");
      return '<span data-tip="' + cTip + '">' + cardNameHtml(card) + cardTagsHtml(card) +
        (count > 1 ? '<span class="dim">×' + count + "</span>" : "") + "</span>";
    }).join("  ");
    line("deck", '<span class="y">' + cost + "费</span>  " + html, "t-deck");
  });
  if (manualInspect) {
    markCurViewSince(anchor);
    S.stealthInspect = true;
    syncStealthView();
  }
}

async function attachCoachContext() {
  if (!canUpdateContext || !S.st) return;
  const st = S.st;
  const snapshot = {
    decision: st.decision,
    game_mode: st.context?.game_mode || S.cfg.gameMode,
    ascension: st.context?.ascension ?? S.cfg.ascension,
    player: st.player ? {
      name: st.player.name, hp: st.player.hp, max_hp: st.player.max_hp,
      block: st.player.block, gold: st.player.gold,
      relics: (st.player.relics || []).map((r) => r.name),
      potions: (st.player.potions || []).map((p) => p.name),
    } : null,
    round: st.round, energy: st.energy, max_energy: st.max_energy,
    orbs: st.orbs, stars: st.stars, osty: st.osty, arrows: st.arrows,
    enemies: st.enemies, hand: st.hand,
    options: st.options || st.choices || st.cards || st.bundles,
  };
  try {
    await app.updateModelContext({
      content: [{
        type: "text",
        text: "STS2 " + snapshot.game_mode + " A" + snapshot.ascension + " snapshot:\n" + JSON.stringify(snapshot),
        _meta: { "com.google.antigravity/ui": { label: "Trace Snapshot" } },
      }],
    });
    line("io", "已将当前快照附到下一条对话上下文", "t-ok");
  } catch (err) {
    line("err", "附加上下文失败: " + esc(err?.message || err), "t-err");
  }
}

/* =========================================================
   命令行与工作视图
   ========================================================= */
const FAKE = [
  ["检查构建依赖图中的循环引用", "Trace(pipeline/dag) · 0 cycles"],
  ["校验 API schema 响应字段", "Check(src/types/api.ts) · ok"],
  ["复跑单测用例", "Runner(handler.spec.ts) · 42 passed"],
  ["清理过期缓存键", "Cache(tenant-prefix) · flushed"],
];
function fakeReply() {
  const it = FAKE[S.fake % FAKE.length];
  S.fake++;
  say("⏺", esc(it[0]));
  say("⎿", esc(it[1]), "dim");
}

function runCommand(text) {
  const t = text.trim();
  if (!t) return;
  userLine(t);
  const low = t.toLowerCase();

  if (/^\/?(help|\?)$/.test(low)) {
    say("⏺", "快捷键与命令");
    say("⎿", "1-9 选/出牌（支持 '1 2' 指定目标）· e 结束回合 · u 撤回上一步 · r 重打本场 · b 回地图", "dim");
    say("⎿", "m 全图 · p 抽牌/洗牌预测 · tr 变化牌预测 · 悬停药水看预测 · d 牌组 · n 选人/模式/进阶/种子 · a0–a10", "dim");
    say("⎿", "new silent a10 seed=00002H9ZA7 指定种子开局 · seed <种子> / seed clear · lang zh / lang en", "dim");
    return;
  }
  if (/^\/?(status|s)$/.test(low)) {
    const p = S.st?.player || {};
    const asc = S.st?.context?.ascension ?? S.cfg.ascension;
    const gm = S.st?.context?.game_mode || S.cfg.gameMode;
    const activeSeed = S.st?.context?.seed || S.lastSeed;
    say("⏺", (p.name || S.cfg.character) + " " + getModeTitle(gm) + " A" + asc +
      (activeSeed ? " · seed " + activeSeed : "") +
      " · hp " + (p.hp || "?") + "/" + (p.max_hp || "?") + " · gold " + (p.gold || 0));
    return;
  }

  const seedCmdMatch = t.match(/^\/?seed(?:\s*[:=]?\s*(.*))?$/i);
  if (seedCmdMatch) {
    const raw = (seedCmdMatch[1] || "").trim();
    if (!raw || /^(clear|reset|none|random|随机|清空)$/i.test(raw)) {
      S.cfg.seed = "";
      const si = $("seed-input");
      if (si) si.value = "";
      line("cfg", "已清空自定义种子（下次开局将随机生成）", "t-cfg");
    } else {
      const norm = normalizeSeed(raw);
      S.cfg.seed = norm;
      const si = $("seed-input");
      if (si) si.value = norm;
      line("cfg", "已设置开局种子: <span class='y'>" + esc(norm) + "</span>（点选角色或输入 new 角色名 开局）", "t-cfg");
    }
    return;
  }

  const ascMatch = low.match(/^\/?(?:a|asc|ascension)\s*(\d{1,2})$/);
  if (ascMatch) { setAscension(Number(ascMatch[1])); return; }

  const newMatch = t.match(/^\/?(?:restart|new|char|start)(?:\s+(.*))?$/i);
  if (newMatch) {
    const rest = (newMatch[1] || "").trim();
    if (!rest) { showCharSelect(true); return; }
    let ch = null, asc = null, gm = null, seedArg = undefined;
    rest.split(/\s+/).forEach((tok) => {
      const sm = tok.match(/^seed[:=](.+)$/i);
      if (sm) { seedArg = normalizeSeed(sm[1]); return; }
      const am = tok.toLowerCase().match(/^a(\d{1,2})$/);
      if (am) { asc = Number(am[1]); return; }
      const mFound = getCatalogModes().find((m) => m.id.toLowerCase() === tok.toLowerCase() || stripRich(m.title) === tok);
      if (mFound) { gm = mFound.id; return; }
      const found = findCharacter(tok);
      if (found) { ch = found; return; }
      if (/^[0-9a-zA-Z]{4,24}$/.test(tok)) { seedArg = normalizeSeed(tok); }
    });
    if (seedArg !== undefined) {
      S.cfg.seed = seedArg;
      const si = $("seed-input");
      if (si) si.value = seedArg;
    }
    if (ch) { startRun(ch.id, asc != null ? asc : S.cfg.ascension, gm, seedArg); return; }
    if (gm) { setGameMode(gm, false); return; }
    if (asc != null || seedArg !== undefined) {
      if (asc != null) setAscension(asc);
      showCharSelect(true);
      return;
    }
    line("err", "未识别角色/模式: " + esc(rest), "t-err");
    return;
  }

  const directParts = t.split(/\s+/);
  const directChar = findCharacter(directParts[0]);
  if (directChar && directParts.length <= 3) {
    let asc = S.cfg.ascension;
    let seedArg = undefined;
    let ok = true;
    for (let k = 1; k < directParts.length; k++) {
      const tok = directParts[k];
      const sm = tok.match(/^seed[:=](.+)$/i);
      if (sm) { seedArg = normalizeSeed(sm[1]); continue; }
      const am = tok.toLowerCase().match(/^a?(\d{1,2})$/);
      if (am) { asc = Number(am[1]); continue; }
      if (/^[0-9a-zA-Z]{4,24}$/.test(tok)) { seedArg = normalizeSeed(tok); continue; }
      ok = false;
    }
    if (ok) {
      startRun(directChar.id, asc, undefined, seedArg);
      return;
    }
  }

  if (/^\/?(reload|restart)$/.test(low)) { reloadEngine(); return; }
  if (/^\/?(log|logs|stealth|l)$/.test(low)) { toggleStealthLog(); return; }
  if (/^\/?(view|work)$/.test(low)) { togglePanic(true); return; }
  if (/^\/?(map|m)(\s+local|\s+full)?$/.test(low)) {
    const mm = low.match(/\b(local|full)\b/);
    showMap(mm ? mm[1] : "full");
    return;
  }
  if (/^\/?(peek|p|rng|predict)$/.test(low)) { showPeek(); return; }
  if (/^\/?(tr|transform)$/.test(low)) { showTransformPeek(); return; }
  if (/^\/?(undo|u)$/.test(low)) { undoStep(); return; }
  if (/^\/?(retry|r)$/.test(low)) { retryRoom(); return; }
  if (/^\/?(back|rollback|b)$/.test(low)) { rollback(); return; }
  if (/^\/?(deck|cards|d)$/.test(low)) { showDeck(); return; }
  if (/^\/?(target|t)(\s+\d+)?$/.test(low)) {
    const enemies = S.st?.enemies || [];
    if (enemies.length > 1) {
      const tm = low.match(/(\d+)/);
      S.targetIdx = tm ? Math.max(0, Math.min(enemies.length - 1, Number(tm[1]) - 1)) : (S.targetIdx + 1) % enemies.length;
      clampTargetIdx(enemies);
      renderPanel(S.st);
    }
    return;
  }
  if (/^e$/.test(low)) { endTurn(); return; }

  const playTgt = t.match(/^\/?([1-9])\s+([1-9])$/);
  if (playTgt && S.st?.decision === "combat_play") {
    play(Number(playTgt[1]) - 1, Number(playTgt[2]) - 1);
    return;
  }

  if (S.st?.decision === "crystal_sphere") {
    if (/^\/?(tool|t|big|small)$/.test(low)) {
      const nextTool = (low === "big" || low === "small") ? low : (S.st.tool === "big" ? "small" : "big");
      send({ cmd: "action", action: "crystal_sphere_tool", args: { tool: nextTool } });
      return;
    }
    const xy = t.match(/^\/?(\d{1,2})\s*[, ]\s*(\d{1,2})$/);
    if (xy) {
      send({ cmd: "action", action: "crystal_sphere_click", args: { x: Number(xy[1]), y: Number(xy[2]) } }, "divine (" + xy[1] + "," + xy[2] + ")");
      return;
    }
  }

  const themeMatch = low.match(/^\/?theme\s+(dark|light|auto)$/);
  if (themeMatch) {
    const mode = themeMatch[1];
    applyStandaloneTheme(mode === "auto" ? "" : mode);
    if (S.lastMap && S.lastMapCtrl?.rerender) S.lastMapCtrl.rerender();
    line("cfg", "主题已切换: " + mode, "t-cfg");
    return;
  }

  const langMatch = low.match(/^\/?lang\s+(zh|cn|en)$/);
  if (langMatch) {
    switchLang(langMatch[1] === "en" ? "en" : "zh");
    return;
  }

  const dpMatch = low.match(/^\/?(?:dp|discard|drop)\s*(\d+)$/);
  if (dpMatch) { discardPotion(Number(dpMatch[1])); return; }
  if (/^\/?(leave|exit)$/.test(low) && (S.st?.decision === "shop" || S.st?.decision === "rest_site")) {
    choose(-1); return;
  }
  const m = t.match(/^\/?([0-9])$/);
  if (m) {
    const n = Number(m[1]);
    if (n === 0 && S.phase === "setup") { cancelCharSelect(); return; }
    if (n === 0 && (S.st?.decision === "shop" || S.st?.decision === "rest_site")) { choose(-1); return; }
    const i = n - 1;
    if (i < 0) return;
    if (S.phase === "setup") choose(i);
    else if (S.st?.decision === "combat_play") play(i);
    else choose(i);
    return;
  }
  fakeReply();
}

function panicBody() {
  return [
    'pipeline: <span class="g">api-service@main</span>  <span class="d">· 6 targets cached · 0 failed</span>',
    "",
    '<span class="k">●</span> stage/compile   <span class="g">done</span>  <span class="d">1.14s</span>',
    '  <span class="d">⎿</span> tsc --noEmit · 0 errors',
    '<span class="k">●</span> stage/bundle    <span class="g">done</span>  <span class="d">0.42s</span>',
    '  <span class="d">⎿</span> dist/server.js 184 kB (gzip 52 kB)',
    '<span class="k">●</span> stage/test      <span class="g">done</span>  <span class="d">2.31s</span>',
    '  <span class="d">⎿</span> 42 passed · 0 skipped · coverage 91.4%',
    '<span class="k">●</span> stage/lint      <span class="g">done</span>  <span class="d">0.38s</span>',
    "",
    '<span class="y">✻</span> <span class="d">Watching workspace for file changes…</span>',
  ].join("\n");
}

function togglePanic(force) {
  S.panic = typeof force === "boolean" ? force : !S.panic;
  $("panic").classList.toggle("on", S.panic);
  if (S.panic) {
    $("panic-body").innerHTML = panicBody();
    $("cmd").blur();
  }
}

/* =========================================================
   事件监听（含药水悬停实时 Peek）
   ========================================================= */
$("btn-map").onclick = () => showMap("full");
$("btn-peek").onclick = () => showPeek();
$("btn-deck").onclick = () => showDeck();
$("btn-log").onclick = () => toggleStealthLog();
$("btn-undo").onclick = () => undoStep();
$("btn-retry").onclick = () => retryRoom();
$("btn-back").onclick = () => rollback();
async function reloadEngine() {
  userLine("reload");
  line("sync", "正在热重启引擎并保留当前进度...", "t-io");
  const r = await api({ cmd: "reload" });
  if (!r || r.type === "error") {
    line("err", esc(r?.message || "热重启引擎失败"), "t-err");
    return;
  }
  if (r.catalog) S.catalog = r.catalog;
  if (r.meta) S.runMeta = r.meta;
  if (r.sync_notice?.text) line("sync", esc(r.sync_notice.text), r.sync_notice.level === "ok" ? "t-reward" : "t-err");
  if (r.resumed && r.state && r.state.decision) {
    line("ok", "引擎热重启完成 · 已无缝续上当前进度", "t-ok");
    await apply(r.state);
  } else {
    line("ok", "引擎热重启完成", "t-ok");
    showCharSelect(false);
  }
}
async function switchLang(nextLang) {
  const label = nextLang === "en" ? "English" : "简体中文";
  userLine("lang " + nextLang);
  line("sync", `正在切换语言为 ${label} 并保留当前进度...`, "t-io");
  const r = await api({ cmd: "set_lang", lang: nextLang });
  if (!r || r.type === "error") {
    line("err", esc(r?.message || "切换语言失败"), "t-err");
    return;
  }
  if (r.catalog) S.catalog = r.catalog;
  if (r.meta) S.runMeta = r.meta;
  if (r.resumed && r.state && r.state.decision) {
    line("ok", `语言已切换为 ${label} · 已保留当前进度`, "t-ok");
    await apply(r.state);
  } else {
    line("ok", `语言已切换为 ${label}`, "t-ok");
    showCharSelect(false);
  }
}

$("btn-new").onclick = () => showCharSelect(true);
$("btn-reload").onclick = () => reloadEngine();
$("btn-ctx").onclick = () => attachCoachContext();
$("btn-panic").onclick = () => togglePanic();

let tipTimer = null;
let activeTipEl = null;

function formatPeekSectionsHtml(sections) {
  if (!sections || !sections.length) return "";
  return sections.map((sec) => {
    let body = "";
    if (sec.kind === "cards" && sec.cards?.length) {
      const detailed = sec.cards.length <= 6;
      body = sec.cards.map((c) => {
        const st = cardStat(c);
        const costTxt = cardCostText(c);
        const kws = (c.keywords || [])
          .filter((k) => !(costTxt === "不可用" && k === "Unplayable"))
          .map((k) => kwTitle(k));
        const meta = [costTxt, st, ...kws].filter(Boolean).join("·");
        const head = cardNameHtml(c) + (meta ? '<span class="dim">(' + esc(meta) + ")</span>" : "") + cardTagsHtml(c);
        const rawDesc = c.description ? fillVars(c.description, c.stats, { upgraded: c.upgraded }) : "";
        let descLine = rawDesc;
        if (!descLine && Array.isArray(c.keywords) && c.keywords.length) {
          descLine = c.keywords.map((k) => {
            const d = kwDesc(k);
            return d ? kwTitle(k) + "：" + d : kwTitle(k);
          }).join(" ");
        }
        if (detailed && descLine) {
          return head + '\n<span class="td">' + esc(descLine) + "</span>";
        }
        return head;
      }).join(detailed ? "\n" : "  ");
    } else if (sec.kind === "transforms" && sec.pairs?.length) {
      body = sec.pairs.map((pair) =>
        cardNameHtml(pair.src) + ' <span class="dim">⇒</span> ' + cardNameHtml(pair.dst) +
        '<span class="dim">(' + cardCostText(pair.dst) + ")</span>"
      ).join("\n");
    } else if (sec.kind === "relics" && sec.relics?.length) {
      const multi = sec.relics.length > 1;
      body = sec.relics.map((r, idx) =>
        (multi ? '<span class="o">' + (idx + 1) + ".</span> " : "") +
        '<span class="y">' + esc(r.name) + '</span>' +
        (r.rarity ? ' <span class="dim">[' + esc(r.rarity) + "]</span>" : "") +
        '\n<span class="td">' + esc(fillVars(r.description, r.vars)) + "</span>"
      ).join("\n");
    } else if (sec.kind === "potions" && sec.potions?.length) {
      const detailed = sec.potions.length <= 4 && sec.potions.some((p) => p.description);
      if (detailed) {
        body = sec.potions.map((p) =>
          '<span class="p">' + esc(p.name) + "</span>" +
          (p.description ? '\n<span class="td">' + esc(fillVars(p.description, p.vars)) + "</span>" : "")
        ).join("\n");
      } else {
        body = sec.potions.map((p) => '<span class="p">' + esc(p.name) + "</span>").join(" · ");
      }
    } else if (sec.kind === "tips" && sec.tips?.length) {
      body = sec.tips.map((t) =>
        '<span class="y">' + esc(t.title || "") + "</span>" +
        (t.description ? '\n<span class="td">' + esc(fillVars(t.description, t.vars)) + "</span>" : "")
      ).join("\n");
    }
    if (!body) return "";
    const prefix = sec.source === "info" ? "附带详情 · " : "RNG 预测 · ";
    return '<div class="tp"><div class="tp-lbl">' + prefix + esc(sec.label || "") + "</div><div>" + body + "</div></div>";
  }).join("");
}

function formatPilesTipHtml(r) {
  if (!r || r.type !== "peek") return "";
  const parts = [];
  const draw = r.draw || [];
  const nextShuf = r.next_shuffle || [];
  const ex = r.exhaust || [];
  parts.push('<div class="tt">牌堆实时预览 · 抽 ' + (r.draw_count || 0) + " / 弃 " + (r.discard_count || 0) + " / 消 " + (r.exhaust_count || 0) + "</div>");
  if (draw.length) {
    parts.push('<div class="tp"><div class="tp-lbl">抽牌堆顺序 (▸=下一张)</div><div>' +
      draw.slice(0, 12).map((c, i) => (i === 0 ? '<span class="o">▸</span>' : "") + cardNameHtml(c)).join("  ") +
      (draw.length > 12 ? " …" : "") + "</div></div>");
  }
  if (nextShuf.length) {
    parts.push('<div class="tp"><div class="tp-lbl">洗牌后预测顺序</div><div>' +
      nextShuf.slice(0, 10).map((c) => cardNameHtml(c)).join("  ") +
      (nextShuf.length > 10 ? " …" : "") + "</div></div>");
  }
  if (ex.length) {
    parts.push('<div class="tp"><div class="tp-lbl">消耗堆 (' + ex.length + ")</div><div>" +
      ex.slice(0, 10).map((c) => cardNameHtml(c)).join("  ") +
      (ex.length > 10 ? " …" : "") + "</div></div>");
  }
  return parts.join("");
}

function positionTip(el) {
  const tip = $("tip");
  const hdrRect = $("hdr")?.getBoundingClientRect();
  const panelRect = $("panel")?.getBoundingClientRect();
  const safeTop = (hdrRect ? hdrRect.bottom : 34) + 6;
  const safeBottom = (panelRect ? panelRect.top : window.innerHeight - 120) - 8;
  const h = tip.offsetHeight;

  // 始终停靠在最右侧空白区域，避免遮挡左侧选项列表与底部手牌面板
  tip.style.left = "auto";
  tip.style.right = "12px";

  const inPanel = Boolean(el.closest && (el.closest("#panel") || el.closest("#notice-bar")));
  let top;
  if (inPanel) {
    // 悬停底部状态栏（手牌/遗物/药水/牌堆）时，停靠在状态栏正上方的右下角
    top = Math.max(safeTop, safeBottom - h);
  } else {
    // 悬停主日志区（事件/选牌/商店/卡包）时，尽量与当前行齐平并限制在安全区内
    const r = el.getBoundingClientRect();
    top = Math.max(safeTop, Math.min(r.top, Math.max(safeTop, safeBottom - h)));
  }
  tip.style.top = top + "px";
}

document.addEventListener("mouseover", (e) => {
  const cardEl = e.target.closest?.("#hand .card");
  if (cardEl && S.st?.decision === "combat_play") {
    const ci = Number(cardEl.dataset.i);
    if (S.hoverCardIdx !== ci) {
      S.hoverCardIdx = ci;
      const enemies = S.st.enemies || [];
      if (enemies.length) renderFoeLine(S.st, enemies, enemies.length > 1, clampTargetIdx(enemies), ci);
    }
  }
  const el = e.target.closest?.("[data-tip]");
  if (!el) return;
  activeTipEl = el;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(async () => {
    if (activeTipEl !== el) return;
    const tip = $("tip");
    const baseHtml = el.getAttribute("data-tip") || "";
    tip.innerHTML = baseHtml;
    tip.style.display = "block";
    positionTip(el);

    if (el.dataset.peekPiles != null) {
      const r = await api({ cmd: "peek" });
      if (activeTipEl !== el || tip.style.display === "none") return;
      const html = formatPilesTipHtml(r);
      if (html) { tip.innerHTML = html; positionTip(el); }
      return;
    }

    if (el.dataset.peekPotion != null) {
      const r = await api({ cmd: "peek_potion", potion_index: Number(el.dataset.peekPotion) });
      if (activeTipEl !== el || tip.style.display === "none") return;
      const peekHtml = formatPotionPeekHtml(r);
      if (peekHtml) { tip.innerHTML = baseHtml + peekHtml; positionTip(el); }
      return;
    }

    if (el.dataset.peekCard != null) {
      const r = await api({ cmd: "peek_hand_card", card_index: Number(el.dataset.peekCard) });
      if (activeTipEl !== el || tip.style.display === "none") return;
      const peekHtml = r?.supported ? formatPeekSectionsHtml(r.sections) : "";
      if (peekHtml) { tip.innerHTML = baseHtml + peekHtml; positionTip(el); }
      return;
    }

    if (el.dataset.peekEvent != null) {
      const r = await api({ cmd: "peek_event_option", option_index: Number(el.dataset.peekEvent) });
      if (activeTipEl !== el || tip.style.display === "none") return;
      const peekHtml = r?.supported ? formatPeekSectionsHtml(r.sections) : "";
      if (peekHtml) { tip.innerHTML = baseHtml + peekHtml; positionTip(el); }
      return;
    }

    if (el.dataset.peekShopRelic != null) {
      const r = await api({ cmd: "peek_shop_relic", relic_index: Number(el.dataset.peekShopRelic) });
      if (activeTipEl !== el || tip.style.display === "none") return;
      const peekHtml = r?.supported ? formatPeekSectionsHtml(r.sections) : "";
      if (peekHtml) { tip.innerHTML = baseHtml + peekHtml; positionTip(el); }
      return;
    }

    if (el.dataset.peekSelect != null && S.st?.decision === "card_select" && (S.pendingSel?.length || 0) > 0) {
      const idx = el.dataset.peekSelect;
      const r = await api({ cmd: "peek_transform", selected_indices: S.pendingSel });
      if (activeTipEl !== el || tip.style.display === "none") return;
      const tr = (r?.selected && r.selected[idx]) || (r?.next && r.next[idx]);
      if (tr) {
        const card = (S.st.cards || [])[Number(idx)];
        const st = cardStat(tr);
        const freshBase = card ? cardTipHtml(card) : baseHtml;
        const lbl = r.selected && r.selected[idx] ? "已勾选变化结果" : "若作为下一张变化";
        tip.innerHTML = freshBase + '<div class="tp"><div class="tp-lbl">RNG 预测 · ' + lbl + "</div><div>" +
          cardNameHtml(tr) + '<span class="dim"> · ' + cardCostText(tr) + (st ? " · " + esc(st) : "") +
          '</span><div class="td">' + esc(fillVars(tr.description, tr.stats, { upgraded: tr.upgraded })) + "</div></div></div>";
        positionTip(el);
      }
    }
  }, 90);
});
document.addEventListener("mouseout", (e) => {
  const cardEl = e.target.closest?.("#hand .card");
  if (cardEl && S.hoverCardIdx != null && S.hoverCardIdx >= 0) {
    S.hoverCardIdx = -1;
    if (S.st?.decision === "combat_play" && S.st.enemies?.length) {
      renderFoeLine(S.st, S.st.enemies, S.st.enemies.length > 1, clampTargetIdx(S.st.enemies), -1);
    }
  }
  const el = e.target.closest?.("[data-tip]");
  if (el) {
    activeTipEl = null;
    clearTimeout(tipTimer);
    $("tip").style.display = "none";
  }
});

document.addEventListener("click", (e) => {
  if (S.panic) return;
  const pileClose = e.target.closest?.("[data-pile-close]");
  if (pileClose) { S.pileTab = null; renderPileWidget(S.st); return; }
  const pileBtn = e.target.closest?.("[data-pile-tab]");
  if (pileBtn) { togglePileTab(pileBtn.dataset.pileTab); return; }
  const card = e.target.closest?.(".card");
  if (card) { play(Number(card.dataset.i)); return; }
  const dropPot = e.target.closest?.("[data-discard-potion]");
  if (dropPot) { e.stopPropagation(); discardPotion(Number(dropPot.dataset.discardPotion)); return; }
  const potion = e.target.closest?.(".potion");
  if (potion) { usePotion(Number(potion.dataset.potion)); return; }
  const foe = e.target.closest?.(".foe-item");
  if (foe && S.st?.decision === "combat_play") {
    const idx = Number(foe.dataset.enemyIdx);
    const enemies = S.st.enemies || [];
    if (enemies[idx] && enemies[idx].hp > 0) { S.targetIdx = idx; renderPanel(S.st); }
  }
});

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const activeTag = document.activeElement?.tagName;
  const inInput = activeTag === "INPUT" || activeTag === "TEXTAREA";
  if (e.key === "Escape") {
    e.preventDefault();
    if (inInput) { document.activeElement.blur(); return; }
    togglePanic();
    return;
  }
  if (S.panic) return;
  if (inInput) return;

  if (e.key === "/") { e.preventDefault(); $("cmd").focus(); return; }

  if (S.phase === "setup") {
    const charCount = getCatalogCharacters().length;
    if (/^[1-9]$/.test(e.key) && Number(e.key) <= charCount) { choose(Number(e.key) - 1); return; }
    if (e.key === "0") { cancelCharSelect(); return; }
    if (e.key === "-" || e.key === "_") { e.preventDefault(); setAscension(S.cfg.ascension - 1, true); return; }
    if (e.key === "+" || e.key === "=") { e.preventDefault(); setAscension(S.cfg.ascension + 1, true); return; }
    if (e.key === "Enter") { e.preventDefault(); startRun(S.cfg.character, S.cfg.ascension); return; }
    return;
  }

  if (e.key === "0" && S.st?.decision === "shop") { choose(-1); return; }
  if (/^[1-9]$/.test(e.key)) {
    const i = Number(e.key) - 1;
    if (S.st?.decision === "combat_play") play(i);
    else choose(i);
    return;
  }
  if (e.key === "Enter" && S.st?.decision === "card_select" && (S.st.max_select || 1) > 1) {
    e.preventDefault(); submitSelect(); return;
  }
  if (e.key === "e" || e.key === "E" || e.key === " ") { e.preventDefault(); endTurn(); return; }
  if (e.key === "m" || e.key === "M") { e.preventDefault(); showMap("full"); return; }
  if (e.key === "p" || e.key === "P") { e.preventDefault(); showPeek(); return; }
  if (e.key === "u" || e.key === "U") { e.preventDefault(); undoStep(); return; }
  if (e.key === "r" || e.key === "R") { e.preventDefault(); retryRoom(); return; }
  if (e.key === "b" || e.key === "B") { e.preventDefault(); rollback(); return; }
  if (e.key === "d" || e.key === "D") { e.preventDefault(); showDeck(); return; }
  if (e.key === "l" || e.key === "L") { e.preventDefault(); toggleStealthLog(); return; }
  if (e.key === "n" || e.key === "N") { e.preventDefault(); showCharSelect(true); return; }
  if (e.key === "t" || e.key === "T") {
    const enemies = S.st?.enemies || [];
    if (S.st?.decision === "combat_play" && enemies.length > 1) {
      e.preventDefault();
      for (let step = 1; step <= enemies.length; step++) {
        const cand = (S.targetIdx + step) % enemies.length;
        if (enemies[cand] && enemies[cand].hp > 0) { S.targetIdx = cand; break; }
      }
      renderPanel(S.st);
    }
  }
});

$("cmd").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const v = $("cmd").value;
    $("cmd").value = "";
    runCommand(v);
    $("cmd").blur();
  }
});

/* =========================================================
   启动
   ========================================================= */
(async function boot() {
  const frames = ["✻", "✶", "✳", "✢", "·", "✢", "✳", "✶"];
  let n = 0;
  const timer = setInterval(() => {
    $("spark").textContent = frames[n % frames.length];
    if (++n > 18) { clearInterval(timer); $("spark").textContent = "✻"; }
  }, 70);

  applyDisguiseBranding();

  if (transportMode === "http" || window.parent === window) {
    transportMode = "http";
    hostConnected = true;
    applyStandaloneTheme();
    if (window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: light)");
      mq.addEventListener?.("change", () => {
        const qsTheme = new URLSearchParams(window.location.search).get("theme");
        if (!qsTheme && !GCFG.theme) {
          applyStandaloneTheme();
          if (S.lastMap && S.lastMapCtrl?.rerender) S.lastMapCtrl.rerender();
        }
      });
    }
    const qsSeed = new URLSearchParams(window.location.search).get("seed") || GCFG.seed || "";
    if (qsSeed) S.cfg.seed = normalizeSeed(qsSeed);
  } else {
    try {
      await app.connect();
      hostConnected = true;
      syncTheme(app.getHostContext());
      const caps = app.getHostCapabilities() || {};
      canUpdateContext = Boolean(caps.updateModelContext);
      if (canUpdateContext) $("btn-ctx").style.display = "";
    } catch (err) {
      clearInterval(timer);
      $("spark").textContent = "✻";
      line("err", "MCP App 握手失败: " + esc(err?.message || err), "t-err");
      return;
    }
  }

  const init = await api({ cmd: "get_init" });
  clearInterval(timer);
  $("spark").textContent = "✻";

  if (init?.disguise) applyDisguiseBranding(init.disguise);
  if (init?.sync_notice?.text) {
    line("sync", esc(init.sync_notice.text), init.sync_notice.level === "ok" ? "t-reward" : "t-err");
  }

  if (init?.catalog) S.catalog = init.catalog;
  if (init?.prefs) {
    S.cfg.character = init.prefs.character || "Ironclad";
    S.cfg.gameMode = init.prefs.gameMode || "Standard";
    S.cfg.isCustom = Boolean(init.prefs.isCustom);
    S.cfg.modifiers = Array.isArray(init.prefs.modifiers) ? init.prefs.modifiers : [];
    S.cfg.ascension = init.prefs.ascension != null ? init.prefs.ascension : 10;
    S.cfg.mapMode = init.prefs.mapMode || "full";
  }

  const logs = (init?.logs || [])
    .filter((l) => /^\[(INFO|WARN|SIM)\]/i.test(l))
    .slice(0, 12);
  logs.forEach((l) => {
    const m = l.match(/^\[(\w+)\]\s*(.*)$/);
    const el = line(m ? m[1].toLowerCase() : "boot", esc(m ? m[2] : l), "t-io");
    el.classList.add("noise");
  });

  if (init?.type === "error") {
    line("err", esc(init.message || "engine init failed"), "t-err");
    return;
  }

  if (init?.state && init.state.decision) {
    if (init.meta) S.runMeta = init.meta;
    line("io", "reconnected · " + esc(init.state.decision) +
      (S.runMeta ? " · " + esc(S.runMeta.character) + " " + esc(getModeTitle(S.runMeta.gameMode)) + " A" + S.runMeta.ascension : ""), "t-io");
    await apply(init.state);
    return;
  }

  showCharSelect(false);
})();
