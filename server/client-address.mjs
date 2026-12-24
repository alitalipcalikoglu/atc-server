// The panel listens on 127.0.0.1 behind Caddy, which puts the visitor's address in X-Forwarded-For
// (and drops one the visitor sent). adapter-node reads it there (ADDRESS_HEADER, XFF_DEPTH=1).
//
// Every local process can reach 127.0.0.1 too, and could send any X-Forwarded-For it likes to
// dodge the login limits or write a false address into the audit log. So Caddy also sends
// PROXY_HEADER with a token only it and the panel know (an HMAC of APP_KEY; Caddy's config is
// readable by root and caddy only). The forwarded address is believed only with that token; any
// other request gets its own socket address, whatever it sent. The token never reaches the app.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const ADDRESS_HEADER = 'x-forwarded-for';
export const PROXY_HEADER = 'x-atc-proxy';
/**
 * Put on a request that reached the panel's own port without Caddy's token, so the app can tell
 * "asked on this machine" from "a proxy said the visitor is 127.0.0.1". Never taken from a request.
 */
export const DIRECT_HEADER = 'x-atc-direct';

/**
 * The token Caddy sends to the panel, made from APP_KEY so no other secret has to be kept.
 * @param {string | undefined} appKey
 * @returns {string | null}
 */
export function proxyToken(appKey) {
	if (!appKey) return null;
	return createHmac('sha256', Buffer.from(appKey, 'base64'))
		.update('atc-server proxy header v1')
		.digest('base64url');
}

/**
 * @param {string | string[] | undefined} sent
 * @param {string} token
 */
function sameToken(sent, token) {
	if (typeof sent !== 'string') return false;
	const a = Buffer.from(sent);
	const b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Sets the client address the app will see; returns the headers object. With a token, only a
 * request that carries it keeps its forwarded address. Without one (development) the old rule
 * holds: a missing address is filled from the socket.
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {string | undefined} socketAddress
 * @param {string | null} [token]
 */
export function withClientAddress(headers, socketAddress, token = null) {
	const trusted = token !== null && sameToken(headers[PROXY_HEADER], token);
	delete headers[PROXY_HEADER];
	delete headers[DIRECT_HEADER];
	if (token !== null && !trusted) {
		if (socketAddress) headers[ADDRESS_HEADER] = socketAddress;
		else delete headers[ADDRESS_HEADER];
		headers[DIRECT_HEADER] = '1';
		return headers;
	}
	if (!headers[ADDRESS_HEADER] && socketAddress) headers[ADDRESS_HEADER] = socketAddress;
	return headers;
}

/**
 * The address to pass on when the panel asks itself on behalf of a request (terminal). The
 * request's headers were already settled by withClientAddress.
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {string | undefined} socketAddress
 * @returns {string}
 */
export function forwardedAddress(headers, socketAddress) {
	const sent = headers[ADDRESS_HEADER];
	const value = Array.isArray(sent) ? sent.join(', ') : sent;
	return value || socketAddress || '';
}
