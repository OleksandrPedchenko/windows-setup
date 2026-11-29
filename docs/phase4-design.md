# Phase 4 design: Ventoy integration

The repository keeps a human-edited `drive/ventoy/ventoy.json` for global controls, theme choice, and any custom plugin entries. Build and sync read it and generate a separate output file at the same Ventoy path. The source file is never rewritten. Generated menu entries include only images in the selected profile. Manual entries remain first; a conflicting image or class key is an error.

Descriptors may define `ventoy.alias`, `class`, and `tip`. `autoInstall` and `injection` are optional absolute paths on the Ventoy data partition. They must resolve to regular files under `drive/ventoy/`, so users can supply their own answer files and driver archives. The shipped Windows descriptors do not enable them because an unattended answer file can alter disks. The toolkit validates references at selection time and does not inspect answer-file semantics or boot the media.

The base config chooses TreeView, `/ISO` search, AppleDouble filtering, a secondary menu, explicit Windows bypass settings, and GUI theme settings. It omits timeout settings. Users can add their own GRUB theme file under `drive/ventoy/` and reference it in the base config. All generated entries use stable destination paths, not upstream filenames.

An alternative was editing the source JSON each time; that would make a profile build mutate Git and cause stale entries. Another was an entirely generated config; that would discard manual Ventoy settings. Merging into output keeps both boundaries clear.
