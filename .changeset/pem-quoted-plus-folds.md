---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 304): an EC private key with explicit curve parameters, folded under 40 columns and written as a quoted string concatenation or with a trailing ` +` continuation, was declined and never reported. A quoted body line that starts with `//` lost those characters when the comment-leader peel ran, and a trailing ` +` after the last body line was read as a leftover base64 `+`, so the joined body no longer decoded as a complete key. Quoted `//` lines are kept as base64, and a ` +` that is concatenation syntax is left out of the body.
