// The DNS providers the panel can work with (Settings › DNS).
export const DNS_KINDS = ['cloudflare', 'digitalocean', 'hetzner'] as const;
export type DnsKind = (typeof DNS_KINDS)[number];
export const DNS_NAMES: Record<DnsKind, string> = {
	cloudflare: 'Cloudflare',
	digitalocean: 'DigitalOcean',
	hetzner: 'Hetzner'
};
