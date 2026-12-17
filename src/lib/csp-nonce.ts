/** The nonce of the page's Content-Security-Policy, for style sheets that a library builds at runtime. */
export const cspNonce = (doc: Document = document): string =>
	doc.querySelector('meta[name="csp-nonce"]')?.getAttribute('content') ?? '';
