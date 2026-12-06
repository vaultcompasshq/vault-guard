---
"@vaultcompass/vault-guard": minor
"@vaultcompass/vault-guard-core": minor
"@vaultcompass/vault-guard-mcp": minor
"@vaultcompass/vault-guard-telemetry": minor
---

Security: the published content fingerprint is now `vg-fp-v3`, a scrypt digest of the matched text salted with a fixed public tag, the path and the rule, so a fingerprint in SARIF, JSON or a committed baseline no longer lets a low-entropy secret be guessed at SHA-256 speed. The in-process value digest is an HMAC under a per-process random key and is never written out. Baselines holding `vg-fp-v2` entries still match for one minor release, with a `baseline.outdated` warning; regenerate them with `vault-guard baseline --write`. A scoped write refuses while v2 entries remain outside its path. Work is bounded at 10,000 scrypt derivations per run; findings past it still report and block but publish only their positional fingerprint, with a `fingerprint.cap_exceeded` warning.

API changes: `SecretMatch.valueDigest` is a per-process HMAC, not SHA-256, and is not comparable across runs. A match that loses its `MatchValue` holder (structuredClone, postMessage, a JSON round-trip) but keeps `valueDigest` makes `contentFingerprintForMatch`, `formatJson`, `formatSarif` and `applyBaseline` throw. `contentFingerprint` takes the raw matched text. The SARIF key `vault-guard/v2` becomes `vault-guard/v3`, so GitHub code scanning may reopen dismissed value-bearing alerts once. Keys already published in the v2 form stay guessable: rotate any low-entropy secret that was flagged.
