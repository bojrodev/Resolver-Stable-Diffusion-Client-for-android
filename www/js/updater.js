// www/js/updater.js

// Only the successful boot path may acknowledge a downloaded bundle. The
// splash timeout and the error path can reveal the UI without a working app.
async function confirmResolverBoot() {
    const updater = window.Capacitor?.Plugins?.CapacitorUpdater;
    if (!updater || typeof window.generate !== 'function' || typeof initDatabase !== 'function' ||
        typeof window.appConfirm !== 'function' || document.body.classList.contains('app-loading')) return;
    try {
        await updater.notifyAppReady();
    } catch(e) { console.warn("Updater notify failed", e); }
}

/**
 * TOOL: Resets the app to the original installation (Code Fixer)
 */
window.resetNativeUpdater = async function() {
    if (!window.Capacitor || !window.Capacitor.Plugins.CapacitorUpdater) {
        console.warn("Capacitor Updater not found.");
        return;
    }
    
    // Not called at the moment (Reset App Configuration keeps app updates); a caller must confirm with the user first.
    try {
        await window.Capacitor.Plugins.CapacitorUpdater.reset();
        // Reloading will switch back to the built-in bundle
        window.location.reload(); 
    } catch (e) {
        console.error(e);
        await window.appAlert("Reset failed: " + e.message, { title: 'Reset Failed', danger: true });
    }
};

// Older APKs only understand the top-level offer. Keep that APK-only and
// select a nested web patch exclusively on the APK it was built against.
function selectAppUpdate(feed, apkVersion) {
    if (feed.isNativeRequired !== true) throw new Error('Expected an APK update notice');
    const ota = feed.ota;
    if (!ota || !apkVersion || apkVersion !== feed.version || ota.nativeVersion !== apkVersion) return feed;
    if (typeof ota.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(ota.version) ||
        !ota.version.startsWith(apkVersion + '.') || !isNewer(apkVersion, ota.version) || typeof ota.url !== 'string' ||
        !/^https:\/\/github\.com\/bojrodev\/Resolver-Stable-Diffusion-Client-for-android\/releases\/download\/[^/?#]+\/[^/?#]+\.zip$/.test(ota.url)) {
        throw new Error('Invalid OTA update notice');
    }
    return {version: ota.version, url: ota.url, note: ota.note, isNativeRequired: false};
}

async function checkForAppUpdate(silent = false) {
    const Updater = window.Capacitor && window.Capacitor.Plugins ? window.Capacitor.Plugins.CapacitorUpdater : null;

    if (!Updater) {
        if (!silent) console.warn("Updater plugin missing (Web Mode?)");
        return;
    }

    try {
        if (!silent && typeof Toast !== 'undefined') {
            Toast.show({text: 'Checking for updates...', duration: 'short'});
        }

        // Update source: v2ersion.json on the dev branch (checked on launch and from CHECK FOR UPDATES).
        const UPDATE_URL = 'https://raw.githubusercontent.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/dev/v2ersion.json';

        // The bundled UI may be newer via OTA. Never offer an APK already installed.
        let currentVersion = APP_VERSION;
        let apkVersion;
        if (typeof Updater.current === 'function') {
            try {
                const { native } = await Updater.current();
                if (typeof native === 'string' && native) {
                    apkVersion = native;
                    if (isNewer(currentVersion, native)) currentVersion = native;
                }
            } catch (e) { console.warn('Could not read APK version', e); }
        }

        const response = await fetch(UPDATE_URL + '?t=' + new Date().getTime());
        if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);
        
        const remoteData = selectAppUpdate(await response.json(), apkVersion);
        const skippedVersion = localStorage.getItem('bojro_skip_version');

        // An OTA bundle cannot satisfy a native requirement, even at the same version.
        const installed = remoteData.isNativeRequired && apkVersion ? apkVersion : currentVersion;
        if (isNewer(installed, remoteData.version)) {
            if (silent && skippedVersion === remoteData.version) {
                console.log(`Skipping update v${remoteData.version}`);
                return; 
            }
            showUpdateModal(remoteData, Updater);
        } else {
             if (!silent && typeof Toast !== 'undefined') {
                 Toast.show({text: 'You are up to date (v' + currentVersion + ')', duration: 'short'});
             }
        }

    } catch (error) {
        console.error(error);
        if (!silent && typeof Toast !== 'undefined') {
            Toast.show({text: 'Update check failed', duration: 'short'});
        }
    }
}

function showUpdateModal(data, UpdaterPlugin) {
    const modal = document.getElementById('updateModal');
    const badge = document.getElementById('updateVersionBadge');
    const notes = document.getElementById('updateNotes');
    const btnUpdate = document.getElementById('btnDoUpdate');
    const btnSkip = document.getElementById('btnSkipUpdate');
    const skipTag = document.getElementById('skipVersionTag');

    if (!modal) return;

    if (badge) badge.innerText = `v${data.version}`;
    if (notes) notes.innerText = data.note || "New features and improvements.";
    if (skipTag) skipTag.innerText = data.version;

    const label = btnUpdate.querySelector('.update-button-label');
    const setUpdateButton = (text, busy = false) => {
        label.textContent = text;
        btnUpdate.setAttribute('aria-busy', String(busy));
        btnUpdate.disabled = busy;
    };
    setUpdateButton('INSTALL UPDATE');

    btnUpdate.onclick = async () => {
        
        // --- 1. NEW NATIVE POPUP LOGIC ---
        // If the JSON tells us a native update is required, open the browser!
        if (data.isNativeRequired) {
            const releaseUrl = data.nativeUrl || 'https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest';
            setUpdateButton('OPENING...', true);
            
            try {
                // Try to open the Capacitor Browser Plugin (In-App Popup)
                if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser) {
                    await window.Capacitor.Plugins.Browser.open({ url: releaseUrl });
                } else {
                    // Fallback to standard web opening if plugin is missing
                    window.open(releaseUrl, '_blank');
                }
                
            } catch (e) {
                console.error("Browser plugin failed:", e);
                window.open(releaseUrl, '_blank');
            } finally {
                setUpdateButton('OPEN GITHUB AGAIN');
            }
            return; // <--- CRITICAL: Stop here so it doesn't try to download an OTA zip!
        }

        // --- 2. ORIGINAL OTA ZIP DOWNLOAD LOGIC ---
        setUpdateButton('DOWNLOADING...', true);
        
        try {
            const update = await UpdaterPlugin.download({
                url: data.url,
                version: data.version
            });
            setUpdateButton('RESTARTING...', true);
            await UpdaterPlugin.set(update);
        } catch (e) {
            console.error(e);
            await window.appAlert("Download Failed: " + e.message, { title: 'Download Failed', danger: true });
            setUpdateButton('RETRY');
        }
    };

    if (btnSkip) {
        btnSkip.onclick = () => {
            localStorage.setItem('bojro_skip_version', data.version);
            modal.classList.add('hidden');
        };
    }
    modal.classList.remove('hidden');
}

// 3.5 is the first APK that can select a web patch for its own native version.
const MIN_NATIVE_VERSION = '3.5';
(async function checkNativeVersion() {
    const Updater = window.Capacitor && window.Capacitor.Plugins ? window.Capacitor.Plugins.CapacitorUpdater : null;
    if (!Updater || typeof Updater.current !== 'function') return;
    try {
        const { native } = await Updater.current();
        if (!native || isNewer(APP_VERSION, MIN_NATIVE_VERSION) || !isNewer(native, MIN_NATIVE_VERSION)) return;
        const show = () => showUpdateModal({
            version: MIN_NATIVE_VERSION,
            isNativeRequired: true,
            nativeUrl: 'https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/latest',
            note: `This version of Resolver needs the new v${MIN_NATIVE_VERSION} app (you have v${native}).\n\nInstall the new APK over your current app. Your images and settings stay.`
        }, Updater);
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
    } catch (e) { console.warn('Native version check failed', e); }
})();

function isNewer(current, remote) {
    const c = current.split('.').map(Number);
    const r = remote.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((r[i] || 0) > (c[i] || 0)) return true;
        if ((r[i] || 0) < (c[i] || 0)) return false;
    }
    return false;
}
