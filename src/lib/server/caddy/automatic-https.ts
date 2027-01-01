// What Caddy does about HTTPS by itself: which names it orders certificates for.
import type { PanelSite, Site } from '#lib/server/caddy/site-schema.js';

/** The names Caddy orders no certificate for, and those it does not even serve over HTTPS. */
export function automaticHttps(o: {
	panel: PanelSite;
	sites: Site[];
	mailNames: readonly string[];
	uploaded: (domain: string) => boolean;
	uploadedTrusted: (domain: string) => boolean;
	kept: (domain: string) => boolean;
	held: (domain: string) => boolean;
}): Record<string, unknown> | null {
	const { panel, sites, mailNames, uploaded, uploadedTrusted, kept, held } = o;
	const active = sites.filter((s) => s.enabled);
	const off = sites.filter((s) => !s.enabled);
	const loadedOff = off.flatMap((s) =>
		s.tls === 'auto' ? s.domains.filter((d) => uploaded(d) || kept(d)) : []
	);
	const skip = [
		...(panel.domain && !panel.tls ? [panel.domain, ...(panel.twin ? [panel.twin] : [])] : []),
		...active.filter((s) => s.tls === 'none').flatMap((s) => s.domains),
		// a site that is off orders no certificate; its 503 goes over HTTPS only with one that is there
		...off.flatMap((s) =>
			s.domains.filter((d) => s.tls === 'none' || !(uploaded(d) || kept(d) || held(d)))
		)
	];
	// a wildcard name needs the DNS challenge, which Caddy cannot do here: the panel gets its
	// certificate (loaded below), as it does one the owner uploaded; Caddy serves it over HTTPS but
	// never orders one itself
	const loadedNames = [
		...new Set([
			...(panel.domain && panel.tls && uploaded(panel.domain) ? [panel.domain] : []),
			...mailNames.filter(uploadedTrusted),
			...loadedOff,
			...active
				.filter((s) => s.tls === 'auto')
				.flatMap((s) => s.domains.filter((d) => d.startsWith('*.') || s.ownCert || uploaded(d)))
		])
	];
	// a certificate of the owner's that only a proxy or a company accepts is no reason not to order
	// one for the mail server; Caddy orders none for a name a loaded one covers unless told to
	const orderAnyway = mailNames.some((d) => uploaded(d) && !uploadedTrusted(d));
	if (!skip.length && !loadedNames.length && !orderAnyway) return null;
	return {
		...(orderAnyway ? { ignore_loaded_certificates: true } : {}),
		...(skip.length ? { skip } : {}),
		...(loadedNames.length ? { skip_certificates: loadedNames } : {})
	};
}
