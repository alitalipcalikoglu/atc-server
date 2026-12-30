// The Caddy with the request limit and the web application firewall built in: the packaged one has
// neither, and Caddy takes no modules at run time. Its source is `caddy/`; the build is the same
// byte for byte wherever it is made, so what a server downloads is checked against the sums here,
// which came with the release. .github/workflows/release.yml attaches the files to `release`.
export const CADDY_FILTER = {
	/** Of Caddy itself, and which build of it. A new build: both sums, the number and `release`. */
	version: '2.11.9-4',
	/** The release of the panel the files are attached to; it stays while the build stays. */
	release: '1.93.1',
	sha256: {
		amd64: '881b88eabcea89207a1f296fdc9bc1247a769c708621eb496f52ae9599ed620a',
		arm64: 'f37625e11737ae1094b7e15bb91c0f3da92d13551795aa28406612843ab96696'
	}
} as const;

export const filterAsset = (arch: keyof typeof CADDY_FILTER.sha256): string =>
	`atc-caddy-${CADDY_FILTER.version}-linux-${arch}`;
