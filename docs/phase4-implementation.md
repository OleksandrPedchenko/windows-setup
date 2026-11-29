# Phase 4 implementation plan

1. Extend descriptor validation for opt-in answer files and injection archives. Add failing tests for malformed references.
2. Add a Ventoy config generator that merges selected descriptor metadata with a validated base file. Test profile filtering, manual entry preservation, collisions, and missing references.
3. Stage the generated JSON as a virtual file in build and sync, while keeping checksum and conflict protections. Test profile changes and source preservation.
4. Add the base configuration, GUI theme settings, and useful menu metadata. Document opt-in Windows automation and run the full suite and CLI validation.
