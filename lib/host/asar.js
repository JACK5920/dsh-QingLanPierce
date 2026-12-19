import fsDefault from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { TextDecoder } from 'node:util';

const ASAR_NAME = 'app.asar';
const APP_NAME = 'app';
const ORIGINAL_BACKUP_NAME = 'app.asar.qinglan-original';
const READ_CHUNK = 1024 * 1024;
const DEFAULT_MAX_HEADER_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_FILES = 50000;
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_NODES = 250000;
const DEFAULT_MAX_HEADER_NODES = 2000000;
const HOST_CASE_INSENSITIVE = process.platform === 'win32';
const WINDOWS_BAD_NAME = /[\u0000-\u001f\u007f<>:"|?*]/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function getFs(overrides) {
  return overrides ? { ...fsDefault, ...overrides } : fsDefault;
}

function messageOf(err) {
  return err && typeof err.message === 'string' ? err.message : String(err);
}

function wrapError(prefix, err) {
  const wrapped = new Error(`${prefix}: ${messageOf(err)}`);
  if (err && typeof err.code === 'string') wrapped.code = err.code;
  if (err && Array.isArray(err.rollbackErrors)) wrapped.rollbackErrors = err.rollbackErrors.slice();
  return wrapped;
}

function setRollbackErrors(err, rollbackErrors) {
  if (rollbackErrors.length) err.rollbackErrors = rollbackErrors.slice();
  return err;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requirePathString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new Error(`${label} must be a non-empty string without NUL bytes`);
  }
}

function optionInteger(value, fallback, name, min, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function lstatIfExists(fs, target) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function noFollowFlag(fs) {
  const value = fs.constants && fs.constants.O_NOFOLLOW;
  return Number.isInteger(value) ? value : 0;
}

function closeQuietly(fs, fd) {
  if (fd === null || fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {
    // Closing is best effort on error paths.
  }
}

function sameHostPath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return HOST_CASE_INSENSITIVE ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isInsideOrEqualHost(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function assertChildPath(root, target) {
  const rel = path.relative(root, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`refusing path outside extraction root: ${target}`);
  }
}

function readExact(fs, fd, length, position, label) {
  if (length === 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const count = fs.readSync(fd, buffer, read, length - read, position + read);
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error(`unexpected end of file while reading ${label}`);
    }
    read += count;
  }
  return buffer;
}

function openRegularFile(fs, filePath, flags, mode, label) {
  const before = lstatIfExists(fs, filePath);
  if (!before) throw new Error(`${label} does not exist: ${filePath}`);
  if (before.isSymbolicLink()) {
    throw new Error(`${label} is a symbolic link; refusing to follow it: ${filePath}`);
  }
  if (!before.isFile()) throw new Error(`${label} is not a regular file: ${filePath}`);
  const openFlags = flags | noFollowFlag(fs);
  let fd;
  try {
    fd = mode === undefined ? fs.openSync(filePath, openFlags) : fs.openSync(filePath, openFlags, mode);
  } catch (err) {
    throw wrapError(`unable to open ${label} ${filePath}`, err);
  }
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) throw new Error(`${label} is not a regular file: ${filePath}`);
    return { fd, stat: opened };
  } catch (err) {
    closeQuietly(fs, fd);
    throw err;
  }
}

function fingerprintFile(fs, filePath, label = 'file') {
  const opened = openRegularFile(fs, filePath, fs.constants.O_RDONLY, undefined, label);
  try {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(READ_CHUNK);
    let position = 0;
    while (position < opened.stat.size) {
      const want = Math.min(buffer.length, opened.stat.size - position);
      const count = fs.readSync(opened.fd, buffer, 0, want, position);
      if (!Number.isInteger(count) || count <= 0) {
        throw new Error(`unexpected end of file while hashing ${filePath}`);
      }
      hash.update(buffer.subarray(0, count));
      position += count;
    }
    const after = fs.fstatSync(opened.fd);
    if (after.size !== opened.stat.size) {
      throw new Error(`file changed while hashing: ${filePath}`);
    }
    return { size: opened.stat.size, sha256: hash.digest('hex') };
  } finally {
    closeQuietly(fs, opened.fd);
  }
}

function copyFdRange(fs, sourceFd, sourcePosition, size, destinationFd) {
  const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK, Math.max(1, size)));
  let copied = 0;
  while (copied < size) {
    const want = Math.min(buffer.length, size - copied);
    const count = fs.readSync(sourceFd, buffer, 0, want, sourcePosition + copied);
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error('unexpected end of file while copying');
    }
    let offset = 0;
    while (offset < count) {
      const written = fs.writeSync(destinationFd, buffer, offset, count - offset);
      if (!Number.isInteger(written) || written <= 0) {
        throw new Error('short write while copying');
      }
      offset += written;
    }
    copied += count;
  }
  return copied;
}

function copyRegularFile(fs, sourcePath, destinationPath, options = {}) {
  const {
    exclusive = false,
    expectedSize = null,
    mode = 0o600,
    label = 'file',
  } = options;
  const source = openRegularFile(fs, sourcePath, fs.constants.O_RDONLY, undefined, `${label} source`);
  let destinationFd = null;
  let created = false;
  try {
    if (expectedSize !== null && source.stat.size !== expectedSize) {
      throw new Error(`size mismatch for ${label}: expected ${expectedSize}, got ${source.stat.size}`);
    }
    const existing = lstatIfExists(fs, destinationPath);
    if (existing) {
      if (existing.isSymbolicLink()) {
        throw new Error(`${label} destination is a symbolic link; refusing to follow it: ${destinationPath}`);
      }
      if (!existing.isFile()) {
        throw new Error(`${label} destination is not a regular file: ${destinationPath}`);
      }
      if (exclusive) {
        const error = new Error(`${label} destination already exists: ${destinationPath}`);
        error.code = 'EEXIST';
        throw error;
      }
    }
    let flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollowFlag(fs);
    if (exclusive) flags |= fs.constants.O_EXCL;
    created = !existing;
    destinationFd = fs.openSync(destinationPath, flags, mode);
    const openedDestination = fs.fstatSync(destinationFd);
    if (!openedDestination.isFile()) {
      throw new Error(`${label} destination is not a regular file: ${destinationPath}`);
    }
    const copied = copyFdRange(fs, source.fd, 0, source.stat.size, destinationFd);
    const finished = fs.fstatSync(destinationFd);
    if (finished.size !== copied) {
      throw new Error(`size verification failed for ${label}: expected ${copied}, got ${finished.size}`);
    }
    return { size: copied };
  } catch (err) {
    closeQuietly(fs, destinationFd);
    destinationFd = null;
    if (created) {
      try {
        fs.unlinkSync(destinationPath);
      } catch {
        // Preserve the original failure.
      }
    }
    throw err;
  } finally {
    closeQuietly(fs, destinationFd);
    closeQuietly(fs, source.fd);
  }
}

function validateAsarName(name, parentRel) {
  const where = parentRel || '<root>';
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(`invalid ASAR entry name under ${where}: name must be a non-empty string`);
  }
  if (name === '.' || name === '..') {
    throw new Error(`invalid ASAR entry name ${JSON.stringify(name)} under ${where}: path traversal is not allowed`);
  }
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw new Error(`invalid ASAR entry name ${JSON.stringify(name)} under ${where}: separators and NUL are not allowed`);
  }
  if (path.posix.isAbsolute(name) || path.win32.isAbsolute(name)) {
    throw new Error(`invalid ASAR entry name ${JSON.stringify(name)} under ${where}: absolute paths are not allowed`);
  }
  if (WINDOWS_BAD_NAME.test(name) || /[ .]$/.test(name)) {
    throw new Error(`invalid ASAR entry name ${JSON.stringify(name)} under ${where}: unsafe filename characters or trailing dot/space`);
  }
  if (WINDOWS_RESERVED_NAME.test(name)) {
    throw new Error(`invalid ASAR entry name ${JSON.stringify(name)} under ${where}: reserved device name`);
  }
  if (Buffer.byteLength(name, 'utf8') > 255) {
    throw new Error(`invalid ASAR entry name under ${where}: name exceeds 255 UTF-8 bytes`);
  }
}

function validateHeaderTree(header, limits) {
  const { dataSize, maxDepth, maxNodes } = limits;
  if (!isPlainObject(header) || !isPlainObject(header.files)) {
    throw new Error('ASAR header must be an object with a files map');
  }
  const entries = [];
  const seen = HOST_CASE_INSENSITIVE ? new Map() : null;
  let directories = 0;
  let files = 0;
  let unpacked = 0;
  let bytes = 0;
  let nodes = 0;

  function remember(rel) {
    if (!seen) return;
    const folded = rel.toLowerCase();
    const previous = seen.get(folded);
    if (previous !== undefined) {
      throw new Error(`case-insensitive path collision in ASAR header: ${previous} and ${rel}`);
    }
    seen.set(folded, rel);
  }

  function walk(node, parts, depth) {
    for (const [name, child] of Object.entries(node.files)) {
      nodes += 1;
      if (nodes > maxNodes) throw new Error(`ASAR entry count exceeds limit ${maxNodes}`);
      const childDepth = depth + 1;
      if (childDepth > maxDepth) throw new Error(`ASAR path depth exceeds limit ${maxDepth}`);
      validateAsarName(name, parts.join('/'));
      const childParts = [...parts, name];
      const rel = childParts.join('/');
      if (!isPlainObject(child)) throw new Error(`invalid ASAR node at ${rel}`);
      if (Object.prototype.hasOwnProperty.call(child, 'link')) {
        throw new Error(`symbolic link entries are not allowed: ${rel}`);
      }
      remember(rel);
      if (Object.prototype.hasOwnProperty.call(child, 'files')) {
        if (!isPlainObject(child.files)) throw new Error(`invalid directory node at ${rel}`);
        directories += 1;
        entries.push({ type: 'dir', rel, parts: childParts, depth: childDepth });
        walk(child, childParts, childDepth);
        continue;
      }
      if (!Number.isSafeInteger(child.size) || child.size < 0) {
        throw new Error(`invalid size for ASAR file ${rel}`);
      }
      if (child.unpacked !== undefined && typeof child.unpacked !== 'boolean') {
        throw new Error(`invalid unpacked flag for ASAR file ${rel}`);
      }
      const isUnpacked = child.unpacked === true;
      let offset = null;
      if (!isUnpacked) {
        if (typeof child.offset !== 'string' || !/^(0|[1-9]\d*)$/.test(child.offset)) {
          throw new Error(`invalid offset for packed ASAR file ${rel}`);
        }
        offset = Number(child.offset);
        if (!Number.isSafeInteger(offset)) throw new Error(`offset exceeds safe integer range for ASAR file ${rel}`);
        if (offset > dataSize || child.size > dataSize - offset) {
          throw new Error(`ASAR file data out of bounds: ${rel}`);
        }
      } else if (child.offset !== undefined) {
        if (typeof child.offset !== 'string' || !/^(0|[1-9]\d*)$/.test(child.offset)) {
          throw new Error(`invalid offset for unpacked ASAR file ${rel}`);
        }
      }
      if (child.size > Number.MAX_SAFE_INTEGER - bytes) {
        throw new Error('total ASAR file size exceeds safe integer range');
      }
      bytes += child.size;
      files += 1;
      if (isUnpacked) unpacked += 1;
      entries.push({
        type: 'file',
        rel,
        parts: childParts,
        depth: childDepth,
        size: child.size,
        offset,
        unpacked: isUnpacked,
        executable: child.executable === true,
      });
    }
  }

  walk(header, [], 0);
  return { entries, counts: { files, directories, unpacked, bytes } };
}

function parseAsar(fs, asarPath, options = {}) {
  requirePathString(asarPath, 'asarPath');
  const resolved = path.resolve(asarPath);
  const maxHeaderBytes = optionInteger(options.maxHeaderBytes, DEFAULT_MAX_HEADER_BYTES, 'maxHeaderBytes', 16);
  const maxDepth = optionInteger(options.maxDepth, DEFAULT_MAX_DEPTH, 'maxDepth', 1, 1024);
  const maxNodes = optionInteger(options.maxNodes, DEFAULT_MAX_NODES, 'maxNodes', 1, DEFAULT_MAX_HEADER_NODES);
  const opened = openRegularFile(fs, resolved, fs.constants.O_RDONLY, undefined, 'ASAR archive');
  try {
    const fileSize = opened.stat.size;
    if (fileSize < 16) throw new Error('ASAR archive is too small');
    const prefix = readExact(fs, opened.fd, 16, 0, 'ASAR header');
    const sizePickle = prefix.readUInt32LE(0);
    const headerSize = prefix.readUInt32LE(4);
    const payloadSize = prefix.readUInt32LE(8);
    const jsonLength = prefix.readUInt32LE(12);
    if (sizePickle !== 4) {
      throw new Error(`invalid ASAR size pickle: expected 4, got ${sizePickle}`);
    }
    if (headerSize < 8) throw new Error(`invalid ASAR header size: ${headerSize}`);
    if (headerSize > maxHeaderBytes) {
      throw new Error(`ASAR header size ${headerSize} exceeds limit ${maxHeaderBytes}`);
    }
    if (headerSize > fileSize - 8) throw new Error('ASAR header extends beyond end of file');
    if (payloadSize + 4 !== headerSize) throw new Error('invalid ASAR header payload size');
    if (jsonLength > headerSize - 8) throw new Error('ASAR header JSON exceeds declared header size');
    if (headerSize - 8 - jsonLength > 3) throw new Error('invalid ASAR header padding');
    if (jsonLength === 0 || jsonLength > maxHeaderBytes) throw new Error('invalid ASAR header JSON length');
    const dataOffset = 8 + headerSize;
    const dataSize = fileSize - dataOffset;
    const jsonBuffer = readExact(fs, opened.fd, jsonLength, 16, 'ASAR header JSON');
    let jsonText;
    try {
      jsonText = new TextDecoder('utf-8', { fatal: true }).decode(jsonBuffer);
    } catch {
      throw new Error('ASAR header JSON is not valid UTF-8');
    }
    let header;
    try {
      header = JSON.parse(jsonText);
    } catch (err) {
      throw new Error(`invalid ASAR header JSON: ${messageOf(err)}`);
    }
    const validated = validateHeaderTree(header, { dataSize, maxDepth, maxNodes });
    return {
      ok: true,
      asarPath: resolved,
      fileSize,
      header,
      headerSize,
      dataOffset,
      dataSize,
      entries: validated.entries,
      counts: validated.counts,
    };
  } finally {
    closeQuietly(fs, opened.fd);
  }
}

function inspectInternal(fs, resourcesDir) {
  if (typeof resourcesDir !== 'string' || resourcesDir.trim().length === 0 || resourcesDir.includes('\0')) {
    return {
      result: {
        ok: false,
        resourcesDir: typeof resourcesDir === 'string' ? resourcesDir : '',
        asarPath: null,
        appDir: null,
        origBackup: null,
        sealed: false,
        unpacked: false,
        state: 'none',
        note: 'resourcesDir must be a non-empty path string without NUL bytes',
      },
      hadEmptyApp: false,
      origBackupExists: false,
    };
  }
  const resources = path.resolve(resourcesDir);
  const asarPath = path.join(resources, ASAR_NAME);
  const appDir = path.join(resources, APP_NAME);
  const origBackup = path.join(resources, ORIGINAL_BACKUP_NAME);
  const base = {
    ok: false,
    resourcesDir: resources,
    asarPath,
    appDir,
    origBackup,
    sealed: false,
    unpacked: false,
    state: 'none',
  };
  const unsafe = (note) => ({
    result: { ...base, state: 'conflict', note },
    hadEmptyApp: false,
    origBackupExists: false,
  });
  let rootStat;
  try {
    rootStat = lstatIfExists(fs, resources);
  } catch (err) {
    return { result: { ...base, note: `unable to inspect resources directory: ${messageOf(err)}` }, hadEmptyApp: false, origBackupExists: false };
  }
  if (!rootStat) return { result: { ...base, note: `resources directory does not exist: ${resources}` }, hadEmptyApp: false, origBackupExists: false };
  if (rootStat.isSymbolicLink()) return unsafe('resourcesDir is a symbolic link; refusing to follow it');
  if (!rootStat.isDirectory()) return { result: { ...base, note: `resourcesDir is not a directory: ${resources}` }, hadEmptyApp: false, origBackupExists: false };

  let asarStat;
  let appStat;
  let backupStat;
  try {
    asarStat = lstatIfExists(fs, asarPath);
    appStat = lstatIfExists(fs, appDir);
    backupStat = lstatIfExists(fs, origBackup);
  } catch (err) {
    return unsafe(`unable to inspect resources layout: ${messageOf(err)}`);
  }
  if (asarStat) {
    if (asarStat.isSymbolicLink()) return unsafe('app.asar is a symbolic link; refusing to follow it');
    if (!asarStat.isFile()) return unsafe('app.asar exists but is not a regular file');
  }
  let appEmpty = false;
  if (appStat) {
    if (appStat.isSymbolicLink()) return unsafe('app is a symbolic link; refusing to follow it');
    if (!appStat.isDirectory()) return unsafe('app exists but is not a directory');
    try {
      appEmpty = fs.readdirSync(appDir).length === 0;
    } catch (err) {
      return unsafe(`unable to read app directory: ${messageOf(err)}`);
    }
  }
  let origBackupExists = false;
  if (backupStat) {
    if (backupStat.isSymbolicLink()) return unsafe(`${ORIGINAL_BACKUP_NAME} is a symbolic link; refusing to follow it`);
    if (!backupStat.isFile()) return unsafe(`${ORIGINAL_BACKUP_NAME} exists but is not a regular file`);
    origBackupExists = true;
  }
  if (asarStat) {
    if (!appStat || appEmpty) {
      return {
        result: {
          ...base,
          ok: true,
          sealed: true,
          unpacked: false,
          state: 'sealed',
          ...(appStat ? { note: 'app exists but is empty; treating the layout as sealed' } : {}),
        },
        hadEmptyApp: Boolean(appStat),
        origBackupExists,
      };
    }
    return {
      result: {
        ...base,
        ok: true,
        sealed: false,
        unpacked: true,
        state: 'conflict',
        note: 'Both app.asar and a non-empty app directory exist; treating the layout as unpacked and preserving app.asar.',
      },
      hadEmptyApp: false,
      origBackupExists,
    };
  }
  if (appStat) {
    return {
      result: { ...base, ok: true, sealed: false, unpacked: true, state: 'unpacked' },
      hadEmptyApp: appEmpty,
      origBackupExists,
    };
  }
  return {
    result: { ...base, ok: true, sealed: false, unpacked: false, state: 'none' },
    hadEmptyApp: false,
    origBackupExists,
  };
}

export function inspectAsar(resourcesDir, options = {}) {
  const opts = options || {};
  try {
    const fs = getFs(opts.fs);
    return inspectInternal(fs, resourcesDir).result;
  } catch (err) {
    const resolved = typeof resourcesDir === 'string' && resourcesDir.length && !resourcesDir.includes('\0')
      ? path.resolve(resourcesDir)
      : resourcesDir;
    const base = typeof resolved === 'string' && path.isAbsolute(resolved)
      ? {
          resourcesDir: resolved,
          asarPath: path.join(resolved, ASAR_NAME),
          appDir: path.join(resolved, APP_NAME),
          origBackup: path.join(resolved, ORIGINAL_BACKUP_NAME),
        }
      : { resourcesDir: resolved ?? '', asarPath: null, appDir: null, origBackup: null };
    return { ok: false, ...base, sealed: false, unpacked: false, state: 'none', note: `inspection failed: ${messageOf(err)}` };
  }
}

export function readAsarHeader(asarPath, options = {}) {
  const opts = options || {};
  const fs = getFs(opts.fs);
  try {
    const parsed = parseAsar(fs, asarPath, opts);
    return {
      ok: true,
      asarPath: parsed.asarPath,
      fileSize: parsed.fileSize,
      header: parsed.header,
      headerSize: parsed.headerSize,
      dataOffset: parsed.dataOffset,
      files: parsed.header.files,
      counts: parsed.counts,
    };
  } catch (err) {
    return { ok: false, asarPath, error: messageOf(err) };
  }
}

function ensureDirectoryChain(fs, rootDir, parts, mode, label) {
  let current = rootDir;
  for (const part of parts) {
    current = path.join(current, part);
    assertChildPath(rootDir, current);
    let stat = lstatIfExists(fs, current);
    if (!stat) {
      try {
        fs.mkdirSync(current, { mode });
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw err;
      }
      stat = fs.lstatSync(current);
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`refusing to traverse symbolic link in ${label}: ${current}`);
    }
    if (!stat.isDirectory()) throw new Error(`${label} path is not a directory: ${current}`);
  }
  return current;
}

function preflightDestination(fs, destRoot, entries) {
  const rootStat = lstatIfExists(fs, destRoot);
  if (!rootStat) return;
  if (rootStat.isSymbolicLink()) {
    throw new Error(`destination is a symbolic link; refusing to follow it: ${destRoot}`);
  }
  if (!rootStat.isDirectory()) throw new Error(`destination is not a directory: ${destRoot}`);
  const checkedDirs = new Set([destRoot]);
  const checkParents = (parts) => {
    let current = destRoot;
    for (const part of parts) {
      current = path.join(current, part);
      if (checkedDirs.has(current)) continue;
      const stat = lstatIfExists(fs, current);
      if (!stat) break;
      if (stat.isSymbolicLink()) {
        throw new Error(`refusing to traverse symbolic link in destination: ${current}`);
      }
      if (!stat.isDirectory()) throw new Error(`destination path is not a directory: ${current}`);
      checkedDirs.add(current);
    }
  };
  for (const entry of entries) {
    const parentParts = entry.type === 'file' ? entry.parts.slice(0, -1) : entry.parts;
    checkParents(parentParts);
    if (entry.type === 'file') {
      const target = path.join(destRoot, ...entry.parts);
      assertChildPath(destRoot, target);
      const stat = lstatIfExists(fs, target);
      if (stat) {
        if (stat.isSymbolicLink()) {
          throw new Error(`refusing to overwrite symbolic link in destination: ${target}`);
        }
        if (!stat.isFile()) throw new Error(`destination path for file is not a regular file: ${target}`);
      }
    }
  }
}

function locateUnpackedSource(fs, asarPath, entry) {
  const root = `${asarPath}.unpacked`;
  const rootStat = lstatIfExists(fs, root);
  if (!rootStat) {
    throw new Error(`unpacked sidecar is missing for ${entry.rel}: expected under ${root}`);
  }
  if (rootStat.isSymbolicLink()) {
    throw new Error(`unpacked sidecar root is a symbolic link; refusing to follow it: ${root}`);
  }
  if (!rootStat.isDirectory()) throw new Error(`unpacked sidecar root is not a directory: ${root}`);
  let current = root;
  for (const part of entry.parts.slice(0, -1)) {
    current = path.join(current, part);
    const stat = lstatIfExists(fs, current);
    if (!stat) throw new Error(`unpacked sidecar is missing for ${entry.rel}`);
    if (stat.isSymbolicLink()) {
      throw new Error(`unpacked sidecar path contains a symbolic link; refusing to follow it: ${current}`);
    }
    if (!stat.isDirectory()) throw new Error(`unpacked sidecar path is not a directory: ${current}`);
  }
  const filePath = path.join(root, ...entry.parts);
  const stat = lstatIfExists(fs, filePath);
  if (!stat) throw new Error(`unpacked sidecar is missing for ${entry.rel}: ${filePath}`);
  if (stat.isSymbolicLink()) {
    throw new Error(`unpacked sidecar file is a symbolic link; refusing to follow it: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`unpacked sidecar entry is not a regular file: ${filePath}`);
  if (stat.size !== entry.size) {
    throw new Error(`unpacked sidecar size mismatch for ${entry.rel}: header ${entry.size}, file ${stat.size}`);
  }
  return { filePath, stat };
}

function writeTargetFile(fs, targetPath, mode, writer) {
  const existing = lstatIfExists(fs, targetPath);
  if (existing) {
    if (existing.isSymbolicLink()) {
      throw new Error(`refusing to overwrite symbolic link in destination: ${targetPath}`);
    }
    if (!existing.isFile()) throw new Error(`destination path is not a regular file: ${targetPath}`);
  }
  const newlyCreated = !existing;
  let fd = null;
  try {
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollowFlag(fs);
    fd = fs.openSync(targetPath, flags, mode);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) throw new Error(`destination is not a regular file: ${targetPath}`);
    const written = writer(fd);
    const finished = fs.fstatSync(fd);
    if (finished.size !== written) {
      throw new Error(`size verification failed for ${targetPath}: expected ${written}, got ${finished.size}`);
    }
    return written;
  } catch (err) {
    closeQuietly(fs, fd);
    fd = null;
    if (newlyCreated) {
      try {
        fs.unlinkSync(targetPath);
      } catch {
        // Preserve the original failure.
      }
    }
    throw err;
  } finally {
    closeQuietly(fs, fd);
  }
}

export function extractAsar(asarPath, destDir, options = {}) {
  const opts = options || {};
  const fs = getFs(opts.fs);
  let destRoot = null;
  let rootCreated = false;
  let filesWritten = 0;
  let bytesWritten = 0;
  try {
    requirePathString(asarPath, 'asarPath');
    requirePathString(destDir, 'destDir');
    const maxFiles = optionInteger(opts.maxFiles, DEFAULT_MAX_FILES, 'maxFiles', 1);
    const maxTotalBytes = optionInteger(opts.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 'maxTotalBytes', 0);
    const parsed = parseAsar(fs, asarPath, opts);
    const fileEntries = parsed.entries.filter((entry) => entry.type === 'file');
    if (fileEntries.length > maxFiles) {
      throw new Error(`ASAR file count ${fileEntries.length} exceeds limit ${maxFiles}`);
    }
    if (parsed.counts.bytes > maxTotalBytes) {
      throw new Error(`ASAR total file size ${parsed.counts.bytes} bytes exceeds limit ${maxTotalBytes}`);
    }
    for (const entry of fileEntries) {
      if (entry.unpacked) locateUnpackedSource(fs, parsed.asarPath, entry);
    }
    destRoot = path.resolve(destDir);
    preflightDestination(fs, destRoot, parsed.entries);
    const archive = openRegularFile(fs, parsed.asarPath, fs.constants.O_RDONLY, undefined, 'ASAR archive');
    try {
      if (archive.stat.size !== parsed.fileSize) {
        throw new Error(`ASAR archive size changed during extraction: expected ${parsed.fileSize}, got ${archive.stat.size}`);
      }
      const rootStat = lstatIfExists(fs, destRoot);
      if (!rootStat) {
        fs.mkdirSync(destRoot, { recursive: true, mode: 0o700 });
        rootCreated = true;
        const createdStat = fs.lstatSync(destRoot);
        if (createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
          throw new Error(`unable to create a safe destination directory: ${destRoot}`);
        }
      }
      for (const entry of parsed.entries) {
        if (entry.type === 'dir') {
          ensureDirectoryChain(fs, destRoot, entry.parts, 0o755, 'destination');
        }
      }
      for (const entry of fileEntries) {
        ensureDirectoryChain(fs, destRoot, entry.parts.slice(0, -1), 0o755, 'destination');
        const target = path.join(destRoot, ...entry.parts);
        assertChildPath(destRoot, target);
        let mode = entry.executable ? 0o755 : 0o644;
        let written;
        if (entry.unpacked) {
          const sidecar = locateUnpackedSource(fs, parsed.asarPath, entry);
          if (sidecar.stat.mode & 0o111) mode = 0o755;
          const source = openRegularFile(fs, sidecar.filePath, fs.constants.O_RDONLY, undefined, 'unpacked sidecar file');
          try {
            if (source.stat.size !== entry.size) {
              throw new Error(`unpacked sidecar size changed for ${entry.rel}`);
            }
            written = writeTargetFile(fs, target, mode, (destinationFd) =>
              copyFdRange(fs, source.fd, 0, entry.size, destinationFd));
          } finally {
            closeQuietly(fs, source.fd);
          }
        } else {
          written = writeTargetFile(fs, target, mode, (destinationFd) =>
            copyFdRange(fs, archive.fd, parsed.dataOffset + entry.offset, entry.size, destinationFd));
        }
        if (written !== entry.size) {
          throw new Error(`extracted size mismatch for ${entry.rel}: expected ${entry.size}, got ${written}`);
        }
        filesWritten += 1;
        bytesWritten += written;
      }
      return { ok: true, files: filesWritten, bytes: bytesWritten, destDir: destRoot, asarPath: parsed.asarPath };
    } finally {
      closeQuietly(fs, archive.fd);
    }
  } catch (err) {
    if (rootCreated && destRoot) {
      try {
        fs.rmSync(destRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Preserve the original failure.
      }
    }
    return {
      ok: false,
      files: filesWritten,
      bytes: bytesWritten,
      ...(destRoot ? { destDir: destRoot } : {}),
      error: messageOf(err),
    };
  }
}

function cleanupDir(fs, directory) {
  try {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    return null;
  } catch (err) {
    return messageOf(err);
  }
}

function createStagingDir(fs, resourcesDir) {
  const staging = fs.mkdtempSync(path.join(resourcesDir, '.qinglan-unpack-'));
  const stat = fs.lstatSync(staging);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('failed to create a safe staging directory');
  }
  return staging;
}

function ensureBackupDirectory(fs, directory) {
  requirePathString(directory, 'backupDir');
  const resolved = path.resolve(directory);
  let stat = lstatIfExists(fs, resolved);
  if (stat) {
    if (stat.isSymbolicLink()) {
      throw new Error(`backupDir is a symbolic link; refusing to follow it: ${resolved}`);
    }
    if (!stat.isDirectory()) throw new Error(`backupDir is not a directory: ${resolved}`);
  } else {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`unable to create a safe backup directory: ${resolved}`);
    }
  }
  return resolved;
}

function chooseBackupCopyPath(backupRoot) {
  return path.join(backupRoot, ASAR_NAME);
}

function formatStamp(date) {
  const pad = (value, width = 2) => String(value).padStart(width, '0');
  return [
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`,
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`,
    pad(date.getUTCMilliseconds(), 3),
  ].join('-');
}

function chooseUniquePath(fs, baseDir, prefix, stamp) {
  for (let index = 0; index < 10000; index += 1) {
    const suffix = index === 0 ? '' : `-${index}`;
    const candidate = path.join(baseDir, `${prefix}${stamp}${suffix}`);
    if (!lstatIfExists(fs, candidate)) return candidate;
  }
  throw new Error('unable to allocate a unique backup directory name');
}

function backupCopyToDirectory(fs, asarPath, original, backupDir) {
  requirePathString(backupDir, 'backupDir');
  const resolved = path.resolve(backupDir);
  if (sameHostPath(resolved, path.dirname(asarPath))) {
    throw new Error('backupDir must not be the resources directory itself');
  }
  const backupRoot = ensureBackupDirectory(fs, resolved);
  const candidate = chooseBackupCopyPath(backupRoot);
  const existing = lstatIfExists(fs, candidate);
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`backup target is not a regular file: ${candidate}`);
    }
    const fingerprint = fingerprintFile(fs, candidate, 'backup file');
    if (fingerprint.size !== original.size || fingerprint.sha256 !== original.sha256) {
      throw new Error('backup target already exists with different content; refusing to overwrite it');
    }
    return candidate;
  }
  let created = false;
  try {
    copyRegularFile(fs, asarPath, candidate, {
      exclusive: true,
      expectedSize: original.size,
      mode: 0o600,
      label: 'backup copy',
    });
    created = true;
    const fingerprint = fingerprintFile(fs, candidate, 'backup copy');
    if (fingerprint.size !== original.size || fingerprint.sha256 !== original.sha256) {
      throw new Error('backup copy verification failed');
    }
    return candidate;
  } catch (err) {
    if (created) {
      try {
        const stat = lstatIfExists(fs, candidate);
        if (stat && stat.isFile() && !stat.isSymbolicLink()) fs.unlinkSync(candidate);
      } catch {
        // Preserve the original failure.
      }
    }
    throw wrapError('backup failed', err);
  }
}

export function unpackSealed(resourcesDir, options = {}) {
  const opts = options || {};
  const fs = getFs(opts.fs);
  let stagingDir = null;
  let files = 0;
  let bytes = 0;
  try {
    const inspected = inspectInternal(fs, resourcesDir);
    const info = inspected.result;
    if (!info.ok) {
      return { ok: false, already: false, movedTo: null, extractedTo: null, files: 0, bytes: 0, error: info.note || 'unable to inspect resources directory' };
    }
    if (info.state === 'unpacked') {
      return { ok: true, already: true, movedTo: null, extractedTo: info.appDir, files: 0, bytes: 0 };
    }
    if (info.state === 'conflict') {
      return { ok: false, already: false, movedTo: null, extractedTo: null, files: 0, bytes: 0, error: 'conflict: both app.asar and a non-empty app directory exist; refusing to unpack' };
    }
    if (info.state === 'none') {
      return { ok: false, already: false, movedTo: null, extractedTo: null, files: 0, bytes: 0, error: 'neither app.asar nor app exists in resourcesDir' };
    }
    const { resourcesDir: resources, asarPath, appDir, origBackup } = info;
    const original = fingerprintFile(fs, asarPath, 'app.asar');
    let origBackupExists = false;
    if (inspected.origBackupExists) {
      const existing = fingerprintFile(fs, origBackup, 'original backup');
      if (existing.size !== original.size || existing.sha256 !== original.sha256) {
        return {
          ok: false,
          already: false,
          movedTo: null,
          extractedTo: null,
          files: 0,
          bytes: 0,
          error: 'existing original backup has different size or SHA-256; refusing to overwrite it',
        };
      }
      origBackupExists = true;
    }
    let backupPath = null;
    if (opts.backupDir !== undefined && opts.backupDir !== null) {
      backupPath = backupCopyToDirectory(fs, asarPath, original, opts.backupDir);
    }
    stagingDir = createStagingDir(fs, resources);
    const extracted = extractAsar(asarPath, stagingDir, {
      fs: opts.fs,
      maxFiles: opts.maxFiles,
      maxTotalBytes: opts.maxTotalBytes,
      maxHeaderBytes: opts.maxHeaderBytes,
      maxDepth: opts.maxDepth,
      maxNodes: opts.maxNodes,
    });
    files = extracted.files || 0;
    bytes = extracted.bytes || 0;
    if (!extracted.ok) {
      const cleanupError = cleanupDir(fs, stagingDir);
      stagingDir = null;
      return {
        ok: false,
        already: false,
        movedTo: null,
        extractedTo: null,
        files,
        bytes,
        error: `extraction failed: ${extracted.error}${cleanupError ? `; staging cleanup failed: ${cleanupError}` : ''}`,
        rolledBack: !cleanupError,
      };
    }
    const layoutNow = inspectInternal(fs, resources).result;
    if (!layoutNow.ok || layoutNow.state !== 'sealed') {
      throw new Error('resources layout changed during unpack; aborting commit');
    }
    if (!origBackupExists) {
      if (lstatIfExists(fs, origBackup)) {
        throw new Error('original backup appeared during unpack; aborting commit');
      }
      const current = fingerprintFile(fs, asarPath, 'app.asar');
      if (current.size !== original.size || current.sha256 !== original.sha256) {
        throw new Error('app.asar changed during unpack; aborting commit');
      }
    } else {
      const currentBackup = fingerprintFile(fs, origBackup, 'original backup');
      if (currentBackup.size !== original.size || currentBackup.sha256 !== original.sha256) {
        throw new Error('original backup changed during unpack; aborting commit');
      }
    }
    const appStat = lstatIfExists(fs, appDir);
    if (appStat) {
      if (appStat.isSymbolicLink() || !appStat.isDirectory()) {
        throw new Error('app path is not a directory; aborting commit');
      }
      if (fs.readdirSync(appDir).length !== 0) {
        throw new Error('app directory is no longer empty; aborting commit');
      }
    }
    let removedEmptyApp = false;
    let movedAsar = false;
    try {
      if (appStat) {
        fs.rmdirSync(appDir);
        removedEmptyApp = true;
      }
      if (!origBackupExists) {
        fs.renameSync(asarPath, origBackup);
        movedAsar = true;
      }
      fs.renameSync(stagingDir, appDir);
      stagingDir = null;
    } catch (err) {
      const rollbackErrors = [];
      if (movedAsar) {
        try {
          fs.renameSync(origBackup, asarPath);
          movedAsar = false;
        } catch (rollbackErr) {
          rollbackErrors.push(`restore app.asar: ${messageOf(rollbackErr)}`);
        }
      }
      if (removedEmptyApp && !lstatIfExists(fs, appDir)) {
        try {
          fs.mkdirSync(appDir, { mode: 0o700 });
        } catch (rollbackErr) {
          rollbackErrors.push(`restore empty app directory: ${messageOf(rollbackErr)}`);
        }
      }
      throw setRollbackErrors(wrapError('commit failed', err), rollbackErrors);
    }
    return {
      ok: true,
      already: false,
      movedTo: origBackup,
      extractedTo: appDir,
      files,
      bytes,
      ...(backupPath ? { backupPath } : {}),
      ...(origBackupExists
        ? {
            keptAsar: true,
            note: 'An identical original backup already existed; app.asar was preserved alongside the unpacked app.',
          }
        : {}),
    };
  } catch (err) {
    let cleanupError = null;
    if (stagingDir) {
      cleanupError = cleanupDir(fs, stagingDir);
      stagingDir = null;
    }
    const rollbackErrors = Array.isArray(err && err.rollbackErrors) ? err.rollbackErrors.slice() : [];
    if (cleanupError) rollbackErrors.push(`staging cleanup: ${cleanupError}`);
    const error = rollbackErrors.length
      ? `${messageOf(err)}; rollback incomplete: ${rollbackErrors.join('; ')}`
      : messageOf(err);
    return {
      ok: false,
      already: false,
      movedTo: null,
      extractedTo: null,
      files,
      bytes,
      error,
      rolledBack: rollbackErrors.length === 0,
      ...(rollbackErrors.length ? { rollbackErrors } : {}),
    };
  }
}

export function restoreSealed(resourcesDir, options = {}) {
  const opts = options || {};
  const fs = getFs(opts.fs);
  const keepUnpackedBackup = opts.keepUnpackedBackup !== false;
  try {
    const info = inspectInternal(fs, resourcesDir).result;
    if (!info.ok) {
      return { ok: false, restored: false, movedUnpackedTo: null, error: info.note || 'unable to inspect resources directory' };
    }
    if (info.state === 'sealed') {
      return { ok: true, already: true, restored: false, movedUnpackedTo: null };
    }
    if (info.state === 'conflict') {
      return { ok: false, restored: false, movedUnpackedTo: null, error: 'conflict: both app.asar and a non-empty app directory exist; refusing to restore' };
    }
    if (info.state === 'none') {
      return { ok: false, restored: false, movedUnpackedTo: null, error: 'no unpacked app directory exists to restore' };
    }
    const { resourcesDir: resources, asarPath, appDir, origBackup } = info;
    if (lstatIfExists(fs, asarPath)) {
      throw new Error('app.asar unexpectedly exists; refusing to restore');
    }
    if (!lstatIfExists(fs, origBackup)) throw new Error(`original backup not found: ${origBackup}`);
    const original = fingerprintFile(fs, origBackup, 'original backup');
    let destBase = resources;
    let prefix = '.qinglan-unpacked-';
    if (opts.backupDir !== undefined && opts.backupDir !== null) {
      requirePathString(opts.backupDir, 'backupDir');
      const resolvedBackupDir = path.resolve(opts.backupDir);
      if (isInsideOrEqualHost(appDir, resolvedBackupDir)) {
        throw new Error('backupDir must not be the app directory or inside it');
      }
      destBase = ensureBackupDirectory(fs, resolvedBackupDir);
      prefix = 'unpacked-';
    }
    const now = opts.now === undefined ? new Date() : new Date(opts.now);
    if (Number.isNaN(now.getTime())) throw new Error('now must be a valid date');
    const stamp = formatStamp(now);
    const rollbackErrors = [];
    let movedUnpackedTo = null;
    let renamedAsar = false;
    try {
      let backupDest = chooseUniquePath(fs, destBase, prefix, stamp);
      try {
        fs.renameSync(appDir, backupDest);
      } catch (err) {
        if (err && err.code === 'EXDEV' && !sameHostPath(destBase, resources)) {
          destBase = resources;
          prefix = '.qinglan-unpacked-';
          backupDest = chooseUniquePath(fs, destBase, prefix, stamp);
          fs.renameSync(appDir, backupDest);
        } else {
          throw err;
        }
      }
      movedUnpackedTo = backupDest;
      try {
        fs.renameSync(origBackup, asarPath);
        renamedAsar = true;
      } catch (err) {
        try {
          fs.renameSync(backupDest, appDir);
          movedUnpackedTo = null;
        } catch (rollbackErr) {
          rollbackErrors.push(`return unpacked app directory: ${messageOf(rollbackErr)}`);
        }
        throw setRollbackErrors(wrapError('restore original app.asar failed', err), rollbackErrors);
      }
      try {
        const restored = fingerprintFile(fs, asarPath, 'restored app.asar');
        if (restored.size !== original.size || restored.sha256 !== original.sha256) {
          throw new Error(
            `restored app.asar verification failed: expected size ${original.size} and SHA-256 ${original.sha256}, ` +
            `got size ${restored.size} and SHA-256 ${restored.sha256}`,
          );
        }
      } catch (err) {
        if (renamedAsar) {
          try {
            fs.renameSync(asarPath, origBackup);
            renamedAsar = false;
          } catch (rollbackErr) {
            rollbackErrors.push(`return original backup: ${messageOf(rollbackErr)}`);
          }
        }
        try {
          fs.renameSync(movedUnpackedTo, appDir);
          movedUnpackedTo = null;
        } catch (rollbackErr) {
          rollbackErrors.push(`return unpacked app directory: ${messageOf(rollbackErr)}`);
        }
        throw setRollbackErrors(wrapError('verification failed', err), rollbackErrors);
      }
      let removedUnpacked = false;
      let cleanupNote = null;
      if (!keepUnpackedBackup) {
        try {
          fs.rmSync(movedUnpackedTo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          removedUnpacked = true;
          movedUnpackedTo = null;
        } catch (err) {
          cleanupNote = `restored app.asar but could not remove the unpacked backup: ${messageOf(err)}`;
        }
      }
      return {
        ok: true,
        restored: true,
        already: false,
        movedUnpackedTo,
        restoredFrom: origBackup,
        appAsarPath: asarPath,
        size: original.size,
        sha256: original.sha256,
        removedUnpacked,
        ...(cleanupNote ? { note: cleanupNote } : {}),
      };
    } catch (err) {
      const errors = Array.isArray(err && err.rollbackErrors) ? err.rollbackErrors.slice() : rollbackErrors.slice();
      const error = errors.length
        ? `${messageOf(err)}; rollback incomplete: ${errors.join('; ')}`
        : messageOf(err);
      return {
        ok: false,
        restored: false,
        movedUnpackedTo: renamedAsar ? null : movedUnpackedTo,
        error,
        rolledBack: errors.length === 0,
        ...(errors.length ? { rollbackErrors: errors } : {}),
      };
    }
  } catch (err) {
    return { ok: false, restored: false, movedUnpackedTo: null, error: messageOf(err) };
  }
}
