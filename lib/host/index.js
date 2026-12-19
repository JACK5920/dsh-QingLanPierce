// QingLan host cleaning layer: public re-exports.
export { locateHost, resolveAiBase } from "./detect.js";
export {
	MANIFEST_FORMAT,
	MANIFEST_VERSION,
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
export { GROUPS, GROUP_LABELS, PATCHES, getPatch, listPatches, patchStats } from "./registry.js";
export {
	BEGIN_MARKER,
	DEFAULT_BLOCK_TEXT,
	END_MARKER,
	removeManagedBlock,
	statusManagedBlock,
	syncManagedBlock
} from "./agents-block.js";
export { STATE_FORMAT, STATE_VERSION, createHostManager, expandTarget } from "./engine.js";
// Companion modules (asar.js / restart.js) are imported lazily by engine.js so the
// core keeps working when a companion module is missing; import them directly if needed.
