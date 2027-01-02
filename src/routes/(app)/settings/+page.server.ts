import { auditBy } from '#lib/server/platform/action-kit.js';
import { forReader } from '#lib/server/auth/reader.js';
import type { RequestEvent } from '@sveltejs/kit';
import { INVITE_HOURS, listAccounts, listInvites } from '#lib/server/auth/accounts.js';
import { usersActions } from '#lib/server/auth/accounts-actions.js';
import { accountActions } from '#lib/server/auth/account-actions.js';
import { maintenanceActions } from '#lib/server/panel/maintenance-actions.js';
import { depsActions } from '#lib/server/panel/deps-actions.js';
import { settingsTab, SETTINGS_TABS } from '#lib/settings-tabs.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	describeUserAgent,
	listSessions,
	sessionDays,
	sessionMax
} from '#lib/server/auth/sessions.js';
import { getUserById, twoFactorSummary } from '#lib/server/auth/users.js';
import { unwrittenAudit } from '#lib/server/platform/audit.js';
import { applyDateTimePrefs, loadDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import { CLOCKS, DATE_STYLES, validZone, zoneOptions } from '#lib/datetime.js';
import { parseForm, type FieldErrors } from '#lib/server/platform/forms.js';
import { setSetting } from '#lib/server/settings.js';
import { recordStatus } from '#lib/server/panel/records.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { getNightly } from '#lib/server/platform/maintenance-settings.js';
import { resticCacheBytes } from '#lib/server/backup/backup-connect.js';
import { restoresUsage } from '#lib/server/backup/restore-folders.js';
import { logUsage } from '#lib/server/panel/log-maintenance.js';
import { loadDependencies } from '#lib/server/panel/deps.js';
import {
	checkAction,
	clearAction,
	clearTokenAction,
	removeReleaseAction,
	renewPm2Action,
	saveSourceAction,
	sourceFlagAction,
	startAction,
	switchAction
} from '#lib/server/panel/update-actions.js';
import { loadUpdates } from '#lib/server/panel/update-view.js';
import { dnsAccounts } from '#lib/server/dns/accounts.js';
import {
	dnsAddAction,
	dnsChangeAction,
	dnsCheckAction,
	dnsRemoveAction
} from '#lib/server/dns/actions.js';

import * as m from '#lib/paraglide/messages.js';
import { exportView } from '#lib/server/platform/audit-export.js';
import {
	auditExportDropToken,
	auditExportSave,
	auditExportStop
} from '#lib/server/platform/audit-export-actions.js';
import { auditActors, listAudit, parseAuditFilter } from '#lib/server/platform/audit-view.js';
import { apiKeyCreateAction, apiKeyRevokeAction } from '#lib/server/api/actions.js';
import { apiKeyView, listApiKeys } from '#lib/server/api/keys.js';
import type { ApiEndpointView } from '#lib/api.js';
import { ENDPOINTS } from '../../api/v1/[...path]/endpoints.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const NAME_MAX = 40;

import { listPasskeys, passkeyPlace } from '#lib/server/auth/passkeys.js';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.settings);
	const { locals } = event;
	const current = signedIn({ locals });
	const row = getUserById(current.id)!;
	const tab = settingsTab(event.url.searchParams.get('tab'));
	if (SETTINGS_TABS[tab].sudo) requireSudo(event);
	const auditFilter = tab === 'audit' ? parseAuditFilter(event.url.searchParams) : null;
	// the two disk walks of the maintenance tab run side by side
	const [logs, restores, cacheBytes] =
		tab === 'maintenance'
			? await Promise.all([
					logUsage().catch(() => null),
					restoresUsage().catch(() => null),
					resticCacheBytes()
				])
			: [null, null, null];
	return forReader(event, {
		updates: tab === 'updates' ? await loadUpdates() : null,
		users:
			tab === 'users'
				? {
						accounts: listAccounts(),
						invites: listInvites(),
						own: current.id,
						hours: INVITE_HOURS
					}
				: null,
		dns: tab === 'dns' ? { accounts: dnsAccounts() } : null,
		api:
			tab === 'api'
				? {
						keys: listApiKeys().map((k) => apiKeyView(k)),
						endpoints: ENDPOINTS.map((e): ApiEndpointView => ({
							method: e.method,
							path: e.path,
							scope: e.scope,
							summary: e.summary
						})),
						base: `${event.url.origin}/api/v1`
					}
				: null,
		dependencies: tab === 'dependencies' ? await loadDependencies().catch(() => null) : null,
		maintenance:
			tab === 'maintenance'
				? {
						values: getMaintenance(),
						times: getNightly(),
						status: recordStatus(),
						logs,
						restores,
						cacheBytes
					}
				: null,
		audit: auditFilter
			? {
					...listAudit(auditFilter),
					actors: auditActors(),
					unwritten: unwrittenAudit(),
					sending: exportView(),
					filter: {
						area: auditFilter.area,
						actor: auditFilter.actor,
						result: auditFilter.result,
						q: auditFilter.q,
						from: auditFilter.from,
						to: auditFilter.to
					}
				}
			: null,
		account: {
			username: current.username,
			passkeys: tab === 'account' ? listPasskeys(current.id).length : 0
		},
		security: twoFactorSummary(row),
		passkeys: tab === 'security' ? listPasskeys(current.id) : [],
		passkeyHost: passkeyPlace(event.request, event.url),
		currentSessionId: locals.session!.id,
		dateTime: loadDateTimePrefs(),
		zones: tab === 'general' ? zoneOptions() : [],
		sessionDays: sessionDays(),
		sessionMax: sessionMax(),
		sessions: (tab === 'security' ? listSessions(current.id) : []).map((s) => ({
			id: s.id,
			createdAt: s.createdAt,
			lastSeenAt: s.lastSeenAt,
			ip: s.ip,
			device: describeUserAgent(s.userAgent)
		}))
	});
};

/**
 * The actions whose answers no page reads from `form`: the parts that post them read their own. Their
 * loose answers stay out of its type, which the other tabs are checked against.
 */
const apart = <K extends string>(
	handlers: Record<K, (event: RequestEvent) => Promise<{ ok: boolean }>>
) => handlers as Record<K, (event: RequestEvent) => Promise<{ kind: 'apart'; ok: boolean }>>;

export const actions = {
	...accountActions,
	...maintenanceActions,
	...depsActions,
	...apart({
		...usersActions,
		updateCheck: checkAction,
		updateStart: startAction,
		updateSwitch: switchAction,
		updateRemoveRelease: removeReleaseAction,
		updateRenewPm2: renewPm2Action,
		updateClear: clearAction,
		updateSource: saveSourceAction,
		updateTokenClear: clearTokenAction,
		updateFlag: sourceFlagAction,
		auditExportSave,
		auditExportStop,
		auditExportDropToken,
		dnsAdd: dnsAddAction,
		dnsChange: dnsChangeAction,
		dnsCheck: dnsCheckAction,
		dnsRemove: dnsRemoveAction,
		apiKeyCreate: apiKeyCreateAction,
		apiKeyRevoke: apiKeyRevokeAction
	}),

	saveName: async (event: RequestEvent) => {
		const schema = z
			.object({
				appName: z
					.string()
					.trim()
					.min(1, m.error_required())
					.max(NAME_MAX, m.error_max_length({ max: NAME_MAX }))
			})
			.strict();
		const parsed = await parseForm(event.request, schema);
		// Plain 200 data (not fail(400)) keeps the browser console free of failed-request errors.
		if (!parsed.data) {
			return { kind: 'name' as const, fieldErrors: parsed.fieldErrors, values: parsed.values };
		}
		setSetting('app_name', parsed.data.appName);
		auditBy(event, 'settings.app_name.update', 'app_name', { value: parsed.data.appName });
		return {
			kind: 'name' as const,
			saved: true as const,
			values: { appName: parsed.data.appName }
		};
	},

	saveDateTime: async (event: RequestEvent) => {
		const schema = z
			.object({
				zone: z.string().trim().min(1).max(64),
				dateStyle: z.enum(DATE_STYLES),
				clock: z.enum(CLOCKS)
			})
			.strict();
		const parsed = await parseForm(event.request, schema);
		if (!parsed.data) {
			return { kind: 'datetime' as const, fieldErrors: parsed.fieldErrors, values: parsed.values };
		}
		if (!validZone(parsed.data.zone)) {
			const fieldErrors: FieldErrors = { zone: m.settings_datetime_zone_invalid() };
			return { kind: 'datetime' as const, fieldErrors, values: parsed.values };
		}
		setSetting('datetime_display', parsed.data);
		applyDateTimePrefs();
		auditBy(event, 'settings.datetime.update', 'datetime_display', parsed.data);
		return { kind: 'datetime' as const, saved: true as const, values: parsed.data };
	}
} satisfies Actions;
