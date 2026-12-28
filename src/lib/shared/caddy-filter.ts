// The Caddy with the request limit and the web application firewall built in: the packaged one has
// neither, and Caddy takes no modules at run time. Its source is `caddy/`; the build is the same
// byte for byte wherever it is made, so what a server downloads is checked against the sums here,
// which came with the signed release. .github/workflows/release.yml attaches the files to `release`.
export const CADDY_FILTER = {
	/** Of Caddy itself, and which build of it. A new build: both sums, the number and `release`. */
	version: '2.11.9-2',
	/** The release of the panel the files are attached to; it stays while the build stays. */
	release: '1.84.1',
	sha256: {
		amd64: 'dac2ce188709b03c639ab53b753bbfe0df19b821289e3a3b207debb3042d99fe',
		arm64: '44926c2eef958ea957cda3a48a40a2abd0e937cbec450aa42a7864f5e68ebc84'
	}
} as const;

export const filterAsset = (arch: keyof typeof CADDY_FILTER.sha256): string =>
	`atc-caddy-${CADDY_FILTER.version}-linux-${arch}`;
