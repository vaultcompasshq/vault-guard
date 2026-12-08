---
"@vaultcompass/vault-guard": minor
"@vaultcompass/vault-guard-core": minor
"@vaultcompass/vault-guard-mcp": minor
"@vaultcompass/vault-guard-telemetry": minor
---

Security: a marker-only baseline entry's `file_digest` (two built-in rules and every `extra_patterns` rule) is now `vg-fd-v2`, a scrypt digest of the file's bytes salted with a fixed public tag and the path, where 1.14.0 and earlier wrote the plain SHA-256 of the file, which let a low-entropy secret in a short file be guessed at hash speed from a committed baseline. It counts against the same 10,000 derivations per run as the content keys, one per baselined file. Baselines holding the plain digest, like `vg-fp-v2` entries, still match throughout 1.15.x, with a `baseline.outdated` warning, and both old forms are dropped no earlier than 1.16.0 (this corrects the 1.14.0 notes, which said `vg-fp-v2` would stop matching in the next minor); regenerate them with `vault-guard baseline --write` once every runner is on this release, and rotate any low-entropy secret whose plain digest was public. A scoped write refuses while plain digests remain outside its path.

Fixed: the pre-commit hook (native, husky and the merged stanza) treats only exit status 1 as findings. Any status other than 0, 1 and 2 (127 when node is not on the PATH, 126, a signal) still blocks the commit, with a last line that says the scan could not run and nothing was checked, gives the status and the likely fix, and never says secrets were detected or suggests `--no-verify`. Reinstall an existing hook to get the new text. `baseline.outdated` and `baseline.invalid` name the baseline by a repository-relative path in JSON.

API: `fileDigest` stays exported from core, deprecated and unchanged (a plain SHA-256 of the bytes that vault-guard no longer writes anywhere; use the baseline writer); `fileDigestV2`, `FILE_DIGEST_TAG`, `BASELINE_FILE_DIGEST_FORMAT`, `legacyFileDigestSha256`, `ContentKeyRun.fileDigest`, `overCapFileDigests` and `capExceeded` are added, and `applyBaseline` also returns `legacyFileDigestSuppressed`.
