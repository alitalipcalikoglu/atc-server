// Whether a name leads to this server, asked before the panel moves to it: under a name with a typo
// or without a record yet nobody reaches the panel any more, and its old address answers no longer.
import { networkInterfaces } from 'node:os';
import { serverAddresses } from '#lib/server/host/server-identity.js';
import { resolveName } from '#lib/server/platform/names.js';
import * as m from '#lib/paraglide/messages.js';

/** The name does not lead here; the administrator may know better (a proxy, a name of their own). */
export class PanelNameError extends Error {}

type Deps = {
	resolve?: (host: string) => Promise<string[]>;
	own?: () => Promise<(string | null)[]>;
};
const ownAddresses = async (): Promise<(string | null)[]> => {
	const { v4, v6 } = await serverAddresses();
	return [
		v4,
		v6,
		...Object.values(networkInterfaces()).flatMap((l) => (l ?? []).map((a) => a.address))
	];
};

export async function needNameHere(
	host: string,
	{ resolve = (h) => resolveName(h, { ms: 6_000 }), own = ownAddresses }: Deps = {}
): Promise<void> {
	const found = await resolve(host).catch((): string[] => []);
	if (!found.length) throw new PanelNameError(m.panel_domain_no_record({ host }));
	const here = (await own()).filter((a) => a !== null);
	if (!found.some((a) => here.includes(a)))
		throw new PanelNameError(
			m.panel_domain_elsewhere({ host, found: found.join(', '), here: here[0] ?? '-' })
		);
}
