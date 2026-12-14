import { execFileSync } from 'node:child_process';
for (const u of ['atc-panel', 'atc-agent'])
	execFileSync('systemctl', ['stop', u], { stdio: 'inherit' });
