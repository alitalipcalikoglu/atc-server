// The one way a page reads an endpoint of the panel: the answer is of the type the endpoint is held
// to (`api-replies.ts`), and an answer that is not one is an error, never an empty list.
import { track } from '#lib/loading.svelte.js';

/** The endpoint answered, but with an error; `status` is what it said. */
export class ReplyError extends Error {
	readonly status: number;
	/** What the endpoint said to the person, when it said anything. */
	readonly said: string | null;
	constructor(status: number, said: string | null = null) {
		super(String(status));
		this.status = status;
		this.said = said;
	}
}

type Options = {
	signal?: AbortSignal;
	/** Not shown by the page's loader: a timer or typing asks, not a click. */
	quiet?: boolean;
	get?: typeof fetch;
};

export async function getJson<T>(url: string, options: Options = {}): Promise<T> {
	const { signal, quiet = false, get = fetch } = options;
	const asked = get(url, { signal, headers: { accept: 'application/json' } });
	const res = await (quiet ? asked : track(asked));
	if (!res.ok) {
		const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
		throw new ReplyError(res.status, typeof body?.message === 'string' ? body.message : null);
	}
	return (await res.json()) as T;
}
