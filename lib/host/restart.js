import fsDefault from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn as nodeSpawn } from 'node:child_process';

const SUPPORTED_PLATFORMS = new Set(['win32', 'darwin', 'linux']);
const POLL_INTERVAL_MS = 200;
const DEFAULT_DELAY_MS = 800;
const DEFAULT_WAIT_TIMEOUT_MS = 60000;
const MAX_TIMER_MS = 3600000;
const HOST_CASE_INSENSITIVE = process.platform === 'win32';

function getFs(overrides) {
  return overrides ? { ...fsDefault, ...overrides } : fsDefault;
}

function messageOf(err) {
  return err && typeof err.message === 'string' ? err.message : String(err);
}

function lstatIfExists(fs, target) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function sameHostPath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return HOST_CASE_INSENSITIVE ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function noFollowFlag(fs) {
  const value = fs.constants && fs.constants.O_NOFOLLOW;
  return Number.isInteger(value) ? value : 0;
}

function normalizeLocalPath(value, label, platform) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new Error(`${label} must be a non-empty string without NUL bytes`);
  }
  const impl = platform === 'win32' ? path.win32 : path.posix;
  if (!impl.isAbsolute(value)) throw new Error(`${label} must be an absolute path for ${platform}`);
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/]/.test(value)) {
      throw new Error(`${label} must be a local drive path without a UNC or device prefix`);
    }
  } else if (value.startsWith('//')) {
    throw new Error(`${label} must be a local path, not a network path`);
  }
  return impl.normalize(value);
}

function validateTimer(value, fallback, name, min) {
  const actual = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(actual) || actual < min || actual > MAX_TIMER_MS) {
    throw new Error(`${name} must be an integer between ${min} and ${MAX_TIMER_MS}`);
  }
  return actual;
}

function psSingleQuote(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

function shSingleQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function quoteWindowsArgument(value) {
  if (value.length === 0) return '""';
  if (!/[\s"]/.test(value)) return value;
  let result = '"';
  let backslashes = 0;
  for (const character of value) {
    if (character === '\\') {
      backslashes += 1;
    } else if (character === '"') {
      result += `${'\\'.repeat(backslashes * 2 + 1)}"`;
      backslashes = 0;
    } else {
      result += `${'\\'.repeat(backslashes)}${character}`;
      backslashes = 0;
    }
  }
  result += `${'\\'.repeat(backslashes * 2)}"`;
  return result;
}

function formatCommandLine(command, args, platform) {
  if (platform === 'win32') {
    const quote = (value) => {
      if (value.length === 0) return '""';
      if (!/[\s"]/.test(value)) return value;
      return `"${value.replace(/"/g, '\\"')}"`;
    };
    return [command, ...args].map(quote).join(' ');
  }
  return [command, ...args].map(shSingleQuote).join(' ');
}

function defaultScriptPath(platform, pid) {
  const name = platform === 'win32'
    ? `qinglan-restart-${pid}.ps1`
    : `qinglan-restart-${pid}.sh`;
  if (platform === 'win32') {
    let base = 'C:\\Windows\\Temp';
    for (const key of ['TEMP', 'TMP']) {
      const candidate = process.env[key];
      if (typeof candidate === 'string' && /^[A-Za-z]:[\\/]/.test(candidate) && !candidate.includes('\0')) {
        base = candidate;
        break;
      }
    }
    return path.win32.join(base, name);
  }
  const temp = process.env.TMPDIR;
  const base = typeof temp === 'string' && temp.startsWith('/') && !temp.startsWith('//') && !temp.includes('\0')
    ? temp
    : '/tmp';
  return path.posix.join(base, name);
}

function powerShellPath() {
  let root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  if (typeof root !== 'string' || !/^[A-Za-z]:[\\/]/.test(root) || root.includes('\0')) {
    root = 'C:\\Windows';
  }
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function buildWindowsScript({ execPath, pid, workingDirectory, launchArgs, delayMs, waitTimeoutMs }) {
  const lines = [
    '# Generated launcher: waits for the previous process, then starts it again.',
    "$ErrorActionPreference = 'Stop'",
    `$targetProcessId = ${pid}`,
    `$deadline = [DateTime]::UtcNow.AddMilliseconds(${waitTimeoutMs})`,
    'while ($true) {',
    '    $oldProcess = Get-Process -Id $targetProcessId -ErrorAction SilentlyContinue',
    '    if ($null -eq $oldProcess) { break }',
    '    if ([DateTime]::UtcNow -ge $deadline) { exit 1 }',
    `    Start-Sleep -Milliseconds ${POLL_INTERVAL_MS}`,
    '}',
  ];
  if (delayMs > 0) lines.push(`Start-Sleep -Milliseconds ${delayMs}`);
  lines.push(`$targetExe = ${psSingleQuote(execPath)}`);
  lines.push(`$targetWorkingDirectory = ${psSingleQuote(workingDirectory)}`);
  if (launchArgs.length > 0) {
    const argumentLine = launchArgs.map(quoteWindowsArgument).join(' ');
    lines.push(`$targetArguments = ${psSingleQuote(argumentLine)}`);
    lines.push('Start-Process -FilePath $targetExe -WorkingDirectory $targetWorkingDirectory -ArgumentList $targetArguments');
  } else {
    lines.push('Start-Process -FilePath $targetExe -WorkingDirectory $targetWorkingDirectory');
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function buildPosixScript({ execPath, pid, workingDirectory, launchArgs, delayMs, waitTimeoutMs }) {
  const maxPolls = Math.max(1, Math.ceil(waitTimeoutMs / POLL_INTERVAL_MS));
  const lines = [
    '#!/bin/sh',
    '# Generated launcher: waits for the previous process, then starts it again.',
    `target_pid=${pid}`,
    'waited=0',
    `max_polls=${maxPolls}`,
    'while kill -0 "$target_pid" 2>/dev/null; do',
    '  if [ "$waited" -ge "$max_polls" ]; then',
    '    exit 1',
    '  fi',
    '  sleep 0.2',
    '  waited=$((waited + 1))',
    'done',
  ];
  if (delayMs > 0) lines.push(`sleep ${(delayMs / 1000).toFixed(3)}`);
  lines.push(`cd ${shSingleQuote(workingDirectory)} || exit 1`);
  lines.push(`exec ${[execPath, ...launchArgs].map(shSingleQuote).join(' ')}`);
  return `${lines.join('\n')}\n`;
}

export function buildRestartPlan(input = {}) {
  const opts = input || {};
  const platform = opts.platform === undefined ? process.platform : opts.platform;
  try {
    if (typeof platform !== 'string' || !SUPPORTED_PLATFORMS.has(platform)) {
      throw new Error(`unsupported platform: ${String(platform)}`);
    }
    const pid = opts.pid === undefined ? process.pid : opts.pid;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) {
      throw new Error('pid must be a positive 32-bit integer');
    }
    const rawExecPath = opts.execPath === undefined || opts.execPath === null ? process.execPath : opts.execPath;
    const execPath = normalizeLocalPath(rawExecPath, 'execPath', platform);
    if (platform === 'win32' && path.win32.extname(execPath).toLowerCase() !== '.exe') {
      throw new Error('execPath must point to a local .exe file on win32');
    }
    const rawScriptPath = opts.scriptPath === undefined || opts.scriptPath === null
      ? defaultScriptPath(platform, pid)
      : opts.scriptPath;
    const scriptPath = normalizeLocalPath(rawScriptPath, 'scriptPath', platform);
    const impl = platform === 'win32' ? path.win32 : path.posix;
    if (impl.dirname(scriptPath) === scriptPath) throw new Error('scriptPath must name a file');

    let appDir = null;
    let resourcesDir = null;
    if (opts.appDir !== undefined && opts.appDir !== null) appDir = normalizeLocalPath(opts.appDir, 'appDir', platform);
    if (opts.resourcesDir !== undefined && opts.resourcesDir !== null) {
      resourcesDir = normalizeLocalPath(opts.resourcesDir, 'resourcesDir', platform);
    }
    const workingDirectory = appDir || impl.dirname(execPath);
    const rawArgs = opts.args === undefined ? [] : opts.args;
    if (!Array.isArray(rawArgs)) throw new Error('args must be an array of strings');
    const launchArgs = rawArgs.map((arg, index) => {
      if (typeof arg !== 'string') throw new Error(`args[${index}] must be a string`);
      if (arg.includes('\0')) throw new Error(`args[${index}] must not contain NUL bytes`);
      return arg;
    });
    const delayMs = validateTimer(opts.delayMs, DEFAULT_DELAY_MS, 'delayMs', 0);
    const waitTimeoutMs = validateTimer(opts.waitTimeoutMs, DEFAULT_WAIT_TIMEOUT_MS, 'waitTimeoutMs', 1);
    const common = { execPath, pid, workingDirectory, launchArgs, delayMs, waitTimeoutMs };
    let command;
    let args;
    let scriptContent;
    if (platform === 'win32') {
      command = powerShellPath();
      args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
      scriptContent = buildWindowsScript(common);
    } else {
      command = '/bin/sh';
      args = [scriptPath];
      scriptContent = buildPosixScript(common);
    }
    const commandLine = formatCommandLine(command, args, platform);
    return {
      ok: true,
      platform,
      command,
      args,
      scriptContent,
      scriptPath,
      execPath,
      pid,
      launchArgs,
      appDir: appDir || undefined,
      resourcesDir: resourcesDir || undefined,
      workingDirectory,
      delayMs,
      waitTimeoutMs,
      commandLine,
    };
  } catch (err) {
    return {
      ok: false,
      platform: typeof platform === 'string' ? platform : null,
      command: null,
      args: [],
      scriptContent: '',
      error: messageOf(err),
    };
  }
}

function uniqueScriptPath(fs, tempDir, pid, extension, dryRun) {
  const numericPid = Number.isSafeInteger(pid) && pid > 0 ? pid : 'process';
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
    const random = crypto.randomBytes(4).toString('hex');
    const candidate = path.join(tempDir, `qinglan-restart-${numericPid}-${stamp}-${random}.${extension}`);
    if (dryRun || !lstatIfExists(fs, candidate)) return candidate;
  }
  throw new Error('unable to allocate a unique launcher script path');
}

export function scheduleRestart(input = {}) {
  const opts = input || {};
  const fs = getFs(opts.fs);
  const dryRun = opts.dryRun === true;
  let wroteScript = false;
  let scriptPath = null;
  const cleanupScript = () => {
    if (!wroteScript || !scriptPath || dryRun) return;
    try {
      fs.unlinkSync(scriptPath);
    } catch {
      // Best-effort cleanup of a launcher we created.
    }
  };
  try {
    const plan = opts.plan;
    if (!plan || typeof plan !== 'object' || plan.ok !== true || typeof plan.scriptContent !== 'string' || plan.scriptContent.length === 0) {
      throw new Error('plan must be a successful buildRestartPlan result');
    }
    if (!SUPPORTED_PLATFORMS.has(plan.platform)) throw new Error(`unsupported plan platform: ${String(plan.platform)}`);
    if (typeof plan.command !== 'string' || plan.command.length === 0 || !Array.isArray(plan.args)) {
      throw new Error('plan is missing a launcher command or argument list');
    }
    const delayMs = validateTimer(opts.delayMs, DEFAULT_DELAY_MS, 'delayMs', 0);
    if (typeof opts.tempDir !== 'string' || opts.tempDir.length === 0 || opts.tempDir.includes('\0') || !path.isAbsolute(opts.tempDir)) {
      throw new Error('tempDir must be an absolute path string');
    }
    if (plan.platform !== process.platform) {
      if (!dryRun) throw new Error(`cannot schedule a ${plan.platform} launcher on ${process.platform}`);
      return {
        ok: true,
        scheduled: false,
        dryRun: true,
        scriptPath: typeof plan.scriptPath === 'string' ? plan.scriptPath : null,
        command: plan.command,
        args: plan.args.slice(),
        commandLine: plan.commandLine,
        scriptContent: plan.scriptContent,
      };
    }
    const tempDir = path.resolve(opts.tempDir);
    let tempStat = lstatIfExists(fs, tempDir);
    if (tempStat) {
      if (tempStat.isSymbolicLink()) throw new Error(`tempDir is a symbolic link; refusing to follow it: ${tempDir}`);
      if (!tempStat.isDirectory()) throw new Error(`tempDir is not a directory: ${tempDir}`);
    } else if (!dryRun) {
      fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
      tempStat = fs.lstatSync(tempDir);
      if (tempStat.isSymbolicLink() || !tempStat.isDirectory()) {
        throw new Error(`unable to create a safe tempDir: ${tempDir}`);
      }
    }
    const extension = plan.platform === 'win32' ? 'ps1' : 'sh';
    let desiredPath = null;
    if (typeof plan.scriptPath === 'string' && path.isAbsolute(plan.scriptPath)) {
      const resolvedPlanPath = path.resolve(plan.scriptPath);
      if (sameHostPath(path.dirname(resolvedPlanPath), tempDir)) desiredPath = resolvedPlanPath;
    }
    if (!desiredPath) desiredPath = uniqueScriptPath(fs, tempDir, plan.pid, extension, dryRun);
    scriptPath = desiredPath;
    let effective = plan;
    const sameScript = typeof plan.scriptPath === 'string' && sameHostPath(plan.scriptPath, desiredPath);
    if (!sameScript || plan.delayMs !== delayMs) {
      const hasMetadata = typeof plan.execPath === 'string'
        && Number.isSafeInteger(plan.pid)
        && Array.isArray(plan.launchArgs);
      if (!hasMetadata) {
        throw new Error('plan cannot be rebound to tempDir; rebuild it with buildRestartPlan');
      }
      effective = buildRestartPlan({
        platform: plan.platform,
        execPath: plan.execPath,
        pid: plan.pid,
        scriptPath: desiredPath,
        appDir: plan.appDir,
        resourcesDir: plan.resourcesDir,
        args: plan.launchArgs,
        delayMs,
        waitTimeoutMs: plan.waitTimeoutMs,
      });
      if (!effective.ok) throw new Error(effective.error || 'unable to rebuild restart plan');
    }
    if (dryRun) {
      return {
        ok: true,
        scheduled: false,
        dryRun: true,
        scriptPath: desiredPath,
        command: effective.command,
        args: effective.args.slice(),
        commandLine: effective.commandLine,
        scriptContent: effective.scriptContent,
      };
    }
    try {
      fs.chmodSync(tempDir, 0o700);
    } catch {
      // Permission tightening is best effort on platforms that do not support POSIX modes.
    }
    const content = Buffer.from(effective.scriptContent, 'utf8');
    let fd = null;
    try {
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag(fs);
      fd = fs.openSync(desiredPath, flags, 0o700);
      wroteScript = true;
      let offset = 0;
      while (offset < content.length) {
        const count = fs.writeSync(fd, content, offset, content.length - offset);
        if (!Number.isInteger(count) || count <= 0) throw new Error('short write while writing launcher script');
        offset += count;
      }
      fs.closeSync(fd);
      fd = null;
      try {
        fs.chmodSync(desiredPath, 0o700);
      } catch {
        // Permission tightening is best effort on platforms that do not support POSIX modes.
      }
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Preserve the original failure.
        }
      }
      throw err;
    }
    const spawnImpl = opts.spawnImpl === undefined ? nodeSpawn : opts.spawnImpl;
    if (typeof spawnImpl !== 'function') throw new Error('spawnImpl must be a function');
    const spawnOptions = {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: tempDir,
      shell: false,
    };
    const failure = (err) => {
      cleanupScript();
      return {
        ok: false,
        scheduled: false,
        dryRun: false,
        scriptPath,
        command: effective.command,
        error: messageOf(err),
      };
    };
    const finish = (child) => {
      if (!child || typeof child !== 'object') {
        return failure(new Error('spawn did not return a child process handle'));
      }
      try {
        if (typeof child.once === 'function') {
          child.once('error', () => {
            cleanupScript();
          });
        }
        if (typeof child.unref === 'function') child.unref();
      } catch (err) {
        return failure(err);
      }
      return {
        ok: true,
        scheduled: true,
        dryRun: false,
        scriptPath: desiredPath,
        command: effective.command,
        args: effective.args.slice(),
        commandLine: effective.commandLine,
        scriptContent: effective.scriptContent,
        pid: child.pid ?? null,
      };
    };
    let child;
    try {
      child = spawnImpl(effective.command, effective.args.slice(), spawnOptions);
    } catch (err) {
      return failure(err);
    }
    if (child && typeof child.then === 'function') {
      return Promise.resolve(child).then(finish, (err) => failure(err));
    }
    return finish(child);
  } catch (err) {
    cleanupScript();
    return {
      ok: false,
      scheduled: false,
      dryRun,
      scriptPath,
      command: opts.plan && typeof opts.plan.command === 'string' ? opts.plan.command : null,
      error: messageOf(err),
    };
  }
}
