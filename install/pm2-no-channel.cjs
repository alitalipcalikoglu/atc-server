// Loaded into the daemon of pm2 before its own code (pm2-root.service).
//
// pm2 gives every app a message channel to its daemon, which runs as root and serves all apps. The
// daemon trusts what comes over it: `process.send(null)` ended it, and every app with it; a message
// of another kind renamed the app there, and the panel lost sight of it. Neither the panel nor the
// apps' runner uses the channel. So the apps get one that ends here: they may send what they like
// (`process.send('ready')` works as before), and it is thrown away unread.
'use strict';
const childProcess = require('node:child_process');

const spawn = childProcess.spawn;

childProcess.spawn = function (command, args, options) {
	const at = Array.isArray(options?.stdio) ? options.stdio.indexOf('ipc') : -1;
	if (at < 0) return spawn.call(this, command, args, options);
	const child = spawn.call(this, command, args, {
		...options,
		stdio: options.stdio.with(at, 'pipe'),
		env: {
			...(options.env ?? process.env),
			NODE_CHANNEL_FD: String(at),
			NODE_CHANNEL_SERIALIZATION_MODE: 'json'
		}
	});
	const channel = child.stdio?.[at];
	// the app closes its end when it likes, and what it sends must not wait for a reader
	channel?.on('error', () => undefined);
	channel?.resume();
	channel?.unref();
	return child;
};
