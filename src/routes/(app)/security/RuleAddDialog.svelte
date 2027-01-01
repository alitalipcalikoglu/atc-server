<script lang="ts">
	// A new rule of the firewall.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import UndoNote from './UndoNote.svelte';
	import { toastSaved } from '#lib/saved-toast.js';
	import { act } from '#lib/action-url.js';
	import { actionOptions, protoOptions } from '#lib/security-labels.js';
	import { ruleRefuses } from '#lib/shared/undo-rules.js';

	let {
		open = $bindable(false),
		firewallOn
	}: {
		open?: boolean;
		/** A rule refuses or lets in only while the firewall is on. */
		firewallOn: boolean;
	} = $props();

	let ruleAction = $state('allow');
	let rulePort = $state('');
	let ruleProto = $state('tcp');
	let ruleFrom = $state('');
	let ruleComment = $state('');
</script>

<FormDialog
	bind:open
	title={m.security_rule_add_title()}
	description={m.security_rule_add_desc()}
	action={act('addRule')}
	submitLabel={m.security_rule_add_submit()}
	onsuccess={(d: { warning?: string }) => toastSaved(d, m.security_rule_added({ port: rulePort }))}
>
	{#snippet children(errors: Record<string, string>)}
		<SelectField
			id="rule-action"
			name="action"
			label={m.security_field_action()}
			options={actionOptions()}
			bind:value={ruleAction}
			error={errors.action}
		/>
		<TextField
			id="rule-port"
			name="port"
			label={m.security_field_port()}
			help={m.security_field_port_help()}
			error={errors.port}
			bind:value={rulePort}
			required
		/>
		<SelectField
			id="rule-proto"
			name="proto"
			label={m.security_field_proto()}
			options={protoOptions()}
			bind:value={ruleProto}
			error={errors.proto}
		/>
		<TextField
			id="rule-from"
			name="from"
			label={m.security_field_from()}
			help={m.security_field_from_help()}
			error={errors.from}
			bind:value={ruleFrom}
		/>
		<TextField
			id="rule-comment"
			name="comment"
			label={m.security_field_comment()}
			help={m.security_field_comment_help()}
			error={errors.comment}
			maxlength={60}
			bind:value={ruleComment}
		/>
		{#if firewallOn && ruleRefuses(ruleAction)}<UndoNote area="firewall" />{/if}
	{/snippet}
</FormDialog>
