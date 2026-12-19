// Posts a SvelteKit form action from a click handler (toggles, row verbs) and reports the outcome
// the way the form components do: `{ ok: true, data }` or `{ ok: false, error }`.
import { deserialize } from '$app/forms';
import { invalidateAll } from '$app/navigation';
import * as m from '#lib/paraglide/messages.js';
import { readResult } from '#lib/form-submit.svelte.js';
import { track } from '#lib/loading.svelte.js';
import { live } from '#lib/live.svelte.js';

export type ActionResult =
	| { ok: true; data: Record<string, unknown> }
	| { ok: false; error: string; fieldErrors: Record<string, string> };

export async function postAction(
	url: string,
	fields: Record<string, string>
): Promise<ActionResult> {
	try {
		// the global loader covers the post and the data refresh that follows it
		const result = await track(
			fetch(url, {
				method: 'POST',
				body: new URLSearchParams(fields),
				headers: { 'x-sveltekit-action': 'true' }
			}).then(async (res) => deserialize(await res.text()))
		);
		if (result.type === 'redirect') {
			window.location.assign(result.location);
			return { ok: false, error: m.files_error_invalid(), fieldErrors: {} };
		}
		if (result.type === 'success' && result.data?.ok === true) {
			live.refreshed();
			await track(invalidateAll());
			return { ok: true, data: result.data };
		}
		const answer = readResult(result);
		return answer.ok ? { ok: true, data: answer.data } : answer;
	} catch {
		return { ok: false, error: m.form_send_failed(), fieldErrors: {} };
	}
}
