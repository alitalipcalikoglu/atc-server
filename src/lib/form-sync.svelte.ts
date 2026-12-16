import { untrack } from 'svelte';

/**
 * Copies saved values into a form's fields, at first and whenever they really change on the server.
 * Page data is reloaded often (after any action, by the refresh button) and
 * every reload brings new objects: an effect on the object itself would wipe what is being typed.
 */
export function syncForm<T>(saved: () => T, apply: (values: T) => void): void {
	const key = $derived(JSON.stringify(saved()));
	$effect(() => {
		void key;
		untrack(() => apply(saved()));
	});
}
