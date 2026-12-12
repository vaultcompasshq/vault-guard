---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Fixed, wording only, exit statuses and JSON unchanged (audit 2026-12-09, section 4): the pre-commit hook (native, husky, the merged stanza and the Windows `.cmd` companion) no longer offers `git commit --no-verify` on findings and instead names the recorded remedies (an inline `vault-guard: ignore-line`, `ignore.paths`, the baseline); hooks written by 1.15.0 are still recognised as vault-guard's. A plain `vault-guard scan` that fails no longer says a commit was blocked (`scan --staged` still does). The warning count points to `--format json`, not the nonexistent `--json`. `vault-guard fix` no longer prints `All files clean!` after a path it could not find. Documented that `summary.files` counts files with findings, not files scanned (`run.files_scanned`).
