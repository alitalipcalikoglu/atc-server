<script lang="ts">
	// Who of the VPN devices may reach a site, an app, the panel, SSH or a port.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import VpnAccessFields from '#lib/components/vpn/VpnAccessFields.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';
	import { act } from '#lib/action-url.js';
	import {
		VPN_RULE_KINDS,
		parsePortTarget,
		type VpnRuleKind,
		type VpnRuleView,
		type VpnView,
		vpnKindLabels,
		vpnRuleName
	} from '#lib/vpn.js';
	import { untrack } from 'svelte';

	let {
		open = $bindable(false),
		rule,
		vpn
	}: {
		open?: boolean;
		/** The rule that is edited; null for a new one. */
		rule: VpnRuleView | null;
		vpn: VpnView;
	} = $props();

	const was = untrack(() => rule);
	const at = was?.kind === 'port' ? parsePortTarget(was.target) : null;
	let kind = $state<VpnRuleKind>(was?.kind ?? 'site');
	let target = $state(was?.kind === 'site' || was?.kind === 'app' ? was.target : '');
	let port = $state(at ? String(at.port) : '');
	let proto = $state<string>(at?.proto ?? 'tcp');
	let all = $state((was?.devices ?? null) === null);
	let selected = $state<string[]>([...(was?.devices ?? [])]);
	const targetOptions = $derived(
		(kind === 'site' ? vpn.targets.sites : vpn.targets.apps).map((t) => ({
			value: t.id,
			label: t.name
		}))
	);
</script>

<FormDialog
	bind:open
	title={rule ? m.vpn_rule_edit_title({ name: vpnRuleName(rule) }) : m.vpn_rule_add_title()}
	description={m.vpn_rule_dialog_desc()}
	action={act('vpnRuleSave')}
	fields={rule ? { kind: rule.kind, target: rule.target } : {}}
	submitLabel={m.action_save()}
	onsuccess={(data: Record<string, unknown>) => toastSaved(data, m.vpn_rule_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		{#if !rule}
			<SelectField
				id="vpn-rule-kind"
				name="kind"
				label={m.vpn_rule_kind()}
				options={VPN_RULE_KINDS.map((k) => ({ value: k, label: vpnKindLabels[k]() }))}
				bind:value={() => kind, (v) => ((kind = v), (target = ''))}
			/>
			{#if kind === 'site' || kind === 'app'}
				<SelectField
					id="vpn-rule-target"
					name="target"
					label={kind === 'site' ? m.vpn_kind_site() : m.vpn_kind_app()}
					options={targetOptions}
					bind:value={target}
					error={errors.target}
				/>
			{:else if kind === 'port'}
				<NumberField
					id="vpn-rule-port"
					name="port"
					label={m.vpn_kind_port()}
					min={1}
					max={65535}
					bind:value={port}
					error={errors.target}
					required
				/>
				<SelectField
					id="vpn-rule-proto"
					name="proto"
					label={m.vpn_rule_proto()}
					options={[
						{ value: 'tcp', label: 'TCP' },
						{ value: 'udp', label: 'UDP' }
					]}
					bind:value={proto}
				/>
			{:else}
				<Muted>{kind === 'panel' ? m.vpn_rule_panel_help() : m.vpn_rule_ssh_help()}</Muted>
			{/if}
		{/if}
		<VpnAccessFields devices={vpn.devices} bind:all bind:selected error={errors.devices} />
	{/snippet}
</FormDialog>
