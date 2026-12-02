# Commercial release audit — 2026-12-02

Status: **NOT CLEARED FOR COMMERCIAL DISTRIBUTION**. This is a preliminary evidence review, not a certification.

Reviewed base commit: `660c7b1e5b614145a998305aac671e9963788592`.

## Findings

CodeQL and dependency audit passed: https://github.com/kierantrestain/PACTORA/actions/runs/46774836000 and https://github.com/kierantrestain/PACTORA/actions/runs/46491365396. SBOM has 173 components; npm lock has 240 non-dev entries, not directly comparable without scope reconciliation. botid licence unrecorded in lock; sharp/libvips LGPL entries and node-forge dual licence require verification. No full CI run found at base SHA. Verify signing workflows and applicable signature assurance.

## Mandatory remaining evidence

- Release-specific dependency and asset inventory with verified licence texts and notices; reconcile shipped binaries/images with source and lockfiles.
- Full repository history secret scan, including tags, branches, workflow artifacts/logs; rotate any exposed credentials. No full-history scan was performed in this review.
- Confirm legal entity, contributor/contractor rights and any assignments, prior grants, upstream terms and customer/service agreements. Do not assert unverified ownership.
- Execute clean install, critical end-to-end journeys, security and data protection checks for the exact deployable release. A workflow success alone is not a security clearance.
- Where copyleft applies, publish/offer complete corresponding source of the exact covered release, including required build materials; test the offer from a customer account. See https://www.gnu.org/licenses/gpl-faq.html and https://www.gnu.org/licenses/agpl-3.0.en.html.
- Record actual approval and evidence before distributing or making production-readiness claims. Do not mark any unverified item as passed.

No application or deployment settings were changed by this audit.
