// Shared by the CLI scripts: locate the install and read its environment file.
import { readFileSync, existsSync } from 'node:fs';

export const APP_DIR = process.env.ATC_APP_DIR ?? '/opt/atc-server';
export const CONF_DIR = process.env.ATC_CONF_DIR ?? '/etc/atc-server';

/**
 * Parses a systemd EnvironmentFile (KEY=value, # comments, optional quotes).
 * @param {string} text
 * @returns {Record<string, string | undefined>}
 */
export function parseEnvFile(text) {
	/** @type {Record<string, string | undefined>} */
	const out = {};
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const eq = line.indexOf('=');
		if (eq < 0) continue;
		const key = line.slice(0, eq).trim();
		let val = line.slice(eq + 1).trim();
		if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
			val = val.slice(1, -1);
		out[key] = val;
	}
	return out;
}

/** @param {string} name */
export function readEnv(name) {
	const file = `${CONF_DIR}/${name}.env`;
	return existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : {};
}
