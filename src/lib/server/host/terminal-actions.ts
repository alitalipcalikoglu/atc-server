// Form-action bodies of the terminal page: closing a listed shell (or all of them but the one
// still waiting, detached) without attaching first. Audited like every other service-affecting action.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { openShells } from '#lib/server/host/terminal.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { agent } from '#lib/server/agent/client.js';
import { parseForm } from '#lib/server/platform/forms.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'terminal';
const closeForm = z.object({ id: z.string().min(1).max(64) }).strict();
const closeAllForm = z.object({ keep: z.string().max(64).default('') }).strict();

export async function closeSessionAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, closeForm);
	if (!p.data) return invalid('close', m.error_form_invalid(), p.fieldErrors);
	const { id } = p.data;
	return guarded(event, AREA, 'close', id, async () => {
		await agent.call('terminal.close', { id }, { timeoutMs: 5000 });
	});
}

export async function closeAllSessionsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, closeAllForm);
	if (!p.data) return invalid('closeAll', m.error_form_invalid(), p.fieldErrors);
	const { keep } = p.data;
	return guarded(event, AREA, 'closeAll', keep || '*', async () => {
		const me = signedIn(event).username;
		// only waiting shells of this account: the ones open in a tab and those of the others stay
		const ids = (await openShells())
			.filter((s) => !s.attached && s.by === me && s.id !== keep)
			.map((s) => s.id);
		for (const id of ids) await agent.call('terminal.close', { id }, { timeoutMs: 5000 });
		return { count: ids.length };
	});
}
