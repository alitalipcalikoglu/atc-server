// The next times a cron expression fires, kept in step with a form field while it is edited:
// asked from the server (its clock and time zone decide), a moment after the typing stops.
import type { Replies } from '#lib/api-replies.js';
import { getJson } from '#lib/get-json.js';

const DEBOUNCE_MS = 300;

export type CronPreview = { readonly runs: string[]; readonly valid: boolean };

/**
 * Call while a component initializes; read reactively: `expr` the field, `saved` the stored
 * expression and its runs from the page data (shown without asking).
 */
export function cronPreview(
	expr: () => string,
	saved: () => { expr: string; runs: string[] },
	count: number
): CronPreview {
	let runs = $state<string[]>([]);
	let valid = $state(true);
	$effect(() => {
		const value = expr().trim();
		const stored = saved();
		if (value === stored.expr.trim()) {
			runs = stored.runs;
			valid = true;
			return;
		}
		if (!value) {
			runs = [];
			valid = true;
			return;
		}
		const ask = new AbortController();
		const url = `/api/backups/schedule?cron=${encodeURIComponent(value)}&count=${count}`;
		const load = async (): Promise<void> => {
			try {
				const body = await getJson<Replies['backups/schedule']>(url, {
					signal: ask.signal,
					quiet: true
				});
				runs = body.runs;
				valid = body.valid;
			} catch {
				// a newer value or a closed page cancelled it, or the panel could not say
			}
		};
		const timer = setTimeout(() => void load(), DEBOUNCE_MS);
		return () => {
			clearTimeout(timer);
			ask.abort();
		};
	});
	return {
		get runs() {
			return runs;
		},
		get valid() {
			return valid;
		}
	};
}
