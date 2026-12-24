---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security: on Windows, vault-guard could run a `git.exe` or `git.com` from the root of the repository it was scanning in place of git, because it started git by name with that repository as the working directory, and Windows looks there before PATH. `install-hook` went through cmd.exe, where a `git.cmd` or `git.bat` was enough. git is now found on PATH alone, never in the repository, and started by absolute path with no shell. macOS and Linux are not affected.
