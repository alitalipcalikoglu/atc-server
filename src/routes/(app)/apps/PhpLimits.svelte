<script lang="ts">
	// How much a PHP app may take: per request, and how many requests at the same time.
	import NumberField from '#lib/components/app/NumberField.svelte';
	import { PHP_VALUES, type AppValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		values = $bindable(),
		errors,
		idPrefix
	}: { values: AppValues; errors: Record<string, string>; idPrefix: string } = $props();
</script>

<NumberField
	id="{idPrefix}-php-memory"
	name="phpMemory"
	label={m.apps_field_php_memory()}
	help={m.apps_field_php_memory_help()}
	error={errors.phpMemory}
	suffix="MB"
	min={PHP_VALUES.memory.min}
	max={PHP_VALUES.memory.max}
	step={16}
	bind:value={values.phpMemory}
	required
/>
<NumberField
	id="{idPrefix}-php-upload"
	name="phpUpload"
	label={m.apps_field_php_upload()}
	help={m.apps_field_php_upload_help()}
	error={errors.phpUpload}
	suffix="MB"
	min={PHP_VALUES.upload.min}
	max={PHP_VALUES.upload.max}
	step={1}
	bind:value={values.phpUpload}
	required
/>
<NumberField
	id="{idPrefix}-php-seconds"
	name="phpSeconds"
	label={m.apps_field_php_seconds()}
	help={m.apps_field_php_seconds_help()}
	error={errors.phpSeconds}
	suffix={m.apps_unit_seconds()}
	min={PHP_VALUES.seconds.min}
	max={PHP_VALUES.seconds.max}
	step={1}
	bind:value={values.phpSeconds}
	required
/>
<NumberField
	id="{idPrefix}-php-children"
	name="phpChildren"
	label={m.apps_field_php_children()}
	help={m.apps_field_php_children_help()}
	error={errors.phpChildren}
	min={PHP_VALUES.children.min}
	max={PHP_VALUES.children.max}
	step={1}
	bind:value={values.phpChildren}
	required
/>
