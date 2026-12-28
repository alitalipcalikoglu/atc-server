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

/** `doctor` runs this and passes on the language it speaks (scripts/lib/lang.mjs). */
const say = (tr: string, en: string): string => (process.env.ATC_LANG === 'en' ? en : tr);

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
		print(
			`${problem ? say('HATA', 'FAIL') : 'OK  '} ${say('sistem', 'system')}: ${label}${problem ? `  (${problem})` : ''}`
		);
	};

	await check(
		say(
			`${release.PRETTY_NAME ?? release.ID} profili`,
			`profile of ${release.PRETTY_NAME ?? release.ID}`
		),
		() =>
			Promise.resolve(platform().id === release.ID ? null : say('yanlış profil', 'wrong profile'))
	);
	if (!good) return false;
	const os = platform();
	await check(say('programlar', 'programs'), async () => {
		const found = await Promise.all(PROGRAMS.map(hasProgram));
		const missing = PROGRAMS.filter((_, i) => !found[i]);
		return missing.length > 0
			? say(`eksik: ${missing.join(', ')}`, `missing: ${missing.join(', ')}`)
			: null;
	});
	await check(
		say(`paket adları (${os.packages.name})`, `package names (${os.packages.name})`),
		async () => {
			const wanted = PACKAGED_IDS.flatMap((id) => {
				const names = os.packageNames[id];
				return names ? [{ id, names }] : [];
			});
			const known = await os.packages.candidates(wanted.flatMap((w) => w.names));
			const unknown = wanted
				// Docker comes from a repository that is added with it
				.filter((w) => w.id !== 'docker' && !w.names.some((n) => known.get(n)))
				.map((w) => w.names[0]);
			return unknown.length > 0
				? say(`hiçbir depoda yok: ${unknown.join(', ')}`, `in no repository: ${unknown.join(', ')}`)
				: null;
		}
	);
	await check(say('kurulu paketler', 'installed packages'), async () => {
		const names = os.packageNames.curl ?? [];
		return (await os.packages.installed(names)).size > 0
			? null
			: say('curl bulunamadı', 'curl was not found');
	});
	await check(say('bekleyen güncellemeler', 'waiting updates'), () =>
		answers(os.packages.updates())
	);
	await check(say('yeniden başlatma işareti', 'reboot mark'), () => answers(os.rebootRequired()));
	await check(say(`güvenlik duvarı (${os.firewall.name})`, `firewall (${os.firewall.name})`), () =>
		answers(os.firewall.status())
	);
	if (os.autoUpdates) {
		const auto = os.autoUpdates;
		await check(say('otomatik yamalar', 'automatic patches'), () => answers(auto.state()));
		await check(say('yama geçmişi', 'history of patches'), () => answers(auto.runs()));
	}
	if (os.locales) {
		const { supported } = os.locales;
		await check(say('diller', 'languages'), async () =>
			(await supported()).length > 0 ? null : say('bulunamadı', 'not found')
		);
	}
	await check(say('destek tarihleri', 'support dates'), async () =>
		(await os.supportDates(release)).supportEnd
			? null
			: say('bu sürüm için bilinmiyor', 'unknown for this version')
	);
	await check(say(`${os.ssh.unit} birimi`, `unit ${os.ssh.unit}`), async () => {
		const r = await exec('systemctl', ['show', os.ssh.unit, '-p', 'LoadState', '--value']);
		return r.stdout.trim() === 'loaded' ? null : r.stdout.trim();
	});
	await check(say('sshd ayarları', 'sshd settings'), () => answers(sshd(['-T'])));
	await check(say('sshd ek ayar dizini', 'folder of further sshd settings'), async () => {
		const included = /^\s*Include\s+\/etc\/ssh\/sshd_config\.d\//m.test(
			await read('/etc/ssh/sshd_config')
		);
		return included && (await exists('/etc/ssh/sshd_config.d'))
			? null
			: say('dahil edilmiyor', 'not included');
	});
	await check(say(`${os.adminGroup} grubu`, `group ${os.adminGroup}`), async () =>
		new RegExp(`^${os.adminGroup}:`, 'm').test(await read('/etc/group'))
			? null
			: say('yok', 'missing')
	);
	return good;
}
