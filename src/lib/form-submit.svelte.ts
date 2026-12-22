// The one way a form is sent: `use:enhance={x.enhance}`.
// FormSubmit  the action answers `{ ok, error?, fieldErrors? }` and the form shows it itself.
// PageSubmit  the answer arrives through the page's `form` prop; only "busy" is tracked.
import { followJob } from '#lib/jobs-tray.svelte.js';
import { live } from '#lib/live.svelte.js';
import type { ActionResult, SubmitFunction } from '$app/forms';
import { toast } from '#lib/toast.js';
import * as m from '#lib/paraglide/messages.js';
import { begin } from '#lib/loading.svelte.js';

type Data = Record<string, unknown>;
type Options = {
	/** Runs when the form is sent: forget the previous answer. */
	onstart?: () => void;
	/** The action answered `ok`; called before the page data is fetched again. */
	onok?: (data: Data) => void;
	/** The action answered `ok` and the page shows its result (the data was fetched again). */
	onsettled?: (data: Data) => void;
	/** Anything else, after `error` and `fieldErrors` were set. */
	onerror?: (error: string, data: Data | undefined) => void;
	/** Fetch the page data again: after a success (default), whatever the answer, or not at all. */
	refresh?: 'ok' | 'always' | 'never';
	/** The request and its refresh are over, however it went. */
	onend?: () => void;
};

/** The answer of an action, with a message for every way it can fail. */
export function readResult(
	result: ActionResult
): { ok: true; data: Data } | { ok: false; error: string; fieldErrors: Record<string, string> } {
	if (result.type === 'error')
		return {
			ok: false,
			error: result.status === 403 ? m.form_refused() : m.form_send_failed(),
			fieldErrors: {}
		};
	const data = result.type === 'redirect' ? undefined : (result.data as Data | undefined);
	if (result.type === 'success' && data?.ok === true) return { ok: true, data };
	const fields = data?.fieldErrors;
	// no message from the action: "the values are invalid" only when it marked a field; anything
	// else was called that too, whatever had gone wrong (review)
	const fallback =
		fields && typeof fields === 'object' && Object.keys(fields).length > 0
			? m.files_error_invalid()
			: m.form_failed();
	return {
		ok: false,
		error: typeof data?.error === 'string' ? data.error : fallback,
		fieldErrors: fields && typeof fields === 'object' ? (fields as Record<string, string>) : {}
	};
}

export class FormSubmit {
	busy = $state(false);
	error = $state<string | null>(null);
	fieldErrors = $state<Record<string, string>>({});
	#options: Options;

	constructor(options: Options = {}) {
		this.#options = options;
	}

	/** Forgets the last answer (a dialog that opens again). */
	clear(): void {
		this.error = null;
		this.fieldErrors = {};
	}

	enhance: SubmitFunction = () => {
		const { onstart } = this.#options;
		this.busy = true;
		this.clear();
		onstart?.();
		// the global loader runs from the click until the page shows the result
		const end = begin();
		return async ({ result, update }) => {
			try {
				await this.#settle(result, update);
			} finally {
				this.busy = false;
				end();
				this.#options.onend?.();
			}
		};
	};

	async #settle(
		result: ActionResult,
		update: (opts?: { reset?: boolean; navigate?: boolean }) => Promise<void>
	): Promise<void> {
		const { onok, onsettled, onerror, refresh = 'ok' } = this.#options;
		if (result.type === 'redirect') return update({ reset: false });
		// `navigate: false` everywhere: a dialog that posts to another page's action (the panel
		// home's setup dialogs) stays where it is instead of following the result to that page
		const answer = readResult(result);
		if (answer.ok) {
			followJob(answer.data);
			onok?.(answer.data);
		} else {
			this.error = answer.error;
			this.fieldErrors = answer.fieldErrors;
			onerror?.(answer.error, result.type === 'error' ? undefined : result.data);
		}
		// an `error` result must not reach update(): it would replace the page with the error page
		if (result.type !== 'error' && (refresh === 'always' || (refresh === 'ok' && answer.ok))) {
			live.refreshed();
			await update({ reset: false, navigate: false });
		}
		if (answer.ok) onsettled?.(answer.data);
	}
}

export class PageSubmit {
	busy = $state(false);
	#reset: boolean;
	#onend: (() => void) | undefined;

	constructor({
		reset = false,
		onend
	}: {
		/** Empty the fields after a success. */
		reset?: boolean;
		/** The request and its refresh are over, however it went. */
		onend?: () => void;
	} = {}) {
		this.#reset = reset;
		this.#onend = onend;
	}

	enhance: SubmitFunction = () => {
		this.busy = true;
		const end = begin();
		return async ({ result, update }) => {
			try {
				// update() would replace the page, and what was typed, with the error page
				if (result.type === 'error')
					toast.error(result.status === 403 ? m.form_refused() : m.form_send_failed());
				else await update({ reset: this.#reset, navigate: false });
			} finally {
				this.busy = false;
				end();
				this.#onend?.();
			}
		};
	};
}
