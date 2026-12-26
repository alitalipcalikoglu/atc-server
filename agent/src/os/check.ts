// `agent.mjs --check-os`: asks this machine every question the panel will ask, and changes nothing.
// The proof that a profile fits its system; run it as root after adding one (scripts/doctor.mjs
// does on every installation).
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { PACKAGED_IDS } from '../../../src/lib/shared/deps.ts';
import { exec } from '../exec.ts';
import { exists, hasProgram, read } from './files.ts';
import { platform } from './index.ts';
import { sshd } from './sshd.ts';
import { osRelease } from './release.ts';

/** Programs the ops run that are no dependency of their own. */
const PROGRAMS =
	'systemctl journalctl systemd-run busctl timedatectl hostnamectl localectl systemd-detect-virt sysctl ip sshd ssh-keygen useradd usermod userdel gpasswd chpasswd pkill mount umount swapon swapoff mkswap fallocate chattr tar zip unzip du find'.split(
		' '
	);

/** No error is all that is asked. */
const answers = (question: Promise<unknown>): Promise<null> => question.then(() => null);

export async function checkOs(print: (line: string) => void): Promise<boolean> {
	const release = osRelease();
	let good = true;
	const check = async (label: string, ask: () => Promise<string | null>): Promise<void> => {
		let problem: string | null;
		try {
			problem = await ask();
		} catch (e) {
			problem = errMessage(e);
		}
		if (problem) good = false;
		print(`${problem ? 'HATA' : 'OK  '} sistem: ${label}${problem ? `  (${problem})` : ''}`);
	};

	await check(`${release.PRETTY_NAME ?? release.ID} profili`, () =>
		Promise.resolve(platform().id === release.ID ? null : 'yanlış profil')
	);
	if (!good) return false;
	const os = platform();
	await check('programlar', async () => {
		const found = await Promise.all(PROGRAMS.map(hasProgram));
		const missing = PROGRAMS.filter((_, i) => !found[i]);
		return missing.length > 0 ? `eksik: ${missing.join(', ')}` : null;
	});
	await check(`paket adları (${os.packages.name})`, async () => {
		const wanted = PACKAGED_IDS.flatMap((id) => {
			const names = os.packageNames[id];
			return names ? [{ id, names }] : [];
		});
		const known = await os.packages.candidates(wanted.flatMap((w) => w.names));
		const unknown = wanted
			// Docker comes from a repository that is added with it
			.filter((w) => w.id !== 'docker' && !w.names.some((n) => known.get(n)))
			.map((w) => w.names[0]);
		return unknown.length > 0 ? `hiçbir depoda yok: ${unknown.join(', ')}` : null;
	});
	await check('kurulu paketler', async () => {
		const names = os.packageNames.curl ?? [];
		return (await os.packages.installed(names)).size > 0 ? null : 'curl bulunamadı';
	});
	await check('bekleyen güncellemeler', () => answers(os.packages.updates()));
	await check('yeniden başlatma işareti', () => answers(os.rebootRequired()));
	await check(`güvenlik duvarı (${os.firewall.name})`, () => answers(os.firewall.status()));
	if (os.autoUpdates) {
		const auto = os.autoUpdates;
		await check('otomatik yamalar', () => answers(auto.state()));
		await check('yama geçmişi', () => answers(auto.runs()));
	}
	if (os.locales) {
		const { supported } = os.locales;
		await check('diller', async () => ((await supported()).length > 0 ? null : 'bulunamadı'));
	}
	await check('destek tarihleri', async () =>
		(await os.supportDates(release)).supportEnd ? null : 'bu sürüm için bilinmiyor'
	);
	await check(`${os.ssh.unit} birimi`, async () => {
		const r = await exec('systemctl', ['show', os.ssh.unit, '-p', 'LoadState', '--value']);
		return r.stdout.trim() === 'loaded' ? null : r.stdout.trim();
	});
	await check('sshd ayarları', () => answers(sshd(['-T'])));
	await check('sshd ek ayar dizini', async () => {
		const included = /^\s*Include\s+\/etc\/ssh\/sshd_config\.d\//m.test(
			await read('/etc/ssh/sshd_config')
		);
		return included && (await exists('/etc/ssh/sshd_config.d')) ? null : 'dahil edilmiyor';
	});
	await check(`${os.adminGroup} grubu`, async () =>
		new RegExp(`^${os.adminGroup}:`, 'm').test(await read('/etc/group')) ? null : 'yok'
	);
	return good;
}
