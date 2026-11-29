# Ventoy toolkit

## Layout and descriptors

`drive/` represents USB contents. A descriptor such as `drive/ISO/Servers/Proxmox.iso.json` names the destination `ISO/Servers/Proxmox.iso`. Descriptors are discovered recursively; there is no second manifest. Only `.iso.json`, `.img.json`, `.exe.json`, `.zip.json`, and `.msi.json` are recognized. Other JSON files, including the PowerShell `packages.json`, are ordinary files. The editable `ventoy.json` is merged into a generated output copy. Descriptor files are omitted from builds.

Each descriptor needs `name` and `source`. Optional fields are `description`, `productUrl`, `estimatedSizeBytes`, `profiles` (array of strings), and `ventoy` metadata (`alias`, `class`, `tip`, `autoInstall`, `injection`). Profiles select artifacts for `plan`, `build`, and `sync`.

Supported sources:

| Provider | Required fields | Behavior |
|---|---|---|
| `direct` | `url` | Uses an HTTPS download URL. Optional `version`, `sha256`, `sizeBytes` supply metadata. |
| `github-release` | `repository`, `release`, `assetPattern` | Resolves one asset from GitHub's latest release or a tag. Uses GitHub's SHA-256 asset digest when supplied. |
| `checksum-index` | `baseUrl`, `checksumFile`, `assetPattern` | Parses SHA-256 lines, selects the highest matching version using numeric collation. Optional `release` pins a captured version. The first regex capture is the version. |
| `microsoft` | `product`, `language`, `architecture` | Reads the current release and English x64 SHA-256 from Microsoft's official Windows page. `product` is `windows10` or `windows11`; currently only `en-US` and `x64` are supported. On download, requests a fresh official ISO link. |
| `hiren` | none | Reads the current Hiren's BootCD PE x64 version, ISO size, SHA-256, and official ISO link from the publisher's download page. |
| `manual` | none | Reports that the file requires manual action. Optional `url` points to official instructions. |

For example:

```json
{
  "name": "Example recovery ISO",
  "source": {
    "provider": "github-release",
    "repository": "owner/project",
    "release": "latest",
    "assetPattern": "^example-.*-x64\\.iso$"
  }
}
```

Patterns should select exactly one asset and exclude unwanted architectures or variants. A changed upstream naming scheme causes a visible provider error. To add a provider, extend the `Source` union and validation in `src/descriptors.ts`, add metadata resolution in `src/providers.ts`, and add local response fixtures to `tests/providers.test.ts`. Keep USB, cache, and lock concerns out of the provider.

## Lock, checks, and cache

`toolkit.lock.json` records resolved upstream filenames, versions, SHA-256 hashes, and sizes when available. It does not record expiring URLs, local downloads, or the state of any USB. A provider failure preserves its old entry during `--write-lock` and reports `source-unavailable`; it is never reported as up to date. A matching checksum establishes an unchanged image. A changed checksum with the same version reports `refreshed-image`. Without a checksum, unchanged version and filename report `identity-unknown`.

`download` re-resolves metadata and refuses a release that differs from the lock. It stores files by content SHA-256 under the external cache and rechecks a cached file before reuse. `import <destination> <file>` streams an existing local ISO into the same cache after checking the lock's official SHA-256 and optional size. It requires a lock entry with a trusted hash; it does not update the lock or modify the source file. For example, run `npm run toolkit -- import ISO/Windows/Windows11.iso ~/Downloads/Windows11.iso`. The CLI rejects cache paths inside the repository. Metadata and binary requests reject HTTPS-to-HTTP redirects. Official hashes are verified when present. When absent, a local SHA-256 helps detect later cache corruption but cannot prove upstream integrity; cache reuse also requires the same source URL fingerprint. Cache metadata is local and never committed, and raw URLs are not stored in the cache index. A failed download or import leaves completed cached files intact. There is no resume support yet.

## Initial sources and prior art

- [Proxmox official ISO directory](https://download.proxmox.com/iso/) publishes `SHA256SUMS` and ISO signatures. This implementation uses the HTTPS checksum index; it does not verify the index's OpenPGP signature.
- [Debian current amd64 netinst directory](https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/) and [Ubuntu Desktop 26.04 LTS directory](https://releases.ubuntu.com/26.04/) publish `SHA256SUMS`. The descriptors select the current Debian netinst and latest 26.04 point release desktop ISO. Ubuntu is pinned to the 26.04 LTS series; a new Ubuntu series needs a descriptor update.
- [Proxmox Backup Server](https://download.proxmox.com/iso/) uses the same official checksum index as Proxmox VE.
- [Rescuezilla official releases](https://github.com/rescuezilla/rescuezilla/releases) publish multiple ISO variants and GitHub asset SHA-256 digests. The descriptor selects the 64-bit Resolute variant explicitly.
- [Hiren's BootCD PE official download](https://www.hirensbootcd.org/download/) publishes the x64 release version, ISO size, and SHA-256. The official ISO link redirects to HTTPS supporter mirrors. The toolkit checks the publisher hash and size after download; a full 3.06 GB transfer has not been run in tests.
- [Microsoft Windows 11](https://www.microsoft.com/en-us/software-download/windows11) and [Windows 10](https://www.microsoft.com/en-us/software-download/windows10ISO) publish current release names and SHA-256 checksums. The provider reads these without downloading an ISO. When `download` runs, it registers a session with Microsoft's download protection services and requests a temporary official ISO link. This flow produced both live links on macOS, and both returned HTTP 200 to `HEAD` requests. Later requests from the same environment were rejected, including three fresh sessions, so unattended downloads are not yet reliable. A complete multi-gigabyte transfer has not been run. If link generation fails, the CLI points to the official page. Temporary links are never locked.
- [SuperISOUpdater](https://github.com/JoshuaVandaele/SuperISOUpdater) covers many ISO sources and is GPL-2.0-or-later. [Fido](https://github.com/pbatard/Fido) automates Microsoft links and is GPL-3.0-or-later. [multi-boot-usb](https://github.com/asudbring/multi-boot-usb) organizes USB content without a declared GitHub license. [ventoy-multiboot-toolkit](https://github.com/rngauf/ventoy-multiboot-toolkit) is MIT licensed. These were reviewed for approach; no code or runtime dependency was copied.

## Planning, building, and synchronizing

### Ventoy configuration

`drive/ventoy/ventoy.json` is the editable base. `plan`, `build`, and `sync` merge menu metadata for the images selected by `--profile` into the output copy. They do not rewrite the source file. `validate` checks descriptor references and the base configuration. The generated JSON is tracked like other deployed files, so a manual change on the target is reported as a sync conflict.

The base enables TreeView, searches only `/ISO`, filters macOS AppleDouble files, and enables Ventoy's secondary boot menu. It explicitly disables the Windows 11 requirement and network-account bypass switches, and sets no boot timeout. The GUI theme settings live in the base file. For a personal GRUB theme, place its files under `drive/ventoy/` and add a `theme.file` path to the base config. See [Ventoy's theme plugin](https://www.ventoy.net/en/plugin_theme.html).

Each descriptor's optional `ventoy` object may set `alias`, `class`, and `tip`. The generator adds [Menu Alias](https://www.ventoy.net/en/plugin_menualias.html), [Menu Class](https://www.ventoy.net/en/plugin_menuclass.html), and [Menu Tip](https://www.ventoy.net/en/plugin_menutip.html) entries only for selected images. Manual entries in these sections remain first; duplicate image paths or class keys fail validation. Ventoy matches class keys against image filenames as substrings, so use distinctive filenames if adding more images.

Windows unattended installation is opt-in. Place your tested answer file under `drive/ventoy/script/`, then add `"autoInstall": "/ventoy/script/my-windows.xml"` to that image's `ventoy` object. The generator produces Ventoy's `auto_install` entry. Likewise, place a driver archive under `drive/ventoy/injection/` and add `"injection": "/ventoy/injection/my-drivers.zip"` to produce an `injection` entry. Both referenced files must exist under `drive/ventoy/`; the toolkit validates their paths but does not validate answer-file behavior, driver compatibility, or disk partition instructions. Ventoy supports ZIP and 7z for Windows injection; Linux additionally supports tar.gz, tar.bz2, tar.xz, and tar.lzma. The shipped Windows descriptors enable neither option. Read [Ventoy's auto installation](https://www.ventoy.net/en/plugin_autoinstall.html) and [injection](https://www.ventoy.net/en/plugin_injection.html) documentation before using them.

`plan [--profile essential|standard|full] [--cache PATH]` lists selected artifacts, versions, known or estimated sizes, and verified cache availability. Without a profile, all descriptors are selected. A descriptor belongs to a profile only when it lists that profile. Ordinary files under `drive/`, including the PowerShell downloader and its public JSON files, are always included. The plan reports unknown sizes. `--target PATH` also reports free filesystem space for an existing external target.

`build --output PATH` creates or updates a local output directory. `sync --target PATH` updates an existing directory that you have identified as the Ventoy data partition. Both accept `--profile`, `--cache`, and `--dry-run`. Run a dry run first to see additions, replacements, unchanged files, conflicts, and staging space. Selected ISOs require locked SHA-256 hashes and matching cached bytes. `build` and `sync` verify cache files before use. Source descriptors, local package config, and `downloads/` folders are not copied. An ignored ISO placed under `drive/` does not override its descriptor's cached artifact.

The target may not be the repository root, source `drive/`, filesystem root, or cache. Existing unmanaged files at desired paths are preserved unless their hashes already match the desired files. Files modified since the last successful sync cause conflicts. Replacements are copied to a temporary sibling, verified, then renamed over the old file. The command checks free space for these staged copies; it never removes an old image to make room. No command formats, partitions, or installs Ventoy. `sync` cannot prove that a chosen directory belongs to a Ventoy partition, so verify `--target` yourself.

After a successful build or sync, `.toolkit/installed.json` records installed paths, checksums, versions, the selected profile, and sync time. Prior records outside the selected profile remain because files are not deleted automatically. `verify --target PATH` hashes every recorded file and reports missing or changed files. A changed lock file does not change an existing drive until it is synced.

## Limits

The toolkit supports macOS, Windows, and Linux with Node.js 22+. Checks use network metadata and can fail when an official source is unavailable or its format changes. Large binaries and physical USB writes are never part of the test suite. The PowerShell downloader in `drive/Tools/Scripts/` remains independent and retains its existing invocation and config format.
