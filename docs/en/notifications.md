# Notifications

The **Notifications** page sets how you are told when something goes wrong on the server. The sections are in the order of the tabs on the page. The delivery rules at the end are for those who write a system that receives the notifications.

## Channels

The place where a notification goes is a channel. You set it up with **Add channel…**. After you save, send the channel's test notification. You can give each channel a lowest severity. Which events are notified is in the **Rules** tab.

| Channel | What you need |
| --- | --- |
| Email | SMTP server, port (465 TLS from the start, 587 STARTTLS), user name, password, sender and at most 10 recipients. For Gmail and the like, you need an app password, not the account's password. |
| Telegram | Bot token and chat ID. In Telegram create a bot with `@BotFather` and get the token, write a message to the bot, and enter the `chat.id` value in the answer of `https://api.telegram.org/bot<token>/getUpdates`. |
| Webhook | An `https` address. If you give an optional secret, every request is [signed](#signature). The panel sends its own JSON form; Slack, Discord, Teams and Mattermost do not take it directly, a converter between them (n8n, for example) is needed. |
| ntfy | Server address and topic name. Because anyone who knows the topic name can read and write, choose a name that cannot be guessed. For protected topics, enter a token. |
| Browser | First turn on this device's notifications in the **Browser** tab, then add a channel of the Browser type. The panel must be opened with HTTPS. On an iPhone, the panel must be added to the home screen. |

### Email (SMTP) encryption

- If **Direct TLS** is on, or if the port is 465, the connection is set up with TLS from the start.
- On all other ports (25 included), **STARTTLS is required**. If the server does not offer STARTTLS, the email is not sent, and the channel shows an error.
- The server certificate is always verified against the server name. The lowest TLS version is 1.2.
- The **Allow unencrypted sending** option is off by default. Turn it on only for a relay on an internal network that you trust and that has no user name. While it is on, if the server offers STARTTLS, it is still used. If it does not, the email goes as plain text.
- The **Allow an address on the internal network** option is in the email, webhook and ntfy channels, and it is off by default. If the target is on your own network (`192.168.…`, `10.…`, the server itself), turn it on. While it is on, the address on the internal network can also be `http`. For addresses on the internet, the `https` requirement stays.
- In a channel that has a user name, unencrypted sending cannot be chosen. Sign-in details are never sent as plain text.

In 1.31.0 and before, STARTTLS was not required on port 25. If you use a port 25 relay that does not offer STARTTLS after this version, edit the channel and turn on **Allow unencrypted sending**.

## Rules

The **Thresholds** card sets the fullness, load and time values at which an alert opens. The switches set which events are notified: crashes, deploy and backup results, security updates. When the value falls a little below the threshold, the alert closes by itself. A value that goes back and forth around the threshold does not produce notification after notification. The fullness of a disk is worked out as the `df` command does it, by what programs may still write: the share the system keeps for root does not count as free. **Notification language** is the language of the texts that go to the channels.

Two events about the accounts have no switch. They are always recorded: **Sign-in from a new place** (the account was signed in to from that address for the first time) and **Account security change** (the password or the user name changed, two-step verification was turned on or off, the recovery codes were made anew, a passkey was added, an API key was created, or an account was invited, given another role or deleted). If you do not want one to go to a channel, take it out of that channel's event choice.

### When it is sent

- If **Quiet hours** (Notifications > Rules) are on, notifications that are not critical are held during those hours and go when the time ends. Critical notifications, and the news that a critical alert is over, do not wait.
- An unresolved alert is sent again at intervals. It stops when it is resolved or when you silence it.
- While the **Crashes** switch is on, apps and containers that stop by themselves or keep restarting are notified. A container that ended with an error while the panel was off or the server was starting is notified at the second look after the panel is back. Those that were stopped from the panel or by hand are not notified, whatever code they close with.
- If at least three mails have waited in the mail server for more than four hours, an alert that is not critical opens. The alert closes when there are fewer than three. The reasons are in the queue on the **Mail › Sending** tab.

### Outside watch

If the server shuts down completely, the panel cannot send anything. For this you need a service that looks from outside:

1. At healthchecks.io, Better Stack or a similar service, open a one-minute "heartbeat" check.
2. Write the `https://` address it gives in the **Outside watch** card on the Notifications > Rules page. The panel calls the address once when it saves.
3. In the service, set how it will tell you when the call does not come.

The panel calls the address every minute. It sends nothing but the address. The address is stored encrypted. If the panel was down for more than 5 minutes, when it starts it also notifies you how long it was down.

**If you have a single channel**, there is no other way to tell you that channel is broken: an SMTP account whose password changed, or a bot key that was revoked, silences all notifications. The outside watch does not see this, because the panel keeps running. The panel's home page and the Notifications page show the channel that does not work. The safest thing is to add a second channel of a different type.

## Events

**Open alerts** are those that are not resolved yet. They close by themselves when the value returns to normal, and you can also mark them as resolved by hand. The bell button on the row **silences** the alert: it stays open, but it is not reminded and not counted. If the situation gets worse, or gets better and breaks again, it is notified again. **Recent events** shows the history and the delivery state of each one. Clearing the history does not touch the open alerts.

## Browser

It brings notifications to this device's notification area even when the panel is closed. It is turned on separately in each browser. After you turn it on, there must be a channel of the Browser type in the **Channels** tab. If it does not turn on, check that the panel is opened with HTTPS and that the notification permission is not denied in the browser's site settings. You remove the subscription of a device you no longer use from the same tab. The subscription belongs to the account that turned it on: when the account is deleted or its role becomes read-only, that browser no longer gets notifications.

If the tab says **The keys of the browser notifications could not be read**, the record is damaged or the encryption key of the panel changed, and no browser gets a notification. Press **Make new keys**, then open the panel once in each browser that gets notifications: the subscription renews itself.

## Delivery rules

### Order of sending

- Every event enters the queue as a waiting delivery record for each channel it matches. The queue is processed once a minute.
- If more than 3 notifications are waiting in one channel at the same time, they are merged into a single summary notification.
- Channels do not wait for each other: at most 4 sends are made at the same time. A channel that gets stuck holds up only itself in the next rounds. If four sends get stuck at once, the others wait for one send to end or its time to run out.
- A channel's own notifications go from oldest to newest, one by one. While a notification that failed waits to be tried again, newer notifications can arrive before it. For the exact order, look at the `at` field.
- A single send can take at most 90 seconds. Webhook and ntfy requests wait for an answer for 10 seconds. If no answer comes, the send counts as failed and is tried again.
- Retry intervals: 1 minute, 5 minutes, 15 minutes, 1 hour, 6 hours. After that the record stays as not delivered, and the error is shown next to the channel. The "Retry" button puts the records back in the queue.
- When the channel works again, waiting records do not wait for their turn: they go after the first send that succeeds. The start of an alert that is over by then is no longer sent once the news of its end went out.
- The connection of a send whose time is up is closed. The new attempt of the same notification waits for the earlier one to close.
- If the server's DNS does not answer, the send counts as a temporary error and is tried again.
- If a channel's saved event choice is broken, only the alert about this problem goes to that channel. When you edit the channel and choose the events again, sending continues. What happened in between is in the **Events** tab.

### Delivery at least once

Delivery is **at least once**. The panel sends a notification, and then records it as sent. If one of these happens between the two steps, the same notification is sent a second time:

- The panel restarts or stops right after the send.
- The other side receives the notification but does not answer before the time is up (10 seconds for a webhook).
- The other side receives the notification but returns a temporary error code (5xx, 408, 429).

In return, a notification that is not known to have been sent because of an outage is not skipped. The other 4xx codes that a webhook receiver returns count as a permanent error and are not tried again. The record appears as not delivered.

#### Sorting out repeats

Every delivery has an ID. The ID stays the same in every attempt of the same delivery:

| Channel | Where the ID is |
|---|---|
| Webhook | The `X-ATC-Delivery` header (in UUID form) |
| Email | The `Message-ID` and `X-ATC-Delivery` headers |
| Telegram, ntfy, browser | They carry no ID. A repeat may rarely be seen |

A suggestion for a webhook receiver: store the `X-ATC-Delivery` values of the last few days. If an ID that you have seen before comes, return `200` and do not process the request. An answer other than 2xx counts as failed.

The ID is recorded before the first attempt. On a retry, the same notifications go with the same ID. Summary notifications are the same. New notifications that come in the meantime are not added to the old summary. They become a separate delivery. An event that is deleted from the history also leaves the summary.

#### Signature

If a secret key is given to the webhook, every request has an `X-ATC-Signature-256` header: `sha256=` followed by the hexadecimal form of `HMAC-SHA256(key, "<X-ATC-Timestamp>.<raw body>")`. When you verify, use a constant-time comparison and refuse timestamps that are too old.
