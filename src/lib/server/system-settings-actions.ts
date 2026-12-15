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

export function powerOffAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'poweroff', 'server', async () => {
		await powerOff();
		return {};
	});
}
