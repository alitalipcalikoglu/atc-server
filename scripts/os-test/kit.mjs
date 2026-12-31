// The small tools every script of scripts/os-test shares, and nothing that needs an installed panel.
import { execSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const sh = (command) =>
	execSync(command, {
		encoding: 'utf8',
		shell: '/bin/bash',
		maxBuffer: 64 * 1024 * 1024
	}).trim();
export const must = (condition, what) => {
	if (!condition) throw new Error(what);
};

/** Asks until the answer is truthy; the last error or `what` when the time is up. */
export async function until(ask, what, ms = 60_000, everyMs = 1000) {
	const end = Date.now() + ms;
	for (let last = what; ; await sleep(everyMs)) {
		try {
			const answer = await ask();
			if (answer) return answer;
		} catch (e) {
			last = `${what}: ${e.message}`;
		}
		if (Date.now() > end) throw new Error(last);
	}
}

/** An archive of `files` (name: text) beside the folder they are written to; its path. */
export function zip(dir, files) {
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(`${dir}/${file}`), { recursive: true });
		writeFileSync(`${dir}/${file}`, text);
	}
	rmSync(`${dir}.zip`, { force: true });
	// (the installer brings none)
	sh(`command -v zip >/dev/null || apt-get install -y -qq zip; cd ${dir} && zip -qr ${dir}.zip .`);
	return `${dir}.zip`;
}
