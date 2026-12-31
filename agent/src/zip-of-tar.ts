// A zip archive of files other accounts write to. The `zip` program opens every file by its whole
// name, as root: a folder of an app that became a link in between led it out of what was chosen. tar
// goes from folder to folder and follows no link, so tar reads, and this makes a zip of what it says.
import { exec, type ExecOptions } from './exec.ts';

// (names that are no UTF-8 get a mark in place of what cannot be written; a zip knows no years
// before 1980; tarfile keeps what it has read of every entry, which nobody asks for here)
const PROGRAM = `import shutil, stat, sys, tarfile, time, zipfile
def entry(m, name, kind):
    when = time.localtime(m.mtime)[:6]
    when = min(max(when, (1980, 1, 1, 0, 0, 0)), (2107, 12, 31, 23, 59, 58))
    z = zipfile.ZipInfo(name.encode(errors='surrogateescape').decode(errors='replace'), when)
    z.create_system = 3
    z.external_attr = (kind | (m.mode & 0o7777)) << 16
    return z
with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as source, zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as out:
    for m in source:
        source.members = []
        if m.isdir():
            z = entry(m, m.name + '/', stat.S_IFDIR)
            z.external_attr |= 0x10
            out.writestr(z, b'')
        elif m.issym():
            out.writestr(entry(m, m.name, stat.S_IFLNK), m.linkname.encode(errors='surrogateescape'))
        elif m.isfile():
            z = entry(m, m.name, stat.S_IFREG)
            z.compress_type = zipfile.ZIP_DEFLATED
            z.file_size = m.size
            with out.open(z, 'w', force_zip64=m.size > 2**31 - 1) as to:
                shutil.copyfileobj(source.extractfile(m), to, 1 << 20)
`;

/** What tar says of a file that changed while it was read; the archive is whole all the same. */
export const TAR_CHANGED = 1;

/** Packs `names` of the folder `run.cwd` into the new file `out`. */
export const zipOf = (out: string, names: readonly string[], exclude: string, run: ExecOptions) =>
	exec(
		'bash',
		[
			'-c',
			`out=$1 program=$2; shift 2
tar -cf - --hard-dereference "$@" | python3 -I -c "$program" "$out"
said=("\${PIPESTATUS[@]}")
[ "\${said[1]}" = 0 ] && [ "\${said[0]}" -le ${TAR_CHANGED} ]`,
			'zip',
			out,
			PROGRAM,
			`--exclude=${exclude}`,
			'--',
			...names
		],
		run
	);
