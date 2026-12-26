<script lang="ts">
	// Starts, stops, updates or restarts the services of a stack.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SitesDownNotice from '#lib/components/app/SitesDownNotice.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { act } from '#lib/action-url.js';
	import { stackSites, type StackVerb, type StackSummary } from '#lib/docker.js';

	let {
		open = $bindable(false),
		stack,
		verb,
		onjob
	}: {
		open?: boolean;
		stack: StackSummary;
		verb: StackVerb;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	const verbTitles: Record<StackVerb, (o: { name: string }) => string> = {
		up: m.docker_stack_up_title,
		down: m.docker_stack_down_title,
		update: m.docker_update_title,
		restart: m.docker_stack_restart_title
	};
	const verbSubmits: Record<StackVerb, () => string> = {
		up: m.docker_stack_up_submit,
		down: m.docker_stack_down_submit,
		update: m.docker_update_submit,
		restart: m.docker_stack_restart_submit
	};
</script>

<FormDialog
	bind:open
	danger={verb === 'down'}
	title={verbTitles[verb]({ name: stack.name })}
	description={verb === 'down'
		? m.docker_stack_down_desc({ count: stack.containers.length })
		: verb === 'update'
			? m.docker_stack_update_desc()
			: stack.services.length
				? m.docker_stack_verb_desc({ services: stack.services.join(', ') })
				: m.docker_stack_verb_desc_plain()}
	action={act('stackVerb')}
	fields={{ name: stack.name, verb }}
	submitLabel={verbSubmits[verb]()}
	onjob={(id: string) => onjob(id, m.docker_job_stack({ name: stack.name }))}
>
	{#if verb === 'down'}<SitesDownNotice sites={stackSites(stack)} />{/if}
</FormDialog>
