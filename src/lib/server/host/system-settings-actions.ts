// Form actions of the Server › Settings tab: timezone, NTP and hostname. Each one is audited
// as `server.<kind>` and needs a live sudo session.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { isIP } from 'node:net';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { handOver, runningJob } from '#lib/server/platform/jobs.js';
import {
	powerOff,
	setAutoUpdates,
	setDns,
	setHostname,
	LOCALE_JOB,
	setLocale,
	setMemoryGuard,
	setNtp,
	setPatchTime,
	setSwap,
	setSwappiness,
	setTimezone
} from '#lib/server/host/system-settings.js';
import { runningWork } from '#lib/server/panel/update-wait.js';
import { reboot } from '#lib/server/host/system.js';
import { enableQuota } from '#lib/server/host/disk-quota.js';
import { lookupPublicIp, saveServerNote } from '#lib/server/host/server-identity.js';
import { getUserById } from '#lib/server/auth/users.js';
import { verifyHash } from '#lib/server/security/password.js';
import { audit } from '#lib/server/platform/audit.js';
import { loginByUsername } from '#lib/server/security/ratelimit.js';
import { HOSTNAME_RE, HOUR_MINUTE_RE, LOCALE_RE } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'server';

export async function timezoneAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ timezone: z.string().min(1).max(64) }).strict()
	);
	if (!parsed.data) return invalid('timezone', m.server_settings_error_invalid());
	const { timezone } = parsed.data;
	return guarded(event, AREA, 'timezone', timezone, async () => {
		await setTimezone(timezone);
		return { timezone };
	});
}

const MAX_DNS = 4;
/** Addresses separated by commas, spaces or lines; null when one is no usable address. */
export function dnsList(text: string): string[] | null {
	const list = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
	// 127.0.0.53 is systemd-resolved itself: it would ask itself for ever
	const bad = (s: string) =>
		!isIP(s) || s.includes('%') || /^(0\.0\.0\.0|::|127\.0\.0\.5[34])$/.test(s);
	return list.length > MAX_DNS || list.some(bad) ? null : list;
}

/** Empty: back to the servers the network hands out. */
export async function dnsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ servers: z.string().max(400) }).strict()
	);
	const servers = parsed.data ? dnsList(parsed.data.servers) : null;
	if (!servers)
		return invalid('dns', m.server_settings_error_invalid(), {
			servers: m.server_settings_dns_error({ max: MAX_DNS })
		});
	return guarded(event, AREA, 'dns', servers.join(' ') || 'network', async () => {
		await setDns(servers);
		return { servers };
	});
}

export async function patchTimeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const time = z.string().regex(HOUR_MINUTE_RE);
	const parsed = await parseForm(
		event.request,
		z.object({ time, reboot: z.enum(['true', 'false']), rebootTime: time }).strict()
	);
	if (!parsed.data) return invalid('patchTime', m.server_settings_error_invalid());
	const p = { ...parsed.data, reboot: parsed.data.reboot === 'true' };
	return guarded(event, AREA, 'patchTime', p.time, () => setPatchTime(p), p);
}

export async function swappinessAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				value: z
					.string()
					.regex(/^\d{1,3}$/)
					.transform(Number)
					.pipe(z.number().max(100))
			})
			.strict()
	);
	if (!parsed.data) return invalid('swappiness', m.server_settings_error_invalid());
	const { value } = parsed.data;
	return guarded(event, AREA, 'swappiness', String(value), () => setSwappiness(value));
}

export async function localeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ locale: z.string().regex(LOCALE_RE) }).strict()
	);
	if (!parsed.data) return invalid('locale', m.server_settings_error_invalid());
	const { locale } = parsed.data;
	if (runningJob(LOCALE_JOB)) return invalid('locale', m.server_settings_locale_running());
	return guarded(event, AREA, 'locale', locale, () => handOver(setLocale(locale)));
}

/** The action of a setting that is on or off. */
const switchAction =
	(kind: string, set: (enabled: boolean) => Promise<unknown>) =>
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ enabled: z.enum(['true', 'false']) }).strict()
		);
		if (!parsed.data) return invalid(kind, m.server_settings_error_invalid());
		const enabled = parsed.data.enabled === 'true';
		return guarded(event, AREA, kind, String(enabled), async () => {
			await set(enabled);
			return { enabled };
		});
	};
export const ntpAction = switchAction('ntp', setNtp);

export const memoryGuardAction = switchAction('memoryGuard', setMemoryGuard);

export async function hostnameAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				hostname: z
					.string()
					.trim()
					.toLowerCase()
					.max(253)
					.regex(HOSTNAME_RE, m.server_settings_error_hostname())
			})
			.strict()
	);
	if (!parsed.data)
		return invalid('hostname', m.server_settings_error_invalid(), parsed.fieldErrors);
	const { hostname } = parsed.data;
	return guarded(event, AREA, 'hostname', hostname, async () => {
		const reason = await setHostname(hostname);
		return {
			hostname,
			...(reason ? { warning: m.server_settings_hostname_hosts_warning({ reason }) } : {})
		};
	});
}

/** The owner's note about the server; empty removes it. */
export async function noteAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ note: z.string().trim().max(500, m.identity_note_error()) }).strict()
	);
	if (!parsed.data) return invalid('note', m.server_settings_error_invalid(), parsed.fieldErrors);
	const { note } = parsed.data;
	return guarded(event, AREA, 'note', 'server', () => saveServerNote(note));
}

/** Asks an outside service which address the server has on the internet; only on the user's click. */
export function publicIpAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'publicIp', 'server', async () => ({ ip: await lookupPublicIp() }));
}

/** Swap size in whole gigabytes; 0 removes the swap file. Runs as a job. */
export async function swapAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ sizeGb: z.coerce.number().int().min(0).max(1024) }).strict()
	);
	if (!parsed.data)
		return invalid('swap', m.server_settings_error_invalid(), {
			sizeGb: m.server_settings_error_swap()
		});
	const { sizeGb } = parsed.data;
	return startAudited(
		event,
		AREA,
		'swap',
		`${sizeGb}G`,
		() => setSwap(sizeGb * 1024 ** 3),
		m.server_settings_error_swap_running(),
		{ sizeGb }
	);
}

export const autoUpdatesAction = switchAction('autoUpdates', setAutoUpdates);

const force = z.enum(['true']).optional();
/** What a restart or a power-off would cut now; null: nothing, or it is to be cut. */
function wouldCut(kind: string, forced: boolean): Outcome | null {
	const running = forced ? '' : runningWork().join(', ');
	if (!running) return null;
	const error = m.server_power_cuts({ jobs: running });
	return { kind, ok: false, error, fieldErrors: { force: error }, running };
}

/** Nothing is cut unasked: a backup, a package upgrade or a restore stopped in the middle. */
export async function rebootAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ force }).strict());
	if (!parsed.data) return invalid('reboot', m.server_settings_error_invalid());
	const refused = wouldCut('reboot', parsed.data.force !== undefined);
	if (refused) return refused;
	return guarded(event, AREA, 'reboot', 'server', async () => {
		await reboot();
		return {};
	});
}

const powerOffForm = z.object({ password: z.string().max(1024), force }).strict();

/**
 * Powering the server off needs the account password again (a live session is not enough: the
 * machine cannot be brought back from the panel). Wrong attempts count against the sign-in limiter
 * of the same account and are audited.
 */
export async function powerOffAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, powerOffForm);
	if (!parsed.data)
		return invalid('poweroff', m.server_settings_poweroff_denied(), {
			password: m.server_settings_poweroff_password_wrong()
		});
	const user = signedIn(event);
	const row = getUserById(user.id);
	const blocked = loginByUsername.blockedFor(user.username);
	if (blocked > 0) return invalid('poweroff', m.server_settings_poweroff_password_blocked());
	const release = loginByUsername.reserve(user.username);
	if (!release) return invalid('poweroff', m.auth_busy());
	let right: boolean;
	try {
		right = !!row && (await verifyHash(row.passwordHash, parsed.data.password));
		if (!right) loginByUsername.fail(user.username);
	} finally {
		release();
	}
	if (!right) {
		audit(user.username, 'server.poweroff.denied', 'server', undefined, event.getClientAddress());
		return invalid('poweroff', m.server_settings_poweroff_denied(), {
			password: m.server_settings_poweroff_password_wrong()
		});
	}
	loginByUsername.reset(user.username);
	const refused = wouldCut('poweroff', parsed.data.force !== undefined);
	if (refused) return refused;
	return guarded(event, AREA, 'poweroff', 'server', async () => {
		await powerOff();
		return {};
	});
}

/** Switches on the user quota that app disk limits need, as a job. */
export function quotaEnableAction(event: RequestEvent): Outcome {
	requireSudo(event);
	return startAudited(
		event,
		AREA,
		'quotaEnable',
		'quota',
		() => enableQuota(),
		m.server_quota_running()
	);
}
