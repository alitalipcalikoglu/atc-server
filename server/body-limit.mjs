// How large the body of a request may be. adapter-node has one limit for every address (512 KB unless
// told otherwise), and it answered 413 to every upload over it: files, app and site archives,
// database dumps. It is switched off here, before the handler is loaded (this module is imported
// first), and the limit is kept in this file instead, with the addresses that count for themselves.
process.env.BODY_SIZE_LIMIT = 'Infinity';

/** A form or an API call: the largest is a file saved from the editor (256 KB, each byte as %XX). */
export const BODY_MAX = 1024 * 1024;

/** These check the sign-in first and have a limit of their own; the body streams through. */
const OWN_LIMIT = [
	/^\/api\/files\/upload$/,
	/^\/api\/(?:apps|sites)\/[^/]+\/archive$/,
	/^\/api\/databases\/[^/]+\/dumps$/,
	/^\/hooks\/deploy\/[^/]+$/
];
export const hasOwnLimit = (url) => {
	const path = (url ?? '/').split('?')[0];
	return OWN_LIMIT.some((r) => r.test(path));
};

/** Up to here the rest of a refused body is read and thrown away; past it the connection ends. */
const DISCARD_MAX = 64 * 1024 * 1024;

/**
 * A client still sending sees a broken connection, not the answer, when the server hangs up first:
 * the rest is taken and dropped, so it gets to read the 413.
 */
function refuse(req, res, hangUp) {
	if (res.headersSent) return void req.destroy();
	res.writeHead(413, {
		'content-type': 'text/plain; charset=utf-8',
		...(hangUp ? { connection: 'close' } : {})
	});
	res.end('Payload Too Large');
	if (!hangUp) req.resume();
}

/**
 * True when the request was answered with 413. A body without a length is counted as it arrives and
 * cut off at the limit, without reading ahead of whoever consumes it.
 */
export function tooLarge(req, res, max = BODY_MAX) {
	if (hasOwnLimit(req.url)) return false;
	const length = req.headers['content-length'];
	if (length !== undefined) {
		if (Number(length) <= max) return false;
		refuse(req, res, !(Number(length) <= DISCARD_MAX));
		return true;
	}
	if (req.headers['transfer-encoding'] === undefined) return false;
	const emit = req.emit;
	let seen = 0;
	req.emit = function (event, ...args) {
		if (event === 'data') {
			seen += args[0].length;
			if (seen > max) {
				req.emit = emit;
				refuse(req, res, true);
				return (req.destroy(), false);
			}
		}
		return emit.call(this, event, ...args);
	};
	return false;
}
