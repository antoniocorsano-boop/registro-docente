#!/usr/bin/env bash
# Verify the exact production-candidate suffix. Callers separately enforce
# repository, PR, ref, base and event authorization.
set -euo pipefail
r1=891a2e2e47b8c86ee0829d18462aac1b6f740ad8
mobile=96b9f79055a50f8309ead2e985c2550e49118294
diagnostics=4b6e24c14e163b172a8bd798a5ffc9a15f00d2ca
check_delta() {
  local parent="$1" child="$2" actual expected
  shift 2
  test "$(git rev-list --parents -n 1 "$child")" = "$child $parent"
  actual=$(git diff --name-only --no-renames "$parent" "$child" | LC_ALL=C sort)
  expected=$(printf '%s\n' "$@" | LC_ALL=C sort)
  test "$actual" = "$expected"
}
test "$CANDIDATE_SHA" = "$(git rev-parse HEAD)"
check_delta "$r1" "$mobile" \
  mobile/android-probe/native-inventory.init.gradle \
  mobile/android-probe/test_native_inventory.py \
  mobile/android-probe/verify-native-inventory.py
check_delta "$mobile" "$diagnostics" \
  scripts/diagnostics/ap02-native-device-v7.mjs \
  scripts/diagnostics/native-lab-runtime.mjs \
  scripts/diagnostics/native-lab-runtime.test.mjs
r3=8d8de5a6a09350a057cf1061909d264fc01b5a8e
check_delta "$diagnostics" "$r3" \
  .github/workflows/qa-appium-replacement-pilot.yml \
  .github/workflows/val01-native-evidence.yml \
  scripts/diagnostics/android-r3-admission.sh \
  scripts/diagnostics/appium-pilot/contract.test.mjs \
  scripts/diagnostics/val01-native-evidence.mjs
r3a=5e725e2d9241e03f3e04fb4372dda617bc4a2606
check_delta "$r3" "$r3a" \
  .github/workflows/val01-native-evidence.yml \
  scripts/diagnostics/android-r3-admission.sh \
  scripts/diagnostics/appium-pilot/contract.test.mjs \
  scripts/diagnostics/val01-native-evidence.mjs
if test "$CANDIDATE_SHA" != "$r3a"; then
  test "${1:-}" = --allow-r4a
  r4a=b142cc03a8d6b90ee93ec93045e7455ce34639d8
  r4a_head="$CANDIDATE_SHA"
  if test "$CANDIDATE_SHA" != "$r4a" && git merge-base --is-ancestor "$r4a" "$CANDIDATE_SHA"; then
    r4a_head="$r4a"
    gov=1b83f6364985b89cdbd89b73e6c382bd6300f655
    gov_head="$CANDIDATE_SHA"
    if test "$CANDIDATE_SHA" != "$gov" && git merge-base --is-ancestor "$gov" "$CANDIDATE_SHA"; then
      gov_head="$gov"
      build01=c05702fdbd85f3c8bc89dfedfb43df8aee3a85ec
      build01_head="$CANDIDATE_SHA"
      if test "$CANDIDATE_SHA" != "$build01" && git merge-base --is-ancestor "$build01" "$CANDIDATE_SHA"; then
        build01_head="$build01"
        build01a=2e53609d1e627d008e745f043b4e8909b8ed02c3
        build01a_head="$CANDIDATE_SHA"
        if test "$CANDIDATE_SHA" != "$build01a" && git merge-base --is-ancestor "$build01a" "$CANDIDATE_SHA"; then
          build01a_head="$build01a"
          frozen=5aea3c6e9deeb9b32fd8d3cff05ea613658af052
          browser_fix=4b5215b488d5d9eaff4e8948cb550bc65718bd6c
          browser_fix_head="$CANDIDATE_SHA"
          if test "$CANDIDATE_SHA" != "$browser_fix" &&
             git merge-base --is-ancestor "$browser_fix" "$CANDIDATE_SHA"; then
            obs06_paths=(
              qualification/invariants.v1.json
              src/security/ap01AtomicBootstrap.test.ts
              src/security/backupRestore.test.ts
              src/security/cdc02CouncilSnapshotsBackup.test.ts
              src/security/existingSessionVaultStore.ts
              src/security/legacyMigration.test.ts
              src/security/lib01IntegratedContract.test.ts
              src/security/persist01FinalIntegrity.test.ts
              src/security/persist01hStorageContract.test.ts
              src/security/planningPersistence.test.ts
              src/security/secureAppStorage.test.ts
              src/security/secureVault.test.ts
              src/security/secureVault.ts
              src/security/val01AssessmentEvidenceMutation.test.ts
              src/security/vaultStore.ts
              tests/browser/beta-close-cr06.spec.cjs
              tests/browser/fixtures/beta-close-cr06.fixture.mjs
            )
            obs06_digest=$(git ls-tree -r "$CANDIDATE_SHA" -- "${obs06_paths[@]}" | sha256sum)
            if test "${obs06_digest%% *}" = 57f1322e5746e1c75fae4792323b7acf5c9a86089e6e151d0363a9a57c33ca38; then
              # Keep the qualified OBS-06 payload and its exact parent contract.
              check_delta "$browser_fix" "$CANDIDATE_SHA" \
                scripts/diagnostics/android-r3-admission.sh "${obs06_paths[@]}"
            else
              # OBS-10 must extend the exact published OBS-06 commit.
              obs06=4a772f2f033b7ac3e7dba911259b054620642b1d
              check_delta "$browser_fix" "$obs06" \
                scripts/diagnostics/android-r3-admission.sh "${obs06_paths[@]}"
              test "$(git rev-parse "$obs06^{tree}")" = e1ed31dc51aa59b7fb92d02a04689f848b475b7d
              obs10_paths=(
                "${obs06_paths[@]}"
                src/components/SecureRegistroRoot.tsx
                src/components/VaultGate.tsx
                src/security/protectedBootstrap.ts
                src/security/secureAppStorage.ts
              )
              # OBS-14/AP-01 qualification-only suffix. The exact published
              # OBS-10 tree remains the mandatory predecessor; no runtime or
              # workflow modification is permitted in this suffix.
              obs10=0c502802ef5e207f0130d00153736abbee772343
              obs15=e0fde8e2a5f0ccc15f38c7091471e17106bef50d
              obs24=80b9a4ceccf383b592b8be5966dcfda441c28563
              # OBS-39 changes only the deterministic historical browser test
              # and this admission verifier, after the exact OBS-36 tree.
              obs36=669f428a403db5f8cee6edf8ea1802be4cd7178f
              obs39=8c28e74d7c2fbbcf1f156e0fe985af5cdc843f2c
              obs44=d3cadb5088673a36ceed0c399b19f8887e944689
              obs50=3a00415af0c703b5d22a8ae4beb36ae987a4d873
              # OBS-54 is a qualification-only direct successor of exact OBS-52.
              obs52=021d52c5e93dfdf59c46c4a8195f934fb097b74b
              # OBS-65 admits only the exact OBS-64 correction and its
              # direct verifier-only successor. Governance separately pins
              # the resulting full candidate and verifier blob.
              obs54=ceee221a74e22e2030a46b467e172d8b26454bf3
              obs64=43fa056d3b6a3351dd71e08ed134f7fb55ec2b39
              obs54_head="$CANDIDATE_SHA"
              if test "$CANDIDATE_SHA" != "$obs54" && git merge-base --is-ancestor "$obs54" "$CANDIDATE_SHA"; then
                test "$(git rev-parse "$obs54^{tree}")" = 1f02eb588d952b61ca46bd3baa563f6385ba0b72
                test "$(git rev-parse "$obs64^{tree}")" = a03098bf534a8b4d649c602be6f59cfb63360068
                check_delta "$obs54" "$obs64" \
                  docs/memory/LESSONS_LEARNED.md \
                  qualification/invariants.v1.json \
                  src/App.tsx \
                  src/components/LibraryView.tsx \
                  src/security/cryptoPrimitives.ts \
                  src/security/embeddingSession.ts \
                  src/security/obs64CryptoBufferLifetime.test.ts \
                  src/security/obs64SemanticConnection.test.ts \
                  src/semanticMemory/connectionFence.ts \
                  src/semanticMemory/sync.ts \
                  tests/browser/lsm-01c-consumer.spec.cjs
                # RD-SCA-36 diagnostic: preserve the entire OBS-65 chain and
                # recognize only the exact, already reviewed RD-SCA-32/35
                # source tree and its exact two-file proposal successor. This is
                # a technical admission check, not a trust or release grant.
                obs65_head="$CANDIDATE_SHA"
                rdsca35=29cda0d6503c730f2565ebf18dd2fdbe52d37515
                if test "$CANDIDATE_SHA" != "$rdsca35" &&
                   git merge-base --is-ancestor "$rdsca35" "$CANDIDATE_SHA"; then
                  obs65=4301ac522606600ef060490fdcd4f21e982941b7
                  rdsca32=b70349c4a3e24371fe23bb28e0f93e4612811a35
                  test "$(git rev-parse "$obs65^{tree}")" = 23758dec43afcfbb36adc24c32f4b456f58d00b9
                  test "$(git rev-list --parents -n 1 "$rdsca32")" = "$rdsca32 $obs65"
                  test "$(git rev-parse "$rdsca32^{tree}")" = b8df6649dc132d8373722d088454baa65b2110c8
                  test "$(git rev-list --parents -n 1 "$rdsca35")" = "$rdsca35 $rdsca32"
                  test "$(git rev-parse "$rdsca35^{tree}")" = b8df6649dc132d8373722d088454baa65b2110c8
                  # PROPOSAL ONLY: adopt this exact two-file delta only after
                  # explicit admission of the three additional metadata pins.
                  # The independent governance policy must pin this verifier.
                  # RD-SCA-38: exact parser-only successor of RD-SCA-37.
                  # Preserve its authorized metadata, parent and full tree.
                  rdsca37=ea1bccf0ae1d3cbd8d1ccac458bc48e315b45d0e
                  rdsca37_head="$CANDIDATE_SHA"
                  if test "$CANDIDATE_SHA" != "$rdsca37" &&
                     git merge-base --is-ancestor "$rdsca37" "$CANDIDATE_SHA"; then
                    test "$(git rev-parse "$rdsca37^{tree}")" = fbdd24864295dc9c819f349c03188c8c4fdc3941
                    # RD-SCA-43: technical event recovery only. Freeze the exact
                    # published RD-SCA-39 tree and admit at most one direct
                    # verifier-only successor. Independent governance must pin
                    # the successor SHA and verifier blob before admission.
                    rdsca39=2fb2fe5864a736edf5a6d5fe424e80b69e439fc9
                    rdsca39_head="$CANDIDATE_SHA"
                    if test "$CANDIDATE_SHA" != "$rdsca39" &&
                       git merge-base --is-ancestor "$rdsca39" "$CANDIDATE_SHA"; then
                      test "$(git rev-parse "$rdsca39^{tree}")" = b606c6fa93ff18caacf154f0a5606a4d20be5d0d
                      check_delta "$rdsca39" "$CANDIDATE_SHA" scripts/diagnostics/android-r3-admission.sh
                      test "$(git ls-tree "$CANDIDATE_SHA" -- scripts/diagnostics/android-r3-admission.sh | cut -d ' ' -f 1)" = 100644
                      rdsca39_head="$rdsca39"
                    fi
                    check_delta "$rdsca37" "$rdsca39_head" \
                      scripts/diagnostics/android-r3-admission.sh \
                      mobile/android-probe/verify-lint-inventory.py \
                      mobile/android-probe/test_lint_inventory.py
                    rdsca38_delta=$(git ls-tree "$rdsca39_head" -- mobile/android-probe/verify-lint-inventory.py mobile/android-probe/test_lint_inventory.py | sha256sum)
                    test "${rdsca38_delta%% *}" = 57202c8d715e20d7da5e4484b416c78d9c501c7629ddcfbb194c351688a9dbf4
                    rdsca37_head="$rdsca37"
                  fi
                  check_delta "$rdsca35" "$rdsca37_head" \
                    scripts/diagnostics/android-r3-admission.sh \
                    mobile/android-probe/verification-metadata.xml
                  test "$(git ls-tree "$rdsca37_head" -- mobile/android-probe/verification-metadata.xml | cut -d ' ' -f 1)" = 100644
                  rdsca_metadata=$(git show "$rdsca37_head:mobile/android-probe/verification-metadata.xml" | sha256sum)
                  test "${rdsca_metadata%% *}" = 54a120f07ddab6b6f40c480e002634e3aff053d804e2833982e534418e6aeb18
                  obs65_head="$obs65"
                fi
                check_delta "$obs64" "$obs65_head" scripts/diagnostics/android-r3-admission.sh
                test "$(git ls-tree "$obs65_head" -- scripts/diagnostics/android-r3-admission.sh | cut -d ' ' -f 1)" = 100644
                test "$(git ls-tree "$CANDIDATE_SHA" -- scripts/diagnostics/android-r3-admission.sh | cut -d ' ' -f 1)" = 100644
                obs54_head="$obs54"
              fi
              obs52_head="$obs54_head"
              if test "$obs54_head" != "$obs52" && git merge-base --is-ancestor "$obs52" "$obs54_head"; then
                test "$(git rev-parse "$obs52^{tree}")" = b84199f5a9e55631fb90a6c0acde5831972fc838
                check_delta "$obs52" "$obs54_head" scripts/diagnostics/android-r3-admission.sh tests/browser/r1-tec-bfcache.spec.cjs
                obs54_digest=$(git ls-tree -r "$obs54_head" -- tests/browser/r1-tec-bfcache.spec.cjs | sha256sum)
                test "${obs54_digest%% *}" = bd66ca74f090a7280a6aeabe0b321385bffa7cd51a04f2939c279145c70329cf
                # Bind the verifier's own blob in the independent governance policy.
                obs52_head="$obs52"
              fi
              obs50_head="$obs52_head"
              if test "$obs52_head" != "$obs50" && git merge-base --is-ancestor "$obs50" "$obs52_head"; then
                obs52_paths=(
                  qualification/invariants.v1.json
                  src/security/obs51SyntheticLifecycle.test.ts
                  src/security/secureVault.test.ts
                  src/security/val01MigrationSessionBoundary.test.ts
                  tests/browser/beta-close-cr06.spec.cjs
                  tests/browser/fixtures/beta-close-cr06.fixture.mjs
                  tests/browser/fixtures/obs50-transaction.fixture.mjs
                )
                test "$(git rev-parse "$obs50^{tree}")" = 1cf4427adbf350fa00e436429c673ee35c04ef89
                check_delta "$obs50" "$obs52_head" scripts/diagnostics/android-r3-admission.sh "${obs52_paths[@]}"
                obs52_digest=$(git ls-tree -r "$obs52_head" -- "${obs52_paths[@]}" | sha256sum)
                test "${obs52_digest%% *}" = 4145fce706f2f2883bc0a37e3cd75438e7a01512251658df96d78f7df5680a4b
                # Bind this verifier's own blob in the independent governance policy.
                obs50_head="$obs50"
              fi
              obs44_head="$obs50_head"
              if test "$obs50_head" != "$obs44" && git merge-base --is-ancestor "$obs44" "$obs50_head"; then
                obs50_paths=(
                  qualification/invariants.v1.json
                  src/security/planningPersistence.test.ts
                  src/security/secureAppStorage.test.ts
                  src/security/syntheticVaultLifecycle.test-helper.ts
                  src/security/val01AssessmentEvidenceMutation.test.ts
                  src/security/vaultStore.ts
                  tests/browser/beta-close-cr06.spec.cjs
                  tests/browser/fixtures/beta-close-cr06.fixture.mjs
                  tests/browser/fixtures/obs49-auth.fixture.mjs
                  tests/browser/fixtures/obs49-read.fixture.mjs
                  tests/browser/fixtures/obs50-transaction.fixture.mjs
                )
                test "$(git rev-parse "$obs44^{tree}")" = 43e18d0b8282565e454764acaab8a8edf9822ea6
                check_delta "$obs44" "$obs50_head" scripts/diagnostics/android-r3-admission.sh "${obs50_paths[@]}"
                obs50_digest=$(git ls-tree -r "$obs50_head" -- "${obs50_paths[@]}" | sha256sum)
                test "${obs50_digest%% *}" = 870dc7ac929233ad9baf9627d1577d6332585590fd8da27042ebe30d376534c1
                # The independent governance verifier must bind this script's own blob.
                obs44_head="$obs44"
              fi
              obs39_head="$obs44_head"
              if test "$obs44_head" != "$obs39" && git merge-base --is-ancestor "$obs39" "$obs44_head"; then
                obs44_paths=(
                  qualification/invariants.v1.json
                  scripts/diagnostics/native-lab-readiness.mjs
                  scripts/diagnostics/native-lab-runtime.test.mjs
                  src/components/SecureRegistroRoot.tsx
                  src/components/VaultGate.tsx
                  src/security/existingSessionVaultStore.ts
                  src/security/gateActionDiagnostic.ts
                  src/security/secureVault.test.ts
                  src/security/secureVault.ts
                  src/security/vaultGate.test.ts
                  src/security/vaultStore.ts
                  src/security/versionFencedVaultStore.ts
                  tests/browser/ap01-initial-reservation.spec.cjs
                  tests/browser/beta-close-cr06.spec.cjs
                  tests/browser/fixtures/beta-close-cr06.fixture.mjs
                )
                test "$(git rev-parse "$obs39^{tree}")" = 8fd86d23477fd805466f29a3fef7d685513e1503
                check_delta "$obs39" "$obs44_head" scripts/diagnostics/android-r3-admission.sh "${obs44_paths[@]}"
                obs44_digest=$(git ls-tree -r "$obs44_head" -- "${obs44_paths[@]}" | sha256sum)
                test "${obs44_digest%% *}" = e6d0b0a0e667b71606c03492f9603578bb3b375d8583029b5653f50682e9d939
                # The independent governance verifier must bind this script's own blob.
                obs39_head="$obs39"
              fi
              obs36_head="$obs39_head"
              if test "$obs39_head" != "$obs36" && git merge-base --is-ancestor "$obs36" "$obs39_head"; then
                test "$(git rev-parse "$obs36^{tree}")" = 99b40097311ff3dbcee4d6b86fae784a83dd569d
                check_delta "$obs36" "$obs39_head" \
                  scripts/diagnostics/android-r3-admission.sh tests/browser/ux-trust-01-qualification.spec.cjs
                test "$(git ls-tree "$obs39_head" -- tests/browser/ux-trust-01-qualification.spec.cjs)" = \
                  "$(printf '100644 blob %s\t%s' '2b00542e3101a368224385ea580fdcfa78862409' tests/browser/ux-trust-01-qualification.spec.cjs)"
                obs36_head="$obs36"
              fi
              obs24_head="$obs36_head"
              if test "$obs36_head" != "$obs24" && git merge-base --is-ancestor "$obs24" "$obs36_head"; then
                obs36_paths=(
                  qualification/invariants.v1.json
                  src/security/existingSessionVaultStore.ts
                  tests/browser/fixtures/val01-s6d-db2.fixture.ts
                  tests/browser/val01-s6d-db2-persistence.spec.cjs
                )
                test "$(git rev-parse "$obs24^{tree}")" = 601288b5380665bd3d34a6b63e393581c894e974
                check_delta "$obs24" "$obs36_head" scripts/diagnostics/android-r3-admission.sh "${obs36_paths[@]}"
                obs36_digest=$(git ls-tree -r "$obs36_head" -- "${obs36_paths[@]}" | sha256sum)
                test "${obs36_digest%% *}" = 251b45984eb671508683ea8345b1dbcf001c00c696dabf3d31d72d8842f46252
                obs24_head="$obs24"
              fi
              obs15_head="$obs24_head"
              if test "$obs24_head" != "$obs15" && git merge-base --is-ancestor "$obs15" "$obs24_head"; then
                obs24_paths=(
                  qualification/invariants.v1.json
                  src/security/legacyMigration.test.ts
                  src/security/secureVault.test.ts
                  src/security/secureVault.ts
                  tests/browser/beta-close-cr06.spec.cjs
                  tests/browser/fixtures/beta-close-cr06.fixture.mjs
                )
                test "$(git rev-parse "$obs15^{tree}")" = b2948cf6e1601b1bf9dda1c0f8ffccb1fdaff8a3
                check_delta "$obs15" "$obs24_head" scripts/diagnostics/android-r3-admission.sh "${obs24_paths[@]}"
                obs24_digest=$(git ls-tree -r "$obs24_head" -- "${obs24_paths[@]}" | sha256sum)
                test "${obs24_digest%% *}" = 9a728c6881061b19e152e73640f0b501df9622db684cef0fd5ed7bb5c2f6c4c8
                obs15_head="$obs15"
              fi
              obs10_head="$obs15_head"
              if test "$obs15_head" != "$obs10" &&
                 git merge-base --is-ancestor "$obs10" "$obs15_head"; then
                check_delta "$obs10" "$obs15_head" \
                  scripts/diagnostics/android-r3-admission.sh \
                  tests/browser/ap01-initial-reservation.spec.cjs
                test "$(git rev-parse "$obs10^{tree}")" = f5733e891e66c52b9860476242a87b0a74c02006
                test "$(git ls-tree "$obs15_head" -- tests/browser/ap01-initial-reservation.spec.cjs)" = \
                  "$(printf '100644 blob %s\t%s' '53df7bd8a58f7dffb47f376a1c39ae19c5c8b240' tests/browser/ap01-initial-reservation.spec.cjs)"
                # The admission script's own blob remains subject to the
                # independent governance verifier, as in previous suffixes.
                obs10_head="$obs10"
              fi
              check_delta "$obs06" "$obs10_head" \
                scripts/diagnostics/android-r3-admission.sh \
                src/components/SecureRegistroRoot.tsx \
                src/components/VaultGate.tsx \
                src/security/existingSessionVaultStore.ts \
                src/security/protectedBootstrap.ts \
                src/security/secureAppStorage.ts \
                src/security/secureVault.ts \
                src/security/vaultStore.ts
              obs10_digest=$(git ls-tree -r "$obs10_head" -- "${obs10_paths[@]}" | sha256sum)
              test "${obs10_digest%% *}" = 5afc71e5f29ddbe1088587096adc9d1bacdce2e4ff9a8143bbf0280969700f2b
            fi
            test "$(git ls-tree "$CANDIDATE_SHA" -- scripts/diagnostics/android-r3-admission.sh | cut -d ' ' -f 1)" = 100644
            browser_fix_head="$browser_fix"
          fi
          if test "$browser_fix_head" != "$frozen"; then
            check_delta "$frozen" "$browser_fix_head" \
              .github/workflows/browser-qualification.yml \
              scripts/diagnostics/android-r3-admission.sh
            test "$(git ls-tree "$browser_fix_head" -- .github/workflows/browser-qualification.yml)" = \
              "$(printf '100644 blob %s\t%s' 'ad3d06e7bb3527ea79b4bea90fd0f5cf6579cb84' .github/workflows/browser-qualification.yml)"
            test "$(git ls-tree "$browser_fix_head" -- scripts/diagnostics/android-r3-admission.sh | cut -d ' ' -f 1)" = 100644
          fi
          # Historical admission below remains bound to the frozen predecessor.
          local_paths=(
            .github/workflows/ap02-f2-native-device.yml
            .github/workflows/browser-qualification.yml
            .github/workflows/header01-copilot-drawer-isolated-qualification.yml
            .github/workflows/nav-mobile-disclosure-back-isolated-qualification.yml
            .github/workflows/qa-appium-replacement-pilot.yml
            docs/superpowers/plans/2026-11-28-beta-close-01-consolidamento.md
            mobile/android-probe/probe-npm.sh
            mobile/android-probe/test_native_inventory.py
            mobile/android-probe/verify-build-inventory.py
            qualification/invariants.v1.json
            scripts/diagnostics/ap02-native-device-v7.mjs
            scripts/diagnostics/appium-pilot/contract.test.mjs
            scripts/diagnostics/appium-pilot/native-picker.mjs
            scripts/diagnostics/appium-pilot/pilot.py
            scripts/diagnostics/appium-pilot/q3-evidence.mjs
            scripts/diagnostics/appium-pilot/run.sh
            scripts/diagnostics/appium-pilot/test_native_contracts.py
            scripts/diagnostics/native-lab-runtime.mjs
            scripts/diagnostics/native-lab-runtime.test.mjs
            scripts/diagnostics/native-lab-transitions.mjs
            scripts/diagnostics/native-process-probe.mjs
            scripts/diagnostics/native-process-probe.test.mjs
            scripts/diagnostics/native-saf-lifecycle-probe.mjs
            scripts/diagnostics/native-saf-lifecycle-probe.test.mjs
            scripts/diagnostics/val01-native-evidence.mjs
            src/security/ap02LegacyBackupBoundary.test.ts
            src/security/ap02V7OperationalBackup.test.ts
            src/security/protectedBootstrap.test.ts
            src/security/protectedBootstrap.ts
            src/security/secureVault.ts
            src/security/vaultStore.ts
            tests/browser/beta-close-cr06.spec.cjs
            tests/browser/fixtures/beta-close-cr06.fixture.mjs
          )
          check_delta "$build01a" "$frozen" scripts/diagnostics/android-r3-admission.sh "${local_paths[@]}"
          # Bind the exact blob and mode of each other changed file.
          # This script's own blob is verified by the independent governance verifier.
          delta_digest=$(git ls-tree -r "$frozen" -- "${local_paths[@]}" | sha256sum)
          test "${delta_digest%% *}" = 3c9c5bd7da1fe1f3b5cf94ec61fb5c05be1d2bd896d47d16dd4248a6ebd95823
          test "$(git ls-tree "$frozen" -- scripts/diagnostics/android-r3-admission.sh | cut -d ' ' -f 1)" = 100644
        fi
        check_delta "$build01" "$build01a_head" \
          mobile/android-probe/verification-metadata.xml \
          scripts/diagnostics/android-r3-admission.sh
        test "$(git ls-tree "$build01a_head" -- mobile/android-probe/verification-metadata.xml)" = \
          "$(printf '100644 blob %s\t%s' '171aff841a11b8307f5ef1ccdece58a47615cda4' mobile/android-probe/verification-metadata.xml)"
      fi
      check_delta "$gov" "$build01_head" \
        .github/workflows/ap02-f2-native-device.yml \
        .github/workflows/mobile-01-android-probe.yml \
        .github/workflows/qa-appium-replacement-pilot.yml \
        .github/workflows/val01-native-evidence.yml \
        mobile/android-probe/.gitignore \
        mobile/android-probe/build-contract.py \
        mobile/android-probe/build-inventory.init.gradle \
        mobile/android-probe/gradle-8.14.8/.gitattributes \
        mobile/android-probe/gradle-8.14.8/gradle-wrapper.jar \
        mobile/android-probe/gradle-8.14.8/gradlew \
        mobile/android-probe/gradle-8.14.8/gradlew.bat \
        mobile/android-probe/package-lock.json \
        mobile/android-probe/probe-npm.sh \
        mobile/android-probe/test_native_inventory.py \
        mobile/android-probe/verification-metadata.xml \
        mobile/android-probe/verify-build-inventory.py \
        scripts/diagnostics/android-r3-admission.sh \
        scripts/diagnostics/appium-pilot/contract.test.mjs
    fi
    check_delta "$r4a" "$gov_head" \
      .github/workflows/behavior-integrity-qualification.yml \
      .github/workflows/mobile-density-02-qualification.yml \
      .github/workflows/nav-context-01-isolated-qualification.yml \
      scripts/diagnostics/android-r3-admission.sh
    # Tree entries from the qualified PR #393 head (929594d).
    expected=$(cat <<'EOF'
100644 blob d0205c714ef623348cf398c411f81d0f5c387461	.github/workflows/behavior-integrity-qualification.yml
100644 blob 8443ac7dcd15e2703812051cfe34bcbcf4e74ce6	.github/workflows/mobile-density-02-qualification.yml
100644 blob eb366d463f3ab62bf1ad81c80820ab6680d5e1a0	.github/workflows/nav-context-01-isolated-qualification.yml
EOF
)
    actual=$(git ls-tree "$gov_head" -- \
      .github/workflows/behavior-integrity-qualification.yml \
      .github/workflows/mobile-density-02-qualification.yml \
      .github/workflows/nav-context-01-isolated-qualification.yml)
    test "$actual" = "$expected"
  fi
  check_delta "$r3a" "$r4a_head" \
    .github/workflows/ap02-f2-native-device.yml \
    .github/workflows/qa-appium-replacement-pilot.yml \
    qualification/invariants.v1.json \
    scripts/diagnostics/android-r3-admission.sh \
    scripts/diagnostics/ap02-native-device-v7.mjs \
    scripts/diagnostics/native-lab-readiness.mjs \
    scripts/diagnostics/native-lab-runtime.test.mjs \
    src/components/SecureRegistroRoot.tsx \
    src/components/VaultGate.tsx \
    src/security/gateActionDiagnostic.ts
fi
