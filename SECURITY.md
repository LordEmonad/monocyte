# Security policy

Monocyte is experimental, unaudited simulation software. It uses read-only RPC access. Never enter private keys, seed phrases or wallet credentials. Keep the local server bound to loopback.

## Reporting a concern

Please report suspected security issues to the maintainers privately. If the repository offers **Security → Report a vulnerability**, use that channel. Otherwise contact the Emonad Foundation privately through [@emonadmeme](https://x.com/emonadmeme) to arrange a confidential exchange. Avoid posting sensitive details in public issues.

Include the affected commit or binary hash, platform, expected and observed behavior, and the smallest safe reproducer you can share. Remove credentials, private URLs and personal data from logs or screenshots.

## Areas of interest

- Incorrect transaction replay, state rollback, storage accounting or historical revision selection.
- Differences between the serial and parallel execution results.
- Unexpected network, process or filesystem access in the CLI or dashboard.
- Violations of the capability boundary in the engine or Wasm module.
- Sensitive data in shared links, saved reports or error messages.

Bloodwork highlights code patterns for review. A high score cannot establish security. Arrange independent review before deploying a contract.
