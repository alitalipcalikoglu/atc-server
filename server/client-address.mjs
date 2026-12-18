// The panel listens on 127.0.0.1 behind Caddy, which puts the visitor's address in X-Forwarded-For
// (and drops one the visitor sent). adapter-node reads it there (ADDRESS_HEADER, XFF_DEPTH=1); a
// request that did not come through Caddy (a local curl, the terminal bridge) gets its own socket
// address in the header, so no request is left without one.
export const ADDRESS_HEADER = 'x-forwarded-for';

/**
 * Fills the header from the socket when the request has none; returns the headers object.
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {string | undefined} socketAddress
 */
export function withClientAddress(headers, socketAddress) {
	if (!headers[ADDRESS_HEADER] && socketAddress) headers[ADDRESS_HEADER] = socketAddress;
	return headers;
}

/**
 * The address to pass on when the panel asks itself on behalf of a request (terminal).
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {string | undefined} socketAddress
 * @returns {string}
 */
export function forwardedAddress(headers, socketAddress) {
	const sent = headers[ADDRESS_HEADER];
	const value = Array.isArray(sent) ? sent.join(', ') : sent;
	return value || socketAddress || '';
}
