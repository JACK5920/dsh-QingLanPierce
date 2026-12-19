import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
import { inflateRawSync } from "node:zlib";

const HARD_LIMITS = Object.freeze({
  maxEntries: 200,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 12 * 1024 * 1024,
});
const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const utf8Strict = new TextDecoder("utf-8", { fatal: true });

export class ZipError extends Error {
  constructor(message, code = "ZIP_INVALID") {
    super(message);
    this.name = "ZipError";
    this.code = code;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(input) {
  if (!(input instanceof Uint8Array)) throw new TypeError("crc32 需要 Buffer 或 Uint8Array");
  let crc = 0xffffffff;
  for (let i = 0; i < input.length; i += 1) crc = CRC_TABLE[(crc ^ input[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function normalizeLimits(limits) {
  const source = limits && typeof limits === "object" ? limits : {};
  const result = {};
  for (const key of Object.keys(HARD_LIMITS)) {
    if (source[key] === undefined) {
      result[key] = HARD_LIMITS[key];
      continue;
    }
    const value = Number(source[key]);
    if (!Number.isInteger(value) || value < 0) {
      throw new ZipError(`limits.${key} 必须是非负整数`, "ZIP_LIMIT_INVALID");
    }
    // limits 只能收紧，不能突破默认的安全上限。
    result[key] = Math.min(value, HARD_LIMITS[key]);
  }
  return result;
}

function asBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  throw new ZipError("ZIP 输入必须是 Buffer 或 Uint8Array", "ZIP_INPUT_INVALID");
}

function findEocd(buffer) {
  if (buffer.length < 22) throw new ZipError("ZIP 过短，找不到 EOCD", "ZIP_EOCD_MISSING");
  const lower = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= lower; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== SIG_EOCD) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength === buffer.length) return offset;
  }
  throw new ZipError("找不到有效的 EOCD 记录", "ZIP_EOCD_MISSING");
}

function isWindowsReserved(segment) {
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment);
}

function validateZipPath(rawName) {
  if (!rawName || rawName.length > 512) throw new ZipError("ZIP 条目名称为空或过长", "ZIP_PATH_REJECTED");
  if (rawName.includes("\\")) throw new ZipError(`拒绝反斜杠路径：${rawName}`, "ZIP_PATH_REJECTED");
  if (/[\u0000-\u001f\u007f]/.test(rawName)) throw new ZipError("ZIP 条目名称包含控制字符", "ZIP_PATH_REJECTED");
  if (rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName) || rawName.includes(":")) {
    throw new ZipError(`拒绝绝对路径或盘符路径：${rawName}`, "ZIP_PATH_REJECTED");
  }
  const isDirectory = rawName.endsWith("/");
  const normalized = isDirectory ? rawName.slice(0, -1) : rawName;
  if (!normalized) throw new ZipError("ZIP 条目路径为空", "ZIP_PATH_REJECTED");
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      throw new ZipError(`拒绝路径穿越或空路径段：${rawName}`, "ZIP_PATH_REJECTED");
    }
    if (part.endsWith(".") || part.endsWith(" ") || isWindowsReserved(part)) {
      throw new ZipError(`拒绝跨平台不安全文件名：${rawName}`, "ZIP_PATH_REJECTED");
    }
  }
  return { name: rawName, path: normalized, isDirectory };
}

function decodeEntryName(bytes) {
  let decoded;
  try {
    decoded = utf8Strict.decode(bytes);
  } catch {
    throw new ZipError("ZIP 条目名称不是有效 UTF-8", "ZIP_NAME_ENCODING");
  }
  if (decoded.includes("\uFFFD")) throw new ZipError("ZIP 条目名称编码无效", "ZIP_NAME_ENCODING");
  return decoded;
}

function readCentralEntries(buffer, eocdOffset, limits) {
  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const centralDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff || entriesOnDisk === 0xffff) {
    throw new ZipError("暂不支持 ZIP64 结构", "ZIP_UNSUPPORTED");
  }
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipError("不支持分卷 ZIP", "ZIP_UNSUPPORTED");
  }
  if (totalEntries > limits.maxEntries) {
    throw new ZipError(`ZIP 条目数 ${totalEntries} 超过上限 ${limits.maxEntries}`, "ZIP_TOO_MANY_ENTRIES");
  }
  if (centralOffset + centralSize > eocdOffset) throw new ZipError("中央目录范围越界", "ZIP_CORRUPT");
  if (centralSize < totalEntries * 46) throw new ZipError("中央目录长度不足", "ZIP_CORRUPT");

  const centralEnd = centralOffset + centralSize;
  let cursor = centralOffset;
  const entries = [];
  let declaredTotal = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > centralEnd) throw new ZipError("中央目录条目被截断", "ZIP_CORRUPT");
    if (buffer.readUInt32LE(cursor) !== SIG_CENTRAL) throw new ZipError("中央目录签名无效", "ZIP_CORRUPT");
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const diskStart = buffer.readUInt16LE(cursor + 34);
    const externalAttrs = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const recordLength = 46 + nameLength + extraLength + commentLength;
    if (cursor + recordLength > centralEnd) throw new ZipError("中央目录条目越界", "ZIP_CORRUPT");
    if (nameLength === 0) throw new ZipError("ZIP 条目缺少名称", "ZIP_CORRUPT");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new ZipError("暂不支持 ZIP64 条目", "ZIP_UNSUPPORTED");
    }
    if (flags & 0x0001 || flags & 0x0040) throw new ZipError("拒绝加密 ZIP（含传统加密或强加密标记）", "ZIP_ENCRYPTED");
    if (diskStart !== 0) throw new ZipError("不支持分卷 ZIP 条目", "ZIP_UNSUPPORTED");
    if (method !== 0 && method !== 8) throw new ZipError(`不支持的压缩方法：${method}`, "ZIP_UNSUPPORTED_METHOD");

    const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
    const rawName = decodeEntryName(nameBytes);
    const pathInfo = validateZipPath(rawName);

    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const unixType = unixMode & 0o170000;
    const dosDirectory = (externalAttrs & 0x10) !== 0;
    if (unixType === 0o120000) throw new ZipError(`拒绝符号链接条目：${rawName}`, "ZIP_SYMLINK_REJECTED");
    if (unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000) {
      throw new ZipError(`拒绝特殊文件类型条目：${rawName}`, "ZIP_SPECIAL_ENTRY_REJECTED");
    }
    const isDirectory = pathInfo.isDirectory || unixType === 0o040000 || dosDirectory;
    if (isDirectory && (compressedSize !== 0 || uncompressedSize !== 0)) {
      throw new ZipError(`目录条目不应携带数据：${rawName}`, "ZIP_CORRUPT");
    }
    if (!isDirectory) {
      if (uncompressedSize > limits.maxFileBytes) {
        throw new ZipError(`文件 ${rawName} 解压后 ${uncompressedSize} 字节，超过单文件上限 ${limits.maxFileBytes}`, "ZIP_FILE_TOO_LARGE");
      }
      declaredTotal += uncompressedSize;
      if (declaredTotal > limits.maxTotalBytes) {
        throw new ZipError(`ZIP 声明的总解压大小超过上限 ${limits.maxTotalBytes} 字节`, "ZIP_TOTAL_TOO_LARGE");
      }
    }
    if (method === 0 && !isDirectory && compressedSize !== uncompressedSize) {
      throw new ZipError(`store 条目大小不一致：${rawName}`, "ZIP_SIZE_MISMATCH");
    }
    if (localOffset >= eocdOffset) throw new ZipError(`本地头偏移越界：${rawName}`, "ZIP_CORRUPT");

    entries.push({
      rawName,
      path: pathInfo.path,
      isDirectory,
      flags,
      method,
      expectedCrc,
      compressedSize,
      uncompressedSize,
      externalAttrs,
      localOffset,
      nameBytes: Buffer.from(nameBytes),
    });
    cursor += recordLength;
  }
  if (cursor !== centralEnd) throw new ZipError("中央目录含未解析的尾随数据", "ZIP_CORRUPT");

  // 大小写不敏感去重，并同时检查“文件当目录用”的冲突，兼容 Windows 目标文件系统。
  const kinds = new Map();
  for (const entry of entries) {
    const key = entry.path.toLowerCase();
    if (kinds.has(key) && (kinds.get(key) === "dir") !== entry.isDirectory) {
      throw new ZipError(`文件与目录路径冲突：${entry.path}`, "ZIP_PATH_CONFLICT");
    }
    if (kinds.has(key)) throw new ZipError(`存在重复条目：${entry.path}`, "ZIP_DUPLICATE_ENTRY");
    kinds.set(key, entry.isDirectory ? "dir" : "file");
  }
  for (const entry of entries) {
    const parts = entry.path.toLowerCase().split("/");
    for (let i = 1; i < parts.length; i += 1) {
      if (kinds.get(parts.slice(0, i).join("/")) === "file") {
        throw new ZipError(`路径经过普通文件：${entry.path}`, "ZIP_PATH_CONFLICT");
      }
    }
  }
  return entries;
}

function inflateBounded(compressed, outputLimit, rawName) {
  try {
    return inflateRawSync(compressed, { maxOutputLength: outputLimit + 1 });
  } catch (error) {
    if (error?.code === "ERR_BUFFER_TOO_LARGE" || String(error?.message || "").includes("Cannot create a Buffer larger")) {
      throw new ZipError(`文件 ${rawName} 实际解压大小超过允许上限`, "ZIP_FILE_TOO_LARGE");
    }
    throw new ZipError(`deflate 数据损坏：${rawName}`, "ZIP_DEFLATE_INVALID");
  }
}

export function readZipEntries(buffer, limits) {
  const input = asBuffer(buffer);
  const max = normalizeLimits(limits);
  const eocdOffset = findEocd(input);
  const centralEntries = readCentralEntries(input, eocdOffset, max);
  const entries = [];
  let actualTotal = 0;

  for (const meta of centralEntries) {
    const local = meta.localOffset;
    if (local + 30 > eocdOffset) throw new ZipError(`本地头越界：${meta.rawName}`, "ZIP_CORRUPT");
    if (input.readUInt32LE(local) !== SIG_LOCAL) throw new ZipError(`本地头签名无效：${meta.rawName}`, "ZIP_CORRUPT");
    const localFlags = input.readUInt16LE(local + 6);
    const localMethod = input.readUInt16LE(local + 8);
    if (localFlags & 0x0001 || localFlags & 0x0040) throw new ZipError("拒绝加密 ZIP", "ZIP_ENCRYPTED");
    if (localMethod !== meta.method) throw new ZipError(`本地头压缩方法与中央目录不一致：${meta.rawName}`, "ZIP_CORRUPT");
    const localNameLength = input.readUInt16LE(local + 26);
    const localExtraLength = input.readUInt16LE(local + 28);
    const nameStart = local + 30;
    const dataStart = nameStart + localNameLength + localExtraLength;
    if (dataStart > eocdOffset) throw new ZipError(`本地头长度越界：${meta.rawName}`, "ZIP_CORRUPT");
    if (!input.subarray(nameStart, nameStart + localNameLength).equals(meta.nameBytes)) {
      throw new ZipError(`本地头文件名与中央目录不一致：${meta.rawName}`, "ZIP_CORRUPT");
    }
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > eocdOffset) throw new ZipError(`压缩数据越界：${meta.rawName}`, "ZIP_CORRUPT");
    const compressed = input.subarray(dataStart, dataEnd);
    let data;
    if (meta.isDirectory) {
      data = Buffer.alloc(0);
    } else if (meta.method === 0) {
      data = Buffer.from(compressed);
    } else {
      const remaining = Math.max(0, max.maxTotalBytes - actualTotal);
      const cap = Math.min(max.maxFileBytes, remaining);
      data = inflateBounded(compressed, cap, meta.rawName);
    }
    if (data.length > max.maxFileBytes) {
      throw new ZipError(`文件 ${meta.rawName} 解压后超过单文件上限 ${max.maxFileBytes}`, "ZIP_FILE_TOO_LARGE");
    }
    actualTotal += data.length;
    if (actualTotal > max.maxTotalBytes) {
      throw new ZipError(`ZIP 实际总解压大小超过上限 ${max.maxTotalBytes} 字节`, "ZIP_TOTAL_TOO_LARGE");
    }
    if (data.length !== meta.uncompressedSize) {
      throw new ZipError(`文件 ${meta.rawName} 实际解压大小 ${data.length} 与声明 ${meta.uncompressedSize} 不一致`, "ZIP_SIZE_MISMATCH");
    }
    if (crc32(data) !== meta.expectedCrc) throw new ZipError(`CRC32 校验失败：${meta.rawName}`, "ZIP_CRC_MISMATCH");
    entries.push({
      name: meta.rawName,
      path: meta.path,
      isDirectory: meta.isDirectory,
      method: meta.method,
      flags: meta.flags,
      compressedSize: meta.compressedSize,
      uncompressedSize: meta.uncompressedSize,
      size: data.length,
      crc32: meta.expectedCrc,
      externalAttributes: meta.externalAttrs,
      data,
    });
  }
  return entries;
}

function assertInside(root, target, label) {
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ZipError(`解压路径越出目标目录：${label}`, "ZIP_PATH_REJECTED");
  }
}

function ensureDirectoryParts(root, parts) {
  let current = root;
  for (const part of parts) {
    const next = resolve(current, part);
    assertInside(root, next, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      mkdirSync(next, { mode: 0o700 });
      current = next;
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ZipError(`解压目标路径不是安全目录：${part}`, "ZIP_UNSAFE_DEST");
    }
    current = next;
  }
}

export function extractZipToDir(buffer, destDir, limits) {
  if (typeof destDir !== "string" || !destDir.trim()) throw new ZipError("destDir 必须是非空路径", "ZIP_DEST_INVALID");
  const entries = readZipEntries(buffer, limits);
  const root = resolve(destDir);
  mkdirSync(root, { recursive: true });
  const realRoot = realpathSync(root);
  const files = [];
  const directories = [];
  let bytes = 0;

  for (const entry of entries) {
    const parts = entry.path.split("/");
    if (entry.isDirectory) {
      ensureDirectoryParts(realRoot, parts);
      directories.push(entry.path);
      continue;
    }
    ensureDirectoryParts(realRoot, parts.slice(0, -1));
    const target = resolve(realRoot, ...parts);
    assertInside(realRoot, target, entry.path);
    let exists = false;
    try {
      lstatSync(target);
      exists = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (exists) throw new ZipError(`解压目标已存在：${entry.path}`, "ZIP_DEST_EXISTS");
    writeFileSync(target, entry.data, { flag: "wx", mode: 0o600 });
    files.push(entry.path);
    bytes += entry.data.length;
  }
  return { destDir: realRoot, files, directories, entries: entries.length, bytes };
}
