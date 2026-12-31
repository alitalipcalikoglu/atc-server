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

/**
 * The database of the panel.
 * @param {Record<string, string | undefined>} panel its environment file
 */
export const panelDbPath = (panel) => panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db';

/**
 * SESSION_SECURE, whether the panel is reached over HTTPS, as every part of the product reads it:
 * the panel (src/lib/server/config.ts), its own server in front (server/index.mjs), the agent and
 * the setup. One reading: three of the four took only `true` before, so a file
 * edited by hand to `1` gave Secure cookies and a terminal that accepted a plain http origin.
 * A value that means nothing is refused, by whoever starts with it.
 * @param {string | undefined} value
 * @param {boolean} [unset] the answer when it is not set (production: yes)
 * @returns {boolean}
 */
export function sessionSecure(value, unset = true) {
	if (value === undefined || value === '') return unset;
	if (value === 'true' || value === '1') return true;
	if (value === 'false' || value === '0') return false;
	throw new Error(`SESSION_SECURE is "${value}": write true or false`);
}
