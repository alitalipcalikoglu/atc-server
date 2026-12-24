// What `doctor` decides from what it read, apart from the reading: tested without a server.

/** The Node version the installer pins (`NODE_VERSION="${ATC_NODE_VERSION:-v26.15.1}"`), or null. */
export function pinnedNode(installSh) {
	return /^NODE_VERSION="\$\{ATC_NODE_VERSION:-(v\d+\.\d+\.\d+)\}"/m.exec(installSh)?.[1] ?? null;
}

/** Below this much free room an update, a backup or the database's own writes fail. */
export const MIN_FREE_BYTES = 1024 ** 3;
export const MIN_FREE_PERCENT = 5;

/**
 * Why a file system is too full, or null: room in bytes and in file entries (inodes), which run
 * out on their own with gigabytes to spare. `st` is what `statfs` gives.
 */
export function spaceProblem(st) {
	const free = Number(st.bavail) * Number(st.bsize);
	const total = Number(st.blocks) * Number(st.bsize);
	if (total > 0 && free < MIN_FREE_BYTES && (free / total) * 100 < MIN_FREE_PERCENT * 4)
		return `${(free / 1024 ** 2).toFixed(0)} MB boş`;
	if (total > 0 && (free / total) * 100 < MIN_FREE_PERCENT)
		return `%${((free / total) * 100).toFixed(1)} boş`;
	const files = Number(st.files);
	if (files > 0 && (Number(st.ffree) / files) * 100 < MIN_FREE_PERCENT)
		return `dosya girdilerinin (inode) %${((Number(st.ffree) / files) * 100).toFixed(1)} kadarı boş`;
	return null;
}

/**
 * The panel's own units in the output of `systemctl list-units --failed --plain --no-legend`.
 * The units of what an administrator set up through the panel (a remote disk, a scheduled task)
 * carry the same prefix and are not the installation's health: each has its page and its alert.
 */
const NOT_THE_PANELS = /^atc-(disk|task)-/;
export function failedUnits(output) {
	return output
		.split('\n')
		.map((line) => line.trim().split(/\s+/)[0] ?? '')
		.filter((name) => name.endsWith('.service') || name.endsWith('.timer'))
		.filter((name) => !NOT_THE_PANELS.test(name));
}

/** What the deep health check names, in the reader's words. */
const DEEP = {
	agent: 'ajan yanıt vermiyor',
	version: 'ajan başka bir sürümde çalışıyor',
	system: 'ajan sistemi okuyamıyor',
	caddy: 'Caddy çalışmıyor'
};
export function deepProblems(body) {
	if (!body || typeof body !== 'object') return ['yanıt okunamadı'];
	if (body.db !== 'ok') return ['veritabanı yanıt vermiyor'];
	return Array.isArray(body.failed) ? body.failed.map((f) => DEEP[f] ?? String(f)) : [];
}
