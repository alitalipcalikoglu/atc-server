<script lang="ts">
	// Restarts the server after a confirm. While a backup, an upgrade or other work runs, the first
	// answer is a refusal that names it; the dialog stays open and asks whether to cut that work.
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { toast } from '#lib/toast.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		label,
		title,
		description,
		confirmLabel,
		done,
		failed = (error) => void toast.error(error)
	}: {
		label: string;
		title: string;
		description: string;
		confirmLabel: string;
		done: () => void;
		failed?: (error: string, data: Record<string, unknown> | undefined) => void;
	} = $props();

	let open = $state(false);
	/** What would be cut, as the refusal said it. */
	let cuts = $state('');
	let askAgain = false;

	function setOpen(value: boolean): void {
		if (value && !open) cuts = '';
		open = value || askAgain;
		askAgain = false;
	}
	function refused(error: string, data: Record<string, unknown> | undefined): void {
		if (typeof data?.running !== 'string') return failed(error, data);
		cuts = error;
		askAgain = true;
	}
</script>

<ConfirmForm
	action={routeAction('/server', 'reboot')}
	fields={cuts ? { force: 'true' } : {}}
	{label}
	{title}
	description={cuts || description}
	confirmLabel={cuts ? m.server_power_reboot_anyway() : confirmLabel}
	bind:open={() => open, setOpen}
	{done}
	failed={refused}
/>
