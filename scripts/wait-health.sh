#!/usr/bin/env bash
# Waits up to two minutes for the installed panel to answer its health check (CI after an install);
# prints the service logs when it does not.
for _ in $(seq 1 60); do curl -fsS 127.0.0.1:3900/api/health && exit 0; sleep 2; done
sudo journalctl -u atc-panel -u atc-agent --no-pager -n 200
exit 1
