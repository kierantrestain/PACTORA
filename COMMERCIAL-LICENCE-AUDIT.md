# Commercial licence audit

**Release clearance: NO.** The checks below apply to the candidate source tree. A verified commercial package and complete release-specific inventory are pending.

## Candidate and evidence

- Default branch and PR base `claude/magical-rubin-34ojfa` at [`660c7b1e5b614145a998305aac671e9963788592`](https://github.com/kierantrestain/PACTORA/tree/660c7b1e5b614145a998305aac671e9963788592).
- Compliance candidate inspected at [`f9ab006f355b4be01a9841532e3d28a2703dfd45`](https://github.com/kierantrestain/PACTORA/tree/f9ab006f355b4be01a9841532e3d28a2703dfd45), [PR #1](https://github.com/kierantrestain/PACTORA/pull/1).
- Candidate source version `1.0.0-rc.1`.
- [Earlier release audit](COMMERCIAL-RELEASE-AUDIT.md) and [product licensing policy](PRODUCT-LICENSING.md).

[Existing notices](THIRD_PARTY_NOTICES.md), [CycloneDX inventory](sbom.cdx.json) and [npm lockfile](package-lock.json). [SignuDoc 0.9.2 upstream MIT licence](https://github.com/NYLLON-SOFTWARE/SignuDoc/blob/4719e6ece6690e015304522cc1c7ebecf25a5484/LICENSE), provenance and notices for fonts and PDF.js are documented in the existing ledger.

[Installed npm licence evidence](NPM-LICENCE-EVIDENCE.md) records 239 package and version entries, including local notice hashes and packages absent from the audit installation.

## Commercial distribution permissions

| Hosted SaaS | Paid licence | Private deployment | White-label | Required notices | Overall |
| --- | --- | --- | --- | --- | --- |
| NO | NO | NO | NO | NO | NO |

Vercel must clarify the grant covering botid 1.5.13 for the intended release models, or engineering must remove it from the shipped client and server bundles. The pinned archive contains no declared licence or top-level licence text, and the listed upstream repository returned 404. The [Vercel BotID documentation](https://vercel.com/docs/botid) confirms hosted product availability but does not specify a redistribution licence for the npm archive. Engineering must reconcile the release SBOM, PDF components and fonts against the actual bundle and verify libvips notices and LGPL fulfilment for the shipped native binaries.

## Pinned npm archive evidence

Each archive below matched the lockfile integrity digest. The manifest field is recorded separately from the text actually supplied in the archive. Linux libvips entries cover only the listed glibc packages.

| Package | Version | Declared terms | Top-level licence or notice supplied |
| --- | --- | --- | --- |
| [@img/sharp-libvips-linux-arm64](https://registry.npmjs.org/@img/sharp-libvips-linux-arm64/-/sharp-libvips-linux-arm64-1.3.4.tgz) | 1.3.4 | LGPL-3.0-or-later | None found |
| [@img/sharp-libvips-linux-x64](https://registry.npmjs.org/@img/sharp-libvips-linux-x64/-/sharp-libvips-linux-x64-1.3.4.tgz) | 1.3.4 | LGPL-3.0-or-later | None found |
| [botid](https://registry.npmjs.org/botid/-/botid-1.5.13.tgz) | 1.5.13 | Undeclared | None found |
| [node-forge](https://registry.npmjs.org/node-forge/-/node-forge-1.4.3.tgz) | 1.4.3 | (BSD-3-Clause OR GPL-2.0) | LICENSE |
