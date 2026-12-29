import {
	stateKey,
	type ImageSum,
	type PruneImpact,
	type PruneKind,
	type RestartPolicy,
	type StateKey
} from '#lib/docker.js';
import { formatBytes } from '#lib/format.js';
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

/** What goes for certain, and what the list says: layers other images share stay with those. */
const sizeOf = ({ own, bytes }: ImageSum): string => {
	const [least, most] = [formatBytes(own), formatBytes(bytes)];
	return least === most ? most : `${least} – ${most}`;
};

/**
 * What a clean-up removes right now, for its confirm. Null when that could not be read: the
 * confirm then says so and stays closed, instead of promising "0 images" and removing them.
 */
export function pruneImpactText(what: PruneKind, impact: PruneImpact | null): string | null {
	if (!impact) return null;
	switch (what) {
		case 'images':
			return m.docker_prune_images_impact({
				count: impact.images.count,
				bytes: sizeOf(impact.images)
			});
		case 'unusedImages':
			return m.docker_prune_unused_images_impact({
				count: impact.unusedImages.count,
				bytes: sizeOf(impact.unusedImages)
			});
		case 'buildCache':
			return impact.buildCache
				? m.docker_prune_build_cache_impact({ bytes: formatBytes(impact.buildCache.bytes) })
				: m.docker_prune_build_cache_unknown();
		case 'containers':
			return m.docker_prune_containers_impact({ count: impact.containers.count });
		case 'volumes':
			return (
				impact.volumes && m.docker_prune_volumes_impact({ count: impact.volumes.names.length })
			);
		case 'all':
			return (
				impact.volumes &&
				m.docker_prune_all_impact({
					containers: impact.containers.count,
					images: impact.allImages.count,
					bytes: sizeOf(impact.allImages),
					cache: impact.buildCache
						? m.docker_prune_about({ bytes: formatBytes(impact.buildCache.bytes) })
						: m.docker_prune_size_unknown(),
					volumes: impact.volumes.names.length
				})
			);
	}
}
