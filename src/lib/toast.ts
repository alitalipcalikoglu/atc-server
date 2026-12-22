// The panel's toasts. Everything shows them through here, so that one place decides how long each
// kind stays: an error has to be read, and often copied, before it goes (review: errors left with
// the same four seconds as "saved").
import { toast as sonner } from 'svelte-sonner';

/** How long an error stays; sonner's own time for the rest. */
export const ERROR_TOAST_MS = 12_000;

const error: typeof sonner.error = (message, data) =>
	sonner.error(message, { duration: ERROR_TOAST_MS, ...data });

export const toast: typeof sonner = Object.assign(
	(...args: Parameters<typeof sonner>) => sonner(...args),
	sonner,
	{ error }
);
