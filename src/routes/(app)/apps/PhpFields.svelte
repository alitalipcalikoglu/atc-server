<script lang="ts">
	// What a PHP app cannot do without: its version and, unless the panel knows it, the folder
	// visitors reach.
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import type { AppValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PhpVersionView } from '#lib/server/apps/php-runtimes.js';

	let {
		values = $bindable(),
		php,
		errors,
		idPrefix,
		folder = true
	}: {
		values: AppValues;
		php: readonly PhpVersionView[];
		errors: Record<string, string>;
		idPrefix: string;
		folder?: boolean;
	} = $props();

	const label = (v: PhpVersionView): string => {
		const { version } = v;
		if (!v.supported) return m.apps_php_option_ended({ version });
		return v.release ? version : m.apps_php_option_missing({ version });
	};
	const chosen = $derived(php.find((v) => v.version === values.phpVersion));
</script>

<SelectField
	id="{idPrefix}-php-version"
	name="phpVersion"
	label={m.apps_field_php()}
	help={chosen && !chosen.supported
		? m.apps_field_php_ended()
		: chosen && !chosen.release
			? m.apps_field_php_missing()
			: m.apps_field_php_help()}
	error={errors.phpVersion}
	options={php.length
		? php.map((v) => ({ value: v.version, label: label(v) }))
		: [{ value: values.phpVersion, label: values.phpVersion }]}
	bind:value={values.phpVersion}
/>
{#if folder}
	<TextField
		id="{idPrefix}-php-dir"
		name="phpDir"
		label={m.apps_field_php_dir()}
		help={m.apps_field_php_dir_help()}
		error={errors.phpDir}
		bind:value={values.phpDir}
	/>
{/if}
