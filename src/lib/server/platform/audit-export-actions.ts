// Form actions of Settings › Audit log: where the lines are sent besides this server.
import { X509Certificate } from 'node:crypto';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { AUDIT_EXPORT_KINDS } from '#lib/audit-export.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { getSetting } from '#lib/server/settings.js';
import { guarded, invalid, type Outcome } from './action-kit.js';
import { ExportChangedError, startExport, stopExport, type AuditExport } from './audit-export.js';
import { parseForm } from './forms.js';
import { UnsafeTargetError } from './safe-fetch.js';

const AREA = 'settings';
const flag = z
	.enum(['true', 'false'])
	.default('false')
	.transform((v) => v === 'true');
const form = z
	.object({
		kind: z.enum(AUDIT_EXPORT_KINDS),
		url: z.string().trim().max(2000).default(''),
		token: z.string().trim().max(4000).default(''),
		host: z
			.string()
			.trim()
			.max(253)
			.regex(/^[A-Za-z0-9.:_-]*$/)
			.default(''),
		port: z.coerce.number().int().min(1).max(65535).default(6514),
		tls: flag,
		ca: z.string().trim().max(20_000).default(''),
		allowPrivate: flag
	})
	.strict();

function isCert(pem: string): boolean {
	try {
		return new X509Certificate(pem).ca;
	} catch {
		return false;
	}
}
function problems(d: z.infer<typeof form>): Record<string, string> {
	if (d.kind === 'https') {
		const scheme = URL.canParse(d.url) ? new URL(d.url).protocol : '';
		const right = scheme === 'https:' || (scheme === 'http:' && d.allowPrivate);
		return right ? {} : { url: m.audit_export_url_error() };
	}
	if (!d.host) return { host: m.error_required() };
	return d.ca && !isCert(d.ca) ? { ca: m.audit_export_ca_error() } : {};
}

export async function auditExportSave(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, form);
	if (!p.data) return invalid('auditExport', m.error_form_invalid(), p.fieldErrors);
	const d = p.data;
	const fieldErrors = problems(d);
	if (Object.keys(fieldErrors).length)
		return invalid('auditExport', m.error_form_invalid(), fieldErrors);
	const before = getSetting('audit_export');
	// a token is kept only for the address it was given for
	const kept = before?.kind === 'https' && before.url === d.url ? before.tokenEnc : null;
	const { kind, url, host, port, tls, allowPrivate } = d;
	const x: AuditExport = {
		...{ kind, url: '', host: '', port, tls, allowPrivate, tokenEnc: null, ca: null },
		...(kind === 'https'
			? { url, tokenEnc: d.token ? encryptSecret(d.token) : kept }
			: { host, ca: tls && d.ca ? d.ca : null })
	};
	const target = kind === 'https' ? new URL(url).host : `${host}:${port}`;
	return start(event, 'audit_export.save', target, x);
}
/** Stores the target once a line has reached it (`startExport`); where the sending stands is kept. */
const start = (
	event: RequestEvent,
	kind: string,
	target: string,
	x: AuditExport
): Promise<Outcome> =>
	guarded(
		event,
		AREA,
		kind,
		target,
		() => startExport(x, signedIn(event).username),
		undefined,
		(err) =>
			err instanceof UnsafeTargetError
				? { error: m.audit_export_unsafe() }
				: err instanceof ExportChangedError
					? { error: m.audit_export_changed() }
					: null
	);
/**
 * Takes the token away and leaves the rest: an empty field keeps the one that is set, and stopping
 * the sending to be rid of it lost the place where it stood.
 */
export async function auditExportDropToken(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const x = getSetting('audit_export');
	if (x?.kind !== 'https' || x.tokenEnc === null)
		return invalid('auditExport', m.audit_export_no_token());
	return start(event, 'audit_export.token_removed', new URL(x.url).host, { ...x, tokenEnc: null });
}
export function auditExportStop(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = getSetting('audit_export')?.kind ?? 'none';
	return guarded(event, AREA, 'audit_export.stop', kind, () => stopExport());
}
