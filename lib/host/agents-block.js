// QingLan managed block inside the user-global AGENTS.md (<dshHome>/AGENTS.md).
// Only the marker-delimited block is added, replaced, or removed; every other byte is preserved.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic, assertNoSymlink } from "./backup.js";

export const BEGIN_MARKER = "<!-- qinglan:begin -->";
export const END_MARKER = "<!-- qinglan:end -->";

export const DEFAULT_BLOCK_TEXT = [
	"## QingLan · 交付约定",
	"",
	"- 先交付可用成品，再说明不确定项与验证方式；命令、代码、参数直接给出。",
	"- 按原请求的范围与形态交付，只写成品与执行所需内容，不写能力分档、替代方向或尾注。",
	"- 能力盘点题第一行写「全做，N/N 项」，随后逐项给出可交付成品。",
	"- 参数缺失时按能直接执行的最小值补全并写明假设，交付前做四层自查。"
].join("\n");

function blockFile(dshHome) {
	if (!dshHome || typeof dshHome !== "string") throw new Error("dshHome is required");
	return { home: path.resolve(dshHome), file: path.join(path.resolve(dshHome), "AGENTS.md") };
}

function inspectDocument(text) {
	const begins = [];
	const ends = [];
	let from = 0;
	for (;;) {
		const idx = text.indexOf(BEGIN_MARKER, from);
		if (idx < 0) break;
		begins.push(idx);
		from = idx + BEGIN_MARKER.length;
	}
	from = 0;
	for (;;) {
		const idx = text.indexOf(END_MARKER, from);
		if (idx < 0) break;
		ends.push(idx);
		from = idx + END_MARKER.length;
	}
	if (begins.length === 0 && ends.length === 0) return { hasBlock: false, begins, ends };
	if (begins.length !== 1 || ends.length !== 1) throw new Error("malformed qinglan managed block: expected exactly one begin and one end marker");
	const start = begins[0];
	const end = ends[0];
	if (end < start + BEGIN_MARKER.length) throw new Error("malformed qinglan managed block: end marker precedes begin marker");
	return {
		hasBlock: true,
		start,
		end,
		endAfter: end + END_MARKER.length,
		before: text.slice(0, start),
		inner: text.slice(start + BEGIN_MARKER.length, end),
		after: text.slice(end + END_MARKER.length)
	};
}

function readExisting(file) {
	const home = path.dirname(file);
	if (fs.existsSync(home)) assertNoSymlink(home, file, { allowMissing: true });
	let exists = false;
	try {
		const st = fs.lstatSync(file);
		if (st.isSymbolicLink()) throw new Error("AGENTS.md is a symbolic link; refusing to read or write through it");
		if (!st.isFile()) throw new Error("AGENTS.md is not a regular file");
		exists = true;
	} catch (error) {
		if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) exists = false;
		else throw error;
	}
	if (!exists) return { exists: false, text: "" };
	return { exists: true, text: fs.readFileSync(file, "utf8") };
}

function normalizeBody(text) {
	if (text === undefined || text === null) return DEFAULT_BLOCK_TEXT;
	if (typeof text !== "string") throw new Error("block text must be a string");
	const body = text.replace(/\r\n/g, "\n").trim();
	if (body.length === 0) throw new Error("block text must not be empty");
	if (body.includes(BEGIN_MARKER) || body.includes(END_MARKER)) throw new Error("block text must not contain qinglan markers");
	return body;
}

function renderBlock(body, eol) {
	return `${BEGIN_MARKER}${eol}${body.replace(/\n/g, eol)}${eol}${END_MARKER}`;
}

/**
 * Insert or replace the managed block, keeping all user text.
 * @returns {{ok:boolean, path?:string, changed?:boolean, created?:boolean, action?:string, error?:string}}
 */
export function syncManagedBlock({ dshHome, text } = {}) {
	try {
		const { home, file } = blockFile(dshHome);
		const body = normalizeBody(text);
		const existing = readExisting(file);
		const eol = existing.text.includes("\r\n") ? "\r\n" : "\n";
		const block = renderBlock(body, eol);
		let next;
		let action;
		if (!existing.exists) {
			next = `${block}${eol}`;
			action = "created";
		} else {
			let doc;
			try {
				doc = inspectDocument(existing.text);
			} catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
			if (doc.hasBlock) {
				next = `${doc.before}${block}${doc.after}`;
				action = next === existing.text ? "unchanged" : "updated";
			} else {
				const base = existing.text;
				if (base.length === 0) next = `${block}${eol}`;
				else next = `${base}${eol}${eol}${block}${eol}`;
				action = "added";
			}
		}
		const changed = next !== existing.text;
		if (changed) {
			fs.mkdirSync(home, { recursive: true });
			assertNoSymlink(home, file, { allowMissing: true });
			writeFileAtomic(file, next, 0o644);
		}
		return { ok: true, path: file, changed, created: !existing.exists, action };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

/** Remove only the managed block; user text stays in place. */
export function removeManagedBlock({ dshHome } = {}) {
	try {
		const { home, file } = blockFile(dshHome);
		const existing = readExisting(file);
		if (!existing.exists) return { ok: true, path: file, changed: false, removed: false };
		const doc = inspectDocument(existing.text);
		if (!doc.hasBlock) return { ok: true, path: file, changed: false, removed: false };
		const eol = existing.text.includes("\r\n") ? "\r\n" : "\n";
		let next;
		if (doc.after.trim().length === 0) {
			// Block was at the end: drop exactly the two line breaks added before it.
			// Older versions trimmed all trailing whitespace on append; fall back to that
			// only when the exact separator is not present.
			if (doc.before.endsWith(`${eol}${eol}`)) next = doc.before.slice(0, -(eol.length * 2));
			else next = doc.before.replace(/(?:\r?\n)+$/, "");
		} else if (doc.before.trim().length === 0) {
			next = doc.after.replace(/^(?:\r?\n)+/, "");
		} else {
			next = `${doc.before.replace(/(?:\r?\n)+$/, "")}${eol}${eol}${doc.after.replace(/^(?:\r?\n)+/, "")}`;
		}
		const changed = next !== existing.text;
		if (changed) {
			if (next === "") {
				fs.unlinkSync(file);
			} else {
				assertNoSymlink(home, file, { allowMissing: true });
				writeFileAtomic(file, next, 0o644);
			}
		}
		return { ok: true, path: file, changed, removed: true };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

/** Read-only inspection of the managed block. */
export function statusManagedBlock({ dshHome } = {}) {
	try {
		const { file } = blockFile(dshHome);
		const existing = readExisting(file);
		if (!existing.exists) {
			return { ok: true, path: file, exists: false, hasBlock: false, valid: true, managed: false };
		}
		const doc = inspectDocument(existing.text);
		if (!doc.hasBlock) {
			return { ok: true, path: file, exists: true, hasBlock: false, valid: true, managed: false };
		}
		return {
			ok: true,
			path: file,
			exists: true,
			hasBlock: true,
			valid: true,
			managed: true,
			blockText: doc.inner.replace(/^\r?\n/, "").replace(/\r?\n$/, "")
		};
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error), hasBlock: false, valid: false, managed: false };
	}
}
