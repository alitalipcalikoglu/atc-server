// The answers of `atc setup` and the files made of them, apart from the questions and the disk, so
// that what a second run keeps can be tested: the setup writes panel.env anew on every run, and
// nothing tried that path.
import { sessionSecure } from './env.mjs';

/** A host name out of what was typed: a name, a name with a port, or a whole address. */
export function hostFromUrl(v) {
	const s = String(v ?? '').trim();
	if (!s) return '';
	try {
		return new URL(s.includes('://') ? s : `http://${s}`).hostname.toLowerCase();
	} catch {
		return '';
	}
}

/** What the file says so far; a value that means nothing is asked again, with the usual default. */
function savedSsl(value, otherwise) {
	try {
		return sessionSecure(value, otherwise);
	} catch {
		return otherwise;
	}
}

/**
 * The answers before anything is asked: a flag, else what the file holds, else the default.
 * @param {{ flag: (name: string) => string | undefined, has: (name: string) => boolean }} args
 * @param {Record<string, string | undefined>} panel the parsed panel.env
 */
export function firstAnswers({ flag, has }, panel) {
	const domain =
		flag('--domain') !== undefined ? hostFromUrl(flag('--domain')) : (panel.DOMAIN ?? '');
	return {
		port: Number(flag('--port') ?? panel.PORT ?? 3900),
		domain,
		ssl: has('--ssl')
			? true
			: has('--no-ssl')
				? false
				: savedSsl(panel.SESSION_SECURE, Boolean(domain)),
		backupCron: flag('--backup-cron') ?? panel.BACKUP_CRON ?? '0 3 * * *'
	};
}

/**
 * The lines of panel.env. What the setup does not ask (where the data is, the log level) is kept
 * as the file had it.
 */
export function panelEnvLines(
	{ port, origin, domain, ssl, appKey, backupCron, dataDir, lang },
	panel
) {
	return [
		'# ATC Server panel. Written by `atc setup`; re-run it instead of editing by hand.',
		'NODE_ENV=production',
		`PORT=${port}`,
		'HOST=127.0.0.1',
		`ORIGIN=${origin}`,
		`DOMAIN=${domain}`,
		`SESSION_SECURE=${ssl}`,
		`DATA_DIR=${dataDir}`,
		`DATABASE_URL=${panel.DATABASE_URL ?? `${dataDir}/panel.db`}`,
		`AGENT_SOCKET=/run/atc-server/agent.sock`,
		`APP_KEY=${appKey}`,
		`BACKUP_CRON=${backupCron}`,
		`LOG_LEVEL=${panel.LOG_LEVEL ?? 'info'}`,
		// only when it is another one than the default: an update changes no line of the file
		...((lang ?? panel.ATC_LANG) === 'en'
			? ['# the language of the installer and of the atc commands', 'ATC_LANG=en']
			: []),
		"# the visitor's address, as Caddy passes it on (server/client-address.mjs)",
		'ADDRESS_HEADER=x-forwarded-for',
		'XFF_DEPTH=1'
	];
}

/** The lines of agent.env. */
export function agentEnvLines({ gid }, agentEnv) {
	return [
		'# ATC Server root agent. Written by `atc setup`.',
		'AGENT_SOCKET=/run/atc-server/agent.sock',
		`AGENT_SOCKET_GID=${gid}`,
		`LOG_LEVEL=${agentEnv.LOG_LEVEL ?? 'info'}`
	];
}
