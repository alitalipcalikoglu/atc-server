// What `doctor` decides from what it read, apart from the reading: tested without a server.
import { statSync } from 'node:fs';
import { say } from './lang.mjs';

/** The timer comes every minute; a round may take most of one. */
const WATCHDOG_MS = 5 * 60_000;
/** Whether the watchdog made a round lately: each one writes its counts, also when all is well. */
export function watchdogLooked(file = '/run/atc-watchdog/misses.json', now = Date.now()) {
	const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
	return at !== undefined && now - at < WATCHDOG_MS;
}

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
		return say(
			`${(free / 1024 ** 2).toFixed(0)} MB boş`,
			`${(free / 1024 ** 2).toFixed(0)} MB free`
		);
	if (total > 0 && (free / total) * 100 < MIN_FREE_PERCENT)
		return say(
			`%${((free / total) * 100).toFixed(1)} boş`,
			`${((free / total) * 100).toFixed(1)}% free`
		);
	const files = Number(st.files);
	if (files > 0 && (Number(st.ffree) / files) * 100 < MIN_FREE_PERCENT)
		return say(
			`dosya girdilerinin (inode) %${((Number(st.ffree) / files) * 100).toFixed(1)} kadarı boş`,
			`${((Number(st.ffree) / files) * 100).toFixed(1)}% of the file entries (inodes) are free`
		);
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
	agent: say('ajan yanıt vermiyor', 'the agent does not answer'),
	version: say('ajan başka bir sürümde çalışıyor', 'the agent runs another release'),
	system: say('ajan sistemi okuyamıyor', 'the agent cannot read the system'),
	caddy: say('Caddy çalışmıyor', 'Caddy is not running')
};
export function deepProblems(body) {
	if (!body || typeof body !== 'object')
		return [say('yanıt okunamadı', 'the answer could not be read')];
	if (body.db !== 'ok') return [say('veritabanı yanıt vermiyor', 'the database does not answer')];
	return Array.isArray(body.failed) ? body.failed.map((f) => DEEP[f] ?? String(f)) : [];
}
