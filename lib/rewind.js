/* QingLan 撤回重编后端：分析最近一个已结束回合，把该回合从模型可见表面遮蔽，
   并将最后一条真实用户纯文本输入作为草稿返回给调用方回填输入框。
   原始日志事件不删除、不修改；只追加一条空内容的表面替换事件。
   零外部依赖（Node >= 20；磁盘只读回退需要 Node 22.15+ 的 zlib.zstdDecompressSync）。 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';

export const DRAFT_TTL_MS = 10 * 60 * 1000;

const SURFACE_ELIGIBLE = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
]);

const SUBAGENT_LINK_EVENTS = new Set([
  'subagent/catalog',
  'subagent/descriptor',
  'subagent/created',
  'subagent/spawned',
  'subagent/start',
]);

const drafts = new Map();
const applyLocks = new Map();

function failResult(code, error, extra = {}) {
  return { ok: false, error, code, ...extra };
}

function unsupportedResult(message, extra = {}) {
  return { ok: false, error: 'unsupported', code: 'unsupported', message, ...extra };
}

function errorMessage(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

class RewindUnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RewindUnsupportedError';
    this.code = 'unsupported';
  }
}

/* ------------------------------------------------------------------ */
/* 草稿（按会话隔离，仅保存纯文本，带 TTL）                               */
/* ------------------------------------------------------------------ */

function pruneDrafts(now) {
  for (const [id, record] of drafts) {
    if (record.expiresAt <= now) drafts.delete(id);
  }
}

function rememberDraft(sessionId, text, now) {
  const at = Number.isFinite(now) ? now : Date.now();
  const record = { sessionId, text, at, expiresAt: at + DRAFT_TTL_MS };
  drafts.set(sessionId, record);
  pruneDrafts(at);
  return { sessionId: record.sessionId, text: record.text, at: record.at };
}

/** 查看指定会话的待回填草稿；过期或不存在返回 null。不会返回其他会话的草稿。 */
export function peekDraft(sessionId, now = Date.now()) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  pruneDrafts(now);
  const record = drafts.get(sessionId);
  if (!record) return null;
  return { sessionId: record.sessionId, text: record.text, at: record.at };
}

/** 取出并清除指定会话的待回填草稿。 */
export function takeDraft(sessionId, now = Date.now()) {
  const record = peekDraft(sessionId, now);
  if (record) drafts.delete(record.sessionId);
  return record;
}

export function clearDrafts() {
  drafts.clear();
}

/* ------------------------------------------------------------------ */
/* 纯逻辑：事件排序、表面折叠、回合识别                                   */
/* ------------------------------------------------------------------ */

function orderEvents(events) {
  const rows = events.map((event, index) => {
    const raw = event && typeof event === 'object' ? event.seq : undefined;
    const seq = Number.isFinite(Number(raw)) ? Number(raw) : index;
    return { event, seq, index };
  });
  rows.sort((a, b) => (a.seq - b.seq) || (a.index - b.index));
  return rows;
}

/** 按追加/替换操作折叠出当前模型可见的表面节点序列。纯函数。 */
export function foldSurfaceNodes(events) {
  if (!Array.isArray(events)) return [];
  const rows = orderEvents(events);
  let nodes = [];
  for (const row of rows) {
    const event = row.event;
    if (!event || typeof event !== 'object') continue;
    const op = event.surfaceOp;
    if (op && typeof op === 'object' && op.op === 'replace') {
      // 与宿主一致：在 startSeq 所在位置原地替换到 endSeq（不改变其后节点的相对顺序）。
      const start = Number(op.startSeq);
      const end = Number(op.endSeq);
      const startIdx = nodes.indexOf(start);
      const endIdx = nodes.indexOf(end);
      if (startIdx >= 0 && endIdx >= startIdx) nodes.splice(startIdx, endIdx - startIdx + 1, row.seq);
      else nodes.push(row.seq);
    } else if (op === 'append' || (op === undefined && SURFACE_ELIGIBLE.has(event.type))) {
      nodes.push(row.seq);
    }
  }
  return nodes;
}

function isAuxiliaryLegacyText(text) {
  const trimmed = text.trimStart();
  return trimmed.startsWith('<system-reminder>') || trimmed.startsWith('<system_reminder>');
}

/**
 * 判断一条事件是否是真实用户输入。只认 append 来源的 user/message；
 * source.kind 显式为 user 才认，旧日志缺失 source.kind 时按纯文本兜底并过滤提醒包装。
 * 返回 {text, hasNonText} 或 null。
 */
function realUserPrompt(event) {
  if (!event || event.type !== 'user/message') return null;
  if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return null;
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  const source = data.source ?? data.message?.source;
  const kind = source && typeof source === 'object' ? source.kind : undefined;
  if (kind !== undefined && kind !== null && kind !== 'user') return null;
  const legacy = kind === undefined || kind === null;
  if (legacy && source && typeof source === 'object') {
    if (source.form !== undefined || Array.isArray(source.sections)) return null;
  }
  const content = data.content ?? data.message?.content;
  let text = '';
  let hasNonText = false;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (block === null || block === undefined) continue;
      if (typeof block === 'string') {
        parts.push(block);
      } else if (typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else {
        hasNonText = true;
      }
    }
    text = parts.length === 1 ? parts[0] : parts.join('\n');
  } else {
    return null;
  }
  if (legacy && !hasNonText && isAuxiliaryLegacyText(text)) return null;
  if (!text.trim() && !hasNonText) return null;
  return { text, hasNonText };
}

function collectSubagentIds(rows, startSeq, endSeq) {
  const ids = [];
  const seen = new Set();
  for (const row of rows) {
    if (row.seq < startSeq || row.seq > endSeq) continue;
    const event = row.event;
    if (!event || !SUBAGENT_LINK_EVENTS.has(event.type)) continue;
    const data = event.data;
    if (!data || typeof data !== 'object') continue;
    const candidates = [data.childId, data.sessionId, data.subagentId, data.agentId, data.id];
    for (const value of candidates) {
      if (typeof value === 'string' && value && !seen.has(value)) {
        seen.add(value);
        ids.push(value);
        break;
      }
    }
  }
  return ids;
}

/**
 * 纯逻辑分析：给定事件序列，找出最近一个已结束（有 turn/end）且包含真实用户输入的回合，
 * 生成撤回计划。includeSubagents=true 时附带该回合登记的子代理会话 ID。
 * 返回 {ok:true, mode:"input", text, turn, step, reason, turnStartSeq, turnEndSeq, userSeq,
 *       cutFromSeq, cutToSeq, shadowSeqs, replacement:{op:"replace",startSeq,endSeq},
 *       running, openTurnSeq, hasSubagents, subagentIds} 或 {ok:false, code, error}。
 */
export function analyzeHistory(events, options = {}) {
  if (!Array.isArray(events)) return failResult('invalid-events', 'events 必须是事件数组');
  const includeSubagents = Boolean(options && options.includeSubagents === true);
  const rows = orderEvents(events);
  const bySeq = new Map();
  for (const row of rows) if (!bySeq.has(row.seq)) bySeq.set(row.seq, row.event);
  const nodes = foldSurfaceNodes(events);

  const closedTurns = [];
  let open = null;
  for (const row of rows) {
    const event = row.event;
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'turn/start') {
      open = {
        turn: event.data?.turn ?? null,
        startSeq: row.seq,
        reason: null,
      };
    } else if (event.type === 'turn/end') {
      if (!open) continue;
      const reason = typeof event.data?.reason?.kind === 'string' ? event.data.reason.kind : 'completed';
      const turn = open.turn ?? event.data?.turn ?? null;
      closedTurns.push({
        turn,
        startSeq: open.startSeq,
        endSeq: row.seq,
        reason,
      });
      open = null;
    }
  }
  const running = open !== null;
  const openTurnSeq = running ? open.startSeq : null;
  if (closedTurns.length === 0) {
    return failResult('no-completed-turn', '没有已结束的回合可供撤回', { running, openTurnSeq });
  }

  const surfaceHeadSeq = nodes.length > 0 ? nodes[0] : null;
  const headEvent = surfaceHeadSeq !== null ? bySeq.get(surfaceHeadSeq) : null;
  const protectHead = Boolean(headEvent && headEvent.type === 'system/message');

  let hiddenTurn = null;
  for (let i = closedTurns.length - 1; i >= 0; i -= 1) {
    const turn = closedTurns[i];
    const prompts = [];
    let step = 0;
    for (const row of rows) {
      if (row.seq < turn.startSeq || row.seq > turn.endSeq) continue;
      const event = row.event;
      if (event?.type === 'step/start') {
        const n = Number(event.data?.step);
        if (Number.isFinite(n) && n > step) step = n;
      }
      const prompt = realUserPrompt(event);
      if (prompt) prompts.push({ seq: row.seq, ...prompt });
    }
    if (prompts.length === 0) continue;
    const last = prompts[prompts.length - 1];
    if (last.hasNonText) {
      return failResult('unsupported-content', '仅支持纯文本用户输入的撤回与回填（该消息包含图片或附件）', {
        turn: turn.turn,
        userSeq: last.seq,
        running,
      });
    }
    const matched = [];
    for (let n = 0; n < nodes.length; n += 1) {
      const seq = nodes[n];
      if (seq < turn.startSeq || seq > turn.endSeq) continue;
      if (protectHead && n === 0) continue;
      matched.push(n);
    }
    if (matched.length === 0) {
      // 这一轮已经被先前的撤回/压缩从可见表面遮蔽，继续向前找仍有可见表面的已完成回合。
      hiddenTurn = { turn: turn.turn, userSeq: last.seq };
      continue;
    }
    // 宿主按表面下标区间替换：取首个到末个属于该回合的表面节点之间的连续切片。
    const shadowSeqs = nodes.slice(matched[0], matched[matched.length - 1] + 1);
    const subagentIdsAll = collectSubagentIds(rows, turn.startSeq, turn.endSeq);
    return {
      ok: true,
      mode: 'input',
      text: last.text,
      turn: turn.turn,
      step,
      reason: turn.reason,
      turnStartSeq: turn.startSeq,
      turnEndSeq: turn.endSeq,
      userSeq: last.seq,
      cutFromSeq: shadowSeqs[0],
      cutToSeq: shadowSeqs[shadowSeqs.length - 1],
      shadowSeqs,
      replacement: { op: 'replace', startSeq: shadowSeqs[0], endSeq: shadowSeqs[shadowSeqs.length - 1] },
      running,
      openTurnSeq,
      hasSubagents: subagentIdsAll.length > 0,
      subagentIds: includeSubagents ? subagentIdsAll : [],
    };
  }
  if (hiddenTurn) {
    return failResult('nothing-to-retract', '最近回合在当前模型可见表面上已没有可遮蔽的消息', {
      turn: hiddenTurn.turn,
      userSeq: hiddenTurn.userSeq,
      running,
      openTurnSeq,
    });
  }
  return failResult('no-real-user-input', '没有找到可撤回的真实用户输入', { running, openTurnSeq });
}

/* ------------------------------------------------------------------ */
/* 宿主服务探测与历史读取                                                */
/* ------------------------------------------------------------------ */

function readService(ctx, name) {
  if (!ctx) return undefined;
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name);
      if (value !== undefined && value !== null) return value;
    }
  } catch { /* 服务未注册时可能抛错，继续尝试属性访问 */ }
  try {
    const value = ctx[name];
    if (value !== undefined && value !== null) return value;
  } catch { /* ignore */ }
  return undefined;
}

async function releaseObservation(observed) {
  if (!observed) return;
  try {
    if (typeof observed[Symbol.dispose] === 'function') {
      observed[Symbol.dispose]();
      return;
    }
  } catch { /* ignore */ }
  try {
    if (typeof observed.dispose === 'function') await observed.dispose();
  } catch { /* ignore */ }
}

async function sessionEvents(session) {
  if (!session) return null;
  try {
    if (typeof session.snapshotEvents === 'function') return [...session.snapshotEvents()];
    if (typeof session.readEvents === 'function') return [...(await session.readEvents())];
  } catch {
    return null;
  }
  return null;
}

/* -------------------------- 磁盘只读回退 --------------------------- */

/** 拆分串联的 Zstandard 帧（含 skippable 帧），不完整尾部忽略。 */
function splitZstdFrames(buffer) {
  const frames = [];
  const magic = 0xFD2FB528;
  let offset = 0;
  while (offset + 4 <= buffer.length) {
    const start = offset;
    const first = buffer.readUInt32LE(offset);
    if ((first & 0xFFFFFFF0) === 0x184D2A50) {
      if (offset + 8 > buffer.length) break;
      const size = buffer.readUInt32LE(offset + 4);
      if (offset + 8 + size > buffer.length) break;
      offset += 8 + size;
      continue;
    }
    if (first !== magic) throw new Error(`会话压缩帧魔数非法（偏移 ${offset}）`);
    offset += 4;
    if (offset >= buffer.length) break;
    const descriptor = buffer[offset];
    offset += 1;
    if ((descriptor & 0x18) !== 0) throw new Error('会话压缩帧保留位非法');
    const fcsFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const hasChecksum = (descriptor & 0x04) !== 0;
    const dictFlag = descriptor & 0x03;
    const dictBytes = dictFlag === 3 ? 4 : dictFlag;
    const fcsBytes = fcsFlag === 0 ? (singleSegment ? 1 : 0) : (1 << fcsFlag);
    offset += (singleSegment ? 0 : 1) + dictBytes + fcsBytes;
    if (offset > buffer.length) break;
    let complete = false;
    let torn = false;
    for (;;) {
      if (offset + 3 > buffer.length) { torn = true; break; }
      const header = buffer.readUIntLE(offset, 3);
      offset += 3;
      const last = (header & 1) !== 0;
      const type = (header >>> 1) & 0x03;
      const size = header >>> 3;
      if (type === 3) throw new Error('会话压缩帧包含保留块类型');
      const payload = type === 1 ? 1 : size;
      if (offset + payload > buffer.length) { torn = true; break; }
      offset += payload;
      if (last) { complete = true; break; }
    }
    if (torn || !complete) break;
    if (hasChecksum) {
      if (offset + 4 > buffer.length) break;
      offset += 4;
    }
    if (offset <= start) break;
    frames.push(buffer.subarray(start, offset));
  }
  return frames;
}

function decodeSessionArtifact(file) {
  const raw = fs.readFileSync(file);
  let text;
  if (raw.length >= 4 && raw.readUInt32LE(0) === 0xFD2FB528) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('当前 Node 版本不支持 zstd 同步解压（需要 Node 22.15+）');
    }
    const frames = splitZstdFrames(raw);
    if (frames.length === 0) throw new Error('会话压缩文件没有完整帧');
    const parts = [];
    for (const frame of frames) parts.push(zlib.zstdDecompressSync(frame));
    text = Buffer.concat(parts).toString('utf8');
  } else {
    text = raw.toString('utf8');
  }
  const header = [];
  const events = [];
  const lines = text.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let record;
    try { record = JSON.parse(line); } catch (err) { throw new Error(`会话日志 JSON 解析失败：${errorMessage(err)}`); }
    if (!record || typeof record !== 'object') continue;
    if (record.type === 'session') { header.push(record); continue; }
    const candidate = (record.event && typeof record.event === 'object' && record.event.type) ? record.event : record;
    if (typeof candidate.type === 'string' && Number.isFinite(Number(candidate.seq))) {
      events.push(candidate);
    }
  }
  events.sort((a, b) => Number(a.seq) - Number(b.seq));
  return { header: header[header.length - 1] ?? null, events };
}

function readSessionFromDisk(sessionId, options) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(sessionId) || sessionId.includes('..')) {
    const err = new Error('会话 ID 非法');
    err.code = 'disk-session-not-found';
    throw err;
  }
  let root;
  if (options.sessionsRoot) {
    root = path.resolve(options.sessionsRoot);
  } else {
    const home = options.dshHome || options.home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    root = path.join(path.resolve(home), 'sessions');
  }
  let workspaces;
  try { workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch (err) {
    const wrapped = new Error(`无法读取会话目录：${errorMessage(err)}`);
    wrapped.code = err.code === 'ENOENT' ? 'disk-session-not-found' : 'disk-read-failed';
    throw wrapped;
  }
  let lastError = null;
  for (const workspace of workspaces) {
    const dir = path.join(root, workspace.name, sessionId);
    let files;
    try {
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      files = fs.readdirSync(dir).filter((name) => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name));
    } catch { continue; }
    if (files.length === 0) continue;
    files.sort((a, b) => {
      const va = Number((/\.v(\d+)/.exec(a) || [0, 0])[1]);
      const vb = Number((/\.v(\d+)/.exec(b) || [0, 0])[1]);
      if (va !== vb) return vb - va;
      return Number(b.endsWith('.zstd')) - Number(a.endsWith('.zstd'));
    });
    for (const file of files) {
      try {
        const decoded = decodeSessionArtifact(path.join(dir, file));
        return { header: decoded.header, events: decoded.events, source: 'disk', live: false, file };
      } catch (err) {
        lastError = err;
      }
    }
  }
  const err = new Error(lastError ? `会话磁盘回退读取失败：${errorMessage(lastError)}` : '未找到该会话的持久化日志');
  err.code = lastError ? 'disk-read-failed' : 'disk-session-not-found';
  throw err;
}

/* ------------------------------------------------------------------ */
/* 服务：analyze / apply                                                */
/* ------------------------------------------------------------------ */

function buildReplacementEvent(plan, now) {
  return {
    type: 'system/message',
    data: {
      turn: Number.isFinite(Number(plan.turn)) ? Number(plan.turn) : 0,
      step: Number.isFinite(Number(plan.step)) ? Number(plan.step) : 0,
      message: {
        id: `qlrewind-${now.toString(36)}-${randomBytes(4).toString('hex')}`,
        role: 'system',
        source: { kind: 'system-prompt', sections: [] },
        content: [],
      },
    },
    opts: {
      surfaceOp: { op: 'replace', startSeq: plan.cutFromSeq, endSeq: plan.cutToSeq },
      sourceEventSeqs: [...plan.shadowSeqs],
    },
  };
}

function agentIsBusy(agents, sessionId) {
  if (!agents) return false;
  let agent;
  try {
    if (typeof agents.get === 'function') agent = agents.get(sessionId);
    if (!agent && typeof agents.agent === 'function') agent = agents.agent(sessionId);
  } catch {
    return true; // 无法确认运行状态时按忙碌处理，避免破坏进行中的回合
  }
  if (!agent) return false;
  if (agent.status === 'running') return true;
  const kind = agent.phase && typeof agent.phase === 'object' ? agent.phase.kind : undefined;
  if (typeof kind === 'string' && kind !== 'idle') return true;
  return false;
}

function withSessionLock(sessionId, task) {
  const previous = applyLocks.get(sessionId) || Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(() => undefined, () => undefined);
  applyLocks.set(sessionId, tail);
  tail.then(() => {
    if (applyLocks.get(sessionId) === tail) applyLocks.delete(sessionId);
  });
  return run;
}

/**
 * 创建撤回重编服务。
 * analyze(sessionId) 优先读实时 sessions，其次 sessionQuery.observeSession / sessionController.inspect，
 * 最后才用只读磁盘回退（可用 allowDiskRead:false 关闭）。
 * apply(sessionId,{includeSubagents}) 只操作实时会话：不取消运行中的回合、不改磁盘、
 * 只追加一条空内容的 system/message 表面替换事件；接口不可用时返回 {ok:false,error:"unsupported"}。
 */
export function createRewindService(ctx, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};

  async function readHistory(sessionId) {
    let hadReader = false;
    let lastError = null;
    const sessions = readService(ctx, 'sessions');
    if (sessions && typeof sessions.get === 'function') {
      hadReader = true;
      let live = null;
      try { live = sessions.get(sessionId); } catch (err) { lastError = err; }
      if (live) {
        const events = await sessionEvents(live);
        if (events) return { session: live, events, header: live.header ?? null, live: true, source: 'live' };
        lastError = lastError || new Error('实时会话没有可读取的事件');
      }
    }
    const controller = readService(ctx, 'sessionController');
    if (controller && typeof controller.inspect === 'function') {
      hadReader = true;
      try {
        const info = await controller.inspect(sessionId);
        if (info && Array.isArray(info.events)) {
          return { session: null, events: [...info.events], header: info.meta ?? info.header ?? null, live: false, source: 'sessionController' };
        }
      } catch (err) { lastError = err; }
    }
    const query = readService(ctx, 'sessionQuery');
    if (query && typeof query.observeSession === 'function') {
      hadReader = true;
      let observed = null;
      try {
        observed = await query.observeSession(sessionId, { projectionMode: 'none' });
        let events = null;
        if (observed) {
          try {
            if (observed.events && typeof observed.events[Symbol.iterator] === 'function') events = [...observed.events];
          } catch { /* fall through to data snapshot */ }
          if (!events && observed.data && typeof observed.data.snapshotEvents === 'function') {
            events = [...observed.data.snapshotEvents()];
          }
        }
        if (events) {
          return { session: null, events, header: observed.header ?? null, live: false, source: 'sessionQuery' };
        }
        lastError = lastError || new Error('会话观察结果没有事件');
      } catch (err) {
        lastError = err;
      } finally {
        await releaseObservation(observed);
      }
    }
    if (opts.allowDiskRead !== false) {
      try {
        const disk = readSessionFromDisk(sessionId, opts);
        return { session: null, events: disk.events, header: disk.header, live: false, source: 'disk', file: disk.file };
      } catch (err) {
        if (err.code === 'disk-read-failed') lastError = err;
        if (!hadReader && err.code === 'disk-session-not-found') {
          throw new RewindUnsupportedError('宿主会话服务不可用，且本机没有该会话的持久化日志');
        }
      }
    }
    if (!hadReader) throw new RewindUnsupportedError('宿主会话服务不可用（未找到 sessions / sessionQuery / sessionController）');
    throw lastError || new Error('无法读取该会话的历史');
  }

  async function analyze(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) {
      return failResult('invalid-session', '缺少会话 ID');
    }
    let read;
    try {
      read = await readHistory(sessionId);
    } catch (err) {
      if (err instanceof RewindUnsupportedError || err?.code === 'unsupported') {
        return unsupportedResult(errorMessage(err), { sessionId });
      }
      return failResult('history-unavailable', `读取会话历史失败：${errorMessage(err)}`, { sessionId });
    }
    const plan = analyzeHistory(read.events, { includeSubagents: false });
    if (!plan.ok) return { ...plan, sessionId, live: read.live, source: read.source };
    return {
      ...plan,
      sessionId,
      live: read.live,
      source: read.source,
      canApply: Boolean(read.live && read.session && !plan.running),
    };
  }

  async function applyInternal(sessionId, applyOptions, now) {
    const sessions = readService(ctx, 'sessions');
    if (!sessions || typeof sessions.get !== 'function') {
      return unsupportedResult('宿主 sessions 服务不可用，无法撤回', { sessionId });
    }
    let session;
    try { session = sessions.get(sessionId); } catch (err) {
      return unsupportedResult(`无法访问实时会话：${errorMessage(err)}`, { sessionId });
    }
    if (!session || typeof session.append !== 'function' || !session.surface) {
      return unsupportedResult('会话不在运行态或缺少表面写接口；apply 仅支持实时会话', { sessionId });
    }
    const agents = readService(ctx, 'agents');
    if (agentIsBusy(agents, sessionId)) {
      return failResult('turn-running', '当前回合仍在进行，未做任何修改；请等回合结束后再撤回', { sessionId });
    }
    const events = await sessionEvents(session);
    if (!events) return failResult('history-unavailable', '无法读取实时会话事件，未做任何修改', { sessionId });
    const includeSubagents = applyOptions?.includeSubagents === true;
    const plan = analyzeHistory(events, { includeSubagents });
    if (!plan.ok) return { ...plan, sessionId };
    if (plan.running) {
      return failResult('turn-running', '会话存在尚未结束的回合，未做任何修改', { sessionId });
    }
    const liveNodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : null;
    if (!liveNodes) return failResult('surface-unavailable', '实时会话缺少表面节点列表，未做任何修改', { sessionId });
    const startIdx = liveNodes.indexOf(plan.cutFromSeq);
    const endIdx = liveNodes.indexOf(plan.cutToSeq);
    if (startIdx < 0 || endIdx < startIdx) {
      return failResult('surface-changed', '会话表面已变化，请重新分析后再撤回', { sessionId });
    }
    const liveSlice = liveNodes.slice(startIdx, endIdx + 1);
    if (liveSlice.length !== plan.shadowSeqs.length || liveSlice.some((seq, index) => seq !== plan.shadowSeqs[index])) {
      return failResult('surface-changed', '会话表面与历史分析结果不一致，请重新分析后再撤回', { sessionId });
    }

    // 预检子代理：全部可撤回才动手，任一不满足则主会话也不修改
    const subagentPlans = [];
    const skippedSubagents = [];
    if (includeSubagents && plan.subagentIds.length > 0) {
      for (const childId of plan.subagentIds) {
        if (childId === sessionId) continue;
        let child;
        try { child = sessions.get(childId); } catch { child = null; }
        if (!child || typeof child.append !== 'function' || !child.surface) {
          skippedSubagents.push({ sessionId: childId, reason: 'not-live' });
          continue;
        }
        if (agentIsBusy(agents, childId)) {
          return failResult('subagent-running', `子代理会话仍在运行，未做任何修改：${childId}`, { sessionId, subagentId: childId });
        }
        const childEvents = await sessionEvents(child);
        if (!childEvents) {
          return failResult('subagent-unreadable', `无法读取子代理会话事件，未做任何修改：${childId}`, { sessionId, subagentId: childId });
        }
        const childPlan = analyzeHistory(childEvents, { includeSubagents: false });
        if (!childPlan.ok) {
          return failResult('subagent-not-rewindable', `子代理会话无法撤回（${childPlan.error}），未做任何修改：${childId}`, { sessionId, subagentId: childId });
        }
        if (childPlan.running) {
          return failResult('subagent-running', `子代理会话仍有未结束的回合，未做任何修改：${childId}`, { sessionId, subagentId: childId });
        }
        const childNodes = Array.isArray(child.surface?.nodes) ? [...child.surface.nodes].map(Number) : null;
        if (!childNodes) {
          return failResult('subagent-not-rewindable', `子代理会话缺少表面节点，未做任何修改：${childId}`, { sessionId, subagentId: childId });
        }
        const childStart = childNodes.indexOf(childPlan.cutFromSeq);
        const childEnd = childNodes.indexOf(childPlan.cutToSeq);
        const childSlice = childStart >= 0 && childEnd >= childStart ? childNodes.slice(childStart, childEnd + 1) : [];
        if (childSlice.length !== childPlan.shadowSeqs.length || childSlice.some((seq, index) => seq !== childPlan.shadowSeqs[index])) {
          return failResult('subagent-surface-changed', `子代理会话表面与历史不一致，未做任何修改：${childId}`, { sessionId, subagentId: childId });
        }
        subagentPlans.push({ childId, session: child, plan: childPlan });
      }
    }

    // 最终一致性检查：事件数量、最后序号、运行状态都不能在分析后变化
    const freshEvents = await sessionEvents(session);
    const lastSeq = (list) => (list && list.length > 0 ? list[list.length - 1]?.seq : null);
    if (!freshEvents || freshEvents.length !== events.length || lastSeq(freshEvents) !== lastSeq(events)) {
      return failResult('session-changed', '会话在分析期间发生了变化，未做任何修改，请重试', { sessionId });
    }
    if (agentIsBusy(agents, sessionId)) {
      return failResult('turn-running', '当前回合仍在进行，未做任何修改', { sessionId });
    }

    // 1) 主会话：追加表面替换事件（不删除任何旧事件）
    let appended;
    try {
      const replacement = buildReplacementEvent(plan, now);
      appended = session.append(replacement.type, replacement.data, replacement.opts);
    } catch (err) {
      return failResult('apply-failed', `撤回失败（原始日志未改动）：${errorMessage(err)}`, { sessionId });
    }
    const afterNodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : [];
    const remainingShadow = plan.shadowSeqs.filter((seq) => afterNodes.includes(seq));
    const appendedSeq = appended && appended.seq !== undefined ? appended.seq : null;
    if (remainingShadow.length > 0 || (appendedSeq !== null && !afterNodes.includes(Number(appendedSeq)))) {
      return failResult('apply-verify-failed', '表面替换事件已追加，但可见表面校验未通过，请刷新会话确认', {
        sessionId,
        partial: true,
        replacementSeq: appendedSeq,
      });
    }

    // 2) 子代理：逐个追加同样的表面替换事件
    const rewoundSubagents = [];
    for (const item of subagentPlans) {
      try {
        const replacement = buildReplacementEvent(item.plan, now);
        const childAppended = item.session.append(replacement.type, replacement.data, replacement.opts);
        const childNodes = Array.isArray(item.session.surface?.nodes) ? item.session.surface.nodes.map(Number) : [];
        if (item.plan.shadowSeqs.some((seq) => childNodes.includes(seq))) {
          return failResult('subagent-apply-failed', `主会话已撤回，但子代理表面校验失败：${item.childId}`, {
            sessionId,
            partial: true,
            main: { replacementSeq: appendedSeq, shadowed: plan.shadowSeqs },
            subagentId: item.childId,
            text: plan.text,
          });
        }
        rewoundSubagents.push({ sessionId: item.childId, replacementSeq: childAppended?.seq ?? null, shadowed: item.plan.shadowSeqs });
      } catch (err) {
        return failResult('subagent-apply-failed', `主会话已撤回，但子代理撤回失败：${item.childId}（${errorMessage(err)}）`, {
          sessionId,
          partial: true,
          main: { replacementSeq: appendedSeq, shadowed: plan.shadowSeqs },
          subagentId: item.childId,
          text: plan.text,
        });
      }
    }

    const draft = rememberDraft(sessionId, plan.text, now);
    return {
      ok: true,
      sessionId,
      text: plan.text,
      draft,
      mode: 'surface-replace',
      turn: plan.turn,
      replacementSeq: appendedSeq,
      shadowed: plan.shadowSeqs,
      replacement: plan.replacement,
      subagents: {
        requested: includeSubagents,
        rewound: rewoundSubagents,
        skipped: skippedSubagents,
      },
    };
  }

  async function apply(sessionId, applyOptions = {}) {
    if (typeof sessionId !== 'string' || !sessionId) {
      return failResult('invalid-session', '缺少会话 ID');
    }
    const now = Number.isFinite(Number(applyOptions?.now)) ? Number(applyOptions.now) : Date.now();
    try {
      return await withSessionLock(sessionId, () => applyInternal(sessionId, applyOptions, now));
    } catch (err) {
      return failResult('apply-failed', `撤回失败：${errorMessage(err)}`, { sessionId });
    }
  }

  return { analyze, apply };
}

export default { analyzeHistory, createRewindService, foldSurfaceNodes, peekDraft, takeDraft, clearDrafts };
