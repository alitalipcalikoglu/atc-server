// Form actions of the Server › Settings tab: timezone, NTP and hostname. Each one is audited
// as `server.<kind>` and needs a live sudo session.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import { parseForm } from '#lib/server/forms.js';
import {
	powerOff,
	setAutoUpdates,
	setHostname,
	setNtp,
	setSwap,
	setTimezone
} from '#lib/server/system-settings.js';
import { reboot } from '#lib/server/system.js';
import { lookupPublicIp, saveServerNote } from '#lib/server/server-identity.js';
import { getUserById } from '#lib/server/auth/users.js';
import { verifyHash } from '#lib/server/security/password.js';
import { audit } from '#lib/server/audit.js';
import { loginByUsername } from '#lib/server/security/ratelimit.js';
import { HOSTNAME_RE } from '#lib/shared/agent/ops.js';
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

export async function ntpAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ enabled: z.enum(['true', 'false']) }).strict()
	);
	if (!parsed.data) return invalid('ntp', m.server_settings_error_invalid());
	const enabled = parsed.data.enabled === 'true';
	return guarded(event, AREA, 'ntp', String(enabled), async () => {
		await setNtp(enabled);
		return { enabled };
	});
}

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
		await setHostname(hostname);
		return { hostname };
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

export async function autoUpdatesAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ enabled: z.enum(['true', 'false']) }).strict()
	);
	if (!parsed.data) return invalid('autoUpdates', m.server_settings_error_invalid());
	const enabled = parsed.data.enabled === 'true';
	return guarded(event, AREA, 'autoUpdates', String(enabled), async () => {
		await setAutoUpdates(enabled);
		return { enabled };
	});
}

export function rebootAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'reboot', 'server', async () => {
		await reboot();
		return {};
	});
}

const powerOffForm = z.object({ password: z.string().max(1024) }).strict();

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
	const user = event.locals.user!;
	const row = getUserById(user.id);
	const blocked = loginByUsername.blockedFor(user.username);
	if (blocked > 0) return invalid('poweroff', m.server_settings_poweroff_password_blocked());
	if (!row || !(await verifyHash(row.passwordHash, parsed.data.password))) {
		loginByUsername.fail(user.username);
		audit(user.username, 'server.poweroff.denied', 'server', undefined, event.getClientAddress());
		return invalid('poweroff', m.server_settings_poweroff_denied(), {
			password: m.server_settings_poweroff_password_wrong()
		});
	}
	loginByUsername.reset(user.username);
	return guarded(event, AREA, 'poweroff', 'server', async () => {
		await powerOff();
		return {};
	});
}
