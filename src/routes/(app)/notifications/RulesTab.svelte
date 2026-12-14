<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import {
		HYSTERESIS_POINTS,
		RULE_LIMITS,
		RULE_NUMBERS,
		type RuleFlag,
		type RuleNumber
	} from '#lib/notifications.js';
	import { postAction } from '#lib/post-action.js';
	import type { NotifyRules } from '#lib/server/notify/events.js';
	import * as m from '#lib/paraglide/messages.js';

	let { rules }: { rules: NotifyRules } = $props();

	const act = (name: string): string => actionUrl(page.url.search, name);

	const labels: Record<
		RuleNumber,
		{ label: () => string; suffix: () => string; help?: () => string }
	> = {
		diskPercent: {
			label: m.notif_rule_disk,
			suffix: m.notif_unit_percent,
			help: m.notif_rule_disk_help
		},
		cpuPercent: { label: m.notif_rule_cpu, suffix: m.notif_unit_percent },
		memoryPercent: { label: m.notif_rule_memory, suffix: m.notif_unit_percent },
		sustainMinutes: {
			label: m.notif_rule_sustain,
			suffix: m.notif_unit_minutes,
			help: m.notif_rule_sustain_help
		},
		repeatMinutes: {
			label: m.notif_rule_repeat,
			suffix: m.notif_unit_minutes,
			help: m.notif_rule_repeat_help
		},
		certDays: { label: m.notif_rule_cert, suffix: m.notif_unit_days, help: m.notif_rule_cert_help },
		failedLogins: {
			label: m.notif_rule_logins,
			suffix: m.notif_unit_attempts,
			help: m.notif_rule_logins_help
		}
	};
	const flags: { flag: RuleFlag; label: () => string; desc: () => string }[] = [
		{ flag: 'notifyDeploys', label: m.notif_flag_deploys, desc: m.notif_flag_deploys_desc },
		{ flag: 'notifyBackups', label: m.notif_flag_backups, desc: m.notif_flag_backups_desc },
		{
			flag: 'notifySecurityUpdates',
			label: m.notif_flag_security,
			desc: m.notif_flag_security_desc
		}
	];

	let values = $state<Record<RuleNumber, string>>({
		diskPercent: '',
		cpuPercent: '',
		memoryPercent: '',
		sustainMinutes: '',
		repeatMinutes: '',
		certDays: '',
		failedLogins: ''
	});
	let busy = $state(false);
	let flagBusy = $state<RuleFlag | null>(null);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});

	// the saved rules refresh the form
	$effect(() => {
		for (const k of RULE_NUMBERS) values[k] = String(rules[k]);
	});

	async function setFlag(flag: RuleFlag, value: boolean): Promise<void> {
		flagBusy = flag;
		const r = await postAction(act('ruleFlag'), { flag, value: String(value) });
		flagBusy = null;
		if (r.ok)
			toast.success(m.notif_flag_saved({ name: flags.find((f) => f.flag === flag)!.label() }));
		else toast.error(r.error);
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.notif_thresholds_title()}</h2></Card.Title>
		<Card.Description>{m.notif_thresholds_desc({ points: HYSTERESIS_POINTS })}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			action={act('rulesSave')}
			class="flex flex-col gap-4"
			data-testid="rules-form"
			novalidate
			use:enhance={() => {
				busy = true;
				error = null;
				fieldErrors = {};
				return async ({ result, update }) => {
					busy = false;
					const res = result.type === 'success' ? result.data : undefined;
					if (res?.ok) {
						await update({ reset: false });
						toast.success(m.notif_rules_saved());
					} else {
						error = typeof res?.error === 'string' ? res.error : m.notif_error_invalid();
						fieldErrors = (res?.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<FormError message={error ?? undefined} />
			<div class="grid gap-4 md:grid-cols-2">
				{#each RULE_NUMBERS as k (k)}
					<NumberField
						id="rule-{k}"
						name={k}
						label={labels[k].label()}
						suffix={labels[k].suffix()}
						help={labels[k].help?.()}
						error={fieldErrors[k]}
						min={RULE_LIMITS[k].min}
						max={RULE_LIMITS[k].max}
						bind:value={values[k]}
						required
					/>
				{/each}
			</div>
			<div class="flex justify-end">
				<LoadingButton type="submit" loading={busy} class="tap">{m.action_save()}</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.notif_flags_title()}</h2></Card.Title>
		<Card.Description>{m.notif_flags_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="divide-y">
		{#each flags as f (f.flag)}
			<SettingRow label={f.label()} description={f.desc()}>
				{#snippet control()}
					<Switch
						bind:checked={() => rules[f.flag], (v) => void setFlag(f.flag, v)}
						disabled={flagBusy === f.flag}
						aria-label={f.label()}
					/>
				{/snippet}
			</SettingRow>
		{/each}
	</Card.Content>
</Card.Root>
