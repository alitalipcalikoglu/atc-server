<script lang="ts">
	// Above the log of a failed run: what went wrong and what to do about it, when the log says.
	import Notice from '#lib/components/app/Notice.svelte';
	import { diagnose, type Diagnosis } from '#lib/deploy-diagnosis.js';
	import * as m from '#lib/paraglide/messages.js';

	let { log, error = null }: { log: string; error?: string | null } = $props();

	const found = $derived(diagnose(log, error));

	function words(d: Diagnosis): { title: string; text: string } {
		switch (d.code) {
			case 'env_missing':
				return {
					title: m.deploy_why_env_title({ name: d.name }),
					text: m.deploy_why_env({ name: d.name })
				};
			case 'node_version':
				return {
					title: m.deploy_why_node_title(),
					text: d.want ? m.deploy_why_node({ want: d.want }) : m.deploy_why_node_any()
				};
			case 'lockfile':
				return { title: m.deploy_why_lockfile_title(), text: m.deploy_why_lockfile() };
			case 'memory':
				return { title: m.deploy_why_memory_title(), text: m.deploy_why_memory() };
			case 'disk':
				return { title: m.deploy_why_disk_title(), text: m.deploy_why_disk() };
			case 'disk_limit':
				return { title: m.deploy_why_disk_limit_title(), text: m.deploy_why_disk_limit() };
			case 'networks':
				return { title: m.deploy_why_networks_title(), text: m.deploy_why_networks() };
			case 'port_busy':
				return { title: m.deploy_why_port_title({ port: d.port }), text: m.deploy_why_port() };
			case 'not_listening':
				return { title: m.deploy_why_listen_title(), text: m.deploy_why_listen() };
			case 'module_missing':
				return {
					title: m.deploy_why_module_title({ name: d.name }),
					text: m.deploy_why_module({ name: d.name })
				};
			case 'git_access':
				return { title: m.deploy_why_git_title(), text: m.deploy_why_git() };
		}
	}
</script>

{#if found}
	{@const w = words(found)}
	<Notice tone="warn" title={w.title} testid="deploy-diagnosis">{w.text}</Notice>
{/if}
