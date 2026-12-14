---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 293): a private key folded narrower than 40 columns whose base64 body happened to spell a placeholder marker (`fake`, `sample`, `example` ...) in its first or last 128 characters was declined as documentation and never reported. A body that base64-decodes to a complete, consistent private-key structure for its PEM label (PKCS8, PKCS1 `RSA`, SEC1 `EC`, `DSA`, `ENCRYPTED` PKCS8, `OPENSSH`) is now reported whatever its base64 spells. A body that is not such a structure keeps the decline, so documentation shapes stay silent; a real key with a marker written over some of its characters is now reported.
