/* QingLan 更新中心：手动检查 + 用户确认安装的基础设施。
   无后台定时器、无网络副作用、零外部依赖（Node >= 20）。
   所有联网函数只在被显式调用时才发请求，fetch 可注入。 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const inflateRawAsync = promisify(zlib.inflateRaw);

export const PLUGIN_NAME = 'dsh-QingLanPierce';
export const DEFAULT_REPO = 'QinglanSFR/dsh-QingLanPierce';
export const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_EXTRACT_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 4096;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120000;
const DEFAULT_MAX_REDIRECTS = 5;
const CHECKSUM_ASSET_NAMES = ['sha256sums.txt', 'sha256sums'];
const USER_AGENT = 'dsh-QingLanPierce-update-center';
const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'api.github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
]);

export class UpdateError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'UpdateError';
    this.code = code;
    if (details && typeof details === 'object') Object.assign(this, details);
  }
}

function fail(code, message, details) {
  return new UpdateError(code, message, details);
}

function errorResult(err, extra = {}) {
  if (err instanceof UpdateError) {
    const details = { ...err };
    delete details.name;
    delete details.code;
    delete details.message;
    return { ok: false, ...details, code: err.code, error: err.message, ...extra };
  }
  const message = err && typeof err.message === 'string' && err.message ? err.message : String(err);
  return { ok: false, code: 'unexpected-error', error: message, ...extra };
}

/* ------------------------------------------------------------------ */
/* SemVer                                                              */
/* ------------------------------------------------------------------ */

const NUMERIC_ID = /^(?:0|[1-9]\d*)$/;

export function parseSemver(value) {
  if (typeof value !== 'string') throw new TypeError(`无效的版本号：${String(value)}`);
  let text = value.trim();
  if (text.startsWith('v') || text.startsWith('V')) text = text.slice(1);
  if (!text) throw new TypeError(`无效的版本号：${value}`);
  const plus = text.indexOf('+');
  let build = '';
  if (plus >= 0) {
    build = text.slice(plus + 1);
    text = text.slice(0, plus);
    if (!build || !build.split('.').every((id) => /^[0-9A-Za-z-]+$/.test(id))) {
      throw new TypeError(`无效的版本号：${value}`);
    }
  }
  let prerelease = [];
  const dash = text.indexOf('-');
  if (dash >= 0) {
    const pre = text.slice(dash + 1);
    text = text.slice(0, dash);
    if (!pre) throw new TypeError(`无效的版本号：${value}`);
    prerelease = pre.split('.');
    for (const id of prerelease) {
      if (!/^[0-9A-Za-z-]+$/.test(id)) throw new TypeError(`无效的版本号：${value}`);
      if (/^\d+$/.test(id) && id.length > 1 && id.startsWith('0')) {
        throw new TypeError(`无效的版本号（预发布数字标识不能有前导零）：${value}`);
      }
    }
  }
  const core = text.split('.');
  if (core.length !== 3 || !core.every((part) => NUMERIC_ID.test(part))) {
    throw new TypeError(`无效的版本号：${value}`);
  }
  return {
    major: BigInt(core[0]),
    minor: BigInt(core[1]),
    patch: BigInt(core[2]),
    prerelease,
    build,
  };
}

export function normalizeVersion(value) {
  const text = String(value ?? '').trim();
  return text.startsWith('v') || text.startsWith('V') ? text.slice(1) : text;
}

/** 比较两个 SemVer 版本；a < b 返回 -1，相等返回 0，a > b 返回 1。构建元数据不参与比较。 */
export function compareSemver(a, b) {
  const left = typeof a === 'object' && a !== null ? a : parseSemver(a);
  const right = typeof b === 'object' && b !== null ? b : parseSemver(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] < right[key]) return -1;
    if (left[key] > right[key]) return 1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;
  const len = Math.min(lp.length, rp.length);
  for (let i = 0; i < len; i += 1) {
    const x = lp[i];
    const y = rp[i];
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const xv = BigInt(x);
      const yv = BigInt(y);
      return xv < yv ? -1 : xv > yv ? 1 : 0;
    }
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return lp.length === rp.length ? 0 : lp.length < rp.length ? -1 : 1;
}

/* ------------------------------------------------------------------ */
/* Release 与资产选择                                                   */
/* ------------------------------------------------------------------ */

function normalizeAsset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const url = typeof (raw.browser_download_url ?? raw.url ?? raw.downloadUrl) === 'string'
    ? String(raw.browser_download_url ?? raw.url ?? raw.downloadUrl).trim()
    : '';
  if (!name || !url) return null;
  const asset = { name, url };
  const size = Number(raw.size);
  if (Number.isFinite(size) && size >= 0) asset.size = size;
  if (typeof raw.digest === 'string' && raw.digest.trim()) asset.digest = raw.digest.trim();
  if (typeof raw.content_type === 'string') asset.contentType = raw.content_type;
  else if (typeof raw.contentType === 'string') asset.contentType = raw.contentType;
  return asset;
}

function normalizeRelease(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail('invalid-release', 'release 必须是对象');
  }
  const tag = normalizeVersion(raw.tag ?? raw.tag_name ?? raw.version ?? '');
  const assetsRaw = Array.isArray(raw.assets) ? raw.assets : [];
  const assets = assetsRaw.map(normalizeAsset).filter(Boolean);
  return {
    tag,
    name: typeof raw.name === 'string' ? raw.name : tag,
    publishedAt: raw.publishedAt ?? raw.published_at ?? null,
    notes: typeof raw.notes === 'string' ? raw.notes : (typeof raw.body === 'string' ? raw.body : ''),
    assets,
    ...(raw.html_url || raw.htmlUrl ? { htmlUrl: raw.html_url ?? raw.htmlUrl } : {}),
    ...(raw.prerelease !== undefined ? { prerelease: Boolean(raw.prerelease) } : {}),
    ...(raw.draft !== undefined ? { draft: Boolean(raw.draft) } : {}),
  };
}

/**
 * 选择要安装的发布资产。传入 assetName 时精确匹配该资产；否则优先
 * dsh-QingLanPierce-<version>.zip，其次 .tgz / .tar.gz，再退到同前缀的其他压缩包。
 * 找不到返回 null。
 */
export function pickReleaseAsset(release, assetName) {
  if (!release || typeof release !== 'object') return null;
  const assets = (Array.isArray(release.assets) ? release.assets : []).map(normalizeAsset).filter(Boolean);
  if (assetName !== undefined && assetName !== null) {
    const wanted = String(assetName);
    return assets.find((asset) => asset.name === wanted) ?? null;
  }
  if (assets.length === 0) return null;
  const rawTag = release.tag ?? release.tag_name ?? release.version ?? '';
  let version = '';
  try {
    version = normalizeVersion(rawTag);
    parseSemver(version);
  } catch {
    version = normalizeVersion(rawTag);
  }
  const exactZip = `dsh-QingLanPierce-${version}.zip`;
  const exactTgz = `dsh-QingLanPierce-${version}.tgz`;
  const exactTarGz = `dsh-QingLanPierce-${version}.tar.gz`;
  for (const wanted of [exactZip, exactTgz, exactTarGz]) {
    const hit = assets.find((asset) => asset.name === wanted);
    if (hit) return hit;
  }
  if (!version) return null;
  const prefixed = assets.filter((asset) => /^dsh-QingLanPierce-.+\.(?:zip|tgz|tar\.gz)$/i.test(asset.name));
  prefixed.sort((a, b) => {
    const rank = (name) => (name.toLowerCase().endsWith('.zip') ? 0 : name.toLowerCase().endsWith('.tgz') ? 1 : 2);
    return rank(a.name) - rank(b.name);
  });
  return prefixed[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* 超时与受限下载                                                       */
/* ------------------------------------------------------------------ */

function positiveInt(value, fallback, label) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw fail('invalid-option', `${label} 必须是正数`);
  return Math.floor(n);
}

function makeDeadline(timeoutMs, code) {
  const ms = positiveInt(timeoutMs, DEFAULT_TIMEOUT_MS, 'timeoutMs');
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer = null;
  let timedOut = false;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch { /* ignore */ }
      reject(fail(code, `请求超时（${ms} ms）`, { timeoutMs: ms }));
    }, ms);
  });
  return {
    ms,
    signal: controller.signal,
    expired,
    get timedOut() { return timedOut; },
    remaining() { return Math.max(0, ms - (Date.now() - startedAt)); },
    async guard(promise) {
      try {
        return await Promise.race([promise, expired]);
      } catch (err) {
        if (timedOut || controller.signal.aborted) {
          throw fail(code, `请求超时（${ms} ms）`, { timeoutMs: ms });
        }
        throw err;
      }
    },
    clear() { if (timer) clearTimeout(timer); timer = null; },
  };
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const v = headers.get(name);
    return v === undefined ? null : v;
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return null;
}

export function isAllowedGithubUrl(raw) {
  let url;
  try {
    url = raw instanceof URL ? raw : new URL(String(raw));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (ALLOWED_GITHUB_HOSTS.has(host)) return true;
  if (host.endsWith('.githubusercontent.com') && host.length > '.githubusercontent.com'.length) return true;
  return false;
}

function assertAllowedUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw fail('invalid-url', '下载地址不是合法的 URL');
  }
  if (url.protocol !== 'https:') {
    throw fail('insecure-protocol', '仅允许 HTTPS 下载地址');
  }
  if (url.username || url.password) {
    throw fail('invalid-url', '下载地址不允许携带用户名或密码');
  }
  if (url.port && url.port !== '443') {
    throw fail('host-not-allowed', `不允许的端口：${url.port}`);
  }
  if (!isAllowedGithubUrl(url)) {
    throw fail('host-not-allowed', `仅允许从 GitHub 域名下载：${url.hostname}`);
  }
  return url;
}

function normalizeFetchImpl(fetchImpl) {
  const impl = fetchImpl ?? globalThis.fetch;
  if (typeof impl !== 'function') {
    throw fail('fetch-unavailable', '当前环境没有可用的 fetch，请注入 fetchImpl');
  }
  return impl;
}

async function readResponseLimited(res, maxBytes, guard, what) {
  const declared = Number(headerValue(res?.headers, 'content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw fail('asset-too-large', `${what}超过大小上限（${declared} > ${maxBytes} 字节）`, { maxBytes, declaredBytes: declared });
  }
  const chunks = [];
  let total = 0;
  const pushChunk = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw fail('asset-too-large', `${what}超过大小上限（上限 ${maxBytes} 字节）`, { maxBytes, bytes: total });
    }
    chunks.push(buf);
  };
  const body = res?.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await guard(reader.read());
        if (done) break;
        if (value !== undefined) {
          if (value instanceof ArrayBuffer) pushChunk(new Uint8Array(value));
          else if (ArrayBuffer.isView(value)) pushChunk(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          else pushChunk(value);
        }
      }
    } catch (err) {
      // 不等待 cancel：底层流挂起时 await 会拖死超时/超限返回。
      try { Promise.resolve(reader.cancel(err)).catch(() => {}); } catch { /* ignore */ }
      throw err;
    }
  } else if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const iterator = body[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await guard(iterator.next());
        if (next.done) break;
        const chunk = next.value;
        if (chunk === undefined || chunk === null) continue;
        pushChunk(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
    } catch (err) {
      if (typeof body.destroy === 'function') {
        try { body.destroy(); } catch { /* ignore */ }
      }
      try { Promise.resolve(iterator.return?.()).catch(() => {}); } catch { /* ignore */ }
      throw err;
    }
  } else if (body instanceof Uint8Array) {
    pushChunk(Buffer.from(body));
  } else if (body instanceof ArrayBuffer) {
    pushChunk(Buffer.from(body));
  } else if (typeof res?.arrayBuffer === 'function') {
    const ab = await guard(res.arrayBuffer());
    pushChunk(Buffer.from(ab));
  } else if (typeof res?.text === 'function') {
    const text = await guard(res.text());
    pushChunk(Buffer.from(String(text), 'utf8'));
  } else {
    throw fail('download-failed', '响应没有可读取的正文');
  }
  return Buffer.concat(chunks, total);
}

/**
 * 下载发布资产。仅允许 HTTPS + GitHub 域名，手动跟随重定向并逐跳校验；
 * 流式读取并在超过 maxBytes 时立即中止。返回 {ok:true, buffer, bytes, sha256, finalUrl, tempFile?}。
 */
export async function downloadUpdate(options = {}) {
  let deadline = null;
  let tempFile = null;
  try {
    const {
      assetUrl,
      fetchImpl,
      maxBytes = DEFAULT_MAX_BYTES,
      tempDir,
      timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
      maxRedirects = DEFAULT_MAX_REDIRECTS,
      signal: callerSignal,
    } = options ?? {};
    const limit = positiveInt(maxBytes, DEFAULT_MAX_BYTES, 'maxBytes');
    const hops = positiveInt(maxRedirects, DEFAULT_MAX_REDIRECTS, 'maxRedirects');
    const impl = normalizeFetchImpl(fetchImpl);
    let current = assertAllowedUrl(assetUrl);
    deadline = makeDeadline(timeoutMs, 'download-timeout');
    const signals = [deadline.signal];
    if (callerSignal) signals.push(callerSignal);

    let response = null;
    for (let hop = 0; ; hop += 1) {
      const headers = { 'user-agent': USER_AGENT, accept: 'application/octet-stream' };
      const init = { method: 'GET', redirect: 'manual', headers };
      if (signals.length === 1) init.signal = signals[0];
      else if (typeof AbortSignal.any === 'function') init.signal = AbortSignal.any(signals);
      else init.signal = deadline.signal;
      let res;
      try {
        res = await deadline.guard(Promise.resolve(impl(current.href, init)));
      } catch (err) {
        if (err instanceof UpdateError) throw err;
        if (deadline.timedOut) throw fail('download-timeout', `下载超时（${deadline.ms} ms）`, { timeoutMs: deadline.ms });
        if (callerSignal?.aborted) throw fail('download-aborted', '下载已取消');
        throw fail('network-error', `下载请求失败：${err?.message || String(err)}`);
      }
      if (!res || typeof res !== 'object') throw fail('download-failed', '下载请求没有返回响应对象');
      const status = Number(res.status ?? 200);
      if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
        const location = headerValue(res.headers, 'location');
        if (!location) throw fail('bad-redirect', `HTTP ${status} 重定向缺少 Location`);
        if (hop >= hops) throw fail('too-many-redirects', `重定向次数超过上限（${hops}）`);
        let next;
        try {
          next = new URL(String(location), current);
        } catch {
          throw fail('bad-redirect', '重定向 Location 不是合法 URL');
        }
        current = assertAllowedUrl(next.href);
        try { if (typeof res.body?.cancel === 'function') Promise.resolve(res.body.cancel()).catch(() => {}); } catch { /* ignore */ }
        continue;
      }
      if (status < 200 || status >= 300) {
        try { if (typeof res.body?.cancel === 'function') Promise.resolve(res.body.cancel()).catch(() => {}); } catch { /* ignore */ }
        throw fail('http-error', `下载失败：HTTP ${status}`, { status });
      }
      response = res;
      break;
    }

    const buffer = await readResponseLimited(response, limit, (p) => deadline.guard(p), '资产');
    const sha256 = computeSha256(buffer);
    const result = {
      ok: true,
      buffer,
      bytes: buffer.length,
      sha256,
      finalUrl: current.href,
      maxBytes: limit,
    };
    if (tempDir !== undefined && tempDir !== null) {
      await fsp.mkdir(tempDir, { recursive: true });
      tempFile = path.join(tempDir, `download-${Date.now()}-${randomBytes(4).toString('hex')}.bin`);
      await fsp.writeFile(tempFile, buffer, { flag: 'wx' });
      result.tempFile = tempFile;
    }
    return result;
  } catch (err) {
    if (tempFile) {
      try { await fsp.rm(tempFile, { force: true }); } catch { /* ignore */ }
    }
    if (err instanceof UpdateError && ['http-error', 'network-error', 'download-failed', 'bad-redirect', 'too-many-redirects', 'asset-too-large', 'invalid-url', 'insecure-protocol', 'host-not-allowed', 'download-timeout', 'download-aborted', 'invalid-option', 'fetch-unavailable'].includes(err.code)) {
      return { ok: false, code: err.code, error: err.message, ...(err.status !== undefined ? { status: err.status } : {}), ...(err.maxBytes !== undefined ? { maxBytes: err.maxBytes } : {}) };
    }
    return errorResult(err);
  } finally {
    if (deadline) deadline.clear();
  }
}

/* ------------------------------------------------------------------ */
/* 校验和                                                              */
/* ------------------------------------------------------------------ */

export function computeSha256(buffer) {
  const data = typeof buffer === 'string'
    ? Buffer.from(buffer, 'utf8')
    : Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  return createHash('sha256').update(data).digest('hex');
}

function extractExpectedHash(expected) {
  let raw = expected;
  if (raw && typeof raw === 'object') raw = raw.sha256 ?? raw.digest ?? raw.hash ?? null;
  if (typeof raw !== 'string') return null;
  let text = raw.trim().toLowerCase();
  if (text.startsWith('sha256:')) text = text.slice('sha256:'.length).trim();
  return /^[a-f0-9]{64}$/.test(text) ? text : null;
}

/** 校验 buffer 的 SHA256 是否等于期望值；缺失或格式非法的期望值一律返回 false。 */
export function verifyDownload(buffer, expected) {
  const wanted = extractExpectedHash(expected);
  if (!wanted) return false;
  let actual;
  try {
    actual = computeSha256(buffer);
  } catch {
    return false;
  }
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(wanted, 'hex');
  return a.length === b.length && a.length === 32 && timingSafeEqual(a, b);
}

/** 从 SHA256SUMS 文本中解析指定文件名的 SHA256；找不到或存在冲突返回 null。 */
export function parseChecksums(text, filename) {
  if (typeof text !== 'string' || typeof filename !== 'string' || !filename) return null;
  const wanted = filename;
  const source = text.replace(/^\uFEFF/, '');
  let found = null;
  let conflict = false;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    let hash = null;
    let name = null;
    const bsd = /^SHA256\s*\((.+)\)\s*=\s*([A-Fa-f0-9]{64})\s*$/i.exec(line.trim());
    if (bsd) {
      name = bsd[1];
      hash = bsd[2].toLowerCase();
    } else {
      const gnu = /^([A-Fa-f0-9]{64})[ \t]+\*?(.+)$/.exec(line.trimStart());
      if (gnu) {
        hash = gnu[1].toLowerCase();
        name = gnu[2].trim();
      }
    }
    if (!hash || name === null) continue;
    if (name !== wanted) continue;
    if (found && found !== hash) {
      conflict = true;
      continue;
    }
    found = hash;
  }
  return conflict ? null : found;
}

/* ------------------------------------------------------------------ */
/* 手动检查更新                                                         */
/* ------------------------------------------------------------------ */

/**
 * 检查 GitHub Releases。返回 {ok, current, latest, hasUpdate, release, error?, code?}。
 * release = {tag, name, publishedAt, notes, assets:[{name,url,size?,digest?}]}。
 * 只有显式调用本函数才会联网。
 */
export async function checkForUpdate(options = {}) {
  const {
    fetchImpl,
    currentVersion,
    repo = DEFAULT_REPO,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options ?? {};
  const current = typeof currentVersion === 'string' ? currentVersion.trim() : '';
  const base = { ok: false, current, latest: null, hasUpdate: false, release: null };
  let deadline = null;
  try {
    if (!current) throw fail('invalid-current-version', '缺少当前版本号 currentVersion');
    try { parseSemver(current); } catch (err) { throw fail('invalid-current-version', err.message); }
    if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)
      || repo.split('/').some((part) => part === '.' || part === '..' || part.includes('..'))) {
      throw fail('invalid-repo', 'repo 必须形如 owner/name');
    }
    const impl = normalizeFetchImpl(fetchImpl);
    deadline = makeDeadline(timeoutMs, 'check-timeout');
    const url = `https://api.github.com/repos/${repo}/releases?per_page=30`;
    let res;
    try {
      res = await deadline.guard(Promise.resolve(impl(url, {
        method: 'GET',
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': USER_AGENT,
          'x-github-api-version': '2022-11-28',
        },
        signal: deadline.signal,
      })));
    } catch (err) {
      if (err instanceof UpdateError) throw err;
      if (deadline.timedOut) throw fail('check-timeout', `检查更新超时（${deadline.ms} ms）`, { timeoutMs: deadline.ms });
      throw fail('network-error', `检查更新失败：${err?.message || String(err)}`);
    }
    if (!res || typeof res !== 'object') throw fail('check-failed', 'GitHub API 没有返回响应对象');
    const status = Number(res.status ?? 200);
    if (status < 200 || status >= 300) {
      throw fail('github-http-error', `GitHub API 返回 HTTP ${status}`, { status });
    }
    let payload;
    if (typeof res.json === 'function') payload = await deadline.guard(res.json());
    else if (typeof res.text === 'function') payload = JSON.parse(await deadline.guard(res.text()));
    else throw fail('check-failed', 'GitHub API 响应无法解析为 JSON');
    if (!Array.isArray(payload)) throw fail('check-failed', 'GitHub Releases 响应格式异常（预期数组）');
    if (payload.length > 300) throw fail('check-failed', 'GitHub Releases 响应条目过多');
    let best = null;
    let bestParsed = null;
    for (const raw of payload) {
      if (!raw || typeof raw !== 'object' || raw.draft === true) continue;
      const tag = normalizeVersion(raw.tag_name ?? raw.tag ?? '');
      let parsed;
      try { parsed = parseSemver(tag); } catch { continue; }
      if (!best || compareSemver(parsed, bestParsed) > 0) {
        best = raw;
        bestParsed = parsed;
      }
    }
    if (!best) {
      return { ...base, ok: true, latest: null, hasUpdate: false, release: null };
    }
    const release = normalizeRelease(best);
    let hasUpdate = false;
    try { hasUpdate = compareSemver(release.tag, current) > 0; } catch { hasUpdate = false; }
    return {
      ok: true,
      current,
      latest: release.tag,
      hasUpdate,
      release,
    };
  } catch (err) {
    const result = errorResult(err, base);
    return result;
  } finally {
    if (deadline) deadline.clear();
  }
}

/* ------------------------------------------------------------------ */
/* 归档解压：只读 ZIP + tar.gz（零外部依赖）                             */
/* ------------------------------------------------------------------ */

function normalizeEntryName(name) {
  return String(name).replace(/\\/g, '/');
}

function safeEntryPath(root, rawName) {
  const name = normalizeEntryName(rawName);
  if (!name || name.includes('\0')) throw fail('unsafe-archive-path', '归档包含空文件名或非法字符');
  if (/[\u0000-\u001f\u007f<>:"|?*]/.test(name)) throw fail('unsafe-archive-path', `归档包含非法字符：${name}`);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw fail('unsafe-archive-path', `归档包含绝对路径：${name}`);
  }
  const parts = [];
  for (const part of name.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' || part.endsWith('.') || part.endsWith(' ')) {
      throw fail('unsafe-archive-path', `归档包含目录穿越或非法段：${name}`);
    }
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(part)) {
      throw fail('unsafe-archive-path', `归档包含 Windows 保留设备名：${name}`);
    }
    parts.push(part);
  }
  if (parts.length === 0) return null;
  const resolved = path.resolve(root, ...parts);
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw fail('unsafe-archive-path', `归档路径越界：${name}`);
  }
  return { rel: parts.join('/'), resolved };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function extractLimits(options = {}) {
  return {
    maxExtractBytes: positiveInt(options.maxExtractBytes, DEFAULT_MAX_EXTRACT_BYTES, 'maxExtractBytes'),
    maxFileBytes: positiveInt(options.maxFileBytes, DEFAULT_MAX_FILE_BYTES, 'maxFileBytes'),
    maxEntries: positiveInt(options.maxEntries, DEFAULT_MAX_ENTRIES, 'maxEntries'),
  };
}

async function extractZipBuffer(buffer, destDir, limits) {
  const buf = buffer;
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw fail('zip-corrupt', 'ZIP 文件过小或不完整');
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 0xFFFF);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= buf.length) { eocd = i; break; }
    }
  }
  if (eocd < 0) throw fail('zip-corrupt', '找不到 ZIP 目录结尾标记');
  const diskNumber = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const entriesOnDisk = buf.readUInt16LE(eocd + 8);
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw fail('zip-unsupported', '不支持分卷 ZIP');
  }
  if (totalEntries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
    throw fail('zip-unsupported', '不支持 ZIP64 归档');
  }
  if (totalEntries > limits.maxEntries) throw fail('archive-too-large', `归档条目数超过上限（${limits.maxEntries}）`);
  if (cdOffset + cdSize > buf.length) throw fail('zip-corrupt', 'ZIP 中央目录越界');
  let p = cdOffset;
  let totalBytes = 0;
  const seen = new Set();
  await fsp.mkdir(destDir, { recursive: true });
  for (let index = 0; index < totalEntries; index += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw fail('zip-corrupt', 'ZIP 中央目录条目损坏');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const expectedCrc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > buf.length) throw fail('zip-corrupt', 'ZIP 中央目录条目越界');
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x1) throw fail('zip-encrypted', '不支持加密 ZIP');
    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
      throw fail('zip-unsupported', '不支持 ZIP64 条目');
    }
    if (method !== 0 && method !== 8) throw fail('zip-unsupported', `不支持的 ZIP 压缩算法：${method}`);
    const rawName = new TextDecoder('utf-8', { fatal: false }).decode(nameBytes);
    const name = normalizeEntryName(rawName);
    const isDir = name.endsWith('/') || ((externalAttrs & 0x10) !== 0);
    const unixType = (externalAttrs >>> 16) & 0xF000;
    if (unixType === 0xA000) throw fail('unsafe-archive-path', `归档包含符号链接：${name}`);
    const target = safeEntryPath(destDir, name);
    if (!target) throw fail('unsafe-archive-path', `归档条目路径为空：${name}`);
    if (seen.has(target.rel)) throw fail('zip-corrupt', `归档包含重复条目：${target.rel}`);
    seen.add(target.rel);
    if (isDir) {
      await fsp.mkdir(target.resolved, { recursive: true });
      continue;
    }
    if (uncompSize > limits.maxFileBytes) {
      throw fail('archive-too-large', `单个文件超过解压上限：${target.rel}`);
    }
    totalBytes += uncompSize;
    if (totalBytes > limits.maxExtractBytes) throw fail('archive-too-large', `解压总大小超过上限（${limits.maxExtractBytes} 字节）`);
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw fail('zip-corrupt', `ZIP 本地文件头损坏：${target.rel}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) throw fail('zip-corrupt', `ZIP 数据区越界：${target.rel}`);
    const compData = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      if (compSize !== uncompSize) throw fail('zip-corrupt', `ZIP 存储条目长度不一致：${target.rel}`);
      data = Buffer.from(compData);
    } else {
      try {
        data = await inflateRawAsync(compData, { maxOutputLength: Math.max(1, uncompSize) });
      } catch (err) {
        throw fail('zip-corrupt', `ZIP 解压失败（${target.rel}）：${err?.message || String(err)}`);
      }
    }
    if (data.length !== uncompSize) throw fail('zip-corrupt', `ZIP 条目解压长度不符：${target.rel}`);
    if (crc32(data) !== expectedCrc >>> 0) throw fail('zip-corrupt', `ZIP 条目 CRC32 校验失败：${target.rel}`);
    await fsp.mkdir(path.dirname(target.resolved), { recursive: true });
    await fsp.writeFile(target.resolved, data);
  }
}

function tarCString(buffer) {
  const zero = buffer.indexOf(0);
  return buffer.subarray(0, zero < 0 ? buffer.length : zero).toString('utf8');
}

function tarNumber(buffer) {
  if (buffer.length > 0 && (buffer[0] & 0x80) !== 0) {
    throw fail('tar-unsupported', '不支持 base-256 编码的 tar 数值字段');
  }
  const text = buffer.toString('ascii').replace(/\0.*$/, '').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw fail('tar-corrupt', 'tar 数值字段不是八进制');
  return parseInt(text, 8);
}

function parsePaxRecords(data) {
  const out = {};
  let pos = 0;
  while (pos < data.length) {
    let sp = pos;
    while (sp < data.length && data[sp] === 0x20) sp += 1;
    const nextSp = data.indexOf(0x20, sp);
    if (nextSp < 0) break;
    const len = Number(data.subarray(sp, nextSp).toString('ascii'));
    if (!Number.isSafeInteger(len) || len <= 0 || pos + len > data.length) break;
    let record = data.subarray(nextSp + 1, pos + len).toString('utf8');
    if (record.endsWith('\n')) record = record.slice(0, -1);
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += len;
  }
  return out;
}

async function extractTarGzBuffer(buffer, destDir, limits) {
  let tar;
  try {
    tar = zlib.gunzipSync(buffer, { maxOutputLength: limits.maxExtractBytes + 16 * 1024 * 1024 });
  } catch (err) {
    if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than|too large|Cannot create a Buffer/i.test(String(err.message)))) {
      throw fail('archive-too-large', 'gzip 解压结果超过上限');
    }
    throw fail('tar-corrupt', `gzip 解压失败：${err?.message || String(err)}`);
  }
  let offset = 0;
  let totalBytes = 0;
  let count = 0;
  let paxPath = null;
  let paxSize = null;
  let gnuLongName = null;
  const seen = new Set();
  await fsp.mkdir(destDir, { recursive: true });
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const storedChecksum = tarNumber(header.subarray(148, 156));
    let unsignedSum = 0;
    for (let i = 0; i < 512; i += 1) unsignedSum += (i >= 148 && i < 156) ? 0x20 : header[i];
    if ((unsignedSum >>> 0) !== storedChecksum) throw fail('tar-corrupt', 'tar 头部校验和失败');
    let name = tarCString(header.subarray(0, 100));
    const prefix = tarCString(header.subarray(345, 500));
    if (prefix) name = `${prefix}/${name}`;
    const sizeField = tarNumber(header.subarray(124, 136));
    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    const dataEnd = dataStart + sizeField;
    if (dataEnd > tar.length) throw fail('tar-corrupt', 'tar 条目数据越界');
    const data = tar.subarray(dataStart, dataEnd);
    const nextOffset = dataStart + Math.ceil(sizeField / 512) * 512;
    offset = nextOffset;
    if (typeFlag === 'x') {
      const pax = parsePaxRecords(data);
      if (typeof pax.path === 'string') paxPath = pax.path;
      if (pax.size !== undefined) paxSize = Number(pax.size);
      continue;
    }
    if (typeFlag === 'g') continue;
    if (typeFlag === 'L') {
      gnuLongName = tarCString(data);
      continue;
    }
    count += 1;
    if (count > limits.maxEntries) throw fail('archive-too-large', `归档条目数超过上限（${limits.maxEntries}）`);
    const entryName = paxPath ?? gnuLongName ?? name;
    const entrySize = paxSize !== null && paxSize !== undefined ? paxSize : sizeField;
    paxPath = null;
    paxSize = null;
    gnuLongName = null;
    if (typeFlag === '1' || typeFlag === '2') throw fail('unsafe-archive-path', `归档包含链接条目：${entryName}`);
    if (typeFlag === '5') {
      const target = safeEntryPath(destDir, entryName.endsWith('/') ? entryName : `${entryName}/`);
      if (target) await fsp.mkdir(target.resolved, { recursive: true });
      continue;
    }
    if (typeFlag !== '0') throw fail('tar-unsupported', `不支持的 tar 条目类型：${typeFlag}`);
    const target = safeEntryPath(destDir, entryName);
    if (!target) throw fail('unsafe-archive-path', '归档条目路径为空');
    if (seen.has(target.rel)) throw fail('tar-corrupt', `归档包含重复条目：${target.rel}`);
    seen.add(target.rel);
    if (!Number.isFinite(entrySize) || entrySize < 0) throw fail('tar-corrupt', `tar 条目大小非法：${target.rel}`);
    if (entrySize > limits.maxFileBytes) throw fail('archive-too-large', `单个文件超过解压上限：${target.rel}`);
    if (entrySize !== data.length) throw fail('tar-corrupt', `tar 条目长度与数据不一致：${target.rel}`);
    totalBytes += entrySize;
    if (totalBytes > limits.maxExtractBytes) throw fail('archive-too-large', `解压总大小超过上限（${limits.maxExtractBytes} 字节）`);
    await fsp.mkdir(path.dirname(target.resolved), { recursive: true });
    await fsp.writeFile(target.resolved, data);
  }
  if (paxPath !== null || gnuLongName !== null) throw fail('tar-corrupt', 'tar 扩展头之后缺少文件条目');
}

async function extractArchive(kind, buffer, destDir, limits) {
  if (kind === 'zip') await extractZipBuffer(buffer, destDir, limits);
  else if (kind === 'tar.gz') await extractTarGzBuffer(buffer, destDir, limits);
  else throw fail('unsupported-archive', `不支持的归档格式：${kind}`);
}

/* ------------------------------------------------------------------ */
/* 暂存更新（下载 + 校验 + 解压）                                         */
/* ------------------------------------------------------------------ */

async function readPackageJson(root) {
  const file = path.join(root, 'package.json');
  let stat;
  try { stat = await fsp.lstat(file); } catch { throw fail('package-json-missing', `缺少 package.json：${root}`); }
  if (!stat.isFile()) throw fail('invalid-package', 'package.json 不是普通文件');
  if (stat.size > 2 * 1024 * 1024) throw fail('invalid-package', 'package.json 过大');
  let pkg;
  try { pkg = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (err) { throw fail('invalid-package', `package.json 解析失败：${err?.message || String(err)}`); }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw fail('invalid-package', 'package.json 内容不是对象');
  return pkg;
}

async function resolvePackageRoot(extractDir, expectedName, expectedVersion) {
  let root = null;
  let pkg = null;
  try {
    pkg = await readPackageJson(extractDir);
    root = extractDir;
  } catch (err) {
    if (err.code !== 'package-json-missing') throw err;
    const entries = await fsp.readdir(extractDir, { withFileTypes: true }).catch(() => []);
    const dirs = entries.filter((entry) => entry.isDirectory() && entry.name !== '__MACOSX');
    if (dirs.length !== 1) throw fail('invalid-package', `归档根目录缺少 package.json：${extractDir}`);
    const candidate = path.join(extractDir, dirs[0].name);
    try {
      pkg = await readPackageJson(candidate);
    } catch (nestedErr) {
      if (nestedErr.code === 'package-json-missing') throw fail('invalid-package', `归档内层目录缺少 package.json：${candidate}`);
      throw nestedErr;
    }
    root = candidate;
  }
  if (pkg.name !== expectedName) {
    throw fail('package-name-mismatch', `package.json 的 name 不符：期望 ${expectedName}，实际 ${String(pkg.name)}`);
  }
  if (typeof pkg.version !== 'string' || !pkg.version.trim()) throw fail('invalid-package', 'package.json 缺少 version');
  let parsed;
  try { parsed = parseSemver(pkg.version); } catch (err) { throw fail('invalid-package', `package.json 的 version 非法：${err.message}`); }
  if (expectedVersion !== null && expectedVersion !== undefined) {
    let expectedParsed;
    try { expectedParsed = parseSemver(expectedVersion); } catch (err) { throw fail('invalid-release', `发布版本号非法：${err.message}`); }
    if (compareSemver(parsed, expectedParsed) !== 0) {
      throw fail('package-version-mismatch', `package.json 的 version 不符：期望 ${expectedVersion}，实际 ${pkg.version}`);
    }
  }
  return { root, pkg };
}

function pickChecksumAsset(assets) {
  for (const wanted of CHECKSUM_ASSET_NAMES) {
    const hit = assets.find((asset) => asset.name.toLowerCase() === wanted);
    if (hit) return hit;
  }
  return null;
}

/**
 * 下载并暂存一次更新：选择资产 → 下载（受限）→ 解析 SHA256 来源（asset.digest 或 SHA256SUMS.txt）
 * → 校验 → 解压到临时目录 → 校验 package.json 的 name/version。
 * 返回 {ok:true, stagedDir, workDir, version, name, assetName, sha256, bytes, ...} 或 {ok:false, code, error}。
 * 不触碰当前安装目录，不自动执行安装。
 */
export async function stageUpdate(options = {}) {
  const {
    release,
    assetName,
    fetchImpl,
    currentVersion,
    home,
    tempDir,
    maxBytes = DEFAULT_MAX_BYTES,
    maxExtractBytes,
    maxFileBytes,
    maxEntries,
    timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
    expectedName = PLUGIN_NAME,
  } = options ?? {};
  let workDir = null;
  let keepWorkDir = false;
  try {
    const normalized = normalizeRelease(release);
    if (!normalized.tag) throw fail('invalid-release', 'release 缺少 tag');
    let asset;
    if (assetName !== undefined && assetName !== null && String(assetName)) {
      asset = normalized.assets.find((item) => item.name === String(assetName)) ?? null;
      if (!asset) throw fail('asset-not-found', `发布中找不到指定资产：${String(assetName)}`);
    } else {
      asset = pickReleaseAsset(release);
      if (!asset) throw fail('asset-not-found', `发布 ${normalized.tag} 中没有可用的安装包资产`);
    }
    const impl = normalizeFetchImpl(fetchImpl);
    const limit = positiveInt(maxBytes, DEFAULT_MAX_BYTES, 'maxBytes');
    const rootTemp = tempDir ? path.resolve(tempDir) : os.tmpdir();
    await fsp.mkdir(rootTemp, { recursive: true });
    workDir = await fsp.mkdtemp(path.join(rootTemp, 'qinglan-stage-'));
    const extractDir = path.join(workDir, 'extract');
    const expectedFromDigest = asset.digest !== undefined && asset.digest !== null && String(asset.digest).trim() !== ''
      ? extractExpectedHash(asset.digest)
      : null;
    if (asset.digest !== undefined && asset.digest !== null && String(asset.digest).trim() !== '' && !expectedFromDigest) {
      throw fail('invalid-digest', `资产 digest 不是合法的 SHA256：${asset.digest}`);
    }
    const download = await downloadUpdate({
      assetUrl: asset.url,
      fetchImpl: impl,
      maxBytes: limit,
      timeoutMs,
      tempDir: null,
    });
    if (!download.ok) {
      throw fail(download.code || 'download-failed', download.error || '下载资产失败', download.status !== undefined ? { status: download.status } : {});
    }
    const buffer = download.buffer;
    const actual = computeSha256(buffer);
    let expected = expectedFromDigest;
    let checksumSource = 'asset.digest';
    if (!expected) {
      const sumsAsset = pickChecksumAsset(normalized.assets);
      if (!sumsAsset) throw fail('checksum-missing', '发布缺少可用的 SHA256 来源（asset.digest 与 SHA256SUMS.txt 均不可用）');
      const sumsDownload = await downloadUpdate({
        assetUrl: sumsAsset.url,
        fetchImpl: impl,
        maxBytes: 1024 * 1024,
        timeoutMs: Math.min(Number(timeoutMs) || DEFAULT_DOWNLOAD_TIMEOUT_MS, 30000),
        tempDir: null,
      });
      if (!sumsDownload.ok) {
        throw fail(sumsDownload.code === 'asset-too-large' ? 'checksum-invalid' : (sumsDownload.code || 'checksum-missing'),
          `下载 SHA256SUMS.txt 失败：${sumsDownload.error || 'unknown'}`);
      }
      const checksumsText = sumsDownload.buffer.toString('utf8');
      expected = parseChecksums(checksumsText, asset.name);
      checksumSource = 'SHA256SUMS.txt';
      if (!expected) throw fail('checksum-missing', `SHA256SUMS.txt 中缺少 ${asset.name} 的有效校验和`);
    }
    if (!verifyDownload(buffer, expected)) {
      throw fail('checksum-mismatch', `SHA256 校验失败：期望 ${expected}，实际 ${actual}`, { expectedSha256: expected, actualSha256: actual });
    }
    const kind = (() => {
      const lower = asset.name.toLowerCase();
      if (lower.endsWith('.zip')) return 'zip';
      if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) return 'tar.gz';
      if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) return 'zip';
      if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) return 'tar.gz';
      throw fail('unsupported-archive', `无法识别的归档格式：${asset.name}`);
    })();
    const limits = extractLimits({ maxExtractBytes, maxFileBytes, maxEntries });
    await extractArchive(kind, buffer, extractDir, limits);
    for (const dir of [extractDir, workDir]) {
      const lst = await fsp.lstat(dir);
      if (lst.isSymbolicLink()) throw fail('unsafe-archive-path', '解压目录不能是符号链接');
    }
    const { root, pkg } = await resolvePackageRoot(extractDir, expectedName, normalized.tag);
    let hasUpdate = null;
    if (typeof currentVersion === 'string' && currentVersion.trim()) {
      try { hasUpdate = compareSemver(pkg.version, currentVersion.trim()) > 0; } catch { hasUpdate = null; }
    }
    keepWorkDir = true;
    return {
      ok: true,
      stagedDir: root,
      workDir,
      extractDir,
      version: pkg.version,
      name: pkg.name,
      assetName: asset.name,
      assetUrl: asset.url,
      releaseTag: normalized.tag,
      sha256: actual,
      expectedSha256: expected,
      checksumSource,
      bytes: buffer.length,
      format: kind,
      hasUpdate,
      ...(home !== undefined ? { home } : {}),
    };
  } catch (err) {
    if (workDir && !keepWorkDir) {
      try { await fsp.rm(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    const res = errorResult(err);
    if (err && err.actualSha256) { res.expectedSha256 = err.expectedSha256; res.actualSha256 = err.actualSha256; }
    return res;
  }
}

/* ------------------------------------------------------------------ */
/* 应用暂存更新（用户显式确认后调用）：备份 → 逐文件原子替换 → 校验 → 失败回滚 */
/* ------------------------------------------------------------------ */

function isSubPath(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function pathExists(p) {
  try { await fsp.lstat(p); return true; } catch (err) { if (err.code === 'ENOENT') return false; throw err; }
}

async function walkTree(root) {
  const files = [];
  const dirs = [];
  const visit = async (relDir) => {
    const absDir = relDir ? path.join(root, relDir) : root;
    const entries = await fsp.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(root, rel);
      const stat = await fsp.lstat(abs);
      if (stat.isSymbolicLink()) throw fail('unsafe-source', `目录包含符号链接，拒绝处理：${rel}`);
      if (stat.isDirectory()) {
        dirs.push(rel);
        await visit(rel);
      } else if (stat.isFile()) {
        files.push(rel);
      } else {
        throw fail('unsafe-source', `目录包含非常规文件，拒绝处理：${rel}`);
      }
    }
  };
  await visit('');
  files.sort();
  dirs.sort();
  return { files, dirs };
}

async function copyTree(src, dest) {
  await fsp.mkdir(dest, { recursive: true });
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    const stat = await fsp.lstat(s);
    if (stat.isSymbolicLink()) {
      const link = await fsp.readlink(s);
      await fsp.symlink(link, d);
    } else if (stat.isDirectory()) {
      await copyTree(s, d);
    } else if (stat.isFile()) {
      await fsp.copyFile(s, d);
    } else {
      throw fail('backup-failed', `无法备份非常规文件：${entry.name}`);
    }
  }
}

async function nextBackupPath(backupRoot) {
  const stamp = new Date().toISOString().replace(/[-:.]/g, '');
  for (let i = 0; i < 1000; i += 1) {
    const candidate = path.join(backupRoot, `update-${stamp}${i === 0 ? '' : `-${i}`}`);
    if (!(await pathExists(candidate))) return candidate;
  }
  throw fail('backup-failed', '无法分配唯一的备份目录名');
}

/**
 * 把已暂存的更新应用到 targetDir（只在用户确认后由调用方显式调用）。
 * 1) 校验暂存目录内 package.json 的 name/version；2) 备份现有 targetDir 到 backupRoot/update-<ts>；
 * 3) 逐文件写临时文件后 rename 原子替换；4) 校验落盘 package.json；5) 任一步失败自动从备份恢复。
 * mode="replace" 使目标目录文件集合与暂存目录一致；mode="merge" 只覆盖同名文件、不删除额外文件。
 * 返回 {ok, applied, backup, version, name?, error?, code?, restored?}。
 */
export async function applyStagedUpdate(options = {}) {
  const {
    stagedDir,
    targetDir,
    backupRoot,
    mode = 'replace',
    expectedName = PLUGIN_NAME,
  } = options ?? {};
  let backupPath = null;
  let targetExisted = false;
  let targetTouched = false;
  let version = null;
  try {
    if (typeof stagedDir !== 'string' || !stagedDir.trim()) throw fail('invalid-argument', '缺少 stagedDir');
    if (typeof targetDir !== 'string' || !targetDir.trim()) throw fail('invalid-argument', '缺少 targetDir');
    if (mode !== 'replace' && mode !== 'merge') throw fail('invalid-argument', `不支持的安装模式：${String(mode)}`);
    const stagedAbs = path.resolve(stagedDir);
    const targetAbs = path.resolve(targetDir);
    const backupAbs = path.resolve(backupRoot || path.join(path.dirname(targetAbs), '.qinglan-update-backups'));
    if (stagedAbs === targetAbs) throw fail('invalid-argument', 'stagedDir 与 targetDir 不能相同');
    if (isSubPath(stagedAbs, targetAbs) || isSubPath(targetAbs, stagedAbs)) {
      throw fail('invalid-argument', 'stagedDir 与 targetDir 不能互相包含');
    }
    if (backupAbs === targetAbs || isSubPath(targetAbs, backupAbs)) {
      throw fail('invalid-argument', 'backupRoot 不能位于 targetDir 内部');
    }
    if (backupAbs === stagedAbs || isSubPath(stagedAbs, backupAbs) || isSubPath(backupAbs, stagedAbs)) {
      throw fail('invalid-argument', 'backupRoot 不能与 stagedDir 重叠');
    }
    let stagedStat;
    try { stagedStat = await fsp.lstat(stagedAbs); } catch { throw fail('invalid-staged-dir', `暂存目录不存在：${stagedAbs}`); }
    if (stagedStat.isSymbolicLink()) throw fail('invalid-staged-dir', '暂存目录不能是符号链接');
    if (!stagedStat.isDirectory()) throw fail('invalid-staged-dir', '暂存目录不是目录');
    const stagedPkg = await readPackageJson(stagedAbs);
    if (stagedPkg.name !== expectedName) {
      throw fail('package-name-mismatch', `暂存包 name 不符：期望 ${expectedName}，实际 ${String(stagedPkg.name)}`);
    }
    if (typeof stagedPkg.version !== 'string' || !stagedPkg.version.trim()) throw fail('invalid-package', '暂存包缺少 version');
    try { parseSemver(stagedPkg.version); } catch (err) { throw fail('invalid-package', `暂存包 version 非法：${err.message}`); }
    version = stagedPkg.version.trim();
    const stagedTree = await walkTree(stagedAbs);
    const stagedFiles = new Set(stagedTree.files);
    const stagedDirs = new Set(stagedTree.dirs.filter((d) => d !== ''));
    if (!stagedFiles.has('package.json')) throw fail('invalid-package', '暂存包缺少 package.json');

    // 目标目录安全检查（不跟随符号链接）
    try {
      const tstat = await fsp.lstat(targetAbs);
      if (tstat.isSymbolicLink()) throw fail('target-symlink', 'targetDir 是符号链接，拒绝覆盖');
      if (!tstat.isDirectory()) throw fail('target-not-directory', 'targetDir 已存在但不是目录');
      targetExisted = true;
    } catch (err) {
      if (err instanceof UpdateError) throw err;
      if (err.code !== 'ENOENT') throw err;
      targetExisted = false;
    }
    if (targetExisted) {
      // Reject symlinks/junctions anywhere in the existing installation before writing a single byte.
      try {
        await walkTree(targetAbs);
      } catch (err) {
        throw fail('target-unsafe', `目标安装目录包含符号链接或非常规文件，拒绝写入：${err?.message || String(err)}`);
      }
      const existingPkgPath = path.join(targetAbs, 'package.json');
      if (await pathExists(existingPkgPath)) {
        const existingPkg = await readPackageJson(targetAbs);
        if (existingPkg.name !== expectedName) {
          throw fail('target-name-mismatch', `目标目录属于其他包（${String(existingPkg.name)}），拒绝覆盖`);
        }
        if (mode === 'merge' && existingPkg.version === version) {
          // 合并模式下同版本仍继续校验文件，不做快速跳过，保证调用方得到一致结果。
        }
      }
    }

    // 1) 备份当前安装
    if (targetExisted) {
      await fsp.mkdir(backupAbs, { recursive: true });
      backupPath = await nextBackupPath(backupAbs);
      await copyTree(targetAbs, backupPath);
    }

    targetTouched = true;
    // 2) 逐文件写入：先写同目录临时文件，再 rename 原子替换
    await fsp.mkdir(targetAbs, { recursive: true });
    if (mode === 'replace') {
      for (const dir of stagedTree.dirs) await fsp.mkdir(path.join(targetAbs, dir), { recursive: true });
    }
    for (const rel of stagedTree.files) {
      const src = path.join(stagedAbs, ...rel.split('/'));
      const dest = path.join(targetAbs, ...rel.split('/'));
      const parent = path.dirname(dest);
      await fsp.mkdir(parent, { recursive: true });
      const tmp = path.join(parent, `.${path.basename(dest)}.ql-tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
      try {
        await fsp.copyFile(src, tmp);
        await fsp.rename(tmp, dest);
      } catch (err) {
        try { await fsp.rm(tmp, { force: true }); } catch { /* ignore */ }
        throw fail('install-failed', `写入文件失败（${rel}）：${err?.message || String(err)}`, { cause: err });
      }
    }
    if (mode === 'replace') {
      // 3) 删除目标中不在暂存目录里的旧文件与目录
      const existing = await walkTree(targetAbs);
      for (const rel of existing.files) {
        if (!stagedFiles.has(rel)) {
          await fsp.rm(path.join(targetAbs, ...rel.split('/')), { force: true });
        }
      }
      const existingDirs = existing.dirs.filter((d) => d !== '');
      existingDirs.sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length);
      for (const rel of existingDirs) {
        if (!stagedDirs.has(rel)) {
          try { await fsp.rmdir(path.join(targetAbs, ...rel.split('/'))); } catch (err) {
            if (!err || (err.code !== 'ENOTEMPTY' && err.code !== 'ENOENT')) throw err;
          }
        }
      }
    }
    // 4) 校验落盘 package.json
    const installedPkg = await readPackageJson(targetAbs);
    if (installedPkg.name !== expectedName || installedPkg.version !== version) {
      throw fail('post-install-verify-failed', `安装后校验失败：期望 ${expectedName}@${version}，实际 ${String(installedPkg.name)}@${String(installedPkg.version)}`);
    }
    return {
      ok: true,
      applied: true,
      backup: backupPath,
      version,
      name: expectedName,
      targetDir: targetAbs,
      filesWritten: stagedTree.files.length,
      mode,
    };
  } catch (err) {
    const failure = errorResult(err);
    let restored = false;
    let rollbackError = null;
    if (targetTouched && typeof targetDir === 'string' && targetDir.trim()) {
      const targetAbs = path.resolve(targetDir);
      try {
        if (targetExisted && backupPath) {
          await fsp.rm(targetAbs, { recursive: true, force: true });
          await copyTree(backupPath, targetAbs);
          restored = true;
        } else {
          await fsp.rm(targetAbs, { recursive: true, force: true });
          restored = true;
        }
      } catch (rollbackErr) {
        rollbackError = rollbackErr?.message || String(rollbackErr);
      }
    } else if (targetExisted) {
      restored = true; // 尚未触碰目标目录
      if (backupPath) {
        // 备份阶段本身失败：清理写了一半的备份目录，不把它当作可用备份返回。
        try { await fsp.rm(backupPath, { recursive: true, force: true }); } catch { /* ignore */ }
        backupPath = null;
      }
    }
    return {
      ok: false,
      applied: false,
      backup: backupPath,
      version: null,
      error: failure.error,
      code: failure.code,
      restored,
      ...(rollbackError ? { rollbackError } : {}),
    };
  }
}
