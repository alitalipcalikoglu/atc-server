// Questions of the command-line tools whose answers are not shown.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

/** Reads the lines typed or piped in; nothing typed is shown. */
export async function askSecret(...questions) {
	const silent = new Writable({ write: (_chunk, _enc, done) => done() });
	const tty = process.stdin.isTTY === true;
	const rl = createInterface({ input: process.stdin, output: silent, terminal: tty });
	const lines = rl[Symbol.asyncIterator]();
	const answers = [];
	for (const q of questions) {
		if (tty) process.stdout.write(q);
		const { value } = await lines.next();
		if (tty) process.stdout.write('\n');
		answers.push(value ?? '');
	}
	rl.close();
	return answers;
}
