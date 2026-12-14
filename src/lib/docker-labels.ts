import { stateKey, type StateKey } from '#lib/docker.js';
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
