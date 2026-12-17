// xterm.js builds its style sheets in the page and colours cells through style attributes, which the
// panel's Content-Security-Policy blocks. Instead of loosening the policy, xterm gets a document
// whose style elements carry the page's nonce and whose style attributes are set through the CSSOM.
import { cspNonce } from '#lib/csp-nonce.js';

function setAttribute(this: HTMLElement, name: string, value: string): void {
	if (name === 'style') this.style.cssText = value;
	else Element.prototype.setAttribute.call(this, name, value);
}

export function xtermDocument(real: Document = document): Document {
	const nonce = cspNonce(real);
	const createElement = (tag: string): HTMLElement => {
		const el = Document.prototype.createElement.call(real, tag);
		if (tag === 'style') el.nonce = nonce;
		else el.setAttribute = setAttribute;
		return el;
	};
	return new Proxy(real, {
		get(target, key) {
			if (key === 'createElement') return createElement;
			const value: unknown = Reflect.get(target, key, target);
			// the document's own methods refuse to run on anything but the document
			return typeof value === 'function'
				? (value as (...args: unknown[]) => unknown).bind(target)
				: value;
		}
	});
}

/** Runs `open`, which builds parts of xterm on the global document whatever document it was given. */
export function openWith(doc: Document, open: () => void, real: Document = document): void {
	real.createElement = (tag: string) => doc.createElement(tag);
	try {
		open();
	} finally {
		Reflect.deleteProperty(real, 'createElement');
	}
}
