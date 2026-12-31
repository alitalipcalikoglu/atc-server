# Monitoring

The **Monitoring** page requests a site, an app or an address at regular intervals and tells you when it does not answer.

- **What is checked.** The site's own address. For a site protected with a password, the app behind it is checked, not the password screen. A site that is not published or is in maintenance is not monitored. For a site that has only a wildcard name, `www` is put in place of the wildcard.
- **When it counts as "not responding".** When the number of attempts you set fail one after another. For this reason, the notification of an outage can be late by the interval times the number of attempts. At the first successful attempt, a "recovered" notification is sent. A target that does not answer at all is tried less and less often (at most every 15 minutes). The time between two attempts counts as down in the percentage, and the text under the chart says how much of it was counted this way.
- **How the percentage is calculated.** Every attempt counts for the time it stands for. Changing the interval therefore does not change the weight of the earlier days.
- **If the address, the expected status code or the text looked for changes**, the percentage and the chart show only the time since then. The earlier measurements are of something else.
- **Measurements from 1.93.6 and earlier** do not carry the time each attempt stood for. The upgrade filled it in from the interval the check had then. When the chart shows such a time, the text under it says that the figures before that date are not exact.
- **What counts as successful.** If you leave the expected code empty, every answer below 500. An API that returns 404 also counts as up. You can also ask for only a specific code, or for a text that appears in the page.
- **What it cannot see.** The attempts are made from this server. If the server itself or its internet connection is cut, it cannot tell you. For that you need monitoring from outside: [Notifications, External monitoring](notifications.md#outside-watch).

Where the notification goes is set by the channels and rules on the **Notifications** page.

## Adding a monitor

**Add monitor…** watches one of three things:

| What is watched | If the address is left empty | If an address is written |
| --- | --- | --- |
| Site | The site's domain name is tried. When the domain name changes, the monitor follows it. | It must start with one of the site's domain names. A path can be added (`/health`). |
| App | The app's own port is tried. When the port changes, the monitor follows it. | It must start with `http://127.0.0.1` and the app's port. A path can be added. |
| Address | It cannot be left empty. | A public `http` or `https` address. Addresses on the local network and the server's own addresses are not tried. |

When you add a site, if you turn on the **Watch its availability** switch in the window, its monitor is added too. The site is requested every 5 minutes. If you have sites that are not monitored, the page writes their names below the list.

## History

**Show history…** in the monitor's menu shows how available it was in the chosen range, its response time and its outages. How long the history is kept is in the **Settings › Maintenance** tab. If it is kept for longer than 30 days, 90 days and 1 year can also be chosen.

- **Pause monitoring** stops the attempts. The history stays.
- **Delete monitor…** also deletes the history and closes the open notification. It does not touch the site or the app that is monitored.
- An attempt that cannot be made because the server's DNS does not answer does not count as an outage. It is written as "not measured".
- An app that was stopped on purpose for a backup, and its site, do not count as down either. Failed attempts until two minutes after it started again are written as "not measured", and no notification is sent. If the app could not be started again, it counts as down at once.
