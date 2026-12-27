// The Caddy with the request limit and the web application firewall built in: the packaged one has
// neither, and Caddy takes no modules at run time. Its source is `caddy/`; the build is the same
// byte for byte wherever it is made, so what a server downloads is checked against the sums here,
// which came with the signed release. .github/workflows/release.yml attaches the files to `release`.
export const CADDY_FILTER = {
	/** Of Caddy itself, and which build of it. A new build: both sums, the number and `release`. */
	version: '2.11.9-1',
	/** The release of the panel the files are attached to; it stays while the build stays. */
	release: '1.79.0',
	sha256: {
		amd64: 'a0f8a5e9f1ba596a09d7e57c120e2f15326d3323426fafa31e621454903f7d73',
		arm64: '5041d24c9a23e85c8d99940cf1b431ee22c9bc5b79d6e7d062e6b2fa79c2071a'
	}
} as const;

export const filterAsset = (arch: keyof typeof CADDY_FILTER.sha256): string =>
	`atc-caddy-${CADDY_FILTER.version}-linux-${arch}`;
