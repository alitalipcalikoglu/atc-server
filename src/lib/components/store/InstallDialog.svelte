<script lang="ts">
	// Installs one store template: its questions, the stack name and an optional site domain; then
	// the job log, then the notes and the generated passwords, shown once.
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import StoreFields from '#lib/components/store/StoreFields.svelte';
	import ComposeReview from '#lib/components/store/ComposeReview.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import { showDnsResult } from '#lib/site-warning.js';
	import type { StoreItem } from '#lib/store.js';

	let {
		item = $bindable(),
		stacks,
		dnsReady = false,
		domain = '',
		https = false,
		action = act('install')
	}: {
		item: StoreItem | null;
		stacks: string[];
		dnsReady?: boolean;
		/** The site address offered first. */
		domain?: string;
		/** HTTPS is ticked first. */
		https?: boolean;
		/** Where the form goes, when another page shows the dialog. */
		action?: string;
	} = $props();
	// with a DNS provider: the domain is pointed at this server, as in the new site window
	let dns = $state(true);

	type Result = {
		name: string;
		notes: string;
		secrets: { key: string; label: string; value: string }[];
		site: string | null;
		kept: boolean;
	};
	let jobId = $state<string | null>(null);
	let result = $state<Result | null>(null);
	/** How the installation ended; null while it runs (its window can be closed before). */
	let ok = $state<boolean | null>(null);
	const title = $derived(
		ok === null
			? m.store_result_running_title
			: ok
				? m.store_result_title
				: m.store_result_failed_title
	);

	/** The template id, or the first free `<id>-<n>`. */
	const freeName = (id: string): string => {
		if (!stacks.includes(id)) return id;
		for (let n = 2; ; n++) if (!stacks.includes(`${id}-${n}`)) return `${id}-${n}`;
	};
	const shown = $derived(item);

	const done = (data: Record<string, unknown>): void => {
		const r = data as Partial<Result> & { jobId?: string };
		showDnsResult(data.dns);
		result = {
			name: shown?.name ?? '',
			notes: r.notes ?? '',
			secrets: r.secrets ?? [],
			site: r.site ?? null,
			kept: r.kept === true
		};
		item = null;
		ok = null;
		jobId = typeof r.jobId === 'string' ? r.jobId : null;
	};
</script>

{#if shown}
	<FormDialog
		bind:open={
			() => item !== null,
			(v) => {
				if (!v) item = null;
			}
		}
		title={m.store_install_title({ name: shown.name })}
		description={m.store_install_desc()}
		{action}
		fields={{ ref: shown.ref }}
		submitLabel={m.store_install_submit()}
		onsuccess={done}
	>
		{#snippet children(errors: Record<string, string>)}
			<ComposeReview findings={shown.review} />
			<TextField
				id="store-stack"
				name="stack"
				label={m.store_stack_name()}
				help={m.store_stack_name_help()}
				value={freeName(shown.id)}
				maxlength={63}
				error={errors.stack}
				required
			/>
			{#if shown.hasWeb}
				<TextField
					id="store-domain"
					name="domain"
					value={domain}
					label={m.store_domain()}
					help={shown.httpsRequired
						? m.store_domain_help_https()
						: shown.domainRequired
							? m.store_domain_help_required()
							: m.store_domain_help()}
					required={shown.domainRequired}
					placeholder={m.store_domain_placeholder()}
					maxlength={253}
					error={errors.domain}
				>
					{#snippet action()}
						<div class="flex shrink-0 items-center gap-2">
							<Checkbox
								id="store-https"
								name="https"
								value="on"
								checked={https || shown.httpsRequired}
							/>
							<Label for="store-https">{m.store_https()}</Label>
						</div>
					{/snippet}
				</TextField>
				{#if dnsReady}
					<SwitchField
						id="store-dns"
						name="dns"
						values={['1', '0']}
						label={m.sites_field_dns()}
						bind:checked={dns}
					/>
				{/if}
			{/if}
			<StoreFields fields={shown.fields} {errors} />
		{/snippet}
	</FormDialog>
{/if}

<JobDialog
	bind:jobId
	title={m.store_install_job({ name: result?.name ?? '' })}
	onend={(good: boolean) => (ok = good)}
/>

{#if result && jobId === null}
	{@const r = result}
	<Dialog.Root
		bind:open={
			() => result !== null,
			(v) => {
				if (!v) result = null;
			}
		}
	>
		<Dialog.Content data-testid="store-result">
			<Dialog.Header>
				<Dialog.Title>{title({ name: r.name })}</Dialog.Title>
				<Dialog.Description>{m.store_result_desc()}</Dialog.Description>
			</Dialog.Header>
			<div class="flex min-w-0 flex-col gap-4">
				{#if ok === false}
					<Notice tone="err" testid="store-result-failed">{m.store_result_failed_desc()}</Notice>
				{:else if ok === null}
					<Notice tone="info" testid="store-result-running">{m.store_result_running_desc()}</Notice>
				{/if}
				{#if r.kept}
					<Notice tone="info" testid="store-result-kept">{m.store_result_kept()}</Notice>
				{/if}
				{#if r.secrets.length}
					<Notice tone="warn" title={m.store_secrets_once_title()}>
						{m.store_secrets_once_desc()}
					</Notice>
					{#each r.secrets as s (s.key)}
						<div class="flex min-w-0 flex-col gap-1">
							<Muted as="span">{s.label}</Muted>
							<CommandBlock command={s.value} label={m.store_secret_copy({ label: s.label })} />
						</div>
					{/each}
				{/if}
				{#if r.notes && ok !== false}<p class="text-sm break-words">{r.notes}</p>{/if}
			</div>
			<Dialog.Footer>
				{#if r.site && ok}
					<Button
						variant="secondary"
						class="tap"
						href={r.site}
						target="_blank"
						rel="noopener noreferrer"
					>
						<ExternalLinkIcon class="size-4" aria-hidden="true" />
						{m.store_open_site()}
					</Button>
				{/if}
				<Button class="tap" onclick={() => (result = null)}>
					{r.secrets.length ? m.store_result_close_secrets() : m.store_result_close()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{/if}
