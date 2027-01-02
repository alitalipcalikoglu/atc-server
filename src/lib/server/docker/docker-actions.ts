// Form-action bodies of /docker and /docker/[id]: parse, run through the docker adapter, audit.
import { stackWork } from '#lib/server/docker/stack-turn.js';
import { retryPausedNow } from '#lib/server/backup/backup-pause.js';
import { elsewhere } from '#lib/server/databases/elsewhere.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { forgetStarted } from '#lib/server/databases/started-for-dump.js';
import { fake } from '#lib/server/fake.js';
import { availableParallelism } from 'node:os';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { dropCookie } from '#lib/server/auth/cookies.js';
import {
	guarded,
	invalid,
	preRead,
	readingFirst,
	refusedAs,
	startAudited,
	type Outcome
} from '#lib/server/platform/action-kit.js';
import {
	containerAction,
	createContainer,
	createNetwork,
	createVolume,
	dockerStatus,
	inspectContainer,
	installDocker,
	listContainers,
	listImages,
	listNetworks,
	listVolumes,
	prune,
	pullImage,
	recreateContainer,
	removeImage,
	removeNetwork,
	updateNetwork,
	removeVolume,
	type ContainerCreateInput
} from '#lib/server/docker/docker.js';
import { withDatabase } from '#lib/server/databases/holds.js';
import { cleanableVolumes, pruneImpact } from '#lib/server/docker/docker-view.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { clearLogs } from '#lib/server/panel/log-maintenance.js';
import {
	containerForm,
	imageInUse,
	IMAGE_REF,
	networksCombine,
	parseEnvLine,
	parsePortLine,
	parseVolumeLine,
	PRUNE_KINDS,
	pruneStamp,
	takesVolumes,
	RESTART_POLICIES,
	textareaLines
} from '#lib/docker.js';
import { appPorts, containerPorts, portListening } from '#lib/server/host/host-ports.js';
import { followContainers } from '#lib/server/sites/container-sites.js';
import { splitArgs } from '#lib/server/platform/argv.js';
import { isPanelVolume } from '#lib/shared/compose-risk.js';
import { newDockerName, registryHost } from '#lib/shared/agent/ops.js';
import { addRegistryAccount, removeRegistryAccount } from '#lib/server/docker/registry-accounts.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'docker';
/** E2E seam: this cookie makes the fake engine look "not installed" for one browser only. */
export const FAKE_OFF_COOKIE = 'atc_e2e_docker';

const containerRef = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const imageRef = z.string().trim().regex(IMAGE_REF);

/** The engine status; under the fake engine the E2E cookie can switch it to "not installed". */
export async function statusFor(event: Pick<RequestEvent, 'cookies'>) {
	const status = await dockerStatus();
	if (fake() && event.cookies.get(FAKE_OFF_COOKIE) === 'off')
		return { ...status, installed: false, running: false, version: null, apiVersion: null };
	return status;
}

export function installAction(event: RequestEvent): Outcome {
	requireSudo(event);
	const outcome = startAudited(
		event,
		AREA,
		'install',
		'docker',
		installDocker,
		m.docker_error_install_running()
	);
	if (outcome.ok) dropCookie(event.cookies, FAKE_OFF_COOKIE);
	return outcome;
}

export const containerActionAction = readingFirst(
	'container',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({ id: containerRef, action: z.enum(['start', 'stop', 'restart', 'remove']) })
				.strict()
		);
		if (!parsed.data) return invalid('container', m.docker_error_invalid());
		const { id, action } = parsed.data;
		const row = (await preRead('docker.containers', listContainers(true))).find(
			(c) => c.id === id || c.name === id
		);
		if (!row) return refusedAs('not_found', action, m.docker_error_not_found());
		// a managed database container is removed with its database, never on its own
		if (action === 'remove' && row.managed && row.labels['atc.kind'] !== 'container')
			return refusedAs('conflict', action, m.docker_error_managed({ name: row.name }));
		// what has the container now goes first: a stop in the middle of a load leaves half a database,
		// one during an update of its stack fails the update
		const own = row.labels['atc.database'];
		const base = own && action !== 'stop' ? getDatabase(own) : undefined;
		const away = base && (await elsewhere(base));
		if (away) return refusedAs('conflict', action, away);
		const stack = row.composeProject;
		if (stack && stackWork(stack))
			return refusedAs('conflict', action, m.docker_stack_error_running());
		return guarded(
			event,
			AREA,
			`container.${action}`,
			row.name,
			async () => {
				await (own
					? withDatabase(own, async () => {
							await containerAction(row.id, action);
							// what its owner did with it is no longer the backup's to undo
							forgetStarted(row.name);
						})
					: containerAction(row.id, action));
				await followContainers();
				// one a backup had stopped and could not start again is not waited for any longer
				if (action === 'remove') void retryPausedNow();
				return { name: row.name };
			},
			{ id: row.id }
		).then((o) => ({ ...o, kind: action }));
	}
);

/** Truncates one container's json log file. */
export const clearContainerLogsAction = readingFirst(
	'logs',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ id: containerRef }).strict());
		if (!parsed.data) return invalid('logs', m.docker_error_invalid());
		const id = parsed.data.id;
		const row = (await preRead('docker.containers', listContainers(true))).find(
			(c) => c.id === id || c.name === id
		);
		if (!row) return invalid('logs', m.docker_error_not_found());
		return guarded(event, AREA, 'logs.clear', row.name, () => clearLogs('docker', row.id), {
			id: row.id
		});
	}
);

export const pullAction = readingFirst('pull', async (event: RequestEvent): Promise<Outcome> => {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ image: imageRef }).strict());
	if (!parsed.data)
		return invalid('pull', m.docker_error_invalid(), { image: m.docker_error_image() });
	const { image } = parsed.data;
	return startAudited(
		event,
		AREA,
		'image.pull',
		image,
		() => pullImage(image),
		m.docker_error_pull_running(),
		{ image }
	);
});

export const removeImageAction = readingFirst(
	'removeImage',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ id: imageRef }).strict());
		if (!parsed.data) return invalid('removeImage', m.docker_error_invalid());
		const { id } = parsed.data;
		const [images, containers] = await preRead(
			'docker.images',
			Promise.all([listImages(), listContainers(true)])
		);
		const image = images.find((i) => i.id === id);
		if (!image) return invalid('removeImage', m.docker_error_not_found());
		if (imageInUse(image, containers)) return invalid('removeImage', m.docker_error_image_in_use());
		return guarded(event, AREA, 'image.remove', image.tags[0] ?? image.id, async () => {
			await removeImage(image.id);
			return { name: image.tags[0] ?? image.id };
		});
	}
);

export const removeVolumeAction = readingFirst(
	'removeVolume',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/) }).strict()
		);
		if (!parsed.data) return invalid('removeVolume', m.docker_error_invalid());
		const { name } = parsed.data;
		const volume = (await preRead('docker.volumes', listVolumes())).find((v) => v.name === name);
		if (!volume) return invalid('removeVolume', m.docker_error_not_found());
		if (volume.inUse) return invalid('removeVolume', m.docker_error_volume_in_use());
		return guarded(event, AREA, 'volume.remove', name, async () => {
			await removeVolume(name);
			return { name };
		});
	}
);

export const pruneAction = readingFirst('prune', async (event: RequestEvent): Promise<Outcome> => {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ what: z.enum(PRUNE_KINDS), stamp: z.string().max(80) }).strict()
	);
	if (!parsed.data)
		return invalid('prune', m.docker_error_invalid(), { what: m.docker_error_invalid() });
	const { what, stamp } = parsed.data;
	// only what the window showed: what came to be unused since then was never agreed to
	const { impact, take } = await preRead('docker.images', pruneImpact());
	const volumes = takesVolumes(what)
		? await preRead('docker.volumes', cleanableVolumes(undefined, event.request.signal))
		: null;
	if (pruneStamp(what, { ...impact, volumes }) !== stamp)
		return invalid('prune', m.docker_prune_moved());
	return guarded(event, AREA, 'prune', what, async () => {
		const r = await prune(what, {
			...take,
			// the images of the containers that go with everything are unused by then
			unusedImages: what === 'all' ? take.allImages : take.unusedImages,
			volumes: volumes?.names ?? []
		});
		return { what, ...r };
	});
});

const containerFields = {
	image: z.string().trim(),
	ports: z.string().max(4000).default(''),
	env: z.string().max(64_000).default(''),
	volumes: z.string().max(4000).default(''),
	command: z.string().max(16_000).default(''),
	restartPolicy: z.enum(RESTART_POLICIES).default('unless-stopped'),
	/** Comma-separated: a network name never holds a comma. */
	networks: z.string().max(4000).default('atc'),
	memoryMb: z.string().trim().max(12).default(''),
	cpus: z.string().trim().max(12).default('')
};
const createForm = z.object({ name: z.string().trim(), ...containerFields }).strict();
const editForm = z.object({ id: containerRef, ...containerFields }).strict();
type ContainerFields = z.infer<typeof createForm>;

/** A limit as typed: empty is 0 (none), null when it is no number. */
function limitOf(text: string): number | null {
	if (text === '') return 0;
	const n = Number(text.replace(',', '.'));
	return Number.isFinite(n) && n > 0 && n < 1e8 ? n : null;
}

type PortLine = NonNullable<ReturnType<typeof parsePortLine>>;

/** Host ports of the form that are listed twice or already taken on this server. */
async function busyPorts(wanted: PortLine[], current?: { id: string }): Promise<number[]> {
	const containers = await preRead('docker.containers', listContainers(true));
	const own = containers.filter((c) => c.id === current?.id);
	const others = containers.filter((c) => c.id !== current?.id);
	const reserved = new Set(appPorts());
	const seen = new Set<string>();
	const checks = wanted.map(async ({ host, proto }) => {
		const key = `${host}/${proto}`;
		if (seen.has(key)) return host;
		seen.add(key);
		if (containerPorts(own, proto).includes(host)) return null;
		if (containerPorts(others, proto).includes(host)) return host;
		if (proto === 'udp') return null;
		return reserved.has(host) || (await portListening(host)) ? host : null;
	});
	return [...new Set((await Promise.all(checks)).filter((p) => p !== null))];
}

/** The textarea lines of the create/edit dialog parsed into the engine input, or field errors. */
async function parseContainerFields(
	f: Omit<ContainerFields, 'name'>,
	/** The container being edited: its own ports are free for it. */
	current?: { id: string }
): Promise<
	{ input: Omit<ContainerCreateInput, 'name'> } | { fieldErrors: Record<string, string> }
> {
	const fieldErrors: Record<string, string> = {};
	if (!IMAGE_REF.test(f.image)) fieldErrors.image = m.docker_error_image();
	const ports = textareaLines(f.ports).map(parsePortLine);
	if (ports.some((p) => p === null)) fieldErrors.ports = m.docker_error_ports();
	else {
		const busy = await busyPorts(ports as PortLine[], current);
		if (busy.length > 0) fieldErrors.ports = m.docker_error_ports_busy({ list: busy.join(', ') });
	}
	const env = textareaLines(f.env).map(parseEnvLine);
	if (env.some((e) => e === null)) fieldErrors.env = m.docker_error_env();
	const volumes = textareaLines(f.volumes).map(parseVolumeLine);
	if (volumes.some((v) => v === null)) fieldErrors.volumes = m.docker_error_volumes();
	// two servers on one data folder damage it; Compose files are refused the same
	else if (volumes.some((v) => v !== null && isPanelVolume(v.name)))
		fieldErrors.volumes = m.docker_error_volume_panel();
	const cmd = splitArgs(f.command);
	if (cmd.length > 50 || cmd.some((a) => a.length > 8192))
		fieldErrors.command = m.docker_error_command();
	const memoryMb = limitOf(f.memoryMb);
	// the engine refuses less than 6 MB; a process needs more than that anyway
	if (memoryMb === null || (memoryMb !== 0 && memoryMb < 16) || !Number.isInteger(memoryMb))
		fieldErrors.memoryMb = m.docker_error_memory();
	const cpus = limitOf(f.cpus);
	const cores = availableParallelism();
	if (cpus === null || (cpus !== 0 && (cpus < 0.1 || cpus > cores)))
		fieldErrors.cpus = m.docker_error_cpus({ cores });
	const networks = await preRead('docker.networks', listNetworks());
	const picked = [...new Set(f.networks.split(',').filter(Boolean))];
	if (picked.length === 0 || !picked.every((p) => networks.some((n) => n.name === p)))
		fieldErrors.networks = m.docker_error_networks();
	else if (!networksCombine(picked)) fieldErrors.networks = m.docker_error_networks_solo();
	if (Object.keys(fieldErrors).length > 0) return { fieldErrors };
	return {
		input: {
			image: f.image,
			cmd,
			env: Object.fromEntries(env as [string, string][]),
			ports: ports as NonNullable<ReturnType<typeof parsePortLine>>[],
			volumes: volumes as NonNullable<ReturnType<typeof parseVolumeLine>>[],
			restartPolicy: f.restartPolicy,
			networks: picked,
			memoryBytes: (memoryMb ?? 0) * 1024 * 1024,
			nanoCpus: Math.round((cpus ?? 0) * 1e9)
		}
	};
}

export const createContainerAction = readingFirst(
	'create',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, createForm);
		if (!parsed.data) return invalid('create', m.docker_error_invalid());
		const f = parsed.data;
		const fields = await parseContainerFields(f);
		const fieldErrors = 'fieldErrors' in fields ? fields.fieldErrors : {};
		if (!newDockerName.safeParse(f.name).success) fieldErrors.name = m.docker_error_name();
		if (Object.keys(fieldErrors).length > 0 || !('input' in fields))
			return invalid('create', m.docker_error_invalid(), fieldErrors);
		const containers = await preRead('docker.containers', listContainers(true));
		if (containers.some((c) => c.name === f.name))
			return invalid('create', m.docker_error_invalid(), { name: m.docker_error_name_taken() });
		const input = { name: f.name, ...fields.input };
		return startAudited(
			event,
			AREA,
			'container.create',
			f.name,
			() => createContainer(input),
			m.docker_error_create_running(),
			{ name: f.name, image: f.image }
		);
	}
);

/** Recreates a container under its name with the edited settings, as a job. */
export const editContainerAction = readingFirst(
	'edit',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, editForm);
		if (!parsed.data) return invalid('edit', m.docker_error_invalid());
		const f = parsed.data;
		const row = (await preRead('docker.containers', listContainers(true))).find(
			(c) => c.id === f.id || c.name === f.id
		);
		if (!row) return invalid('edit', m.docker_error_not_found());
		if (row.managed && row.labels['atc.kind'] !== 'container')
			return invalid('edit', m.docker_error_managed({ name: row.name }));
		if (row.composeProject) return invalid('edit', m.docker_error_in_stack({ name: row.name }));
		// started by hand: its folders, limits and privileges are not in the form and would be lost
		if (row.labels['atc.kind'] !== 'container')
			return invalid('edit', m.docker_error_foreign({ name: row.name }));
		const fields = await parseContainerFields(f, row);
		if ('fieldErrors' in fields)
			return invalid('edit', m.docker_error_invalid(), fields.fieldErrors);
		const input = { name: row.name, ...fields.input };
		return startAudited(
			event,
			AREA,
			'container.edit',
			row.name,
			() => recreateContainer({ id: row.id, name: row.name }, input),
			m.docker_error_create_running(),
			{ id: row.id, image: f.image }
		);
	}
);

/** Pulls the image again and recreates the container with the settings it has. */
export const updateContainerAction = readingFirst(
	'update',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ id: containerRef }).strict());
		const row = (await preRead('docker.containers', listContainers(true))).find(
			(c) => c.id === parsed.data?.id
		);
		if (!row) return invalid('update', m.docker_error_not_found());
		// only what the panel created can be recreated without losing a setting
		if (row.labels['atc.kind'] !== 'container' || row.composeProject)
			return invalid('update', m.docker_error_managed({ name: row.name }));
		const form = containerForm(await inspectContainer(row.id));
		const fields = await parseContainerFields({ ...form, networks: form.networks.join(',') }, row);
		if ('fieldErrors' in fields)
			return invalid('update', Object.values(fields.fieldErrors)[0] ?? m.docker_error_invalid());
		const input = { name: row.name, ...fields.input };
		return startAudited(
			event,
			AREA,
			'container.update',
			row.name,
			() => recreateContainer({ id: row.id, name: row.name }, input, { newImage: true }),
			m.docker_error_create_running(),
			{ image: form.image }
		);
	}
);

export const createVolumeAction = readingFirst(
	'createVolume',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ name: z.string().trim() }).strict());
		if (!parsed.data) return invalid('createVolume', m.docker_error_invalid());
		const { name } = parsed.data;
		if (!newDockerName.safeParse(name).success)
			return invalid('createVolume', m.docker_error_invalid(), { name: m.docker_error_name() });
		if ((await preRead('docker.volumes', listVolumes())).some((v) => v.name === name))
			return invalid('createVolume', m.docker_error_invalid(), {
				name: m.docker_error_volume_taken()
			});
		return guarded(event, AREA, 'volume.create', name, async () => {
			await createVolume(name);
			return { name };
		});
	}
);

export const createNetworkAction = readingFirst(
	'createNetwork',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ name: z.string().trim(), internal: z.enum(['1']).optional() }).strict()
		);
		if (!parsed.data) return invalid('createNetwork', m.docker_error_invalid());
		const { name } = parsed.data;
		if (!newDockerName.safeParse(name).success)
			return invalid('createNetwork', m.docker_error_invalid(), { name: m.docker_error_name() });
		if ((await preRead('docker.networks', listNetworks())).some((n) => n.name === name))
			return invalid('createNetwork', m.docker_error_invalid(), {
				name: m.docker_error_network_taken()
			});
		const internal = parsed.data.internal === '1';
		return guarded(
			event,
			AREA,
			'network.create',
			name,
			async () => {
				await createNetwork(name, internal);
				return { name };
			},
			{ internal }
		);
	}
);

export const updateNetworkAction = readingFirst(
	'editNetwork',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({
					name: z.string().trim(),
					newName: z.string().trim(),
					internal: z.enum(['1']).optional()
				})
				.strict()
		);
		if (!parsed.data) return invalid('editNetwork', m.docker_error_invalid());
		const { name, newName } = parsed.data;
		if (!newDockerName.safeParse(newName).success)
			return invalid('editNetwork', m.docker_error_invalid(), { newName: m.docker_error_name() });
		const networks = await preRead('docker.networks', listNetworks());
		const network = networks.find((n) => n.name === name);
		if (!network) return invalid('editNetwork', m.docker_error_not_found());
		if (newName !== name && networks.some((n) => n.name === newName))
			return invalid('editNetwork', m.docker_error_invalid(), {
				newName: m.docker_error_network_taken()
			});
		if (network.builtin || name === 'atc')
			return invalid('editNetwork', m.docker_error_network_builtin());
		if (network.containers.length > 0)
			return invalid(
				'editNetwork',
				m.docker_error_network_in_use({ count: network.containers.length })
			);
		const internal = parsed.data.internal === '1';
		return guarded(
			event,
			AREA,
			'network.update',
			name,
			async () => {
				await updateNetwork(name, internal, newName);
				return { name: newName };
			},
			{ internal, newName }
		);
	}
);

export const removeNetworkAction = readingFirst(
	'removeNetwork',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ name: z.string().trim() }).strict());
		if (!parsed.data) return invalid('removeNetwork', m.docker_error_invalid());
		const { name } = parsed.data;
		const network = (await preRead('docker.networks', listNetworks())).find((n) => n.name === name);
		if (!network) return invalid('removeNetwork', m.docker_error_not_found());
		if (network.builtin || name === 'atc')
			return invalid('removeNetwork', m.docker_error_network_builtin());
		if (network.containers.length > 0)
			return invalid(
				'removeNetwork',
				m.docker_error_network_in_use({ count: network.containers.length })
			);
		return guarded(event, AREA, 'network.remove', name, async () => {
			await removeNetwork(name);
			return { name };
		});
	}
);

const registryForm = z
	.object({
		// an address pasted from a browser: the part an image name starts with is what counts
		host: z
			.string()
			.trim()
			.toLowerCase()
			.transform((v) => v.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
			.transform((v) =>
				/^(hub|index|registry-1|www)?\.?docker\.(io|com)$/.test(v) ? 'docker.io' : v
			)
			.pipe(registryHost),
		user: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.regex(/^[^\s:]+$/),
		password: z.string().trim().min(1).max(10_000)
	})
	.strict();

export const addRegistryAction = readingFirst(
	'addRegistry',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, registryForm);
		if (!parsed.data) {
			const e = parsed.fieldErrors;
			return invalid('registry.add', m.docker_error_invalid(), {
				...(e.host ? { host: m.docker_registry_error_host() } : {}),
				...(e.user ? { user: m.docker_registry_error_user() } : {}),
				...(e.password ? { password: m.docker_registry_error_password() } : {})
			});
		}
		const login = parsed.data;
		const r = await guarded(
			event,
			AREA,
			'registry.add',
			login.host,
			async () => {
				await addRegistryAccount(login);
				return { host: login.host };
			},
			{ user: login.user }
		);
		return r.ok ? r : { ...r, error: m.docker_registry_error_login({ error: r.error }) };
	}
);

export const removeRegistryAction = readingFirst(
	'removeRegistry',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ host: registryHost }).strict());
		if (!parsed.data) return invalid('registry.remove', m.docker_error_invalid());
		const { host } = parsed.data;
		return guarded(event, AREA, 'registry.remove', host, () => removeRegistryAccount(host));
	}
);
