# RD-SCA-12 — LIBRARY-REPOSITORY-SYNC-01

Review-only evidence. **SCA HOLD / NO MERGE / NO RELEASE / NO PIN ADMISSION.**
Frozen product commit `4301ac522606600ef060490fdcd4f21e982941b7`, original tree `23758dec43afcfbb36adc24c32f4b456f58d00b9`. The original product manifest is `mobile/android-probe/verification-metadata.xml` (Git blob `171aff841a11b8307f5ef1ccdece58a47615cda4`). This directory is not an active Gradle configuration. The proposal and all 132 rows in `pin-proposal.json` are not admitted. No change to product paths.

## Review order
1. `SHA256SUMS`, `source-index.json`: byte identity and documented derived records.
2. Original vs `PROPOSAL-ONLY-verification-metadata.xml`: 681 original artifact entries, 132 conditional additions, 813 total; preserve config. `audit.py` requires the original RD-SCA-04 quarantine ZIP to reproduce binary checks. Without it, review the structural function independently; do not claim binary verification. `evidence/audit-result.json` is previous local output, not independent review.
3. `evidence/observed-pin-ledger.json`, `evidence/local-signature-and-cache-evidence.json`, `evidence/google-corroboration.json`: assess 78 Google / 50 Maven / 4 historical files. Raw GnuPG UID/status records are omitted from derived evidence for public minimization; full originals retained in Library. Reference AndroidX commit and source links are in `evidence/reference-sources.json`. No assertion of global non-revocation or trusted timestamp.
4. `evidence/maven-two-source.json`, `evidence/jdom-publisher.json`, `evidence/consumer-pins.json`: four historical files. Distinguish same-upstream mirrors from independent authority; JDOM bytecode equal, metadata differs, no replacement of Maven artifact. Remote transcriptions are not signed attestations.
5. `laboratory/`, previous strict log, graph and OSV: JVM diagnostic only, historical scan, no full strict PASS, no Android build.

Review all 132 entries and classify groups PASS/FAIL/HOLD with exact reasons, particularly signer scope, expiry, revocation, timestamps and trust. No approval inferred from integrity. If raw signatures/archives or other evidence inaccessible, maintain HOLD where required. No dependency execution, change of controls, commit to product, Actions, release or merge. Full archives and binary caches remain in Library. Public repository stores minimized review materials only.

Prior mandate: https://github.com/antoniocorsano-boop/registro-docente/pull/416#issuecomment-7336666601 ; generic receipt https://github.com/antoniocorsano-boop/registro-docente/pull/416#issuecomment-7336725726 does NOT constitute this review.
