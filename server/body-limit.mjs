// How large the body of a request may be, and how long it may take to arrive. adapter-node has one
// limit for every address (512 KB unless told otherwise), and it answered 413 to every upload over
// it: files, app and site archives, database dumps. It is switched off here, before the handler is
// loaded (this module is imported first), and the limit is kept in this file instead, with the
// addresses that count for themselves. Node has one time for a whole request, five minutes, which
// cut every upload that took longer: it is switched off as well (SERVER_OPTIONS) and the times are
// kept here, by what the body is.
process.env.BODY_SIZE_LIMIT = 'Infinity';

/** A form or an API call: the largest is a file saved from the editor (256 KB, each byte as %XX). */
export const BODY_MAX = 1024 * 1024;
/**
 * The forms that are read before anybody signed in: a name, a password, a code, a token. The
 * largest is the first account of the setup (two passwords of up to 1024 characters, each byte as
 * %XX). audit 2026-12-23: they took a megabyte each from anybody, as many at once as there were
 * connections.
 */
export const GUEST_BODY_MAX = 64 * 1024;

const pathOf = (url) => (url ?? '/').split('?')[0];
/** With or without the language in front (`/en/login`). */
const GUEST_FORM = /^(?:\/[a-z]{2})?\/(?:login(?:\/totp)?|setup|theme)\/?$/;
export const isGuestForm = (url) => GUEST_FORM.test(pathOf(url));
/** Calls from push services: the route reads up to its own cap, after the lock and the id. */
const HOOK = /^\/hooks\/deploy\/[^/]+$/;

/** These check the sign-in first and have a limit of their own; the body streams through. */
const UPLOADS = [
	/^\/api\/files\/upload$/,
	/^\/api\/(?:apps|sites)\/[^/]+\/archive$/,
	/^\/api\/databases\/[^/]+\/dumps$/
];
const isUpload = (path) => UPLOADS.some((r) => r.test(path));
export const hasOwnLimit = (url) => {
	const path = pathOf(url);
	return isUpload(path) || HOOK.test(path);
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
export function tooLarge(req, res, limit = BODY_MAX) {
	if (hasOwnLimit(req.url)) return false;
	const max = isGuestForm(req.url) ? Math.min(limit, GUEST_BODY_MAX) : limit;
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

/**
 * For `http.createServer`. Node's time for a whole request (five minutes, body included) is off:
 * it cut every upload that took longer (audit 2026-12-23), and `watchBody` has a rule for each kind
 * of body instead. The headers keep a time of their own, looked at often enough to mean it.
 */
export const SERVER_OPTIONS = {
	requestTimeout: 0,
	headersTimeout: 20_000,
	// longer than any proxy in front keeps an idle connection: the proxy is the one that closes,
	// so no request is sent into a connection this side is just closing
	keepAliveTimeout: 65_000,
	connectionsCheckingInterval: 5_000
};
/**
 * Connections open at once; further ones are closed as they come. An administration panel has a
 * few dozen, and each one costs memory before it has said who it is.
 */
export const MAX_CONNECTIONS = 2048;

/** How long a body may take to arrive, by what it is. */
export const BODY_TIMES = {
	/** a form read before anybody signed in, a webhook: small, typed or sent by a machine */
	guest: 30_000,
	/** a form or an API call, up to BODY_MAX */
	form: 120_000,
	/** an upload has no time for the whole of it: only this long without a byte arriving */
	idle: 120_000,
	/** the answer is out and the body still comes (a refusal, a sign-in that ran out) */
	afterAnswer: 30_000
};

const kindOf = (url) => {
	const path = pathOf(url);
	if (HOOK.test(path) || GUEST_FORM.test(path)) return 'guest';
	return isUpload(path) ? 'upload' : 'form';
};

/**
 * Ends a request whose body does not arrive in its time: 408 where nothing was answered yet, then
 * the connection. Called for every request, before anything reads the body.
 */
export function watchBody(req, res, times = BODY_TIMES) {
	const length = req.headers['content-length'];
	if (req.headers['transfer-encoding'] === undefined && !(Number(length) > 0)) return;
	const kind = kindOf(req.url);
	const socket = req.socket;
	let timer = null;
	const cut = () => {
		if (req.complete || socket.destroyed) return;
		if (res.headersSent) return void socket.destroy();
		res.writeHead(408, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
		res.end('Request Timeout', () => socket.destroy());
		// a client that goes on sending and reads nothing never lets the answer out
		setTimeout(() => socket.destroy(), 5000).unref();
	};
	if (kind === 'upload') {
		// the socket's own clock: it starts again with every byte
		socket.setTimeout(times.idle);
		req.once('timeout', cut);
	} else timer = setTimeout(cut, times[kind]).unref();
	req.once('end', () => {
		clearTimeout(timer);
		// the answer may take as long as it needs; after it Node keeps its own time on the socket
		if (kind === 'upload' && !res.writableFinished) socket.setTimeout(0);
	});
	req.once('close', () => clearTimeout(timer));
	res.once('finish', () => {
		if (req.complete) return;
		// nobody waits for the rest: it is thrown away as it comes, for this long at most
		clearTimeout(timer);
		timer = setTimeout(cut, times.afterAnswer).unref();
	});
}
