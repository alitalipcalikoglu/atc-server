<script lang="ts">
	// Why another mail server did not take a mail and what to do about it, read from its reply. In a
	// list (`brief`) the steps and the reply itself are folded away; a job shows the reply in its log.
	import Disclosure from '#lib/components/app/Disclosure.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import StepGuide from '#lib/components/app/StepGuide.svelte';
	import type { Guide } from '#lib/guide.js';
	import { href } from '#lib/href.js';
	import { MAIL_LISTS } from '#lib/mail.js';
	import { readRefusal, type MailRefusal, type MailRefusalCode } from '#lib/mail-refusal.js';
	import * as m from '#lib/paraglide/messages.js';

	let { reply, brief = false }: { reply: string | null | undefined; brief?: boolean } = $props();
	const refusal = $derived(readRefusal(reply));

	const toScore = () => ({ text: m.mail_tab_score(), href: href('/mail?tab=score') });
	const toDns = () => ({ text: m.mail_tab_dns(), href: href('/mail?tab=dns') });
	const toSending = () => ({ text: m.mail_tab_sending(), href: href('/mail?tab=sending') });
	// only pages known here: a link in the reply is the other server's word
	const microsoft = (at: string) => ({
		text: m.mail_refused_open({ name: 'Microsoft' }),
		href: at,
		external: true
	});
	type Words = { title: () => string; why: () => string; guide: (r: MailRefusal) => Guide };
	const words: Record<MailRefusalCode, Words> = {
		microsoft: {
			title: m.mail_refused_microsoft_title,
			why: m.mail_refused_microsoft,
			guide: (r) => ({
				steps: [
					m.mail_refused_microsoft_1(),
					m.mail_refused_microsoft_2(),
					m.mail_refused_relay_step()
				],
				copies: r.address
					? [
							{ label: m.mail_task_ip(), value: r.address },
							{
								label: m.mail_task_ticket(),
								value: m.mail_refused_microsoft_ticket({
									address: r.address,
									code: r.reply ?? '550'
								})
							}
						]
					: [],
				links: [microsoft('https://olcsupport.office.com/'), toSending()]
			})
		},
		microsoft365: {
			title: m.mail_refused_microsoft365_title,
			why: m.mail_refused_microsoft365,
			guide: (r) => ({
				steps: [
					m.mail_refused_microsoft365_1(),
					m.mail_refused_microsoft365_2(),
					m.mail_refused_relay_step()
				],
				copies: r.address ? [{ label: m.mail_task_ip(), value: r.address }] : [],
				links: [microsoft('https://sender.office.com/'), toSending()]
			})
		},
		listed: {
			title: m.mail_refused_listed_title,
			why: m.mail_refused_listed,
			guide: (r) => ({
				steps: [m.mail_refused_listed_1(), m.mail_refused_listed_2(), m.mail_refused_relay_step()],
				copies: r.address ? [{ label: m.mail_task_ip(), value: r.address }] : [],
				links: [
					...MAIL_LISTS.filter((l) => reply?.toLowerCase().includes(l.name.toLowerCase())).map(
						(l) => ({ text: m.mail_refused_open({ name: l.name }), href: l.url, external: true })
					),
					toSending()
				]
			})
		},
		reverse: {
			title: m.mail_refused_reverse_title,
			why: m.mail_refused_reverse,
			guide: () => ({
				steps: [m.mail_refused_reverse_1(), m.mail_refused_reverse_2()],
				links: [toScore()]
			})
		},
		auth: {
			title: m.mail_refused_auth_title,
			why: m.mail_refused_auth,
			guide: () => ({
				steps: [m.mail_refused_auth_1(), m.mail_refused_auth_2()],
				links: [toDns()]
			})
		},
		user: {
			title: m.mail_refused_user_title,
			why: m.mail_refused_user,
			guide: () => ({ steps: [m.mail_refused_user_1()] })
		},
		full: {
			title: m.mail_refused_full_title,
			why: m.mail_refused_full,
			guide: () => ({ steps: [m.mail_refused_full_1()] })
		},
		domain: {
			title: m.mail_refused_domain_title,
			why: m.mail_refused_domain,
			guide: () => ({ steps: [m.mail_refused_user_1()] })
		},
		port25: {
			title: m.mail_refused_port25_title,
			why: m.mail_refused_port25,
			guide: () => ({
				steps: [m.mail_refused_port25_1(), m.mail_refused_port25_2()],
				links: [toScore()]
			})
		},
		login: {
			title: m.mail_refused_login_title,
			why: m.mail_refused_login,
			guide: () => ({
				steps: [m.mail_refused_login_1(), m.mail_refused_login_2()],
				links: [toSending()]
			})
		},
		rate: {
			title: m.mail_refused_rate_title,
			why: m.mail_refused_rate,
			guide: () => ({ steps: [m.mail_refused_rate_1(), m.mail_refused_rate_2()] })
		},
		size: {
			title: m.mail_refused_size_title,
			why: m.mail_refused_size,
			guide: () => ({ steps: [m.mail_refused_size_1()] })
		},
		later: {
			title: m.mail_refused_later_title,
			why: m.mail_refused_later,
			guide: () => ({ steps: [m.mail_refused_later_1()] })
		},
		spam: {
			title: m.mail_refused_spam_title,
			why: m.mail_refused_spam,
			guide: () => ({
				steps: [m.mail_refused_spam_1(), m.mail_refused_spam_2()],
				links: [toScore()]
			})
		},
		sender: {
			title: m.mail_refused_sender_title,
			why: m.mail_refused_sender,
			guide: () => ({
				steps: [m.mail_refused_sender_1(), m.mail_refused_sender_2()],
				links: [toDns()]
			})
		},
		other: {
			title: m.mail_refused_other_title,
			why: m.mail_refused_other,
			guide: () => ({
				steps: [m.mail_refused_other_1(), m.mail_refused_other_2()],
				links: [toScore()]
			})
		}
	};
</script>

{#if refusal}
	{@const w = words[refusal.code]}
	{#if brief}
		<div class="flex min-w-0 flex-col gap-1" data-refusal={refusal.code}>
			<span class="font-medium">{w.title()}</span>
			<Muted as="span">{w.why()}</Muted>
			<Disclosure label={m.mail_refused_steps()}>
				<StepGuide guide={w.guide(refusal)} />
				<div class="flex min-w-0 flex-col gap-1">
					<span class="font-medium">{m.mail_refused_reply()}</span>
					<code class="text-sm break-words text-muted-foreground">{reply}</code>
				</div>
			</Disclosure>
		</div>
	{:else}
		<Notice tone="warn" title={w.title()} testid="mail-refusal">
			<div class="flex min-w-0 flex-col gap-3">
				<p>{w.why()}</p>
				<StepGuide guide={w.guide(refusal)} />
				{#if refusal.reply}
					<p class="text-foreground">{m.mail_refused_code({ code: refusal.reply })}</p>
				{/if}
			</div>
		</Notice>
	{/if}
{/if}
