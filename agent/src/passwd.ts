// The accounts of the server as /etc/passwd lists them.
export function parsePasswd(text: string) {
	const out: {
		name: string;
		uid: number;
		gid: number;
		home: string;
		shell: string;
		system: boolean;
	}[] = [];
	for (const line of text.split('\n')) {
		const f = line.split(':');
		if (f.length < 7) continue;
		const uid = Number(f[2]);
		out.push({
			name: f[0]!,
			uid,
			gid: Number(f[3]),
			home: f[5]!,
			shell: f[6]!,
			system: uid < 1000 || uid >= 65534
		});
	}
	return out;
}
