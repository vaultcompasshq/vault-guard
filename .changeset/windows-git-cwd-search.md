---
"@vaultcompass/vault-guard": minor
"@vaultcompass/vault-guard-core": minor
"@vaultcompass/vault-guard-mcp": minor
"@vaultcompass/vault-guard-telemetry": minor
---

Security: on Windows, vault-guard could run a `git.exe` or `git.com` from the root of the repository it was scanning in place of git, because it started git by name with that repository as the working directory, and Windows looks there before PATH. `install-hook` went through cmd.exe, where a `git.cmd` or `git.bat` was enough. git is now found on PATH alone, never in the repository, and started by absolute path with no shell. macOS and Linux are not affected. The core package has a new export, `execGitSync`, so this is a minor.
