// pm2 keeps an app's variables and its own settings in one object, and guards only a few names: a
// variable called `uid` or `exec_interpreter` would decide as whom and with what the process starts.
// Those names never reach pm2 as variables. The list is what pm2's daemon reads from that object
// (pm2-env.spec.ts compares it with the installed pm2).
const OWN = new Set(
	(
		'args autorestart autostart command created_at cron_restart current_conf cwd disable_logs env ' +
		'exec_interpreter exec_mode exit_code exp_backoff_restart_delay filter_env gid ignore_watch ' +
		'instances instance_var increment_var io kill_retry_time kill_timeout km_link listen_timeout ' +
		'log_date_format log_type max_memory_restart max_restarts merge_logs min_uptime MODULE_DEBUG name ' +
		'namespace node_args node_version pm2_env pmx_module prev_restart_delay restart_delay restart_task ' +
		'restart_time shutdown_with_message status stop_exit_codes treekill uid unstable_restarts ' +
		'versioning version vizion vizion_running wait_ready watch watch_delay watch_options windowsHide ' +
		'_km_monitored _pm _pm2_version _tree_pids'
	).split(' ')
);

/** Whether pm2 would take a variable of this name for one of its own settings. */
export const isPm2Name = (key: string): boolean =>
	OWN.has(key) || /^(pm_|axm_|ATC_CLUSTER_)/.test(key);

/** The variables without the names pm2 would read itself, and those names. */
export function withoutPm2Names<T>(env: Readonly<Record<string, T>>): {
	env: Record<string, T>;
	dropped: string[];
} {
	return {
		env: Object.fromEntries(Object.entries(env).filter(([k]) => !isPm2Name(k))),
		dropped: Object.keys(env).filter(isPm2Name)
	};
}
