---
"@vaultcompass/vault-guard": minor
"@vaultcompass/vault-guard-core": minor
"@vaultcompass/vault-guard-mcp": minor
"@vaultcompass/vault-guard-telemetry": minor
---

Security: the published content fingerprint is now `vg-fp-v3`, a scrypt digest of the matched text salted with a fixed public tag, the path and the rule, so a fingerprint in SARIF, JSON or a committed baseline no longer lets a low-entropy secret be guessed at SHA-256 speed. The in-process value digest is an HMAC under a per-process random key and is never written out. Baselines holding `vg-fp-v2` entries still match for one minor release, with a `baseline.outdated` warning; regenerate them with `vault-guard baseline --write`.
