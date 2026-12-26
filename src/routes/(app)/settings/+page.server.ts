import { signedIn } from '#lib/server/auth/signed-in.js';
import { errText } from '#lib/server/platform/error-text.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { passwordProblemMessage } from '#lib/server/auth/messages.js';
import {
	describeUserAgent,
	listSessions,
	revokeOtherSessions,
	sessionDays,
	sessionMax,
	setSessionDays,
	revokeSession
} from '#lib/server/auth/sessions.js';
import {
	USERNAME_RE,
	getUserById,
	nextAuthVersion,
	twoFactorSummary,
	unchanged
} from '#lib/server/auth/users.js';
import { audit } from '#lib/server/platform/audit.js';
import { SESSION_DAYS, SESSION_MAX } from '#lib/session-lifetime.js';
import { applyDateTimePrefs, loadDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import { CLOCKS, DATE_STYLES, validZone, zoneOptions } from '#lib/datetime.js';
import { getDb } from '#lib/server/db/index.js';
import { user } from '#lib/server/db/schema.js';
import { parseForm, type FieldErrors } from '#lib/server/platform/forms.js';
import { checkPasswordPolicy, hashPassword, verifyHash } from '#lib/server/security/password.js';
import { secondFactorBySession } from '#lib/server/security/ratelimit.js';
import { clearSecondFactor } from '#lib/server/security/second-factor-lock.js';
import { generateRecoveryCodes, hashRecoveryCodes } from '#lib/server/security/recovery.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import {
	getMaintenance,
	registerMaintenance,
	pruneRecords,
	recordStatus,
	runMaintenance
} from '#lib/server/panel/maintenance.js';
import {
	getNightly,
	type MaintenanceSettings,
	type NightlyTimes
} from '#lib/server/panel/maintenance-settings.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { clearLogsAction } from '#lib/server/panel/log-actions.js';
import { resticCacheBytes, restoresUsage } from '#lib/server/backup/backups.js';
import { applyLogLimits, logUsage } from '#lib/server/panel/log-maintenance.js';
import {
	DAY_TIME,
	LOG_KINDS,
	LOG_LIMITS,
	NIGHTLY_JOBS,
	RECORD_KINDS,
	RECORD_LIMITS,
	RELEASE_LIMIT,
	CACHE_LIMIT
} from '#lib/maintenance.js';
import { DEPENDENCY_IDS } from '#lib/shared/deps.js';
import {
	checkDependencies,
	DEPS_CHECK_JOB,
	loadDependencies,
	upgradeDependency
} from '#lib/server/panel/deps.js';
import { handOver, JobConflictError, runningJob } from '#lib/server/platform/jobs.js';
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
import { dnsCheckAction, dnsRemoveAction, dnsSaveAction } from '#lib/server/dns/actions.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { generateTotpSecret, totpQrSvg, totpUri, verifyTotp } from '#lib/server/security/totp.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { appName } from '#lib/brand.js';
import * as m from '#lib/paraglide/messages.js';
import { auditActors, listAudit, parseAuditFilter } from '#lib/server/platform/audit-view.js';
import { apiKeyCreateAction, apiKeyRevokeAction } from '#lib/server/api/actions.js';
import { apiKeyView, listApiKeys } from '#lib/server/api/keys.js';
import type { ApiEndpointView } from '#lib/api.js';
import { ENDPOINTS } from '../../api/v1/[...path]/endpoints.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const NAME_MAX = 40;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.settings);
	const { locals } = event;
	const current = signedIn({ locals });
	const row = getUserById(current.id)!;
	// the Updates tab reads the agent and runs behind the sensitive-action guard; the other tabs stay a single cheap load
	const tab = event.url.searchParams.get('tab');
	const onUpdates = tab === 'updates';
	// the first tab is also what a missing or unknown name shows
	const onGeneral = ![
		'account',
		'security',
		'maintenance',
		'dependencies',
		'updates',
		'audit',
		'dns',
		'api'
	].includes(tab ?? '');
	// the maintenance tab deletes records, so it sits behind the same guard
	const onMaintenance = tab === 'maintenance';
	// the dependencies tab reads the agent and starts upgrade jobs
	const onDependencies = tab === 'dependencies';
	// who did what from where: as sensitive as the actions themselves
	const onAudit = tab === 'audit';
	// the DNS provider can open records on the user's domains
	const onDns = tab === 'dns';
	// API keys reach everything their scopes name
	const onApi = tab === 'api';
	if (onUpdates || onMaintenance || onDependencies || onAudit || onDns || onApi) requireSudo(event);
	const auditFilter = onAudit ? parseAuditFilter(event.url.searchParams) : null;
	// the two disk walks of the maintenance tab run side by side
	const [logs, restores, cacheBytes] = onMaintenance
		? await Promise.all([
				logUsage().catch(() => null),
				restoresUsage().catch(() => null),
				resticCacheBytes()
			])
		: [null, null, null];
	return {
		updates: onUpdates ? await loadUpdates() : null,
		dns: onDns ? { provider: dnsSettings() } : null,
		api: onApi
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
		dependencies: onDependencies ? await loadDependencies().catch(() => null) : null,
		maintenance: onMaintenance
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
		account: { username: current.username },
		security: twoFactorSummary(row),
		currentSessionId: locals.session!.id,
		dateTime: loadDateTimePrefs(),
		zones: onGeneral ? zoneOptions() : [],
		sessionDays: sessionDays(),
		sessionMax: sessionMax(),
		sessions: (tab === 'security' ? listSessions(current.id) : []).map((s) => ({
			id: s.id,
			createdAt: s.createdAt,
			lastSeenAt: s.lastSeenAt,
			ip: s.ip,
			device: describeUserAgent(s.userAgent)
		}))
	};
};

const usernameSchema = z.object({ username: z.string().trim().toLowerCase() }).strict();
const passwordSchema = z
	.object({
		current: z.string().max(1024),
		password: z.string().max(1024),
		confirm: z.string().max(1024)
	})
	.strict();
const revokeSchema = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const emptySchema = z.object({}).strict();
const totpEnableSchema = z
	.object({ secret: z.string().regex(/^[A-Z2-7]{32}$/), code: z.string().trim().min(1).max(16) })
	.strict();

const totpSetup = async (username: string, secret: string) => ({
	kind: 'totp' as const,
	secret,
	qrSvg: await totpQrSvg(totpUri(secret, appName(getSetting('app_name')), username))
});

// The Updates tab reads its outcomes from the action responses itself; typing them as one opaque
// shape keeps the loose `Outcome` index signature out of the `form` type of the other tabs.
type UpdateOutcome = () => Promise<{ kind: 'update' }>;
const updateActions = {
	updateCheck: checkAction,
	updateStart: startAction,
	updateSwitch: switchAction,
	updateRemoveRelease: removeReleaseAction,
	updateRenewPm2: renewPm2Action,
	updateClear: clearAction,
	updateSource: saveSourceAction,
	updateTokenClear: clearTokenAction,
	updateFlag: sourceFlagAction,
	dnsSave: dnsSaveAction,
	dnsCheck: dnsCheckAction,
	dnsRemove: dnsRemoveAction,
	apiKeyCreate: apiKeyCreateAction,
	apiKeyRevoke: apiKeyRevokeAction
} as unknown as Record<
	| 'updateCheck'
	| 'updateStart'
	| 'updateSwitch'
	| 'updateRemoveRelease'
	| 'updateRenewPm2'
	| 'updateClear'
	| 'updateSource'
	| 'updateTokenClear'
	| 'updateFlag'
	| 'dnsSave'
	| 'dnsCheck'
	| 'dnsRemove'
	| 'apiKeyCreate'
	| 'apiKeyRevoke',
	UpdateOutcome
>;

export const actions: Actions = {
	...updateActions,

	saveName: async ({ request, getClientAddress, locals }) => {
		const schema = z
			.object({
				appName: z
					.string()
					.trim()
					.min(1, m.error_required())
					.max(NAME_MAX, m.error_max_length({ max: NAME_MAX }))
			})
			.strict();
		const parsed = await parseForm(request, schema);
		// Plain 200 data (not fail(400)) keeps the browser console free of failed-request errors.
		if (!parsed.data) {
			return { kind: 'name' as const, fieldErrors: parsed.fieldErrors, values: parsed.values };
		}
		setSetting('app_name', parsed.data.appName);
		audit(
			signedIn({ locals }).username,
			'settings.app_name.update',
			'app_name',
			{ value: parsed.data.appName },
			getClientAddress()
		);
		return {
			kind: 'name' as const,
			saved: true as const,
			values: { appName: parsed.data.appName }
		};
	},

	saveDateTime: async ({ request, getClientAddress, locals }) => {
		const schema = z
			.object({
				zone: z.string().trim().min(1).max(64),
				dateStyle: z.enum(DATE_STYLES),
				clock: z.enum(CLOCKS)
			})
			.strict();
		const parsed = await parseForm(request, schema);
		if (!parsed.data) {
			return { kind: 'datetime' as const, fieldErrors: parsed.fieldErrors, values: parsed.values };
		}
		if (!validZone(parsed.data.zone)) {
			const fieldErrors: FieldErrors = { zone: m.settings_datetime_zone_invalid() };
			return { kind: 'datetime' as const, fieldErrors, values: parsed.values };
		}
		setSetting('datetime_display', parsed.data);
		applyDateTimePrefs();
		audit(
			signedIn({ locals }).username,
			'settings.datetime.update',
			'datetime_display',
			parsed.data,
			getClientAddress()
		);
		return { kind: 'datetime' as const, saved: true as const, values: parsed.data };
	},

	saveMaintenance: async (event) => {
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
	pruneRecords: async (event) => {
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
	clearLogs: async (event) =>
		(await clearLogsAction(event)) as {
			kind: 'logs';
			ok: boolean;
			error?: string;
			freedBytes?: number | null;
		},
	depsCheck: async (event) => {
		requireSudo(event);
		if (runningJob(DEPS_CHECK_JOB))
			return { kind: 'deps' as const, ok: false as const, error: m.deps_check_running() };
		try {
			const followed = await handOver(checkDependencies());
			audit(
				signedIn(event).username,
				'settings.deps.check',
				undefined,
				undefined,
				event.getClientAddress()
			);
			return { kind: 'deps' as const, ok: true as const, ...followed };
		} catch (err) {
			return { kind: 'deps' as const, ok: false as const, error: errText(err) };
		}
	},
	depsUpgrade: async (event) => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ id: z.enum(DEPENDENCY_IDS) }).strict()
		);
		if (!parsed.data)
			return { kind: 'deps' as const, ok: false as const, error: m.deps_error_invalid() };
		try {
			const item = (await loadDependencies()).items.find((d) => d.id === parsed.data.id);
			if (!item?.updatable)
				return { kind: 'deps' as const, ok: false as const, error: m.deps_error_not_updatable() };
			const job = upgradeDependency(item);
			audit(
				signedIn(event).username,
				'settings.deps.upgrade',
				item.id,
				{ package: item.package, from: item.version, to: item.candidate },
				event.getClientAddress()
			);
			return { kind: 'deps' as const, ok: true as const, jobId: job.id };
		} catch (err) {
			if (err instanceof JobConflictError)
				return {
					kind: 'deps' as const,
					ok: false as const,
					error: m.updates_error_running(),
					jobId: err.jobId
				};
			return { kind: 'deps' as const, ok: false as const, error: errText(err) };
		}
	},
	pruneAllRecords: async (event) => {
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
	changeUsername: async ({ request, getClientAddress, locals }) => {
		const parsed = await parseForm(request, usernameSchema);
		if (!parsed.data) return { kind: 'username' as const, fieldErrors: parsed.fieldErrors };
		const username = parsed.data.username;
		if (!USERNAME_RE.test(username)) {
			return {
				kind: 'username' as const,
				fieldErrors: { username: m.account_username_invalid() },
				values: { username }
			};
		}
		const before = signedIn({ locals }).username;
		if (username !== before) {
			getDb()
				.update(user)
				.set({ username, updatedAt: new Date().toISOString() })
				.where(eq(user.id, signedIn({ locals }).id))
				.run();
			audit(before, 'account.username.update', undefined, { to: username }, getClientAddress());
		}
		return { kind: 'username' as const, saved: true as const, values: { username } };
	},

	changePassword: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, passwordSchema);
		if (!parsed.data) return { kind: 'password' as const, fieldErrors: parsed.fieldErrors };
		const { current, password, confirm } = parsed.data;
		const row = getUserById(signedIn({ locals }).id)!;
		const limitKey = `pw:${locals.session!.id}`;
		const wait = secondFactorBySession.blockedFor(limitKey);
		if (wait > 0) {
			return {
				kind: 'password' as const,
				fieldErrors: { _form: m.auth_code_locked({ minutes: Math.ceil(wait / 60) }) }
			};
		}
		const release = secondFactorBySession.reserve(limitKey);
		if (!release) return { kind: 'password' as const, fieldErrors: { _form: m.auth_busy() } };
		let right: boolean;
		try {
			right = await verifyHash(row.passwordHash, current);
			if (!right) secondFactorBySession.fail(limitKey);
		} finally {
			release();
		}
		if (!right) {
			audit(row.username, 'account.password.fail', undefined, undefined, getClientAddress());
			return {
				kind: 'password' as const,
				fieldErrors: { current: m.account_current_password_wrong() }
			};
		}
		const problem = checkPasswordPolicy(password, row.username);
		if (problem) {
			return {
				kind: 'password' as const,
				fieldErrors: { password: passwordProblemMessage(problem) }
			};
		}
		if (password !== confirm) {
			return {
				kind: 'password' as const,
				fieldErrors: { confirm: m.account_password_mismatch() }
			};
		}
		secondFactorBySession.reset(limitKey);
		const passwordHash = await hashPassword(password);
		// only over the password that was checked: two changes at once do not undo each other
		const { changes } = getDb()
			.update(user)
			.set({ passwordHash, authVersion: nextAuthVersion, updatedAt: new Date().toISOString() })
			.where(unchanged(row))
			.run();
		if (changes === 0)
			return {
				kind: 'password' as const,
				fieldErrors: { _form: m.settings_security_changed() }
			};
		// whoever knew the old password may be signed in with it
		revokeOtherSessions(row.id, locals.session!.id);
		audit(row.username, 'account.password.update', undefined, undefined, getClientAddress());
		return { kind: 'password' as const, saved: true as const };
	},

	totpBegin: async (event) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, emptySchema);
		if (!parsed.data) return { kind: 'totp' as const, error: m.error_form_invalid() };
		const row = getUserById(signedIn(event).id)!;
		if (row.totpEnabled) return { kind: 'totp' as const, error: m.settings_2fa_already_enabled() };
		return { ...(await totpSetup(row.username, generateTotpSecret())), ok: true as const };
	},

	totpEnable: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, totpEnableSchema);
		if (!parsed.data) return { kind: 'totp' as const, error: m.error_form_invalid() };
		const row = getUserById(signedIn({ locals }).id)!;
		if (row.totpEnabled) return { kind: 'totp' as const, error: m.settings_2fa_already_enabled() };
		const limitKey = `totp-enable:${row.id}`;
		const wait = secondFactorBySession.blockedFor(limitKey);
		if (wait > 0) {
			return {
				kind: 'totp' as const,
				error: m.auth_code_locked({ minutes: Math.ceil(wait / 60) })
			};
		}
		const { secret } = parsed.data;
		const counter = verifyTotp(secret, parsed.data.code.replace(/\s+/g, ''), null);
		if (counter === null) {
			secondFactorBySession.fail(limitKey);
			return {
				...(await totpSetup(row.username, secret)),
				fieldErrors: { code: m.auth_code_invalid() }
			};
		}
		secondFactorBySession.reset(limitKey);
		const codes = generateRecoveryCodes();
		const recoveryCodes = JSON.stringify(await hashRecoveryCodes(codes));
		const { changes } = getDb()
			.update(user)
			.set({
				totpSecretEnc: encryptSecret(secret),
				totpEnabled: true,
				authVersion: nextAuthVersion,
				totpLastCounter: counter,
				recoveryCodes,
				updatedAt: new Date().toISOString()
			})
			.where(unchanged(row))
			.run();
		// review: of two at once the later one won, and the codes shown for the other were worth nothing
		if (changes === 0) return { kind: 'totp' as const, error: m.settings_security_changed() };
		clearSecondFactor(row.id);
		audit(row.username, 'account.totp.enable', undefined, undefined, getClientAddress());
		return { kind: 'codes' as const, codes, enabled: true as const, ok: true as const };
	},

	totpDisable: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, emptySchema);
		if (!parsed.data) return { kind: 'totp' as const, error: m.error_form_invalid() };
		getDb()
			.update(user)
			.set({
				totpEnabled: false,
				authVersion: nextAuthVersion,
				totpSecretEnc: null,
				totpLastCounter: null,
				recoveryCodes: null,
				updatedAt: new Date().toISOString()
			})
			.where(eq(user.id, signedIn({ locals }).id))
			.run();
		clearSecondFactor(signedIn({ locals }).id);
		audit(
			signedIn({ locals }).username,
			'account.totp.disable',
			undefined,
			undefined,
			getClientAddress()
		);
		return { kind: 'totp' as const, disabled: true as const, ok: true as const };
	},

	regenerateCodes: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, emptySchema);
		if (!parsed.data) return { kind: 'codes' as const, error: m.error_form_invalid() };
		const row = getUserById(signedIn({ locals }).id)!;
		if (!row.totpEnabled) return { kind: 'codes' as const, error: m.settings_security_changed() };
		const codes = generateRecoveryCodes();
		const recoveryCodes = JSON.stringify(await hashRecoveryCodes(codes));
		const { changes } = getDb()
			.update(user)
			.set({ recoveryCodes, authVersion: nextAuthVersion, updatedAt: new Date().toISOString() })
			.where(unchanged(row))
			.run();
		if (changes === 0) return { kind: 'codes' as const, error: m.settings_security_changed() };
		audit(
			signedIn({ locals }).username,
			'account.recovery_codes.regenerate',
			undefined,
			undefined,
			getClientAddress()
		);
		return { kind: 'codes' as const, codes, ok: true as const };
	},

	sessionDays: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const days = z.coerce.number().pipe(z.literal(SESSION_DAYS));
		const parsed = await parseForm(request, z.object({ days }).strict());
		if (!parsed.data)
			return { kind: 'sessionDays' as const, ok: false as const, error: m.error_form_invalid() };
		setSessionDays(parsed.data.days);
		const { username } = signedIn({ locals });
		audit(username, 'settings.session_days', 'session_days', parsed.data, getClientAddress());
		return { kind: 'sessionDays' as const, ok: true as const };
	},

	sessionMax: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const { min, max } = SESSION_MAX;
		const parsed = await parseForm(
			request,
			z.object({ count: z.coerce.number().int().min(min).max(max) }).strict()
		);
		if (!parsed.data)
			return {
				kind: 'sessionMax' as const,
				ok: false as const,
				error: m.maintenance_range({ min, max })
			};
		setSetting('session_max', parsed.data.count);
		const { username } = signedIn({ locals });
		audit(username, 'settings.session_max', 'session_max', parsed.data, getClientAddress());
		return { kind: 'sessionMax' as const, ok: true as const };
	},

	revokeSession: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, revokeSchema);
		if (!parsed.data) return { kind: 'sessions' as const, error: m.error_form_invalid() };
		if (parsed.data.id === locals.session!.id) {
			return { kind: 'sessions' as const, error: m.sessions_cannot_revoke_current() };
		}
		const ok = revokeSession(signedIn({ locals }).id, parsed.data.id);
		if (ok) {
			audit(
				signedIn({ locals }).username,
				'auth.session.revoke',
				parsed.data.id.slice(0, 8),
				undefined,
				getClientAddress()
			);
		}
		return { kind: 'sessions' as const, revoked: 1 };
	},

	revokeOthers: async (event) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, emptySchema);
		if (!parsed.data) return { kind: 'sessions' as const, error: m.error_form_invalid() };
		const count = revokeOtherSessions(signedIn({ locals }).id, locals.session!.id);
		audit(
			signedIn({ locals }).username,
			'auth.session.revoke_others',
			undefined,
			{ count },
			getClientAddress()
		);
		return { kind: 'sessions' as const, revoked: count };
	}
};
