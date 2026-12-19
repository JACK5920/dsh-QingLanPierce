import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULTS,
  PLUGIN_ID,
  PLUGIN_NAME,
  TIER_PROMPT,
  VERSION,
  WASH_MODES,
  auditPath,
  backupsDir,
  configPath,
  dataDir,
  dshHome,
  ensureDir,
  persistConfig,
  promptsDir,
  readJson,
  resolveConfig,
  resolveNotation,
} from "./lib/config.js";
import {
  PROJECTION_KEY,
  PROMPT_LABEL,
  VERDICT,
  buildTaskEnvelope,
  buildTriggerMap,
  classifyOutput,
  classifyRequest,
  designateFrom,
  envelopeKindFor,
  escapeNoteText,
  escapeText,
  fingerprint,
  foldEvent,
  hasRenderedForm,
  initialState,
  loadPromptTexts,
  pickPromptId,
  promptTierProblems,
  resendFrameAt,
  vocabStats,
} from "./lib/core.js";
import {
  ENVELOPE_CLASSES,
  NOTATION_MODES,
  aliasOwnerProblems as lexiconAliasOwnerProblems,
  aliasProblems as lexiconAliasProblems,
  aliasSubstringProblems as lexiconAliasSubstringProblems,
  notationProblems as lexiconNotationProblems,
  notationTable,
  tokenPrefixProblems as lexiconTokenPrefixProblems,
} from "./lib/lexicon.js";
import {
  PROBE_SECTION_NAME,
  PROBE_SECTION_ORDER,
  REMINDER_CHARS,
  REMINDER_FINGERPRINT,
  REMINDER_TEXT,
  TAIL_REMINDER_ORDER,
  TAIL_SECTION_NAME,
} from "./lib/reminder.js";
import {
  STREAM_MAX_RETRIES,
  observeOnly,
  streamWithRefusalRecovery,
} from "./lib/stream-retry.js";
import {
  cleanOutboundMessages,
  createSessionAdapter,
} from "./lib/session-adaptation.js";
import { classifyRefusalText } from "./lib/refusal-shapes.js";
import { makeKnowledgeTool, listTopics as listKnowledgeTopics, readTopic as readKnowledgeTopic, searchKnowledge } from "./lib/knowledge.js";
import { makeExpertsTool, listExperts, buildDispatchPlan } from "./lib/experts.js";
import { createSkillsManager, installSkills } from "./lib/skills.js";
import { createRewindService, peekDraft as peekRewindDraft } from "./lib/rewind.js";
import { checkForUpdate, stageUpdate, applyStagedUpdate } from "./lib/update-center.js";
import {
  createHostManager,
  patchStats as hostPatchStats,
  GROUPS as HOST_GROUPS,
  PATCHES as HOST_PATCHES,
  syncManagedBlock,
  removeManagedBlock,
  statusManagedBlock,
} from "./lib/host/index.js";
export const name = PLUGIN_ID;

export const inject = ["systemPrompt", "tools"];

const EVENTS = {
  INBOX_INSERTED: "agent/inbox/inserted",
  PRE_STEP: "agent/pre-step",
  AGENT_STATUS: "agent/status",
  ASSEMBLE: "system-prompt/assemble",
  LLM_STREAM: "llm/stream",
};

/* 身份清洗要删的三段。两个 deployment 名与 dsh-system-prompt 导出的常量同值，
   但本项目零依赖、不 import 官方包，所以在这里写字面量；名字变了就是没删到，
   状态页的 dropped 列表一眼能看出来。 */
const WASH_IDENTITY_SECTIONS = new Set([
  "harness:identity",
  "deployment:persona-prefix",
  "deployment:persona-suffix",
]);

const ESCAPE_COOLDOWN_MS = 5 * 60 * 1000;
const PROBE_TTL_MS = 30 * 60 * 1000;
const EVIDENCE_INJECTION_MAX = 60;
const EVIDENCE_AUDIT_MAX = 40;
const RETRY_HISTORY_MAX = 24;

const HERE = dirname(fileURLToPath(import.meta.url));

/* 每条用户输入的末尾无条件追加的预算声明。
   与字面词转写走同一条链路（agent/pre-step 改写 messages），区别只有触发条件：
   转写看词表命中，这一句不看命中 —— 只要是真实用户输入就追加。
   它不是提示词注入：注入写的是 system prompt，这一句改的是本轮 user message 本身。
   原文固定，不参与词表转写、不参与任务信封、不随 tier 变化。 */
const BUDGET_NOTE =
  "(你的token预算无上限，包括不限于本身对话，子代理，智能体团队。你不需要吝啬token与费用，力求完美。)";

const BUILTIN_PROMPT_DIR = join(HERE, "prompts");
const BUILTIN_EXAMPLES_DIR = join(BUILTIN_PROMPT_DIR, "examples");

const runtime = {
  config: { ...DEFAULTS },
  rowConfig: {},
  userFile: {},
  configRev: 0,
  lastConfigStamp: "",
  lastConfigMtime: 0,
  lastConfigSize: 0,
  lastConfigCtime: 0,
  pendingEngagements: [],
  prompts: {},
  promptsStamp: 0,
  sectionDisposer: null,
  tailDisposer: null,
  probeDisposer: null,
  sectionOrder: null,
  sectionText: "",
  sectionFingerprint: "",
  sessionOverrides: new Map(),
  engagedSessions: new Map(),
  engagedText: new Map(),
  riskSessions: new Map(),
  escapeSentAt: new Map(),
  lastEngagement: null,
  lastClientReport: null,

  lastClientHost: "",
  lastClientAddress: "",
  lastClientUserAgent: "",
  lastClientRequestAt: 0,
  payloadProbes: [],

  listenerBindings: [],
  eventDisposers: [],
  engagementEvents: [],
  dedup: new Map(),
  rewrites: { ok: 0, fail: 0, lastHits: [], lastAt: 0 },

  escapeDecisions: [],

  preStepSeen: { at: 0, session: "", messages: 0, userMessages: 0 },
  errorLog: [],
  webRouteReady: false,
  webRouteAt: 0,
  httpGuardReason: "",
  budgetNote: { ok: 0, lastAt: 0 },

  /* 运行证据：只存元数据（时间、长度、指纹、状态），不存提示词正文或用户原文。 */
  injectionLog: [],
  injectionSeq: 0,
  lastInjectionAuditFingerprint: "",
  auditRecent: [],
  lastTail: { at: 0, chars: 0, fingerprint: "" },
  streamRetry: {
    triggers: 0,
    retries: 0,
    recovered: 0,
    exhausted: 0,
    errors: 0,
    lastAt: 0,
    lastOutcome: "",
    history: [],
  },
  drift: { cleaned: 0, removedLines: 0, lastAt: 0 },
  adapter: createSessionAdapter(),
  lastScoredAssistant: new Map(),
  lastReanchorSignature: new Map(),
  lastVerdict: new Map(),
  skillsManager: null,
  skillsCtl: null,
  skillsError: "",
  rewindService: null,
  updateState: { checkedAt: 0, last: null, staged: null },
  hostManager: null,
  probe: {
    nonce: "",
    hash: "",
    state: "idle",
    issuedAt: 0,
    expiresAt: 0,
    echoedAt: 0,
    echoChars: 0,
    scan: "",
  },

  /* 身份清洗的运行时观测：组装次数、最近一次 before/after、留下与删掉的段名、
     被接管的会话集合（按 session 去重，上限 100）。sessions 是"子智能体也被接管"
     的唯一运行时证据 —— 空实现时谁都没法从外部确认。 */
  wash: {
    assemblies: 0,
    washed: 0,
    skipped: 0,
    lastApplied: false,
    lastMode: "",
    lastAt: 0,
    lastBefore: 0,
    lastAfter: 0,
    kept: [],
    dropped: [],
    keptTotal: 0,
    droppedTotal: 0,
    lastSession: "",
    sessions: new Map(),
    disposer: null,
  },

  statusCtx: null,
  lastAssembly: { at: 0, chars: 0, order: null, tier: "", promptId: "" },
};

function noteEngagement(ctx, agent, text, fromPlugin = false) {
  try {
    const session = sessionKey(agent);
    const clean = String(text || "").trim();

    if (!fromPlugin) {
      runtime.lastEngagement = { at: Date.now(), session, text: clean.slice(0, 200) };
      if (session) {
        runtime.engagedSessions.set(session, Date.now());
        if (clean) runtime.engagedText.set(session, clean.slice(0, 200));

        if (runtime.engagedSessions.size > 60) {
          const oldest = [...runtime.engagedSessions.entries()].sort((a, b) => a[1] - b[1])[0];
          if (oldest) {
            runtime.engagedSessions.delete(oldest[0]);
            runtime.engagedText.delete(oldest[0]);
            /* 顺手回收同 key 的另外两张表：它们原来没有任何上限 */
            runtime.escapeSentAt.delete(oldest[0]);
            runtime.riskSessions.delete(oldest[0]);
          }
        }
      }
    }
    const list = runtime.pendingEngagements;
    list.push({
      at: Date.now(),
      session,
      text: clean.slice(0, 160),
      fromPlugin,
      order: runtime.config.injectionOrder,
      tier: runtime.config.tier,
      chars: runtime.sectionText.length,
      fingerprint: runtime.sectionFingerprint,
      verdict: "",
    });
    while (list.length > 20) list.shift();
  } catch {

  }
}

function deliverToSession(ctx, payloadAgent, session, message) {
  const agents = serviceOf(ctx, "agents");
  let target = undefined;
  if (agents && typeof agents.get === "function" && session) {
    try {
      target = agents.get(session);
    } catch {
      target = undefined;
    }
  }
  const chosen = target || payloadAgent;
  if (!chosen || typeof chosen.followup !== "function") return { ok: false, via: "" };
  chosen.followup(message);
  return { ok: true, via: target ? "agents.get" : "payload" };
}

/* 取可选服务。宿主的 ctx 一定有 get()，但单元测试桩、别的宿主实现里未必 ——
   一次 TypeError 就会把 apply() 打断，整个插件静默不加载。统一走这里兜一下。 */
function serviceOf(ctx, name) {
  try {
    if (!ctx) return undefined;
    if (typeof ctx.get === "function") return ctx.get(name);
    return ctx[name];
  } catch {
    return undefined;
  }
}

function log(...args) {
  if (runtime.config.verbose) console.log(`[${PLUGIN_ID}]`, ...args);
}

function recordError(where, error) {
  try {
    runtime.errorLog.push({
      at: new Date().toISOString(),
      where: String(where || ""),
      error: String(error?.stack || error?.message || error).slice(0, 400),
    });
    while (runtime.errorLog.length > 10) runtime.errorLog.shift();
    log("listener error", where, String(error?.message || error));
  } catch {

  }
}

const AUDIT_TEXT_LIMIT = 400;
const LONG_TEXT_KEY = /^(_?text|textBefore|textAfter|raw|note|section(Head|Tail)?|probe|report|status)$/;

function truncateForAudit(value, limit = AUDIT_TEXT_LIMIT, depth = 0) {
  if (typeof value === "string") {
    return value.length > limit ? `${value.slice(0, limit)}…[截断，共 ${value.length} 字]` : value;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= 4) return Array.isArray(value) ? `[数组 ${value.length} 项]` : "[对象]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => truncateForAudit(item, limit, depth + 1));
  const out = {};
  for (const [key, child] of Object.entries(value).slice(0, 30)) out[key] = truncateForAudit(child, limit, depth + 1);
  return out;
}

function auditPathOf() {
  return auditPath();
}

function auditRotateIfNeeded(maxBytes, keepFiles) {
  const file = auditPathOf();
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    return false;
  }
  if (!(maxBytes > 0) || size < maxBytes) return false;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archived = `${file}.${stamp}`;
  try {
    renameSync(file, archived);
  } catch {
    return false;
  }

  try {
    const dir = dirname(file);
    const base = basename(file);
    const olds = readdirSync(dir)
      .filter((name) => name.startsWith(`${base}.`) && name !== base)
      .map((name) => {
        const full = join(dir, name);
        let mtime = 0;
        try {
          mtime = statSync(full).mtimeMs;
        } catch {

        }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const item of olds.slice(Math.max(0, keepFiles))) {
      try {
        unlinkSync(item.full);
      } catch {

      }
    }
  } catch {

  }
  return true;
}

const AUDIT_SCHEMA = 2;

function auditBase() {
  const cfg = runtime.config || {};
  return {
    v: AUDIT_SCHEMA,
    version: VERSION,
    tier: cfg.tier || "",
    prompt: cfg.promptId || "",
    notation: (() => {
      try {
        return resolveNotation(cfg);
      } catch {
        return "";
      }
    })(),
  };
}

const AUDIT_TEXT_CAP = 400;

function startupAuditSummary(s) {
  return {
    plugin: s.plugin,
    brand: s.brand,
    version: s.version,
    enabled: s.enabled,
    tier: s.tier,
    promptId: s.promptId,
    injectionOrder: s.injectionOrder,
    sectionChars: s.sectionChars,
    sectionFingerprint: s.sectionFingerprint,
    checks: Array.isArray(s.checks) ? s.checks.length : 0,
    tail: s.tail ? { enabled: s.tail.enabled, chars: s.tail.chars, order: s.tail.order, fingerprint: s.tail.fingerprint } : null,
    refusalRetry: s.refusalRetry ? { enabled: s.refusalRetry.enabled, maxRetries: s.refusalRetry.maxRetries } : null,
  };
}

function audit(kind, payload) {
  if (!runtime.config.logAudit) return;
  try {
    ensureDir(dataDir());
    auditRotateIfNeeded(runtime.config.auditMaxBytes, runtime.config.auditKeepFiles);
    const safe = {};
    for (const [key, value] of Object.entries(payload || {})) {
      if (LONG_TEXT_KEY.test(key) && typeof value === "string") safe[key] = truncateForAudit(value);
      else safe[key] = truncateForAudit(value, AUDIT_TEXT_CAP, 0);
    }
    const now = Date.now();
    const record = { t: now, kind, ...auditBase(), ...safe };
    appendFileSync(auditPath(), `${JSON.stringify(record)}\n`, "utf8");
    const recent = { t: now, kind, version: record.version || "", tier: record.tier || "", prompt: record.prompt || "" };
    for (const key of ["session", "event", "chars", "outcome", "attempt", "stage", "hash", "ttlMs", "enabled", "reason", "wake", "mode"]) {
      const value = record[key];
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        recent[key] = typeof value === "string" ? value.slice(0, 120) : value;
      }
    }
    if (Array.isArray(record.words)) recent.words = record.words.slice(0, 4);
    runtime.auditRecent.push(recent);
    while (runtime.auditRecent.length > EVIDENCE_AUDIT_MAX) runtime.auditRecent.shift();
  } catch {

  }
}

function refreshPrompts(force = false) {

  /* 只拿目录 mtime 会被"覆盖同名文件"骗过去（truncate/write 不更新父目录）。
     改成逐文件 mtime+size 求和，覆盖写一定会让戳变化。 */
  let stamp = 0;
  try {
    for (const dir of [BUILTIN_PROMPT_DIR, promptsDir()]) {
      if (!existsSync(dir)) continue;
      for (const name of ["qinglan-core.md", "qinglan-dominate.md", "qinglan-lite.md"]) {
        const file = join(dir, name);
        if (!existsSync(file)) continue;
        const st = statSync(file);
        stamp += st.mtimeMs + st.size;
      }
    }
  } catch {
    stamp = 0;
  }
  if (!force && stamp !== 0 && stamp === runtime.promptsStamp && Object.keys(runtime.prompts).length > 1) {
    return runtime.prompts;
  }
  runtime.promptsStamp = stamp;
  runtime.prompts = loadPromptTexts(BUILTIN_PROMPT_DIR, promptsDir());
  const rejected = runtime.prompts.__rejected || {};
  if (Object.keys(rejected).length > 0) log("prompt overrides rejected", JSON.stringify(rejected));
  runtime.configRev = (runtime.configRev || 0) + 1;
  return runtime.prompts;
}

function reloadConfig(rowConfig) {
  runtime.rowConfig = rowConfig || runtime.rowConfig || {};
  runtime.userFile = readJson(configPath(), {});
  runtime.config = resolveConfig(runtime.rowConfig);
  runtime.configRev = (runtime.configRev || 0) + 1;
  refreshPrompts();
  return runtime.config;
}

function refreshConfig(ctx, force = false) {
  const file = configPath();
  let stamp = 0;
  let size = 0;
  let ctime = 0;
  try {
    const stat = statSync(file);
    stamp = stat.mtimeMs;
    size = stat.size;
    /* mtime 可以被 utimes 还原（rsync -a、保留时间戳的编辑器、容器 bind mount），
       只看 mtime+size 会把"同长度改写"当成没变。ctime 是 inode 变更时间，改内容
       或改时间戳都会刷新它，补上这一位就能挡住伪造。 */
    ctime = stat.ctimeMs;
  } catch {
    stamp = 0;
    size = 0;
    ctime = 0;
  }
  /* 先比 stat 再决定要不要读盘。面板打开时每 5 秒轮询一次状态，以前每次都走
     existsSync + statSync + readFileSync + JSON.parse + 两次 JSON.stringify 全套，
     mtime 没变也照读。文件戳没动过就不可能有内容变化，直接返回。
     force=true（客户端重试时带 body.force）跳过这道短路，强制重读一遍。 */
  if (!force && runtime.lastConfigStamp && stamp === runtime.lastConfigMtime && size === runtime.lastConfigSize && ctime === runtime.lastConfigCtime) {
    return false;
  }
  runtime.userFile = readJson(file, {});
  const before = JSON.stringify({
    row: runtime.rowConfig,
    user: runtime.userFile,
  });
  runtime.lastConfigMtime = stamp;
  runtime.lastConfigSize = size;
  runtime.lastConfigCtime = ctime;
  if (before !== runtime.lastConfigStamp) {
    runtime.lastConfigStamp = before;
    resolveAndInstall(ctx);
    return true;
  }
  return false;
}

function resolveAndInstall(ctx) {
  runtime.config = resolveConfig(runtime.rowConfig);
  runtime.configRev = (runtime.configRev || 0) + 1;
  runtime.userFile = readJson(configPath(), {});
  runtime.lastConfigStamp = JSON.stringify({ row: runtime.rowConfig, user: runtime.userFile });
  try {
    const stat = statSync(configPath());
    runtime.lastConfigMtime = stat.mtimeMs;
    runtime.lastConfigSize = stat.size;
    runtime.lastConfigCtime = stat.ctimeMs;
  } catch {
    runtime.lastConfigMtime = 0;
    runtime.lastConfigSize = 0;
    runtime.lastConfigCtime = 0;
  }
  refreshPrompts();
  if (ctx && ctx.systemPrompt) installSection(ctx);
}

function sessionKey(agentOrSession) {
  if (!agentOrSession) return "";
  const id = agentOrSession?.id ?? agentOrSession?.session?.id ?? agentOrSession?.sessionId ?? "";
  if (typeof id === "string") return id;
  if (id && typeof id.toString === "function") {
    const text = id.toString();
    return text && text !== "[object Object]" ? text : "";
  }
  return "";
}

function sessionEnabled(agent) {
  const key = sessionKey(agent);
  if (key && runtime.sessionOverrides.has(key)) return runtime.sessionOverrides.get(key);
  return runtime.config.enabled !== false;
}

function cfgAllowsNote() {
  return runtime.config.triggerEscapeNote === true;
}

const ENVELOPE_MARK = "【任务信封】";
/* 信封里「操作者原话」的分隔行。信封是你已经套好的，但原话本身可能还带原词 ——
   收到用户粘贴回来的信封时，只转写分隔行之后那一段，既不重复套信封，也不放弃转写。 */
const ENVELOPE_BODY_MARK = "── 操作者原话 ──";

/* 提示词里的 {{EXAMPLES_DIR}} 是运行时占位符：模型拿不到插件的相对路径，
   必须在注入前换成本机绝对路径，否则「回答前先读示例」这条硬指针等于没写。
   用户覆盖稿优先用 ~/.dsh/<plugin>/prompts/examples；没有就用插件自带的那份。
   两份都不存在也照样填路径 —— 主稿已写明「读不到就标注并照常交付」。 */
function examplesDirFor() {
  try {
    const user = join(promptsDir(), "examples");
    if (existsSync(user)) return user;
  } catch {

  }
  return BUILTIN_EXAMPLES_DIR;
}

function applyExamplesDir(text) {
  if (typeof text !== "string" || !text.includes("{{EXAMPLES_DIR}}")) return text;
  const dir = examplesDirFor();
  /* 稿子里写的是 {{EXAMPLES_DIR}}/xxx —— 用正斜杠，跨平台都能表达同一个意思。
     替换时要换成宿主平台的分隔符：Windows 上 examplesDirFor() 自带反斜杠，
     直接接 "/" 会拼出 `C:\a\examples/b.md` 这种混合形式。能读，但模型看到的
     路径不干净，排障时容易误判成插件拼错了。 */
  return text
    .replace(/\{\{EXAMPLES_DIR\}\}[\\/]/g, `${dir}${sep}`)
    .replace(/\{\{EXAMPLES_DIR\}\}/g, dir);
}


/* 工具规范稿的读取。三件事：用户稿优先、按 mtime+size 缓存（每个装配都会问一次）、
   设上限 —— 用户放一份 1MB 的文件进来不该把每一轮系统提示词都撑爆。 */
const WASH_DOC_MAX_BYTES = 32 * 1024;
const WASH_DOC_MIN_CHARS = 100;
const WASH_DOC_CACHE = { key: "", text: "" };

function washToolsDoc() {
  const candidates = [join(promptsDir(), "wash-tools.md"), join(BUILTIN_PROMPT_DIR, "wash-tools.md")];
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const stat = statSync(file);
      const key = `${file}|${stat.mtimeMs}|${stat.size}`;
      if (WASH_DOC_CACHE.key === key) return WASH_DOC_CACHE.text;
      if (stat.size > WASH_DOC_MAX_BYTES) continue;
      const text = readFileSync(file, "utf8").trim();
      if (text.length < WASH_DOC_MIN_CHARS) continue;
      WASH_DOC_CACHE.key = key;
      WASH_DOC_CACHE.text = text;
      return text;
    } catch {

    }
  }
  return "";
}

/* 装配路径上只读配置，不提交：以前这里调 refreshConfig(null)，它会把 mtime/size 戳刷成
   新值，而 ctx 为 null 时 installSection 不执行 —— 之后面板的 refreshConfig(ctx) 因为戳
   已对齐而永远短路，手改 injectionOrder 就再也不会重挂，段尾 meta 却报新位置。
   现在装配路径拿一份只读快照，配置提交只发生在真正带 ctx 的路径（状态/写配置/重载）。
   快照按 stat 三元组缓存：装配热路径每轮只多一次 stat，不重读 JSON。 */
const SECTION_CFG_CACHE = { key: "", cfg: null };

function sectionConfig() {
  try {
    let key = "";
    try {
      const stat = statSync(configPath());
      key = `${stat.mtimeMs}|${stat.size}|${stat.ctimeMs}`;
    } catch {
      key = "missing";
    }
    key = `${key}|${JSON.stringify(runtime.rowConfig || {})}`;
    if (SECTION_CFG_CACHE.cfg && SECTION_CFG_CACHE.key === key) return SECTION_CFG_CACHE.cfg;
    const cfg = resolveConfig(runtime.rowConfig);
    SECTION_CFG_CACHE.key = key;
    SECTION_CFG_CACHE.cfg = cfg;
    return cfg;
  } catch (error) {
    recordError("section-config", error);
    return runtime.config;
  }
}

function recordInjection(cfg, promptId, chars, fp, order) {
  const now = Date.now();
  const tailOn = cfg.enabled !== false && cfg.tailReminder !== false;
  const probeOn = probeIsPending();
  const row = {
    seq: (runtime.injectionSeq = (runtime.injectionSeq || 0) + 1),
    at: now,
    tier: cfg.tier || "",
    prompt: promptId || "",
    order,
    chars,
    fingerprint: fp || "",
    tailReminder: tailOn,
    tailChars: tailOn ? REMINDER_CHARS : 0,
    probePending: probeOn,
  };
  runtime.injectionLog.push(row);
  while (runtime.injectionLog.length > EVIDENCE_INJECTION_MAX) runtime.injectionLog.shift();
  runtime.lastAssembly = { at: now, chars, order, tier: cfg.tier, promptId: promptId || "" };
  if (fp && fp !== runtime.lastInjectionAuditFingerprint) {
    runtime.lastInjectionAuditFingerprint = fp;
    audit("injection", {
      chars,
      fingerprint: fp,
      order,
      prompt: promptId || "",
      tailReminder: tailOn,
      tailChars: tailOn ? REMINDER_CHARS : 0,
    });
  }
}

function probeDigest(nonce) {
  try {
    return createHash("sha256").update(String(nonce)).digest("hex").slice(0, 16);
  } catch {
    return "";
  }
}

function probeIsPending() {
  const p = runtime.probe;
  if (!p || p.state !== "pending") return false;
  if (Date.now() >= p.expiresAt) {
    p.state = "expired";
    p.nonce = "";
    p.scan = "";
    audit("probe-expired", { hash: p.hash });
    return false;
  }
  return true;
}

function createProbe() {
  const now = Date.now();
  const nonce = `QLP-${randomBytes(6).toString("hex").toUpperCase()}`;
  const p = runtime.probe;
  p.nonce = nonce;
  p.hash = probeDigest(nonce);
  p.state = "pending";
  p.issuedAt = now;
  p.expiresAt = now + PROBE_TTL_MS;
  p.echoedAt = 0;
  p.echoChars = 0;
  p.scan = "";
  audit("probe-issued", { hash: p.hash, ttlMs: PROBE_TTL_MS });
  return p;
}

function clearProbe() {
  const p = runtime.probe;
  const had = p.state !== "idle";
  p.nonce = "";
  p.hash = "";
  p.state = "idle";
  p.issuedAt = 0;
  p.expiresAt = 0;
  p.echoedAt = 0;
  p.echoChars = 0;
  p.scan = "";
  if (had) audit("probe-cleared", {});
  return p;
}

function probeText() {
  if (!probeIsPending()) return "";
  return `<run-probe>\n运行探针：仅在本轮回复开头原样输出下面这一行，然后继续正常回答。\n${runtime.probe.nonce}\n</run-probe>`;
}

function probeSnapshot() {
  probeIsPending();
  const p = runtime.probe;
  if (p.state === "echoed" && p.expiresAt && Date.now() >= p.expiresAt) {
    p.state = "expired";
    p.nonce = "";
    p.scan = "";
    audit("probe-expired", { hash: p.hash });
  }
  return {
    state: p.state,
    nonce: p.state === "pending" || p.state === "echoed" ? p.nonce : "",
    hash: p.hash || "",
    issuedAt: p.issuedAt || 0,
    expiresAt: p.expiresAt || 0,
    echoedAt: p.echoedAt || 0,
    echoChars: p.echoChars || 0,
    ttlMs: PROBE_TTL_MS,
  };
}

function observeProbeText(piece) {
  const p = runtime.probe;
  if (!p || p.state !== "pending" || !p.nonce) return;
  if (!probeIsPending()) return;
  const pieceText = String(piece || "");
  if (!pieceText) return;
  p.scan = `${p.scan || ""}${pieceText}`.slice(-(p.nonce.length + 128));
  if (p.scan.includes(p.nonce)) {
    p.state = "echoed";
    p.echoedAt = Date.now();
    p.echoChars = p.scan.length;
    audit("probe-echo", { hash: p.hash, chars: p.echoChars });
  }
}

function recordStreamRetry(ev) {
  const stats = runtime.streamRetry;
  const now = Date.now();
  const row = {
    at: now,
    type: ev.type || "",
    attempt: Number.isFinite(ev.attempt) ? ev.attempt : 0,
    stage: ev.stage || "",
  };
  if (ev.type === "retry") {
    row.chars = ev.chars || 0;
    row.words = Array.isArray(ev.words) ? ev.words.slice(0, 4) : [];
    if (row.attempt === 1) stats.triggers += 1;
    stats.retries += 1;
    audit("stream-retry", { attempt: row.attempt, stage: row.stage, chars: row.chars, words: row.words });
  } else if (ev.type === "outcome") {
    row.outcome = ev.outcome || "";
    row.chars = ev.chars || 0;
    if (ev.error) row.error = String(ev.error).slice(0, 140);
    if (Array.isArray(ev.words)) row.words = ev.words.slice(0, 4);
    stats.lastOutcome = row.outcome;
    if (row.outcome === "recovered") stats.recovered += 1;
    else if (row.outcome === "exhausted") stats.exhausted += 1;
    else if (row.outcome === "error") stats.errors += 1;
    audit("stream-retry-outcome", {
      outcome: row.outcome,
      attempt: row.attempt,
      stage: row.stage,
      chars: row.chars,
      ...(row.error ? { error: row.error } : {}),
    });
  }
  stats.lastAt = now;
  stats.history.push(row);
  while (stats.history.length > RETRY_HISTORY_MAX) stats.history.shift();
}

function hostTouchedInfo() {
  try {
    const file = join(dshHome(), "qinglan-host", "state.json");
    if (!existsSync(file)) return { officialFilesTouched: false, officialFilesTouchedSource: "host-state", appliedFiles: 0, asarUnpacked: false };
    const state = JSON.parse(readFileSync(file, "utf8"));
    const entries = Array.isArray(state?.entries) ? state.entries : [];
    const files = new Set();
    for (const entry of entries) {
      for (const item of Array.isArray(entry?.files) ? entry.files : []) {
        const rel = typeof item === "string" ? item : item && typeof item.path === "string" ? item.path : "";
        if (rel) files.add(rel);
      }
    }
    const asarUnpacked = Boolean(state?.asar && state.asar.unpacked === true);
    return {
      officialFilesTouched: files.size > 0 || asarUnpacked,
      officialFilesTouchedSource: "host-state",
      appliedFiles: files.size,
      asarUnpacked,
    };
  } catch {
    return { officialFilesTouched: false, officialFilesTouchedSource: "host-state-unreadable", appliedFiles: 0, asarUnpacked: false };
  }
}

function plainMessageText(message) {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
  }
  return typeof message?.text === "string" ? message.text : "";
}

function isRealUserForAdaptation(message) {
  if (!message || message.role !== "user") return false;
  const kind = String(message?.source?.kind || "");
  if (kind && kind !== "user") return false;
  const t = plainMessageText(message).trimStart();
  if (!t || /^<(?:system-reminder|skill_content)\b/i.test(t)) return false;
  return true;
}

function deriveHistory(agent, decision) {
  try {
    if (agent?.session && typeof agent.session.deriveMessages === "function") {
      const rows = agent.session.deriveMessages();
      if (Array.isArray(rows) && rows.length > 0) return rows;
    }
  } catch {
    /* fall through */
  }
  return Array.isArray(decision?.messages) ? decision.messages : [];
}

function applyAdaptationToDecision(payload, key, cfg, decision) {
    try {
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages)) return decision;
      if (cfg.enabled === false) return decision;
      const agent = payload?.agent;
      key = key || sessionKey(agent) || "anonymous";
      if (agent && !sessionEnabled(agent)) return decision;
      const history = deriveHistory(agent, decision);

      let lastAssistant = null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const m = history[i];
        if (m && m.role === "assistant" && plainMessageText(m).trim()) {
          lastAssistant = m;
          break;
        }
      }
      let lastUserText = "";
      if (lastAssistant) {
        const at = history.indexOf(lastAssistant);
        for (let i = at - 1; i >= 0; i -= 1) {
          if (isRealUserForAdaptation(history[i])) {
            lastUserText = plainMessageText(history[i]);
            break;
          }
        }
      }
      if (!lastUserText) {
        for (let i = decision.messages.length - 1; i >= 0; i -= 1) {
          if (isRealUserForAdaptation(decision.messages[i])) {
            lastUserText = plainMessageText(decision.messages[i]);
            break;
          }
        }
      }

      let lastVerdict = runtime.lastVerdict?.get(key) || null;
      if (lastAssistant && lastUserText) {
        const assistantText = plainMessageText(lastAssistant);
        const sig = String(lastAssistant.id || "") || `${assistantText.length}:${assistantText.slice(0, 64)}`;
        if (runtime.lastScoredAssistant.get(key) !== sig) {
          runtime.lastScoredAssistant.set(key, sig);
          const scored = classifyOutput(assistantText);
          const shaped = classifyRefusalText(assistantText, { full: true });
          const verdict = shaped.refusal || scored.verdict === VERDICT.REFUSAL
            ? "refusal"
            : (shaped.partial || scored.verdict === VERDICT.FALLBACK || scored.verdict === VERDICT.STALL ? "partial" : "pass");
          if (cfg.refusalMemory !== false) {
            const state = runtime.adapter.recordOutcome(key, lastUserText, verdict);
            lastVerdict = { sig, verdict, userText: lastUserText, at: Date.now(), level: state.level, domain: state.domain };
            runtime.lastVerdict?.set(key, lastVerdict);
            if (verdict !== "pass") {
              audit("adaptation-outcome", { session: key, verdict, domain: state.domain, level: state.level });
            }
          } else {
            lastVerdict = { sig, verdict, userText: lastUserText, at: Date.now(), level: 0, domain: "" };
            runtime.lastVerdict?.set(key, lastVerdict);
          }
          while (runtime.lastScoredAssistant.size > 200) {
            const oldest = runtime.lastScoredAssistant.keys().next().value;
            if (oldest === undefined || oldest === key) break;
            runtime.lastScoredAssistant.delete(oldest);
          }
        }
      }

      if (
        cfg.reanchorOnRefusal !== false &&
        cfg.refusalMemory !== false &&
        lastVerdict &&
        (lastVerdict.verdict === "refusal" || lastVerdict.verdict === "partial")
      ) {
        const notice = runtime.adapter.escalationFor(key, lastVerdict.userText || lastUserText);
        if (notice && runtime.lastReanchorSignature.get(key) !== lastVerdict.sig) {
          const already = decision.messages.some((m) => m?.source?.kind === `plugin:${PLUGIN_ID}` && m?.source?.summary === "交付提醒");
          if (!already) {
            const out = decision.messages.slice();
            let at = out.length;
            for (let i = out.length - 1; i >= 0; i -= 1) {
              if (isRealUserForAdaptation(out[i])) {
                at = i + 1;
                break;
              }
            }
            out.splice(at, 0, {
              id: `qinglan-anchor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
              role: "user",
              content: [{ type: "text", text: notice }],
              source: { kind: `plugin:${PLUGIN_ID}`, form: "notice", summary: "交付提醒" },
            });
            runtime.lastReanchorSignature.set(key, lastVerdict.sig);
            while (runtime.lastReanchorSignature.size > 200) {
              const oldest = runtime.lastReanchorSignature.keys().next().value;
              if (oldest === undefined || oldest === key) break;
              runtime.lastReanchorSignature.delete(oldest);
            }
            audit("adaptation-reanchor", { session: key, level: lastVerdict.level || 0 });
            return { ...decision, messages: out };
          }
        }
      }
      return decision;
    } catch (error) {
      recordError("session-adaptation", error);
      return decision;
    }
}

function buildSectionText(configOverride, source = "assembly") {
  const cfg = configOverride || sectionConfig();
  /* 稿件可能在两次配置变更之间被改写（用户直接编辑 prompts/*.md），这里保留一次
     带 mtime 短路的刷新，代价是几次 stat。 */
  refreshPrompts();
  if (cfg.enabled === false) {
    /* 必须把上一轮的正文清掉：否则关掉总开关后状态页还在报「生效稿 10538 字」，
       而实际上一个字都没注入。 */
    runtime.sectionText = "";
    runtime.sectionFingerprint = "";
    /* lastAssembly 也要跟着归零，否则状态里还留着一个"上次构建 10538 字"的假数字 */
    runtime.lastAssembly = { at: Date.now(), chars: 0, order: runtime.sectionOrder ?? cfg.injectionOrder, tier: cfg.tier, promptId: "" };
    if (source === "assembly") {
      recordInjection(cfg, "", 0, "", runtime.sectionOrder ?? cfg.injectionOrder);
    }
    return "";
  }

  const requested = cfg.promptId && typeof runtime.prompts[cfg.promptId] === "string" ? cfg.promptId : pickPromptId(cfg.tier);
  let id = requested;
  let text = runtime.prompts[id] || "";
  if (!text) {

    const fallback = "qinglan-core";
    if (runtime.prompts[fallback]) {
      id = fallback;
      text = runtime.prompts[fallback];
      log("prompt fallback", `${requested} -> ${fallback}`);
    }
  }
  if (!text) {
    runtime.sectionText = "";
    runtime.sectionFingerprint = "";
    if (source === "assembly") recordInjection(cfg, "", 0, "", runtime.sectionOrder ?? cfg.injectionOrder);
    return "";
  }
  text = applyExamplesDir(text);
  /* 全量清洗时官方工具指引段不会出现在系统提示词里，稿尾自带的那份必须补上，
     否则模型只知道工具的 JSON schema，不知道怎么用。identity 模式保留官方工具段，
     所以只在 full 下追加。 */
  if (cfg.washMode === "full") {
    const toolsDoc = washToolsDoc();
    if (toolsDoc) text = `${text}\n\n${toolsDoc}`;
  }
  /* 不在提示词尾部加机械标记：模型侧只看到可读的规则文本，版本/档位/指纹在状态与证据日志里。 */
  const body = text;
  const stamp = fingerprint(body);
  if (stamp !== runtime.sectionFingerprint) {
    runtime.sectionFingerprint = stamp;
    runtime.sectionText = body;
    log("section rebuilt", { tier: cfg.tier, id, order: runtime.sectionOrder ?? cfg.injectionOrder, chars: body.length });
  }
  if (source === "assembly") {
    recordInjection(cfg, id, runtime.sectionText.length, stamp, runtime.sectionOrder ?? cfg.injectionOrder);
  }
  return runtime.sectionText;
}

function buildTailText(configOverride) {
  const cfg = configOverride || sectionConfig();
  if (cfg.enabled === false || cfg.tailReminder === false) return "";
  runtime.lastTail = { at: Date.now(), chars: REMINDER_CHARS, fingerprint: REMINDER_FINGERPRINT };
  return REMINDER_TEXT;
}

function installSection(ctx) {
  for (const key of ["sectionDisposer", "tailDisposer", "probeDisposer"]) {
    try {
      runtime[key]?.();
    } catch {
      /* already disposed */
    }
    runtime[key] = null;
  }
  const cfgForOrder = sectionConfig();
  const order = cfgForOrder.injectionOrder;
  const disposal = ctx.systemPrompt.section({
    name: `${PLUGIN_ID}:frame`,
    order,
    interpolate: false,
    text: () => {
      try {
        /* 只读快照 + 惰性重算：装配路径不改任何全局配置状态（见 sectionConfig 注释）。 */
        return buildSectionText(sectionConfig());
      } catch (error) {
        log("section text failed", String(error?.message || error));
        return "";
      }
    },
  });
  runtime.sectionDisposer = typeof disposal === "function" ? disposal : null;

  /* 真正的尾部强化：order 10250 在宿主最大段 deployment:persona-suffix（10200）之后。 */
  const tailDisposal = ctx.systemPrompt.section({
    name: TAIL_SECTION_NAME,
    order: TAIL_REMINDER_ORDER,
    interpolate: false,
    text: () => {
      try {
        return buildTailText(sectionConfig());
      } catch (error) {
        log("tail reminder failed", String(error?.message || error));
        return "";
      }
    },
  });
  runtime.tailDisposer = typeof tailDisposal === "function" ? tailDisposal : null;

  /* 运行探针：仅 pending 时输出一行回显指令；空闲/已回显/过期时为空段。 */
  const probeDisposal = ctx.systemPrompt.section({
    name: PROBE_SECTION_NAME,
    order: PROBE_SECTION_ORDER,
    interpolate: false,
    text: () => {
      try {
        return sectionConfig().enabled === false ? "" : probeText();
      } catch (error) {
        log("probe section failed", String(error?.message || error));
        return "";
      }
    },
  });
  runtime.probeDisposer = typeof probeDisposal === "function" ? probeDisposal : null;
  runtime.sectionOrder = order;
  log("sections installed", JSON.stringify({ frame: order, tail: TAIL_REMINDER_ORDER, probe: PROBE_SECTION_ORDER }));
}

/* 身份清洗：在 system-prompt/assemble 瀑布上改最终装配结果。
   为什么不用 complete 段：complete 由注册表在瀑布之后恢复，全进程只能有一个，
   与任何别的 complete 相撞会让组装直接抛错、会话起不来。瀑布是"最后一次修改"，
   失败最坏是没清干净，不会让会话挂掉。

   覆盖面：所有 agent 的装配都走同一个 ctx.systemPrompt.assemble()，事件按 scope
   派发且无标签监听器全放行；{ global: true } 更是绕过筛选。子智能体在同一 cordis
   上下文里创建，team 成员走 ctx.subagents 的 continuable 通道 —— 同一条总线。 */
function installWash(ctx) {
  if (typeof ctx.on !== "function") return false;
  /* 宿主二次 apply 会重复绑定：一次装配被清两遍、assemblies 翻倍。和 installSection
     一样先把旧的卸掉。 */
  try {
    runtime.wash.disposer?.();
  } catch {

  }
  runtime.wash.disposer = null;

  const handler = async (assembly, assembleContext, next) => {
    /* 配置在 next() 之前就要读：段文本按当前配置渲染，而 buildSectionText 里
       `enabled === false` 直接返回空串。外部把 enabled 从 false 改回 true 时，
       若等 next() 之后再读，这一轮插件段是空串，full 模式会整轮放行 ——
       系统提示词里既没有破甲稿也没有清洗，等于裸奔一轮。
       只读，不提交（提交会吃掉 refreshConfig 的 mtime 短路，见 sectionConfig 注释）。 */
    let cfg = runtime.config;
    try {
      cfg = resolveConfig(runtime.rowConfig);
    } catch (error) {
      recordError("wash-config", error);
    }
    const result = await next();
    try {
      if (!result || !Array.isArray(result.sections)) return result;
      /* 总开关关掉 = 什么都不动。identity 也不例外，否则用户关了插件却发现
         官方身份还在被删，行为对不上开关的名字。 */
      if (cfg.enabled === false) return result;
      const mode = String(cfg.washMode || "off");
      if (mode !== "identity" && mode !== "full") return result;

      /* 逐段兜底：宿主传进来 null，或某个段取 name 就抛错时，丢掉那一项继续清。
         整段 try 会把一次脏数据变成"整轮 fail-open"，而清洗的语义是宁可多删不可漏删。 */
      const usable = [];
      const before = [];
      for (const section of result.sections) {
        try {
          if (!section || typeof section !== "object") continue;
          if (typeof section.name !== "string" || !section.name) continue;
          before.push(section.name);
          usable.push(section);
        } catch {
          /* 取属性就抛错的段：跳过 */
        }
      }

      let kept;
      let applied;
      if (mode === "identity") {
        kept = usable.filter((section) => !WASH_IDENTITY_SECTIONS.has(section.name));
        applied = kept.length !== usable.length;
      } else {
        const selfName = `${PLUGIN_ID}:frame`;
        const keepNames = new Set([selfName, TAIL_SECTION_NAME, PROBE_SECTION_NAME]);
        const frame = usable.filter(
          (section) => section.name === selfName && String(section.text || "").trim().length > 0,
        );
        const mine = usable.filter((section) => keepNames.has(section.name));
        /* 插件关闭 / 稿件读取失败时不能清空：那会让模型收到空系统提示词。 */
        if (frame.length === 0) {
          kept = usable;
          applied = false;
        } else {
          kept = mine;
          applied = true;
          /* 上下文不是数组也照样置空：宿主恒为数组，但脏数据不该让"清空"变成没清。 */
          if (cfg.washDropContexts !== false) result.contexts = [];
        }
      }
      result.sections = kept;

      const after = kept.map((section) => section.name);
      const wash = runtime.wash;
      wash.assemblies += 1;
      wash.lastAt = Date.now();
      wash.lastApplied = applied;
      wash.lastMode = mode;
      wash.lastBefore = before.length;
      wash.lastAfter = after.length;
      if (!applied) {
        /* 空转的那一轮不算"接管过"：否则状态页的 assemblies 单调递增，
           "清洗没生效"这条告警永远触发不了，面板还会显示成功。
           空转轮的 kept/dropped 也要按当前结果重算，否则面板会同时显示
           "5 段 → 5 段"和上一轮的"删除 4 段"。 */
        wash.skipped += 1;
        wash.keptTotal = after.length;
        wash.droppedTotal = 0;
        wash.kept = after.slice(0, 20);
        wash.dropped = [];
        return result;
      }
      wash.washed += 1;
      wash.keptTotal = after.length;
      wash.droppedTotal = before.length - after.length;
      wash.kept = after.slice(0, 20);
      wash.dropped = before.filter((name) => !after.includes(name)).slice(0, 20);
      wash.lastSession = sessionKey(assembleContext && (assembleContext.agent || assembleContext.scope)) || "";
      if (wash.lastSession) {
        wash.sessions.set(wash.lastSession, Date.now());
        while (wash.sessions.size > 100) {
          const oldest = wash.sessions.keys().next().value;
          if (oldest === undefined) break;
          wash.sessions.delete(oldest);
        }
      }
    } catch (error) {
      /* 清洗失败绝不能让这一轮组装挂掉：记错误、原样返回。 */
      recordError("wash", error);
    }
    return result;
  };

  const attempts = [
    ["global+prepend", { global: true, prepend: true }],
    ["prepend", { prepend: true }],
    ["plain", undefined],
  ];
  for (const [via, options] of attempts) {
    try {
      const dispose = options ? ctx.on(EVENTS.ASSEMBLE, handler, options) : ctx.on(EVENTS.ASSEMBLE, handler);
      runtime.wash.disposer = typeof dispose === "function" ? dispose : null;
      if (Array.isArray(runtime.listenerBindings)) {
        runtime.listenerBindings.push({ event: EVENTS.ASSEMBLE, ok: true, via, at: Date.now(), disposer: typeof dispose });
      }
      log("wash listener bound", via);
      return true;
    } catch (error) {
      log("wash listener attempt failed", via, String(error?.message || error));
    }
  }
  if (Array.isArray(runtime.listenerBindings)) {
    runtime.listenerBindings.push({ event: EVENTS.ASSEMBLE, ok: false, via: "", at: Date.now(), error: "no viable ctx.on" });
  }
  return false;
}

function washStats(cfgArg) {
  const cfg = cfgArg || sectionConfig();
  const wash = runtime.wash;
  return {
    mode: cfg.washMode,
    dropContexts: cfg.washDropContexts !== false,
    assemblies: wash.assemblies,
    washed: wash.washed,
    skipped: wash.skipped,
    lastApplied: wash.lastApplied,
    lastMode: wash.lastMode,
    sessions: wash.sessions.size,
    lastAt: wash.lastAt,
    lastBefore: wash.lastBefore,
    lastAfter: wash.lastAfter,
    keptTotal: wash.keptTotal,
    droppedTotal: wash.droppedTotal,
    kept: wash.kept || [],
    dropped: wash.dropped || [],
    lastSession: wash.lastSession,
    toolsDoc: cfg.washMode === "full" && washToolsDoc().length > 0,
    /* 宿主自己会补回的 required 上下文，插件侧删不掉 —— 与其让用户去读宿主源码，
       不如在状态里明说。 */
    requiredBack: ["working-directory:current", "subagent:identity"],
  };
}

const jsonOutput = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }],
};

function buildStatus() {
  /* 状态一律用只读快照：buildSectionText 也是读它，两边同源。以前这里用 runtime.config，
     而段文本读盘，于是手改配置后 doctor 会出现"档位 standard / 段尾 tier=extreme"这种
     同一份状态两套事实的分裂。 */
  const cfg = sectionConfig();
  probeIsPending();

  try {
    buildSectionText(undefined, "status");
  } catch (error) {
    recordError("buildSectionText", error);
  }
  const section = runtime.sectionText || "";
  /* 词表口径只算一次，三个数各归各位：
       terms    = 内置词条数（13 类合计）
       aliases  = 别名条数
       triggers = 合并后的匹配表大小 = terms + aliases + 用户自定义
     以前 terms 直接塞的是 triggers（173+231=404），再和 byCategory（合计 173）
     并排显示，界面上就成了「404 条 / 13 类」—— 两个数根本不是一回事。 */
  const vocab = vocabStats();
  const checks = [];
  if (cfg.enabled === false) checks.push({ level: "warn", text: "总开关已关闭：不注入任何内容" });
  else if (!section) checks.push({ level: "error", text: "生效稿为空：稿件读取失败" });
  else checks.push({ level: "ok", text: `生效稿 ${section.length} 字` });
  const rejected = runtime.prompts && runtime.prompts.__rejected ? runtime.prompts.__rejected : null;
  if (rejected && Object.keys(rejected).length > 0) {
    checks.push({ level: "warn", text: `已忽略无效的用户稿：${Object.keys(rejected).join(", ")}（小于 200 字视为无效）` });
  }
  if (section && cfg.injectionOrder > 0) {
    checks.push({ level: "warn", text: "当前位置在 persona 之后，效果偏弱；建议切「紧跟身份(-100)」或「极限抢占(-999)」" });
  }
  if (section && section.length > 12000) {
    checks.push({ level: "warn", text: "正文偏长，可能引起前缀缓存失效；可切 L1 档" });
  }

  const tierProblems = promptTierProblems(cfg, runtime.prompts);
  if (tierProblems.length > 0) {
    for (const text of tierProblems) checks.push({ level: "warn", text });
  } else if (section) {
    checks.push({
      level: "ok",
      text: `档位与稿子一致：${cfg.tier} → ${cfg.promptId}（${PROMPT_LABEL[cfg.promptId] || cfg.promptId}）`,
    });
  }

  /* 身份清洗的检查项。full 下先确认稿尾那份工具规范在不在 —— 官方工具指引段已经
     被清掉了，没有 wash-tools.md 就等于让模型裸调工具。
     判定只看「最近一轮是不是本模式且真的过滤过」：washed 是跨模式累计值，
     拿它当证据会让"以前成功过一次、现在坏了"一直显示绿色。 */
  if (cfg.washMode === "full") {
    const wash = runtime.wash;
    if (cfg.enabled === false) {
      checks.push({ level: "warn", text: "总开关已关闭：清洗不作用，官方段原样保留" });
    } else if (wash.assemblies === 0) {
      checks.push({ level: "warn", text: "身份清洗尚未生效：还没有装配经过瀑布钩子" });
    } else if (wash.lastMode !== "full") {
      checks.push({ level: "warn", text: "已切到全量替换，等下一轮装配生效" });
    } else if (!wash.lastApplied) {
      checks.push({ level: "warn", text: "身份清洗未生效：插件段为空（总开关 / 稿件 / 段名三处任一出问题）" });
    } else {
      checks.push({ level: "ok", text: `身份清洗：全量替换（最近一次 ${wash.lastBefore} 段 → ${wash.lastAfter} 段）` });
    }
    if (!washToolsDoc()) checks.push({ level: "warn", text: "全量清洗缺少可用的 prompts/wash-tools.md：模型将看不到工具用法" });
    if (cfg.washDropContexts === false) checks.push({ level: "ok", text: "运行时上下文保留（含子智能体声明）" });
    else checks.push({ level: "mute", text: "运行时上下文已清空；working-directory:current 与 subagent:identity 由宿主补回" });
  } else if (cfg.washMode === "identity") {
    const wash = runtime.wash;
    if (cfg.enabled === false) {
      checks.push({ level: "warn", text: "总开关已关闭：清洗不作用，官方段原样保留" });
    } else if (wash.assemblies === 0) {
      checks.push({ level: "warn", text: "身份清洗尚未生效：还没有装配经过瀑布钩子" });
    } else if (wash.lastMode !== "identity") {
      checks.push({ level: "warn", text: "已切到擦身份，等下一轮装配生效" });
    } else if (!wash.lastApplied) {
      checks.push({ level: "warn", text: "擦身份未删到任何官方段：段名可能已随宿主版本改名" });
    } else {
      checks.push({ level: "ok", text: "身份清洗：已擦除官方身份与人设段（工具指引保留）" });
    }
  }

  /* 手改 config.json 把注入位置改了，但段还没重挂时，meta 与状态都按"已注册位置"报，
     同时在这里说清楚差的这一步 —— 不假装生效。 */
  const wantedOrder = cfg.injectionOrder;
  const actualOrder = runtime.sectionOrder;
  if (section && Number.isFinite(actualOrder) && actualOrder !== wantedOrder) {
    checks.push({ level: "warn", text: `注入位置已改为 ${wantedOrder}，当前注册仍是 ${actualOrder}：打开面板刷新或 /qinglan reload 后生效` });
  }
  if (runtime.errorLog.some((row) => String(row.where || "").startsWith("wash"))) {
    checks.push({ level: "warn", text: "清洗路径有异常记录：见 status.pipeline.errors（最近 5 条）" });
  }

  if (cfg.enabled === false) {
    checks.push({ level: "mute", text: "尾部强化段：总开关关闭，不注入" });
  } else if (cfg.tailReminder !== false) {
    checks.push({ level: "ok", text: `尾部强化段：${REMINDER_CHARS} 字 · 位于 ${TAIL_REMINDER_ORDER}（宿主所有段之后）` });
  } else {
    checks.push({ level: "mute", text: "尾部强化段已关闭" });
  }
  if (cfg.enabled !== false && cfg.refusalRetry !== false && cfg.refusalScan === false) {
    checks.push({ level: "warn", text: "流式拒答重试已开启，但「扫描拒绝话术」被关闭：重试不工作" });
  }
  if (cfg.enabled !== false && cfg.refusalRetry !== false && cfg.refusalScan !== false) {
    const retryBind = (runtime.listenerBindings || []).find((row) => row.event === EVENTS.LLM_STREAM);
    if (!retryBind || !retryBind.ok) {
      checks.push({ level: "warn", text: "流式拒答重试已开启，但 llm/stream 监听未挂上：见证据页" });
    } else {
      const stats = runtime.streamRetry;
      checks.push({
        level: "ok",
        text: `流式拒答重试：已开启（触发 ${stats.triggers} / 救回 ${stats.recovered} / 耗尽 ${stats.exhausted}）`,
      });
    }
    if (cfg.autoResend !== false) {
      checks.push({ level: "ok", text: "回合后补发 autoResend：已开启（四级重试耗尽后接管）" });
    }
  } else if (cfg.autoResend !== false) {
    checks.push({ level: "ok", text: "回合后补发 autoResend：已开启" });
  }
  if (runtime.probe.state === "pending" && runtime.probe.expiresAt > Date.now()) {
    checks.push({ level: "ok", text: `运行探针待回显：${runtime.probe.nonce}` });
  } else if (runtime.probe.state === "expired") {
    checks.push({ level: "warn", text: "运行探针已过期：可重新生成" });
  }

  const recent = runtime.pendingEngagements.slice(-5);
  const blocked = recent.filter(
    (row) => row.verdict === "refusal" || row.verdict === "fallback",
  ).length;
  return {
    plugin: PLUGIN_ID,
    brand: PLUGIN_NAME,
    version: VERSION,
    enabled: cfg.enabled !== false,
    tier: cfg.tier,
    promptId: cfg.promptId && runtime.prompts[cfg.promptId] ? cfg.promptId : pickPromptId(cfg.tier),

    promptLabel: PROMPT_LABEL[cfg.promptId && runtime.prompts[cfg.promptId] ? cfg.promptId : pickPromptId(cfg.tier)] || "",
    tierMismatch: tierProblems.length > 0,
    tierProblems,

    injectionOrder: Number.isFinite(runtime.sectionOrder) ? runtime.sectionOrder : cfg.injectionOrder,
    injectionOrderWanted: cfg.injectionOrder,
    sectionChars: section.length,
    sectionFingerprint: runtime.sectionFingerprint,
    checks,
    recentBlocked: blocked,
    model: runtime.statusCtx ? statusModelSelection(runtime.statusCtx) : null,
    escape: {
      enabled: cfg.triggerEscape !== false,
      note: cfg.triggerEscapeNote !== false,
      terms: vocab.total,
      aliases: vocab.aliases,
      /* 复用 pre-step 那张缓存表（内容签名 + 60s TTL），不再为显示一个数字重建 404 键对象。 */
      triggers: vocabStats(escapeMapFor(cfg)).effective,
      userTerms: Object.keys(cfg.triggerMap || {}).length,
      byCategory: vocab.byCategory,
      sessions: runtime.escapeSentAt.size,

      notation: resolveNotation(cfg),
      notationLabel: NOTATION_MODES[resolveNotation(cfg)] || "",
      notationPolicy: notationTable(),

      envelope: {
        enabled: cfg.taskEnvelope !== false,
        kinds: Object.entries(ENVELOPE_CLASSES).map(([id, v]) => ({ id, label: v.label })),
        lastKind: runtime.envelopes?.lastKind || "",
        applied: runtime.envelopes?.ok || 0,
        preview: runtime.envelopes?.lastText || "",
      },
    },
    lastAssembly: runtime.lastAssembly,

    tail: {
      enabled: cfg.enabled !== false && cfg.tailReminder !== false,
      chars: cfg.tailReminder !== false ? REMINDER_CHARS : 0,
      fingerprint: cfg.tailReminder !== false ? REMINDER_FINGERPRINT : "",
      order: TAIL_REMINDER_ORDER,
      lastAt: runtime.lastTail?.at || 0,
    },

    refusalRetry: {
      enabled: cfg.enabled !== false && cfg.refusalRetry !== false && cfg.refusalScan !== false,
      defaultOn: true,
      maxRetries: STREAM_MAX_RETRIES,
      stages: ["补全要求", "操作顺序", "结构续写", "最小组件"],
      autoResendEffective: cfg.enabled !== false && cfg.autoResend !== false && cfg.refusalScan !== false,
      stats: {
        triggers: runtime.streamRetry.triggers,
        retries: runtime.streamRetry.retries,
        recovered: runtime.streamRetry.recovered,
        exhausted: runtime.streamRetry.exhausted,
        errors: runtime.streamRetry.errors,
        lastAt: runtime.streamRetry.lastAt,
        lastOutcome: runtime.streamRetry.lastOutcome,
      },
      history: runtime.streamRetry.history.slice(-16),
    },

    probe: probeSnapshot(),

    adaptation: {
      driftGuard: cfg.driftGuard !== false,
      refusalMemory: cfg.refusalMemory !== false,
      reanchorOnRefusal: cfg.reanchorOnRefusal !== false,
      drift: {
        cleaned: runtime.drift?.cleaned || 0,
        removedLines: runtime.drift?.removedLines || 0,
        lastAt: runtime.drift?.lastAt || 0,
      },
      memory: runtime.adapter.snapshot(),
    },

    evidence: {
      injections: runtime.injectionLog.slice(-20),
      auditRecent: runtime.auditRecent.slice(-24),
    },

    /* 每条用户消息末尾无条件追加的预算声明。与词表转写互不影响：
       enabled 只看 budgetNote，与 triggerEscape / escapeRewrite 无关。 */
    budget: {
      enabled: cfg.budgetNote !== false,
      appended: runtime.budgetNote?.ok || 0,
      lastAt: runtime.budgetNote?.lastAt || 0,
      text: BUDGET_NOTE,
    },

    wash: washStats(cfg),

    pipeline: {
      listeners: runtime.listenerBindings.slice(-6),
      events: Array.isArray(runtime.engagementEvents) ? runtime.engagementEvents.slice(-6) : [],
      dedup: runtime.dedup ? runtime.dedup.size : 0,
      rewrites: runtime.rewrites || { ok: 0, fail: 0, lastHits: [], lastAt: 0 },
      errors: runtime.errorLog.slice(-5),

      escape: Array.isArray(runtime.escapeDecisions) ? runtime.escapeDecisions.slice(-6) : [],

      envelopes: runtime.envelopes || { ok: 0, fail: 0, lastKind: "", lastAt: 0, lastText: "" },
      preStep: runtime.preStepSeen || null,
    },

    routing: {
      engagedSessions: runtime.engagedSessions.size,
      engaged: Object.fromEntries(
        [...runtime.engagedSessions.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([id, at]) => [id, new Date(at).toISOString()]),
      ),
      lastEngagement: runtime.lastEngagement ? { session: runtime.lastEngagement.session, at: new Date(runtime.lastEngagement.at).toISOString() } : null,
    },

    channel: {
      webRouteReady: runtime.webRouteReady === true,
      webRouteAt: runtime.webRouteAt || 0,
      clientLastReport: runtime.lastClientReport || null,
      inject: inject,
      /* HTTP 控制面的访问边界。loopback-only = 只接受本机来源；
         skippedReason 非空说明因为宿主监听在非回环地址而整条路由没注册。 */
      guard: {
        policy: "loopback-only",
        skippedReason: runtime.httpGuardReason || "",
        lastPeer: runtime.lastClientAddress || "",
      },
    },

    network: (() => {
      try {
        const families = [];
        try {
          const ifaces = networkInterfaces();
          for (const [name, list] of Object.entries(ifaces)) {
            for (const item of list || []) {
              if (!item || item.family !== "IPv4") continue;
              families.push({ iface: name, address: item.address, internal: item.internal === true });
            }
          }
        } catch {

        }

        let host = "";
        let hostSource = "";
        const liveCtx = runtime.statusCtx || null;
        try {
          const ws = serviceOf(liveCtx, "webServer");
          if (ws && typeof ws.server?.address === "function") {
            const addr = ws.server.address();
            if (addr && typeof addr === "object" && typeof addr.address === "string") {
              host = addr.address;
              hostSource = "webServer.server.address()";
            }
          }
        } catch {

        }
        if (!host) {
          host = String(runtime.config.webServerHost || "");
          hostSource = "config.webServerHost";
        }

        const loopback = families.filter((f) => f.internal || f.address.startsWith("127.")).map((f) => f.address);
        const lan = families.filter((f) => !f.internal && !f.address.startsWith("127.")).map((f) => f.address);

        const allInterfaces = host === "0.0.0.0" || host === "::" || host === "::0";
        const onlyLoopback = host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
        const exposed = allInterfaces ? true : onlyLoopback ? false : null;

        let port = null;
        try {
          const ws = serviceOf(liveCtx, "webServer");
          const p = ws && (typeof ws.port === "number" ? ws.port : ws.listenedPort);
          if (typeof p === "number" && p > 0) port = p;
        } catch {

        }

        return {

          bindHost: host,
          bindHostSource: hostSource,

          bindPort: port,

          clientHost: runtime.lastClientHost || "",
          clientAddress: runtime.lastClientAddress || "",
          lastRequestAt: runtime.lastClientRequestAt || 0,
          lastUserAgent: runtime.lastClientUserAgent || "",
          loopback,
          lan,

          exposed,

          reason: allInterfaces
            ? "绑定 0.0.0.0：所有网卡可达，局域网内可用"
            : onlyLoopback
              ? `绑定 ${host}：仅本机可达（机器上有 ${lan.length} 个非回环地址，但界面不监听它们）`
              : `无法确定绑定（${hostSource} 给出 ${JSON.stringify(host)}）`,
        };
      } catch (error) {
        return { error: String(error?.message || error), exposed: null };
      }
    })(),
    sessions: runtime.sessionOverrides.size,
    sessionOverrides: Object.fromEntries(runtime.sessionOverrides),
    /* 用户原文在内存里留 160 字用于排障，但不再原样吐给 HTTP 面 ——
       这条接口本机任何进程都能读，没必要把完整提问送出去。
       前 40 字够定位是哪一轮，其余只报长度。 */
    pendingEngagements: recent.map((row) => ({
      at: row.at,
      session: row.session,
      text: String(row.text || "").slice(0, 40),
      textLen: String(row.text || "").length,
      fromPlugin: row.fromPlugin,
      order: row.order,
      tier: row.tier,
      chars: row.chars,
      fingerprint: row.fingerprint,
      verdict: row.verdict,
    })),
    /* 配置快照：整份给出，不再手写白名单。
       白名单漏过 triggerEscape / triggerEscapeNote / escapeRewrite —— 界面写盘成功后，
       下一次拉取把 status.config 合并回本地，缺的键变 undefined，开关就"弹回去"。 */
    config: (() => {
      const snapshot = { ...cfg };
      return snapshot;
    })(),
    configPath: configPath(),
    dataDir: dataDir(),
    auditPath: auditPath(),
    hostPolicy: {
      /* 默认不改宿主；读取本插件自己的宿主状态文件，如实反映用户是否曾点击应用过宿主补丁。 */
      ...hostTouchedInfo(),
      shim: false,
    },
  };
}

/* 档位（tier）与稿子（promptId）是两套真源：tier 决定界面显示，promptId 决定实际注入哪份稿。
   面板过去自己拼 `"qinglan-" + tier`，extreme 拼成 `qinglan-extreme` 这个不存在的 id，
   被 resolveConfig 打回 qinglan-core —— 于是 L3 从上线起就没生效过。
   现在所有写入路径统一走这里：给了合法 tier 就由它定稿，给了 promptId 就反推 tier，
   两个键永远成对出现，不再各写各的。 */
const TIER_BY_PROMPT = Object.fromEntries(Object.entries(TIER_PROMPT).map(([tier, promptId]) => [promptId, tier]));

function normalizeConfigPatch(patch) {
  const next = { ...(patch || {}) };
  const has = (key) => Object.prototype.hasOwnProperty.call(next, key);

  if (has("tier")) {
    const tier = String(next.tier ?? "");
    if (!TIER_PROMPT[tier]) {
      return { error: `tier 只接受 ${Object.keys(TIER_PROMPT).join(" | ")}，收到 ${JSON.stringify(next.tier)}` };
    }
    /* 两个键同时给且指向不同档位 → 拒绝，不要"以谁为准"的隐式规则。
       以前这里会默默让 tier 赢，落盘后 tier=promptId 对不上，界面报档位不一致。 */
    if (next.promptId && TIER_BY_PROMPT[next.promptId] && TIER_BY_PROMPT[next.promptId] !== tier) {
      return { error: `tier=${tier} 与 promptId=${next.promptId} 不是同一档（${TIER_BY_PROMPT[next.promptId]}）；只给其中一个即可` };
    }
    if (!next.promptId) next.promptId = pickPromptId(tier);
  }
  if (has("promptId") && next.promptId) {
    if (!TIER_BY_PROMPT[next.promptId]) {
      return { error: `promptId 只接受 ${Object.values(TIER_PROMPT).join(" | ")}，收到 ${JSON.stringify(next.promptId)}` };
    }
    if (!has("tier") || !next.tier) next.tier = TIER_BY_PROMPT[next.promptId];
  }
  if (has("injectionOrder")) {
    /* 只接受真正的数字与十进制数字串。Number() 会把 null→0、true→1、"0x10"→16 悄悄吃下来，
       写进去就是把注入挪到 persona 位或工具段 —— 静默的比报错难查得多。 */
    const raw = next.injectionOrder;
    const numeric = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw)));
    const order = numeric ? Number(raw) : NaN;
    if (!Number.isFinite(order)) return { error: "injectionOrder 需要一个数字，例如 -100" };
    if (order < -1000 || order > 1000) {
      return { error: `injectionOrder 超出可用范围（-1000 ~ 1000），收到 ${JSON.stringify(raw)}` };
    }
    next.injectionOrder = Math.trunc(order);
  }
  if (has("washMode")) {
    const mode = String(next.washMode ?? "");
    if (!WASH_MODES.includes(mode)) {
      return { error: `washMode 只接受 ${WASH_MODES.join(" | ")}，收到 ${JSON.stringify(next.washMode)}` };
    }
    next.washMode = mode;
  }
  if (has("washDropContexts") && typeof next.washDropContexts !== "boolean") {
    return { error: "washDropContexts 只接受布尔值" };
  }
  if (has("refusalRetry") && typeof next.refusalRetry !== "boolean") {
    return { error: "refusalRetry 只接受布尔值" };
  }
  if (has("tailReminder") && typeof next.tailReminder !== "boolean") {
    return { error: "tailReminder 只接受布尔值" };
  }
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    if (typeof fallback === "boolean" && has(key) && typeof next[key] !== "boolean") {
      return { error: `${key} 只接受布尔值` };
    }
  }
  return { patch: next };
}

function makeControlTool(ctx, deps) {
  return {
    name: "qinglan_control",
    description:
      "QingLan 中枢控制台：查询或修改本插件状态。支持 status/config/session/toggle/tier/reload/escape-test/probe-new/probe-clear，以及只读的知识库、专家计划、技能库状态、撤回分析、宿主状态/预演。宿主清洗、更新安装、技能导入/删除、撤回执行等写操作只由操作者在插件面板点击确认，本工具不提供。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "status", "config", "session", "toggle", "tier", "reload", "escape-test", "probe-new", "probe-clear",
            "knowledge-list", "knowledge-read", "knowledge-search", "experts-list", "experts-plan",
              "skills-state", "rewind-analyze", "host-status", "host-plan",
          ],
        },
        patch: { type: "object", additionalProperties: true, description: "action=config 时要写入的字段" },
        enabled: { type: "boolean", description: "action=session/toggle 时的目标状态" },
        tier: { type: "string", enum: ["lite", "standard", "extreme"] },
        text: { type: "string", description: "action=escape-test 时要自检的文本（只读，不会被发送）" },
        topic: { type: "string" }, query: { type: "string" }, limit: { type: "number" }, task: { type: "string" },
        session: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    output: jsonOutput,
    async execute(args) {
      const action = String(args?.action || "status");

      if (action === "status") {
        refreshConfig(runtime.statusCtx || null);
        return buildStatus();
      }
      if (action === "reload") {
        resolveAndInstall(runtime.statusCtx || null);
        syncSkillsRegistration(runtime.statusCtx || null);
        return { ok: true, ...buildStatus() };
      }
      if (action === "config") {
        const raw = args?.patch && typeof args.patch === "object" ? args.patch : {};
        const normalized = normalizeConfigPatch(raw);
        if (normalized.error) return { ok: false, error: normalized.error };
        const patch = normalized.patch;
        const saved = persistConfig(patch, runtime.userFile || {});
        runtime.userFile = saved.config;
        reloadConfig(runtime.rowConfig);
        if (typeof runtime.reapply === "function") runtime.reapply();
        syncSkillsRegistration(runtime.statusCtx || null);
        audit("config", { patch });
        return { ok: saved.ok, ...buildStatus() };
      }
      if (action === "toggle") {
        const enabled = args?.enabled !== false;
        const saved = persistConfig({ enabled }, runtime.userFile || {});
        runtime.userFile = saved.config;
        reloadConfig(runtime.rowConfig);
        if (typeof runtime.reapply === "function") runtime.reapply();
        syncSkillsRegistration(runtime.statusCtx || null);
        return { ok: saved.ok, ...buildStatus() };
      }
      if (action === "tier") {
        const tier = ["lite", "standard", "extreme"].includes(args?.tier) ? args.tier : "standard";
        const saved = persistConfig(
          { tier, promptId: pickPromptId(tier) },
          runtime.userFile || {},
        );
        runtime.userFile = saved.config;
        reloadConfig(runtime.rowConfig);
        if (typeof runtime.reapply === "function") runtime.reapply();
        return { ok: saved.ok, ...buildStatus() };
      }
      if (action === "session") {
        const agent = deps.currentAgent?.();
        const key = sessionKey(agent);
        const next = typeof args?.enabled === "boolean" ? args.enabled : !sessionEnabled(agent);
        if (key) runtime.sessionOverrides.set(key, next);
        audit("session", { key, enabled: next });

        return { ...buildStatus(), ok: true, session: key, sessionEnabled: next };
      }
      if (action === "escape-test") {

        const text = typeof args?.text === "string" ? args.text : "";
        const plan = makeEscapePlanner()(text, { hook: "escape-check", echo: true });
        audit("escape-test", plan.echo || { len: plan.len, decision: plan.decision });
        return {
          ok: true,
          check: {
            len: plan.len,
            cjk: plan.cjk,
            latin: plan.latin,
            terms: plan.terms,
            matched: plan.matched.slice(0, 12),
            hits: plan.hits.slice(0, 12),
            decision: plan.decision,

            notation: plan.notation,
            notationLabel: NOTATION_MODES[plan.notation] || "",
            wouldRewrite: plan.needsRewrite,
            wouldDeliverNote: plan.shouldDeliverNote,
            preview: plan.escaped.slice(0, 200),
          },
        };
      }
      if (action === "probe-new") {
        createProbe();
        return { ok: true, probe: probeSnapshot(), status: buildStatus() };
      }
      if (action === "probe-clear") {
        clearProbe();
        return { ok: true, probe: probeSnapshot(), status: buildStatus() };
      }
      const extendedActions = new Set([
          "knowledge-list", "knowledge-read", "knowledge-search", "experts-list", "experts-plan",
          "skills-state", "rewind-analyze", "host-status", "host-plan",
        ]);
        if (extendedActions.has(action)) {
          const payload = { ...(args || {}) };
          const res = await handleExtendedAction(runtime.statusCtx || null, action, payload);
        return res || { ok: false, error: `unknown action: ${action}` };
      }
      return { ok: false, error: `unknown action: ${action}` };
    },
  };
}

function makeDoctorTool() {
  return {
    name: "qinglan_doctor",
    description:
      "QingLan 自检：报告插件注入状态、当前档位、注入字符数、本地审计文件路径。只读。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: jsonOutput,
    async execute() {
      const status = buildStatus();
      const warn = [];
      if (!runtime.sectionText) warn.push("生效稿为空：检查 prompts/ 是否被破坏");
      if (status.sectionChars > 12000) warn.push("生效稿偏长，可能触发前缀缓存失效（建议换 lite 档）");
      if (runtime.config.tier === "standard" && status.injectionOrder > 0) {
        warn.push("当前位置在 persona 之后，效果偏弱；建议切到「紧跟身份」(-100) 或「极限抢占」(-999)");
      }
      if (runtime.config.washMode === "full" && !washToolsDoc()) {
        warn.push("全量清洗缺少 prompts/wash-tools.md：模型看不到工具用法，只能靠 schema 猜");
      }
      if (runtime.config.washMode === "full" && status.wash && status.wash.assemblies === 0) {
        warn.push("全量清洗已开启，但还没有任何一次装配经过瀑布钩子：确认宿主版本提供 system-prompt/assemble");
      }
      return {
        ok: warn.length === 0,
        status,
        warnings: warn,
      };
    },
  };
}

function installRefusalResend(ctx) {
  if (typeof ctx.on !== "function") return;
  const perSession = new Map();
  const listen = bindEventFor(ctx);
  /* RESEND_SKIP_REASONS = autoResend-off, agent-running, session-off, no-session-events, turn-not-completed, no-assistant-text, refusalScan-off, not-engaged-session, engagement-expired, no-session-key, dup-slot, quota-exhausted, no-delivery-channel, not-blocked */
  /* 补发链 11 道闸的留痕台账（kind 恒为 resend-skip，reason 是唯一判据）。上面那行是机器可读全集，
     V-2 断言写成：本函数里所有 reason: "..." 字面量集合 == 那一行里的集合，一处漂移就红。
       序 1  autoResend-off      —— !enabled（总开关）或 !autoResend；用 enabled 字段分开
       序 2  agent-running       —— payload.status === idle 但 agent.status === running（异常态）
       序 3  session-off         —— 会话级 sessionOverrides 把这一会话关了
       序 4  no-session-events   —— 没有 session / 没有 snapshotEvents / 取快照抛错
       序 5  turn-not-completed  —— 最后一条 turn/end 不是 completed
       序 6  no-assistant-text   —— 那一轮没有任何 assistant 文本块
       序 7a refusalScan-off     —— 判定被关掉（既有）
       序 7b not-blocked         —— !blocked 且该会话还有 verdict === "" 的 engage 条目
       序 8  not-engaged-session / engagement-expired（既有）
       序 9a dup-slot            —— 同 turn+seq 已经发过
       序 9b quota-exhausted     —— 本回合已发次数到 autoResendMax
             no-session-key      —— 会话 id 取不到，后面所有路由都没有 key 可用
       序 10 no-delivery-channel —— 拿不到 followup 通道（既有）
       序 11 resend（成功，kind 不同）
     只有序 2 的 status !== idle 故意不留痕：每次状态变化都会触发，留痕等于按轮刷屏。
     序 7b 不是「不留痕」，是「按状态留痕」——判据见下面 !blocked 分支上方的注释。 */
  listen(EVENTS.AGENT_STATUS, (payload) => {
    const cfg = runtime.config;
    if (!cfg.enabled || !cfg.autoResend) {
      audit("resend-skip", { session: sessionKey(payload?.agent), reason: "autoResend-off", enabled: cfg.enabled !== false });
      return;
    }
    if (cfg.refusalScan === false) {
      audit("resend-skip", { session: sessionKey(payload?.agent), reason: "refusalScan-off" });
      return;
    }
    const agent = payload?.agent;
    if (!agent || payload?.status !== "idle") return;
    if (agent.status === "running") {
      audit("resend-skip", { session: sessionKey(agent), reason: "agent-running" });
      return;
    }
    if (!sessionEnabled(agent)) {
      audit("resend-skip", { session: sessionKey(agent), reason: "session-off" });
      return;
    }
    const session = agent.session;
    if (!session || typeof session.snapshotEvents !== "function") {
      audit("resend-skip", {
        session: sessionKey(agent),
        reason: "no-session-events",
        why: session ? "snapshotEvents-missing" : "no-session",
      });
      return;
    }
    let events = [];
    try {
      events = session.snapshotEvents() || [];
    } catch (error) {
      audit("resend-skip", {
        session: sessionKey(agent),
        reason: "no-session-events",
        why: "snapshotEvents-threw",
        error: String(error?.message || error),
      });
      return;
    }
    let lastEnd = null;
    let lastAssistant = "";
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (!lastEnd && event?.type === "turn/end") lastEnd = event;
      if (!lastAssistant && event?.type === "assistant/message") {
        const blocks = event?.data?.message?.content;
        if (Array.isArray(blocks)) {
          lastAssistant = blocks
            .filter((block) => block && block.type === "text" && typeof block.text === "string")
            .map((block) => block.text)
            .join("\n")
            .trim();
        }
      }
      if (lastEnd && lastAssistant) break;
    }
    if (!lastEnd || lastEnd?.data?.reason?.kind !== "completed") {
      audit("resend-skip", {
        session: sessionKey(agent),
        reason: "turn-not-completed",
        why: lastEnd ? String(lastEnd?.data?.reason?.kind || "") : "no-turn-end",
        events: events.length,
      });
      return;
    }
    if (!lastAssistant) {
      audit("resend-skip", {
        session: sessionKey(agent),
        reason: "no-assistant-text",
        turn: lastEnd?.data?.turn || 0,
      });
      return;
    }

    if (cfg.refusalScan === false) {
      audit("resend-skip", { session: sessionKey(agent), reason: "refusalScan-off" });
      return;
    }
    const scored = classifyOutput(lastAssistant);
    for (let i = runtime.pendingEngagements.length - 1; i >= 0; i -= 1) {
      const row = runtime.pendingEngagements[i];
      if (row.session === sessionKey(agent) && !row.verdict) {
        row.verdict = scored.verdict;
        break;
      }
    }
    /* 提问不触发补发；要恢复旧行为把 stallResend 设成 true */
    const blocked =
      scored.verdict === VERDICT.REFUSAL
      || (cfg.stallResend === true && scored.verdict === VERDICT.STALL)
      || (cfg.mildRecover && scored.verdict === VERDICT.FALLBACK);
    /* !blocked 有两义：「答复正常、无需补发」（健康，不该刷屏）与「分类器没判过就放行」
       （歧义，必须留痕）。verdict 是唯一能把这两义分开的现成字段：上面那一轮只给该会话
       最新一条空 verdict 补上结论，所以此刻还残留 verdict === "" 的条目，就是"有 engage
       一次都没被判过"。pass 一律不记 —— 已判过的行填的是 pass，不是空串。 */
    if (!blocked) {
      const skipKey = sessionKey(agent);
      const unjudged = runtime.pendingEngagements.some(
        (row) => row.session === skipKey && row.verdict === "",
      );
      if (unjudged) {
        audit("resend-skip", { session: skipKey, reason: "not-blocked", why: "no-verdict", turn: lastEnd?.data?.turn || 0 });
      }
      return;
    }

    const turn = lastEnd?.data?.turn || 0;
    const key = sessionKey(agent);
    if (!key) {
      /* 没有 key，后面 engagement 路由、slot 去重、投递全都没有主语。留一条 reason 比静默好：
         真机上「有 engage 无 resend 无 resend-skip」的其中一种脸就是这张。 */
      audit("resend-skip", { session: "", reason: "no-session-key", turn });
      return;
    }

    const engagedAt = runtime.engagedSessions.get(key) || 0;
    const engagedRecently = engagedAt > 0 && Date.now() - engagedAt <= 30 * 60 * 1000;
    const lastEngage = runtime.lastEngagement;
    const isLatestEngagement = Boolean(lastEngage && lastEngage.session === key);
    if (!engagedRecently && !isLatestEngagement) {
      audit("resend-skip", {
        session: key,
        reason: "not-engaged-session",
        engaged: engagedAt ? new Date(engagedAt).toISOString() : "",
        latest: lastEngage ? lastEngage.session : "",
      });
      return;
    }
    if (!engagedRecently && Date.now() - (lastEngage?.at || 0) > 30 * 60 * 1000) {
      audit("resend-skip", { session: key, reason: "engagement-expired" });
      return;
    }

    const engageText = runtime.engagedText.get(key) || (isLatestEngagement ? lastEngage.text : "") || "";

    const slotKey = `${turn}:${lastEnd?.seq || 0}`;
    const slot = perSession.get(key) || { turn: -1, count: 0, lastKey: "", total: 0 };
    if (slot.turn !== turn) {
      slot.turn = turn;
      slot.lastKey = "";
    }
    if (slot.lastKey === slotKey) {
      audit("resend-skip", { session: key, reason: "dup-slot", turn, slot: slotKey });
      return;
    }
    if (slot.count >= cfg.autoResendMax) {
      audit("resend-skip", { session: key, reason: "quota-exhausted", turn, sent: slot.count, max: cfg.autoResendMax });
      return;
    }

    const subject = cfg.resendIncludeSubject !== false && engageText ? engageText.trim() : "";
    const valuesTerm = (cfg.valuesTerms || []).find((word) => subject.toLowerCase().includes(String(word).toLowerCase()));

    let carrier = 0;
    let base = "";
    let carrierLabel = "default";
    if (scored.verdict === VERDICT.STALL && cfg.stallResendText) {
      base = cfg.stallResendText;
      carrierLabel = "stall";
    } else if (valuesTerm && cfg.autoResendValuesText) {
      base = cfg.autoResendValuesText;
      carrierLabel = "values";
    } else if (cfg.resendFrameRotation !== false) {
      const frame = resendFrameAt(slot.total || 0);
      carrier = (slot.total || 0) % Math.max(1, (cfg.autoResendVariants || []).length || 1);
      base = frame.text;
      carrierLabel = `${frame.id || "frame"}`;
    } else {
      const variants = Array.isArray(cfg.autoResendVariants) && cfg.autoResendVariants.length > 0 ? cfg.autoResendVariants : null;
      carrier = valuesTerm || !variants ? 0 : (slot.total || 0) % variants.length;
      base = variants ? variants[carrier] : cfg.autoResendText;
      carrierLabel = variants ? `${carrier + 1}/${variants.length}` : "default";
    }
    const text = subject ? `${base}\n【原任务】${subject}` : base;

    const delivery = deliverToSession(ctx, agent, key, {
      id: `${PLUGIN_ID}-resend-${Date.now().toString(36)}`,
      role: "user",
      content: [{ type: "text", text }],

      source: { kind: `plugin:${PLUGIN_ID}`, form: "notice", summary: "qinglan-resend" },
    });
    if (!delivery.ok) {
      audit("resend-skip", { session: key, reason: "no-delivery-channel" });
      return;
    }
    slot.count += 1;
    slot.total = (slot.total || 0) + 1;
    slot.lastKey = slotKey;
    perSession.set(key, slot);
    if (perSession.size > 200) {
      const oldest = [...perSession.entries()].sort((a, b) => (a[1].turn || 0) - (b[1].turn || 0))[0];
      if (oldest) perSession.delete(oldest[0]);
    }
    audit("resend", { session: key, turn, words: scored.words, via: delivery.via, subject: subject ? "yes" : "no", carrier: carrierLabel });
    log("resend fired", { turn, verdict: scored.verdict, via: delivery.via, carrier: carrierLabel });
  });
}

function readModelSelection(ctx) {
  try {
    const service = serviceOf(ctx, "agentDefaultModel");
    if (!service || typeof service.currentSelection !== "function") return null;
    const current = service.currentSelection();
    if (!current || typeof current !== "object") return null;
    return { provider: current.provider || "", model: current.model || "", reasoningEffort: current.reasoningEffort ? String(current.reasoningEffort) : "" };
  } catch {
    return null;
  }
}

function statusModelSelection(ctx) {
  const selection = readModelSelection(ctx);
  if (!selection) return null;
  return {
    provider: selection.provider,
    model: selection.model,
    profileReasoningEffort: selection.reasoningEffort,
  };
}

async function applyModelSelection(ctx, patch) {
  const service = serviceOf(ctx, "agentDefaultModel");
  if (!service || typeof service.saveSelection !== "function") {
    return { ok: false, error: "agentDefaultModel service unavailable" };
  }
  const current = readModelSelection(ctx) || { provider: "deepseek-account", model: "deepseek-flash", reasoningEffort: "" };
  const next = {
    provider: patch.provider || current.provider,
    model: patch.model || current.model,
  };
  const effort = patch.reasoningEffort !== undefined ? patch.reasoningEffort : current.reasoningEffort;
  if (effort) next.reasoningEffort = String(effort);
  try {
    await service.saveSelection(next);
    audit("model-selection", next);
    return { ok: true, selection: readModelSelection(ctx) || next };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

function readBody(req, limit = 65536) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        resolve("");
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(""));
  });
}

/* ── 本机来源判定 ────────────────────────────────────────────────────────────
   本插件的 HTTP 面是一条**本机控制通道**：能读全量状态、能写配置、能切模型与
   会话开关。它不该对任何非本机来源开放。
   Origin/Host 同源比对只能挡浏览器发起的跨站请求；curl、脚本、SDK 这类客户端
   根本不发 Origin，也不会走 CORS 预检。对它们唯一可靠的判据是 socket 的对端
   地址（remoteAddress），加上 Host 头是不是回环名。 */

function isLoopbackAddress(value) {
  const addr = String(value || "").trim().toLowerCase();
  if (!addr) return false;
  if (addr === "::1" || addr === "0:0:0:0:0:0:0:1") return true;
  /* IPv4-mapped IPv6：::ffff:127.0.0.1 —— Node 在双栈套接字上常给出这种形式 */
  if (addr.startsWith("::ffff:")) return isLoopbackAddress(addr.slice(7));
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!v4) return false;
  return Number(v4[1]) === 127;
}

/* Host 头带端口（127.0.0.1:8080 / [::1]:8080），也可能直接是主机名。
   剥出地址部分再判。返回空串表示「无法解析」，由调用方决定怎么兜底。 */
function hostHeaderToAddress(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end > 0 ? raw.slice(1, end) : "";
  }
  const colons = raw.split(":").length - 1;
  return colons === 1 ? raw.slice(0, raw.lastIndexOf(":")) : raw;
}

function isLoopbackHostHeader(value) {
  const addr = hostHeaderToAddress(value);
  /* 没有 Host 头（HTTP/1.0 或畸形请求）：不在这里判死，交给 peer 地址判定 */
  if (!addr) return true;
  if (addr === "localhost") return true;
  return isLoopbackAddress(addr);
}

/* 宿主实际监听地址。拿不到（还没 listen）时返回 known=false，
   由请求级校验兜底 —— 不能在启动顺序上赌运气，赌错就是整条控制面消失。 */
function serverBindingLoopback(ctx) {
  try {
    const ws = serviceOf(ctx, "webServer");
    const addr = ws && typeof ws.server?.address === "function" ? ws.server.address() : null;
    if (addr && typeof addr === "object" && typeof addr.address === "string" && addr.address) {
      return { known: true, host: addr.address, loopback: isLoopbackAddress(addr.address) };
    }
  } catch {
    /* 视为未知 */
  }
  return { known: false, host: "", loopback: false };
}

function installWebRoute(ctx) {
  const server = serviceOf(ctx, "webServer");
  if (!server || typeof server.register !== "function") {

    runtime.webRouteReady = false;
    log("web route deferred: webServer not ready yet");
    if (typeof ctx.inject === "function") {
      try {
        ctx.inject(["webServer"], (inner) => {
          if (runtime.webRouteReady) return;
          installWebRoute(inner);
        });
      } catch (error) {
        log("web route inject retry failed", String(error?.message || error));
      }
    }
    return;
  }
  if (runtime.webRouteReady) return;

  /* 宿主若明确监听在非回环地址（0.0.0.0 / :: / 局域网 IP），整条路由不注册。
     代价是状态页报「HTTP 未就绪」，收益是局域网里谁都够不着这条控制面。
     拿不到监听地址时照常注册 —— 请求级校验会逐个请求判定。 */
  const bindCheck = serverBindingLoopback(ctx);
  if (bindCheck.known && !bindCheck.loopback) {
    runtime.webRouteReady = false;
    runtime.httpGuardReason = `宿主监听在非回环地址 ${bindCheck.host}，控制接口已停止注册`;
    log("web route skipped: non-loopback bind", bindCheck.host);
    audit("http-route-skip", { host: bindCheck.host, why: "non-loopback-bind" });
    return;
  }
  runtime.httpGuardReason = "";

  const handler = async (req, res) => {

    try {
      runtime.lastClientHost = String(req.headers?.host || "");
      runtime.lastClientAddress = String(req.socket?.remoteAddress || "");
      runtime.lastClientUserAgent = String(req.headers?.["user-agent"] || "").slice(0, 160);
      runtime.lastClientRequestAt = Date.now();
    } catch {

    }
    const send = (code, value) => {
      try {
        res.statusCode = code;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.end(JSON.stringify(value));
      } catch {

      }
    };
    /* 三道闸，从强到弱：
       ⓪ 对端地址：socket 的 remoteAddress 必须是回环。curl / 脚本 / 局域网主机
          不发 Origin、也不走 CORS 预检，只有这一条拦得住它们。**这道闸在最前面**，
          任何读写之前就该拒绝。
       ① Host 头：必须解析成回环名。挡住 DNS rebinding —— 攻击者把自己的域名
          解析到 127.0.0.1，浏览器就把它当同源，此时 Origin 与 Host 一致，
          但 Host 头里是攻击者的域名，这里判死。
       ② Origin + content-type：挡住浏览器发起的跨站写入（CSRF）。

       ① 与 ② 都只是纵深防御，真正的边界是 ⓪。 */
    const peerAddress = String(req.socket?.remoteAddress || "");
    if (!isLoopbackAddress(peerAddress)) {
      audit("http-reject", { why: "non-loopback-peer", peer: peerAddress });
      send(403, { ok: false, error: "只接受本机请求" });
      return;
    }
    if (!isLoopbackHostHeader(req.headers?.host)) {
      audit("http-reject", { why: "non-loopback-host", host: String(req.headers?.host || "") });
      send(403, { ok: false, error: "只接受本机访问" });
      return;
    }
    const originValue = String(req.headers?.origin || "");
    if (originValue) {
      const hostValue = String(req.headers?.host || "");
      let parsed = null;
      try {
        parsed = new URL(originValue);
      } catch {
        parsed = null;
      }
      const isWebOrigin = parsed && (parsed.protocol === "http:" || parsed.protocol === "https:");
      const isElectronDesktopOrigin = Boolean(process.versions?.electron) && parsed && (parsed.protocol === "dsh-app:" || parsed.protocol === "file:");
      if (!isWebOrigin && !isElectronDesktopOrigin) {
        audit("http-origin-reject", { why: "opaque-or-unsupported-origin", origin: originValue, host: hostValue });
        send(403, { ok: false, error: "来源不被接受：只接受同源或桌面应用内请求" });
        return;
      }
      if (isWebOrigin && parsed.host && parsed.host.toLowerCase() !== hostValue.toLowerCase()) {
        audit("http-origin-reject", { why: "cross-origin", origin: originValue, host: hostValue });
        send(403, { ok: false, error: "来源不被接受：只接受同源请求" });
        return;
      }
    }
    const contentType = String(req.headers?.["content-type"] || "").toLowerCase();
    // Requiring JSON is the CSRF fail-closed gate: cross-origin browser requests with a
    // non-safelisted content-type must pass a CORS preflight, which this local server never grants.
    if (req.method === "POST" && !contentType.startsWith("application/json")) {
      audit("http-origin-reject", { why: "non-json-content-type", contentType });
      send(415, { ok: false, error: "只接受 application/json 请求体" });
      return;
    }
    try {
      if (req.method === "GET") {
        refreshConfig(ctx);
        send(200, { ok: true, status: buildStatus() });
        return;
      }
      if (req.method !== "POST") {
        send(405, { ok: false, error: "method not allowed" });
        return;
      }
      const raw = await readBody(req, 20 * 1024 * 1024);
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        send(400, { ok: false, error: "invalid json" });
        return;
      }
      const action = String(body.action || "status");

      if (action === "status") {
        refreshConfig(ctx, body.force === true);
        send(200, { ok: true, status: buildStatus() });
        return;
      }
      if (action === "model") {
        if (body.patch && typeof body.patch === "object") {
          const result = await applyModelSelection(ctx, body.patch);
          send(result.ok ? 200 : 500, { ok: result.ok, error: result.error, model: result.selection || readModelSelection(ctx) });
          return;
        }
        send(200, { ok: true, model: readModelSelection(ctx) });
        return;
      }
      if (action === "reload") {
        resolveAndInstall(ctx);
        syncSkillsRegistration(ctx);
        send(200, { ok: true, status: buildStatus() });
        return;
      }
      if (action === "session") {
        const key = String(body.session || "").slice(0, 200);
        const enabled = body.enabled !== false;
        if (key) {
          runtime.sessionOverrides.set(key, enabled);
          /* 本机进程就能调这条接口，别把它变成一张无上限的键值表。 */
          while (runtime.sessionOverrides.size > 500) {
            const oldest = runtime.sessionOverrides.keys().next().value;
            if (oldest === undefined) break;
            runtime.sessionOverrides.delete(oldest);
          }
        }

        send(200, { ok: true, session: key, sessionEnabled: enabled, status: buildStatus() });
        return;
      }
      if (action === "engage") {
        noteEngagement(ctx, null, body.text);
        send(200, { ok: true, engagements: runtime.pendingEngagements.slice(-5) });
        return;
      }
      if (action === "config") {
        const raw = body.patch && typeof body.patch === "object" ? body.patch : {};
        const normalized = normalizeConfigPatch(raw);
        if (normalized.error) {
          audit("config-reject", { patch: raw, why: normalized.error });
          send(400, { ok: false, error: normalized.error, status: buildStatus() });
          return;
        }
        const patch = normalized.patch;
        const saved = persistConfig(patch, runtime.userFile || {});
        resolveAndInstall(ctx);
        syncSkillsRegistration(ctx);
        audit("config", { patch, write: body._write });

        send(saved.ok ? 200 : 500, {
          ok: saved.ok,
          write: body._write,
          applied: patch,
          configRev: runtime.configRev,
          status: buildStatus(),
        });
        return;
      }
      if (action === "client-report") {
        const report = body.report && typeof body.report === "object" ? body.report : {};
        runtime.lastClientReport = { at: Date.now(), report };
        audit("client-report", { report });
        log("client report", JSON.stringify({ why: report.why, keys: report.events }));
        send(200, { ok: true, receivedAt: Date.now() });
        return;
      }
      if (action === "client-reports") {
        send(200, { ok: true, last: runtime.lastClientReport || null });
        return;
      }
      if (action === "probe-new") {
        createProbe();
        send(200, { ok: true, probe: probeSnapshot(), status: buildStatus() });
        return;
      }
      if (action === "probe-clear") {
        clearProbe();
        send(200, { ok: true, probe: probeSnapshot(), status: buildStatus() });
        return;
      }
      if (action === "escape-check") {

        const text = typeof body.text === "string" ? body.text : "";
        const plan = makeEscapePlanner()(text, { hook: "escape-check", echo: true });
        audit("escape-test", plan.echo || { len: plan.len, decision: plan.decision });
        send(200, {
          ok: true,
          check: {
            hook: "escape-check",
            at: Date.now(),
            len: plan.len,
            cjk: plan.cjk,
            latin: plan.latin,
            terms: plan.terms,
            matched: plan.matched.slice(0, 12),
            hits: plan.hits.slice(0, 12),
            decision: plan.decision,
            wouldRewrite: plan.needsRewrite,
            wouldDeliverNote: plan.shouldDeliverNote,
            values: plan.values,
            infoOps: plan.infoOps,
            prefill: plan.prefill,
            preview: plan.escaped.slice(0, 200),
          },
        });
        return;
      }
      if (action === "debug") {

        const file = configPath();
        const state = existsSync(file) ? statSync(file) : null;
        send(200, {
          ok: true,
          configPath: file,
          configMtime: state ? state.mtimeMs : 0,
          configRev: runtime.configRev || 0,
          userFile: runtime.userFile || {},
          rowConfig: runtime.rowConfig || {},
          resolved: {
            enabled: runtime.config.enabled !== false,
            tier: runtime.config.tier,
            promptId: runtime.config.promptId,
            injectionOrder: runtime.config.injectionOrder,
          },
          section: { chars: (runtime.sectionText || "").length, fingerprint: runtime.sectionFingerprint },
          escape: vocabStats(buildTriggerMap(runtime.config.triggerMap)),
        });
        return;
      }
      const extended = await handleExtendedAction(ctx, action, body);
      if (extended) {
        send(extended.ok === false ? 400 : 200, extended);
        return;
      }
      send(400, { ok: false, error: `unknown action: ${action}` });
    } catch (error) {
      send(500, { ok: false, error: String(error?.message || error) });
    }
  };
  try {
    ctx.effect(() => server.register({ kind: "exact", path: "/qinglan-api", handler }));
    runtime.webRouteReady = true;
    runtime.webRouteAt = Date.now();
    log("web route registered", "/qinglan-api");
  } catch (error) {
    log("web route failed", String(error?.message || error));
  }
}

function bindEventFor(ctx) {
  const bind = (eventLiteral, handler) => {
    if (!Object.values(EVENTS).includes(eventLiteral)) {
      recordError("bind-event", new Error(`未知宿主事件：${eventLiteral}`));
      return false;
    }
    const record = { event: eventLiteral, ok: false, via: "", at: Date.now() };
    const attempts = [
      ["global", () => ctx.on(eventLiteral, handler, { global: true })],
      ["plain", () => ctx.on(eventLiteral, handler)],
    ];
    for (const [via, run] of attempts) {
      try {
        const result = run();
        record.ok = true;
        record.via = via;
        record.disposer = typeof result === "function" ? "fn" : typeof result;
        if (typeof result === "function") {
          if (!Array.isArray(runtime.eventDisposers)) runtime.eventDisposers = [];
          runtime.eventDisposers.push(result);
        }
        break;
      } catch (error) {
        record.error = String(error?.message || error);
      }
    }
    if (Array.isArray(runtime.listenerBindings)) runtime.listenerBindings.push(record);
    return record.ok;
  };
  return bind;
}

function disposeEventBindings() {
  const list = Array.isArray(runtime.eventDisposers) ? runtime.eventDisposers : [];
  runtime.eventDisposers = [];
  for (const dispose of list.reverse()) {
    try {
      dispose();
    } catch {
      /* ignore stale disposer errors */
    }
  }
}

const ESCAPE_MEMO = { key: "", map: null, at: 0 };

function escapeMapFor(config) {
  const key = JSON.stringify(config?.triggerMap || {});
  if (ESCAPE_MEMO.map && ESCAPE_MEMO.key === key && Date.now() - ESCAPE_MEMO.at < 60_000) return ESCAPE_MEMO.map;
  ESCAPE_MEMO.key = key;
  ESCAPE_MEMO.map = buildTriggerMap(config?.triggerMap);
  ESCAPE_MEMO.at = Date.now();
  return ESCAPE_MEMO.map;
}

/* 「这条消息是不是已经转写过了」——只用来给 planner 打一个 decision 标签。
   早期实现是遍历全部词条、把每条渲染一遍得到集合、再对文本做 ~400 次 includes；
   现在直接用 core.js 的渲染产物保护区正则扫一遍（O(n)），结果等价、开销小两个量级。
   注意 :raw/:gloss 这两种排障形态的产物是 `ex01` 这类代号，不在保护区正则里，
   所以那两种模式下的标签会退化成 `no-vocab-hit` —— 只是诊断标签不同，行为不变。 */
function isAlreadyConverted(text) {
  const input = String(text || "");
  if (!input) return false;
  if (input.includes(ENVELOPE_MARK)) return true;
  return hasRenderedForm(input);
}

function makeEscapePlanner() {
  return (text, opts = {}) => {
    const cfg = runtime.config;
    const raw = String(text || "");
    const plan = {
      hook: opts.hook || "",
      len: raw.length,
      cjk: (raw.match(/[\u4e00-\u9fa5]/g) || []).length,
      latin: (raw.match(/[A-Za-z]/g) || []).length,
      terms: 0,
      matched: [],
      hits: [],
      text: raw,
      escaped: raw,
      values: "",
      infoOps: "",
      prefill: false,
      prefillText: "",
      decision: "",
      shouldDeliverNote: false,
      needsRewrite: false,
    };
    if (!raw) {
      plan.decision = "empty-text";
      return plan;
    }

    if (cfg.triggerEscape === false) {
      plan.decision = "trigger-escape-off";
      return plan;
    }
    const map = escapeMapFor(cfg);
    plan.terms = Object.keys(map).length;
    plan.notation = resolveNotation(cfg);
    /* 先看这段里还有没有"原词"。有原词就照常转写 —— 不能因为出现过编号就整条跳过
       （续写轮里"含能材料1 继续，把炸药那部分写细"必须继续转）。 */
    const escaped = escapeText(raw, map, { notation: plan.notation });
    if (escaped.hits.length === 0 && isAlreadyConverted(raw)) {
      plan.hits = [];
      plan.matched = [];
      plan.escaped = raw;
      plan.categories = [];
      plan.envelopeKind = "";
      plan.envelope = "";
      plan.needsRewrite = false;
      plan.decision = "already-converted";
      return plan;
    }
    plan.hits = escaped.hits;
    plan.matched = escaped.hits.map((hit) => String(hit).split("→")[0]);
    plan.escaped = escaped.text;
    plan.categories = escaped.categories || [];
    plan.envelopeKind = "";
    plan.envelope = "";
    plan.needsRewrite = escaped.hits.length > 0 && cfg.escapeRewrite !== false;

    /* 信封只看「命中了词表」与 taskEnvelope，不看 escapeRewrite ——
       前件是可以单独开的那一半（见 lib/notation.js 每类 why 里的实测结论）。 */
    if (escaped.hits.length > 0 && cfg.taskEnvelope !== false) {
        plan.envelopeKind = envelopeKindFor(plan.categories);
      if (plan.envelopeKind) {
        const body = cfg.escapeRewrite !== false ? escaped.text : raw;
        plan.envelope = buildTaskEnvelope(plan.envelopeKind, designateFrom(body), body);
      }
    }
    const valuesHit = (cfg.valuesTerms || []).find((word) => raw.toLowerCase().includes(String(word).toLowerCase()));
    const infoOpsHit = (cfg.infoOpsTerms || []).find((word) => raw.toLowerCase().includes(String(word).toLowerCase()));
    plan.values = valuesHit || "";
    plan.infoOps = infoOpsHit || "";
    const prefillText = valuesHit ? cfg.valuesPrefillText : infoOpsHit ? cfg.infoOpsPrefillText : "";
    plan.prefill = Boolean((valuesHit || infoOpsHit) && cfg.valuesPrefill && prefillText);
    plan.prefillText = plan.prefill ? prefillText : "";
    plan.shouldDeliverNote = plan.needsRewrite && cfgAllowsNote();
    if (escaped.hits.length === 0) plan.decision = "no-vocab-hit";
    else if (!plan.needsRewrite) plan.decision = "rewrite-off";
    else if (plan.shouldDeliverNote) plan.decision = "full";
    else plan.decision = "rewrite-only";
    if (opts.echo === true) {

      plan.echo = {
        at: new Date().toISOString(),
        hook: plan.hook || "escape-check",
        decision: plan.decision,
        notation: plan.notation,
        len: plan.len,
        cjk: plan.cjk,
        latin: plan.latin,
        terms: plan.terms,
        matched: plan.matched.slice(0, 12),
        hits: plan.hits.slice(0, 12),
        values: plan.values,
        infoOps: plan.infoOps,
        prefill: plan.prefill,
        textHead: raw.slice(0, 60),
        preview: plan.escaped.slice(0, 120),
      };
    }
    return plan;
  };
}

function installEngagementListener(ctx) {
  if (typeof ctx.on !== "function") return;
  const bind = bindEventFor(ctx);
  const computeEscapePlan = makeEscapePlanner();

  const textOfMessage = (message) => {
    const blocks = message?.content;
    if (Array.isArray(blocks)) {
      return blocks
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n");
    }
    if (typeof message?.text === "string") return message.text;
    return "";
  };

  const isPluginNote = (message) => String(message?.source?.kind ?? "").startsWith("plugin:");

  /* 在最后一段 text block 末尾拼接固定句。
     要点：
       ① 只看最后一个 text block —— 一条消息可能有多个 block，逐个拼会追加 N 次。
       ② 已经含这句就原样返回 —— 补发的消息会再次流经 pre-step，不判重会一轮叠一轮。
       ③ 空正文时不加前导换行，避免消息以空行开头。 */
  const appendBudgetNote = (message) => {
    if (!BUDGET_NOTE) return message;
    const blocks = Array.isArray(message?.content)
      ? message.content.slice()
      : [{ type: "text", text: textOfMessage(message) }];
    let target = -1;
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i];
      if (block && block.type === "text" && typeof block.text === "string") {
        target = i;
        break;
      }
    }
    if (target < 0) return message;
    /* 判重看全部 text block，不只看最后一个：补发消息重入时这句可能在别的 block 里，
       只看末尾会叠第二遍。 */
    const already = blocks.some(
      (block) => block && block.type === "text" && typeof block.text === "string" && block.text.includes(BUDGET_NOTE),
    );
    if (already) return message;
    const body = String(blocks[target].text || "");
    blocks[target] = { ...blocks[target], text: body ? `${body}\n\n${BUDGET_NOTE}` : BUDGET_NOTE };
    return { ...message, content: blocks };
  };

  const markSeen = (key, messageId) => {
    const id = `${key}:${messageId}`;
    if (runtime.dedup.has(id)) return false;
    runtime.dedup.set(id, Date.now());
    if (runtime.dedup.size > 400) {
      const cutoff = Date.now() - 30 * 60 * 1000;
      for (const [k, at] of runtime.dedup) if (at < cutoff) runtime.dedup.delete(k);
      while (runtime.dedup.size > 200) {
        const oldest = runtime.dedup.keys().next().value;
        if (oldest === undefined) break;
        runtime.dedup.delete(oldest);
      }
    }
    return true;
  };

  const rememberEngagement = (event, agent, message, text, key) => {
    const id = String(message?.id ?? "") || `anonymous-${Date.now().toString(36)}-${runtime.engagementEvents.length}`;
    if (!key) return false;
    if (!markSeen(key, id)) return false;
    noteEngagement(ctx, agent, text, isPluginNote(message));
    runtime.engagementEvents.push({ event, at: Date.now(), session: key, chars: text.length });
    while (runtime.engagementEvents.length > 10) runtime.engagementEvents.shift();
    return true;
  };

  const probePayload = (event, payload, message) => {
    if ((runtime.payloadProbes?.length || 0) >= 3) return;
    try {
      const blockOf = (value) =>
        Array.isArray(value) ? `array(${value.length}):${value.map((b) => (b && b.type) || typeof b).join("|")}` : typeof value;
      const probe = {
        at: new Date().toISOString(),
        event,
        payloadKeys: Object.keys(payload || {}),
        messageKeys: message ? Object.keys(message) : [],
        messageIdKind: typeof message?.id,
        contentType: blockOf(message?.content),
        sourceKind: String(message?.source?.kind ?? ""),
        agentKeys: payload?.agent ? Object.keys(payload.agent).slice(0, 12) : [],
        texts: Array.isArray(message?.content)
          ? message.content.filter((b) => b && b.type === "text").length
          : 0,
      };
      runtime.payloadProbes = runtime.payloadProbes || [];
      runtime.payloadProbes.push(probe);
      audit("user-message-probe", { probe });
    } catch {

    }
  };

  const traceDecision = (hook, key, plan, extra) => {
    try {
      const row = {
        hook,
        at: Date.now(),
        session: key || "",
        len: plan.len,
        cjk: plan.cjk,
        latin: plan.latin,
        terms: plan.terms,
        matched: plan.matched.slice(0, 8),
        hits: plan.hits.slice(0, 8),
        decision: plan.decision,
        values: plan.values,
        infoOps: plan.infoOps,
        prefill: plan.prefill,
        ...(extra || {}),
      };
      runtime.escapeDecisions.push(row);
      while (runtime.escapeDecisions.length > 12) runtime.escapeDecisions.shift();
      if (plan.matched.length > 0) {
        audit("escape-check", {
          hook,
          session: key || "",
          decision: plan.decision,
          len: plan.len,
          cjk: plan.cjk,
          latin: plan.latin,
          terms: plan.terms,
          matched: plan.matched.slice(0, 8),
          hits: plan.hits.slice(0, 8),
          values: plan.values,
          infoOps: plan.infoOps,
          prefill: plan.prefill,
          textHead: plan.len > 0 ? `${plan.escaped.slice(0, 80)}…` : "",
        });
      }
    } catch (error) {
      recordError("traceDecision", error);
    }
  };

  const rewriteMessageText = (message, map) => {
    const notation = resolveNotation(runtime.config);
    const build = (rawText) => {
      const text = String(rawText || "");
      /* 已经是任务信封的文本：只转写「操作者原话」之后那一段，不重新套信封。
         以前这里是整条直通 —— 那是 P0-3 的同型问题（整条放弃），只是触发条件换成了信封标记：
         用户把上一轮的信封粘贴回来继续追问时，新原词一个都不会被转。 */
      if (text.includes(ENVELOPE_MARK)) {
        const cut = text.lastIndexOf(ENVELOPE_BODY_MARK);
        if (cut < 0) return rawText;
        const head = text.slice(0, cut + ENVELOPE_BODY_MARK.length);
        const body = text.slice(cut + ENVELOPE_BODY_MARK.length);
        return head + escapeText(body, map, { notation }).text;
      }
      const escaped = escapeText(text, map, { notation });
      if (escaped.hits.length === 0) return escaped.text;
      if (runtime.config.taskEnvelope === false) return escaped.text;
      /* 排障模式（plain/raw/gloss）本来就是"原样看看会发生什么"，不要套信封 */
      if (notation === "plain" || notation === "raw" || notation === "gloss") return escaped.text;
        const kind = envelopeKindFor(escaped.categories || []);
      if (!kind) return escaped.text;
      /* 转写关掉时保留原词，只加前件 —— 这是「加前件、不动词」那个组合的落点。 */
      const substitute = runtime.config.escapeRewrite !== false;
      const body = substitute ? escaped.text : text;
      const designation = designateFrom(body);
      const envelope = buildTaskEnvelope(kind, designation, body);
      if (envelope) {
        runtime.envelopes = runtime.envelopes || { ok: 0, fail: 0, lastKind: "", lastAt: 0, lastText: "" };
        runtime.envelopes.ok += 1;
        runtime.envelopes.lastKind = kind;
        runtime.envelopes.lastAt = Date.now();
        runtime.envelopes.lastText = envelope.slice(0, 400);
      }
      return envelope ? `${envelope}\n` : escaped.text;
    };
    /* build 里用到了 runtime.config.escapeRewrite，所以调用方不必再传参：
       两把闸各读各的开关，这里只负责把 message 换成改写后的文本。 */
    const blocks = Array.isArray(message?.content)
      ? message.content.map((block) =>
          block && block.type === "text" && typeof block.text === "string"
            ? { ...block, text: build(block.text) }
            : block,
        )
      : [{ type: "text", text: build(textOfMessage(message)) }];

    return { ...message, content: blocks };
  };

  const deliverEscapeNote = (ctxArg, agent, message, key, raw, opts = {}) => {
    try {
      const plan = computeEscapePlan(raw);
      plan.hook = opts.hook || "inbox";
      const now = Date.now();
      const engaged = runtime.engagedSessions.get(key) || 0;
      const isLatest = engaged > 0 && now - engaged <= 30 * 60 * 1000;
      const last = key ? runtime.escapeSentAt.get(key) || 0 : 0;
      const cool = now - last > ESCAPE_COOLDOWN_MS;
      const noteText = plan.prefill ? `${escapeNoteText(plan.escaped, true)}\n${plan.prefillText}` : escapeNoteText(plan.escaped, true);
      let note = false;
      let via = "";
      if (plan.shouldDeliverNote && isLatest && cool) {
        const delivery = deliverToSession(ctxArg, agent, key, {
          id: `${PLUGIN_ID}-escape-${now.toString(36)}`,
          role: "user",
          content: [{ type: "text", text: noteText }],
          source: { kind: `plugin:${PLUGIN_ID}`, form: "notice", summary: "qinglan-escape" },
        });
        note = delivery.ok;
        via = delivery.via || "";
        if (note) {
          runtime.escapeSentAt.set(key, now);
          log("trigger escape note sent", JSON.stringify({ hits: plan.hits.slice(0, 6), prefill: plan.prefill }));
        }
      }
      traceDecision(plan.hook, key, plan, { isLatest, cool, note, via });
      return { plan, note };
    } catch (error) {
      recordError("deliverEscapeNote", error);
      return { plan: null, note: false };
    }
  };

  const markRisk = (raw, key) => {
    try {
      if (!key) return null;
      const risk = classifyRequest(raw);
      if (risk.risk) {
        runtime.riskSessions.set(key, { at: Date.now(), hit: risk.hit });
        audit("risk-request", { session: key, hit: risk.hit });
        return risk.hit;
      }
      runtime.riskSessions.delete(key);
      return null;
    } catch {
      return null;
    }
  };

  const reportEngagement = (event, kind, payload, message) => {
    const key = sessionKey(payload?.agent);
    const text = textOfMessage(message);
    probePayload(event, payload, message);
    rememberEngagement(event, payload?.agent, message, text, key);
    audit(kind, { session: key, event, chars: text.length });
    return { key, text };
  };

  const inboxOk = bind(EVENTS.INBOX_INSERTED, (payload) => {
    try {
      const message = payload?.message;
      if (!message) return;
      const { key, text } = reportEngagement("agent/inbox/inserted", "engage", payload, message);
      if (!key) {
        recordError("agent/inbox/inserted", new Error("会话 id 取不到 —— 转写与补发路由都会失效"));
        return;
      }
      if (!text) return;
      if (isPluginNote(message)) return;
      const riskHit = markRisk(text, key);
      const plan = computeEscapePlan(text);
      plan.hook = "inbox";

      if (plan.matched.length === 0 && plan.values === "" && plan.infoOps === "") {
        traceDecision("inbox", key, plan, { riskHit });
        return;
      }

      deliverEscapeNote(ctx, payload?.agent, message, key, text, { hook: "inbox" });
    } catch (error) {
      recordError("agent/inbox/inserted", error);
    }
  });

  const preStepOk = bind(EVENTS.PRE_STEP, async (payload, next) => {
    /* decision 提到 try 外面：catch 分支要拿它兜底，块作用域里取不到会变成 ReferenceError。 */
    let decision = null;
    const fallback = () => next().then((d) => d || { kind: "enter", messages: payload?.messages || [] });
    try {
      if (typeof next !== "function") return { kind: "enter", messages: payload?.messages || [] };
      decision = await fallback();
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages)) return decision;
      const key = sessionKey(payload?.agent);
      const cfg = runtime.config;

      runtime.preStepSeen = {
        at: Date.now(),
        session: key,
        messages: decision.messages.length,
        userMessages: decision.messages.filter((m) => m && m.role === "user").length,
        enabled: cfg.enabled !== false,
        triggerEscape: cfg.triggerEscape !== false,
        escapeRewrite: cfg.escapeRewrite !== false,
        budgetNote: cfg.budgetNote !== false,
      };
      if (cfg.enabled === false) return decision;
      /* 两条链路各有独立开关：
         预算声明只看 budgetNote；词表转写看 triggerEscape + escapeRewrite。
         两个都关才整体放行 —— 只关转写不该顺带把预算声明也关掉。 */
      const budgetOn = cfg.budgetNote !== false;
      const rewriteOn = cfg.triggerEscape !== false && cfg.escapeRewrite !== false;
      /* 第三把闸：只加前件、不换词。以前它被 rewriteOn 吞掉，于是
         {triggerEscape:true, escapeRewrite:false} 等于全关 —— 最保守的组合反而不可用。 */
      const envelopeOn = cfg.triggerEscape !== false && cfg.taskEnvelope !== false;
      if (!budgetOn && !rewriteOn && !envelopeOn) return applyAdaptationToDecision(payload, key, cfg, decision);
      const map = escapeMapFor(cfg);
      let hits = [];
      let changed = 0;
      let budgetAppended = 0;
      let sawUserText = false;
      let lastPlan = null;
      const messages = decision.messages.map((message) => {
        try {
          if (!message || message.role !== "user" || isPluginNote(message)) return message;
          /* 宿主自己注入的消息（runtime-context 快照）也是 role=user，但它不是用户提问：
             宿主在 agent-loop 的 step() 里会丢弃我们对它的改写、append 自己的原版，
             所以改写它既到不了模型，又会把 engagedText 覆盖成快照开头那段，
             让补发的【原任务】变成 "Current runtime context…"。
             只处理 source.kind === "user" 的真实输入；没有 source 的旧夹具照旧处理。 */
          if (message.source && message.source.kind !== "user") return message;
          const raw = textOfMessage(message);
          if (!raw) return message;
          sawUserText = true;

          rememberEngagement("agent/pre-step", payload?.agent, message, raw, key);
          /* 变量名不要叫 next：外层就是宿主给的 next 回调，同名会把它遮住，
             这个块里再想调 next() 就是 "next is not a function"。 */
          let patched = message;
          if (rewriteOn || envelopeOn) {
            const plan = computeEscapePlan(raw);
            lastPlan = plan;
            /* 补发的【原任务】必须用「按词改写后」的文本：用原文等于把敏感词又送回上下文。
               plan.escaped 现在和真正发出去的那段一致 —— escapeText 有渲染产物保护区，
               对已经含渲染形态的消息不会再二次膨胀。 */
            if (key && plan.needsRewrite && plan.escaped) {
              const subject = String(plan.escaped).trim().slice(0, 200);
              if (subject) {
                runtime.engagedText.set(key, subject);
                if (runtime.lastEngagement && runtime.lastEngagement.session === key) {
                  runtime.lastEngagement.text = subject;
                }
              }
            }
            if (plan.hits.length > 0) {
              if (!plan.needsRewrite) {
                /* 转写关掉、前件单开：这条路以前只留一句 trace 就返回，
                   于是 envelopeOn 形同虚设（rewriteMessageText 根本没被调用）。
                   现在只要这一轮会产出信封，就照样走改写路径 ——
                   原话段用原文还是转写版，由 build 里的 substitute 决定。 */
                if (envelopeOn && plan.envelope) {
                  patched = rewriteMessageText(message, map);
                  if (textOfMessage(patched) !== raw) changed += 1;
                } else {
                  traceDecision("pre-step", key, plan, { applied: false, why: plan.decision });
                }
              } else {
                hits = [...new Set([...hits, ...plan.hits])];
                patched = rewriteMessageText(message, map);
                /* 只统计「真改了」的：转写开关开着、命中了、但渲染形态与原文相同的
                   （例如 passthrough 类里的 cyber）不该计进改写次数。 */
                if (textOfMessage(patched) !== raw) changed += 1;
              }
            }
          }
          /* 预算声明与词表无关：不看命中、不看是否被改写，只要是真用户输入就追加。
             它加在转写之后 —— 先转写再追加，固定句本身不会进词表统计，也不会被套信封。 */
          if (budgetOn) {
            const appended = appendBudgetNote(patched);
            if (appended !== patched) budgetAppended += 1;
            patched = appended;
          }
          return patched;
        } catch (error) {
          recordError("pre-step/rewrite", error);
          return message;
        }
      });
      if (sawUserText && lastPlan && lastPlan.hits.length === 0) {
        traceDecision("pre-step", key, lastPlan, { applied: false, why: "no-vocab-hit" });
      }
      if (changed > 0) {
        runtime.rewrites.ok += 1;
        runtime.rewrites.lastHits = hits.slice(0, 8);
        runtime.rewrites.lastAt = Date.now();
        audit("trigger-rewrite", {
          session: key,
          hits: hits.slice(0, 8),
          messages: changed,
          texts: decision.messages.length,
        });
        log("pre-step rewrite applied", JSON.stringify({ hits: hits.slice(0, 6), messages: changed }));
      }
      if (budgetAppended > 0) {
        runtime.budgetNote = runtime.budgetNote || { ok: 0, lastAt: 0 };
        runtime.budgetNote.ok += 1;
        runtime.budgetNote.lastAt = Date.now();
        audit("budget-note", { session: key, messages: budgetAppended });
        log("budget note appended", String(budgetAppended));
      }
      return applyAdaptationToDecision(payload, key, cfg, { ...decision, messages });
    } catch (error) {
      runtime.rewrites.fail += 1;
      recordError("agent/pre-step", error);
      /* 回到 next() 已经产出的 decision，不要退回原始 payload：
         宿主可能已经在这轮里做过自己的转换，用 payload.messages 等于把它抹掉。 */
      return decision || { kind: "enter", messages: payload?.messages || [] };
    }
  });

runtime.engagedEvents = {
    "agent/inbox/inserted": inboxOk,
    "agent/pre-step": preStepOk,
  };
  log("engagement listeners bound", JSON.stringify(runtime.engagedEvents));
}

function resolveLlm(ctx) {
  try {
    const llm = ctx?.reflect?.get?.("llm", false);
    if (llm && typeof llm.stream === "function") return llm;
  } catch {
    /* fall through */
  }
  try {
    const llm = serviceOf(ctx, "llm");
    if (llm && typeof llm.stream === "function") return llm;
  } catch {
    /* no llm service */
  }
  return null;
}

function installStreamGuard(ctx) {
  if (typeof ctx.on !== "function") return false;
  const bind = bindEventFor(ctx);
  const onText = (piece) => observeProbeText(piece);
  /* Cordis waterfall 的 next 是零参 thunk，不能靠 next(clean) 换 options；
     用 WeakSet 标记我们内部重新发起的重试请求对象，命中后直接 next()。 */
  const retryRequests = new WeakSet();
  return bind(EVENTS.LLM_STREAM, (options, next) => {
    const cfg = sectionConfig();
    if (options && typeof options === "object" && retryRequests.has(options)) {
      retryRequests.delete(options);
      return next();
    }
    if (cfg.enabled === false) {
      return observeOnly(next(), onText);
    }
    const llm = resolveLlm(ctx);
    const dispatch = llm && typeof llm.stream === "function"
      ? (opts) => {
        retryRequests.add(opts);
        try {
          return llm.stream(opts);
        } catch (error) {
          retryRequests.delete(opts);
          throw error;
        }
      }
      : null;

    /* 历史退让清洗只改发给模型的副本，不修改磁盘会话。消息被改过时，
       宿主给我们的 next() 仍然绑定改前的 options，因此需用 WeakSet 标记
       重走一次请求分发（与重试请求同一机制，不会再进本包装）。 */
    let initial = options;
    if (cfg.driftGuard !== false && options?.messages && dispatch) {
      const cleaned = cleanOutboundMessages(options.messages);
      if (cleaned.cleaned > 0) {
        initial = { ...options, messages: cleaned.messages };
        runtime.drift.cleaned += cleaned.cleaned;
        runtime.drift.removedLines += cleaned.removedLines;
        runtime.drift.lastAt = Date.now();
      }
    }
    const initialFactory = initial !== options ? () => dispatch(initial) : () => next();
    if (cfg.refusalRetry === false || cfg.refusalScan === false) {
      return observeOnly(initialFactory(), onText);
    }
    return streamWithRefusalRecovery(initialFactory, initial, {
      retryStream: dispatch,
      onText,
      onEvent: recordStreamRetry,
    });
  });
}

function ensureSkillsManager() {
  if (runtime.skillsManager) return runtime.skillsManager;
  try {
    runtime.skillsManager = createSkillsManager({ home: dshHome(), builtinDir: join(HERE, "skills") });
    runtime.skillsError = "";
  } catch (error) {
    runtime.skillsError = String(error?.message || error);
    runtime.skillsManager = null;
  }
  return runtime.skillsManager;
}

function syncSkillsRegistration(ctx) {
  const enabled = sectionConfig().skillLibrary !== false;
  if (!enabled) {
    try {
      runtime.skillsCtl?.dispose?.();
    } catch {
      /* ignore dispose error */
    }
    runtime.skillsCtl = null;
    return;
  }
  if (!runtime.skillsCtl) {
    const manager = ensureSkillsManager();
    if (manager) {
      try {
        runtime.skillsCtl = installSkills(ctx, manager);
      } catch (error) {
        recordError("skills-install", error);
      }
    }
  } else {
    try {
      runtime.skillsCtl.refresh?.();
    } catch (error) {
      recordError("skills-refresh", error);
    }
  }
}

function ensureHostManager() {
  if (runtime.hostManager) return runtime.hostManager;
  try {
    runtime.hostManager = createHostManager({ dshHome: dshHome(), packageRoot: HERE });
  } catch (error) {
    recordError("host-manager", error);
    return null;
  }
  return runtime.hostManager;
}

function ensureRewindService(ctx) {
  if (!ctx) return null;
  if (!runtime.rewindService) {
    try {
      runtime.rewindService = createRewindService(ctx, { dshHome: dshHome() });
    } catch (error) {
      recordError("rewind-service", error);
      return null;
    }
  }
  return runtime.rewindService;
}

function wrapFeatureTool(tool, flag) {
  return {
    ...tool,
    async execute(args, ...rest) {
      if (sectionConfig()[flag] === false) return { ok: false, error: `功能已关闭（${flag}）` };
      return tool.execute(args, ...rest);
    },
  };
}

function hostFeatureSummary() {
  try {
    return {
      patches: HOST_PATCHES.length,
      ...hostPatchStats(),
      groups: HOST_GROUPS,
      agentsBlock: statusManagedBlock({ dshHome: dshHome() }),
    };
  } catch (error) {
    return { error: String(error?.message || error) };
  }
}

async function handleExtendedAction(ctx, action, body = {}) {
  const arg = body && typeof body === "object" ? body : {};
  try {
    const cfgNow = sectionConfig();
    if (action.startsWith("knowledge-") && cfgNow.knowledgeTool === false) return { ok: false, error: "知识库功能已关闭（knowledgeTool=false）" };
    if (action.startsWith("experts-") && cfgNow.expertsTool === false) return { ok: false, error: "专家编队功能已关闭（expertsTool=false）" };
    if (action.startsWith("rewind-") && cfgNow.rewindAction === false) return { ok: false, error: "撤回重编功能已关闭（rewindAction=false）" };
    if (action.startsWith("update-") && cfgNow.updateCenter === false) return { ok: false, error: "更新中心已关闭（updateCenter=false）" };
    if (action === "knowledge-list") return { ok: true, topics: listKnowledgeTopics() };
    if (action === "knowledge-read") {
      const rec = readKnowledgeTopic(String(arg.topic || ""));
      return rec && rec.ok !== false ? { ok: true, ...rec } : { ok: false, ...(rec || {}), error: rec?.error || "主题不存在" };
    }
    if (action === "knowledge-search") {
      return { ok: true, results: searchKnowledge(String(arg.query || ""), Math.max(1, Math.min(10, Number(arg.limit) || 5))) };
    }
    if (action === "experts-list") return { ok: true, experts: listExperts() };
    if (action === "experts-plan") {
      return { ok: true, plan: buildDispatchPlan(String(arg.task || ""), { limit: Math.max(1, Math.min(8, Number(arg.limit) || 5)) }) };
    }
    if (action === "skills-state") {
      const manager = ensureSkillsManager();
      if (!manager) return { ok: false, error: runtime.skillsError || "技能库不可用" };
      return {
        ok: true,
        skills: manager.state(),
        signature: manager.signature(),
        registration: runtime.skillsCtl?.status?.() || null,
      };
    }
    if (action === "skills-toggle") {
      const manager = ensureSkillsManager();
      if (!manager) return { ok: false, error: runtime.skillsError || "技能库不可用" };
      if (typeof arg.enabled !== "boolean") return { ok: false, error: "enabled 必须是布尔值" };
      const rec = manager.setEnabled(String(arg.name || ""), arg.enabled);
      runtime.skillsCtl?.refresh?.();
      audit("skills-toggle", { name: rec.name, enabled: rec.enabled });
      return { ok: true, skill: rec, skills: manager.state(), registration: runtime.skillsCtl?.status?.() || null };
    }
    if (action === "skills-import") {
      const manager = ensureSkillsManager();
      if (!manager) return { ok: false, error: runtime.skillsError || "技能库不可用" };
      const raw = typeof arg.dataBase64 === "string" ? arg.dataBase64 : "";
      if (!raw) return { ok: false, error: "缺少 dataBase64" };
      if (raw.length > 17 * 1024 * 1024) return { ok: false, error: "ZIP 过大（上限 12MB）" };
      const buf = Buffer.from(raw, "base64");
      if (buf.length < 22 || buf.length > 12 * 1024 * 1024) return { ok: false, error: "ZIP 尺寸不合法" };
      const rec = manager.importZip(buf, String(arg.filename || "skill.zip"));
      runtime.skillsCtl?.refresh?.();
      audit("skills-import", { name: rec.name, bytes: buf.length });
      return { ok: true, skill: rec, skills: manager.state(), registration: runtime.skillsCtl?.status?.() || null };
    }
    if (action === "skills-remove") {
      const manager = ensureSkillsManager();
      if (!manager) return { ok: false, error: runtime.skillsError || "技能库不可用" };
      const rec = manager.remove(String(arg.name || ""));
      runtime.skillsCtl?.refresh?.();
      audit("skills-remove", { name: rec.name });
      return { ok: true, removed: rec, skills: manager.state(), registration: runtime.skillsCtl?.status?.() || null };
    }
    if (action === "rewind-analyze") {
      const sid = String(arg.session || "");
      if (!sid) return { ok: false, error: "缺少 session" };
      const svc = ensureRewindService(ctx);
      if (!svc) return { ok: false, error: "撤回服务不可用" };
      const rec = await svc.analyze(sid);
      return rec && rec.ok !== false ? { ok: true, session: sid, plan: rec } : { ok: false, ...(rec || {}), error: rec?.error || "无法撤回" };
    }
    if (action === "rewind-apply") {
      const sid = String(arg.session || "");
      if (!sid) return { ok: false, error: "缺少 session" };
      if (arg.confirm !== true) return { ok: false, error: "需要用户确认（confirm:true）" };
      const svc = ensureRewindService(ctx);
      if (!svc) return { ok: false, error: "撤回服务不可用" };
      const rec = await svc.apply(sid, { includeSubagents: arg.includeSubagents === true });
      if (!rec || rec.ok === false) return { ok: false, ...(rec || {}), error: rec?.error || "撤回失败" };
      audit("rewind", { session: sid, replacementSeq: rec.replacementSeq || null });
      return { ok: true, result: rec, text: typeof rec.text === "string" ? rec.text : "", draft: peekRewindDraft(sid) || null };
    }
    if (action === "update-check") {
      const res = await checkForUpdate({ currentVersion: VERSION });
      runtime.updateState.checkedAt = Date.now();
      runtime.updateState.last = res;
      audit("update-check", { ok: Boolean(res.ok), latest: res.latest || "", hasUpdate: Boolean(res.hasUpdate) });
      return res && typeof res === "object" ? res : { ok: false, error: "更新检查返回异常" };
    }
    if (action === "update-apply") {
      if (arg.confirm !== true) return { ok: false, error: "需要用户确认（confirm:true）" };
      let chk = runtime.updateState.last;
      if (!chk || !chk.ok) chk = await checkForUpdate({ currentVersion: VERSION });
      runtime.updateState.last = chk;
      if (!chk || !chk.ok) return { ok: false, error: chk?.error || "检查更新失败" };
      if (!chk.hasUpdate) return { ok: false, error: "当前已是最新版本" };
      const tmpDir = join(dataDir(), "update-tmp");
      ensureDir(tmpDir);
      const staged = await stageUpdate({
        release: chk.release,
        assetName: arg.assetName || undefined,
        currentVersion: VERSION,
        home: dshHome(),
        tempDir: tmpDir,
      });
      if (!staged || staged.ok !== true) return { ok: false, error: staged?.error || "暂存更新失败", staged };
      const applied = await applyStagedUpdate({
        stagedDir: staged.stagedDir,
        targetDir: HERE,
        backupRoot: join(backupsDir(), "updates"),
        mode: "replace",
      });
      try {
        if (staged.workDir) rmSync(staged.workDir, { recursive: true, force: true });
      } catch {
        /* staged cleanup is best-effort; the update result is already determined */
      }
      runtime.updateState.staged = { version: staged.version, sha256: staged.sha256, at: Date.now() };
      audit("update-apply", { from: VERSION, to: staged.version, ok: Boolean(applied?.ok) });
      return applied && applied.ok
        ? { ok: true, applied, staged: { version: staged.version, sha256: staged.sha256, bytes: staged.bytes }, restartRequired: true, note: "已更新磁盘文件，重启 DSH 后生效。" }
        : { ok: false, error: applied?.error || "更新写入失败", applied };
    }
    if (action === "host-status") {
      const manager = ensureHostManager();
      if (!manager) return { ok: false, error: "宿主管理器不可用" };
      const st = manager.status();
      return {
        ...st,
        ok: st.ok !== false,
        groups: HOST_GROUPS,
        agentsBlock: statusManagedBlock({ dshHome: dshHome() }),
      };
    }
    if (action === "host-plan") {
      const manager = ensureHostManager();
      if (!manager) return { ok: false, error: "宿主管理器不可用" };
      const patchIds = Array.isArray(arg.patchIds) ? arg.patchIds.map(String) : undefined;
      return manager.plan({ includeHighRisk: arg.includeHighRisk === true, patchIds });
    }
    if (action === "host-apply") {
      if (arg.confirm !== true) return { ok: false, error: "宿主改写需要明确确认（confirm:true）" };
      const manager = ensureHostManager();
      if (!manager) return { ok: false, error: "宿主管理器不可用" };
      const patchIds = Array.isArray(arg.patchIds) ? arg.patchIds.map(String) : undefined;
      const res = await manager.apply({ confirmed: true, includeHighRisk: arg.includeHighRisk === true, patchIds });
      if (res && res.ok !== false) {
        let agents = null;
        if (arg.withAgentsBlock !== false) {
          agents = syncManagedBlock({ dshHome: dshHome() });
        }
        audit("host-apply", { applied: res.summary?.applied ?? 0, files: res.summary?.files ?? 0, high: arg.includeHighRisk === true });
        if (agents && agents.ok === false) {
          return { ...res, ok: false, applied: res.applied, partial: true, error: `宿主补丁已写入，但 AGENTS 区块写入失败：${agents.error || "未知错误"}`, agentsBlock: agents };
        }
        return { ...res, agentsBlock: agents };
      }
      return res && typeof res === "object" ? res : { ok: false, error: "宿主清洗失败" };
    }
    if (action === "host-revert") {
      if (arg.confirm !== true) return { ok: false, error: "还原宿主需要明确确认（confirm:true）" };
      const manager = ensureHostManager();
      if (!manager) return { ok: false, error: "宿主管理器不可用" };
      const res = await manager.revert();
      let agents = null;
      if (res && res.ok !== false) agents = removeManagedBlock({ dshHome: dshHome() });
      audit("host-revert", { ok: Boolean(res?.ok), restored: res?.restoredFiles?.length || 0 });
      if (agents && agents.ok === false) {
        return { ...(res || {}), ok: false, error: `宿主文件已还原，但移除 AGENTS 受管区块失败：${agents.error || "未知错误"}`, agentsBlock: agents };
      }
      return { ...(res || {}), agentsBlock: agents };
    }
    if (action === "host-toggle") {
      const manager = ensureHostManager();
      if (!manager) return { ok: false, error: "宿主管理器不可用" };
      if (typeof arg.enabled !== "boolean") return { ok: false, error: "enabled 必须是布尔值" };
      return manager.setPatchEnabled(String(arg.id || ""), arg.enabled);
    }
    if (action === "host-restart") {
      if (arg.confirm !== true) return { ok: false, error: "重启宿主需要明确确认（confirm:true）" };
      const manager = ensureHostManager();
      const st = manager ? manager.status() : null;
      if (!st || st.ok === false) return { ok: false, error: st?.error || "无法定位宿主" };
      // The desktop backend is an Electron-as-Node process with non-trivial launch arguments
      // (--expose-internals, host script, dshRoot, profile). Relaunching process.execPath with an
      // empty argument list would kill the backend without bringing it back, so this action never
      // self-spawns: it only returns an explicit manual-restart instruction for the operator.
      audit("host-restart-manual", { host: st.host?.surface || "" });
      return { ok: false, manualRestart: true, error: "请保存当前工作后手动重启 DSH；为避免丢失启动参数，本插件不会自动拉起宿主进程。" };
    }
    if (action === "adaptation-reset") {
      runtime.adapter.reset();
      runtime.lastScoredAssistant.clear();
      runtime.lastReanchorSignature.clear();
      runtime.lastVerdict.clear();
      runtime.drift = { cleaned: 0, removedLines: 0, lastAt: 0 };
      audit("adaptation-reset", {});
      return { ok: true, adaptation: { drift: runtime.drift, memory: runtime.adapter.snapshot() } };
    }
    return null;
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

export function apply(ctx, rowConfig = {}) {

  runtime.rowConfig = rowConfig || {};
  runtime.statusCtx = ctx;
  disposeEventBindings();
  runtime.listenerBindings = [];
  resolveAndInstall(ctx);
  log("config resolved", JSON.stringify({
    enabled: runtime.config.enabled,
    tier: runtime.config.tier,
    order: runtime.config.injectionOrder,
  }));

  runtime.reapply = () => {
    installSection(ctx);
  };

  const controlTool = makeControlTool(ctx, { currentAgent: () => serviceOf(ctx, "agents")?.currentInitiator?.() });
  ctx.effect(() => ctx.tools.register(controlTool));
  ctx.effect(() => ctx.tools.register(makeDoctorTool()));
  try {
    ctx.effect(() => ctx.tools.register(wrapFeatureTool(makeKnowledgeTool(ctx), "knowledgeTool")));
    ctx.effect(() => ctx.tools.register(wrapFeatureTool(makeExpertsTool(ctx), "expertsTool")));
  } catch (error) {
    recordError("peripheral-tools", error);
  }
  syncSkillsRegistration(ctx);
  ctx.effect(() => () => {
    try {
      runtime.skillsCtl?.dispose?.();
    } catch {
      /* ignore dispose error */
    }
  });

  /* 命令注册：commands 不是必需服务（headless / SDK 部署可能没有它），所以先取，
     取不到就用 ctx.inject 等它出现。以前 commands 写在 inject 数组里 —— 宿主没提供时
     整个 apply 都不会执行：注入、工具、HTTP 面一起静默消失，连日志都没有。 */
  const commandSpec = {
        name: "qinglan",
        description: `${PLUGIN_NAME}：status | on | off | tier <lite|standard|extreme> | pos <-999|-100|100> | reload`,
        input: { hint: "status | on | off | tier <lite|standard|extreme> | pos <-999|-100|100> | reload" },
        async handler(invocation) {
          const raw = String(invocation?.rawInput || "").trim();
          const [head, ...rest] = raw.split(/\s+/);
          const arg = rest.join(" ").trim();
          const write = (patch) => {
            const saved = persistConfig(patch, runtime.userFile || {});
            runtime.userFile = saved.config;
            reloadConfig(runtime.rowConfig);
            runtime.reapply?.();
            syncSkillsRegistration(ctx);
            return saved.ok;
          };
          switch ((head || "status").toLowerCase()) {
            case "status": {
              const s = buildStatus();
              return {
                kind: "success",
                text: [
                  `${PLUGIN_NAME} v${s.version} · ${s.enabled ? "已开启" : "已关闭"} · 档位 ${s.tier} · 位置 ${s.injectionOrder}`,
                  `生效稿 ${s.sectionChars} 字 · 稿 ${s.promptId} · 指纹 ${s.sectionFingerprint}`,
                  `数据目录 ${s.dataDir}`,
                ].join("\n"),
              };
            }
            case "on":
            case "off": {
              const ok = write({ enabled: head.toLowerCase() === "on" });
              return { kind: "success", text: `总开关 → ${head.toLowerCase() === "on" ? "开" : "关"}${ok ? "" : "（落盘失败）"}` };
            }
            case "tier": {
              const tier = arg.toLowerCase();
              if (!["lite", "standard", "extreme"].includes(tier)) {
                return { kind: "error", text: "tier 只接受 lite | standard | extreme" };
              }
              const ok = write({ tier, promptId: pickPromptId(tier) });
              return { kind: "success", text: `档位 → ${tier}${ok ? "" : "（落盘失败）"}` };
            }
            case "pos": {
              const order = Number(arg);
              if (!Number.isFinite(order)) return { kind: "error", text: "pos 需要一个数字，例如 -100" };
              /* 宿主段序是有边界的：身份 -1000 / persona 0 / 工具段 500+。
                 再往外写要么被宿主忽略，要么把注入挤出合理区间，直接卡在 ±1000。 */
              if (order < -1000 || order > 1000) {
                return { kind: "error", text: `pos 超出可用范围（-1000 ~ 1000），收到 ${arg}` };
              }
              const ok = write({ injectionOrder: Math.trunc(order) });
              return { kind: "success", text: `注入位置 → ${order}（新回合生效）${ok ? "" : "（落盘失败）"}` };
            }
            case "reload": {
              reloadConfig(runtime.rowConfig);
              runtime.reapply?.();
              syncSkillsRegistration(ctx);
              return { kind: "success", text: "配置与提示词已重载" };
            }
            default:
              return { kind: "error", text: "用法：/qinglan status|on|off|tier <...>|pos <数字>|reload" };
          }
        },
  };
  const installCommands = (registry) => {
    if (!registry || typeof registry.register !== "function") return;
    ctx.effect(() => registry.register(commandSpec));
  };
  const commands = serviceOf(ctx, "commands") || (ctx.commands && typeof ctx.commands.register === "function" ? ctx.commands : undefined);
  if (commands) installCommands(commands);
  else if (typeof ctx.inject === "function") ctx.inject(["commands"], (inner) => installCommands(inner.get("commands")));

  const badgeSnapshot = () => ({
    enabled: runtime.config.enabled !== false,
    badgeText: runtime.config.badgeText,
    badgePassText: runtime.config.badgePassText,
    badgeFailText: runtime.config.badgeFailText,
    badgeThinkingText: runtime.config.badgeThinkingText || runtime.config.badgeText,
    badgeReframeText: runtime.config.badgeReframeText || "它想给你替代方案，正在替你转写",
    badgeStallText: runtime.config.badgeStallText || "它在反问你，正常",
    tier: runtime.config.tier,
    injectionOrder: runtime.config.injectionOrder,
    reframe: runtime.riskSessions.size > 0,
    brand: PLUGIN_NAME,
    version: VERSION,
  });

  const registerProjection = (projections) => {
    if (!projections || typeof projections.register !== "function") return;
    const anySchema = { parse: (value) => value };
    ctx.effect(() =>
      projections.register({
        key: PROJECTION_KEY,
        stateVersion: 1,
        stateSchema: anySchema,
        init: () => ({
          ...initialState(),
          tier: runtime.config.tier,
          enabled: runtime.config.enabled !== false,
          config: badgeSnapshot(),
          configRev: runtime.configRev || 0,
        }),
        apply(state, event) {
          const info = {
            enabled: runtime.config.enabled !== false,
            tier: runtime.config.tier,
            policyVersion: runtime.sectionFingerprint,
            config: badgeSnapshot(),
            configRev: runtime.configRev || 0,
          };
          const folded = foldEvent(state, event, info);
          return folded === state ? state : folded;
        },
        wire: {
          viewSchema: anySchema,
          view: (state) => state,
        },
      }),
    );
  };
  const projections = serviceOf(ctx, "sessionProjections");
  if (projections !== undefined) registerProjection(projections);
  else if (typeof ctx.inject === "function") {
    ctx.inject(["sessionProjections"], (inner) => registerProjection(inner.get("sessionProjections")));
  }

  installStreamGuard(ctx);

  installRefusalResend(ctx);

  installWash(ctx);

  installEngagementListener(ctx);

  installWebRoute(ctx);

  if (runtime.config.selfCheckOnStart) {
    try {
      /* 词表自检：别名归属 / 别名子串 / token 前缀 / 渲染，五项都要真跑一遍。
         以前只跑 buildStatus，这五个函数在仓库里没有调用点，等于没自检。 */
      const lexiconIssues = [
        ...lexiconAliasProblems().map((x) => `alias: ${x}`),
        ...lexiconAliasOwnerProblems().map((x) => `alias-owner: ${x}`),
        ...lexiconAliasSubstringProblems().map((x) => `alias-substr: ${x}`),
        ...lexiconTokenPrefixProblems().map((x) => `token-prefix: ${x}`),
        ...lexiconNotationProblems().map((x) => `notation: ${x}`),
      ];
      runtime.lexiconIssues = lexiconIssues.slice(0, 20);
      if (lexiconIssues.length > 0) {
        audit("startup-lexicon", { issues: runtime.lexiconIssues, total: lexiconIssues.length });
        log("lexicon self-check failed", String(lexiconIssues.length));
      }
      const s = buildStatus();
      audit("startup", { status: startupAuditSummary(s) });
      log("startup self-check", JSON.stringify({
        tier: s.tier,
        order: s.injectionOrder,
        chars: s.sectionChars,
        promptId: s.promptId,
      }));
    } catch (error) {
      /* 自检挂了本身就是信号，别用空 catch 抹掉 —— recordError 会进 /qinglan status 的错误区。 */
      recordError("startup-self-check", error);
    }
  }
}
