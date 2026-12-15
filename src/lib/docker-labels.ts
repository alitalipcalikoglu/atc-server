import { stateKey, type RestartPolicy, type StateKey } from '#lib/docker.js';
import * as m from '#lib/paraglide/messages.js';

/** Badge text per container state; shared by the list and the detail page. */
const stateLabels: Record<StateKey, () => string> = {
	running: m.docker_state_running,
	restarting: m.docker_state_restarting,
	paused: m.docker_state_paused,
	created: m.docker_state_created,
	exited: m.docker_state_exited,
	dead: m.docker_state_dead
};
export const stateLabel = (state: string): string => stateLabels[stateKey(state)]();

/** Docker's health status, translated; a container without a healthcheck shows a dash. */
const healthLabels: Record<string, () => string> = {
	healthy: m.docker_health_healthy,
	unhealthy: m.docker_health_unhealthy,
	starting: m.docker_health_starting
};
export const healthLabel = (health: string | null): string =>
	health ? (healthLabels[health]?.() ?? health) : m.docker_health_none();

/** The restart policies of the create/edit dialog. */
export const restartLabels: Record<RestartPolicy, () => string> = {
	'unless-stopped': m.docker_restart_unless_stopped,
	always: m.docker_restart_always,
	'on-failure': m.docker_restart_on_failure,
	no: m.docker_restart_no
};
