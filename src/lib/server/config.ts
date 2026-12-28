import { errMessage } from '#lib/shared/error-message.js';
import { z } from 'zod';
import { building } from '$app/env';
import { sessionSecure } from '../../../scripts/lib/env.mjs';

const appKey = z
	.string()
	.refine((v) => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && Buffer.from(v, 'base64').length === 32, {
		message: 'APP_KEY must be 32 bytes, base64 encoded'
	});

const schema = z.object({
	NODE_ENV: z.string().optional(),
	PORT: z.coerce.number().int().min(1).max(65535).default(3900),
	HOST: z.string().min(1).default('127.0.0.1'),
	ORIGIN: z.url().optional(),
	DATA_DIR: z.string().min(1).default('/var/lib/atc-server'),
	DATABASE_URL: z.string().min(1).optional(),
	APP_KEY: appKey.optional(),
	/** Read by `sessionSecure`, as the panel's own server, the agent and the setup read it. */
	SESSION_SECURE: z.string().optional(),
	AGENT_SOCKET: z.string().min(1).default('/run/atc-server/agent.sock'),
	/** Where the panel listens for Caddy (server/listen.mjs); without it Caddy goes to the port. */
	PANEL_SOCKET: z.string().startsWith('/').optional(),
	/** Where wildcard certificates are ordered (Let's Encrypt; its staging one for trials). */
	ACME_DIRECTORY: z.url().default('https://acme-v02.api.letsencrypt.org/directory'),
	/** The backup time answered at the installation; used until a plan is saved in the panel. */
	BACKUP_CRON: z.string().max(60).optional(),
	LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
});

export interface Config {
	readonly PORT: number;
	readonly HOST: string;
	readonly ORIGIN: string | undefined;
	readonly DATA_DIR: string;
	readonly DATABASE_URL: string;
	readonly APP_KEY: string;
	readonly SESSION_SECURE: boolean;
	readonly AGENT_SOCKET: string;
	readonly PANEL_SOCKET: string | undefined;
	readonly ACME_DIRECTORY: string;
	readonly BACKUP_CRON: string | undefined;
	readonly LOG_LEVEL: string;
	readonly PRODUCTION: boolean;
}

/** Fixed development key; never accepted in production. */
const DEV_APP_KEY = Buffer.alloc(32, 7).toString('base64');

/** The key of the E2E runs (playwright.config.ts). */
const E2E_APP_KEY = Buffer.alloc(32, 42).toString('base64');

/** Parse and validate an environment. Pure, so it can be unit tested. */
export function parseConfig(
	env: Record<string, string | undefined>,
	warn: (message: string) => void = () => {}
): Config {
	// Treat empty strings as unset so `KEY=` in an env file behaves like a missing key.
	const cleaned = Object.fromEntries(
		Object.entries(env).filter(([, v]) => v !== undefined && v !== '')
	);
	const parsed = schema.safeParse(cleaned);
	if (!parsed.success) {
		const lines = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
		throw new Error(`Invalid configuration: ${lines.join('; ')}`);
	}
	const p = parsed.data;
	const production = p.NODE_ENV === 'production';
	// the E2E runs start the production build, with a key no server is ever given
	if (production && env.ATC_E2E_FAKE_STATS === '1' && env.APP_KEY !== E2E_APP_KEY)
		throw new Error(
			'Invalid configuration: ATC_E2E_FAKE_STATS: test data is refused in production; remove it'
		);
	let secure: boolean;
	try {
		secure = sessionSecure(p.SESSION_SECURE, production);
	} catch (e) {
		throw new Error(`Invalid configuration: ${errMessage(e)}`, {
			cause: e
		});
	}
	let appKeyValue = p.APP_KEY;
	if (!appKeyValue) {
		if (production) throw new Error('Invalid configuration: APP_KEY: required in production');
		warn('APP_KEY is not set; using an insecure development key');
		appKeyValue = DEV_APP_KEY;
	}
	return Object.freeze({
		PORT: p.PORT,
		HOST: p.HOST,
		ORIGIN: p.ORIGIN,
		DATA_DIR: p.DATA_DIR,
		DATABASE_URL: p.DATABASE_URL ?? `${p.DATA_DIR}/panel.db`,
		APP_KEY: appKeyValue,
		SESSION_SECURE: secure,
		AGENT_SOCKET: p.AGENT_SOCKET,
		PANEL_SOCKET: p.PANEL_SOCKET,
		ACME_DIRECTORY: p.ACME_DIRECTORY,
		BACKUP_CRON: p.BACKUP_CRON,
		LOG_LEVEL: p.LOG_LEVEL,
		PRODUCTION: production
	});
}

// `vite build` imports server modules to analyse them; the production key is not needed then.
export const config: Config = parseConfig(
	building ? { ...process.env, NODE_ENV: 'development' } : process.env,
	building ? undefined : (m) => console.warn(`[config] ${m}`)
);
