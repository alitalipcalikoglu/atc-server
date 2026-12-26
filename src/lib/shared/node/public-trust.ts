// Whether anybody's phone, browser or mail server accepts a certificate: its chain ends at one of the
// authorities Node.js brings along (Mozilla's list), not at one only this server or a company trusts.
// A certificate made for a proxy (Cloudflare's origin certificates) or by a company's own authority is
// a real one too, and lasts for years, but nobody outside takes it (audit 2026-12-26).
import { X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
/** More links than any public chain has: a chain that names itself in a circle ends here. */
const MAX_LINKS = 8;

const signedBy = (cert: X509Certificate, by: X509Certificate): boolean =>
	cert.checkIssued(by) && cert.verify(by.publicKey);

/** `pem`: the certificate and the ones that came with it. `roots`: tests bring their own. */
export function publiclyTrusted(pem: string, roots: readonly string[] = rootCertificates): boolean {
	try {
		const chain = (pem.match(PEM) ?? []).map((c) => new X509Certificate(c));
		let cert = chain[0];
		for (let i = 0; cert && i < MAX_LINKS; i++) {
			const { issuer } = cert;
			const here = cert;
			// (read one by one: all of them at once are a megabyte of objects)
			for (const r of roots) {
				const root = new X509Certificate(r);
				if (root.subject === issuer && signedBy(here, root)) return true;
			}
			const next = chain.find((c) => c !== here && signedBy(here, c));
			if (!next) return false;
			cert = next;
		}
	} catch {
		// no certificate, or one this version cannot read
	}
	return false;
}
