<script lang="ts">
	// Who gets in at all: a password in front of the site, and the addresses that may ask.
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import type { SiteRulesView } from '#lib/site-rules.js';
	import type { SiteView } from '#lib/sites.js';
	import * as m from '#lib/paraglide/messages.js';
	import RuleTextDialog from './RuleTextDialog.svelte';

	let { site, rules }: { site: SiteView; rules: SiteRulesView } = $props();

	let dialog = $state<'auth' | 'allow' | null>(null);
	const count = (text: string): number => text.split('\n').filter((l) => l.trim()).length;
</script>

<SectionCard title={m.siterules_access_title()} description={m.siterules_access_desc()}>
	<SettingRow label={m.siterules_auth_label()} description={m.siterules_auth_desc()}>
		{#snippet badge()}
			<span data-testid="site-auth">
				{#if rules.authUser}
					<StatusBadge tone="ok" text={m.siterules_auth_on({ user: rules.authUser })} />
				{:else}
					<StatusBadge tone="muted" text={m.siterules_auth_off()} />
				{/if}
			</span>
		{/snippet}
		{#snippet control()}
			<div class="flex flex-wrap items-center justify-end gap-2">
				<Button variant="secondary" class="tap" onclick={() => (dialog = 'auth')}>
					{rules.authUser ? m.siterules_auth_change() : m.siterules_auth_set()}
				</Button>
				{#if rules.authUser}
					<ConfirmForm
						action={act('rulesAuthClear')}
						label={m.siterules_auth_clear()}
						title={m.siterules_auth_clear_title()}
						description={m.siterules_auth_clear_desc({ domains: site.domains.join(', ') })}
						confirmLabel={m.siterules_auth_clear_submit()}
						done={() => m.siterules_auth_cleared()}
						failed={(error: string) => toast.error(error)}
					/>
				{/if}
			</div>
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.siterules_allow_label()}
		description={rules.allow
			? m.siterules_allow_count({ count: count(rules.allow) })
			: m.siterules_allow_everyone()}
	>
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={() => (dialog = 'allow')}>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

<FormDialog
	bind:open={() => dialog === 'auth', (v) => (dialog = v ? 'auth' : null)}
	title={m.siterules_auth_label()}
	description={m.siterules_auth_dialog_desc()}
	action={act('rulesAuth')}
	submitLabel={m.siterules_auth_submit()}
	onsuccess={() => {
		dialog = null;
		toast.success(m.siterules_auth_saved());
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="rules-auth-user"
			name="user"
			label={m.siterules_auth_user()}
			value={rules.authUser ?? ''}
			autocomplete="off"
			required
			error={errors.user}
		/>
		<NewPasswordFields
			idPrefix="rules-auth-"
			label={m.siterules_auth_password()}
			help={m.siterules_auth_password_help()}
			{errors}
		/>
	{/snippet}
</FormDialog>

<RuleTextDialog
	bind:open={() => dialog === 'allow', (v) => (dialog = v ? 'allow' : null)}
	title={m.siterules_allow_label()}
	description={m.siterules_allow_dialog_desc()}
	action="rulesAllow"
	name="allow"
	label={m.siterules_allow_field()}
	help={m.siterules_allow_help()}
	saved={rules.allow}
	done={m.siterules_allow_saved()}
/>
