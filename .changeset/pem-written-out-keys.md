---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 313): a private key written out line by line is reported in the shapes 1.15.4 listed as still missed: behind a `//` comment leader with no space before the body, by `echo "..." >>` lines, as quoted folds whose last line is one character, in `/* * */` blocks and `&#10;`-joined bodies without an END footer, and an explicit EC key whose last line is a lone `+` after a line of only `/`. The new reading reports only a body that decodes to a complete private key for its label (or a legacy encrypted key behind its `Proc-Type` and `DEK-Info` lines), and it only adds a finding to a scan: every other finding keeps its rule, severity, place and fingerprints, one that overlaps the key's header included.
