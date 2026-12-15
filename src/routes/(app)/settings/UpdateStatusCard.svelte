<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatDateTimeSeconds } from '#lib/format.js';
	import { postAction } from '#lib/post-action.js';
	import { checkErrorText } from '#lib/update-labels.js';
	import { formatVersion, keptPrevious } from '#lib/updates.js';
	import type { UpdatesData } from '#lib/server/update-view.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		data,
		onrun
	}: {
		data: UpdatesData;
		/** A run was started: the page opens the progress dialog for it. */
		onrun: (id: string) => void;
	} = $props();

	const act = (name: string): string => actionUrl(page.url.search, name);
	const latest = $derived(data.check.available ? data.check.latest : null);
	const last = $derived(data.last);
	const running = $derived(last?.status === 'running');
	const upToDate = $derived(!latest && !!data.check.checkedAt && !data.check.error);

	let checking = $state(false);
	let checkError = $state<string | null>(null);
	let confirmOpen = $state(false);
	let dismissing = $state(false);

	const items = $derived([
		{ label: m.selfupdate_current(), value: formatVersion(data.current) },
		{
			label: m.selfupdate_checked_at(),
			value: data.check.checkedAt
				? formatDateTimeSeconds(data.check.checkedAt)
				: m.selfupdate_never_checked()
		}
	]);
	const shownError = $derived(
		checkError ?? (data.check.error ? checkErrorText(data.check.error) : null)
	);

	async function check(): Promise<void> {
		checking = true;
		checkError = null;
		const res = await postAction(act('updateCheck'), {});
		checking = false;
		if (!res.ok) {
			checkError = res.error;
			// the failed check is still a check: its time and server-side error land in the card
			await invalidateAll();
			return;
		}
		const version = typeof res.data.version === 'string' ? formatVersion(res.data.version) : '';
		toast.success(
			res.data.available
				? m.selfupdate_check_found({ version })
				: res.data.found
					? m.selfupdate_check_current()
					: m.selfupdate_check_none()
		);
	}

	async function dismiss(): Promise<void> {
		dismissing = true;
		const res = await postAction(act('updateClear'), {});
		dismissing = false;
		if (!res.ok) toast.error(res.error);
	}
	const lastText = $derived.by((): string => {
		if (!last) return '';
		const version = formatVersion(last.version);
		switch (last.status) {
			case 'done':
				return m.selfupdate_last_done({ version });
			case 'failed':
				return m.selfupdate_last_failed({ version });
			case 'rolled_back':
				return m.selfupdate_last_rolled_back({ version });
			default:
				return m.selfupdate_last_unknown();
		}
	});
</script>

<Card.Root>
	<Card.Header>
		<Card.Title class="flex flex-wrap items-center gap-2">
			<h2>{m.selfupdate_status_title()}</h2>
			{#if upToDate}<StatusBadge tone="ok" text={m.selfupdate_up_to_date()} />{/if}
		</Card.Title>
		<Card.Description>{m.selfupdate_status_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex min-w-0 flex-col gap-4">
		{#if last && last.status !== 'running'}
			<Alert.Root
				variant={keptPrevious(last.status) ? 'destructive' : 'default'}
				role="status"
				data-testid="update-last"
			>
				<CircleCheckIcon />
				<Alert.Title>{lastText}</Alert.Title>
				<Alert.Description>
					{#if last.error}<span class="block">{last.error}</span>{/if}
					<LoadingButton
						variant="secondary"
						class="tap mt-2"
						loading={dismissing}
						onclick={dismiss}
					>
						{m.selfupdate_dismiss()}
					</LoadingButton>
				</Alert.Description>
			</Alert.Root>
		{/if}
		<KeyValue {items} />
		<FormError message={shownError ?? undefined} title={m.selfupdate_check_failed()} />
		{#if latest}
			<WarnAlert
				title={m.selfupdate_available_title({ version: formatVersion(latest.version) })}
				testid="update-available"
			>
				<span class="block">
					{m.selfupdate_published({
						name: latest.name,
						date: formatDateTime(latest.publishedAt)
					})}
					{#if latest.prerelease}· {m.selfupdate_prerelease()}{/if}
				</span>
				<!-- A scrollable region must be reachable by keyboard. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<pre
					class="mt-2 max-h-56 overflow-auto rounded-md border bg-background p-3 font-sans text-sm whitespace-pre-wrap text-foreground"
					tabindex="0"
					aria-label={m.selfupdate_notes()}
					data-testid="update-notes">{latest.notes || m.selfupdate_no_notes()}</pre>
				{#if latest.htmlUrl}
					<Button
						href={latest.htmlUrl}
						target="_blank"
						rel="noopener noreferrer"
						variant="link"
						class="tap mt-1 px-0"
					>
						{m.selfupdate_github_link()}
					</Button>
				{/if}
			</WarnAlert>
		{/if}
		<div class="flex flex-wrap gap-2">
			{#if latest}
				<Button class="tap" disabled={running} onclick={() => (confirmOpen = true)}>
					{m.selfupdate_start()}
				</Button>
			{/if}
			<LoadingButton
				variant="secondary"
				class="tap"
				loading={checking}
				disabled={running}
				onclick={check}
			>
				{checking ? m.selfupdate_checking() : m.selfupdate_check()}
			</LoadingButton>
		</div>
	</Card.Content>
</Card.Root>

{#if latest}
	{@const version = formatVersion(latest.version)}
	<FormDialog
		bind:open={confirmOpen}
		title={m.selfupdate_start_title({ version })}
		description={m.selfupdate_start_desc()}
		action={act('updateStart')}
		fields={{ tag: latest.tag }}
		submitLabel={m.selfupdate_start_submit()}
		onsuccess={(d: Record<string, unknown>) => {
			if (typeof d.updateId === 'string') onrun(d.updateId);
		}}
	/>
{/if}
