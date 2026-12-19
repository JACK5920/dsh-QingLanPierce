import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROSTER_PATH = fileURLToPath(new URL("../specialists/roster.json", import.meta.url));
const DEFAULT_LIMIT = 5;
const MAX_DISPATCH = 3;
const MAX_TASK_CHARS = 4000;

const KEYWORDS = {
  "requirements-analyst": ["需求", "拆解", "验收", "用户故事", "优先级", "范围", "目标", "requirements", "scope", "acceptance", "prd"],
  "architecture-designer": ["架构", "模块", "接口设计", "代码结构", "技术选型", "重构", "architecture", "refactor", "module", "design"],
  "debug-specialist": ["调试", "报错", "异常", "崩溃", "复现", "根因", "排查", "bug", "debug", "error", "crash", "stack trace"],
  "reverse-reviewer": ["逆向", "二进制", "反编译", "汇编", "字节码", "脱壳", "样本分析", "reverse", "binary", "disassemble", "decompile", "elf", "macho"],
  "firmware-reviewer": ["固件", "镜像", "分区", "刷机", "引导", "校验和", "firmware", "flash", "u-boot", "ota"],
  "mobile-engineer": ["移动端", "手机", "安卓", "苹果", "真机", "android", "ios", "apk", "ipa", "adb", "机型"],
  "game-tool-architect": ["游戏", "玩法", "关卡", "存档", "帧率", "回放", "模拟", "公平性", "game", "unreal", "unity", "replay", "savegame"],
  "data-automator": ["数据", "抓取", "清洗", "自动化", "批处理", "爬虫", "报表", "采集", "去重", "etl", "csv"],
  "content-creator": ["内容创作", "文案", "故事", "小说", "剧本", "文章", "创作", "视频脚本", "标题", "正文", "叙事", "写一篇", "写个故事"],
  "continuity-editor": ["写作连续性", "连续性", "设定", "伏笔", "时间线", "人物", "章节衔接", "前文", "后文", "世界观", "人设", "continuity"],
  "fact-checker": ["事实", "核验", "查证", "来源", "引用", "辟谣", "真伪", "核实", "fact", "citation", "source", "fact check"],
  "security-auditor": ["安全", "审计", "防御", "威胁", "漏洞", "加固", "权限审查", "规范", "security", "audit", "vulnerability", "hardening", "threat", "owasp"],
  "evidence-archivist": ["证据", "留档", "归档", "离线", "测试规范", "哈希", "可追溯", "复核记录", "evidence", "archive", "sha256", "audit trail"],
  "quality-reviewer": ["质量", "复核", "验收检查", "评审", "返工", "把关", "成品", "自检", "quality", "review", "acceptance"],
  "inventory-auditor": ["清单", "盘点", "台账", "文件清单", "资产清单", "目录清单", "inventory", "checklist", "枚举"],
  "prompt-rule-reviewer": ["提示词", "规则审查", "规则", "条款", "系统提示", "指令冲突", "判据", "prompt", "rule", "规则审查"],
  "performance-engineer": ["性能", "延迟", "吞吐", "内存", "优化", "卡顿", "耗时", "基准", "performance", "qps", "p95", "profile", "benchmark"],
  "deployment-ops": ["部署", "运维", "上线", "发布", "灰度", "回滚", "服务器", "配置", "监控", "deploy", "docker", "kubernetes", "nginx", "ci/cd", "ops"],
  "user-docs-writer": ["用户文档", "文档", "使用说明", "指南", "教程", "手册", "帮助", "操作说明", "readme", "onboarding", "usage"],
  "format-editor": ["排版", "格式", "表格", "标题层级", "字体", "版式", "校对", "编号", "markdown", "formatting"],
  "subagent-coordinator": ["子代理", "协调", "分工", "派发", "多人", "并行", "协作", "团队", "任务拆分", "subagent", "coordinator", "dispatch"],
  "risk-rollback-planner": ["风险", "回退", "回滚", "应急预案", "不可逆", "影响面", "失效半径", "备份", "容错", "rollback", "risk", "failure"],
  "test-designer": ["测试", "用例", "单测", "集成测试", "回归", "断言", "覆盖", "边界值", "测试设计", "test", "unit test", "integration", "assert"],
  "longform-consistency": ["长文", "前后一致", "一致性", "连贯", "连贯性", "长文档", "续写", "衔接", "前后文", "longform", "consistency"],
  "final-integrator": ["整合", "汇总", "合并", "收尾", "最终交付", "总装", "交付整合", "integrate", "merge", "final"],
};

const FALLBACK_IDS = ["requirements-analyst", "architecture-designer", "quality-reviewer", "evidence-archivist", "test-designer"];

function readRoster() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(ROSTER_PATH, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`专家名册不可读：${error?.message || error}`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.roster)) {
    throw new Error("专家名册缺少 roster 数组");
  }
  if (parsed.roster.length > 25) throw new Error("专家名册超过 25 条上限");
  const seen = new Set();
  for (const expert of parsed.roster) {
    if (!expert || typeof expert.id !== "string" || !expert.id || seen.has(expert.id)) {
      throw new Error("专家名册存在缺失或重复的 id");
    }
    seen.add(expert.id);
    for (const field of ["name", "domain", "prompt", "stop"]) {
      if (typeof expert[field] !== "string" || !expert[field].trim()) throw new Error(`专家 ${expert.id} 缺少字段 ${field}`);
    }
    for (const field of ["playbook", "outputs"]) {
      if (!Array.isArray(expert[field]) || !expert[field].length || expert[field].some((item) => typeof item !== "string" || !item.trim())) {
        throw new Error(`专家 ${expert.id} 的 ${field} 必须是非空字符串数组`);
      }
    }
  }
  return parsed;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeLimit(limit, maximum = 25) {
  const value = Number(limit);
  if (!Number.isFinite(value)) return Math.min(DEFAULT_LIMIT, maximum);
  return Math.max(1, Math.min(maximum, Math.trunc(value)));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrences(haystack, keyword) {
  if (!keyword) return 0;
  if (/^[a-z0-9][a-z0-9 _./+#-]*$/i.test(keyword)) {
    const pattern = escapeRegExp(keyword).replace(/\\ /g, "\\s+");
    const matches = haystack.match(new RegExp(`(?:^|[^a-z0-9])${pattern}(?=$|[^a-z0-9])`, "gi"));
    return Math.min(3, matches ? matches.length : 0);
  }
  let count = 0;
  let cursor = 0;
  while (count < 3) {
    const found = haystack.indexOf(keyword, cursor);
    if (found < 0) break;
    count += 1;
    cursor = found + keyword.length;
  }
  return count;
}

export function listExperts() {
  return clone(readRoster().roster);
}

export function selectExperts(task, limit = 5) {
  const text = typeof task === "string" ? task.trim().slice(0, MAX_TASK_CHARS) : "";
  if (!text) return [];
  const roster = readRoster().roster;
  const maxResults = normalizeLimit(limit, roster.length);
  const lower = text.toLowerCase();
  const scored = [];
  roster.forEach((expert, order) => {
    let score = 0;
    const matched = [];
    for (const keyword of KEYWORDS[expert.id] || []) {
      const hits = countOccurrences(lower, keyword.toLowerCase());
      if (!hits) continue;
      matched.push(keyword);
      const weight = keyword.length >= 4 || /[\u3400-\u9fff]/.test(keyword) ? 4 : 3;
      score += hits * weight;
    }
    if (score > 0) scored.push({ expert, score, matched, order });
  });
  if (!scored.length) {
    const byId = new Map(roster.map((expert) => [expert.id, expert]));
    return FALLBACK_IDS.filter((id) => byId.has(id))
      .slice(0, maxResults)
      .map((id) => ({ ...clone(byId.get(id)), score: 0, matched: [], fallback: true }));
  }
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, maxResults).map(({ expert, score, matched }) => ({
    ...clone(expert),
    score,
    matched,
    fallback: false,
  }));
}

function clipText(text, maxChars) {
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function buildDispatchPlan(task, { limit = DEFAULT_LIMIT } = {}) {
  const rawTask = typeof task === "string" ? task.trim() : "";
  if (!rawTask) throw new Error("task 不能为空");
  const normalizedTask = rawTask.slice(0, MAX_TASK_CHARS);
  const selected = selectExperts(normalizedTask, limit);
  const taskBrief = clipText(normalizedTask.replace(/\s+/g, " "), 280);
  const assignments = selected.map((expert) => ({
    id: expert.id,
    name: expert.name,
    goal: `针对任务「${taskBrief}」承担「${expert.domain}」职责，交付可核验结果并标明未覆盖项。`,
    deliverable: expert.outputs[0],
    outputs: [...expert.outputs],
    stop: expert.stop,
  }));
  const merge = {
    format: "coverage-matrix",
    fields: ["id", "title", "status", "evidence", "fix", "verification", "owner"],
  };
  const instructions = [
    "每个被选中的专家只完成自己的 assignment，输出写入互不重叠的范围；围绕分配任务推进，不再次派发。",
    "所有结论附证据或来源定位；无直接证据的条目标为 suspected，未测试的范围标为 uncovered，证据充分后再标 verified。",
    "主代理收集全部结果后按 coverage-matrix 合并：同一问题去重，冲突并列证据再裁决，保留每个未决项与负责人。",
    "合并后的 findings 必须包含 id/title/status/evidence/fix/verification；status 仅允许 verified 或 suspected，owner 指向负责专家。",
    "交付前逐项核对原任务、验收标准与覆盖矩阵，无法验证的内容如实列明剩余风险。",
  ].join("\n");
  return {
    task: normalizedTask,
    selected,
    assignments,
    merge,
    instructions,
  };
}

function serviceOf(ctx, name) {
  try {
    if (!ctx) return undefined;
    if (typeof ctx.get === "function") {
      const found = ctx.get(name);
      if (found !== undefined && found !== null) return found;
    }
    return ctx[name];
  } catch {
    return undefined;
  }
}

function errorText(error) {
  return clipText(String(error?.message || error || "未知错误"), 300);
}

function summarizeDispatchResult(expert, value) {
  const base = { assignmentId: expert.id, roleName: expert.name, ok: true };
  if (typeof value === "string") return { ...base, summary: clipText(value, 300) };
  if (!value || typeof value !== "object") return { ...base, summary: "已受理" };
  const summary = {};
  for (const key of ["id", "childId", "name", "status", "accepted", "queued"]) {
    const field = value[key];
    if (typeof field === "string" || typeof field === "number" || typeof field === "boolean") summary[key] = field;
  }
  return { ...base, ...summary };
}

function buildExpertPrompt(plan, assignment) {
  const expert = listExperts().find((item) => item.id === assignment.id);
  const rule = expert?.prompt || `你是专家 ${assignment.name}，只完成分配目标并交付可核验结果。`;
  return [
    `你是专家「${assignment.name}」（${assignment.id}）。`,
    rule,
    "",
    `总任务：${plan.task}`,
    `你的目标：${assignment.goal}`,
    `主交付物：${assignment.deliverable}`,
    `输出清单：${assignment.outputs.join("、")}`,
    `停止条件：${assignment.stop}`,
    "",
    "纪律：只处理本分配范围，不调用派发工具、不再委派子代理，不修改其他专家的写入范围。结论附实际证据或标为 suspected；未覆盖项明确列出。",
  ].join("\n");
}

function detectAdapter(ctx, exec) {
  const subagents = serviceOf(ctx, "subagents");
  const agents = serviceOf(ctx, "agents");
  for (const [label, service] of [["subagents", subagents], ["agents", agents]]) {
    if (service && typeof service.dispatch === "function") return { kind: "dispatch", label, service };
  }
  for (const [label, service] of [["subagents", subagents], ["agents", agents]]) {
    if (service && typeof service.spawn === "function") return { kind: "spawn", label, service };
  }
  if (
    subagents &&
    typeof subagents.startActivation === "function" &&
    typeof subagents.getProvider === "function" &&
    exec?.agent
  ) {
    let provider;
    try {
      provider = subagents.getProvider("spawn") || subagents.getProvider("fork");
    } catch {
      provider = undefined;
    }
    if (provider && provider.name) return { kind: "activation", label: "subagents", service: subagents, provider };
  }
  return null;
}

async function dispatchExpertPlan(ctx, plan, { exec, maxChildren = MAX_DISPATCH } = {}) {
  const cap = Math.max(1, Math.min(MAX_DISPATCH, Number.isFinite(Number(maxChildren)) ? Math.trunc(Number(maxChildren)) : MAX_DISPATCH));
  const assignments = plan.assignments
    .slice(0, cap)
    .filter((item) => item.id !== "qinglan-experts" && item.id !== "qinglan_experts");
  const adapter = detectAdapter(ctx, exec);
  const baseDispatch = {
    attempted: false,
    adapter: adapter ? `${adapter.label}.${adapter.kind === "activation" ? "startActivation" : adapter.kind}` : "none",
    maxChildren: cap,
    recursive: false,
    fallback: true,
    started: 0,
    total: assignments.length,
    results: [],
    note: "",
  };
  if (!adapter) {
    baseDispatch.note = "未发现可用的派发服务或调用上下文，已降级为本地可执行的计划。";
    return { ok: true, action: "dispatch", ...plan, mode: "plan", dispatched: false, dispatch: baseDispatch };
  }
  baseDispatch.attempted = true;
  const results = await Promise.all(
    assignments.map(async (assignment) => {
      const prompt = buildExpertPrompt(plan, assignment);
      try {
        if (adapter.kind === "dispatch") {
          const options = { recursive: false, maxDepth: 0, allowRecursion: false, source: "qinglan_experts" };
          const payload = {
            role: { id: assignment.id, name: assignment.name },
            assignment: { ...assignment },
            task: plan.task,
            goal: assignment.goal,
            prompt,
            ...options,
          };
          const value = await adapter.service.dispatch(payload, options);
          return summarizeDispatchResult(assignment, value);
        }
        if (adapter.kind === "spawn") {
          const value = await adapter.service.spawn({
            name: `ql-${assignment.id}`.slice(0, 48),
            role: assignment.id,
            roleName: assignment.name,
            goal: assignment.goal,
            task: plan.task,
            prompt,
            maxDepth: 0,
            recursive: false,
            allowRecursion: false,
            source: "qinglan_experts",
          });
          return summarizeDispatchResult(assignment, value);
        }
        const handle = await adapter.service.startActivation({
          provider: adapter.provider.name,
          label: `青云专家 ${assignment.name}`,
          name: `ql-${assignment.id}`.slice(0, 48),
          prompt: [{ type: "text", text: prompt }],
          parent: exec.agent,
          maxDepth: 0,
          delivery: "parent",
          ...(exec.signal ? { signal: exec.signal } : {}),
        });
        try {
          handle?.result?.catch?.(() => {});
        } catch {
          // 结果通知失败由宿主处理，不影响本次派发回执。
        }
        return summarizeDispatchResult(assignment, {
          childId: handle?.childId,
          name: handle?.name,
          status: "started",
        });
      } catch (error) {
        return { assignmentId: assignment.id, roleName: assignment.name, ok: false, error: errorText(error) };
      }
    }),
  );
  const started = results.filter((item) => item.ok).length;
  baseDispatch.results = results;
  baseDispatch.started = started;
  baseDispatch.fallback = started === 0;
  if (started === 0) {
    const firstError = results.find((item) => !item.ok)?.error || "派发服务未返回结果";
    baseDispatch.note = `派发全部失败，已降级为本地可执行计划：${firstError}`;
    return { ok: true, action: "dispatch", ...plan, mode: "plan", dispatched: false, dispatch: baseDispatch };
  }
  const failed = results.length - started;
  baseDispatch.note = failed
    ? `已派发 ${started}/${results.length} 个专家，其余 ${failed} 个失败项保留在计划中由主代理接手。`
    : `已派发 ${started} 个专家；子任务不再递归派发，完成后按 merge 字段整合。`;
  return { ok: true, action: "dispatch", ...plan, mode: "dispatched", dispatched: true, dispatch: baseDispatch };
}

const TOOL_OUTPUT = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }],
};

export function makeExpertsTool(ctx) {
  return {
    name: "qinglan_experts",
    description:
      "青云专家编队：list 浏览 25 个领域专家；select 按任务关键词打分挑选；plan 生成分工与覆盖矩阵合并计划；dispatch 尝试派发至可用的 subagents/agents 服务，最多 3 个且不再递归，失败时自动降级返回计划。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "select", "plan", "dispatch"], description: "list 列名册；select 选专家；plan 出计划；dispatch 派发或降级为计划" },
        task: { type: "string", description: "待处理任务文本；select/plan/dispatch 必填", maxLength: MAX_TASK_CHARS },
        limit: { type: "integer", description: "最多选择的专家数，1–25，默认 5；dispatch 实际最多派发 3 个", minimum: 1, maximum: 25 },
      },
      required: ["action"],
      additionalProperties: false,
    },
    output: TOOL_OUTPUT,
    async execute(args = {}, exec = {}) {
      const action = typeof args?.action === "string" ? args.action : "";
      try {
        if (action === "list") {
          const roster = readRoster();
          return { ok: true, action, version: roster.version, rules: clone(roster.rules || []), experts: clone(roster.roster), count: roster.roster.length };
        }
        if (action === "select" || action === "plan" || action === "dispatch") {
          const task = typeof args?.task === "string" ? args.task.trim() : "";
          if (!task) return { ok: false, action, error: `${action} 需要非空 task` };
          const requestedLimit = normalizeLimit(args.limit, 25);
          if (action === "select") {
            const selected = selectExperts(task, requestedLimit);
            return { ok: true, action, task: task.slice(0, MAX_TASK_CHARS), selected, count: selected.length };
          }
          if (action === "plan") {
            return { ok: true, action, ...buildDispatchPlan(task, { limit: requestedLimit }) };
          }
          const plan = buildDispatchPlan(task, { limit: Math.min(requestedLimit, MAX_DISPATCH) });
          return await dispatchExpertPlan(ctx, plan, { exec });
        }
        return { ok: false, action, error: `不支持的 action：${action || "(空)"}` };
      } catch (error) {
        return { ok: false, action, error: errorText(error) };
      }
    },
  };
}
