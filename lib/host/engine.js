// QingLan host cleaning engine.
// Read-only status/plan; apply only on explicit confirmation, with full snapshots,
// post-write verification and automatic rollback on any failure.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { locateHost } from "./detect.js";
import {
	assertNoSymlink,
	createBackup,
	normalizeRelPath,
	readManifest,
	resolveInsideRoot,
	restoreBackup,
	sha256File,
	verifyBackup,
	writeFileAtomic
} from "./backup.js";
import { PATCHES, getPatch } from "./registry.js";

export const STATE_FORMAT = "qinglan-host-state";
export const STATE_VERSION = 1;

function sha256Text(text) {
	return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function nowIso() {
	return new Date().toISOString();
}

function stableHostInfo(host) {
	return {
		root: host.root,
		aiBase: host.aiBase,
		resourcesDir: host.resourcesDir,
		appDir: host.appDir,
		asarPath: host.asarPath,
		dshHome: host.dshHome,
		surface: host.surface,
		channel: host.channel,
		form: host.form,
		layout: host.layout,
		sealed: host.sealed,
		unpacked: host.unpacked,
		available: host.available,
		writable: host.writable,
		version: host.version
	};
}

function globSegmentToRegExp(segment) {
	const escaped = segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
	return new RegExp(`^${escaped}$`);
}

function hasGlob(pattern) {
	return /[*?[\]{}]/.test(pattern);
}

function isMissing(error) {
	return Boolean(error && (error.code === "ENOENT" || error.code === "ENOTDIR"));
}

/**
 * Expand one registry target under aiBase. Refuses traversal, paths outside
 * aiBase, and any symlink component. Returns `{files, unsafe, missing}` where
 * `files` are `{rel, abs}` regular files.
 */
export function expandTarget(aiBase, target) {
	const root = path.resolve(aiBase);
	const relPattern = normalizeRelPath(target);
	const files = [];
	const unsafe = [];
	const unresolved = [];

	if (!hasGlob(relPattern)) {
		const { abs, rel } = resolveInsideRoot(root, relPattern);
		try {
			assertNoSymlink(root, abs, { allowMissing: true });
		} catch (error) {
			unsafe.push({ rel, error: error.message });
			return { files, unsafe, unresolved };
		}
		let st;
		try {
			st = fs.lstatSync(abs);
		} catch (error) {
			if (isMissing(error)) {
				unresolved.push(rel);
				return { files, unsafe, unresolved };
			}
			throw error;
		}
		if (st.isSymbolicLink()) {
			unsafe.push({ rel, error: "symbolic link refused" });
		} else if (st.isFile()) {
			files.push({ rel, abs });
		} else {
			unresolved.push(rel);
		}
		return { files, unsafe, unresolved };
	}

	const segments = relPattern.split("/");
	let frontier = [{ rel: "", abs: root }];
	for (const segment of segments) {
		const next = [];
		for (const current of frontier) {
			if (segment === "**") {
				const walk = (dirAbs, dirRel) => {
					let entries;
					try {
						entries = fs.readdirSync(dirAbs, { withFileTypes: true });
					} catch {
						return;
					}
					for (const entry of entries) {
						const childAbs = path.join(dirAbs, entry.name);
						const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
						if (entry.isSymbolicLink()) {
							unsafe.push({ rel: childRel, error: "symbolic link refused during glob" });
							continue;
						}
						if (entry.isDirectory()) walk(childAbs, childRel);
						else if (entry.isFile()) next.push({ rel: childRel, abs: childAbs });
					}
				};
				walk(current.abs, current.rel);
				next.push(current);
			} else if (/[*?]/.test(segment)) {
				const rx = globSegmentToRegExp(segment);
				let entries;
				try {
					entries = fs.readdirSync(current.abs, { withFileTypes: true });
				} catch {
					continue;
				}
				for (const entry of entries) {
					if (!rx.test(entry.name)) continue;
					const childAbs = path.join(current.abs, entry.name);
					const childRel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
					if (entry.isSymbolicLink()) {
						unsafe.push({ rel: childRel, error: "symbolic link refused during glob" });
						continue;
					}
					next.push({ rel: childRel, abs: childAbs });
				}
			} else {
				const childAbs = path.resolve(current.abs, segment);
				const childRel = current.rel ? `${current.rel}/${segment}` : segment;
				// Lexical containment guard for literal segments.
				const relCheck = path.relative(root, childAbs);
				if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
					unsafe.push({ rel: childRel, error: "path escapes host root" });
					continue;
				}
				try {
					const st = fs.lstatSync(childAbs);
					if (st.isSymbolicLink()) {
						unsafe.push({ rel: childRel, error: "symbolic link refused" });
						continue;
					}
					if (st.isDirectory() || st.isFile() || st.isSymbolicLink()) next.push({ rel: childRel, abs: childAbs });
				} catch (error) {
					if (isMissing(error)) continue;
					throw error;
				}
			}
		}
		frontier = next;
	}
	for (const item of frontier) {
		if (item.rel === "") continue;
		try {
			const st = fs.lstatSync(item.abs);
			if (st.isFile()) files.push({ rel: item.rel, abs: item.abs });
		} catch {
			// vanished during scan
		}
	}
	// De-duplicate.
	const seen = new Set();
	const unique = files.filter((f) => (seen.has(f.rel) ? false : (seen.add(f.rel), true)));
	return { files: unique, unsafe, unresolved };
}

/**
 * Create a host manager. No file is modified until apply({confirmed:true}).
 * @param {object} [options]
 * @param {string} [options.root] explicit installation root (tests)
 * @param {string} [options.resourcesDir] explicit resources directory
 * @param {string} [options.dshHome] operator home for state/backups
 * @param {string} [options.packageRoot] explicit package root hint
 * @param {string} [options.backupRoot] snapshot root (default <dshHome>/qinglan-host/backups)
 * @param {string} [options.stateDir] state directory (default <dshHome>/qinglan-host)
 * @param {boolean} [options.dryRun] make apply() behave as a read-only plan
 * @param {boolean} [options.includeHighRisk] include high-risk patches by default
 * @param {string[]} [options.enabledPatchIds] extra explicitly enabled ids
 * @param {object[]} [options.patches] registry override (internal/tests)
 */
export function createHostManager(options = {}) {
	const opts = options && typeof options === "object" ? options : {};
	const registry = Array.isArray(opts.patches) ? opts.patches : PATCHES;
	const registryById = new Map(registry.map((p) => [p.id, p]));
	const hostOptions = {
		root: opts.root,
		resourcesDir: opts.resourcesDir,
		dshHome: opts.dshHome,
		packageRoot: opts.packageRoot
	};
	const dshHome = path.resolve(opts.dshHome || process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || ".", ".dsh"));
	const stateDir = path.resolve(opts.stateDir || path.join(dshHome, "qinglan-host"));
	const statePath = path.join(stateDir, "state.json");
	const backupRoot = path.resolve(opts.backupRoot || path.join(stateDir, "backups"));
	const asarBackupDir = path.join(stateDir, "asar-backup");

	function emptyState() {
		return {
			format: STATE_FORMAT,
			version: STATE_VERSION,
			createdAt: nowIso(),
			updatedAt: nowIso(),
			dshHome,
			host: null,
			patchEnabled: {},
			asar: null,
			entries: []
		};
	}

	function loadState({ strict = false } = {}) {
		if (!fs.existsSync(statePath)) return emptyState();
		try {
			const raw = JSON.parse(fs.readFileSync(statePath, "utf8"));
			if (!raw || typeof raw !== "object" || raw.format !== STATE_FORMAT || raw.version !== STATE_VERSION) {
				throw new Error("unsupported state format or version");
			}
			return {
				...emptyState(),
				...raw,
				patchEnabled: raw.patchEnabled && typeof raw.patchEnabled === "object" ? { ...raw.patchEnabled } : {},
				entries: Array.isArray(raw.entries) ? raw.entries : []
			};
		} catch (error) {
			if (strict) throw new Error(`state unreadable: ${error instanceof Error ? error.message : String(error)}`);
			return null;
		}
	}

	function saveState(state) {
		state.updatedAt = nowIso();
		if (!state.createdAt) state.createdAt = state.updatedAt;
		fs.mkdirSync(stateDir, { recursive: true });
		writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`, 0o644);
	}

	function locate() {
		return locateHost(hostOptions);
	}

	function isEnabledByDefault(patch, state, includeHighRisk) {
		const stored = state && state.patchEnabled ? state.patchEnabled[patch.id] : undefined;
		if (stored === false) return false;
		if (includeHighRisk) return true;
		if (stored === true) return true;
		if (patch.risk === "high") {
			return Array.isArray(opts.enabledPatchIds) && opts.enabledPatchIds.includes(patch.id);
		}
		return patch.defaultEnabled !== false;
	}

	function resolveSelection(state, callOpts) {
		const includeHighRisk = callOpts.includeHighRisk ?? opts.includeHighRisk ?? false;
		if (Array.isArray(callOpts.patchIds)) {
			const ids = [...new Set(callOpts.patchIds)];
			for (const id of ids) {
				if (!registryById.has(id)) return { error: `unknown patch id: ${id}` };
				const patch = registryById.get(id);
				const stored = state && state.patchEnabled ? state.patchEnabled[id] : undefined;
				if (stored === false) return { error: `patch is disabled by operator: ${id}` };
				if (patch.risk === "high" && !includeHighRisk && stored !== true) {
					return { error: `high-risk patch ${id} requires includeHighRisk:true or an explicit host-toggle` };
				}
			}
			return { includeHighRisk, ids, explicit: true };
		}
		const ids = registry.filter((p) => isEnabledByDefault(p, state, includeHighRisk)).map((p) => p.id);
		return { includeHighRisk, ids, explicit: false };
	}

	/**
	 * Read-only evaluation of every registry patch on the current host files.
	 * Returns per-patch states plus cached file contents.
	 */
	function evaluate(host) {
		const fileCache = new Map();
		function readFile(rel) {
			if (!fileCache.has(rel)) fileCache.set(rel, fs.readFileSync(path.join(host.aiBase, ...rel.split("/")), "utf8"));
			return fileCache.get(rel);
		}
		const items = [];
		for (const patch of registry) {
			let anyFile = false;
			let anyUnsafe = false;
			let matchedAny = false;
			let changedAny = false;
			let appliedAny = false;
			const targetFiles = [];
			const unsafeReasons = [];
			for (const target of patch.targets) {
				const expanded = expandTarget(host.aiBase, target);
				if (expanded.unsafe.length > 0) {
					anyUnsafe = true;
					for (const u of expanded.unsafe) unsafeReasons.push(`${u.rel}: ${u.error}`);
				}
				for (const f of expanded.files) {
					anyFile = true;
					targetFiles.push(f);
					const result = patch.apply(readFile(f.rel), { patchId: patch.id, rel: f.rel, host });
					if (result.matched) matchedAny = true;
					if (result.matched && result.changed) changedAny = true;
					if (result.matched && !result.changed) appliedAny = true;
				}
			}
			let state;
			let reason = null;
			if (anyUnsafe && !anyFile) {
				state = "skipped";
				reason = "unsafe-path";
			} else if (!anyFile) {
				state = "skipped";
				reason = "target-missing";
			} else if (matchedAny && changedAny) {
				state = "pending";
			} else if (appliedAny) {
				state = "applied";
			} else {
				state = "pending";
				reason = "anchor-not-found";
			}
			items.push({
				id: patch.id,
				name: patch.name,
				group: patch.group,
				groupLabel: patch.groupLabel ?? patch.group,
				risk: patch.risk,
				defaultEnabled: patch.defaultEnabled !== false,
				description: patch.description ?? "",
				caution: patch.caution ?? "",
				targets: [...patch.targets],
				files: targetFiles.map((f) => f.rel),
				state,
				reason,
				anchorMatched: matchedAny,
				appliedAny,
				unsafe: unsafeReasons
			});
		}
		return { items, fileCache };
	}

	function publicState(state) {
		if (!state) return { exists: fs.existsSync(statePath), readable: false, path: statePath };
		return {
			exists: fs.existsSync(statePath),
			readable: true,
			path: statePath,
			backupRoot,
			patchEnabled: { ...state.patchEnabled },
			entries: state.entries.map((e) => ({ manifestPath: e.manifestPath, backupId: e.backupId, files: (e.files || []).map((f) => f.path) })),
			asar: state.asar || null
		};
	}

	/** Read-only status of the host and every patch. */
	function status() {
		const host = locate();
		if (!host.ok) return { ok: false, error: host.error, patches: [], summary: null, restartRequired: false };
		const state = loadState();
		if (host.sealed) {
			const patches = registry.map((patch) => ({
				id: patch.id,
				name: patch.name,
				group: patch.group,
				groupLabel: patch.groupLabel ?? patch.group,
				risk: patch.risk,
				defaultEnabled: patch.defaultEnabled !== false,
				enabled: isEnabledByDefault(patch, state, false),
				targets: [...patch.targets],
				files: [],
				state: "skipped",
				reason: "sealed-asar-requires-unpack",
				anchorMatched: false
			}));
			return {
				ok: true,
				host: stableHostInfo(host),
				patches,
				summary: {
					total: patches.length,
					standard: patches.filter((p) => p.risk === "standard").length,
					high: patches.filter((p) => p.risk === "high").length,
					applied: 0,
					pending: 0,
					skipped: patches.length,
					matched: 0,
					standardMatched: 0,
					highMatched: 0,
					enabled: patches.filter((p) => p.enabled).length
				},
				state: publicState(state),
				needsUnpack: true,
				restartRequired: false
			};
		}
		const { items } = evaluate(host);
		const patches = items.map((item) => ({ ...item, enabled: isEnabledByDefault(registryById.get(item.id), state, false) }));
		const count = (pred) => patches.filter(pred).length;
		const summary = {
			total: patches.length,
			standard: count((p) => p.risk === "standard"),
			high: count((p) => p.risk === "high"),
			applied: count((p) => p.state === "applied"),
			pending: count((p) => p.state === "pending"),
			skipped: count((p) => p.state === "skipped"),
			matched: count((p) => p.state === "applied" || (p.state === "pending" && p.anchorMatched)),
			standardMatched: count((p) => p.risk === "standard" && (p.state === "applied" || (p.state === "pending" && p.anchorMatched))),
			highMatched: count((p) => p.risk === "high" && (p.state === "applied" || (p.state === "pending" && p.anchorMatched))),
			enabled: count((p) => p.enabled)
		};
		return {
			ok: true,
			host: stableHostInfo(host),
			patches,
			summary,
			state: publicState(state),
			restartRequired: summary.applied > 0
		};
	}

	/** Read-only plan: which patches would be applied to which files, with before/after hashes. */
	function plan(callOpts = {}) {
		const host = locate();
		if (!host.ok) return { ok: false, error: host.error, dryRun: true, items: [], changes: [], files: [], summary: null };
		const state = loadState() || emptyState();
		const selection = resolveSelection(state, callOpts);
		if (selection.error) return { ok: false, error: selection.error, dryRun: true };
		const selectedSet = new Set(selection.ids);

		if (host.sealed) {
			const items = registry.map((patch) => ({
				id: patch.id,
				name: patch.name,
				group: patch.group,
				groupLabel: patch.groupLabel ?? patch.group,
				risk: patch.risk,
				selected: selectedSet.has(patch.id),
				state: selectedSet.has(patch.id) ? "skipped" : "skipped",
				reason: "sealed-asar-requires-unpack",
				anchorMatched: false,
				files: []
			}));
			return {
				ok: true,
				dryRun: true,
				host: stableHostInfo(host),
				sealed: true,
				needsUnpack: true,
				selected: [...selectedSet],
				items,
				changes: [],
				files: [],
				summary: {
					selected: selectedSet.size,
					toApply: 0,
					alreadyApplied: 0,
					skipped: selectedSet.size,
					unmatched: 0,
					files: 0,
					needsUnpack: true
				},
				restartRequired: false,
				note: "sealed app.asar: apply({confirmed:true}) calls asar.unpackSealed(resourcesDir,{backupDir}) before patching"
			};
		}

		const { items: evaluated, fileCache } = evaluate(host);
		const items = evaluated.map((item) => ({ ...item, selected: selectedSet.has(item.id) }));
		const toApply = items.filter((item) => item.selected && item.state === "pending" && item.anchorMatched);
		const alreadyApplied = items.filter((item) => item.selected && item.state === "applied");
		const skipped = items.filter((item) => item.selected && !toApply.includes(item) && !alreadyApplied.includes(item));

		// Simulate per-file application in registry order.
		const applyIds = new Set(toApply.map((item) => item.id));
		const perFile = new Map();
		for (const patch of registry) {
			if (!applyIds.has(patch.id)) continue;
			for (const target of patch.targets) {
				const expanded = expandTarget(host.aiBase, target);
				for (const f of expanded.files) {
					if (!perFile.has(f.rel)) perFile.set(f.rel, []);
					perFile.get(f.rel).push(patch);
				}
			}
		}
		const changes = [];
		for (const [rel, patchList] of perFile) {
			const beforeText = fileCache.get(rel) ?? fs.readFileSync(path.join(host.aiBase, ...rel.split("/")), "utf8");
			let text = beforeText;
			const applied = [];
			for (const patch of patchList) {
				const r = patch.apply(text, { patchId: patch.id, rel, host });
				if (r.matched && r.changed) {
					text = r.text;
					applied.push(patch.id);
				}
			}
			if (applied.length === 0) continue;
			changes.push({
				path: rel,
				patches: applied,
				beforeSha256: sha256Text(beforeText),
				afterSha256: sha256Text(text),
				bytesBefore: Buffer.byteLength(beforeText, "utf8"),
				bytesAfter: Buffer.byteLength(text, "utf8")
			});
		}
		changes.sort((a, b) => a.path.localeCompare(b.path));
		const summary = {
			selected: selectedSet.size,
			toApply: toApply.length,
			alreadyApplied: alreadyApplied.length,
			skipped: skipped.length,
			unmatched: skipped.filter((s) => s.reason === "anchor-not-found").length,
			files: changes.length,
			needsUnpack: false
		};
		return {
			ok: true,
			dryRun: true,
			host: stableHostInfo(host),
			sealed: false,
			selected: [...selectedSet],
			includeHighRisk: selection.includeHighRisk,
			items,
			changes,
			files: changes,
			summary,
			restartRequired: (toApply.length + alreadyApplied.length) > 0
		};
	}

	async function loadAsarModule() {
		try {
			const mod = await import("./asar.js");
			if (!mod || typeof mod.unpackSealed !== "function" || typeof mod.restoreSealed !== "function") return null;
			return mod;
		} catch {
			return null;
		}
	}

	/**
	 * Apply selected patches. Requires `{confirmed:true}`; dryRun option turns
	 * this into plan(). Backups are created before any write; any failure rolls
	 * every touched file back to its snapshot.
	 */
	async function apply(callOpts = {}) {
		if (opts.dryRun === true) {
			const p = plan(callOpts);
			return { ...p, applied: false, dryRun: true };
		}
		if (callOpts.confirmed !== true) {
			return { ok: false, applied: false, code: "CONFIRMATION_REQUIRED", error: "explicit confirmation required: call apply({confirmed:true})" };
		}
		let host = locate();
		if (!host.ok) return { ok: false, applied: false, error: host.error };

		let asarMod = null;
		let asarInfo = null;
		const restoreSealedIfNeeded = async () => {
			if (!asarInfo || !asarMod) return { ok: true, skipped: true };
			try {
				const res = await asarMod.restoreSealed(asarInfo.resourcesDir, { backupDir: asarInfo.backupDir });
				return res;
			} catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
		};

		if (host.sealed) {
			asarMod = await loadAsarModule();
			if (!asarMod) return { ok: false, applied: false, error: "asar module unavailable" };
			// Every unpack run owns a fresh backup directory: old app.asar copies from previous
			// host versions must never block a later upgrade (and remain available for audit).
			const versionTag = String(host.version || "unknown").replace(/[^A-Za-z0-9._-]/g, "_");
			const runAsarBackupDir = path.join(asarBackupDir, `run-${versionTag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
			let unpacked;
			try {
				unpacked = await asarMod.unpackSealed(host.resourcesDir, { backupDir: runAsarBackupDir });
			} catch (error) {
				return { ok: false, applied: false, error: `asar unpack failed: ${error instanceof Error ? error.message : String(error)}` };
			}
			if (!unpacked || unpacked.ok !== true) {
				return { ok: false, applied: false, error: unpacked?.error || "asar unpack failed" };
			}
			asarInfo = {
				unpacked: true,
				resourcesDir: host.resourcesDir,
				backupDir: runAsarBackupDir,
				movedTo: unpacked.movedTo ?? null,
				extractedTo: unpacked.extractedTo ?? null,
				unpackedAt: nowIso()
			};
			host = locate();
			if (!host.ok || host.sealed) {
				await restoreSealedIfNeeded();
				return { ok: false, applied: false, error: "host is still sealed after unpack" };
			}
		}

		const stateBefore = loadState();
		if (!stateBefore) {
			await restoreSealedIfNeeded();
			return { ok: false, applied: false, error: "state file is unreadable; run revert or repair the state before applying" };
		}
		const selection = resolveSelection(stateBefore, callOpts);
		if (selection.error) {
			await restoreSealedIfNeeded();
			return { ok: false, applied: false, error: selection.error };
		}
		const selectedSet = new Set(selection.ids);
		let evaluated;
		let fileCache;
		try {
			({ items: evaluated, fileCache } = evaluate(host));
		} catch (error) {
			const sealed = await restoreSealedIfNeeded();
			return { ok: false, applied: false, error: `evaluate failed: ${error instanceof Error ? error.message : String(error)}`, rolledBack: sealed?.ok === true, rollback: { restore: null, sealed } };
		}
		const selectedItems = evaluated.filter((item) => selectedSet.has(item.id));
		const toApply = selectedItems.filter((item) => item.state === "pending" && item.anchorMatched);
		const alreadyApplied = selectedItems.filter((item) => item.state === "applied");
		const skipped = selectedItems.filter((item) => !toApply.includes(item) && !alreadyApplied.includes(item));

		const applyIds = new Set(toApply.map((item) => item.id));
		if (applyIds.size === 0) {
			const sealedResult = await restoreSealedIfNeeded();
			if (sealedResult && sealedResult.ok === false) {
				return { ok: false, applied: false, error: `failed to re-seal host after no-op apply: ${sealedResult.error || "unknown error"}`, rollback: { restore: null, sealed: sealedResult }, ...(asarInfo ? { asar: { ...asarInfo, restored: false } } : {}) };
			}
			return {
				ok: true,
				applied: false,
				upToDate: true,
				host: stableHostInfo(host),
				appliedPatches: [],
				alreadyApplied: alreadyApplied.map((i) => i.id),
				skipped: skipped.map((i) => ({ id: i.id, reason: i.reason })),
				summary: { selected: selectedSet.size, applied: 0, alreadyApplied: alreadyApplied.length, skipped: skipped.length, files: 0 },
				restartRequired: alreadyApplied.length > 0,
				...(asarInfo ? { asar: { ...asarInfo, restored: sealedResult?.ok === true } } : {})
			};
		}

		try {
			// Collect files that will actually change, in registry order.
			const perFile = new Map();
			for (const patch of registry) {
				if (!applyIds.has(patch.id)) continue;
				for (const target of patch.targets) {
					const expanded = expandTarget(host.aiBase, target);
					if (expanded.unsafe.length > 0) throw new Error(`unsafe target for ${patch.id}: ${expanded.unsafe.map((u) => u.error).join("; ")}`);
					for (const f of expanded.files) {
						if (!perFile.has(f.rel)) perFile.set(f.rel, []);
						perFile.get(f.rel).push(patch);
					}
				}
			}
			const planned = [];
			for (const [rel, patchList] of [...perFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
				const { abs } = resolveInsideRoot(host.aiBase, rel);
				assertNoSymlink(host.aiBase, abs, { allowMissing: false });
				const st = fs.lstatSync(abs);
				if (!st.isFile()) throw new Error(`target is not a regular file: ${rel}`);
				const beforeText = fileCache.get(rel) ?? fs.readFileSync(abs, "utf8");
				let text = beforeText;
				const appliedIds = [];
				for (const patch of patchList) {
					const r = patch.apply(text, { patchId: patch.id, rel, host });
					if (r.matched && r.changed) {
						text = r.text;
						appliedIds.push(patch.id);
					}
				}
				if (appliedIds.length === 0) continue;
				if (text === beforeText) continue;
				planned.push({
					rel,
					abs,
					mode: st.mode & 0o777,
					beforeText,
					afterText: text,
					beforeSha256: sha256Text(beforeText),
					afterSha256: sha256Text(text),
					patches: appliedIds
				});
			}
			if (planned.length === 0) {
				const sealedResult = await restoreSealedIfNeeded();
				if (sealedResult && sealedResult.ok === false) {
					return { ok: false, applied: false, error: `failed to re-seal host after planning: ${sealedResult.error || "unknown error"}`, rollback: { restore: null, sealed: sealedResult }, ...(asarInfo ? { asar: { ...asarInfo, restored: false } } : {}) };
				}
				return { ok: true, applied: false, upToDate: true, host: stableHostInfo(host), appliedPatches: [], alreadyApplied: alreadyApplied.map((i) => i.id), skipped: skipped.map((i) => ({ id: i.id, reason: i.reason })), summary: { selected: selectedSet.size, applied: 0, alreadyApplied: alreadyApplied.length, skipped: skipped.length, files: 0 }, restartRequired: alreadyApplied.length > 0, ...(asarInfo ? { asar: { ...asarInfo, restored: sealedResult?.ok === true } } : {}) };
			}

			const backup = createBackup({ files: planned.map((p) => p.rel), rootDir: host.aiBase, backupRoot, label: "apply" });
			if (!backup.ok) {
				await restoreSealedIfNeeded();
				return { ok: false, applied: false, error: `backup failed: ${backup.error}` };
			}

			const failAndRollback = async (message) => {
				const rollback = restoreBackup(backup.manifestPath);
				let rolledBack = rollback.ok === true;
				const hashes = [];
				for (const item of planned) {
					try {
						const live = sha256File(item.abs);
						hashes.push({ path: item.rel, sha256: live, matchesOriginal: live === item.beforeSha256 });
						if (live !== item.beforeSha256) rolledBack = false;
					} catch (error) {
						hashes.push({ path: item.rel, error: error instanceof Error ? error.message : String(error) });
						rolledBack = false;
					}
				}
				const sealed = await restoreSealedIfNeeded();
				return {
					ok: false,
					applied: false,
					error: message,
					rolledBack,
					rollback: { restore: rollback, hashes, sealed }
				};
			};

			try {
				for (const item of planned) {
					assertNoSymlink(host.aiBase, item.abs, { allowMissing: false });
					writeFileAtomic(item.abs, Buffer.from(item.afterText, "utf8"), item.mode);
				}
				// Read back: bytes must match and every applied patch must now be idempotent.
				for (const item of planned) {
					const liveText = fs.readFileSync(item.abs, "utf8");
					const liveSha = sha256Text(liveText);
					if (liveSha !== item.afterSha256) throw new Error(`read-back hash mismatch for ${item.rel}`);
					for (const patchId of item.patches) {
						const patch = registryById.get(patchId);
						const check = patch.apply(liveText, { patchId, rel: item.rel, host });
						if (!check.matched || check.changed) throw new Error(`patch ${patchId} is not idempotent on ${item.rel} after write`);
					}
				}
			} catch (error) {
				return await failAndRollback(`apply failed and was rolled back: ${error instanceof Error ? error.message : String(error)}`);
			}

			// Persist state; if this fails, roll back every file so no unbacked change remains.
			try {
				const state = loadState();
				if (!state) throw new Error("state became unreadable during apply");
				state.host = stableHostInfo(host);
				if (asarInfo) state.asar = asarInfo;
				state.entries.push({
					manifestPath: backup.manifestPath,
					backupId: backup.id,
					createdAt: nowIso(),
					files: backup.entries.map((e) => ({ path: e.path, existed: e.existed, sha256: e.sha256 })),
					patches: [...new Set(planned.flatMap((p) => p.patches))]
				});
				saveState(state);
			} catch (error) {
				return await failAndRollback(`state write failed and was rolled back: ${error instanceof Error ? error.message : String(error)}`);
			}

			return {
				ok: true,
				applied: true,
				host: stableHostInfo(host),
				backup: {
					id: backup.id,
					dir: backup.dir,
					manifestPath: backup.manifestPath,
					sha256: backup.sha256,
					entries: backup.entries
				},
				files: planned.map((item) => ({
					path: item.rel,
					patches: item.patches,
					beforeSha256: item.beforeSha256,
					afterSha256: item.afterSha256
				})),
				appliedPatches: planned.flatMap((item) => item.patches),
				alreadyApplied: alreadyApplied.map((i) => i.id),
				skipped: skipped.map((i) => ({ id: i.id, reason: i.reason })),
				summary: {
					selected: selectedSet.size,
					applied: planned.flatMap((item) => item.patches).length,
					alreadyApplied: alreadyApplied.length,
					skipped: skipped.length,
					files: planned.length
				},
				restartRequired: true,
				...(asarInfo ? { asar: asarInfo } : {})
			};
		} catch (error) {
			// Errors before a backup exists: nothing was written yet, restore sealed if unpacked.
			const sealed = await restoreSealedIfNeeded();
			return { ok: false, applied: false, error: error instanceof Error ? error.message : String(error), rolledBack: sealed?.ok === true, rollback: { restore: null, sealed } };
		}
	}

	/** Restore every snapshot recorded in state, newest first, then clear state. */
	async function revert() {
		let state;
		try {
			state = loadState({ strict: true });
		} catch (error) {
			return { ok: false, reverted: false, error: error instanceof Error ? error.message : String(error) };
		}
		if (!fs.existsSync(statePath)) return { ok: true, reverted: false, reason: "no state", restoredFiles: [] };
		if (state.entries.length === 0 && !state.asar) {
			try { fs.unlinkSync(statePath); } catch { /* ignore */ }
			return { ok: true, reverted: false, reason: "nothing to restore", stateCleared: true, restoredFiles: [] };
		}
		// Pre-verify every manifest before touching any live file.
		const currentHost = locate();
		if (!currentHost.ok) return { ok: false, reverted: false, error: currentHost.error || "host not found" };
		const expectedRoot = path.resolve(currentHost.aiBase);
		for (const entry of state.entries) {
			const v = verifyBackup(entry.manifestPath);
			if (!v.ok) return { ok: false, reverted: false, error: `backup verification failed: ${entry.manifestPath}`, issues: v.issues };
			let manifestRoot;
			try {
				manifestRoot = path.resolve(readManifest(entry.manifestPath).manifest.rootDir);
			} catch (error) {
				return { ok: false, reverted: false, error: `manifest unreadable: ${entry.manifestPath}` };
			}
			if (manifestRoot !== expectedRoot) {
				return { ok: false, reverted: false, error: `manifest root mismatch: ${entry.manifestPath}` };
			}
		}
		const restoredFiles = [];
		const restoredManifests = [];
		for (const entry of [...state.entries].reverse()) {
			const result = restoreBackup(entry.manifestPath);
			if (!result.ok) {
				return { ok: false, reverted: false, error: result.error || "restore failed", restoredFiles, restoredManifests, issues: result.issues ?? result.failed ?? [] };
			}
			restoredFiles.push(...result.restored);
			restoredManifests.push(entry.manifestPath);
		}
		let sealed = null;
		if (state.asar && state.asar.unpacked === true) {
			if (path.resolve(state.asar.resourcesDir || "") !== path.resolve(currentHost.resourcesDir || "")) {
				return { ok: false, reverted: false, error: "asar backup target does not match the current host", restoredFiles, restoredManifests, stateCleared: false };
			}
			const asarMod = await loadAsarModule();
			if (!asarMod) return { ok: false, reverted: false, error: "asar module unavailable", restoredFiles, restoredManifests, stateCleared: false };
			try {
				sealed = await asarMod.restoreSealed(state.asar.resourcesDir, { backupDir: state.asar.backupDir });
			} catch (error) {
				return { ok: false, reverted: false, error: `sealed restore failed: ${error instanceof Error ? error.message : String(error)}`, restoredFiles, restoredManifests, stateCleared: false };
			}
			if (!sealed || sealed.ok !== true) {
				return { ok: false, reverted: false, error: sealed?.error || "sealed restore failed", restoredFiles, restoredManifests, stateCleared: false };
			}
		}
		try {
			fs.unlinkSync(statePath);
		} catch (error) {
			return { ok: false, reverted: true, error: `files restored but state cleanup failed: ${error instanceof Error ? error.message : String(error)}`, restoredFiles, restoredManifests, stateCleared: false };
		}
		return {
			ok: true,
			reverted: true,
			restoredFiles: [...new Set(restoredFiles)],
			restoredManifests,
			sealedRestored: sealed ? sealed.ok === true : null,
			stateCleared: true,
			restartRequired: true
		};
	}

	/** Persist an explicit on/off switch for any patch (high-risk patches are off unless enabled here). */
	function setPatchEnabled(id, enabled) {
		const patch = registryById.get(id) || getPatch(id);
		if (!patch) return { ok: false, error: `unknown patch id: ${id}` };
		if (typeof enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
		try {
			const state = loadState();
			if (!state) return { ok: false, error: "state file is unreadable; repair it before changing switches" };
			state.patchEnabled[id] = enabled;
			saveState(state);
			return { ok: true, id, enabled, persisted: true, statePath };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	function getState() {
		return publicState(loadState());
	}

	return { status, plan, apply, revert, setPatchEnabled, getState, paths: { stateDir, statePath, backupRoot, asarBackupDir } };
}

export default createHostManager;
