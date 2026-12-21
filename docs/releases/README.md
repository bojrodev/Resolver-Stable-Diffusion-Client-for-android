# Publishing Resolver 3.4

This is an APK-only release. Keep the live [update feed](../../v2ersion.json) on 3.3 until the 3.4 APK is public and downloadable.

1. Run `npx cap sync android`. Build a signed release APK from the `app` module with the same key used for 3.3. Name it `Resolver-v3.4.apk`. Keep signing files and passwords out of Git.
2. Use Android SDK Build Tools to check the APK. Run `aapt dump badging Resolver-v3.4.apk` and confirm package `com.resolver.client`, version `3.4` and version code `14`. Run `apksigner verify --print-certs Resolver-v3.4.apk` and compare the signer with the signed 3.3 APK. Install over 3.3 and check History, settings and the displayed version.
3. Commit the release source, including the new Android socket plugin and both new web scripts. Push to `dev` before tagging. The Pages workflow publishes the docs on push. Keep the web-managed `ntc.json` intact.
4. Publish a stable GitHub release from that commit with tag `v3.4`, [the changelog](v3.4-changelog.md) and the signed APK. No web bundle is needed.
5. Verify the APK download and the two PC assets built by Actions, `resolver-bridge.zip` and `BojroDevPower-v6-win64.zip`. If needed, rerun the Bridge and desktop workflows with tag `v3.4`.
6. Copy [the staged APK notice](v3.4-update.json) to `v2ersion.json` at the repository root and push just that file to `dev`. Check that 3.3 opens the GitHub release and 3.4 reports it is up to date. Leave the legacy `version.json` alone.
