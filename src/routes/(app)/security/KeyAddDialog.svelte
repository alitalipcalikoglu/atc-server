<script lang="ts">
	// A key for an account: pasted, or made by the server, whose private half is shown once.
	import KeyHowTo from './KeyHowTo.svelte';
	import KeyGenerated from './KeyGenerated.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import type { UserView } from '#lib/security.js';

	let {
		open = $bindable(false),
		user,
		sshPorts
	}: {
		open?: boolean;
		user: UserView;
		/** Every port sshd listens on; empty when the open tab does not read them. */
		sshPorts: readonly number[];
	} = $props();

	const KEY_TABS = ['manual', 'auto'] as const;
	type KeyTab = (typeof KEY_TABS)[number];
	const keyTabLabels: Record<KeyTab, () => string> = {
		manual: m.security_key_tab_manual,
		auto: m.security_key_tab_auto
	};
	let keyText = $state('');
	let keyTab = $state<KeyTab>('manual');
	let generated = $state<{ fileName: string; privateKey: string } | null>(null);
</script>

<FormDialog
	bind:open
	size="md"
	title={m.security_key_add_title({ name: user.name })}
	description={m.security_key_add_desc({ name: user.name })}
	action={act(keyTab === 'manual' ? 'addKey' : 'generateKey')}
	fields={{ user: user.name }}
	submitLabel={keyTab === 'manual' ? m.security_key_add_submit() : m.security_key_generate_submit()}
	keepOpen={keyTab === 'auto'}
	disabled={generated !== null}
	cancelLabel={generated ? m.job_close() : undefined}
	onsuccess={(d: Record<string, unknown>) => {
		if (keyTab === 'manual') {
			toast.success(m.security_key_added({ name: user.name }));
			return;
		}
		if (typeof d.fileName === 'string' && typeof d.privateKey === 'string')
			generated = { fileName: d.fileName, privateKey: d.privateKey };
		toast.success(m.security_key_generated({ name: user.name }));
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<!-- a made key stays alone on screen until the dialog closes: it is shown only once -->
		{#if generated}
			<KeyGenerated user={user.name} port={sshPorts[0] ?? null} {...generated} />
		{:else}
			<PageTabs
				tabs={KEY_TABS}
				labels={keyTabLabels}
				value={keyTab}
				onselect={(t: KeyTab) => (keyTab = t)}
			>
				{#snippet children(t: KeyTab)}
					{#if t === 'manual'}
						<KeyHowTo user={user.name} port={sshPorts[0] ?? null} />
						<TextareaField
							id="key-text"
							name="key"
							rows={4}
							mono
							label={m.security_field_key()}
							help={m.security_field_key_help()}
							error={errors.key}
							bind:value={keyText}
							required
						/>
					{:else}
						<p class="text-sm">{m.security_key_auto_intro({ name: user.name })}</p>
						<Muted>{m.security_key_auto_note()}</Muted>
					{/if}
				{/snippet}
			</PageTabs>
		{/if}
	{/snippet}
</FormDialog>
