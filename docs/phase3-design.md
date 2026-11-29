# Phase 3 design: prepare an existing Ventoy data partition

Phase 3 adds `plan`, `build`, `sync`, and `verify` to the Node toolkit. It never formats a device, installs Ventoy, or deletes unrelated files. `build` writes a local output directory; `sync` writes an existing Ventoy data directory supplied with `--target`. Both use the same deployment rules. The PowerShell downloader remains separate.

## Selection and planning

`--profile essential|standard|full` selects descriptors that explicitly list that profile. Without it, all descriptors are selected. Ordinary files under `drive/` (such as the existing PowerShell script and package JSON) are always included. Descriptor files, any `downloads/` directory, `packages.local.json`, and `.DS_Store` are excluded. Source tree symlinks are rejected.

`plan` reports each selected artifact, its locked version and size, whether a verified copy is in the cache, and the total known bytes. Where the lock lacks a size, a descriptor estimate is used and marked as uncertain. A target can be supplied to report filesystem free space. The plan never downloads or writes files.

## Build and sync

Every selected artifact must have a locked SHA-256 and a matching cached file. The cache file is hashed before use. Ordinary source files are hashed too. The target must be an existing directory; `build` may create its output directory. Repository root, source `drive/`, filesystem root, and paths that resolve through symlinks into them are refused as targets. A target must be writable and have enough free space to stage all planned replacements alongside existing files.

`--dry-run` shows additions, updates, unchanged files, missing cache entries, conflicts, and the staging space needed, including a small installed-state reserve, without writing. An existing unmanaged file may be adopted only if its bytes match the desired file. Any other unmanaged file at a desired path is a conflict. A managed file modified since the last successful sync is also a conflict. The command stops on conflicts and never deletes any file. Changed files are copied to a temporary sibling, hashed, and renamed into place. Existing files are preserved until their verified replacement is ready. If staging space is insufficient, the command stops and asks the user to free space; it does not remove the old file.

## Per-target state and verification

Each successful build or sync writes `.toolkit/installed.json` with schema version, selected profile, last successful sync time, and installed path/version/SHA-256 records. Previous records for files outside the current profile remain, because no files are removed automatically. The state is written last. A failed copy leaves the old state intact; a later sync can adopt files that already match the desired hash. `verify --target` reads this file and hashes every recorded file, returning a failure for missing or changed files. Sync also hashes existing destination files before trusting state.

No live USB is used in automated tests. Tests use small temporary directories to exercise updates, conflicts, state, dry-run, profile selection, and failure behavior.
