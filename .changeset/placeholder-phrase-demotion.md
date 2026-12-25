---
"@vaultcompass/vault-guard": minor
"@vaultcompass/vault-guard-core": minor
"@vaultcompass/vault-guard-mcp": minor
"@vaultcompass/vault-guard-telemetry": minor
---

A value of `api-key-generic` or `secret-generic` that says in words that it is not a credential (`leave-blank-this-key-is-not-needed`, `stated-openly-not-a-credential`) is reported at `low` instead of `high`, with a `demotion` record whose reason is `placeholder-phrase` (issue 230). The finding stays in every report with the same rule id and fingerprints, and `--fail-on low` blocks on it. The phrases are a closed list, and the whole value has to be plain words: a passphrase made of ordinary words, or a phrase beside random characters, still blocks. No other rule changes and no config key controls it. `run.demoted_by_reason` gains the key `placeholder-phrase`.
