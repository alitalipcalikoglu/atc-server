<script lang="ts">
	// The fields of an uptime check, for adding one and for changing it: what is watched (only when
	// adding), its name and address, how often and how long, and what counts as an answer.
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import {
		UPTIME_DOWN_AFTER,
		UPTIME_INTERVALS,
		UPTIME_KINDS,
		uptimeAlertDelay,
		uptimeIntervalLabel,
		type UptimeKind,
		type UptimeTargets,
		type UptimeView
	} from '#lib/uptime.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		check = null,
		targets,
		errors
	}: {
		/** The check being changed; null when adding one. */
		check?: UptimeView | null;
		targets: UptimeTargets;
		errors: Record<string, string>;
	} = $props();

	const kindLabels: Record<UptimeKind, () => string> = {
		site: m.uptime_kind_site,
		app: m.uptime_kind_app,
		url: m.uptime_kind_url
	};
	// svelte-ignore state_referenced_locally
	let kind = $state<UptimeKind>(check?.kind ?? (targets.sites.length ? 'site' : 'url'));
	let picked = $state('');
	// svelte-ignore state_referenced_locally
	let interval = $state(String(check?.interval ?? 5));
	// svelte-ignore state_referenced_locally
	let downAfter = $state(String(check?.downAfter ?? 2));
	const list = $derived(kind === 'site' ? targets.sites : kind === 'app' ? targets.apps : []);
	// a kind without the picked target starts with its first one
	const target = $derived(list.some((t) => t.id === picked) ? picked : (list[0]?.id ?? ''));
	const chosen = $derived(list.find((t) => t.id === target));
	const intervalOptions = UPTIME_INTERVALS.map((v) => ({
		value: String(v),
		label: uptimeIntervalLabel(v)
	}));
	const urlHelp = $derived(
		(check?.kind ?? kind) === 'url'
			? m.uptime_url_help_url()
			: (check?.kind ?? kind) === 'app'
				? m.uptime_url_help_app()
				: m.uptime_url_help_site()
	);
</script>

{#if !check}
	<SelectField
		id="uptime-kind"
		name="kind"
		label={m.uptime_kind()}
		options={UPTIME_KINDS.map((k) => ({ value: k, label: kindLabels[k]() }))}
		error={errors.kind}
		bind:value={kind}
	/>
	{#if kind !== 'url'}
		<SelectField
			id="uptime-target"
			name="target"
			label={kind === 'site' ? m.uptime_target_site() : m.uptime_target_app()}
			options={list.map((t) => ({ value: t.id, label: t.name }))}
			help={list.length ? undefined : m.uptime_target_none()}
			error={errors.target}
			bind:value={() => target, (v) => (picked = v)}
		/>
	{/if}
{/if}
<TextField
	id="uptime-name"
	name="name"
	label={m.uptime_name()}
	help={(check?.kind ?? kind) === 'url' ? m.uptime_name_help_url() : m.uptime_name_help()}
	value={check?.name ?? ''}
	placeholder={chosen?.name}
	error={errors.name}
/>
<TextField
	id="uptime-url"
	name="url"
	label={m.uptime_url()}
	help={urlHelp}
	value={check?.urlCustom || check?.kind === 'url' ? check.url : ''}
	placeholder={check && check.kind !== 'url' ? check.url : chosen?.url}
	required={(check?.kind ?? kind) === 'url'}
	error={errors.url}
/>
<SelectField
	id="uptime-interval"
	name="interval"
	label={m.uptime_interval()}
	options={intervalOptions}
	error={errors.interval}
	bind:value={interval}
/>
<SelectField
	id="uptime-down-after"
	name="downAfter"
	label={m.uptime_down_after()}
	options={UPTIME_DOWN_AFTER.map((n) => ({
		value: String(n),
		label: m.uptime_down_after_option({ count: n })
	}))}
	help={m.uptime_down_after_help({
		count: Number(downAfter),
		delay: uptimeAlertDelay(Number(interval), Number(downAfter))
	})}
	error={errors.downAfter}
	bind:value={downAfter}
/>
<NumberField
	id="uptime-timeout"
	name="timeout"
	label={m.uptime_timeout()}
	suffix={m.uptime_seconds()}
	min={1}
	max={30}
	value={String(check?.timeoutSec ?? 10)}
	error={errors.timeout}
/>
<NumberField
	id="uptime-status"
	name="expectStatus"
	label={m.uptime_expect_status()}
	help={m.uptime_expect_status_help()}
	min={100}
	max={599}
	value={check?.expectStatus == null ? '' : String(check.expectStatus)}
	error={errors.expectStatus}
/>
<TextField
	id="uptime-keyword"
	name="keyword"
	label={m.uptime_keyword()}
	help={m.uptime_keyword_help()}
	value={check?.keyword ?? ''}
	error={errors.keyword}
/>
