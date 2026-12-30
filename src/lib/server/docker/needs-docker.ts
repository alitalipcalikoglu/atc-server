// The first question of every action that makes something in Docker: is it there and running?
import * as m from '#lib/paraglide/messages.js';
import { dockerStatus } from '#lib/server/docker/docker.js';
import { invalid, lacking } from '#lib/server/platform/action-kit.js';

/** Null when Docker runs; otherwise what the form is told: that it does not, or was not asked. */
export const needsDocker = (
	kind: string,
	status: Promise<{ running: boolean }> = dockerStatus(),
	said = m.db_error_no_docker()
) =>
	lacking(
		'docker.status',
		status.then((s) => s.running),
		invalid(kind, said)
	);
