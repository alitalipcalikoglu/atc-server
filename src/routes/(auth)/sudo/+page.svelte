<script lang="ts">
	import AuthCard from '#lib/components/app/AuthCard.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SecondFactorForm from '#lib/components/app/SecondFactorForm.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<PageTitle section={m.sudo_title()} />

<AuthCard title={m.sudo_title()} description={m.sudo_description()}>
	<SecondFactorForm
		recovery={data.recovery}
		error={form?.error}
		fieldError={form?.fieldError}
		submitLabel={m.sudo_submit()}
	>
		{#snippet hidden()}
			<input type="hidden" name="next" value={data.next} />
		{/snippet}
	</SecondFactorForm>
</AuthCard>
