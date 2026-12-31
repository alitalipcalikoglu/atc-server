# Terminal

The **Terminal** button at the top of the menu opens a shell on the server without leaving the page you are on.

- **New session** starts a shell for the user you choose. The default is `root`. Unless you need it, choose a user with fewer rights.
- **Closing the window does not close the session.** The session stays open for 10 minutes, and when you open the window again it continues where it was. If you do not return within this time, the shell and the commands running in it are terminated.
- The **Open sessions** list shows all sessions: those in this tab, those open elsewhere and those waiting. A session is used in one window at a time. If you continue it in another tab, the window here tells you so.
- **The session of another administrator** is in the list with the name of the person who opened it. If you choose **Take over…** and confirm, you see what is on their screen and use their shell. If it is open at that moment, their window closes. The takeover is written to the audit log.
- **Close session…** terminates the shell at once, together with the commands in it.
- At most 20 sessions can be open at the same time.
- The "Open a terminal here" button in the **Files** window starts the shell in that folder. There is also an address that opens the window in a folder: `/?open=terminal&cwd=/srv`.

Do not run a long job (a big copy, an upgrade) directly in the terminal. Make it a task in the **Server › Scheduled tasks** tab, or start it inside `tmux` if it is installed: terminal sessions are cut when the panel updates or the agent restarts.

If it cannot connect, check that the proxy in front of the panel allows WebSocket connections.
