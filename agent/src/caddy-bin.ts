// Which Caddy runs: the one of the package, or the panel's own build with the request limit and the
// web application firewall (src/lib/shared/caddy-filter.ts). The second one is chosen by a drop-in of
// Caddy's unit, so the package stays installed and is what runs again when the drop-in goes.
import { constants } from 'node:fs';
import { access, readFile, readlink, stat } from 'node:fs/promises';
import { exec } from './exec.ts';

/** Read after `atc.conf`, whose start command it replaces. */
export const FILTER_DROPIN =
	process.env.CADDY_FILTER_DROPIN ?? '/etc/systemd/system/caddy.service.d/zz-atc-filter.conf';
export const FILTER_DIR = process.env.CADDY_FILTER_DIR ?? '/opt/atc-server/caddy-filter';
const BIN = /^ExecStart=(\/\S+\/(\d[\w.-]*)\/caddy) run /m;

export const filterDropin = (bin: string, config: string): string =>
	[
		'# Written by ATC Server: Caddy with the request limit and the web application firewall.',
		'[Service]',
		'ExecStart=',
		`ExecStart=${bin} run --environ --config ${config}`,
		'ExecReload=',
		`ExecReload=${bin} reload --config ${config} --force`,
		''
	].join('\n');

/** The panel's own build when Caddy's unit is told to run it; whether it can is `filterState`. */
export async function filterChosen(): Promise<{ bin: string; version: string } | null> {
	const m = BIN.exec(await readFile(FILTER_DROPIN, 'utf8').catch(() => ''));
	return m?.[1] && m[2] ? { bin: m[1], version: m[2] } : null;
}

export const FILTER_MODULES = ['http.handlers.waf', 'http.handlers.rate_limit'] as const;
/** The first of the two handlers this Caddy does not have; null: it has both. */
export async function missingModule(bin: string): Promise<string | null> {
	const { stdout } = await exec(bin, ['list-modules'], { timeoutMs: 60_000 });
	const has = new Set(stdout.split('\n').map((l) => l.trim().split(' ')[0]));
	return FILTER_MODULES.find((m) => !has.has(m)) ?? null;
}

/** Asked again only when the file is another one: a program of 50 MB starts for the answer. */
const looked = new Map<string, { file: string; missing: string | null }>();
async function lacks(bin: string): Promise<string | null> {
	const s = await stat(bin);
	const file = [s.dev, s.ino, s.size, s.mtimeMs].join(':');
	const before = looked.get(bin);
	if (before?.file === file) return before.missing;
	const missing = await missingModule(bin);
	looked.set(bin, { file, missing });
	return missing;
}

type Look = {
	/** The process of Caddy's unit; 0: none runs. */
	pid: () => Promise<number>;
	/** The program a process runs, with ` (deleted)` behind it when its file is gone. */
	program: (pid: number) => Promise<string>;
	lacks: (bin: string) => Promise<string | null>;
};
const system: Look = {
	pid: async () =>
		Number((await exec('systemctl', ['show', 'caddy', '-p', 'MainPID', '--value'])).stdout) || 0,
	program: (pid) => readlink(`/proc/${pid}/exe`),
	lacks
};

export type FilterState = {
	/** The version of the own build that answers for the sites now; null: it does not. */
	active: string | null;
	/** Why the build the unit names is not what runs, or would not start again. */
	broken: string | null;
};
/**
 * What runs, not what is written down: the file may be gone or another one, and Caddy may have been
 * started without the drop-in. A Caddy that is stopped is judged by what it would start with.
 */
export async function filterState(look: Look = system): Promise<FilterState> {
	const chosen = await filterChosen();
	if (!chosen) return { active: null, broken: null };
	const { bin, version } = chosen;
	const broken = await access(bin, constants.X_OK)
		.then(() => look.lacks(bin))
		.then(
			(missing) => (missing ? `${bin} does not have ${missing}` : null),
			() => `${bin} is gone or cannot be run`
		);
	const pid = await look.pid();
	if (!pid) return { active: broken ? null : version, broken };
	const runs = await look.program(pid);
	// Renamed, or put anew under its name after Caddy started: what runs is asked, not what it is
	// called. A build that was moved away still keeps out what it did (before: its sites were closed).
	const missing = broken || runs !== bin ? await look.lacks(`/proc/${pid}/exe`) : null;
	const renamed = runs.replace(/ \(deleted\)$/, '') !== bin ? `Caddy runs as ${runs}` : null;
	return { active: missing ? null : version, broken: broken ?? renamed };
}

/** The program that reads a config as the running Caddy does; the packaged one without the build. */
export async function caddyBin(): Promise<string> {
	const chosen = await filterChosen();
	if (!chosen) return 'caddy';
	const there = await access(chosen.bin, constants.X_OK).then(
		() => true,
		() => false
	);
	if (there) return chosen.bin;
	const pid = await system.pid().catch(() => 0);
	return pid ? `/proc/${pid}/exe` : 'caddy';
}
