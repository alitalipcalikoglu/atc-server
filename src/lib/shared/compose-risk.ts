// What a Compose file may not ask for, read the same way by the panel (before anything is installed)
// and by the agent (on the resolved file).

/** Capabilities that make a container root on the server. */
const ROOT_CAPS =
	/^(CAP_)?(ALL|SYS_ADMIN|SYS_PTRACE|SYS_MODULE|SYS_RAWIO|DAC_READ_SEARCH|BPF|PERFMON)$/i;
export const isRootCap = (cap: string): boolean => ROOT_CAPS.test(cap);
