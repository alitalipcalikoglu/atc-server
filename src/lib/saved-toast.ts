import { toast } from '#lib/toast.js';

type Data = Record<string, unknown>;

/** What did not follow a change that is done (`warning`, said by the server); true when there was. */
export function warnOf(data: Data): boolean {
	if (typeof data.warning !== 'string') return false;
	toast.warning(data.warning, { duration: 30_000 });
	return true;
}

/** Saved, or the warning in its place. */
export function toastSaved(data: Data, done: string): void {
	if (!warnOf(data)) toast.success(done);
}
