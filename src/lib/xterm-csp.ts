// xterm.js builds style sheets in the page and colours cells through style attributes, which the
// panel's Content-Security-Policy blocks. Instead of loosening the policy, its style sheets get the
// page's nonce and its style attributes are set through the CSSOM, as any script may.
import { cspNonce } from '#lib/csp-nonce.js';

function setAttribute(this: HTMLElement, name: string, value: string): void {
	if (name === 'style') this.style.cssText = value;
	else Element.prototype.setAttribute.call(this, name, value);
}

/** Runs `open`, in which xterm creates all its style elements; cells are spans it creates later. */
export function openUnderCsp(open: () => void): void {
	HTMLSpanElement.prototype.setAttribute = setAttribute;
	const nonce = cspNonce();
	document.createElement = (tag: string) => {
		const el = Document.prototype.createElement.call(document, tag);
		if (tag === 'style') el.nonce = nonce;
		return el;
	};
	try {
		open();
	} finally {
		// the prototype's own method again
		Reflect.deleteProperty(document, 'createElement');
	}
}
