# Phase 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prepare a local output directory or existing Ventoy data partition safely from locked cached artifacts.

**Architecture:** A deployment module inventories selected descriptors and ordinary drive files, computes a dry-run action plan, stages verified copies, and records per-target state. The CLI exposes plan/build/sync/verify with one shared target safety policy.

**Tech Stack:** Node.js 22+, TypeScript, Node standard library.

**Spec:** [Phase 3 design](phase3-design.md).

## Global Constraints

- Never format, partition, install Ventoy, or delete unrelated files.
- Never stage an artifact without a locked SHA-256 and a matching verified cache file.
- Preserve old files and installed state until a replacement is verified.
- Preserve the PowerShell script invocation and config format.
- Test with temporary directories, not a physical USB or large ISO.

## Review Focus

- Symlinked target paths and unmanaged file collisions cannot be overwritten.
- A changed managed file is reported as a conflict.
- A failed staged copy preserves old target bytes and state.
- Profiles select only explicitly listed artifacts; ordinary files remain included.
- Insufficient free space does not remove an old image.

---

### Task 1: Inventory and plan

**Files:** `src/deploy.ts`, `tests/deploy.test.ts`, `src/cli.ts`.

- [x] Write failing tests for profile selection, ordinary file exclusions, and cache validation.
- [x] Implement selection and `plan` output using existing descriptor, lock, and cache conventions.
- [x] Verify tests pass.

### Task 2: Safe build and sync

**Files:** `src/deploy.ts`, `tests/deploy.test.ts`, `src/cli.ts`.

- [x] Write failing tests for dry-run, additions, updates, unmanaged conflicts, modified managed files, symlinks, and a staged copy failure.
- [x] Implement target validation, staging, storage checks, verified copy, and installed-state write.
- [x] Verify tests pass.

### Task 3: Installed verification and documentation

**Files:** `src/deploy.ts`, `tests/deploy.test.ts`, `src/cli.ts`, `README.md`, `docs/toolkit.md`, `docs/next-steps.md`.

- [x] Write failing tests for missing and modified installed files.
- [x] Implement `verify --target` and document all Phase 3 commands and limits.
- [x] Run all tests and read-only live metadata checks.

### Task 4: Stacked PR

- [x] Review changes and run `git diff --check`.
- [x] Open a PR from `codex/ventoy-phase3` into `codex/ventoy-phase2`.
- [x] Wait for macOS, Ubuntu, and Windows CI.
