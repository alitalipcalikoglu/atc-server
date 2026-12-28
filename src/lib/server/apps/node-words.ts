// The words after `node` in a start script: Node's own flags, the file it runs, and what that is given.

/** Flags of Node whose value may stand apart, as the next word (`-r dotenv/config`). */
const WITH_VALUE = new Set(
	(
		'-r --require --import --loader --experimental-loader --env-file --env-file-if-exists -C ' +
		'--conditions --title --input-type --icu-data-dir --openssl-config --redirect-warnings ' +
		'--diagnostic-dir --inspect-port --unhandled-rejections --localstorage-file --disable-warning ' +
		'--experimental-config-file --report-dir --report-directory --report-filename --dns-result-order ' +
		'--max-http-header-size --watch-path --stack-trace-limit --secure-heap --trace-event-categories'
	).split(' ')
);

export function nodeWords(words: readonly string[]): {
	nodeArgs: string[];
	script: string | undefined;
	args: string[];
} {
	let i = 0;
	while (i < words.length && words[i].startsWith('-')) i += WITH_VALUE.has(words[i]) ? 2 : 1;
	return { nodeArgs: words.slice(0, i), script: words[i], args: words.slice(i + 1) };
}
