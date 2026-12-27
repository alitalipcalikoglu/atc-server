// Which Caddy runs: the one of the package, or the panel's own build with the request limit and the
// web application firewall (src/lib/shared/caddy-filter.ts). The second one is chosen by a drop-in of
// Caddy's unit, so the package stays installed and is what runs again when the drop-in goes.
import { readFile } from 'node:fs/promises';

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

/** The panel's own build when Caddy's unit is told to run it. */
export async function filterInUse(): Promise<{ bin: string; version: string } | null> {
	const m = BIN.exec(await readFile(FILTER_DROPIN, 'utf8').catch(() => ''));
	return m?.[1] && m[2] ? { bin: m[1], version: m[2] } : null;
}

export const caddyBin = async (): Promise<string> => (await filterInUse())?.bin ?? 'caddy';
