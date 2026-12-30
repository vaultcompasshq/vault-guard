---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Detection: the rules that find a key by its name (`api-key-generic`, `secret-generic`, `password-in-code`, `aws-secret-context`, `mistral`, `together-ai`, `deepseek` and `cloudflare-token`) now also read assignments that carry a type, in the common typed languages. The name, the type and the `=` have to be on one line; a quoted value may start on the next. The accepted forms are in `docs/RULES.md`. This only adds findings: one that was reported before is reported at the same place with the same match text, so its baseline entry still applies. A scan after upgrading may report typed constants that were not reported before. The placeholder and inline-ignore counts in the summary and in JSON output can be higher than before on a file with such assignments.
