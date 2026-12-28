// The names of images built on this server from a repository. `localhost/` is a registry of its own
// to Docker: the name is never asked for on Docker Hub, where somebody else could have it.
export const BUILT_PREFIX = 'localhost/atc-build/';
export const BUILT_IMAGE = /^localhost\/atc-build\/[a-z0-9][a-z0-9_-]{0,62}:[0-9]{8}-[0-9]{6}$/;
export const builtImage = (stack: string, release: string): string =>
	`${BUILT_PREFIX}${stack}:${release}`;
