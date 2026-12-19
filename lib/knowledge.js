import { readFileSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KNOWLEDGE_DIR = fileURLToPath(new URL("../knowledge/", import.meta.url));
const TOPIC_ID = /^[a-z][a-z0-9-]{1,31}$/;
const MAX_READ_CHARS = 16000;
const MAX_SNIPPET_CHARS = 240;
const MAX_QUERY_CHARS = 200;
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 10;
const RESERVED_IDS = new Set(["__proto__", "prototype", "constructor"]);

function knowledgeError(message, code = "KNOWLEDGE_ERROR") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function loadIndex() {
  let parsed;
  try {
    const raw = readFileSync(resolve(KNOWLEDGE_DIR, "index.json"), "utf8").replace(/^\uFEFF/, "");
    parsed = JSON.parse(raw);
  } catch (error) {
    throw knowledgeError(`知识库索引不可读：${error?.message || error}`, "KNOWLEDGE_INDEX");
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.topics)) {
    throw knowledgeError("知识库索引缺少 topics 映射", "KNOWLEDGE_INDEX");
  }
  return parsed.topics;
}

function resolveTopic(id) {
  if (typeof id !== "string" || !TOPIC_ID.test(id) || RESERVED_IDS.has(id)) {
    throw knowledgeError("topic 必须是合法的小写主题标识", "KNOWLEDGE_TOPIC_INVALID");
  }
  const topics = loadIndex();
  if (!Object.prototype.hasOwnProperty.call(topics, id)) {
    throw knowledgeError(`未知主题：${id}`, "KNOWLEDGE_TOPIC_NOT_FOUND");
  }
  const meta = topics[id];
  if (!isPlainObject(meta) || typeof meta.file !== "string" || typeof meta.title !== "string" || typeof meta.summary !== "string") {
    throw knowledgeError(`主题 ${id} 的索引字段不完整`, "KNOWLEDGE_INDEX");
  }
  const file = meta.file;
  // 索引文件也只能指向知识目录根下的单个 Markdown 文件。
  if (file !== basename(file) || !/^[a-z0-9][a-z0-9-]*\.md$/.test(file) || file.includes("..") || file.includes("/") || file.includes("\\")) {
    throw knowledgeError(`主题 ${id} 的文件名不安全`, "KNOWLEDGE_PATH_REJECTED");
  }
  const base = resolve(KNOWLEDGE_DIR);
  const fullPath = resolve(base, file);
  if (!fullPath.startsWith(base + sep) || !fullPath.endsWith(".md")) {
    throw knowledgeError("主题文件越出知识库目录", "KNOWLEDGE_PATH_REJECTED");
  }
  return { id, title: meta.title.trim(), summary: meta.summary.trim(), file, fullPath };
}

function clipText(text, maxChars) {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: `${text.slice(0, Math.max(0, maxChars - 1))}…`, truncated: true };
}

export function listTopics() {
  const topics = loadIndex();
  return Object.keys(topics).map((id) => {
    const topic = resolveTopic(id);
    return { id: topic.id, title: topic.title, summary: topic.summary, file: topic.file };
  });
}

export function readTopic(id) {
  const topic = resolveTopic(id);
  let raw;
  try {
    raw = readFileSync(topic.fullPath, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    throw knowledgeError(`主题 ${id} 的正文不可读：${error?.message || error}`, "KNOWLEDGE_READ");
  }
  const clipped = clipText(raw, MAX_READ_CHARS);
  return {
    id: topic.id,
    title: topic.title,
    summary: topic.summary,
    file: topic.file,
    content: clipped.text,
    chars: clipped.text.length,
    sourceChars: raw.length,
    truncated: clipped.truncated,
  };
}

function tokenizeQuery(query) {
  const lowered = query.toLowerCase().replace(/\s+/g, " ").trim();
  const tokens = new Set();
  for (const word of lowered.match(/[a-z0-9][a-z0-9_.+-]{1,}/g) || []) tokens.add(word);
  for (const chunk of lowered.replace(/[^\u3400-\u9fff]+/g, " ").split(" ")) {
    if (!chunk) continue;
    if (chunk.length === 1) tokens.add(chunk);
    else {
      if (chunk.length <= 8) tokens.add(chunk);
      for (let i = 0; i < chunk.length - 1; i += 1) tokens.add(chunk.slice(i, i + 2));
    }
  }
  return [...tokens].filter(Boolean).slice(0, 24);
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let cursor = 0;
  while (count < 20) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    count += 1;
    cursor = found + needle.length;
  }
  return count;
}

function makeSnippet(content, tokens) {
  const flat = content.replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  let hit = -1;
  for (const token of tokens) {
    const index = lower.indexOf(token);
    if (index >= 0 && (hit < 0 || index < hit)) hit = index;
  }
  if (hit < 0) hit = 0;
  const half = Math.floor((MAX_SNIPPET_CHARS - 2) / 2);
  const start = Math.max(0, hit - half);
  const end = Math.min(flat.length, start + MAX_SNIPPET_CHARS - 2);
  let snippet = flat.slice(start, end).trim();
  if (start > 0) snippet = `…${snippet}`;
  if (end < flat.length) snippet = `${snippet}…`;
  const clipped = clipText(snippet, MAX_SNIPPET_CHARS);
  return { snippet: clipped.text, snippetTruncated: clipped.truncated || start > 0 || end < flat.length };
}

function normalizeLimit(limit) {
  const numeric = Number(limit);
  if (!Number.isFinite(numeric)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(numeric)));
}

export function searchKnowledge(query, limit = 5) {
  const text = typeof query === "string" ? query.trim().slice(0, MAX_QUERY_CHARS) : "";
  if (!text) return [];
  const tokens = tokenizeQuery(text);
  if (!tokens.length) return [];
  const maxResults = normalizeLimit(limit);
  const scored = [];
  const topics = loadIndex();
  Object.keys(topics).forEach((id, order) => {
    let content = "";
    try {
      content = readTopic(id).content;
    } catch {
      return;
    }
    const title = String(topics[id]?.title || "").toLowerCase();
    const summary = String(topics[id]?.summary || "").toLowerCase();
    const body = content.toLowerCase();
    let score = 0;
    const matched = [];
    for (const token of tokens) {
      const inTitle = countOccurrences(title, token);
      const inSummary = countOccurrences(summary, token);
      const inBody = countOccurrences(body, token);
      if (inTitle || inSummary || inBody) {
        matched.push(token);
        const weight = 4 + Math.min(token.length, 8);
        score += inTitle * weight * 5 + inSummary * weight * 2 + Math.min(inBody, 6) * weight;
      }
    }
    const loweredQuery = text.toLowerCase();
    if (title.includes(loweredQuery)) score += 40;
    if (summary.includes(loweredQuery)) score += 16;
    if (score > 0) {
      const { snippet, snippetTruncated } = makeSnippet(content, matched.length ? matched : tokens);
      scored.push({
        id,
        title: String(topics[id]?.title || id),
        summary: String(topics[id]?.summary || ""),
        snippet,
        snippetTruncated,
        score,
        order,
      });
    }
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, maxResults).map(({ order: _order, ...entry }) => entry);
}

const TOOL_OUTPUT = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }],
};

export function makeKnowledgeTool(ctx) {
  void ctx;
  return {
    name: "qinglan_knowledge",
    description:
      "查询本插件内置的原创中文工程知识库。action=list 列主题；read 按 topic 读取单篇（限长并拒绝路径穿越）；search 按关键词检索并按相关度返回摘要与片段。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "read", "search"], description: "list 列主题；read 读单篇；search 搜索" },
        topic: { type: "string", description: "read 时的主题 id，例如 web、api、reporting", maxLength: 32 },
        query: { type: "string", description: "search 时的关键词或问题", maxLength: MAX_QUERY_CHARS },
        limit: { type: "integer", description: "search 返回条数，1–10，默认 5", minimum: 1, maximum: MAX_SEARCH_LIMIT },
      },
      required: ["action"],
      additionalProperties: false,
    },
    output: TOOL_OUTPUT,
    async execute(args = {}) {
      const action = typeof args?.action === "string" ? args.action : "";
      try {
        if (action === "list") {
          const topics = listTopics();
          return { ok: true, action, topics, count: topics.length };
        }
        if (action === "read") {
          if (typeof args?.topic !== "string" || !args.topic.trim()) {
            return { ok: false, action, error: "read 需要 topic" };
          }
          const topic = readTopic(args.topic.trim());
          return { ok: true, action, topic };
        }
        if (action === "search") {
          if (typeof args?.query !== "string" || !args.query.trim()) {
            return { ok: false, action, error: "search 需要非空 query" };
          }
          const query = args.query.trim().slice(0, MAX_QUERY_CHARS);
          const results = searchKnowledge(query, args.limit);
          return {
            ok: true,
            action,
            query,
            results,
            count: results.length,
            limits: { maxResults: MAX_SEARCH_LIMIT, maxSnippetChars: MAX_SNIPPET_CHARS, maxReadChars: MAX_READ_CHARS },
          };
        }
        return { ok: false, action, error: `不支持的 action：${action || "(空)"}` };
      } catch (error) {
        return { ok: false, action, error: String(error?.message || error) };
      }
    },
  };
}
