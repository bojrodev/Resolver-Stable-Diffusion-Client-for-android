# Publishing Resolver

## Dev Power 7 and the Resolver 3.5.1 web patch

1. Run the Windows and phone checks in the desktop workflow. Build the optional web patch from the same checkout with `python desktop_server/package_phone.py`. Only the ZIP gets the 3.5.1 web version. The installed APK stays at 3.5.
2. On a test PC, upgrade v6, check direct control from the original 3.5 APK and run both shutdown buttons with a disposable model. Verify that the process exits and GPU memory returns. Check a fresh install and uninstall. Test the phone patch on Android including recovery from an interrupted download.
3. Once approved, attach `BojroDevPower-v7-Setup.exe` and `Resolver-v3.5.1.zip` to the existing v3.5 release. The manual desktop workflow takes a target tag and builds the selected branch. Verify both downloads before enabling the update.
4. Compare the generated `dist/v3.5.1-feed.json` with the live feed. Publish just the nested `ota` offer after the assets are available. Keep the original APK notice for earlier versions. See [Dev Power 7 notes](dev-power-v7.md).

## 3.5 release checklist

1. Sync the final web assets with `npx cap sync android`. Sign a fresh **Resolver-v3.5.apk** with the existing Android release key. Verify package `com.resolver.client`, version 3.5, version code 15 and the certificate. Check the bundled web files against `www` and test an upgrade from 3.4.
2. Push the verified source to `dev` and publish tag `v3.5` from that commit with the [release notes](v3.5-changelog.md) and signed APK. This release has no OTA bundle.
3. Verify the APK and both Windows/Forge downloads on GitHub. Actions attaches `BojroDevPower-v6-Setup.exe` and `resolver-bridge.zip`. Check the installer on a private network, including startup, phone controls and uninstall.
4. After verifying the assets, copy the [3.5 notice](v3.5-update.json) to the [live feed](../../v2ersion.json) and publish that change separately. Until then leave the 3.4 notice active. Keep `ntc.json` under web control.

## Future OTA releases

Ship the updater with `selectAppUpdate` in the 3.5 APK first. Keep the feed's top-level `version`, `nativeUrl` and `note` for that APK, with `isNativeRequired` set to `true` and no top-level `url`. Older clients will continue to open the APK release.

For a subsequent web patch, add an `ota` object with `nativeVersion` matching the APK version exactly, a newer three-part `version` on the same release line (e.g. `3.5.1` for APK `3.5`), a direct GitHub release ZIP `url` and a patch `note`. Test the APK upgrade and the OTA separately before publishing. Check that a broken test bundle rolls back on Android. Remove the entire `ota` object when switching to another APK.

## 3.4 release checklist

1. Run `npx cap sync android`. Build a signed release APK from the `app` module with the same key used for 3.3. Name it `Resolver-v3.4.apk`. Keep signing files and passwords out of Git.
2. Use Android SDK Build Tools to check the APK. Run `aapt dump badging Resolver-v3.4.apk` and confirm package `com.resolver.client`, version `3.4` and version code `14`. Run `apksigner verify --print-certs Resolver-v3.4.apk` and compare the signer with the signed 3.3 APK. Install over 3.3 and check History, settings and the displayed version.
3. Commit the release source, including the new Android socket plugin and both new web scripts. Push to `dev` before tagging. The Pages workflow publishes the docs on push. Keep the web-managed `ntc.json` intact.
4. Publish a stable GitHub release from that commit with tag `v3.4`, [the changelog](v3.4-changelog.md) and the signed APK. No web bundle is needed.
5. Verify the APK download and the two PC assets built by Actions, `resolver-bridge.zip` and `BojroDevPower-v6-win64.zip`. If needed, rerun the Bridge and desktop workflows with tag `v3.4`.
6. Copy [the staged APK notice](v3.4-update.json) to `v2ersion.json` at the repository root and push just that file to `dev`. Check that 3.3 opens the GitHub release and 3.4 reports it is up to date. Leave the legacy `version.json` alone.
