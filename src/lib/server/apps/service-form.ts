// The `action` form action shared by /services and /services/[name].
import { signedIn } from '#lib/server/auth/signed-in.js';
import { errMessage } from '#lib/shared/error-message.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { serviceAction } from '#lib/server/host/system.js';
import { SERVICE_ACTIONS } from '#lib/services.js';
import { unitName } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';

const schema = z.object({ unit: unitName, verb: z.enum(SERVICE_ACTIONS) }).strict();

export type ServiceActionResult =
	| {
			kind: 'service';
			ok: true;
			name: string;
			action: (typeof SERVICE_ACTIONS)[number];
			/** The unit's state after the action: the page shows it without reading the unit again. */
			active: string;
			enabled: string;
			/** systemd is still at it: the state is the one on the way. */
			pending?: boolean;
	  }
	| { kind: 'service'; ok: false; error: string };

/** Plain 200 data on failure (not fail()) keeps the browser console free of failed-request errors. */
export async function serviceActionHandler(event: RequestEvent): Promise<ServiceActionResult> {
	requireSudo(event);
	const parsed = await parseForm(event.request, schema);
	if (!parsed.data) {
		return { kind: 'service', ok: false, error: m.services_error_invalid() };
	}
	const { unit: name, verb: action } = parsed.data;
	try {
		const result = await serviceAction(name, action);
		audit(signedIn(event).username, `service.${action}`, name, result, event.getClientAddress());
		return {
			kind: 'service',
			ok: true,
			name,
			action,
			active: result.active,
			enabled: result.enabled,
			...(result.pending ? { pending: true } : {})
		};
	} catch (err) {
		audit(
			signedIn(event).username,
			`service.${action}.failed`,
			name,
			{ error: errMessage(err) },
			event.getClientAddress()
		);
		return {
			kind: 'service',
			ok: false,
			error: errText(err)
		};
	}
}
