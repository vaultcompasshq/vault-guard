---
"@vaultcompass/vault-guard": minor
"@vaultcompass/vault-guard-core": minor
"@vaultcompass/vault-guard-mcp": minor
"@vaultcompass/vault-guard-telemetry": minor
---

A value of `api-key-generic` or `secret-generic` that says in words that it is not a credential (`leave-blank-this-key-is-not-needed`, `stated-openly-not-a-credential`) is reported at `low` instead of `high`, with a `demotion` record whose reason is `placeholder-phrase` (issue 230). The finding stays in every report with the same rule id and fingerprints, and `--fail-on low` blocks on it. The phrases are a closed list of 21. The value may hold at most three other words beside the phrase, of at most 24 letters together, each with the shape of a word, and the assignment has to end its line with nothing after it but closing punctuation, with the lines around it passing the checks listed in `docs/RULES.md`. A value that meets all of that is lowered whatever its other words are; a passphrase with no listed phrase still blocks. No other rule changes and no config key controls it. `run.demoted_by_reason` gains the key `placeholder-phrase`.
