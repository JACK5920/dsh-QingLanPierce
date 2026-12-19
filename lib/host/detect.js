// QingLan host locator.
// Finds the installed DeepSeek Harness runtime (unpacked or sealed app.asar),
// without side effects and without throwing on a missing installation.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AI_SCOPE = "@deepseek-ai";
const CLIENT_PACKAGES = [
	"dsh-system-prompt",
	"dsh-tool-fs",
	"dsh-user-approval",
	"dsh-fs-sandbox",
	"dsh-llm",
	"dsh-tools"
];

function statSafe(p) {
	try {
		return fs.statSync(p);
	} catch {
		return null;
	}
}

function isDir(p) {
	const s = statSafe(p);
	return Boolean(s && s.isDirectory());
}

function isFile(p) {
	const s = statSafe(p);
	return Boolean(s && s.isFile());
}

function isReadableDir(p) {
	try {
		fs.accessSync(p, fs.constants.R_OK);
		return true;
	} catch {
		return false;
	}
}

function isWritableDir(p) {
	try {
		fs.accessSync(p, fs.constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

// Host-runtime packages that only exist in the DSH runtime scope. The Electron
// app's own node_modules/@deepseek-ai scope contains only a handful of helper
// packages (cordis, dsh-brand, dsh-error, ...) and no runtime packages, so a
// directory is a host scope only when it carries these runtime markers.
const RUNTIME_SCOPE_MARKERS = [
	"dsh-system-prompt",
	"dsh-tool-fs",
	"dsh-tools",
	"dsh-user-approval",
	"dsh-subagent",
	"dsh-agent-loop",
	"dsh-web-fetch-http",
	"dsh-compaction-basic",
	"dsh-llm"
];

function looksLikeAiScope(dir) {
	if (!isDir(dir)) return false;
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return false;
	}
	const dirs = new Set(entries.filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name));
	const hits = RUNTIME_SCOPE_MARKERS.filter((name) => dirs.has(name)).length;
	if (path.basename(path.resolve(dir)) === AI_SCOPE) return hits >= 1;
	// A plain resources/app directory carries "dsh", "lib", "node_modules" but
	// never several runtime package names directly; require a clear scope shape.
	return hits >= 2;
}

/**
 * Resolve a directory that may be the AI scope itself, an app/dsh dir, a
 * package dir, or a resources dir into node_modules/@deepseek-ai.
 */
export function resolveAiBase(input) {
	if (!input || typeof input !== "string") return null;
	const dir = path.resolve(input);
	if (!isDir(dir)) return null;

	const direct = [
		dir,
		path.join(dir, "node_modules", AI_SCOPE),
		path.join(dir, AI_SCOPE),
		path.join(dir, "app", "dsh", "node_modules", AI_SCOPE),
		path.join(dir, "resources", "app", "dsh", "node_modules", AI_SCOPE),
		path.join(dir, "dsh", "node_modules", AI_SCOPE)
	];
	for (const candidate of direct) {
		if (looksLikeAiScope(candidate)) return path.resolve(candidate);
	}

	// The caller may hand us a single package dir (for example the dsh package).
	const pkgFile = path.join(dir, "package.json");
	if (isFile(pkgFile)) {
		try {
			const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
			if (typeof pkg.name === "string" && pkg.name.startsWith(`${AI_SCOPE}/`)) {
				const parent = path.dirname(dir);
				if (path.basename(parent) === AI_SCOPE) return path.resolve(parent);
			}
		} catch {
			// A malformed manifest is not a host anchor.
		}
	}

	// Walk up a few levels: <dir>/../dsh/node_modules/@deepseek-ai and similar.
	let cursor = dir;
	for (let i = 0; i < 4; i += 1) {
		cursor = path.dirname(cursor);
		if (cursor === path.dirname(cursor)) break;
		const candidate = path.join(cursor, "node_modules", AI_SCOPE);
		if (looksLikeAiScope(candidate)) return path.resolve(candidate);
	}
	return null;
}

function hostChannel(aiBase, resourcesDir) {
	if (aiBase) {
		if (isDir(path.join(aiBase, "dsh-desktop-host"))) return "desktop";
		if (isDir(path.join(aiBase, "dsh-web")) || isDir(path.join(aiBase, "dsh-web-app"))) return "web";
	}
	// An Electron resources layout (app/ or app.asar) is the desktop channel.
	if (resourcesDir && (isDir(path.join(resourcesDir, "app")) || isFile(path.join(resourcesDir, "app.asar")))) return "desktop";
	return "cli";
}

function readVersion(aiBase, resourcesDir, explicitRoot) {
	const candidates = [];
	if (resourcesDir) {
		candidates.push(path.join(resourcesDir, "app", "dsh", "package.json"));
		candidates.push(path.join(resourcesDir, "app", "dsh", "node_modules", AI_SCOPE, "dsh", "package.json"));
	}
	if (aiBase) candidates.push(path.join(aiBase, "dsh", "package.json"));
	if (explicitRoot) {
		candidates.push(path.join(explicitRoot, "package.json"));
		candidates.push(path.join(explicitRoot, "dsh", "package.json"));
	}
	for (const file of candidates) {
		if (!isFile(file)) continue;
		try {
			const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
			if (typeof pkg.version === "string") return pkg.version;
		} catch {
			// try the next manifest
		}
	}
	return null;
}

function resourcesFromAiBase(aiBase) {
	// <resources>/app/dsh/node_modules/@deepseek-ai
	let cursor = aiBase;
	for (let i = 0; i < 4; i += 1) cursor = path.dirname(cursor);
	if (path.basename(path.join(cursor, "app")) === "app" && isDir(path.join(cursor, "app"))) return cursor;
	return null;
}

function candidateResources() {
	const out = [];
	const push = (p) => {
		if (typeof p === "string" && p.length > 0) out.push(path.resolve(p));
	};
	push(process.env.DSH_RESOURCES_DIR);
	if (process.resourcesPath) push(process.resourcesPath);
	const exeDir = path.dirname(process.execPath);
	push(path.join(exeDir, "resources"));
	if (process.env.LOCALAPPDATA) push(path.join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness", "resources"));
	if (process.env.ProgramFiles) push(path.join(process.env.ProgramFiles, "DeepSeek Harness", "resources"));
	// Walk up from cwd looking for a sibling resources dir holding app/dsh.
	let cwd = process.cwd();
	for (let i = 0; i < 5; i += 1) {
		push(path.join(cwd, "resources"));
		const next = path.dirname(cwd);
		if (next === cwd) break;
		cwd = next;
	}
	return [...new Set(out)];
}

/**
 * Locate the installed host.
 * @param {object} [options]
 * @param {string} [options.root] Explicit installation root for tests (may be
 *   the aiBase, an app/dsh dir, or a directory holding node_modules).
 * @param {string} [options.dshHome] Operator home override.
 * @param {string} [options.resourcesDir] Electron resources directory.
 * @param {string} [options.packageRoot] Explicit package/ai scope hint.
 * @returns {object} `{ok:true, ...}` or `{ok:false, error}`.
 */
export function locateHost(options = {}) {
	try {
		const opts = options && typeof options === "object" ? options : {};
		const env = process.env;
		const dshHome = path.resolve(opts.dshHome || env.DSH_HOME || path.join(os.homedir(), ".dsh"));

		let aiBase = null;
		let resourcesDir = opts.resourcesDir ? path.resolve(opts.resourcesDir) : null;
		let explicitRoot = opts.root ? path.resolve(opts.root) : null;
		let sealed = false;
		let asarPath = null;
		let appDir = null;

		// An explicit root/resourcesDir confines detection to that tree: never fall
		// back to environment guesses when the caller pointed at a specific path.
		const confined = Boolean(explicitRoot || resourcesDir);

		// 1. Explicit test/override root wins.
		if (explicitRoot) {
			aiBase = resolveAiBase(explicitRoot);
			if (!aiBase && isFile(path.join(explicitRoot, "app.asar"))) {
				resourcesDir = resourcesDir || explicitRoot;
			}
			if (!aiBase && !resourcesDir) {
				return { ok: false, error: `host installation not found under root: ${explicitRoot}` };
			}
		}

		// 2. Explicit resources directory.
		if (!aiBase && resourcesDir) {
			const appCandidates = [path.join(resourcesDir, "app"), path.join(resourcesDir, "app", "dsh"), resourcesDir];
			for (const candidate of appCandidates) {
				const found = resolveAiBase(candidate);
				if (found) {
					aiBase = found;
					break;
				}
			}
			if (!aiBase && !isFile(path.join(resourcesDir, "app.asar"))) {
				return { ok: false, error: `host installation not found under resourcesDir: ${resourcesDir}` };
			}
		}

		// 3. Explicit ai scope / package root hint.
		if (!aiBase && !confined && opts.packageRoot) aiBase = resolveAiBase(opts.packageRoot);
		if (!aiBase && !confined && env.DSH_INSTALL_DIR) aiBase = resolveAiBase(env.DSH_INSTALL_DIR);
		if (!aiBase && !confined && env.DSH_PACKAGE_ROOT) aiBase = resolveAiBase(env.DSH_PACKAGE_ROOT);

		// 4. Auto discovery through known resource locations.
		if (!aiBase && !resourcesDir && !confined) {
			for (const candidate of candidateResources()) {
				if (!isDir(candidate)) continue;
				const found = resolveAiBase(path.join(candidate, "app")) || resolveAiBase(candidate);
				if (found) {
					aiBase = found;
					resourcesDir = candidate;
					break;
				}
				if (isFile(path.join(candidate, "app.asar"))) {
					resourcesDir = candidate;
					break;
				}
			}
		}

		if (aiBase) {
			if (!resourcesDir) resourcesDir = resourcesFromAiBase(aiBase);
		}

		// Derive sealed layout from the resources dir.
		if (resourcesDir) {
			resourcesDir = path.resolve(resourcesDir);
			appDir = path.join(resourcesDir, "app");
			const candidateAsar = path.join(resourcesDir, "app.asar");
			if (isFile(candidateAsar)) asarPath = candidateAsar;
		}
		if (!appDir && aiBase) {
			// best-effort app dir for unpacked-only trees
			appDir = null;
		}

		const unpacked = Boolean(aiBase && isDir(aiBase) && isReadableDir(aiBase));
		if (!unpacked && asarPath) {
			sealed = true;
			// The unpacked target location is where the engine expects the scope after extraction.
			if (!aiBase) {
				aiBase = path.join(resourcesDir, "app", "dsh", "node_modules", AI_SCOPE);
			}
		}

		if (!unpacked && !sealed) {
			return {
				ok: false,
				error: "host installation not found: pass root/resourcesDir/packageRoot or set DSH_INSTALL_DIR"
			};
		}

		const form = sealed ? "sealed" : "unpacked";
		const channel = hostChannel(unpacked ? aiBase : null, resourcesDir);
		const writableTarget = sealed ? asarPath || resourcesDir : aiBase;
		const writable = Boolean(writableTarget && isWritableDir(path.dirname(writableTarget)) && isWritableDir(sealed ? path.dirname(asarPath) : aiBase));
		// A sealed resources dir is written at its parent (backup aside + rename).
		const writableSealed = sealed ? Boolean(resourcesDir && isWritableDir(resourcesDir) && isWritableDir(path.dirname(resourcesDir))) : false;

		return {
			ok: true,
			root: explicitRoot || resourcesDir || path.dirname(aiBase),
			aiBase: path.resolve(aiBase),
			resourcesDir: resourcesDir || null,
			appDir: appDir || null,
			asarPath: asarPath || null,
			dshHome,
			packageRoot: path.resolve(aiBase),
			surface: channel,
			channel,
			form,
			layout: form,
			sealed,
			unpacked: !sealed,
			available: true,
			writable: sealed ? writableSealed : writable,
			version: readVersion(unpacked ? aiBase : null, resourcesDir, explicitRoot || resourcesFromAiBase(aiBase) || resourcesDir)
		};
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export default locateHost;
