// Form-action bodies of the terminal page: closing a detached shell from the list without
// attaching to it first. Audited like every other service-affecting action.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/action-kit.js';
import { agent } from '#lib/server/agent/client.js';
import { parseForm } from '#lib/server/forms.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'terminal';
const closeForm = z.object({ id: z.string().min(1).max(64) }).strict();

export async function closeSessionAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, closeForm);
	if (!p.data) return invalid('close', m.error_form_invalid(), p.fieldErrors);
	const { id } = p.data;
	return guarded(event, AREA, 'close', id, async () => {
		await agent.call('terminal.close', { id }, { timeoutMs: 5000 });
	});
}
