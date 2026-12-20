---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 304): a private key folded under 40 columns and written as quoted string lines, behind a `#` or `//` comment leader, or with a trailing ` +` continuation, is now reported where 1.15.3 declined it (explicit-parameter EC keys most of all). The second PEM path reads such a region again, keeping a `//` after a quote and a token of only `/` and `+` as base64, and reading a last ` +` as syntax; a header is declined only when every reading declines it, so every key 1.15.3 reports is still reported.
