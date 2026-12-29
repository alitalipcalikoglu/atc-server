// The Caddy with the request limit and the web application firewall built in: the packaged one has
// neither, and Caddy takes no modules at run time. Its source is `caddy/`; the build is the same
// byte for byte wherever it is made, so what a server downloads is checked against the sums here,
// which came with the release. .github/workflows/release.yml attaches the files to `release`.
export const CADDY_FILTER = {
	/** Of Caddy itself, and which build of it. A new build: both sums, the number and `release`. */
	version: '2.11.9-3',
	/** The release of the panel the files are attached to; it stays while the build stays. */
	release: '1.92.0',
	sha256: {
		amd64: '16ac6820cc022c2ce81e8d97dc217624cab411e2847d381cb2220a2f057ac8b3',
		arm64: 'fd2407999f53257dee578916b8480a319176ffbf9d32858ee019d9ae8b7ebba8'
	}
} as const;

export const filterAsset = (arch: keyof typeof CADDY_FILTER.sha256): string =>
	`atc-caddy-${CADDY_FILTER.version}-linux-${arch}`;
