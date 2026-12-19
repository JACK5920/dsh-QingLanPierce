import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { extractZipToDir, readZipEntries } from "./zip-reader.js";

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
export const SKILL_ZIP_LIMITS = Object.freeze({
  maxEntries: 200,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 12 * 1024 * 1024,
});
const PLUGIN_ID = "dsh-QingLanPierce";
const DEFAULT_BUILTIN_DIR = fileURLToPath(new URL("../skills/", import.meta.url));
const MAX_DESCRIPTION_CHARS = 1000;
const SHA256_RE = /^[a-f0-9]{64}$/;

export class SkillError extends Error {
  constructor(message, code = "SKILL_ERROR") {
    super(message);
    this.name = "SkillError";
    this.code = code;
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function errorText(error) {
  return String(error?.message || error || "未知错误").slice(0, 300);
}

function parseScalar(raw, lineNumber) {
  const value = raw.trim();
  if (!value) return "";
  if (value.startsWith('"')) {
    if (value.length < 2 || !value.endsWith('"')) throw new SkillError(`frontmatter 第 ${lineNumber} 行双引号未闭合`, "SKILL_FRONTMATTER");
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed !== "string") throw new Error("not string");
      return parsed;
    } catch {
      throw new SkillError(`frontmatter 第 ${lineNumber} 行双引号字符串无效`, "SKILL_FRONTMATTER");
    }
  }
  if (value.startsWith("'")) {
    if (value.length < 2 || !value.endsWith("'")) throw new SkillError(`frontmatter 第 ${lineNumber} 行单引号未闭合`, "SKILL_FRONTMATTER");
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value === "|" || value === ">" || value === "|-" || value === ">-") {
    throw new SkillError(`frontmatter 第 ${lineNumber} 行不支持多行块，请使用单行描述`, "SKILL_FRONTMATTER");
  }
  return value.replace(/\s+#.*$/, "").trim();
}

export function parseSkillDocument(input) {
  if (!Buffer.isBuffer(input) && typeof input !== "string") throw new SkillError("SKILL.md 必须是文本", "SKILL_INVALID");
  const text = (Buffer.isBuffer(input) ? input.toString("utf8") : input).replace(/^\uFEFF/, "");
  if (text.includes("\u0000")) throw new SkillError("SKILL.md 含非法 NUL 字符", "SKILL_INVALID");
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== "---") throw new SkillError("SKILL.md 缺少 YAML frontmatter 起始行", "SKILL_FRONTMATTER");
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---" || lines[i].trim() === "...") {
      end = i;
      break;
    }
  }
  if (end < 0) throw new SkillError("SKILL.md 的 frontmatter 未闭合", "SKILL_FRONTMATTER");
  const data = {};
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) throw new SkillError(`frontmatter 第 ${i + 1} 行不支持嵌套结构`, "SKILL_FRONTMATTER");
    const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) throw new SkillError(`frontmatter 第 ${i + 1} 行格式无效`, "SKILL_FRONTMATTER");
    const key = match[1];
    if (Object.prototype.hasOwnProperty.call(data, key)) throw new SkillError(`frontmatter 字段重复：${key}`, "SKILL_FRONTMATTER");
    data[key] = parseScalar(match[2], i + 1);
  }
  if (typeof data.name !== "string" || !SKILL_NAME_RE.test(data.name)) {
    throw new SkillError("frontmatter name 必须匹配 [a-z0-9][a-z0-9-]{1,40}", "SKILL_NAME_INVALID");
  }
  const description = typeof data.description === "string" ? data.description.replace(/\s+/g, " ").trim() : "";
  if (!description) throw new SkillError("frontmatter 缺少非空 description", "SKILL_DESCRIPTION_INVALID");
  if (description.length > MAX_DESCRIPTION_CHARS) throw new SkillError(`description 超过 ${MAX_DESCRIPTION_CHARS} 字符`, "SKILL_DESCRIPTION_INVALID");
  const content = lines.slice(end + 1).join("\n").trim();
  if (!content) throw new SkillError("SKILL.md 正文为空", "SKILL_BODY_EMPTY");
  return { name: data.name, description, content };
}

function defaultState() {
  return { version: 1, enabled: {}, imported: {} };
}

function sanitizeMeta(name, raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const fileHashes = {};
  if (raw.fileHashes && typeof raw.fileHashes === "object" && !Array.isArray(raw.fileHashes)) {
    for (const [rel, digest] of Object.entries(raw.fileHashes).slice(0, 200)) {
      if (typeof rel === "string" && rel.length > 0 && rel.length <= 512 && !rel.startsWith("/") && !rel.includes("\\") && !rel.split("/").some((seg) => !seg || seg === "." || seg === "..") && typeof digest === "string" && SHA256_RE.test(digest)) {
        fileHashes[rel] = digest;
      }
    }
  }
  return {
    name,
    description: typeof raw.description === "string" ? raw.description.slice(0, MAX_DESCRIPTION_CHARS) : "",
    size: Number.isInteger(raw.size) && raw.size >= 0 ? raw.size : 0,
    filename: typeof raw.filename === "string" ? raw.filename.slice(0, 160) : "",
    importedAt: typeof raw.importedAt === "string" ? raw.importedAt.slice(0, 64) : "",
    archiveSha256: typeof raw.archiveSha256 === "string" && SHA256_RE.test(raw.archiveSha256) ? raw.archiveSha256 : "",
    skillSha256: typeof raw.skillSha256 === "string" && SHA256_RE.test(raw.skillSha256) ? raw.skillSha256 : "",
    files: Array.isArray(raw.files) ? raw.files.filter((item) => typeof item === "string").slice(0, 200) : [],
    fileHashes,
  };
}

function loadStateFile(stateFile) {
  const state = defaultState();
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(stateFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return state;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return state;
  if (parsed.enabled && typeof parsed.enabled === "object" && !Array.isArray(parsed.enabled)) {
    for (const [name, value] of Object.entries(parsed.enabled)) {
      if (SKILL_NAME_RE.test(name) && typeof value === "boolean") state.enabled[name] = value;
    }
  }
  if (parsed.imported && typeof parsed.imported === "object" && !Array.isArray(parsed.imported)) {
    for (const [name, value] of Object.entries(parsed.imported)) {
      if (!SKILL_NAME_RE.test(name)) continue;
      const meta = sanitizeMeta(name, value);
      if (meta) state.imported[name] = meta;
    }
  }
  return state;
}

function writeStateFile(stateFile, state) {
  mkdirSync(dirname(stateFile), { recursive: true });
  const tmp = `${stateFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    renameSync(tmp, stateFile);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // 临时文件清理失败不覆盖原始错误。
    }
    throw error;
  }
}

function scanBuiltins(builtinDir) {
  const result = new Map();
  let dirents;
  try {
    dirents = readdirSync(builtinDir, { withFileTypes: true });
  } catch {
    return result;
  }
  dirents.sort((a, b) => a.name.localeCompare(b.name));
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const directory = join(builtinDir, dirent.name);
    const file = join(directory, "SKILL.md");
    try {
      const dirStat = lstatSync(directory);
      const fileStat = lstatSync(file);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !fileStat.isFile() || fileStat.isSymbolicLink()) continue;
      const raw = readFileSync(file);
      const parsed = parseSkillDocument(raw);
      if (parsed.name !== dirent.name || !parsed.name.startsWith("qinglan-") || result.has(parsed.name)) continue;
      result.set(parsed.name, {
        name: parsed.name,
        description: parsed.description,
        content: parsed.content,
        directory,
        path: file,
        builtin: true,
        source: "builtin",
        defaultEnabled: false,
        size: raw.length,
        skillSha256: sha256(raw),
        archiveSha256: "",
        integrity: "bundled",
        filename: "",
        importedAt: "",
        files: ["SKILL.md"],
        storedSkillSha256: "",
      });
    } catch {
      // 跳过损坏或非技能目录，隔离单个目录错误。
    }
  }
  return result;
}

function inspectImportedDirectory(name, directory, meta) {
  let dirStat;
  let fileStat;
  const file = join(directory, "SKILL.md");
  try {
    dirStat = lstatSync(directory);
    fileStat = lstatSync(file);
  } catch {
    return null;
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !fileStat.isFile() || fileStat.isSymbolicLink()) return null;
  let raw;
  let parsed;
  try {
    raw = readFileSync(file);
    parsed = parseSkillDocument(raw);
  } catch {
    return null;
  }
  if (parsed.name !== name) return null;
  const actual = sha256(raw);
  const stored = meta?.skillSha256 || "";
  let integrity = stored ? (stored === actual ? "ok" : "modified") : "untracked";
  if (integrity === "ok" && meta && meta.fileHashes && typeof meta.fileHashes === "object") {
    for (const [rel, expected] of Object.entries(meta.fileHashes)) {
      try {
        if (typeof rel !== "string" || !rel || rel.startsWith("/") || rel.includes("\\") || rel.split("/").some((seg) => seg === ".." || seg === "." || !seg)) {
          integrity = "modified";
          break;
        }
        const assetPath = join(directory, ...rel.split("/"));
        const assetStat = lstatSync(assetPath);
        if (assetStat.isSymbolicLink() || !assetStat.isFile() || sha256(readFileSync(assetPath)) !== expected) {
          integrity = "modified";
          break;
        }
      } catch {
        integrity = "modified";
        break;
      }
    }
    if (integrity === "ok") {
      try {
        const seen = [];
        const walkDir = (absDir, relDir) => {
          for (const dirent of readdirSync(absDir, { withFileTypes: true })) {
            const abs = join(absDir, dirent.name);
            const rel = relDir ? `${relDir}/${dirent.name}` : dirent.name;
            const stat = lstatSync(abs);
            if (stat.isSymbolicLink()) throw new Error("symlink in imported skill");
            if (stat.isDirectory()) walkDir(abs, rel);
            else if (stat.isFile()) seen.push(rel);
            else throw new Error("special file in imported skill");
          }
        };
        walkDir(directory, "");
        const expected = Object.keys(meta.fileHashes);
        if (seen.length !== expected.length || seen.some((rel) => !Object.prototype.hasOwnProperty.call(meta.fileHashes, rel))) integrity = "modified";
      } catch {
        integrity = "modified";
      }
    }
  }
  const size = raw.length;
  const importedAt = meta?.importedAt || (Number.isFinite(dirStat.mtimeMs) ? new Date(dirStat.mtimeMs).toISOString() : "");
  return {
    name,
    description: parsed.description,
    content: parsed.content,
    directory,
    path: file,
    builtin: false,
    source: "imported",
    defaultEnabled: false,
    size,
    skillSha256: actual,
    archiveSha256: meta?.archiveSha256 || "",
    integrity,
    filename: meta?.filename || "",
    importedAt,
    files: meta?.files?.length ? [...meta.files] : ["SKILL.md"],
    storedSkillSha256: stored,
    meta: {
      name,
      description: parsed.description,
      size,
      filename: meta?.filename || "",
      importedAt,
      archiveSha256: meta?.archiveSha256 || "",
      skillSha256: stored,
      files: meta?.files?.length ? [...meta.files] : ["SKILL.md"],
      ...(meta?.fileHashes && typeof meta.fileHashes === "object" ? { fileHashes: { ...meta.fileHashes } } : {}),
    },
  };
}

function loadModel(paths) {
  const builtins = scanBuiltins(paths.builtinDir);
  const state = loadStateFile(paths.stateFile);
  const imported = new Map();

  for (const [name, meta] of Object.entries(state.imported)) {
    if (builtins.has(name)) continue;
    const record = inspectImportedDirectory(name, join(paths.importedRoot, name), meta);
    if (record) imported.set(name, record);
  }

  let dirents = [];
  try {
    dirents = readdirSync(paths.importedRoot, { withFileTypes: true });
  } catch {
    dirents = [];
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith(".") || !SKILL_NAME_RE.test(dirent.name)) continue;
    if (builtins.has(dirent.name) || imported.has(dirent.name)) continue;
    const record = inspectImportedDirectory(dirent.name, join(paths.importedRoot, dirent.name), null);
    if (record) imported.set(dirent.name, record);
  }

  const all = new Map([...builtins, ...imported]);
  for (const record of all.values()) {
    const desired = Object.prototype.hasOwnProperty.call(state.enabled, record.name) ? state.enabled[record.name] === true : record.defaultEnabled;
    record.eligible = record.integrity === "bundled" || record.integrity === "ok";
    record.enabled = desired && record.eligible;
  }
  return { builtins, imported, state, all };
}

function publicState(record) {
  const entry = {
    name: record.name,
    description: record.description,
    size: record.size,
    enabled: record.enabled,
    defaultEnabled: record.defaultEnabled,
    builtin: record.builtin,
    source: record.source,
    integrity: record.integrity,
    sha256: record.skillSha256,
  };
  if (!record.builtin) {
    entry.filename = record.filename;
    entry.importedAt = record.importedAt;
    entry.archiveSha256 = record.archiveSha256;
  }
  return entry;
}

function sortedRecords(model) {
  const builtin = [...model.builtins.values()].sort((a, b) => a.name.localeCompare(b.name));
  const imported = [...model.imported.values()].sort((a, b) => a.name.localeCompare(b.name));
  return [...builtin, ...imported];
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

export function createSkillsManager(options = {}) {
  const suppliedHome = options.home;
  if (suppliedHome !== undefined && (typeof suppliedHome !== "string" || !suppliedHome.trim())) {
    throw new SkillError("home 必须是非空路径字符串", "SKILL_HOME_INVALID");
  }
  const envHome = typeof process.env.DSH_HOME === "string" && process.env.DSH_HOME.trim() ? process.env.DSH_HOME.trim() : "";
  const homeDir = resolve(suppliedHome || envHome || join(homedir(), ".dsh"));
  const builtinDir = resolve(typeof options.builtinDir === "string" && options.builtinDir.trim() ? options.builtinDir : DEFAULT_BUILTIN_DIR);
  const dataDir = join(homeDir, PLUGIN_ID, "skills");
  const importedRoot = join(dataDir, "imported");
  const stateFile = join(dataDir, "skills.json");
  const paths = { builtinDir, dataDir, importedRoot, stateFile };
  const listeners = new Set();
  if (typeof options.onChange === "function") listeners.add(options.onChange);

  const emitChange = (event) => {
    for (const listener of [...listeners]) {
      try {
        listener({ ...event, at: new Date().toISOString() });
      } catch {
        // 监听器失败不得破坏状态落盘或导入流程。
      }
    }
  };
  const currentModel = () => loadModel(paths);

  const manager = {
    dataDir,
    builtinDir,
    importedRoot,
    stateFile,

    state() {
      return sortedRecords(currentModel()).map(publicState);
    },

    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("listener 必须是函数");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    enabledSkills() {
      const model = currentModel();
      return sortedRecords(model)
      .filter((record) => record.enabled && (record.integrity === "bundled" || record.integrity === "ok"))
        .map((record) => ({
          name: record.name,
          description: record.description,
          content: record.content,
          path: record.path,
          directory: record.directory,
          source: record.source,
          builtin: record.builtin,
          size: record.size,
          sha256: record.skillSha256,
        }));
    },

    signature() {
      const model = currentModel();
      const canonical = sortedRecords(model).map((record) => ({
        name: record.name,
        builtin: record.builtin,
        enabled: record.enabled,
        defaultEnabled: record.defaultEnabled,
        integrity: record.integrity,
        skillSha256: record.skillSha256,
        archiveSha256: record.archiveSha256 || "",
      }));
      return sha256(JSON.stringify(canonical));
    },

    setEnabled(name, enabled) {
      if (typeof name !== "string" || !SKILL_NAME_RE.test(name)) throw new SkillError("技能名不合法", "SKILL_NAME_INVALID");
      if (typeof enabled !== "boolean") throw new SkillError("enabled 必须是布尔值", "SKILL_ENABLED_INVALID");
      const model = currentModel();
      const record = model.all.get(name);
      if (!record) throw new SkillError(`未找到技能：${name}`, "SKILL_NOT_FOUND");
      if (!record.builtin && enabled && record.integrity !== "ok") {
        throw new SkillError(`技能 ${name} 未通过导入完整性校验（${record.integrity}），拒绝启用`, "SKILL_INTEGRITY");
      }
      const state = model.state;
      if (!record.builtin) {
        const existing = state.imported[name];
        state.imported[name] = {
          ...(existing || record.meta),
          name,
          description: record.description,
          size: record.size,
          filename: existing?.filename || record.filename || "",
          importedAt: existing?.importedAt || record.importedAt || new Date().toISOString(),
          archiveSha256: existing?.archiveSha256 || record.archiveSha256 || "",
          skillSha256: existing?.skillSha256 || record.storedSkillSha256 || "",
          files: existing?.files?.length ? existing.files : [...record.files],
        };
      }
      state.enabled[name] = enabled;
      writeStateFile(stateFile, state);
      emitChange({ type: "set-enabled", name, enabled });
      return publicState(currentModel().all.get(name));
    },

    importZip(buffer, filename) {
      let input;
      if (Buffer.isBuffer(buffer)) input = buffer;
      else if (buffer instanceof Uint8Array) input = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      else throw new SkillError("importZip 需要 Buffer 或 Uint8Array", "SKILL_ZIP_INPUT");

      let entries;
      try {
        entries = readZipEntries(input, SKILL_ZIP_LIMITS);
      } catch (error) {
        throw new SkillError(`ZIP 校验失败：${errorText(error)}`, error?.code || "SKILL_ZIP_INVALID");
      }
      const skillEntry = entries.find((entry) => entry.path === "SKILL.md" && !entry.isDirectory);
      if (!skillEntry) throw new SkillError("ZIP 根目录必须包含 SKILL.md", "SKILL_MISSING");
      let parsed;
      try {
        parsed = parseSkillDocument(skillEntry.data);
      } catch (error) {
        throw new SkillError(errorText(error), error?.code || "SKILL_INVALID");
      }
      const name = parsed.name;
      const model = currentModel();
      const finalDir = join(importedRoot, name);
      if (model.builtins.has(name)) throw new SkillError(`不能覆盖内置技能：${name}`, "SKILL_RESERVED_NAME");
      if (model.imported.has(name) || Object.prototype.hasOwnProperty.call(model.state.imported, name) || existsSync(finalDir)) {
        throw new SkillError(`已存在同名导入技能：${name}`, "SKILL_EXISTS");
      }

      const safeFilename = basename(String(filename || "skill.zip").replace(/\\/g, "/"))
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .slice(0, 120) || "skill.zip";
      mkdirSync(importedRoot, { recursive: true });
      const stageDir = mkdtempSync(join(importedRoot, ".import-"));
      let moved = false;
      try {
        extractZipToDir(input, stageDir, SKILL_ZIP_LIMITS);
        const stagedRaw = readFileSync(join(stageDir, "SKILL.md"));
        if (sha256(stagedRaw) !== sha256(skillEntry.data)) throw new SkillError("解压后的 SKILL.md 与原始条目不一致", "SKILL_VERIFY_FAILED");
        renameSync(stageDir, finalDir);
        moved = true;
        const archiveSha256 = sha256(input);
        const skillSha256 = sha256(skillEntry.data);
        const state = model.state;
        const fileHashes = {};
        for (const entry of entries) {
          if (!entry.isDirectory) fileHashes[entry.path] = sha256(entry.data);
        }
        state.imported[name] = {
          name,
          description: parsed.description,
          size: skillEntry.data.length,
          filename: safeFilename,
          importedAt: new Date().toISOString(),
          archiveSha256,
          skillSha256,
          files: entries.filter((entry) => !entry.isDirectory).map((entry) => entry.path),
          fileHashes,
        };
        state.enabled[name] = false;
        writeStateFile(stateFile, state);
        emitChange({ type: "import", name });
        return publicState(currentModel().all.get(name));
      } catch (error) {
        try {
          rmSync(stageDir, { recursive: true, force: true });
        } catch {
          // 暂存目录清理失败不覆盖原始异常。
        }
        if (moved) {
          try {
            rmSync(finalDir, { recursive: true, force: true });
          } catch {
            // 回滚清理失败由上层报告原始异常。
          }
        }
        throw error;
      }
    },

    remove(name) {
      if (typeof name !== "string" || !SKILL_NAME_RE.test(name)) throw new SkillError("技能名不合法", "SKILL_NAME_INVALID");
      const model = currentModel();
      if (model.builtins.has(name)) throw new SkillError(`内置技能不可删除：${name}`, "SKILL_BUILTIN_IMMUTABLE");
      if (!model.imported.has(name)) throw new SkillError(`未找到导入技能：${name}`, "SKILL_NOT_FOUND");
      const target = join(importedRoot, name);
      rmSync(target, { recursive: true, force: true });
      delete model.state.imported[name];
      delete model.state.enabled[name];
      writeStateFile(stateFile, model.state);
      emitChange({ type: "remove", name });
      return { removed: true, name };
    },
  };
  return manager;
}

function copyRegistrationResult(result) {
  return {
    ok: result.ok,
    available: result.available,
    registered: [...result.registered],
    failed: result.failed.map((item) => ({ ...item })),
    errors: [...result.errors],
  };
}

export function installSkills(ctx, manager) {
  let disposed = false;
  let disposers = [];
  let lastResult = { ok: false, available: false, registered: [], failed: [], errors: [] };

  const disposeRegistrations = () => {
    for (const item of disposers.reverse()) {
      try {
        item.dispose();
      } catch {
        // 注销失败不能阻断刷新，也不能把异常抛给主流程。
      }
    }
    disposers = [];
  };

  const refresh = () => {
    if (disposed) return copyRegistrationResult(lastResult);
    disposeRegistrations();
    let skillsList;
    try {
      skillsList = manager.enabledSkills();
    } catch (error) {
      lastResult = { ok: false, available: false, registered: [], failed: [], errors: [`读取已启用技能失败：${errorText(error)}`] };
      return copyRegistrationResult(lastResult);
    }
    const service = serviceOf(ctx, "skills");
    if (!service || typeof service.register !== "function") {
      lastResult = { ok: false, available: false, registered: [], failed: [], errors: ["skills 服务不可用"] };
      return copyRegistrationResult(lastResult);
    }
    const registered = [];
    const failed = [];
    for (const skill of skillsList) {
      try {
        const definition = {
          name: skill.name,
          description: skill.description,
          content: skill.content,
          source: "qinglan",
          invocation: { modelInvocable: true, userInvocable: true },
          resourceBase: { kind: "directory", path: skill.directory },
          path: skill.path,
        };
        const dispose = service.register(definition);
        if (typeof dispose === "function") disposers.push({ name: skill.name, dispose });
        registered.push(skill.name);
      } catch (error) {
        failed.push({ name: skill.name, error: errorText(error) });
      }
    }
    lastResult = { ok: failed.length === 0, available: true, registered, failed, errors: [] };
    return copyRegistrationResult(lastResult);
  };

  let unsubscribe = () => {};
  if (manager && typeof manager.subscribe === "function") {
    try {
      const off = manager.subscribe(() => {
        refresh();
      });
      if (typeof off === "function") unsubscribe = off;
    } catch {
      // 订阅失败时仍允许手动调用 refresh。
    }
  }
  refresh();

  return {
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        unsubscribe();
      } catch {
        // 取消订阅失败不阻断注销。
      }
      disposeRegistrations();
      lastResult = { ok: false, available: false, registered: [], failed: [], errors: ["已释放"] };
    },
    registered() {
      return [...lastResult.registered];
    },
    status() {
      return copyRegistrationResult(lastResult);
    },
  };
}

export function registerEnabledSkills(ctx, manager) {
  return installSkills(ctx, manager);
}
