// "Everybody" in two halves of the addresses. ufw holds one rule for what a rule matches, whatever
// it does with it: with `allow 22/tcp` there, `insert 1 deny 22/tcp` is skipped with exit 0, and an
// `allow 22/tcp` added later turns that deny into itself. A port for the VPN alone stood open both
// ways. A deny for each half matches something else: it stands above, and the other rule stays.
export const HALVES = ['0.0.0.0/1', '128.0.0.0/1'] as const;
export const HALVES6 = ['::/1', '8000::/1'] as const;
