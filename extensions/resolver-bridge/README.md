# Resolver Bridge 1

A Forge Neo extension for Resolver on Android. Based on [Bungles's Resolver Bridge](https://github.com/Bungles/resolver-bridge) at ad46f91. The original MIT license and Oliver Lufti's copyright are preserved.

[**Download Resolver Bridge for Forge Neo (.zip)**](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest/download/resolver-bridge.zip) · Requires **Resolver 3.3 or later** for phone pairing.

## Install and pair

1. Stop Forge. Move older copies of Resolver Bridge and forge-neo-progress-bridge out of the extensions directory. Keep a backup of any customizations.
2. Extract the ZIP directly into Forge's `extensions` folder. Check for `extensions/resolver-bridge/scripts/bridge.py`. If you see two nested `resolver-bridge` folders, move the inner folder up one level. Skip **Install from URL** because it clones the entire Android repository.
3. Start Forge with `--listen --api` for LAN access. See the [Resolver setup flags](https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android#get-started) for CORS settings. Use a trusted private network or an authenticated HTTPS connection. Basic authentication and pairing tokens travel in clear text over HTTP. This extension does not secure Forge's own API or web UI.
4. On the Forge PC, open **http://127.0.0.1:7860** (adjust the port if needed). Open **Resolver Bridge**, select the address your phone can reach, then click **Pair a phone**. If you already have a phone paired, **Pair another phone** generates a new code without disconnecting it yet.
5. In Resolver, enable **Advanced Control** in Config, then open **Connection > Scan QR**. Allow the camera when prompted. For a first connection confirm the LAN address. If you use a custom address, HTTPS or a proxy, set it on the phone and choose **Use address configured on phone** before generating the code. If Forge requires an API login, configure the address and login on the phone first. You can also type the eight characters and tap **Pair**.
6. Enable **Config > Interface > Show browser** for Civitai, Hugging Face, installed models and downloads. The Forge tab shows the last request from the paired phone during the current session, local connection status, model scans and downloads. The local connection test checks Forge on this PC. It cannot test your phone's Wi-Fi or firewall.

Codes expire after five minutes or five incorrect guesses. Click **Cancel code** to invalidate an unused code. The code is displayed only when generated. Generate a replacement after refreshing the tab. Up to five phones can pair. Adding a sixth disconnects the oldest. Pairing the same Resolver 3.8 installation again replaces its previous token. Older clients may use another slot. **Forget this PC** removes the phone's local credentials. **Disconnect phone** in the Forge tab revokes the pairing and cancels any active code.

The tab requires a modern browser directly on the PC. Requests from other hosts, embedded pages and forwarding proxies are unsupported. Do not proxy the desktop endpoint or expose Forge to untrusted networks. The tab relies on the integrity of Forge and other extensions running on the same origin. For recovery, run **Bridge Settings.py** on the PC with Python and Tk. This helper does not need a running Forge process to generate a code.

The phone stores credentials locally. **Keys and Logins** in Backup includes them as plain text only when selected. Keep that archive private. On the PC, code and token digests and permissions live under `~/.resolver-bridge`, separately for each install path. Moving the extension can require pairing again.

## Update a ZIP install

Finish downloads and stop Forge. Back up the existing folder outside `extensions`, then extract the new ZIP over the same path. This keeps local history files and the pairing for that path. Restart Forge. Keep only one active copy. Never share your installed folder.

## Access

- **Without pairing** the legacy progress counters work with existing Resolver clients. Bridge discovery and pairing still respect Forge's configured API login.
- **After pairing** the phone can read models, previews and before-ADetailer images, manage downloads, move and rename model files, recycle them, upload styles, recycle matching output files, refresh lists and read system status. A configured root can point to a shared library. Individual symbolic links registered by Forge as checkpoints appear as read-only entries. Bridge skips their previews, sidecars, hashing and file actions. Other linked files and folders inside a model directory are excluded.
- **Local permission required** for Forge restart, UI reload, updates and extension management. Open the **Resolver Bridge** tab on the PC, choose permissions and save. Reconnect the phone to refresh its permissions. Permanent model or extension deletion has its own switch. Public share/ngrok sessions require a separate switch for system actions. Reverse proxies may not be detected as public. Keep these controls off unless needed.

System updates run Git and can install code. Check upstream sources before allowing them. Save tracked edits first. ZIP installs cannot update themselves through Git. Only install models from trusted publishers, particularly formats that use Python pickle. SHA-256 is checked when supplied. Standard ZIP files work with Python's standard library. AES-encrypted archives require an existing pyzipper installation. Recycling uses Send2Trash when available or PowerShell on Windows. On other platforms without recycling support the action fails safely.

The app uses the server's filesystem permissions. Model metadata, the download queue, file hashes and output records may contain private filenames. Do not share these files. Protect access to the PC and to the network.

## QR support

The extension bundles [Nayuki's QR Code generator](https://www.nayuki.io/page/qr-code-generator-library) version 1.8.0 for Python (MIT, license in rb_qrcodegen.py). Codes are generated locally without an external QR service. The payload contains a single-use code and optionally a private IPv4 address and port. Keep the QR code private.

## Development

From the Resolver repository root, run `python extensions/package_bridge.py` to rebuild `extensions/resolver-bridge.zip` and `python extensions/package_bridge.py --check` to verify the packaged files. Publishing a GitHub release builds the ZIP from its tag and attaches it automatically. To rebuild an existing release, run **Release Resolver Bridge** in Actions with that tag.

Run `python -m pytest -q` from the `extensions/resolver-bridge` source directory with FastAPI, HTTPX and pytest installed. The tests use temporary directories and replace Forge callbacks. The extension performs no package installation on startup.
