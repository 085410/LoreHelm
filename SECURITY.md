# Security policy

The current Community Edition preview is **v0.1.0-beta.1**. Use it for
community evaluation and testing with non-sensitive data. Use an isolated
environment, keep the default loopback bindings and generate fresh credentials
with the installer. Do not treat this Beta as a certified deployment.

[Report a vulnerability privately](https://github.com/085410/LoreHelm/security/advisories/new).
Include the release, configuration, impact and a minimal reproduction.
Remove tokens, private documents and personal data before sharing.

## Dependency maintenance

Dependabot alerts and security update proposals are enabled. Maintainers review
changes for compatibility before merging. Source releases and prebuilt image
distribution are reviewed separately.

### MongoDB connection policy

[GHSA-qmhq-mh7j-xr7c / CVE-2026-126837](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c)
affects the Node.js driver from `3.3.3` up to but excluding `7.8.0`.
The lockfile includes drivers `6.20.0` and `6.22.0` with Mongoose `8.24.13`.

An attacker must control an SRV response used by a `mongodb+srv://`
connection. TLS alone does not prevent this redirection. The default Compose
URI is `mongodb://mongodb:27017/LoreHelm`, which performs no SRV lookup.
Keep the explicit `mongodb://` scheme and list trusted hosts directly for
external deployments. Do not use SRV discovery with this release. Review any
custom configuration before deployment.

A compatible driver update remains on the maintenance list. Changes to
Mongoose require separate tenant, permissions and audit hook regression tests.
