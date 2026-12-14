// The panel's own configuration lives in /etc/atc-server/panel.env, owned by root. Changing the
// domain or TLS mode from the UI therefore goes through the agent: rewrite the three keys in place
// (atomic temp + rename, other keys and comments untouched) and restart the panel a moment later.
import { readFile, writeFile, rename, stat, chown, chmod } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

export const PANEL_ENV_FILE = process.env.PANEL_ENV_FILE ?? '/etc/atc-server/panel.env';
export const PANEL_UNIT = 'atc-panel.service';

export function parseEnvFile(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
		if (m) out[m[1]!] = m[2]!;
	}
	return out;
}

/** Replaces the values of `keys` where they occur, appends the ones that are missing. */
export function patchEnvText(text: string, keys: Record<string, string>): string {
	const pending = new Map(Object.entries(keys));
	const lines = text.replace(/\n$/, '').split('\n');
	const out = lines.map((line) => {
		const m = /^([A-Z_][A-Z0-9_]*)=/.exec(line);
		if (m && pending.has(m[1]!)) {
			const v = pending.get(m[1]!)!;
			pending.delete(m[1]!);
			return `${m[1]}=${v}`;
		}
		return line;
	});
	for (const [k, v] of pending) out.push(`${k}=${v}`);
	return out.join('\n') + '\n';
}

export function primaryIp(): string {
	for (const list of Object.values(networkInterfaces())) {
		for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
	}
	return '127.0.0.1';
}

export function originFor(domain: string | null, tls: boolean, fallbackHost: string): string {
	return domain ? `${tls ? 'https' : 'http'}://${domain}` : `http://${fallbackHost}`;
}

export function describeOrigin(env: Record<string, string>) {
	const origin = env.ORIGIN ?? '';
	const domain = env.DOMAIN?.trim() || null;
	return { origin, domain, tls: env.SESSION_SECURE === 'true' };
}

defineOp('panel.config.get', async () => {
	const text = await readFile(PANEL_ENV_FILE, 'utf8').catch(() => {
		throw new AgentError('not_found', `${PANEL_ENV_FILE} missing`);
	});
	return describeOrigin(parseEnvFile(text));
});

defineOp('panel.config.set', async ({ domain, tls, fallbackHost }) => {
	const text = await readFile(PANEL_ENV_FILE, 'utf8').catch(() => {
		throw new AgentError('not_found', `${PANEL_ENV_FILE} missing`);
	});
	const secure = Boolean(domain) && tls;
	const origin = originFor(domain, secure, fallbackHost ?? primaryIp());
	const next = patchEnvText(text, {
		ORIGIN: origin,
		DOMAIN: domain ?? '',
		SESSION_SECURE: String(secure)
	});
	const st = await stat(PANEL_ENV_FILE);
	const tmp = `${PANEL_ENV_FILE}.tmp`;
	await writeFile(tmp, next, { mode: st.mode & 0o777 });
	await chown(tmp, st.uid, st.gid).catch(() => undefined);
	await chmod(tmp, st.mode & 0o777);
	await rename(tmp, PANEL_ENV_FILE);
	log.info({ origin }, 'panel origin changed');
	return { ok: true as const, origin };
});

defineOp('panel.restart', async ({ delayMs }) => {
	setTimeout(() => {
		exec('systemctl', ['restart', PANEL_UNIT], { timeoutMs: 60_000 }).catch((e: unknown) =>
			log.error({ err: e }, 'panel restart failed')
		);
	}, delayMs).unref();
	return Promise.resolve({ ok: true as const });
});
