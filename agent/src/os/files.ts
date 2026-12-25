// Small file helpers of the OS drivers.
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const exists = (path: string): Promise<boolean> =>
	access(path).then(
		() => true,
		() => false
	);
/** A missing file reads as empty. */
export const read = (path: string): Promise<string> => readFile(path, 'utf8').catch(() => '');
export async function write(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text);
}
/** False on a kernel without IPv6: nothing comes in that way. */
export const hasIpv6 = (): Promise<boolean> => exists('/proc/net/if_inet6');
export const hasProgram = async (name: string): Promise<boolean> =>
	(await exists(`/usr/sbin/${name}`)) || (await exists(`/usr/bin/${name}`));
