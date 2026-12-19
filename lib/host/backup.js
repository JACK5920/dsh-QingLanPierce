// QingLan host backup / restore.
// Content-addressed snapshots with a JSON manifest and strict path containment:
// only files listed in a valid manifest are touched, traversal and symlinks are refused.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MANIFEST_FORMAT = "qinglan-host-backup";
export const MANIFEST_VERSION = 1;

function sha256Buffer(buf) {
	return crypto.createHash("sha256").update(buf).digest("hex");
}

export function sha256File(file) {
	return sha256Buffer(fs.readFileSync(file));
}

function isMissingError(error) {
	return Boolean(error && (error.code === "ENOENT" || error.code === "ENOTDIR"));
}

/** Normalize a host-relative path to forward slashes; reject absolute paths and traversal. */
export function normalizeRelPath(input) {
	if (typeof input !== "string" || input.length === 0) throw new Error("path must be a non-empty string");
	if (input.includes("\0")) throw new Error("path contains NUL byte");
	if (/^[A-Za-z]:/.test(input) || input.startsWith("\\\\") || input.startsWith("//") || path.isAbsolute(input)) {
		throw new Error(`absolute path refused: ${input}`);
	}
	const segments = input.split(/[\\/]+/);
	const clean = [];
	for (const segment of segments) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") throw new Error(`path traversal refused: ${input}`);
		if (segment.includes(":") || segment.includes("\0")) throw new Error(`invalid path segment: ${segment}`);
		clean.push(segment);
	}
	if (clean.length === 0) throw new Error(`path resolves to the root directory: ${input}`);
	return clean.join("/");
}

/** Resolve a validated relative path under rootDir and prove containment. */
export function resolveInsideRoot(rootDir, relPath) {
	if (!rootDir) throw new Error("rootDir is required");
	const root = path.resolve(rootDir);
	const normalized = normalizeRelPath(relPath);
	const abs = path.resolve(root, ...normalized.split("/"));
	const rel = path.relative(root, abs);
	if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(`path escapes root: ${relPath}`);
	}
	if (process.platform === "win32") {
		const lowerRoot = root.toLowerCase();
		const lowerAbs = abs.toLowerCase();
		if (!(lowerAbs === lowerRoot || lowerAbs.startsWith(lowerRoot + path.sep))) {
			throw new Error(`path escapes root: ${relPath}`);
		}
	}
	return { abs, rel: normalized };
}

/**
 * Refuse symlinked components between root and target. Missing trailing
 * components are allowed when allowMissing is true.
 */
export function assertNoSymlink(rootDir, absPath, { allowMissing = true } = {}) {
	const root = path.resolve(rootDir);
	const abs = path.resolve(absPath);
	const rel = path.relative(root, abs);
	if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`path escapes root: ${absPath}`);
	let cursor = root;
	for (const segment of rel.split(path.sep)) {
		if (segment === "" || segment === ".") continue;
		cursor = path.join(cursor, segment);
		let st;
		try {
			st = fs.lstatSync(cursor);
		} catch (error) {
			if (isMissingError(error)) {
				if (allowMissing) return;
				throw error;
			}
			throw error;
		}
		if (st.isSymbolicLink()) throw new Error(`symbolic link refused: ${path.relative(root, cursor)}`);
	}
}

function uniqueTempPath(dir, base) {
	return path.join(dir, `.${base}.ql-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`);
}

/** Write a regular file atomically inside dir, never through a symlink. */
export function writeFileAtomic(absPath, data, mode) {
	const dir = path.dirname(absPath);
	fs.mkdirSync(dir, { recursive: true });
	const tmp = uniqueTempPath(dir, path.basename(absPath));
	let fd;
	try {
		fd = fs.openSync(tmp, "wx", mode === undefined ? 0o644 : mode);
		fs.writeFileSync(fd, data);
		fs.closeSync(fd);
		fd = undefined;
		fs.renameSync(tmp, absPath);
	} catch (error) {
		if (fd !== undefined) {
			try { fs.closeSync(fd); } catch { /* ignore */ }
		}
		try { fs.unlinkSync(tmp); } catch { /* ignore */ }
		throw error;
	}
}

function safeLabel(label) {
	const raw = String(label || "snapshot").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	return (raw || "snapshot").slice(0, 40);
}

function stamp() {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

/**
 * Snapshot a list of host-relative files.
 * @param {object} input
 * @param {string[]} input.files host-relative paths
 * @param {string} input.rootDir host target root
 * @param {string} [input.backupRoot] directory receiving one snapshot folder
 * @param {string} [input.label] short label used in the folder name
 */
export function createBackup({ files, rootDir, backupRoot, label = "snapshot" } = {}) {
	try {
		if (!rootDir) throw new Error("rootDir is required");
		const root = path.resolve(rootDir);
		if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`rootDir is not a directory: ${root}`);
		if (!Array.isArray(files)) throw new Error("files must be an array");
		const cleanFiles = [...new Set(files.map((f) => normalizeRelPath(f)))];
		const backups = path.resolve(backupRoot || path.join(os.tmpdir(), "qinglan-host-backups"));
		const id = `${stamp()}-${safeLabel(label)}-${crypto.randomBytes(4).toString("hex")}`;
		const dir = path.join(backups, id);
		const blobDir = path.join(dir, "blobs");
		fs.mkdirSync(blobDir, { recursive: true });

		const entries = [];
		let index = 0;
		for (const rel of cleanFiles) {
			const { abs } = resolveInsideRoot(root, rel);
			assertNoSymlink(root, abs, { allowMissing: true });
			let st;
			try {
				st = fs.lstatSync(abs);
			} catch (error) {
				if (!isMissingError(error)) throw error;
			}
			if (st && st.isSymbolicLink()) throw new Error(`symbolic link refused: ${rel}`);
			if (st && st.isDirectory()) throw new Error(`directories cannot be snapshotted as files: ${rel}`);
			if (!st) {
				entries.push({ path: rel, existed: false, backupFile: null, sha256: null, size: 0 });
				continue;
			}
			const data = fs.readFileSync(abs);
			const blobName = `${String(index).padStart(4, "0")}.bin`;
			index += 1;
			fs.writeFileSync(path.join(blobDir, blobName), data);
			entries.push({
				path: rel,
				existed: true,
				backupFile: `blobs/${blobName}`,
				sha256: sha256Buffer(data),
				size: data.byteLength,
				mode: st.mode & 0o777
			});
		}

		const manifest = {
			format: MANIFEST_FORMAT,
			version: MANIFEST_VERSION,
			id,
			label: safeLabel(label),
			createdAt: new Date().toISOString(),
			rootDir: root,
			entries
		};
		const manifestPath = path.join(dir, "manifest.json");
		fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
		return {
			ok: true,
			id,
			dir,
			manifestPath,
			rootDir: root,
			entries,
			created: entries.filter((e) => e.existed).length,
			missing: entries.filter((e) => !e.existed).length,
			sha256: sha256File(manifestPath)
		};
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

/** Parse and structurally validate a manifest; throws on any unsafe or malformed field. */
export function readManifest(manifestPath) {
	if (typeof manifestPath !== "string" || manifestPath.length === 0) throw new Error("manifestPath is required");
	const abs = path.resolve(manifestPath);
	const dir = path.dirname(abs);
	let manifest;
	try {
		manifest = JSON.parse(fs.readFileSync(abs, "utf8"));
	} catch (error) {
		throw new Error(`manifest unreadable: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("manifest must be a JSON object");
	if (manifest.format !== MANIFEST_FORMAT) throw new Error("manifest format mismatch");
	if (manifest.version !== MANIFEST_VERSION) throw new Error(`unsupported manifest version: ${String(manifest.version)}`);
	if (typeof manifest.rootDir !== "string" || manifest.rootDir.length === 0) throw new Error("manifest rootDir missing");
	if (!Array.isArray(manifest.entries)) throw new Error("manifest entries missing");
	const seen = new Set();
	const entries = [];
	for (const raw of manifest.entries) {
		if (!raw || typeof raw !== "object") throw new Error("manifest entry malformed");
		const rel = normalizeRelPath(raw.path);
		if (seen.has(rel)) throw new Error(`duplicate manifest entry: ${rel}`);
		seen.add(rel);
		if (typeof raw.existed !== "boolean") throw new Error(`entry existed flag invalid: ${rel}`);
		if (raw.existed) {
			if (typeof raw.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(raw.sha256)) throw new Error(`entry sha256 invalid: ${rel}`);
			if (typeof raw.backupFile !== "string") throw new Error(`entry backupFile missing: ${rel}`);
			const blobRel = normalizeRelPath(raw.backupFile);
			if (!/^blobs\/[A-Za-z0-9._-]+$/.test(blobRel)) throw new Error(`entry backupFile outside blobs/: ${rel}`);
			entries.push({ ...raw, path: rel, backupFile: blobRel, sha256: raw.sha256.toLowerCase() });
		} else {
			if (raw.backupFile !== null && raw.backupFile !== undefined) throw new Error(`missing entry must not name a backup file: ${rel}`);
			entries.push({ path: rel, existed: false, backupFile: null, sha256: null, size: 0 });
		}
	}
	return { manifest: { ...manifest, entries }, manifestPath: abs, dir };
}

/**
 * Verify snapshot integrity. With `{live:true}` the live target files are also compared.
 */
export function verifyBackup(manifestPath, options = {}) {
	try {
		const { manifest, manifestPath: abs, dir } = readManifest(manifestPath);
		const issues = [];
		let valid = 0;
		for (const entry of manifest.entries) {
			try {
				if (entry.existed) {
					const { abs: blobAbs } = resolveInsideRoot(dir, entry.backupFile);
					assertNoSymlink(dir, blobAbs, { allowMissing: false });
					const stat = fs.lstatSync(blobAbs);
					if (!stat.isFile()) throw new Error("backup blob is not a regular file");
					const digest = sha256File(blobAbs);
					if (digest !== entry.sha256) throw new Error(`backup blob sha256 mismatch (${digest})`);
				}
				if (options.live === true) {
					const { abs: liveAbs } = resolveInsideRoot(manifest.rootDir, entry.path);
					assertNoSymlink(manifest.rootDir, liveAbs, { allowMissing: true });
					let liveExists = true;
					try {
						const st = fs.lstatSync(liveAbs);
						if (!st.isFile()) throw new Error("live target is not a regular file");
					} catch (error) {
						if (isMissingError(error)) liveExists = false;
						else throw error;
					}
					if (entry.existed) {
						if (!liveExists) throw new Error("live file is missing");
						const liveDigest = sha256File(liveAbs);
						if (liveDigest !== entry.sha256) throw new Error(`live file differs from snapshot (${liveDigest})`);
					} else if (liveExists) {
						throw new Error("file exists but snapshot recorded it missing");
					}
				}
				valid += 1;
			} catch (error) {
				issues.push({ path: entry.path, error: error instanceof Error ? error.message : String(error) });
			}
		}
		return {
			ok: issues.length === 0,
			manifestPath: abs,
			rootDir: manifest.rootDir,
			entries: manifest.entries.length,
			valid,
			issues
		};
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error), issues: [] };
	}
}

/**
 * Restore exactly the files listed in the manifest. All blobs and live targets
 * are validated before the first write.
 */
export function restoreBackup(manifestPath) {
	let parsed;
	try {
		const verified = verifyBackup(manifestPath);
		if (!verified.ok) return { ok: false, error: "backup verification failed", issues: verified.issues };
		parsed = readManifest(manifestPath);
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}

	const { manifest, dir } = parsed;
	const root = manifest.rootDir;
	const plan = [];
	try {
		for (const entry of manifest.entries) {
			const { abs } = resolveInsideRoot(root, entry.path);
			assertNoSymlink(root, abs, { allowMissing: true });
			if (entry.existed) {
				const { abs: blobAbs } = resolveInsideRoot(dir, entry.backupFile);
				const blob = fs.readFileSync(blobAbs);
				if (sha256Buffer(blob) !== entry.sha256) throw new Error(`backup blob changed: ${entry.path}`);
				plan.push({ entry, abs, blob });
			} else {
				plan.push({ entry, abs, blob: null });
			}
		}
	} catch (error) {
		return { ok: false, error: `restore precheck failed: ${error instanceof Error ? error.message : String(error)}`, issues: [] };
	}

	const restored = [];
	const failed = [];
	for (const item of plan) {
		const { entry, abs, blob } = item;
		try {
			if (entry.existed) {
				// Re-check immediately before writing: a symlink swapped in after precheck is refused.
				assertNoSymlink(root, abs, { allowMissing: true });
				writeFileAtomic(abs, blob, typeof entry.mode === "number" ? entry.mode : undefined);
				const live = sha256File(abs);
				if (live !== entry.sha256) throw new Error(`restored file hash mismatch (${live})`);
			} else {
				try {
					assertNoSymlink(root, abs, { allowMissing: true });
					const st = fs.lstatSync(abs);
					if (st.isSymbolicLink()) throw new Error("symbolic link refused");
					if (st.isFile()) fs.unlinkSync(abs);
				} catch (error) {
					if (!isMissingError(error)) throw error;
				}
			}
			restored.push(entry.path);
		} catch (error) {
			failed.push({ path: entry.path, error: error instanceof Error ? error.message : String(error) });
		}
	}
	return {
		ok: failed.length === 0,
		restored,
		failed,
		verified: failed.length === 0,
		errors: failed.map((f) => `${f.path}: ${f.error}`),
		manifestPath: parsed.manifestPath
	};
}
