# Publishing Resolver 3.3

1. Commit the release source, including the Bridge folder, packager and workflow. Push to `dev` before tagging. The Pages workflow publishes the docs on that push. Leave the live update feed on 3.2 until the APK is downloadable.
2. Run `npx cap sync android`. Build and sign the release APK with the same signing key as 3.2. Check for package `com.resolver.client`, version `3.3` and version code `13`. Test installation over 3.2 with saved settings and history.
3. Publish a stable GitHub release tagged `v3.3` from that commit. Use [the release notes](v3.3-changelog.md) and attach the signed `Resolver-v3.3.apk`.
4. Confirm the release assets include `resolver-bridge.zip` and `BojroDevPower-v6-win64.zip`. To rebuild Bridge, run **Release Resolver Bridge** in Actions with the existing tag. Bridge is built from that tag.
5. After verifying the APK and ZIP downloads, copy [the native update notice](v3.3-update.json) to the repository root as `v2ersion.json`, then commit and push that file to `dev`. The older `version.json` serves legacy clients.

The ZIP is a PC extension. Never use it as an Android web update.
