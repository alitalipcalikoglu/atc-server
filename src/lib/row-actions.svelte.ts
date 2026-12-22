// Sends form actions from click handlers (row verbs, switches, confirms): posts to the open page,
// says which one is running and reports the outcome as a toast.
import { SvelteSet } from 'svelte/reactivity';
import { toast } from '#lib/toast.js';
import { act } from '#lib/action-url.js';
import { postAction, type ActionResult } from '#lib/post-action.js';
import { followJob } from '#lib/jobs-tray.svelte.js';

type Data = Record<string, unknown>;

/** What a successful action says: the toast text, or nothing when `done` showed the result itself. */
export type Done = (data: Data) => string | void;

export class RowActions {
	#running = new SvelteSet<string>();

	/** Is this one (or, without a key, any one) still running? */
	busy(key?: string): boolean {
		return key === undefined ? this.#running.size > 0 : this.#running.has(key);
	}

	async run(
		name: string,
		fields: Record<string, string>,
		done: Done,
		{
			key = name,
			failed = (error) => void toast.error(error)
		}: {
			/** What `busy()` is asked about: the id of the row when every row has the action. */
			key?: string;
			/** Shows the error somewhere else than in a toast. */
			failed?: (error: string) => void;
		} = {}
	): Promise<ActionResult> {
		this.#running.add(key);
		try {
			const result = await postAction(act(name), fields);
			if (result.ok) {
				const text = done(result.data);
				// work that goes on as a job: its window says when it is done, not a toast now
				if (!followJob(result.data) && text) toast.success(text);
			} else failed(result.error);
			return result;
		} finally {
			this.#running.delete(key);
		}
	}
}
