<script lang="ts">
	// Add or change a remote disk (SMB/NFS/SFTP…): Server › Disks and the backup repository dialog
	// show this one form. It posts to /server; the mount runs as a job the caller follows.
	// The fields follow the kind; the server tries the connection first.
	import { untrack } from 'svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import HostKeyNotice from '#lib/components/app/HostKeyNotice.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { routeAction } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import { diskKindLabels } from '#lib/remote-disk-labels.js';
	import {
		DISK_KINDS,
		diskMount,
		type DiskForm,
		type RemoteDiskView,
		type SecretField as Secret
	} from '#lib/remote-disks.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';

	let {
		open = $bindable(false),
		disk,
		onstarted
	}: {
		open?: boolean;
		/** null adds a new one. The form keeps what was typed until it is mounted anew. */
		disk: RemoteDiskView | null;
		onstarted: (jobId: string, name: string) => void;
	} = $props();

	const EMPTY: DiskForm = {
		kind: 'smb',
		name: '',
		host: '',
		share: '',
		domain: '',
		path: '',
		version: '4',
		user: '',
		auth: 'password',
		password: '',
		privateKey: '',
		endpoint: '',
		region: 'us-east-1',
		bucket: '',
		prefix: '',
		accessKey: '',
		secretKey: '',
		url: '',
		port: '',
		uid: '0',
		gid: '0',
		uploadLimit: '0',
		readOnly: 'false'
	};
	let f = $state<DiskForm>(untrack(() => ({ ...EMPTY, ...disk?.form })));
	const kind = $derived(f.kind);
	type HostKey = { key: string; fingerprint: string };
	/** What an SFTP server showed, for the address it was read from. */
	let shown = $state.raw<{ at: string; keys: HostKey[] } | null>(null);
	const address = $derived(`${f.kind} ${f.host} ${f.port}`);
	const keys = $derived(shown?.at === address ? shown.keys : null);
	const isSet = (s: Secret): boolean => disk !== null && disk.secrets.includes(s);
</script>

<FormDialog
	bind:open
	title={disk ? m.rdisk_edit_title({ name: disk.name }) : m.rdisk_add_title()}
	description={m.rdisk_dialog_desc()}
	action={routeAction('/server', 'diskSave')}
	fields={{
		mode: disk ? 'edit' : 'create',
		readOnly: f.readOnly,
		...(keys ? { hostKeys: keys.map((k) => k.key).join('\n') } : {}),
		...(disk ? { name: disk.name, kind: disk.kind } : {})
	}}
	submitLabel={kind === 'sftp' && !keys && !disk
		? m.servers_install_next()
		: disk
			? m.rdisk_submit_edit()
			: m.rdisk_submit_add()}
	keepOpen
	onsuccess={(data: Record<string, unknown>) => {
		// the first answer of an SFTP server is its keys; the second one started the job
		const said = data.hostKeys as HostKey[] | undefined;
		if (said) shown = { at: address, keys: said };
	}}
	onjob={(id: string) => {
		open = false;
		onstarted(id, f.name);
	}}
>
	{#snippet children(errors: Record<string, string>)}
		{#if !disk}
			<SelectField
				id="rdisk-kind"
				name="kind"
				label={m.rdisk_field_kind()}
				options={DISK_KINDS.map((k) => ({ value: k, label: diskKindLabels[k]() }))}
				bind:value={f.kind}
			/>
			<TextField
				id="rdisk-name"
				name="name"
				label={m.rdisk_field_name()}
				help={m.rdisk_field_name_help({ mount: diskMount(f.name || 'arsiv') })}
				error={errors.name}
				autocomplete="off"
				required
				bind:value={f.name}
			/>
		{/if}

		{#if kind === 'smb' || kind === 'nfs' || kind === 'sftp'}
			<TextField
				id="rdisk-host"
				name="host"
				label={m.rdisk_field_host()}
				help={m.rdisk_field_host_help()}
				error={errors.host}
				autocomplete="off"
				required
				bind:value={f.host}
			/>
		{/if}
		{#if kind === 'smb' || kind === 'sftp'}
			<NumberField
				id="rdisk-port"
				name="port"
				label={m.rdisk_field_port()}
				help={m.rdisk_field_port_help({ port: kind === 'smb' ? 445 : 22 })}
				error={errors.port}
				min={1}
				max={65535}
				bind:value={f.port}
			/>
		{/if}
		{#if kind === 'smb'}
			<TextField
				id="rdisk-share"
				name="share"
				label={m.rdisk_field_share()}
				help={m.rdisk_field_share_help()}
				error={errors.share}
				required
				bind:value={f.share}
			/>
		{:else if kind === 'nfs'}
			<TextField
				id="rdisk-path"
				name="path"
				label={m.rdisk_field_export()}
				help={m.rdisk_field_export_help()}
				error={errors.path}
				required
				bind:value={f.path}
			/>
			<SelectField
				id="rdisk-version"
				name="version"
				label={m.rdisk_field_version()}
				help={m.rdisk_field_version_help()}
				options={[
					{ value: '4', label: 'NFS 4' },
					{ value: '3', label: 'NFS 3' }
				]}
				bind:value={f.version}
			/>
		{:else if kind === 'sftp'}
			<TextField
				id="rdisk-path"
				name="path"
				label={m.rdisk_field_folder()}
				help={m.rdisk_field_folder_help()}
				error={errors.path}
				bind:value={f.path}
			/>
		{:else if kind === 'webdav'}
			<TextField
				id="rdisk-url"
				name="url"
				label={m.rdisk_field_url()}
				help={m.rdisk_field_url_help()}
				error={errors.url}
				required
				bind:value={f.url}
			/>
		{:else if kind === 's3'}
			<TextField
				id="rdisk-endpoint"
				name="endpoint"
				label={m.rdisk_field_endpoint()}
				help={m.rdisk_field_endpoint_help()}
				error={errors.endpoint}
				required
				bind:value={f.endpoint}
			/>
			<TextField
				id="rdisk-bucket"
				name="bucket"
				label={m.rdisk_field_bucket()}
				error={errors.bucket}
				required
				bind:value={f.bucket}
			/>
			<TextField
				id="rdisk-prefix"
				name="prefix"
				label={m.rdisk_field_prefix()}
				help={m.rdisk_field_prefix_help()}
				error={errors.prefix}
				bind:value={f.prefix}
			/>
			<TextField
				id="rdisk-region"
				name="region"
				label={m.rdisk_field_region()}
				error={errors.region}
				bind:value={f.region}
			/>
			<TextField
				id="rdisk-access"
				name="accessKey"
				label={m.rdisk_field_access()}
				error={errors.accessKey}
				autocomplete="off"
				required
				bind:value={f.accessKey}
			/>
			<SecretField
				id="rdisk-secret"
				name="secretKey"
				label={m.rdisk_field_secret()}
				isSet={isSet('secretKey')}
				error={errors.secretKey}
				required
				bind:value={f.secretKey}
			/>
		{/if}

		{#if kind === 'smb' || kind === 'sftp' || kind === 'webdav'}
			<TextField
				id="rdisk-user"
				name="user"
				label={m.rdisk_field_user()}
				help={kind === 'smb' ? m.rdisk_field_user_help() : undefined}
				error={errors.user}
				autocomplete="off"
				required={kind === 'sftp'}
				bind:value={f.user}
			/>
		{/if}
		{#if kind === 'sftp'}
			<SelectField
				id="rdisk-auth"
				name="auth"
				label={m.rdisk_field_auth()}
				options={[
					{ value: 'password', label: m.rdisk_auth_password() },
					{ value: 'key', label: m.rdisk_auth_key() }
				]}
				bind:value={f.auth}
			/>
		{/if}
		{#if kind === 'sftp' && f.auth === 'key'}
			<TextareaField
				id="rdisk-key"
				name="privateKey"
				label={m.rdisk_field_key()}
				help={isSet('privateKey') ? m.secret_keep_help() : m.rdisk_field_key_help()}
				error={errors.privateKey}
				rows={4}
				mono
				bind:value={f.privateKey}
			/>
		{:else if kind === 'smb' || kind === 'sftp' || kind === 'webdav'}
			<SecretField
				id="rdisk-password"
				name="password"
				label={m.rdisk_field_password()}
				isSet={isSet('password')}
				error={errors.password}
				required={kind === 'sftp'}
				bind:value={f.password}
			/>
		{/if}
		{#if kind === 'smb'}
			<TextField
				id="rdisk-domain"
				name="domain"
				label={m.rdisk_field_domain()}
				help={m.rdisk_field_domain_help()}
				error={errors.domain}
				autocomplete="off"
				bind:value={f.domain}
			/>
		{/if}

		{#if keys}
			<HostKeyNotice
				fingerprints={keys.map((k) => k.fingerprint)}
				help={m.rdisk_host_key_help()}
				command="for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf $f; done"
			/>
		{/if}
		{#if kind !== 'nfs'}
			<div class="grid min-w-0 gap-4 sm:grid-cols-2">
				<NumberField
					id="rdisk-uid"
					name="uid"
					label={m.rdisk_field_uid()}
					help={m.rdisk_field_uid_help()}
					error={errors.uid}
					min={0}
					max={65534}
					bind:value={f.uid}
				/>
				<NumberField
					id="rdisk-gid"
					name="gid"
					label={m.rdisk_field_gid()}
					error={errors.gid}
					min={0}
					max={65534}
					bind:value={f.gid}
				/>
			</div>
		{/if}
		{#if kind === 'sftp' || kind === 's3' || kind === 'webdav'}
			<NumberField
				id="rdisk-upload-limit"
				name="uploadLimit"
				label={m.rdisk_field_upload_limit()}
				help={m.rdisk_field_upload_limit_help()}
				error={errors.uploadLimit}
				min={0}
				max={10000}
				suffix={m.rdisk_upload_limit_unit()}
				bind:value={f.uploadLimit}
			/>
		{/if}
		<SwitchRow
			id="rdisk-readonly"
			label={m.rdisk_readonly()}
			description={m.rdisk_readonly_help()}
			bind:checked={() => f.readOnly === 'true', (on) => (f.readOnly = String(on))}
		/>
	{/snippet}
</FormDialog>
