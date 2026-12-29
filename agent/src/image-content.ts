// What an image is, whatever it is called: a sum over its layers and what a container of it starts. The
// id an engine gives does not do, it is another one for the same image in Docker's two kinds of stores.
import { createHash } from 'node:crypto';

/** As `docker image inspect` tells it; the config in a file of `docker save` says the same. */
export type ImageFacts = {
	Architecture?: string;
	Os?: string;
	RootFS?: { Layers?: string[] | null } | null;
	Config?: {
		Env?: string[] | null;
		Entrypoint?: string[] | null;
		Cmd?: string[] | null;
		User?: string;
		WorkingDir?: string;
		ExposedPorts?: object | null;
		Volumes?: object | null;
	} | null;
};

export function contentOf({ Architecture, Os, RootFS, Config }: ImageFacts): string {
	const said = [
		Architecture ?? '',
		Os ?? '',
		RootFS?.Layers ?? [],
		Config?.Env ?? [],
		Config?.Entrypoint ?? [],
		Config?.Cmd ?? [],
		Config?.User ?? '',
		Config?.WorkingDir ?? '',
		Object.keys(Config?.ExposedPorts ?? {}).sort(),
		Object.keys(Config?.Volumes ?? {}).sort()
	];
	return createHash('sha256').update(JSON.stringify(said)).digest('hex');
}
