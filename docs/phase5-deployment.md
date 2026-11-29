# Phase 5 homelab deployment

Use a dedicated Linux checkout owned by a service account. Install Node.js 22+, `git`, `gh`, and repository dependencies with `npm ci`. Authenticate `gh` as an account allowed to push branches and open pull requests in this repository. Keep the checkout on `main` with no local edits. The job fast-forwards `main`; it refuses a dirty checkout or a different branch.

Run a check manually before enabling the timer:

```bash
cd /opt/ventoy-toolkit
npm run automation -- update
```

The job checks metadata once, updates `toolkit.lock.json`, and opens a PR from a unique `codex/ventoy-update-*` branch when it finds newly resolved artifacts, version changes, refreshed checksums, changed upstream metadata such as a filename, or a newly available trusted checksum. It leaves existing lock entries in place when a provider fails and notes partial failures in the PR. If providers fail and there is no meaningful change to propose, the job fails visibly and optionally notifies Telegram. An open automation PR blocks another proposal so repeated timer runs do not make duplicates. `identity-unknown` alone does not produce a PR or alter its old lock entry. No ISO is downloaded, and no drive is changed.

After reviewing and merging an update PR, refresh an approved collection explicitly:

```bash
npm run automation -- cache --profile essential --cache /srv/ventoy-cache
```

The cache job calls the toolkit's verified `download` flow for selected artifacts with locked SHA-256 values. It skips manual descriptors and entries without a hash, continues after individual failures, and exits nonzero if any eligible download fails. It may transfer multi-gigabyte files, so schedule it separately only if wanted. The cache path must be outside the repository and writable by the service account. Windows ISOs can still fail when Microsoft refuses a fresh link; the toolkit's verified `import` remains available.

## systemd timer

Copy `deploy/systemd/ventoy-update.service` and `ventoy-update.timer` to `/etc/systemd/system/`. Edit the service's `User`, `WorkingDirectory`, and `ExecStart` npm path for the server. The timer runs weekly with up to one hour of randomized delay and catches up after downtime.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ventoy-update.timer
systemctl list-timers ventoy-update.timer
journalctl -u ventoy-update.service -n 100
```

For optional Telegram notifications, set both `VENTOY_TELEGRAM_BOT_TOKEN` and `VENTOY_TELEGRAM_CHAT_ID` in `/etc/ventoy-toolkit.env`. Restrict that file to root and the service account, and keep it out of Git. The job sends a message when it creates a PR or fails; it does not notify on an unchanged or pending run. A Telegram failure is reported in the journal but does not mark a successfully created PR as failed. Without both variables, notifications are disabled. Tokens are not included in lock files or PR bodies.

The automation entry point is separate from `npm run toolkit -- ...`; metadata checks, downloads, builds, and syncs still work directly on macOS, Windows, and Linux. The example timer runs on Linux. Optional GitHub Actions scheduling and QEMU boot testing are not configured; they require separate operational choices and physical boot validation remains manual.
