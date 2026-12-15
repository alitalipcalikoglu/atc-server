/**
 * SvelteKit's client router injects the `svelte-announcer` live region with an inline style attribute
 * (a string in its client runtime). Instead of allowing every inline style attribute, allow exactly
 * that attribute by hash. If SvelteKit changes the string, the e2e console-error check fails and the
 * browser prints the new hash.
 */
const KIT_ANNOUNCER_STYLE_HASH = "'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='";

/**
 * Content-Security-Policy directives as a function of the route. `nonce` is the per-response value
 * the page carries in `<meta name="csp-nonce">`: the code editor (CodeMirror) hands it to the style
 * sheets it builds at runtime, so inline styles stay blocked for everything else.
 */
export function cspFor(pathname: string, host?: string, nonce?: string): string {
	// xterm.js needs inline styles: the terminal route and the container detail page (console tab).
	const terminal = /^(\/en)?\/(terminal(\/|$)|docker\/[^/]+$)/.test(pathname);
	const directives: Record<string, string[]> = {
		'default-src': ["'self'"],
		'script-src': ["'self'"],
		'style-src': terminal
			? ["'self'", "'unsafe-inline'"]
			: nonce
				? ["'self'", `'nonce-${nonce}'`]
				: ["'self'"],
		// xterm.js sets style attributes on its rows; only the terminal route allows that.
		'style-src-attr': terminal
			? ["'unsafe-inline'"]
			: ["'unsafe-hashes'", KIT_ANNOUNCER_STYLE_HASH],
		'img-src': ["'self'", 'data:'],
		'font-src': ["'self'"],
		'manifest-src': ["'self'"],
		'worker-src': ["'self'"],
		// Older WebKit does not treat 'self' as covering ws:/wss:, so the terminal route names the socket origin.
		'connect-src': terminal && host ? ["'self'", `ws://${host}`, `wss://${host}`] : ["'self'"],
		'frame-ancestors': ["'none'"],
		'base-uri': ["'self'"],
		'form-action': ["'self'"]
	};
	return Object.entries(directives)
		.map(([name, values]) => `${name} ${values.join(' ')}`)
		.join('; ');
}

/**
 * SvelteKit (kit.csp, mode 'hash') emits its own header with the hashes of the inline hydration
 * scripts. Both headers are enforced, so a plain `script-src 'self'` would block them. Take the
 * script-src directive from SvelteKit's policy and keep everything else from ours.
 */
export function mergeKitScriptSrc(policy: string, kitPolicy: string | null): string {
	const kitScript = kitPolicy
		?.split(';')
		.map((d) => d.trim())
		.find((d) => d.startsWith('script-src '));
	if (!kitScript) return policy;
	return policy
		.split('; ')
		.map((d) => (d.startsWith('script-src ') ? kitScript : d))
		.join('; ');
}
