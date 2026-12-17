import { toast } from 'svelte-sonner';

/** A site that was saved but needs attention: stays until it is closed, there is something to do. */
export function showSiteWarning(warning: unknown): void {
	if (typeof warning === 'string') toast.warning(warning, { duration: Infinity });
}
