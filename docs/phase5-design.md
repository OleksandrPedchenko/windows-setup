# Phase 5 design: homelab automation

The toolkit CLI remains independent of schedulers and notifications. A separate Node entry point provides `update` and `cache` jobs for a dedicated, clean homelab clone.

`update` fast-forwards a configured base branch, checks metadata once, and writes the lock only for the purpose of proposing a PR. It opens a PR only for a newly resolved artifact, changed version, changed image checksum, changed upstream metadata, or newly available trusted checksum. Provider failures remain visible and preserve their old lock entries. A pending automation PR prevents duplicate proposals. No ISO is downloaded. An optional Telegram message reports a created PR or failure.

`cache` is a separate, explicit job. It downloads selected locked artifacts into the existing persistent external cache, using the toolkit's verification. It skips manual sources and entries without a trusted hash and reports per-artifact failures. Operators run it after approving and merging lock updates; it never writes a Git branch or USB drive.

Systemd example units schedule only `update`. A GitHub Actions scheduler or QEMU boot test is optional and deferred because the homelab systemd path is the requested deployment model and boot testing needs a real Ventoy image and firmware fixtures.

The update job requires a clean dedicated checkout on its base branch, `git`, `gh`, GitHub authentication, and Node.js 22+. This prevents accidental commits of unrelated local changes. The remote branch is unique per proposal; it is never force-pushed.
