// The `action` form action shared by /services and /services/[name].
import { guarded, refused } from '#lib/server/platform/action-kit.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { serviceAction } from '#lib/server/host/system.js';
import { SERVICE_ACTIONS } from '#lib/services.js';
import { unitName } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';

const schema = z.object({ unit: unitName, verb: z.enum(SERVICE_ACTIONS) }).strict();

/**
 * `active`, `enabled`: the unit's state after the action, so the page need not read the unit again.
 * `pending`: systemd is still at it, and the state is the one on the way.
 * Plain 200 data on failure (not fail()) keeps the browser console free of failed-request errors.
 */
export async function serviceActionHandler(event: RequestEvent) {
	requireSudo(event);
	const parsed = await parseForm(event.request, schema);
	if (!parsed.data) return refused('service', m.services_error_invalid());
	const { verb: action } = parsed.data;
	// named as systemd does before anything asks what may be done with it
	const name = parsed.data.unit.includes('.') ? parsed.data.unit : `${parsed.data.unit}.service`;
	let after: Awaited<ReturnType<typeof serviceAction>> | undefined;
	return guarded(
		event,
		'service',
		{ log: action, as: 'service' },
		name,
		async () => {
			after = await serviceAction(name, action);
			const { active, enabled, pending } = after;
			return { name, action, active, enabled, ...(pending ? { pending: true } : {}) };
		},
		() => ({ ...after })
	);
}
