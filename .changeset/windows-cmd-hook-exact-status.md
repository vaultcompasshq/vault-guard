---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 283): the Windows `pre-commit.cmd` companion let a commit through when the scanner crashed, because `if errorlevel N` is true only for N or greater and a crashed process has a negative status. The script now tests exact values, and any status other than 0, 1 and 2 blocks the commit and says the scan could not run and nothing was checked. An installed hook is not changed by upgrading: Windows users must run `vault-guard install-hook` again in each repository.
