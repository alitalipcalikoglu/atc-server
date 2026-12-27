// Form actions of Settings › Maintenance: what is kept and for how long, when the nightly jobs run,
// and clearing by hand.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import {
	CACHE_LIMIT,
	DAY_TIME,
	LOG_KINDS,
	LOG_LIMITS,
	NIGHTLY_JOBS,
	RECORD_KINDS,
	RECORD_LIMITS,
	RELEASE_LIMIT
} from '#lib/maintenance.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { clearLogsAction } from '#lib/server/panel/log-actions.js';
import { applyLogLimits } from '#lib/server/panel/log-maintenance.js';
import type {
	MaintenanceSettings,
	NightlyTimes
} from '#lib/server/platform/maintenance-settings.js';
import { registerMaintenance, runMaintenance } from '#lib/server/panel/maintenance.js';
import { pruneRecords } from '#lib/server/panel/records.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { audit } from '#lib/server/platform/audit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { setSetting } from '#lib/server/settings.js';

export const maintenanceActions = {
	saveMaintenance: async (event: RequestEvent) => {
		requireSudo(event);
		const shape: Record<string, z.ZodType> = {};
		for (const job of NIGHTLY_JOBS)
			shape[job] = z.string().regex(DAY_TIME, m.maintenance_error_time());
		const limits = [
			...RECORD_KINDS.map((k) => RECORD_LIMITS[k]),
			...LOG_KINDS.flatMap((k) => LOG_LIMITS[k]),
			RELEASE_LIMIT,
			CACHE_LIMIT
		];
		for (const l of limits) {
			const msg = m.maintenance_range({ min: l.min, max: l.max });
			shape[l.field] = z.coerce.number({ error: msg }).int(msg).min(l.min, msg).max(l.max, msg);
		}
		const parsed = await parseForm(event.request, z.object(shape).strict());
		if (!parsed.data) {
			return {
				kind: 'maintenance' as const,
				fieldErrors: parsed.fieldErrors,
				values: parsed.values
			};
		}
		const { maintenance, updateCheck, ...limitsSaved } = parsed.data as MaintenanceSettings &
			NightlyTimes;
		const values: MaintenanceSettings = limitsSaved;
		const times: NightlyTimes = { maintenance, updateCheck };
		setSetting('maintenance', values);
		setSetting('nightly', times);
		registerMaintenance();
		startUpdateChecks();
		audit(
			signedIn(event).username,
			'settings.maintenance.update',
			'maintenance',
			{ ...values, nightly: times },
			event.getClientAddress()
		);
		// the log limits take effect right away; without the agent they wait for the nightly run
		const logsApplied = await applyLogLimits(values).then(
			() => true,
			() => false
		);
		return {
			kind: 'maintenance' as const,
			saved: true as const,
			logsApplied,
			values: parsed.values
		};
	},
	pruneRecords: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ kind: z.enum(RECORD_KINDS) }).strict()
		);
		if (!parsed.data)
			return { kind: 'prune' as const, ok: false as const, error: m.maintenance_error_invalid() };
		const deleted = await pruneRecords(parsed.data.kind);
		audit(
			signedIn(event).username,
			'settings.maintenance.prune',
			parsed.data.kind,
			{ deleted },
			event.getClientAddress()
		);
		return { kind: 'prune' as const, ok: true as const, deleted };
	},
	pruneAllRecords: async (event: RequestEvent) => {
		requireSudo(event);
		const result = await runMaintenance();
		await applyLogLimits().catch(() => undefined);
		const deleted = Object.values(result).reduce((a, n) => a + n, 0);
		audit(
			signedIn(event).username,
			'settings.maintenance.prune',
			'all',
			result,
			event.getClientAddress()
		);
		return { kind: 'prune' as const, ok: true as const, deleted };
	},
	clearLogs: async (event: RequestEvent) =>
		(await clearLogsAction(event)) as {
			kind: 'logs';
			ok: boolean;
			error?: string;
			freedBytes?: number | null;
		}
};
