<script lang="ts">
	// What a new WordPress asks: where it keeps its content and who runs it.
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { NEW_DATABASE, type AppValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		values = $bindable(),
		databases,
		errors,
		idPrefix
	}: {
		values: AppValues;
		/** The databases WordPress can use beside a new one. */
		databases: readonly { id: string; name: string }[];
		errors: Record<string, string>;
		idPrefix: string;
	} = $props();
</script>

<SelectField
	id="{idPrefix}-wp-database"
	name="wpDatabase"
	label={m.apps_wp_database()}
	help={values.wpDatabase === NEW_DATABASE
		? m.apps_wp_database_help()
		: m.apps_wp_database_shared()}
	error={errors.wpDatabase}
	options={[
		{ value: NEW_DATABASE, label: m.apps_wp_database_new() },
		...databases.map((d) => ({ value: d.id, label: d.name }))
	]}
	bind:value={values.wpDatabase}
/>
<TextField
	id="{idPrefix}-wp-user"
	name="wpUser"
	label={m.apps_wp_user()}
	error={errors.wpUser}
	autocomplete="off"
	bind:value={values.wpUser}
	required
/>
<TextField
	id="{idPrefix}-wp-email"
	name="wpEmail"
	label={m.apps_wp_email()}
	help={m.apps_wp_email_help()}
	error={errors.wpEmail}
	autocomplete="off"
	bind:value={values.wpEmail}
	required
/>
<NewPasswordFields
	idPrefix="{idPrefix}-"
	name="wpPassword"
	confirmName="wpConfirm"
	label={m.apps_wp_password()}
	help={m.apps_wp_password_help()}
	{errors}
	bind:password={values.wpPassword}
	bind:confirm={values.wpConfirm}
/>
