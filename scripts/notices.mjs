#!/usr/bin/env node
// Writes THIRD-PARTY-NOTICES.md: the packages of others the product is made with, by license, from
// package-lock.json. The release carries the file; the packages themselves are fetched from npm by
// each server. notices.test.mjs fails when a new package is not in it.
//   node scripts/notices.mjs
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const NOTICES = fileURLToPath(new URL('../THIRD-PARTY-NOTICES.md', import.meta.url));
const LOCK = fileURLToPath(new URL('../package-lock.json', import.meta.url));

/** Packages whose lock entry names no license; read from the LICENSE file each one carries. */
const READ = { runed: 'MIT', 'svelte-toolbelt': 'MIT' };

const nameOf = (path) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
function licenseOf(name, license) {
	if (typeof license === 'string') return license.replace(/^\((.*)\)$/, '$1');
	if (Array.isArray(license)) return license.map((l) => l.type).join(' OR ');
	const read = READ[name];
	if (!read) throw new Error(`${name}: no license in package-lock.json; read its LICENSE file`);
	return read;
}

export function notices(lock = JSON.parse(readFileSync(LOCK, 'utf8'))) {
	const by = new Map();
	for (const [path, p] of Object.entries(lock.packages)) {
		if (!path) continue;
		const name = nameOf(path);
		const license = licenseOf(name, p.license);
		by.set(license, (by.get(license) ?? new Set()).add(name));
	}
	const groups = [...by].sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1));
	return `# Üçüncü taraf yazılımlar

Bu dosyayı \`node scripts/notices.mjs\` üretir; elle değiştirmeyin.

ATC Server'ın kendi kodu [MIT lisanslıdır](LICENSE). Aşağıdaki yazılımlar başkalarınındır ve kendi lisanslarıyla gelir. Sürüm paketi onları içermez: kurulum her birini kendi kaynağından indirir ve npm paketlerinin lisans metinleri \`/opt/atc-server/current/node_modules/<paket>/\` altında durur.

## pm2 (AGPL-3.0)

Node uygulamalarını çalıştıran süreç yöneticisi [pm2](https://github.com/Unitech/pm2) GNU Affero Genel Kamu Lisansı 3.0 ile dağıtılır. Değiştirilmeden, npm'deki haliyle kullanılır. Uygulamaları ayrı bir süreçte çalıştırır; o süreçle konuşan pm2 kitaplığı ise root ajanının kendi sürecine yüklenir. Kaynak kodu yukarıdaki adrestedir. ATC Server'ı değiştirip başkalarına dağıtacak ya da hizmet olarak sunacaksanız bu lisansın koşullarını ayrıca değerlendirin.

## Kurulumun indirdiği programlar

| Program | Lisans | Kaynak |
| --- | --- | --- |
| Node.js | MIT | https://github.com/nodejs/node |
| Caddy | Apache-2.0 | https://github.com/caddyserver/caddy |
| Koruma bileşeni (istek sınırı ya da WAF açılınca): Caddy, [Coraza](https://github.com/corazawaf/coraza-caddy), [caddy-ratelimit](https://github.com/mholt/caddy-ratelimit) ve [OWASP Core Rule Set](https://github.com/coreruleset/coreruleset) | Apache-2.0 | Derlemesi \`caddy/\` klasöründedir; bütün parçalarının lisans metinleri [sürüm dosyalarında](https://github.com/alitalipcalikoglu/atc-server/releases) |
| restic | BSD-2-Clause | https://github.com/restic/restic |
| rclone (uzak disk eklenince) | MIT | https://github.com/rclone/rclone |

Docker, veritabanları ve mağazadaki uygulamalar yalnız siz kurduğunuzda indirilir ve kendi lisanslarına tabidir.

## Depodaki kopyalar

\`src/lib/components/ui\` klasöründeki bileşenler [shadcn-svelte](https://github.com/huntabyte/shadcn-svelte) projesinden (MIT) alınmıştır.

## npm paketleri

Derleme ve test için kullanılanlar dahildir.

${groups.map(([license, names]) => `### ${license}\n\n${[...names].sort().join(', ')}`).join('\n\n')}
`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
	writeFileSync(NOTICES, notices());
