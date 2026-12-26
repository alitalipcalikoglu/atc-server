// What the create dialog shows and fills in for a picked image: the registry config read by the
// agent, turned into a free name, free ports and fresh volume names for this server.
import { suggestFor, type ImageInfo } from '#lib/docker-image.js';
import { imageConfig, listContainers, listVolumes } from '#lib/server/docker/docker.js';
import { appPorts, containerPorts, portListening } from '#lib/server/host/host-ports.js';

export async function imageInfo(image: string): Promise<ImageInfo> {
	const [config, containers, volumes] = await Promise.all([
		imageConfig(image),
		listContainers(true).catch(() => []),
		listVolumes().catch(() => [])
	]);
	const names = new Set(containers.map((c) => c.name));
	const volumeNames = new Set(volumes.map((v) => v.name));
	const ports = new Set([...containerPorts(containers), ...appPorts()]);
	const suggest = () => suggestFor(image, config, { names, volumes: volumeNames, ports });
	let suggestion = suggest();
	// a port another program listens on is only found by probing: mark it and suggest again
	for (let round = 0; round < 20; round++) {
		const hosts = suggestion.ports
			.split('\n')
			.filter((l) => l && !l.endsWith('/udp'))
			.map((l) => Number(l.split(':')[0]));
		const busy = (
			await Promise.all(hosts.map(async (p) => ((await portListening(p)) ? p : null)))
		).filter((p) => p !== null);
		if (busy.length === 0) break;
		for (const p of busy) ports.add(p);
		suggestion = suggest();
	}
	return {
		supported: config.supported,
		architectures: config.architectures,
		shellOnly: config.shellOnly,
		suggestion
	};
}
