<script lang="ts">
	// Updates the panels of several servers in turn; the first that is not well afterwards ends it.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import { routeAction } from '#lib/action-url.js';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FieldGroup from '#lib/components/app/FieldGroup.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { groupsOf, UPDATE_AT_ONCE, updatable, type ServerView } from '#lib/servers.js';

	let { open = $bindable(false), servers }: { open: boolean; servers: readonly ServerView[] } =
		$props();

	const ALL = '*';
	let group = $state(ALL);
	let selected = $state<string[]>([]);
	let jobId = $state<string | null>(null);

	const inGroup = $derived(servers.filter((s) => group === ALL || s.group === group));
	const ready = $derived(inGroup.filter(updatable));
	/** With an update waiting, and a key that may not start it. */
	const waiting = $derived(inGroup.filter((s) => s.id && s.figures?.panelUpdate && !updatable(s)));
	/** Of these no key can do it: their panel does not know the right yet. */
	const old = $derived(waiting.filter((s) => s.state === 'up' && !s.figures?.scopes));
	const locked = $derived(waiting.filter((s) => !old.includes(s)));
	const groups = $derived(groupsOf(servers));
	const all = (): void => void (selected = ready.flatMap((s) => s.id ?? []));
	whenOpened(
		() => open,
		() => {
			group = ALL;
			all();
		}
	);
</script>

<FormDialog
	bind:open
	title={m.servers_rollout_title()}
	description={m.servers_rollout_desc()}
	action={routeAction('/servers', 'rollout')}
	fields={{ servers: selected.join(',') }}
	submitLabel={m.servers_rollout_submit({ count: selected.length })}
	disabled={selected.length === 0}
	size="md"
	onjob={(id: string) => (jobId = id)}
>
	{#if groups.length}
		<SelectField
			id="rollout-group"
			label={m.servers_group()}
			options={[
				{ value: ALL, label: m.servers_group_all() },
				...groups.map((value) => ({ value, label: value }))
			]}
			bind:value={
				() => group,
				(v) => {
					group = v;
					all();
				}
			}
		/>
	{/if}
	{#if ready.length}
		<FieldGroup id="rollout-which" title={m.servers_rollout_which()} cols={1}>
			<CheckboxList
				id="rollout"
				bind:selected
				options={ready.map((s) => ({
					value: s.id ?? '',
					label: m.servers_rollout_item({
						name: s.name,
						from: s.figures?.version ?? '',
						to: s.figures?.panelUpdate ?? ''
					})
				}))}
			/>
		</FieldGroup>
		<NumberField
			id="rollout-at-once"
			name="atOnce"
			label={m.servers_rollout_at_once()}
			help={m.servers_rollout_at_once_help()}
			min={UPDATE_AT_ONCE.min}
			max={UPDATE_AT_ONCE.max}
			value={String(UPDATE_AT_ONCE.normal)}
			required
		/>
	{:else}
		<Notice tone="info">{m.servers_rollout_nothing()}</Notice>
	{/if}
	{#if old.length}
		<Notice tone="warn">
			{m.servers_rollout_old({ names: old.map((s) => s.name).join(', ') })}
		</Notice>
	{/if}
	{#if locked.length}
		<Notice tone="warn">
			{m.servers_rollout_locked({ names: locked.map((s) => s.name).join(', ') })}
		</Notice>
	{/if}
</FormDialog>

<JobDialog bind:jobId title={m.jobkind_servers_update()} />
