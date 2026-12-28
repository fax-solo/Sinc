# Releasing the Android app (maintainers)

The `v*` tag push workflow (`.github/workflows/release-apk.yml`) builds a release APK,
verifies it is signed with the configured release keystore, publishes it as a GitHub
release with the asset `sinc-<major>.<minor>.<patch>-<code>.apk` plus its
`sinc-<major>.<minor>.<patch>-<code>.apk.sha256` checksum, and the app's update flow downloads,
verifies and installs the new APK in place over the existing app.

## One-time setup

1. Generate the release keystore and add the three secrets it prints to
   **Settings > Secrets and variables > Actions**:

   ```bash
   bash scripts/generate-release-keystore.sh
   ```

2. The keystore is PKCS12, so the store and private key share one password
   (`SINC_KEYSTORE_PASSWORD`). A separate key password is not used; setting one
   makes the build fail at signing with "Given final block not properly padded".

3. The release signing key must never change, or existing installs cannot update.
   The workflow **fails** when any of `SINC_KEYSTORE_BASE64`,
   `SINC_KEYSTORE_PASSWORD` or `SINC_KEY_ALIAS` is missing — it never falls back to a
   throwaway debug/CI key, because an APK signed with a different key cannot install
   over the existing app.

## Cutting a release

1. Bump `APP_VERSION` in `apps/mobile/src/services/updates/appUpdates.ts` to match the new
   version and commit it. The workflow fails if the tag/version input and constant disagree.
2. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The workflow computes the monotonic `versionCode` as
   `major * 10000 + minor * 100 + patch` and builds the APK in one job, without the
   signing key. A second job on a clean machine signs it as `sinc-X.Y.Z-<code>.apk`,
   checks the certificate against the known release fingerprint, writes `sha256sum` output to
   `sinc-X.Y.Z-<code>.apk.sha256`, and uploads both to the GitHub release.
4. The app checks the GitHub release feed, shows the in-app update banner/About card,
   downloads the APK with progress, verifies the published SHA-256 checksum, and opens
   Android's system installer to update in place. Because the signing key and
   `versionCode` are monotonic, the install updates over the existing app and keeps all
   app data.

## User data and backups

- In-place updates preserve profile, preferences, library, lyrics, downloads and history
  automatically (Android keeps the app's data directory and `Music/Sinc`).
- Sinc also writes an allowlisted JSON backup to `Music/Sinc` (with Android "All files
  access" on Android 11+, or the system document picker fallback). On a fresh install
  after uninstall + reinstall, the app asks for storage access with an in-app
  explanation, then automatically restores the backup and shows a brief notice.
- PIN/biometric lock credentials are intentionally excluded from backups; the lock stays
  disabled after a reinstall until the user sets it up again.
