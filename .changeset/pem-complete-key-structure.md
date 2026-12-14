---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 293): a private key folded narrower than 40 columns whose base64 body happened to spell a placeholder marker (`fake`, `sample`, `example` ...) in its first or last 128 characters was declined as documentation and never reported. A body that base64-decodes to a complete, consistent private-key structure for its PEM label (PKCS8, PKCS1 `RSA`, SEC1 `EC`, `DSA`, `ENCRYPTED` PKCS8, `OPENSSH`) is no longer declined for a marker; measured on Ed25519 and RSA 2048 keys at the narrow widths, none was missed, and the tests pin the other labels. A body that is not such a structure keeps the decline, so documentation shapes stay silent; a real key with a marker written over some of its characters is now reported. Not addressed: an EC key with explicit curve parameters is missed at every width under 40, and a body folded under 14 columns without a footer is missed by design.
