// -----------------------------------------------------------
// NATIVE NETWORK PROXY (CORS BYPASS)
// -----------------------------------------------------------

// 1. Capture the original browser fetch immediately
window.originalFetch = window.originalFetch || window.fetch;

// 2. Helper for Native Capacitor Requests
async function performNativeRequest(url, options = {}) {
    // Fallback if plugin is missing (dev environment)
    if (!window.Capacitor || !window.Capacitor.Plugins.CapacitorHttp) {
        console.warn("[NativeProxy] CapacitorHttp missing, falling back.");
        return window.originalFetch(url, options);
    }

    const method = options.method || 'GET';
    const headers = { ...options.headers };
    
    // INJECT CLOUDFLARE CREDENTIALS
    if (connectionConfig.isRemote && connectionConfig.isCloudflare && [connectionConfig.extForge, connectionConfig.extWake].some(base => base && window.ForgeAuth?.relative(url, base) != null)) {
        if (connectionConfig.cfClientId) headers['CF-Access-Client-Id'] = connectionConfig.cfClientId;
        if (connectionConfig.cfClientSecret) headers['CF-Access-Client-Secret'] = connectionConfig.cfClientSecret;
    }

    // Ensure JSON content type for POST/PUT if missing
    if (method !== 'GET' && !headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
    }

    let data = options.body;
    
    // CapacitorHttp Data Normalization
    try {
        if (data && typeof data === 'string') {
            if ((headers['Content-Type'] || headers['content-type'] || '').includes('json')) {
                data = JSON.parse(data);
            }
        }
    } catch (e) {}

    const t0 = Date.now();
    try {
        // The native request can't be cancelled; an aborted signal just stops waiting for it.
        const signal = options.signal;
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const request = window.Capacitor.Plugins.CapacitorHttp.request({
            method,
            url,
            headers,
            data,
            disableRedirects: options.redirect === 'error' || !!headers['CF-Access-Client-Secret'],
            ...(options.connectTimeout ? { connectTimeout: options.connectTimeout } : {}),
            ...(options.readTimeout ? { readTimeout: options.readTimeout } : {}),
            ...(options.responseType === 'blob' ? { responseType: 'blob' } : {})
        });
        const response = !signal ? await request : await new Promise((resolve, reject) => {
            const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
            signal.addEventListener('abort', onAbort, { once: true });
            request.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
        });

        // Debug log: slow native requests.
        if (window.dbg && Date.now() - t0 > 15000) window.dbg(`native ${method} ${String(url).replace(/^https?:\/\/[^/]+/, '')} took ${Math.round((Date.now() - t0) / 1000)}s`);
        // Return a Fetch-Compatible Response Object
        const raw = response.data;
        const responseHeaders = new Headers(response.headers);
        const contentType = responseHeaders.get('content-type') || '';
        const ok = response.status >= 200 && response.status < 300;
        // Android still returns parsed JSON and text error bodies in blob mode.
        const isBase64 = options.responseType === 'blob' && ok && !contentType.includes('application/json');
        const responseText = () => typeof raw === 'string' ? raw : JSON.stringify(raw);
        let bodyBlob;
        const blob = async () => {
            if (bodyBlob) return bodyBlob;
            if (isBase64) {
                const binary = atob(raw ?? '');
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                bodyBlob = new Blob([bytes], { type: contentType });
            } else {
                bodyBlob = new Blob([responseText() ?? ''], { type: contentType });
            }
            return bodyBlob;
        };

        return {
            // Reply size for the Data Usage Tracker; only worked out when read.
            get nativeBytes() { return raw == null ? 0 : responseText().length; },
            ok,
            status: response.status,
            statusText: ok ? "OK" : "Error",
            headers: responseHeaders,
            json: async () => isBase64 ? JSON.parse(await (await blob()).text()) : raw,
            text: async () => isBase64 ? (await blob()).text() : responseText(),
            blob,
            arrayBuffer: async () => (await blob()).arrayBuffer()
        };

    } catch (error) {
        if (window.dbg && error?.name !== 'AbortError') window.dbg(`native ${method} ${String(url).replace(/^https?:\/\/[^/]+/, '')} failed after ${Date.now() - t0}ms: ${error?.message || error}`);
        if (error?.name !== 'AbortError') console.error("[NativeProxy] Request Failed:", error);
        throw error;
    }
}

async function fetchImageBlob(url, options) {
    const response = await fetch(url, { ...options, responseType: 'blob' });
    if (!response.ok) throw new Error(`Image request failed (HTTP ${response.status})`);
    return response.blob();
}

// 3. Global Override Logic
window.fetch = async function(input, init) {
    
    const target = input?.url || String(input);
    if (window.ForgeAuth) {
        const options = input?.headers && !init?.headers ? { ...init, headers: input.headers } : init;
        init = ForgeAuth.addTo(target, options);
    }

    // --- FORGE NEO SANITIZER PATCH ---
    try {
        let urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
        if (urlStr.includes('/sdapi/v1/') && init && init.body) {
            let isString = typeof init.body === 'string';
            let payload = isString ? JSON.parse(init.body) : init.body;
            
            if (payload && payload.override_settings) {
                let modifiedSomething = false;
                
                // 1. Purge ONLY the specific legacy memory variables that crash Neo.
                // Leave 'forge_additional_modules' intact so your engine.js flush logic works!
                const toxicKeys = ['forge_inference_memory', 'forge_unet_storage_dtype'];
                toxicKeys.forEach(toxicKey => {
                    if (payload.override_settings[toxicKey] !== undefined) {
                        delete payload.override_settings[toxicKey];
                        modifiedSomething = true;
                    }
                });
                
                // 2. Fix VAE for BOTH servers.
                // Neo crashes looking for a file named "Automatic". Legacy Forge needs an explicit reset.
                // Changing it to "None" safely clears the VAE in both architectures.
                if (payload.override_settings['sd_vae'] === 'Automatic') {
                    payload.override_settings['sd_vae'] = 'None';
                    modifiedSomething = true;
                }
                
                if (modifiedSomething) {
                    init.body = isString ? JSON.stringify(payload) : payload;
                    console.log("[NeoPatch] Payload sanitized. Isolation logic preserved.");
                }
            }
        }
    } catch (e) {
        console.warn("[NeoPatch] Error sanitizing payload", e);
    }
    // ---------------------------------

    // Job requests (marked preferNative) always go through native HTTP on the device:
    // the WebView stops getting replies about a minute after the app goes into the background.
    if (init && init.preferNative && window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.CapacitorHttp) {
        const nativeUrl = typeof input === 'string' ? input : (input && input.url) || String(input);
        return performNativeRequest(nativeUrl, init);
    }

    // A. VALIDATION CHECK: Only run if Remote + Cloudflare are ON
    if (typeof connectionConfig === 'undefined' || !connectionConfig.isRemote) {
        return window.originalFetch(input, init);
    }

    let url;
    let options = init || {};

    // Normalize input
    if (typeof input === 'string') {
        url = input;
    } else if (input instanceof Request) {
        url = input.url;
        options = { ...options, method: input.method, headers: options.headers || input.headers };
    } else {
        url = input.toString();
    }

    // B. TARGET FILTERING: Only proxy configured external URLs
    const targetHosts = [
        connectionConfig.extForge, 
        connectionConfig.extWake
    ].filter(h => h && h.length > 0);

    const isTarget = targetHosts.some(host => window.ForgeAuth?.relative(url, host) != null);

    if (isTarget) {
        return performNativeRequest(url, options);
    }

    // Fallback for non-target URLs
    return window.originalFetch(input, init);
};

// -----------------------------------------------------------
// NETWORK & API COMMUNICATION
// -----------------------------------------------------------
function loadHostIp() {
    // Load from new centralized config first
    if (typeof loadConnectionConfig === 'function') {
        loadConnectionConfig();
    }
    
    if (connectionConfig.baseIp) {
        HOST = buildWebUIUrl();
        // Update legacy field for backward compatibility if it exists
        const legacyField = document.getElementById('hostIp');
        if (legacyField) legacyField.value = HOST;
    } else {
        // Fallback to legacy method
        const ip = localStorage.getItem('bojroHostIp');
        if (ip) {
            HOST = ip;
            const legacyField = document.getElementById('hostIp');
            if (legacyField) legacyField.value = ip;
        }
    }
}

window.connect = async function(silent = false) {
    // 1. FORCE STATE SYNC (Safety Check)
    // Directly check the switch to ensure we know the true mode, even if cfg.js missed it
    const modeSwitch = document.getElementById('cfgModeSwitch');
    if (modeSwitch && typeof connectionConfig !== 'undefined') {
        connectionConfig.isRemote = modeSwitch.checked;
    }

    // 2. RESOLVE HOST
    if (typeof connectionConfig !== 'undefined' && connectionConfig.baseIp) {
        // This will now correctly return "" if external is selected but empty
        HOST = buildWebUIUrl(); 
    } else {
        // Legacy fallback
        const legacyField = document.getElementById('hostIp');
        if (legacyField) HOST = legacyField.value.replace(/\/$/, "");
        else if (localStorage.getItem('bojroHostIp')) HOST = localStorage.getItem('bojroHostIp');
    }

    // 3. VALIDATE HOST (Prevents the "Empty URL" Hang)
    // If the URL is empty, stop immediately. Do not try to fetch.
    if (!HOST || HOST.trim() === "") {
        if (!silent) await window.appAlert("Connection Error: No URL found. Please check your External/Local settings.", { title: 'Connection Error', danger: true });
        return;
    }
    
    // TARGET THE BRICK BUTTON
    const btn = document.getElementById('initEngineBtn');

    // Visual State 1: Connecting
    if (btn) {
        // Connecting by itself while not linked: INITIALIZED, unlit, so success only lights it up.
        if (silent && !isEngineConnected && !btn.classList.contains('active') && !btn.classList.contains('engine-pending')) {
            btn.classList.add('engine-pending');
            btn.innerHTML = `<i data-lucide="zap"></i> INITIALIZED`;
            if (window.lucide) lucide.createIcons();
        }
        btn.classList.remove('active'); 
        if (!silent) {
            btn.innerHTML = `<i data-lucide="cloud-lightning"></i> INITIALIZING...`;
            btn.classList.add('connecting'); 
            if(window.lucide) lucide.createIcons();
        }
    }

    try {
        // 4. TIMEOUT FOR PERMISSIONS (Prevents Plugin Hang)
        // If permissions take longer than 500ms, skip them and proceed to connect
        if (LocalNotifications && !silent) {
            try {
                const permPromise = LocalNotifications.requestPermissions();
                const timeoutPromise = new Promise(r => setTimeout(r, 500));
                
                // Race: Whichever finishes first wins
                const result = await Promise.race([permPromise, timeoutPromise]);
                
                if (result && result.display === 'granted') {
                    // Fire-and-forget the channel creation
                    createNotificationChannel().catch(e => console.warn(e));
                }
            } catch(e) { console.warn("Notif perm skipped", e); }
        }

        // 5. TIMEOUT FOR CONNECTION (Prevents Network Hang)
        const controller = new AbortController();
        // 3 s on the home network; a tunnel (Cloudflare, mobile data) can take longer.
        const timeoutId = setTimeout(() => controller.abort(), connectionConfig && connectionConfig.isRemote ? 8000 : 3000);

        const res = await fetch(`${HOST}/sdapi/v1/sd-models`, {
            headers: getHeaders(),
            signal: controller.signal
        });
        
        clearTimeout(timeoutId); // Clear timeout if successful

        if (!res.ok) throw new Error("Status " + res.status);

        // Visual State 2: Success
        if (btn) {
            btn.classList.remove('connecting', 'engine-pending');
            btn.classList.add('active');
            btn.innerHTML = `<i data-lucide="zap"></i> INITIALIZED`;
            if(window.lucide) lucide.createIcons();
        }
        isEngineConnected = true;
        
        localStorage.setItem('bojroHostIp', HOST);
        const genBtn = document.getElementById('genBtn');
        if(genBtn) genBtn.disabled = false;

        // fetchControlNetOptions() also runs on every successful connection (including re-taps of Initialize Engine), because the ControlNet lists were otherwise only populated once at boot and could stay empty if the server wasn't ready then. It also populates ADetailer's ControlNet model dropdown (populateAdetailerControlNetModels()), which depends on the same fetch.
        window.ImageFormat?.refresh();
        await Promise.all([fetchModels(), fetchSamplers(), fetchSchedulers(), fetchVaes(), fetchUpscalers(), fetchAdetailerModels(), fetchControlNetOptions()]);
        fetchEmbeddingNames();
        if (window.TagComplete) TagComplete.connected();

        // applyAllSavedDefaults() does not run here (it fought the live-state system). Sampler/scheduler are restored in fetchSamplers()/fetchSchedulers(); saved defaults apply only via Load Default.

        if (!silent && Toast) Toast.show({
            text: 'Engine Linked',
            duration: 'short',
            position: 'center'
        });

    } catch (e) {
        // A genuine failure means the connection is gone, so a later resume can retry (unlike a brief interruption).
        isEngineConnected = false;
        window.ImageFormat?.note(null);
        // Visual State 3: Failure
        if (btn) {
            btn.classList.remove('connecting');
            btn.classList.remove('active');
            if (btn.classList.contains('engine-pending')) {
                btn.classList.remove('engine-pending');
                btn.innerHTML = `<i data-lucide="zap-off"></i> INITIALIZE ENGINE`;
                if (window.lucide) lucide.createIcons();
            }
            
            if (!silent) {
                btn.innerHTML = `<i data-lucide="x-circle"></i> FAILED`;
                if(window.lucide) lucide.createIcons();
                
                // Readable Error Messages
                let msg = e.message;
                if (e.name === 'AbortError') msg = "Connection Timed Out";
                else if (e.message.includes("Failed to fetch")) msg = "Host Unreachable";
                else if (/Status 401/.test(e.message)) msg = window.ForgeAuth && ForgeAuth.header() ? "Forge refused the API username or password (Config > Connection)." : "Forge wants an API username and password (Config > Connection).";
                
                await window.appAlert("Failed: " + msg, { title: 'Connection Failed', danger: true });
                
                setTimeout(() => {
                    btn.innerHTML = `<i data-lucide="zap-off"></i> INITIALIZE ENGINE`;
                    if(window.lucide) lucide.createIcons();
                }, 2000);
            }
        }
    }
}

// Groups a checkpoint list into a "[groupLabel]" optgroup (confident matches) and "Other Models" (uncertain); confident matches for other architectures are excluded. Uses LoraManager's filename heuristic.
function buildGroupedModelOptions(data, arch, groupLabel) {
    const matchGroup = document.createElement('optgroup');
    matchGroup.label = groupLabel;
    const otherGroup = document.createElement('optgroup');
    otherGroup.label = 'Other Models';

    data.forEach(m => {
        const opt = new Option(m.model_name, m.title);
        const detected = window.LoraManager ? window.LoraManager.detectCheckpointArchitectureStrict(m.title) : null;

        if (arch === 'xl') {
            // SDXL is the default architecture, so uncertain titles belong here; only titles confidently tagged for another architecture are excluded.
            if (detected === null || detected === 'xl') matchGroup.appendChild(opt);
        } else if (detected === arch) {
            matchGroup.appendChild(opt);
        } else if (detected === null) {
            // Uncertain: shown rather than hidden.
            otherGroup.appendChild(opt);
        }
        // Confidently a different architecture (including 'xl' by folder name): excluded entirely.
    });

    // Empty groups render nothing (not even a label).
    const groups = [];
    if (matchGroup.children.length > 0) groups.push(matchGroup);
    if (otherGroup.children.length > 0) groups.push(otherGroup);
    return groups;
}

async function fetchModels() {
    try {
        const res = await fetch(`${HOST}/sdapi/v1/sd-models`, {
            headers: getHeaders()
        });
        const data = await res.json();
        
        // SORT MODELS ALPHABETICALLY BY NAME
        data.sort((a, b) => a.model_name.localeCompare(b.model_name, undefined, {sensitivity: 'base'}));
        window.allCheckpointModels = data;
        populateCheckpointSelects(data);
    } catch (e) {}
}

// Restores a tab's saved checkpoint; one its grouping now leaves out is added back so the selection never changes by itself.
function keepSavedCheckpoint(mode, data) {
    const saved = localStorage.getItem('bojroModel_' + mode);
    const el = document.getElementById(mode + '_modelSelect');
    if (!saved || !el) return;
    el.value = saved;
    const m = el.value !== saved && data.find(d => d.title === saved);
    if (m) {
        el.appendChild(new Option(m.model_name, m.title));
        el.value = saved;
        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(mode + '_modelSelect');
    }
}

// Before connecting, each tab shows its last checkpoint (dimmed) rather than a placeholder; populateCheckpointSelects()
// replaces it with the server's list.
function showCachedCheckpoints() {
    ['xl', 'flux', 'inp', 'img2img', 'anima', 'krea'].forEach(mode => {
        const el = document.getElementById(mode + '_modelSelect');
        const saved = localStorage.getItem('bojroModel_' + mode);
        if (!el || !saved || el.options.length !== 1) return;
        el.innerHTML = '';
        el.appendChild(new Option(saved, saved));
        el.value = saved;
        document.querySelector(`.model-picker-trigger[data-target="${mode}_modelSelect"]`)?.classList.add('model-cached');
        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(mode + '_modelSelect');
    });
}

// Fills every tab's checkpoint dropdown; re-run when a checkpoint's type or Inpaint visibility changes.
function populateCheckpointSelects(data) {
    // Helper to safely populate
    const safePopulate = (id, list) => {
        const el = document.getElementById(id);
        if(el) {
            el.innerHTML = "";
            list.forEach(item => el.appendChild(item));
        }
    };

    // Checkpoints hidden in Inpaint/img2img (one still selected there is added back by keepSavedCheckpoint()).
    const inpOpts = () => data.filter(m => !(window.isCheckpointHiddenInInpaint && window.isCheckpointHiddenInInpaint(m.title)))
        .map(m => new Option(m.model_name, m.title));
    const optsInp = inpOpts();
    const optsImg2img = inpOpts();

    safePopulate('xl_modelSelect', buildGroupedModelOptions(data, 'xl', 'SDXL Models'));
    safePopulate('flux_modelSelect', buildGroupedModelOptions(data, 'flux', 'Flux Models'));
    safePopulate('inp_modelSelect', optsInp);
    safePopulate('img2img_modelSelect', optsImg2img);
    safePopulate('anima_modelSelect', buildGroupedModelOptions(data, 'anima', 'Anima Models'));
    safePopulate('krea_modelSelect', buildGroupedModelOptions(data, 'krea', 'Krea Models'));

    ['xl', 'flux', 'inp', 'img2img', 'anima', 'krea'].forEach(mode => keepSavedCheckpoint(mode, data));
    document.querySelectorAll('.model-picker-trigger.model-cached').forEach(b => b.classList.remove('model-cached'));
    // Setting .value fires no 'change', so refresh the trigger button text.
    if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
    // Low Bits belongs to the checkpoint just restored.
    if (typeof migrateLowBitsToCheckpoints === 'function') migrateLowBitsToCheckpoints(data);
    if (typeof refreshLowBitsControls === 'function') refreshLowBitsControls();

    // Re-check now that the saved checkpoint (not the "Loading..." placeholder) is in the dropdown.
    if (typeof updateInpaintNegativePromptVisibility === 'function') updateInpaintNegativePromptVisibility();
    // The same for the Flux CLIP/T5 module row, for both sub-modes.
    if (typeof updateInpFluxModuleVisibility === 'function') {
        updateInpFluxModuleVisibility('inp');
        updateInpFluxModuleVisibility('img2img');
    }

    // --- NEO HOOK: POPULATE QWEN MODELS ---
    if (window.Neo && window.Neo.populateModels) window.Neo.populateModels(data);
    keepSavedCheckpoint('qwen', data);
}

// After a Checkpoint Manager change: regroup the dropdowns and re-read each Inpaint/img2img checkpoint's type.
window.refreshCheckpointDependentUi = function() {
    if (Array.isArray(window.allCheckpointModels) && window.allCheckpointModels.length) {
        populateCheckpointSelects(window.allCheckpointModels);
        return;
    }
    if (typeof updateInpaintNegativePromptVisibility === 'function') updateInpaintNegativePromptVisibility();
    if (typeof updateInpFluxModuleVisibility === 'function') {
        updateInpFluxModuleVisibility('inp');
        updateInpFluxModuleVisibility('img2img');
    }
};

// Embedding names, so Prompt Auto-Formatting keeps their underscores (ui.js). Not needed to connect, so failures are ignored.
async function fetchEmbeddingNames() {
    try {
        const res = await fetch(`${HOST}/sdapi/v1/embeddings`, { headers: getHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        const names = [...Object.keys(data.loaded || {}), ...Object.keys(data.skipped || {})].map(n => n.toLowerCase());
        promptEmbeddingNames = new Set(names);
        localStorage.setItem('bojroEmbeddingNames', JSON.stringify(names));
    } catch (e) {}
}

async function fetchSamplers() {
    try {
        const res = await fetch(`${HOST}/sdapi/v1/samplers`, {
            headers: getHeaders()
        });
        const data = await res.json();

        // Reads each mode's saved sampler from the live-state system before options are shown, avoiding a flash of the server default. inp_sampler is shared by Inpaint/img2img (reads the active sub-mode).
        const savedXL = localStorage.getItem('bojro_xl_live_xl_sampler');
        const savedInp = typeof currentInpaintTopMode !== 'undefined'
            ? localStorage.getItem(`bojro_${currentInpaintTopMode}_state_inp_sampler`)
            : null;
        const savedFlux = localStorage.getItem('bojro_flux_live_flux_sampler');
        const savedAnima = localStorage.getItem('bojro_anima_live_anima_sampler');
        const savedKrea = localStorage.getItem('bojro_krea_live_krea_sampler');

        const optsXL = [];
        const optsInp = [];
        const optsFlux = [];
        const optsAnima = [];
        const optsKrea = [];

        data.forEach(s => {
            const optXL = new Option(s.name, s.name);
            if (savedXL ? s.name === savedXL : false) optXL.selected = true;
            optsXL.push(optXL);

            const optInp = new Option(s.name, s.name);
            if (savedInp ? s.name === savedInp : false) optInp.selected = true;
            optsInp.push(optInp);

            const opt = new Option(s.name, s.name);
            if (savedFlux ? s.name === savedFlux : s.name === "Euler") opt.selected = true;
            optsFlux.push(opt);

            const opt2 = new Option(s.name, s.name);
            if (savedAnima ? s.name === savedAnima : s.name === "Euler") opt2.selected = true;
            optsAnima.push(opt2);

            const opt3 = new Option(s.name, s.name);
            // Krea 2's documented preset: Euler / Simple
            if (savedKrea ? s.name === savedKrea : s.name === "Euler") opt3.selected = true;
            optsKrea.push(opt3);
        });

        const safePopulate = (id, list) => {
            const el = document.getElementById(id);
            if(el) {
                el.innerHTML = "";
                list.forEach(item => el.appendChild(item));
            }
        };

        safePopulate('xl_sampler', optsXL);
        safePopulate('inp_sampler', optsInp);
        safePopulate('flux_sampler', optsFlux);
        safePopulate('anima_sampler', optsAnima);
        safePopulate('krea_sampler', optsKrea);

        // --- NEO HOOK: POPULATE QWEN SAMPLERS ---
        if (window.Neo && window.Neo.populateSamplers) window.Neo.populateSamplers(data);

        // None of this fires 'change', so refresh the sampler trigger buttons.
        if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();

    } catch (e) {}
}

// Schedulers are a separate list in Forge; fetched and populated as fetchSamplers().
async function fetchSchedulers() {
    try {
        const res = await fetch(`${HOST}/sdapi/v1/schedulers`, {
            headers: getHeaders()
        });
        const data = await res.json();
        if (!Array.isArray(data)) return;

        const names = data.map(s => s.label || s.name).filter(Boolean);

        // Reads the live-state system directly: assigning a value that isn't yet an option is ignored. Falls back to the DOM value if nothing is saved.
        const savedFor = (mode, fieldId) => {
            if (mode === 'inp') {
                return typeof currentInpaintTopMode !== 'undefined'
                    ? localStorage.getItem(`bojro_${currentInpaintTopMode}_state_${fieldId}`)
                    : null;
            }
            return localStorage.getItem(`bojro_${mode}_live_${fieldId}`);
        };

        const safePopulate = (id, preferDefault, mode) => {
            const el = document.getElementById(id);
            if (!el) return;
            const previousValue = el.value;
            const saved = savedFor(mode, id);
            el.innerHTML = "";
            names.forEach(name => el.appendChild(new Option(name, name)));
            if (saved && names.includes(saved)) {
                el.value = saved;
            } else if (previousValue && names.includes(previousValue)) {
                el.value = previousValue;
            } else if (preferDefault && names.includes(preferDefault)) {
                el.value = preferDefault;
            }
        };

        safePopulate('xl_scheduler', 'Karras', 'xl');
        safePopulate('flux_scheduler', 'Simple', 'flux');
        safePopulate('qwen_scheduler', 'Normal', 'qwen');
        safePopulate('anima_scheduler', 'Normal', 'anima');
        safePopulate('krea_scheduler', 'Simple', 'krea');
        safePopulate('inp_scheduler', 'Karras', 'inp');

        // As fetchSamplers(): no 'change' event fires.
        if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
    } catch (e) {}
}

async function fetchUpscalers() {
    try {
        const res = await fetch(`${HOST}/sdapi/v1/upscalers`, { headers: getHeaders() });
        const data = await res.json();
        // "None" removed where it isn't meaningful (Hi-Res fix always upscales; Upscaler 1 is required); Upscaler 2 keeps it.
        const dataNoNone = data.filter(u => u.name !== 'None');

        ['xl', 'flux', 'qwen', 'anima', 'krea'].forEach(mode => {
            const el = document.getElementById(`${mode}_hr_upscaler`);
            if (el) {
                el.innerHTML = "";
                dataNoNone.forEach(u => el.appendChild(new Option(u.name, u.name)));
                // Restore saved selection
                const saved = localStorage.getItem(`bojro_${mode}_hr_upscaler`);
                if (saved && Array.from(el.options).some(o => o.value === saved)) el.value = saved;
            }
        });

        // upscaler_1 is required by Forge's API; upscaler_2 is optional, keeping "None" pinned to the top (already in Forge's response).
        const el1 = document.getElementById('upscale_upscaler_1');
        if (el1) {
            el1.innerHTML = "";
            dataNoNone.forEach(u => el1.appendChild(new Option(u.name, u.name)));
            const saved1 = localStorage.getItem('bojro_upscale_upscaler_1');
            if (saved1 && Array.from(el1.options).some(o => o.value === saved1)) el1.value = saved1;
        }
        const el2 = document.getElementById('upscale_upscaler_2');
        if (el2) {
            el2.innerHTML = "";
            data.forEach(u => el2.appendChild(new Option(u.name, u.name)));
            const saved2 = localStorage.getItem('bojro_upscale_upscaler_2');
            if (saved2 && Array.from(el2.options).some(o => o.value === saved2)) el2.value = saved2;
            window.syncUpscaler2VisRow?.();
        }

        // Setting .value fires no 'change', so refresh the trigger buttons.
        if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
    } catch (e) { console.warn("Upscaler fetch failed", e); }
}

// ADetailer's model list has no REST endpoint, so read Gradio's /config for "script_txt2img_adetailer_ad_model"/"script_img2img_adetailer_ad_model". Any failure leaves the static list untouched.
// The detection models on the PC (fresh), or null when they can't be read (Clean Up Model Data then leaves them alone).
async function readAdetailerModelNames() {
    try {
        const res = await fetch(`${HOST}/config`, { headers: getHeaders() });
        if (!res.ok) return null;
        const t = ((await res.json())?.components || []).find(c => c?.props?.elem_id === 'script_txt2img_adetailer_ad_model' || c?.props?.elem_id === 'script_img2img_adetailer_ad_model');
        const names = (t?.props?.choices || []).map(c => Array.isArray(c) ? c[c.length - 1] : c).filter(n => n && n !== 'None');
        return names.length ? names : null;
    } catch (e) { return null; }
}
window.readAdetailerModelNames = readAdetailerModelNames;
async function fetchAdetailerModels() {
    try {
        const res = await fetch(`${HOST}/config`, { headers: getHeaders() });
        if (!res.ok) {
            console.warn(`ADetailer model list: /config returned ${res.status} - keeping the built-in list.`);
            return;
        }
        const config = await res.json();
        const components = config?.components;
        if (!Array.isArray(components)) {
            console.warn("ADetailer model list: /config response didn't have the expected components array - keeping the built-in list.");
            return;
        }

        const target = components.find(c =>
            c?.props?.elem_id === 'script_txt2img_adetailer_ad_model' ||
            c?.props?.elem_id === 'script_img2img_adetailer_ad_model'
        );
        if (!target) {
            console.warn("ADetailer model list: couldn't find ADetailer's own model dropdown in /config (elem_id may differ in this ADetailer version) - keeping the built-in list.");
            return;
        }

        const rawChoices = target.props?.choices;
        if (!Array.isArray(rawChoices) || rawChoices.length === 0) {
            console.warn("ADetailer model list: found the dropdown, but it had no choices listed - keeping the built-in list.");
            return;
        }

        // Gradio dropdown choices are flat strings or [label, value] tuples depending on version; normalise to the value.
        const modelNames = rawChoices.map(c => Array.isArray(c) ? c[c.length - 1] : c).filter(Boolean);
        if (modelNames.length === 0) {
            console.warn("ADetailer model list: choices were present but empty after parsing - keeping the built-in list.");
            return;
        }

        // "None" removed: a detection pass must detect something.
        const modelNamesNoNone = modelNames.filter(name => name !== 'None');
        if (modelNamesNoNone.length === 0) {
            console.warn("ADetailer model list: only \"None\" was left after filtering it out - keeping the built-in list.");
            return;
        }

        // Every model on the PC (ADetailer Model Settings lists them all); the menus leave out hidden ones.
        window.adInstalledModels = modelNamesNoNone.slice();
        const updated = typeof fillAdetailerModelMenus === 'function' ? fillAdetailerModelMenus() : 0;

        console.log(`ADetailer model list: successfully fetched ${modelNamesNoNone.length} models from the live server via Gradio's /config, replacing the built-in list on ${updated} dropdowns.`);
        if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
    } catch (e) {
        console.warn("ADetailer model list: /config fetch failed - keeping the built-in list.", e);
    }
}

async function fetchVaes() {
    // Safe select wrapper
    const getEl = (id) => document.getElementById(id);
    // Inpaint/img2img can load any checkpoint including Flux, so they need CLIP/T5 overrides alongside the single Text Encoder field.
    const slots = [getEl('flux_vae'), getEl('flux_clip'), getEl('flux_t5'), getEl('inp_clip'), getEl('inp_t5'), getEl('img2img_clip'), getEl('img2img_t5')].filter(Boolean);
    const img2imgSlots = [getEl('img2img_vae'), getEl('img2img_te'), getEl('inp_vae'), getEl('inp_te'), getEl('anima_vae'), getEl('anima_te'), getEl('krea_vae'), getEl('krea_te')].filter(Boolean);

    slots.forEach(s => s.innerHTML = "<option value='Automatic'>Automatic</option>");
    img2imgSlots.forEach((s, i) => s.innerHTML = i % 2 === 0 ? "<option value='Automatic'>Automatic</option>" : "<option value='None'>None</option>");

    try {
        const res = await fetch(`${HOST}/sdapi/v1/sd-modules`, {
            headers: getHeaders()
        });
        const data = await res.json();
        if (data && data.length) {
            // SORT MODULES ALPHABETICALLY
            const list = data.map(m => m.model_name).sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
            
            slots.forEach(sel => {
                list.forEach(name => {
                    if (name !== "Automatic" && !Array.from(sel.options).some(o => o.value === name)) sel.appendChild(new Option(name, name));
                });
            });
            img2imgSlots.forEach(sel => {
                list.forEach(name => {
                    if (name !== "Automatic" && !Array.from(sel.options).some(o => o.value === name)) sel.appendChild(new Option(name, name));
                });
            });
            // --- NEO HOOK: POPULATE DUAL (VAE/TE) for QWEN ---
            if (window.Neo && window.Neo.populateDual) window.Neo.populateDual(list);
        }
    } catch (e) {}

    ['flux_vae', 'flux_clip', 'flux_t5', 'inp_clip', 'inp_t5', 'img2img_clip', 'img2img_t5'].forEach(id => {
        const saved = localStorage.getItem('bojro_' + id);
        const el = document.getElementById(id);
        if (saved && el && Array.from(el.options).some(o => o.value === saved)) el.value = saved;
    });

    ['img2img_vae', 'img2img_te', 'inp_vae', 'inp_te', 'anima_vae', 'anima_te', 'krea_vae', 'krea_te'].forEach(id => {
        const saved = localStorage.getItem('bojro_' + id);
        const el = document.getElementById(id);
        if (saved && el && Array.from(el.options).some(o => o.value === saved)) el.value = saved;
    });
    
    // Low Bits is remembered per checkpoint (engine.js getLowBitsForMode); this puts the stored values into the two selects.
    if (typeof refreshLowBitsControls === 'function') refreshLowBitsControls();

    // Setting a select's value fires no 'change', so refresh each trigger button (modelpicker.js).
    if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
}

// Helper needed for the Smart Bridge (Neo/LoRA)
async function loadSidecarConfig(loraName, loraPath) {
    if (loraConfigs[loraName]) return loraConfigs[loraName];
    if (!loraPath) return {
        weight: 1.0,
        trigger: ""
    };
    try {
        const basePath = loraPath.substring(0, loraPath.lastIndexOf('.'));
        const jsonUrl = `${HOST}/file=${forgeFilePath(basePath)}.json`;
        const res = await fetch(jsonUrl);
        if (res.ok) {
            const data = await res.json();
            const newConfig = {
                weight: data["preferred weight"] || data["weight"] || 1.0,
                trigger: data["activation text"] || data["trigger words"] || data["trigger"] || ""
            };
            loraConfigs[loraName] = newConfig;
            try {
                localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs));
            } catch (e) {}
            return newConfig;
        }
    } catch (e) {}
    return {
        weight: 1.0,
        trigger: ""
    };
}

// Adds the server's VRAM use (/sdapi/v1/memory) to the open Clear VRAM dialog.
async function showServerVram() {
    try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 3000);
        const res = await fetch(`${HOST}/sdapi/v1/memory`, { headers: getHeaders(), signal: ctl.signal });
        clearTimeout(timer);
        const sys = (await res.json())?.cuda?.system;
        const gb = b => b / 1073741824;
        if (!sys || !(sys.total > 0)) return;
        const used = gb(sys.total - sys.free), total = gb(sys.total);
        const msg = document.getElementById('appConfirmMessage');
        const open = !document.getElementById('appConfirmModal')?.classList.contains('hidden');
        if (!open || document.getElementById('appConfirmTitle')?.textContent !== 'Clear VRAM?') return;
        msg.textContent = `Unloads the checkpoint and other models.\n${used.toFixed(1)} of ${Math.round(total)} GB in use.`;
    } catch (e) {}
}

// The bin beside GENERATE / UPSCALE. Asks first unless Confirm Clear VRAM is off.
window.confirmUnloadModels = async function() {
    if (localStorage.getItem('bojroConfirmClearVram') !== 'false') {
        const pending = window.appConfirm('Unloads the checkpoint and other models.', { title: 'Clear VRAM?', okText: 'CLEAR', danger: true, checkbox: "Don't ask again" });
        showServerVram();
        const ok = await pending;
        if (!ok) return;
        if (window.appConfirmChecked()) {
            localStorage.setItem('bojroConfirmClearVram', 'false');
            const sw = document.getElementById('cfgConfirmClearVramSwitch');
            if (sw) sw.checked = false;
        }
    }
    unloadModel();
};

window.unloadModel = async function(silent = false) {
    // Clearing VRAM... stays up until it's done.
    const say = !silent && typeof Toast !== 'undefined', HOLD = 'Clearing VRAM...';
    if (say) Toast.show({ text: HOLD, duration: 'hold' });
    let ok = false;
    try {
        const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
        try {
            const res = await fetch(`${HOST}/sdapi/v1/unload-checkpoint`, {
                method: 'POST',
                headers: getHeaders(),
                signal: ctl.signal
            });
            ok = res.ok;
        } finally { clearTimeout(t); }
    } catch (e) {}
    if (say) {
        Toast.dismiss(HOLD);
        Toast.show({ text: ok ? 'VRAM cleared' : "Couldn't clear VRAM", duration: 'short' });
    }
}

async function postOption(payload) {
    const res = await fetch(`${HOST}/sdapi/v1/options`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error("API Error " + res.status);
}

function normalize(str) {
    if (!str) return "";
    const noHash = str.split(' [')[0].trim();
    return noHash.replace(/\\/g, '/').split('/').pop().toLowerCase();
}

// --- LLM API COMMUNICATION ---

function getLlmConfig() {
    const baseUrl = buildLlmUrl();
    const select = document.getElementById('llmModelSelect');
    // Never reuse credentials or a discovered model on a different PC.
    const key = baseUrl && llmSettings.baseUrl === baseUrl ? llmSettings.key : '';
    const model = baseUrl && select?.dataset.server === baseUrl ? select.value : '';
    return { baseUrl, key, model };
}

function llmPromptText(data) {
    const raw = data?.choices?.[0]?.message?.content ?? data?.response;
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('The model returned an empty prompt.');
    const result = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!result || /<think>/i.test(result)) throw new Error('The model returned no finished prompt.');
    return result;
}

// Reject obvious diffusion tags, not illustration subjects or ordinary sentences with commas.
function llmLooksLikeTags(text) {
    const fields = text.replace(/^(?:positive )?prompt:\s*/i, '').split(/[,\n]+/)
        .map(s => s.trim().toLowerCase().replace(/^[(*\x60\s]+|(?::\d+(?:\.\d+)?)?[)*\x60.\s]+$/g, ''))
        .filter(Boolean);
    if (fields.length < 3) return false;
    const marker = /^(?:score[_ ]\d+(?:[_ ]up)?|source_(?:anime|pony|cartoon)|rating_\w+|masterpiece|best quality|highres|absurdres|\d+(?:girls?|boys?|women|men)|solo)$/;
    const hits = fields.slice(0, 10).filter(field => marker.test(field)).length;
    if (hits >= 2 || /^score_\d/.test(fields[0])) return true;
    if (/[.!?](?:\s|$)/.test(text)) return false;
    const short = fields.filter(field => field.split(/\s+/).length <= 3).length;
    return fields.length >= (hits ? 4 : 6) && short >= fields.length * 0.85;
}

window.generateLlmPrompt = async function() {
    // Capture the originating mode before discovery or generation can yield to a tab change.
    const mode = activeLlmMode;
    const state = llmState[mode];
    if (!state || state.busy) return;
    const idea = document.getElementById('llmInput').value.trim();
    if (!idea) return window.appAlert('Please enter an idea!');
    const history = state.history;
    const remember = state.persistent;
    state.busy = true;
    updateLlmButtonState();
    try {
        let { baseUrl, key, model } = getLlmConfig();
        if (!model) {
            if (!await connectToLlmService()) return;
            const linked = getLlmConfig();
            if (linked.baseUrl !== baseUrl || !linked.model) return;
            model = linked.model;
        }
        const user = { role: 'user', content: idea };
        const previous = remember && state.history === history &&
            state.server === baseUrl && state.model === model ? history : [];
        const prose = ['krea', 'flux', 'qwen'].includes(mode);
        const system = { role: 'system', content: LLM_SYSTEM_PROMPTS[mode] };
        const payload = {
            model, messages: [system, ...previous, user],
            temperature: prose ? 0.72 : 0.8, max_tokens: 300, top_p: 0.9,
            repetition_penalty: prose ? 1.12 : 1.2, stream: false
        };
        const headers = { 'Content-Type': 'application/json' };
        if (key) headers.Authorization = 'Bearer ' + key;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 180000);
        let data;
        try {
            data = await LlmMemory.chat(baseUrl, model, {
                headers, body: JSON.stringify(payload), signal: controller.signal,
                retryBody(reply) {
                    if (!prose || !llmLooksLikeTags(llmPromptText(reply))) return;
                    if (activeLlmMode === mode) document.getElementById('llmGenerateBtn').innerText = 'RETRYING...';
                    // Preserve the exact system prompt. Do not teach the model its rejected output.
                    const correction = { role: 'user', content: idea + '\n\nWrite one natural-language paragraph in complete sentences. Omit all score tags, quality tags and comma-separated tag lists.' };
                    const context = state.history === history ? previous : [];
                    return JSON.stringify({ ...payload, temperature: 0.35, messages: [system, ...context, correction] });
                }
            });
        } finally {
            clearTimeout(timer);
        }
        const result = llmPromptText(data);
        if (prose && llmLooksLikeTags(result)) {
            throw new Error('The model returned tags twice. Try rephrasing the idea or selecting another model.');
        }
        state.output = result;
        // A reset or opt-out during generation replaces the array. Never restore discarded context.
        if (remember && state.persistent && state.history === history) {
            state.history = [...previous, user, { role: 'assistant', content: result }].slice(-8);
            state.server = baseUrl;
            state.model = model;
        }
        if (activeLlmMode === mode) {
            document.getElementById('llmOutput').value = result;
            if (Toast) Toast.show({ text: 'Prompt generated', duration: 'short' });
        }
    } catch (e) {
        await window.appAlert(e.name === 'AbortError' ? 'The model timed out.' : e.message, { title: 'Generation Failed', danger: true });
    } finally {
        state.busy = false;
        updateLlmButtonState();
    }
};

// --- CONTROLNET (Inpaint + img2img) ---
// Populates both modes' Preprocessor/Model dropdowns from ControlNet's API (no-op if not installed). One shared mode list keeps the places below in step.
const CONTROLNET_MODES = ['inp', 'img2img', 'xl', 'flux', 'qwen', 'anima', 'krea'];

// A preprocessor list entry; Forge's "none" reads None, as in the other lists (the value stays "none").
function preprocessorOption(name) {
    return new Option(name === 'none' ? 'None' : name, name);
}

async function fetchControlNetOptions() {
    const controlNetHost = typeof HOST === 'string' ? HOST.trim() : '';
    if (!controlNetHost || controlNetHost.toLowerCase() === 'link first' || !isEngineConnected) return;

    const units = [0, 1, 2];
    const moduleEls = CONTROLNET_MODES.flatMap(m => units.map(u => document.getElementById(`${m}_cn_${u}_module`))).filter(Boolean);
    const modelEls = CONTROLNET_MODES.flatMap(m => units.map(u => document.getElementById(`${m}_cn_${u}_model`))).filter(Boolean);
    if (moduleEls.length === 0 && modelEls.length === 0) return;

    try {
        const [modRes, mdlRes] = await Promise.all([
            fetch(`${HOST}/controlnet/module_list`, { headers: getHeaders() }),
            fetch(`${HOST}/controlnet/model_list`, { headers: getHeaders() })
        ]);
        const modData = await modRes.json();
        const mdlData = await mdlRes.json();

        if (Array.isArray(modData.module_list)) {
            // Preprocessor "None" stays: it is a real choice (use the control image as given).
            moduleEls.forEach(sel => {
                sel.innerHTML = '';
                modData.module_list.forEach(name => sel.appendChild(preprocessorOption(name)));
            });
            // Kept so Control Type's "All" can restore the full list (specific types replace the options).
            window.controlNetFullModuleList = modData.module_list;
        }
        if (Array.isArray(mdlData.model_list)) {
            // "None" filtered out of the model list: "no model" isn't a useful choice while ControlNet is enabled.
            const modelsNoNone = mdlData.model_list.filter(name => name !== 'None');
            modelEls.forEach(sel => {
                sel.innerHTML = '';
                modelsNoNone.forEach(name => sel.appendChild(new Option(name, name)));
            });
            // Same reasoning as controlNetFullModuleList above.
            window.controlNetFullModelList = modelsNoNone;
        }

        if (typeof populateAdetailerControlNetModels === 'function') populateAdetailerControlNetModels();

        CONTROLNET_MODES.forEach(mode => {
            units.forEach(unit => {
                const moduleSel = document.getElementById(`${mode}_cn_${unit}_module`);
                const modelSel = document.getElementById(`${mode}_cn_${unit}_model`);
                const savedModule = localStorage.getItem(`bojro_${mode}_cn_${unit}_module`);
                const savedModel = localStorage.getItem(`bojro_${mode}_cn_${unit}_model`);
                if (moduleSel && savedModule && Array.from(moduleSel.options).some(o => o.value === savedModule)) moduleSel.value = savedModule;
                if (modelSel && savedModel && Array.from(modelSel.options).some(o => o.value === savedModel)) modelSel.value = savedModel;
                refreshControlNetParams(mode, unit);
                // Setting .value fires no 'change', so refresh each select's trigger button (as applyImg2imgPresetData()'s setIfExists()).
                if (typeof updateModelPickerTriggerText === 'function') {
                    updateModelPickerTriggerText(`${mode}_cn_${unit}_module`);
                    updateModelPickerTriggerText(`${mode}_cn_${unit}_model`);
                }
            });
        });
    } catch (e) {
        console.warn("ControlNet options fetch failed (extension may not be installed):", e);
    }
}

// ADetailer's own ControlNet integration (ad_controlnet_model etc, per pass, no separate script) reuses this model list (window.controlNetFullModelList). "None" is kept (it is the on/off state) and "Passthrough" is added (ADetailer's own value for using the settings outside ADetailer).
// Only models matching ADetailer's server-side validator are offered: ad_controlnet_model is regex-constrained to names containing certain keywords (or "None"), and a mismatch rejects the whole request. Filtering the choices prevents that.
// Also populates each pass's Preprocessor (ad_controlnet_module) from the live list (window.controlNetFullModuleList).
const ADETAILER_CN_MODEL_REGEX = /inpaint|tile|scribble|lineart|openpose|depth/i;
function populateAdetailerControlNetModels() {
    // Two independent guards, so a missing model list doesn't skip module population, or the reverse.
    const compatibleModels = Array.isArray(window.controlNetFullModelList)
        ? window.controlNetFullModelList.filter(name => ADETAILER_CN_MODEL_REGEX.test(name))
        : null;
    CONTROLNET_MODES.forEach(mode => {
        for (let n = 1; n <= 8; n++) {
            const sel = document.getElementById(`${mode}_adetailer_${n}_cn_model`);
            if (sel && compatibleModels) {
                const previousValue = sel.value;
                sel.innerHTML = '<option value="None" selected>None</option><option value="Passthrough">Passthrough</option>';
                compatibleModels.forEach(name => sel.appendChild(new Option(name, name)));
                const saved = localStorage.getItem(`bojro_${mode}_adetailer_${n}_cn_model`);
                if (saved && Array.from(sel.options).some(o => o.value === saved)) {
                    sel.value = saved;
                } else if (saved) {
                    // A saved value no longer offered is reset to a valid one through saveAdetailer(), so storage doesn't keep an invalid value that would be sent.
                    sel.value = 'None';
                    if (typeof saveAdetailer === 'function') saveAdetailer(mode);
                } else if (previousValue && Array.from(sel.options).some(o => o.value === previousValue)) {
                    sel.value = previousValue;
                }
                if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(`${mode}_adetailer_${n}_cn_model`);
            }

            const moduleSel = document.getElementById(`${mode}_adetailer_${n}_cn_module`);
            if (moduleSel && Array.isArray(window.controlNetFullModuleList)) {
                // No prepended "none": Forge's module list already includes it. data-pin-first="none" pins it to the top of the picker.
                const previousModuleValue = moduleSel.value;
                moduleSel.innerHTML = '';
                window.controlNetFullModuleList.forEach(name => moduleSel.appendChild(preprocessorOption(name)));
                const savedModule = localStorage.getItem(`bojro_${mode}_adetailer_${n}_cn_module`);
                if (savedModule && Array.from(moduleSel.options).some(o => o.value === savedModule)) {
                    moduleSel.value = savedModule;
                } else if (previousModuleValue && Array.from(moduleSel.options).some(o => o.value === previousModuleValue)) {
                    moduleSel.value = previousModuleValue;
                }
                if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(`${mode}_adetailer_${n}_cn_module`);
            }
        }
    });
}

// "Control Type" has no field on a ControlNet unit; it only filters Preprocessor/Model options and auto-selects a pair, using GET /controlnet/control_types.
async function fetchControlNetTypes() {
    const typeEls = CONTROLNET_MODES.flatMap(m => [0, 1, 2].map(u => document.getElementById(`${m}_cn_${u}_controltype`))).filter(Boolean);
    if (typeEls.length === 0) return;
    try {
        const res = await fetch(`${HOST}/controlnet/control_types`, { headers: getHeaders() });
        if (!res.ok) {
            console.warn(`Control Type fetch: server returned ${res.status} - the selector will only offer "All".`);
            return;
        }
        const data = await res.json();
        const types = data?.control_types;
        if (!types || typeof types !== 'object') {
            console.warn("Control Type fetch: response didn't have the expected control_types object - the selector will only offer \"All\".");
            return;
        }
        window.controlNetTypesData = types;

        const typeNames = ['All', ...Object.keys(types).filter(t => t.toLowerCase() !== 'all')];
        typeEls.forEach(sel => {
            const saved = localStorage.getItem(`bojro_${sel.id.replace('_controltype', '')}_controltype`) || 'All';
            sel.innerHTML = '';
            typeNames.forEach(name => sel.appendChild(new Option(name, name)));
            if (typeNames.includes(saved)) sel.value = saved;
        });
        console.log(`Control Type: fetched ${typeNames.length - 1} real types from the server.`);
    } catch (e) {
        console.warn("Control Type fetch failed - the selector will only offer \"All\".", e);
    }
}

// What each preprocessor uses, from Forge Neo's preprocessor definitions. Unlisted ones use Resolution, Control Mode and a model, with no sliders.
// Sliders: [label, min, max, default, step], sent as threshold_a/threshold_b.
const CN_PREPROCESSOR_SPECS = (() => {
    const noRes = { res: false };
    const clipVision = { res: false, controlMode: false };
    const reference = { res: false, controlMode: false, model: false, sliders: [['Style Fidelity', 0, 1, 0.5, 0.01]] };
    const leres = { sliders: [['Remove Near %', 0, 100, 0, 0.1], ['Remove Background %', 0, 100, 0, 0.1]] };
    const variation = ['Variation', 3, 32, 8, 1];
    return {
        'canny': { sliders: [['Low Threshold', 0, 256, 100, 1], ['High Threshold', 0, 256, 200, 1]] },
        'blur_gaussian': { sliders: [['Sigma', 0.01, 64, 9, 0.01]] },
        'depth_leres': leres,
        'depth_leres++': leres,
        'mediapipe_face': { sliders: [['Max Faces', 1, 10, 1, 1], ['Min Face Confidence', 0.01, 1, 0.5, 0.01]] },
        'mlsd': { sliders: [['MLSD Value Threshold', 0.01, 2, 0.1, 0.01], ['MLSD Distance Threshold', 0.01, 20, 0.1, 0.01]] },
        'normal_midas': { sliders: [['Normal Background Threshold', 0, 1, 0.4, 0.01]] },
        'scribble_xdog': { sliders: [['XDoG Threshold', 1, 64, 32, 1]] },
        'softedge_teed': { sliders: [['Safe Steps', 0, 10, 2, 1]] },
        'threshold': { sliders: [['Binarization Threshold', 0, 255, 127, 1]] },
        'tile_resample': noRes,
        'tile_colorfix': { res: false, sliders: [variation] },
        'tile_colorfix+sharp': { res: false, sliders: [variation, ['Sharpness', 0, 2, 1, 0.01]] },
        'inpaint_global_harmonious': noRes,
        'inpaint_only': noRes,
        'inpaint_only+lama': noRes,
        'inpaint_noobai': noRes,
        'reference_only': reference,
        'reference_adain': reference,
        'reference_adain+attn': reference,
        'CLIP-ViT-H (IPAdapter)': clipVision,
        'CLIP-ViT-bigG (IPAdapter)': clipVision,
        'InsightFace+CLIP-H (IPAdapter)': clipVision,
        'InsightFace (InstantID)': clipVision
    };
})();
function controlNetPreprocessorSpec(module) {
    let spec = CN_PREPROCESSOR_SPECS[module];
    if (!spec && /\((IPAdapter|InstantID)\)$/.test(module || '')) spec = { res: false, controlMode: false };
    spec = spec || {};
    return { res: spec.res !== false, controlMode: spec.controlMode !== false, model: spec.model !== false, sliders: spec.sliders || [] };
}

// Shows the unit's settings its preprocessor uses (Forge hides the rest). A new preprocessor's sliders start at its defaults.
window.refreshControlNetParams = function(mode, unit) {
    const P = `${mode}_cn_${unit}`;
    const moduleSel = document.getElementById(`${P}_module`);
    if (!moduleSel) return;
    const module = moduleSel.value || 'none';
    const spec = controlNetPreprocessorSpec(module);
    const setOff = (id, off) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = off;
        el.closest('.col')?.classList.toggle('cn-param-off', off);
    };
    setOff(`${P}_res`, !spec.res);
    setOff(`${P}_control_mode`, !spec.controlMode);
    setOff(`${P}_model`, !spec.model);

    // Before Forge's list loads, the select only holds "none": nothing is reset or remembered yet.
    const listLoaded = Array.isArray(window.controlNetFullModuleList);
    const moduleKey = `bojro_${P}_param_module`;
    const isNewModule = listLoaded && localStorage.getItem(moduleKey) !== module;
    ['thresh_a', 'thresh_b'].forEach((field, i) => {
        const input = document.getElementById(`${P}_${field}`);
        if (!input) return;
        const s = spec.sliders[i];
        input.closest('.cn-param-row')?.classList.toggle('hidden', !s);
        if (!s) return;
        const [label, min, max, def, step] = s;
        input.min = min; input.max = max; input.step = step;
        input.dataset.cnLabel = label;
        if (typeof input._cnRefresh === 'function') input._cnRefresh();
        let v = parseFloat(input.value);
        if (isNewModule || isNaN(v) || v < min || v > max) v = def;
        input.value = v;
        localStorage.setItem(`bojro_${P}_${field}`, v);
    });
    if (listLoaded) localStorage.setItem(moduleKey, module);
};

// Applies the selected Control Type's filtered lists (or restores the full lists for "All"); called from the select's onchange per mode and unit.
window.applyControlType = function(mode, unit) {
    const typeSel = document.getElementById(`${mode}_cn_${unit}_controltype`);
    const moduleSel = document.getElementById(`${mode}_cn_${unit}_module`);
    const modelSel = document.getElementById(`${mode}_cn_${unit}_model`);
    if (!typeSel || !moduleSel || !modelSel) return;

    localStorage.setItem(`bojro_${mode}_cn_${unit}_controltype`, typeSel.value);

    const restoreFull = () => {
        if (Array.isArray(window.controlNetFullModuleList)) {
            moduleSel.innerHTML = '';
            window.controlNetFullModuleList.forEach(name => moduleSel.appendChild(preprocessorOption(name)));
        }
        if (Array.isArray(window.controlNetFullModelList)) {
            modelSel.innerHTML = '';
            window.controlNetFullModelList.forEach(name => modelSel.appendChild(new Option(name, name)));
        }
    };

    const typeData = window.controlNetTypesData ? window.controlNetTypesData[typeSel.value] : null;
    if (typeSel.value === 'All' || !typeData) {
        restoreFull();
    } else {
        if (Array.isArray(typeData.module_list) && typeData.module_list.length > 0) {
            moduleSel.innerHTML = '';
            typeData.module_list.forEach(name => moduleSel.appendChild(preprocessorOption(name)));
            if (typeData.default_option && Array.from(moduleSel.options).some(o => o.value === typeData.default_option)) {
                moduleSel.value = typeData.default_option;
            }
        }
        if (Array.isArray(typeData.model_list) && typeData.model_list.length > 0) {
            const filteredNoNone = typeData.model_list.filter(name => name !== 'None');
            const useList = filteredNoNone.length > 0 ? filteredNoNone : typeData.model_list;
            modelSel.innerHTML = '';
            useList.forEach(name => modelSel.appendChild(new Option(name, name)));
            if (typeData.default_model && Array.from(modelSel.options).some(o => o.value === typeData.default_model)) {
                modelSel.value = typeData.default_model;
            }
        }
    }

    refreshControlNetParams(mode, unit);
    saveControlNet(mode);
    if (typeof updateModelPickerTriggerText === 'function') {
        updateModelPickerTriggerText(`${mode}_cn_${unit}_module`);
        updateModelPickerTriggerText(`${mode}_cn_${unit}_model`);
    }
}

// Control images per mode, separate from the source image; an empty unit falls back to the mode's source image (see buildJobFromUI). One image per unit. Built from CONTROLNET_MODES.
let controlNetImages = Object.fromEntries(CONTROLNET_MODES.map(m => [m, [null, null, null]]));

window.handleControlNetUpload = function(event, mode, unit) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
        applyControlNetImage(mode, unit, evt.target.result);
    };
    reader.readAsDataURL(file);
    event.target.value = '';
}

// Applies image data to a unit; shared with sendCurrentFsImageToControlNet() (engine.js), which has an image in hand. Same auto-enable and thumbnail/clear handling either way.
function applyControlNetImage(mode, unit, dataUrl) {
    controlNetImages[mode][unit] = dataUrl;
    // Uploading an image turns on ControlNet and this pass if either was off. Turning either off already clears the image (saveControlNet(), toggleControlNetMaster()).
    const masterEl = document.getElementById(`${mode}_cn_master`);
    const unitEnableEl = document.getElementById(`${mode}_cn_${unit}_enable`);
    if ((masterEl && !masterEl.checked) || (unitEnableEl && !unitEnableEl.checked)) {
        if (masterEl) masterEl.checked = true;
        if (unitEnableEl) unitEnableEl.checked = true;
        if (typeof saveControlNet === 'function') saveControlNet(mode);
    }
    const box = document.getElementById(`${mode}_cn_${unit}_uploadBox`);
    const label = document.getElementById(`${mode}_cn_${unit}_uploadLabel`);
    if (label) label.classList.add('hidden');
    if (box) {
        let thumb = document.getElementById(`${mode}_cn_${unit}_uploadThumb`);
        if (!thumb) {
            thumb = document.createElement('img');
            thumb.id = `${mode}_cn_${unit}_uploadThumb`;
            // Preview only: square/landscape images fill the box, portrait is capped at a square's height via max-height:100cqw (container-type:inline-size below), in CSS rather than measured pixels. No cropping.
            thumb.style.cssText = 'display:block; max-width:100%; max-height:100cqw; margin:0 auto; border-radius:4px;';
            box.appendChild(thumb);
        }
        // Shown from a copy the box's size (portrait capped at a square); dataUrl itself is what's sent.
        const boxW = Math.max(box.clientWidth, 0) || document.documentElement.clientWidth;
        showWithScreenCopy(thumb, dataUrl, boxW, boxW);
        thumb.classList.remove('hidden');
    }
    // The trash icon (a badge on the thumbnail) is hidden, not disabled, while there is no thumbnail.
    const clearBtn = document.getElementById(`${mode}_cn_${unit}_clearBtn`);
    if (clearBtn) {
        clearBtn.disabled = false;
        clearBtn.classList.remove('hidden');
    }
}

// Clears the uploaded control image and restores the empty upload box.
window.clearControlNetImage = function(mode, unit) {
    controlNetImages[mode][unit] = null;
    const label = document.getElementById(`${mode}_cn_${unit}_uploadLabel`);
    if (label) {
        label.innerHTML = '<i data-lucide="image-plus" width="16" height="16"></i>UPLOAD IMAGE';
        if (window.lucide) lucide.createIcons();
        label.classList.remove('hidden');
    }
    const thumb = document.getElementById(`${mode}_cn_${unit}_uploadThumb`);
    if (thumb) thumb.classList.add('hidden');
    const fileInput = document.getElementById(`${mode}_cn_${unit}_upload`);
    if (fileInput) fileInput.value = '';
    const clearBtn = document.getElementById(`${mode}_cn_${unit}_clearBtn`);
    if (clearBtn) {
        clearBtn.disabled = true;
        clearBtn.classList.add('hidden');
    }
}

// Switches which ControlNet unit's fields are shown (unit chip, 0-2), like selectAdetailerPass() (ui.js). Each unit's enable checkbox is independent of the one being viewed.
window.selectControlNetUnit = function(mode, unitNum) {
    for (let u = 0; u <= 2; u++) {
        const chip = document.getElementById(`${mode}-cn-unit-chip-${u}`);
        const fields = document.getElementById(`${mode}_cn_${u}_fields`);
        if (chip) chip.classList.toggle('active', u === unitNum);
        if (fields) fields.classList.toggle('hidden', u !== unitNum);
    }
}

window.saveControlNet = function(mode) {
    const fields = ['weight', 'resize', 'start', 'end', 'control_mode', 'module', 'model', 'res', 'thresh_a', 'thresh_b'];
    let anyEnabled = false;
    for (let u = 0; u <= 2; u++) {
        fields.forEach(f => {
            const el = document.getElementById(`${mode}_cn_${u}_${f}`);
            if (el) localStorage.setItem(`bojro_${mode}_cn_${u}_${f}`, el.value);
        });
        const enableEl = document.getElementById(`${mode}_cn_${u}_enable`);
        if (enableEl) {
            // Turning a unit's enable checkbox off clears its reference image. Compared against the stored value so it only fires on a real on-to-off change.
            const wasEnabled = localStorage.getItem(`bojro_${mode}_cn_${u}_enable`) === 'true';
            if (wasEnabled && !enableEl.checked && typeof clearControlNetImage === 'function') {
                clearControlNetImage(mode, u);
            }
            localStorage.setItem(`bojro_${mode}_cn_${u}_enable`, enableEl.checked);
            if (enableEl.checked) anyEnabled = true;
        }
    }
    // Keep the master switch in step when a unit is toggled (as saveAdetailer()'s masterEl sync, ui.js).
    const masterEl = document.getElementById(`${mode}_cn_master`);
    if (masterEl) masterEl.checked = anyEnabled;
}

// Master ControlNet switch: off disables every unit but remembers which were on; on restores them (first use: unit 0 only). Like toggleAdetailerMaster() (ui.js).
window.toggleControlNetMaster = function(mode, isOn) {
    if (isOn) {
        const remembered = localStorage.getItem(`bojro_${mode}_cn_remembered_enables`);
        const enables = remembered ? JSON.parse(remembered) : [true, false, false];
        for (let u = 0; u <= 2; u++) {
            const el = document.getElementById(`${mode}_cn_${u}_enable`);
            if (el) el.checked = !!enables[u];
        }
    } else {
        const current = [];
        for (let u = 0; u <= 2; u++) {
            const el = document.getElementById(`${mode}_cn_${u}_enable`);
            current.push(el ? el.checked : false);
        }
        if (current.some(v => v)) {
            localStorage.setItem(`bojro_${mode}_cn_remembered_enables`, JSON.stringify(current));
        }
        for (let u = 0; u <= 2; u++) {
            const el = document.getElementById(`${mode}_cn_${u}_enable`);
            if (el) el.checked = false;
        }
        // Turning ControlNet off at the master toggle clears every unit's reference image.
        if (typeof clearControlNetImage === 'function') {
            for (let u = 0; u <= 2; u++) clearControlNetImage(mode, u);
        }
    }
    saveControlNet(mode);
}

window.initControlNet = function() {
    fetchControlNetOptions();
    fetchControlNetTypes();
    CONTROLNET_MODES.forEach(mode => {
        // ControlNet always starts OFF at launch (control images live only in memory). Runs only at boot (initControlNet() has no other caller). The previous session's enabled units go into the master switch's "remembered enables" slot (toggleControlNetMaster()), only if something was on, so turning the master back on restores them. The stored enable flags are reset to match the screen.
        const previouslyEnabled = [0, 1, 2].map(u => localStorage.getItem(`bojro_${mode}_cn_${u}_enable`) === 'true');
        if (previouslyEnabled.some(v => v)) {
            localStorage.setItem(`bojro_${mode}_cn_remembered_enables`, JSON.stringify(previouslyEnabled));
        }
        for (let u = 0; u <= 2; u++) {
            const enableEl = document.getElementById(`${mode}_cn_${u}_enable`);
            if (enableEl) enableEl.checked = false;
            localStorage.setItem(`bojro_${mode}_cn_${u}_enable`, 'false');

            const loadVal = (id, def) => {
                const el = document.getElementById(`${mode}_cn_${u}_${id}`);
                const saved = localStorage.getItem(`bojro_${mode}_cn_${u}_${id}`);
                if (el && saved !== null) el.value = saved;
                else if (el && def !== undefined) el.value = def;
            };
            loadVal('weight', 1.0);
            loadVal('resize', 1);
            loadVal('start', 0.0);
            loadVal('end', 1.0);
            loadVal('control_mode', 0);
            loadVal('res', 512);
            loadVal('thresh_a');
            loadVal('thresh_b');
            refreshControlNetParams(mode, u);
        }

        const masterEl = document.getElementById(`${mode}_cn_master`);
        if (masterEl) masterEl.checked = false;

        if (typeof initGenericSectionClosed === 'function') {
            initGenericSectionClosed(`grp-${mode}-cn`, `arr-${mode}-cn`, `bojro_vis_${mode}_cn`);
            // vaete is Inpaint/img2img only (the main tabs have their own UI); skipped because initGenericSectionClosed() doesn't null-check.
            if (mode === 'inp' || mode === 'img2img') {
                initGenericSectionClosed(`grp-${mode}-vaete`, `arr-${mode}-vaete`, `bojro_vis_${mode}_vaete`);
            }
        }
    });
}

// --- IMG2IMG PRESETS ---
// Named bundles of the full img2img setup (model, VAE/TE, prompt/params, ADetailer, ControlNet), e.g. one per checkpoint.
const IMG2IMG_PRESETS_KEY = 'bojroImg2imgPresets';

function loadImg2imgPresets() {
    try {
        const raw = localStorage.getItem(IMG2IMG_PRESETS_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch (e) {
        return {};
    }
}

function saveImg2imgPresetsToStorage(presets) {
    localStorage.setItem(IMG2IMG_PRESETS_KEY, JSON.stringify(presets));
}

function collectImg2imgPresetData() {
    const val = (id) => document.getElementById(id)?.value;
    const checked = (id) => document.getElementById(id)?.checked || false;

    const adetailer = [];
    for (let n = 1; n <= 8; n++) {
        adetailer.push({
            enable: checked(`img2img_adetailer_${n}_enable`),
            model: val(`img2img_adetailer_${n}_model`),
            confidence: val(`img2img_adetailer_${n}_confidence`),
            denoise: val(`img2img_adetailer_${n}_denoise`),
            mask_blur: val(`img2img_adetailer_${n}_mask_blur`),
            padding: val(`img2img_adetailer_${n}_padding`)
        });
    }

    const controlnet = [];
    for (let u = 0; u <= 2; u++) {
        controlnet.push({
            enable: checked(`img2img_cn_${u}_enable`),
            module: val(`img2img_cn_${u}_module`),
            model: val(`img2img_cn_${u}_model`),
            weight: val(`img2img_cn_${u}_weight`),
            resize: val(`img2img_cn_${u}_resize`),
            start: val(`img2img_cn_${u}_start`),
            end: val(`img2img_cn_${u}_end`),
            control_mode: val(`img2img_cn_${u}_control_mode`)
        });
    }

    return {
        model: val('img2img_modelSelect'),
        vae: val('img2img_vae'),
        te: val('img2img_te'),
        prompt: val('inp_prompt'),
        negative: val('inp_neg'),
        steps: val('inp_steps'),
        cfg: val('inp_cfg'),
        sampler: val('inp_sampler'),
        scheduler: val('inp_scheduler'),
        denoise: val('denoisingStrength'),
        adetailer: adetailer,
        controlnet: controlnet
    };
}

// A preset's steps, CFG, sampler and schedule back in the fields (preset > LoRA > checkpoint).
function restoreImg2imgPresetSampling(data) {
    if (!data) return;
    const put = (id, value, isSelect) => {
        const el = document.getElementById(id);
        if (!el || value === undefined || value === null) return;
        if (isSelect && !Array.from(el.options).some(o => o.value === value)) return;
        el.value = value;
        if (isSelect && typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(id);
    };
    put('inp_steps', data.steps);
    put('inp_cfg', data.cfg);
    put('inp_sampler', data.sampler, true);
    put('inp_scheduler', data.scheduler, true);
    if (typeof updateNegPromptDimming === 'function') updateNegPromptDimming('inp');
    if (typeof saveInpaintModeState === 'function') saveInpaintModeState('img2img');
}

// Select fields are set only if the option still exists (a preset may reference a missing checkpoint/module).
function applyImg2imgPresetData(data) {
    if (!data) return;
    const setIfExists = (id, value) => {
        const el = document.getElementById(id);
        if (el && value !== undefined && Array.from(el.options || []).some(o => o.value === value)) {
            el.value = value;
            // Setting .value fires no 'change', so refresh model-picker-trigger buttons (ADetailer model, ControlNet module/model); a no-op for other fields.
            if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(id);
        }
    };
    const setVal = (id, value) => {
        const el = document.getElementById(id);
        if (el && value !== undefined) el.value = value;
    };
    const setChecked = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.checked = !!value;
    };

    setIfExists('img2img_modelSelect', data.model);
    setIfExists('img2img_vae', data.vae);
    setIfExists('img2img_te', data.te);
    setVal('inp_prompt', data.prompt);
    setVal('inp_neg', data.negative);
    setVal('inp_steps', data.steps);
    setVal('inp_cfg', data.cfg);
    setIfExists('inp_sampler', data.sampler);
    setIfExists('inp_scheduler', data.scheduler);
    setVal('denoisingStrength', data.denoise);
    const dv = document.getElementById('denoiseVal');
    if (dv && data.denoise !== undefined) dv.innerText = Number(data.denoise).toFixed(2);
    // Loads the preset's denoising value via setVal(), bypassing the thumb-only slider's drag handler, so resync the fake thumb.
    if (typeof syncThumbOnlySliderPosition === 'function') syncThumbOnlySliderPosition('denoisingStrength');

    (data.adetailer || []).forEach((unit, i) => {
        const n = i + 1;
        setChecked(`img2img_adetailer_${n}_enable`, unit.enable);
        setIfExists(`img2img_adetailer_${n}_model`, unit.model);
        setVal(`img2img_adetailer_${n}_confidence`, unit.confidence);
        setVal(`img2img_adetailer_${n}_denoise`, unit.denoise);
        setVal(`img2img_adetailer_${n}_mask_blur`, unit.mask_blur);
        setVal(`img2img_adetailer_${n}_padding`, unit.padding);
    });

    (data.controlnet || []).forEach((unit, u) => {
        setChecked(`img2img_cn_${u}_enable`, unit.enable);
        setIfExists(`img2img_cn_${u}_module`, unit.module);
        setIfExists(`img2img_cn_${u}_model`, unit.model);
        setVal(`img2img_cn_${u}_weight`, unit.weight);
        setVal(`img2img_cn_${u}_resize`, unit.resize);
        setVal(`img2img_cn_${u}_start`, unit.start);
        setVal(`img2img_cn_${u}_end`, unit.end);
        setVal(`img2img_cn_${u}_control_mode`, unit.control_mode);
        refreshControlNetParams('img2img', u);
    });

    // Persist the applied values into img2img's mode state too, so switching away and back shows them.
    if (typeof saveInpaintModeState === 'function') saveInpaintModeState('img2img');
    if (typeof saveAdetailer === 'function') saveAdetailer('img2img');
    // saveControlNet() needs a mode to build its element IDs from (it was called with none).
    if (typeof saveControlNet === 'function') saveControlNet('img2img');
    if (typeof saveSelection === 'function') {
        checkpointSelectionQuiet = true;
        try { saveSelection('img2img'); } finally { checkpointSelectionQuiet = false; }
        saveSelection('img2img_vae');
        saveSelection('img2img_te');
    }
    // Selecting its checkpoint applies the checkpoint's defaults and LoRA overrides; the preset's values win over both.
    restoreImg2imgPresetSampling(data);
    if (typeof updateNegPromptDimming === 'function') updateNegPromptDimming('inp');
}

// Re-applies the Sampler/Schedule/Steps/CFG overrides of the LoRAs in a mode's prompt (later LoRAs win), after checkpoint defaults.
function applyPromptLoraOverrides(mode) {
    const prompt = document.getElementById(`${mode}_prompt`)?.value || '';
    const configs = typeof loraConfigs !== 'undefined' ? loraConfigs : {};
    const all = (window.LoraManager && window.LoraManager.allLoras) || [];
    const fields = { overrideSampler: 'sampler', overrideScheduler: 'scheduler', overrideSteps: 'steps', overrideCfg: 'cfg' };
    let applied = false;
    for (const m of prompt.matchAll(/<lora:([^:>]+):[^>]*>/g)) {
        const alias = m[1].toLowerCase();
        const name = (all.find(l => (l.alias || l.name || '').toLowerCase() === alias) || {}).name;
        const key = name && configs[name] ? name : Object.keys(configs).find(k => k.toLowerCase() === alias);
        const cfg = key && configs[key];
        if (!cfg) continue;
        for (const k in fields) {
            const v = cfg[k];
            const el = document.getElementById(`${mode}_${fields[k]}`);
            if (v === undefined || v === null || v === '' || !el) continue;
            el.value = v;
            applied = true;
            if ((fields[k] === 'sampler' || fields[k] === 'scheduler') && typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(el.id);
            if (fields[k] === 'cfg' && typeof updateNegPromptDimming === 'function') updateNegPromptDimming(mode);
        }
    }
    if (applied && mode === 'inp' && typeof saveCurrentInpaintModeStateLive === 'function') saveCurrentInpaintModeStateLive();
    return applied;
}

// Which preset (if any) matches the current configuration exactly; at most one is active. Cleared by clearActiveImg2imgPresetIfMatchingField() when a captured setting changes.
let activeImg2imgPresetName = null;

// applyAllSavedDefaults() can overwrite watched fields without dispatching events; called after Load Default so the active border doesn't claim a stale match.
window.clearActiveImg2imgPreset = function() {
    if (!activeImg2imgPresetName) return;
    activeImg2imgPresetName = null;
    window.renderImg2imgPresetList();
}

// The preset the tab's settings match, if any (first A-Z): numbers as numbers, key order ignored, and an ADetailer pass
// or ControlNet unit that's off compared by its switch only.
function img2imgPresetKey(d) {
    const canon = v => {
        if (Array.isArray(v)) return v.map(canon);
        if (v && typeof v === 'object') {
            if (v.enable === false) return { enable: false };
            const o = {};
            Object.keys(v).sort().forEach(k => { if (k !== 'addedAt') o[k] = canon(v[k]); });
            return o;
        }
        if (v === undefined || v === null) return '';
        const t = String(v);
        return t.trim() !== '' && !isNaN(Number(t)) && /^-?[\d.]+$/.test(t.trim()) ? Number(t) : t;
    };
    return JSON.stringify(canon(d));
}
function matchingImg2imgPreset(presets) {
    const now = img2imgPresetKey(collectImg2imgPresetData());
    return Object.keys(presets).sort((a, b) => a.localeCompare(b)).find(n => img2imgPresetKey(presets[n]) === now) || null;
}

// ---- img2img Presets (7.4-checkpoint24): a list like the Style Manager's (favorites, sort, edit) and an editor window. ----
const PRESET_FAV_KEY = 'bojroPresetFavs';
// The favorites view stays while the app runs (as Styles').
let img2imgPresetFavOnly = false;
function presetFavs() { try { const v = JSON.parse(localStorage.getItem(PRESET_FAV_KEY) || '[]'); return new Set(Array.isArray(v) ? v : []); } catch (e) { return new Set(); } }
function savePresetFavs(set) { try { localStorage.setItem(PRESET_FAV_KEY, JSON.stringify([...set])); } catch (e) {} }
window.toggleImg2imgPresetFav = function(name) {
    const set = presetFavs();
    if (set.has(name)) set.delete(name); else set.add(name);
    savePresetFavs(set);
    window.renderImg2imgPresetList();
};
window.toggleImg2imgPresetFavOnly = function() {
    img2imgPresetFavOnly = !img2imgPresetFavOnly;
    window.renderImg2imgPresetList();
};
function paintImg2imgPresetFavOnly() {
    const b = document.getElementById('img2imgPresetFavOnly');
    if (!b) return;
    b.classList.toggle('on', img2imgPresetFavOnly);
    b.setAttribute('aria-pressed', img2imgPresetFavOnly ? 'true' : 'false');
    b.title = img2imgPresetFavOnly ? 'Show all' : 'Show favorites';
    const svg = b.querySelector('svg');
    if (svg) svg.setAttribute('fill', img2imgPresetFavOnly ? 'currentColor' : 'none');
}
// Clean checkpoint name (splitCheckpointDisplayName(), modelpicker.js) rather than the raw stored value.
const presetCheckpointName = raw => (raw && typeof splitCheckpointDisplayName === 'function' ? splitCheckpointDisplayName(raw).primary : (raw || ''));

window.renderImg2imgPresetList = function() {
    const presets = loadImg2imgPresets();
    const container = document.getElementById('img2imgPresetList');
    const rawQuery = document.getElementById('img2imgPresetSearch')?.value || '';
    const query = searchQuery(rawQuery);
    const clearBtn = document.getElementById('img2imgPresetSearchClear');
    if (clearBtn) clearBtn.classList.toggle('hidden', !rawQuery);
    paintImg2imgPresetFavOnly();
    if (window.ListSort) ListSort.paint(document.getElementById('img2imgPresetSortBtn'), 'preset');

    const allNames = Object.keys(presets);
    if (allNames.length === 0) {
        container.innerHTML = `<div class="empty-note" style="padding:15px;">No presets saved yet</div>`;
        return;
    }
    // None loaded since the settings last changed (an opened image, a restart): light one the settings match.
    if (!activeImg2imgPresetName) activeImg2imgPresetName = matchingImg2imgPreset(presets);
    const favs = presetFavs();
    let names = searchFilter(allNames, name => [name], query);
    if (img2imgPresetFavOnly) names = names.filter(n => favs.has(n));
    // A-Z, or the sort button's order (added: when saved; used: when loaded).
    names.sort(window.ListSort
        ? ListSort.compare('preset', { name: n => n, key: n => n.toLowerCase(), added: n => Number((presets[n] || {}).addedAt) || 0 })
        : (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

    if (names.length === 0) {
        container.innerHTML = `<div class="empty-note" style="padding:15px;">${img2imgPresetFavOnly && !rawQuery ? 'No favorite presets' : 'No presets match your search'}</div>`;
        return;
    }

    container.innerHTML = '';
    names.forEach(name => {
        const isActive = name === activeImg2imgPresetName, fav = favs.has(name);
        // The checkpoint, then chips: denoise, steps, CFG, and ADetailer (xN) / ControlNet when on.
        const p = presets[name] || {};
        const onCount = list => (Array.isArray(list) ? list : []).filter(u => u && u.enable).length;
        const ad = onCount(p.adetailer), cn = onCount(p.controlnet);
        const chips = [p.denoise ? `DN ${p.denoise}` : '', p.steps ? `S ${p.steps}` : '', p.cfg ? `CFG ${p.cfg}` : ''].filter(Boolean)
            .map(c => `<span class="pt-chip">${escapeHtmlAttr(c)}</span>`).join('')
            + (ad ? `<span class="pt-chip on">AD${ad > 1 ? '×' + ad : ''}</span>` : '') + (cn ? `<span class="pt-chip on">CN${cn > 1 ? '×' + cn : ''}</span>` : '');
        const div = document.createElement('div');
        div.className = `lora-item-row style-row preset-row${isActive ? ' active' : ''}`;
        div.innerHTML = `
            <div class="lora-item-info st-info">
                <div class="lora-item-name st-name"><span class="st-main">${escapeHtmlAttr(name)}</span></div>
                <div class="pt-model">${escapeHtmlAttr(presetCheckpointName(p.model) || 'No checkpoint')}</div>
                <div class="pt-chips">${chips}</div>
            </div>
            <div class="lora-star-toggle-stack">
                <button class="lora-btn-star st-fav preset-fav-btn${fav ? ' on' : ''}" title="Favorite" aria-label="Favorite" aria-pressed="${fav}"><i data-lucide="star" width="24" height="24" ${fav ? 'fill="currentColor"' : ''}></i></button>
                <button class="lora-btn-action preset-edit-btn" title="Edit" aria-label="Edit"><i data-lucide="pencil" width="16" height="16"></i></button>
            </div>
        `;
        // Real closures rather than inline onclick strings (preset names with apostrophes).
        div.onclick = () => window.loadImg2imgPreset(name);
        div.querySelector('.preset-fav-btn').onclick = (event) => {
            event.stopPropagation();
            window.toggleImg2imgPresetFav(name);
        };
        div.querySelector('.preset-edit-btn').onclick = (event) => {
            event.stopPropagation();
            window.openImg2imgPresetEditor(name);
        };
        container.appendChild(div);
    });

    if (window.lucide) lucide.createIcons();
    fitImg2imgPresetListHeight();
}
// As many whole cards as fit on screen (ui.js).
function fitImg2imgPresetListHeight() {
    const list = document.getElementById('img2imgPresetList');
    // One card fewer than fit, as the Style Manager.
    if (list && typeof fitListToWholeRows === 'function') fitListToWholeRows(list, list.querySelectorAll(':scope > .preset-row'), 1, 0, 1);
}

window.clearImg2imgPresetSearch = function() {
    const searchEl = document.getElementById('img2imgPresetSearch');
    if (!searchEl) return;
    searchEl.value = '';
    window.renderImg2imgPresetList();
}

window.openImg2imgPresetModal = function() {
    // The search is kept from the last time this session (the app starts with it empty).
    const searchEl = document.getElementById('img2imgPresetSearch');
    if (searchEl) searchEl.value = lastImg2imgPresetSearch;
    window.renderImg2imgPresetList();
    document.getElementById('img2imgPresetModal').classList.remove('hidden');
    if (typeof lockBodyScroll === 'function') lockBodyScroll();
    fitImg2imgPresetListHeight();
}

let lastImg2imgPresetSearch = '';
window.closeImg2imgPresetModal = function() {
    lastImg2imgPresetSearch = document.getElementById('img2imgPresetSearch')?.value || '';
    window.closeImg2imgPresetEditor();
    document.getElementById('img2imgPresetModal').classList.add('hidden');
    if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
}

// A loaded preset's active border clears when any captured setting changes. Delegated on #view-inp, checked against the fields collectImg2imgPresetData() reads; applyImg2imgPresetData() dispatches no events, so loading doesn't clear it.
const IMG2IMG_PRESET_FIELD_IDS = new Set([
    'img2img_modelSelect', 'img2img_vae', 'img2img_te',
    'inp_prompt', 'inp_neg', 'inp_steps', 'inp_cfg', 'inp_sampler', 'inp_scheduler',
    'denoisingStrength'
]);
function isImg2imgPresetField(id) {
    if (!id) return false;
    if (IMG2IMG_PRESET_FIELD_IDS.has(id)) return true;
    if (id.startsWith('img2img_adetailer_')) return true;
    if (id.startsWith('img2img_cn_')) return true;
    return false;
}
function clearActiveImg2imgPresetIfMatchingField(e) {
    if (!activeImg2imgPresetName) return;
    if (!isImg2imgPresetField(e.target && e.target.id)) return;
    activeImg2imgPresetName = null;
    window.renderImg2imgPresetList();
}
document.addEventListener('DOMContentLoaded', () => {
    const container = document.getElementById('view-inp');
    if (container) {
        container.addEventListener('input', clearActiveImg2imgPresetIfMatchingField);
        container.addEventListener('change', clearActiveImg2imgPresetIfMatchingField);
    }
});

window.loadImg2imgPreset = function(name) {
    const presets = loadImg2imgPresets();
    if (!presets[name]) return;
    applyImg2imgPresetData(presets[name]);
    // applyImg2imgPresetData() sets selects without 'change', so refresh their trigger buttons.
    if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
    // Tapping a preset tile enables it in place (like the Style Manager) rather than closing the modal.
    activeImg2imgPresetName = name;
    // For the sort button's RECENTLY USED and MOST USED.
    if (window.ListSort && ListSort.used) ListSort.used('preset', name.toLowerCase());
    window.renderImg2imgPresetList();
    if (Toast) Toast.show({ text: `Loaded "${name}"`, duration: 'short' });
}

// ---- the editor: a new preset is filled from the tab; an existing one's steps, CFG, denoise, prompt and negative can be
// changed here, and the rest is shown (USE CURRENT SETTINGS replaces it all). ----
let presetEd = null; // { orig: name or null (new), data, open: { ad, cn } }
const presetEdEl = id => document.getElementById(id);
window.openImg2imgPresetEditor = function(name) {
    const presets = loadImg2imgPresets();
    if (name && !presets[name]) return;
    presetEd = { orig: name || null, data: JSON.parse(JSON.stringify(name ? presets[name] : collectImg2imgPresetData())), open: {} };
    presetEdEl('img2imgPresetEdTitle').textContent = name ? 'Edit Preset' : 'New Preset';
    presetEdEl('img2imgPresetEdDelete').classList.toggle('hidden', !name);
    presetEdEl('img2imgPresetEdName').value = name || '';
    fillImg2imgPresetEditor();
    presetEdEl('img2imgPresetEditor').classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
    if (!name) setTimeout(() => presetEdEl('img2imgPresetEdName').focus(), 50);
};
window.closeImg2imgPresetEditor = function() {
    presetEd = null;
    presetEdEl('img2imgPresetEditor')?.classList.add('hidden');
};
function fillImg2imgPresetEditor() {
    const d = presetEd.data, put = (id, v) => { presetEdEl(id).value = v === undefined || v === null ? '' : String(v); };
    put('img2imgPresetEdSteps', d.steps);
    put('img2imgPresetEdCfg', d.cfg);
    put('img2imgPresetEdDenoise', d.denoise);
    put('img2imgPresetEdPrompt', d.prompt);
    put('img2imgPresetEdNeg', d.negative);
    ['img2imgPresetEdPrompt', 'img2imgPresetEdNeg'].forEach(id => presetEdEl(id).dispatchEvent(new Event('input', { bubbles: true })));
    paintImg2imgPresetSummary();
}
// What else the preset holds. Several ADetailer passes or ControlNet units: the first, "+N", and a row that opens.
function paintImg2imgPresetSummary() {
    const d = presetEd.data, esc = escapeHtmlAttr;
    const CHEV = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
    const row = (k, v, dim) => `<div class="pe-row"><span class="pe-k">${k}</span><span class="pe-v${dim ? ' dim' : ''}">${esc(v)}</span></div>`;
    const multi = (key, label, units, head, line) => {
        if (!units.length) return row(label, 'Off', true);
        if (units.length === 1) return row(label, head(units[0]));
        const open = !!presetEd.open[key];
        return `<div class="pe-row pe-multi${open ? ' open' : ''}" data-k="${key}" role="button" aria-expanded="${open}"><span class="pe-k">${label}</span><span class="pe-v">${esc(head(units[0]))} <span class="pe-more">+${units.length - 1}</span>${CHEV}</span></div>`
            + (open ? `<div class="pe-units">${units.map((u, i) => `<div><b>${i + 1}</b> ${esc(head(u))} <span class="dim">${esc(line(u))}</span></div>`).join('')}</div>` : '');
    };
    const on = list => (Array.isArray(list) ? list : []).filter(u => u && u.enable);
    const bare = m => String(m || '').replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, '').replace(/\.(pt|pth|safetensors|ckpt|bin|onnx)$/i, '');
    const parts = (...xs) => xs.filter(x => x !== undefined && x !== null && x !== '').join(' • ');
    presetEdEl('img2imgPresetEdSummary').innerHTML =
        row('Checkpoint', presetCheckpointName(d.model) || 'None', !d.model)
        + row('VAE • Text encoder', parts(d.vae || 'Automatic', d.te || 'none'), !d.vae && !d.te)
        + row('Sampler • Schedule', parts(d.sampler || 'Default', d.scheduler || 'Automatic'))
        + multi('ad', 'ADetailer', on(d.adetailer), u => bare(u.model) || '?', u => ['', u.confidence ? `conf ${u.confidence}` : '', u.denoise ? `denoise ${u.denoise}` : ''].filter((x, i) => i === 0 || x).join(' • '))
        + multi('cn', 'ControlNet', on(d.controlnet), u => parts(u.module, bare(u.model)) || '?', u => (u.weight ? ` • weight ${u.weight}` : ''));
    presetEdEl('img2imgPresetEdSummary').querySelectorAll('.pe-multi').forEach(r => {
        r.onclick = () => { presetEd.open[r.dataset.k] = !presetEd.open[r.dataset.k]; paintImg2imgPresetSummary(); };
    });
}
window.takeImg2imgPresetFromTab = function() {
    if (!presetEd) return;
    const added = presetEd.data.addedAt;
    presetEd.data = collectImg2imgPresetData();
    if (added) presetEd.data.addedAt = added;
    fillImg2imgPresetEditor();
    if (Toast) Toast.show({ text: "Took the tab's settings", duration: 'short' });
};
// Number boxes fix themselves when changed: steps a whole number from 1, CFG from 0, denoise 0 to 1; empty or not a
// number keeps the old.
function presetEdNumber(id, old, fix) {
    const raw = presetEdEl(id).value.trim(), n = Number(raw);
    // Unchanged: as it was (the tab's "7.0" stays "7.0").
    if (old !== undefined && old !== null && raw === String(old)) return old;
    return raw !== '' && Number.isFinite(n) ? String(fix(n)) : (old === undefined ? old : String(old));
}
window.saveImg2imgPresetEditor = async function() {
    if (!presetEd) return;
    const name = presetEdEl('img2imgPresetEdName').value.trim();
    if (!name) {
        if (Toast) Toast.show({ text: 'Enter a preset name first', duration: 'short' });
        return;
    }
    const presets = loadImg2imgPresets(), orig = presetEd.orig;
    if (name !== orig && presets[name] && !(await window.appConfirm(`A preset called "${name}" is already saved.`, { title: 'Replace Preset?', okText: 'REPLACE', danger: true }))) return;
    if (!presetEd) return;
    const d = presetEd.data;
    d.steps = presetEdNumber('img2imgPresetEdSteps', d.steps, n => Math.max(1, Math.round(n)));
    d.cfg = presetEdNumber('img2imgPresetEdCfg', d.cfg, n => Math.max(0, Math.round(n * 10) / 10));
    d.denoise = presetEdNumber('img2imgPresetEdDenoise', d.denoise, n => Math.min(1, Math.max(0, Math.round(n * 100) / 100)));
    d.prompt = presetEdEl('img2imgPresetEdPrompt').value;
    d.negative = presetEdEl('img2imgPresetEdNeg').value;
    if (!d.addedAt) d.addedAt = Date.now();
    if (orig && orig !== name) {
        delete presets[orig];
        const favs = presetFavs();
        if (favs.delete(orig)) { favs.add(name); savePresetFavs(favs); }
        if (activeImg2imgPresetName === orig) activeImg2imgPresetName = name;
    }
    presets[name] = d;
    saveImg2imgPresetsToStorage(presets);
    // Active when it matches the tab's settings (as saving the current settings always made it).
    const { addedAt, ...rest } = d;
    if (JSON.stringify(rest) === JSON.stringify(collectImg2imgPresetData())) {
        activeImg2imgPresetName = name;
        // restoreInpaintModeState() reads a per-mode snapshot: refresh it, then the fields saving the selection re-applies.
        if (typeof saveInpaintModeState === 'function') saveInpaintModeState('img2img');
        if (typeof saveAdetailer === 'function') saveAdetailer('img2img');
        if (typeof saveControlNet === 'function') saveControlNet('img2img');
        if (typeof saveSelection === 'function') {
            saveSelection('img2img');
            saveSelection('img2img_vae');
            saveSelection('img2img_te');
        }
        restoreImg2imgPresetSampling(d);
    } else if (activeImg2imgPresetName === name) activeImg2imgPresetName = null;
    window.closeImg2imgPresetEditor();
    window.renderImg2imgPresetList();
    if (Toast) Toast.show({ text: orig ? `Updated "${name}"` : `Saved "${name}"`, duration: 'short' });
};
window.deleteImg2imgPresetFromEditor = async function() {
    if (!presetEd || !presetEd.orig) return;
    const name = presetEd.orig;
    if (!(await window.deleteImg2imgPreset(name))) return;
    window.closeImg2imgPresetEditor();
};

// After asking; true when deleted (its favorite goes too).
window.deleteImg2imgPreset = async function(name) {
    if (!(await window.appConfirm(`Delete preset "${name}"?`, { title: 'Delete Preset', okText: 'DELETE', danger: true }))) return false;
    const presets = loadImg2imgPresets();
    delete presets[name];
    saveImg2imgPresetsToStorage(presets);
    const favs = presetFavs();
    if (favs.delete(name)) savePresetFavs(favs);
    if (activeImg2imgPresetName === name) activeImg2imgPresetName = null;
    window.renderImg2imgPresetList();
    if (Toast) Toast.show({ text: `Deleted "${name}"`, duration: 'short' });
    return true;
}

window.exportImg2imgPresets = async function() {
    const presets = loadImg2imgPresets();
    if (Object.keys(presets).length === 0) {
        if (Toast) Toast.show({ text: 'No presets to export', duration: 'short' });
        return;
    }
    // Labelled like a settings backup (backupAppSettings(), cfg.js), so import can tell it's one of ours.
    const json = JSON.stringify({
        app: 'Resolver',
        type: 'img2img-presets',
        appVersion: typeof APP_VERSION !== 'undefined' ? APP_VERSION : undefined,
        exportedAt: new Date().toISOString(),
        presets,
        ...(localStorage.getItem(PRESET_FAV_KEY) ? { extras: { [PRESET_FAV_KEY]: localStorage.getItem(PRESET_FAV_KEY) } } : {})
    }, null, 2);
    // resolver-presets-YYYYMMDDHHMMSS.json, stamped as settings backups are (cfg.js).
    const iso = new Date().toISOString();
    const fileName = `resolver-presets-${iso.slice(0, 10).replace(/-/g, '')}${iso.slice(11, 19).replace(/:/g, '')}.json`;

    try {
        const isNative = window.Capacitor && window.Capacitor.isNative;
        if (isNative && window.Capacitor.Plugins.Filesystem) {
            const Filesystem = window.Capacitor.Plugins.Filesystem;
            await Filesystem.writeFile({
                path: fileName,
                data: json,
                directory: 'DOCUMENTS',
                encoding: 'utf8'
            });
            if (Toast) Toast.show({ text: 'Saved to Documents', duration: 'long' });
        } else {
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            link.click();
            URL.revokeObjectURL(url);
        }
    } catch (e) {
        await window.appAlert("Export failed: " + e.message, { title: 'Export Failed', danger: true });
    }
}

// The presets in an exported file, or null: the labelled format, or an older unlabelled one whose entries all look
// like presets (collectImg2imgPresetData()). Used by Restore (backup.js).
function img2imgPresetsFromFile(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { return null; }
    const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
    const PRESET_FIELDS = ['model', 'vae', 'te', 'prompt', 'negative', 'steps', 'cfg', 'sampler', 'scheduler', 'denoise'];
    const looksLikePreset = p => isObj(p)
        && PRESET_FIELDS.some(k => k in p)
        && PRESET_FIELDS.every(k => !(k in p) || p[k] === null || ['string', 'number'].includes(typeof p[k]))
        && ['adetailer', 'controlnet'].every(k => !(k in p) || Array.isArray(p[k]));
    let presets;
    if (isObj(data) && data.app === 'Resolver') {
        if (data.type !== 'img2img-presets') return null; // e.g. a settings backup
        presets = data.presets;
    } else {
        presets = data;
    }
    if (!isObj(presets)) return null;
    const entries = Object.values(presets);
    return entries.length && entries.every(looksLikePreset) ? presets : null;
}

// BOJRO DEV POWER (PC Server companion app: wake/kill signals)
// Requires the separate "Bojro Dev Power" PC Server app running and reachable; plain POST requests matching its routes (bojro_app.py).

window.sendPowerSignal = async function() {
    const btn = document.getElementById('power-btn-mini');

    // Use centralized configuration if available
    let serverUrl;
    if (connectionConfig.baseIp) {
        serverUrl = buildWakeUrl();
    } else {
        serverUrl = localStorage.getItem('bojro_power_ip');
    }

    if (!serverUrl) {
        await window.appAlert("Please set the PC Server IP in settings first!");
        if (typeof switchTab === 'function') switchTab('cfg');
        return;
    }

    if (btn) btn.classList.add('active');

    if (Toast) Toast.show({
        text: 'Sending Wake Signal...',
        duration: 'short'
    });

    try {
        const targetUrl = `${serverUrl}/power`;

        const res = await fetch(targetUrl, {
            method: 'POST'
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        if (Toast) Toast.show({
            text: 'Signal Sent! Starting Services...',
            duration: 'long'
        });

        setTimeout(() => {
            if (btn) btn.classList.remove('active');
        }, 3000);

    } catch (error) {
        console.error(error);
        if (Toast) Toast.show({
            text: /^HTTP \d+/.test(error?.message) ? `The PC server answered ${error.message}` : 'Signal Sent (Or Check Connection)',
            duration: 'short'
        });
        if (btn) btn.classList.remove('active');
    }
}

window.sendStopSignal = async function() {
    const btn = document.getElementById('kill-btn-mini');

    // Resolve URL using exact same priority as Wake button
    let serverUrl;
    if (connectionConfig.baseIp) {
        serverUrl = buildWakeUrl();
    } else {
        serverUrl = localStorage.getItem('bojro_power_ip');
    }

    if (!serverUrl) {
        await window.appAlert("Please set the PC Server IP in settings first!");
        if (typeof switchTab === 'function') switchTab('cfg');
        return;
    }

    if (btn) btn.classList.add('active');

    if (Toast) Toast.show({
        text: 'Sending KILL Signal...',
        duration: 'short'
    });

    try {
        // Simple POST to /power/off (bojro_app.py) with no headers, so there is no CORS preflight.
        const targetUrl = `${serverUrl}/power/off`;

        const res = await fetch(targetUrl, {
            method: 'POST'
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        if (Toast) Toast.show({
            text: 'System Halted Successfully',
            duration: 'short'
        });

        setTimeout(() => {
            if (btn) btn.classList.remove('active');
        }, 1000);

    } catch (error) {
        console.error(error);
        if (Toast) Toast.show({
            text: /^HTTP \d+/.test(error?.message) ? `The PC server answered ${error.message}` : 'Signal Sent (Or Check Connection)',
            duration: 'short'
        });
        if (btn) btn.classList.remove('active');
    }
}

// PWK (Partial Wake/Kill): starts or kills one service (Forge/ComfyUI/LM Studio) rather than the whole machine.
window.sendServiceSignal = async function(service, action) {
    let serverUrl;
    if (typeof buildWakeUrl === 'function' && connectionConfig.baseIp) {
        serverUrl = buildWakeUrl();
    } else {
        serverUrl = localStorage.getItem('bojro_power_ip');
    }

    if (!serverUrl) {
        await window.appAlert("Please set the PC Server IP in settings first!");
        if (typeof switchTab === 'function') switchTab('cfg');
        return;
    }

    // Targets IDs like: btn-forge-on, btn-comfy-off
    const btnId = `btn-${service}-${action}`;
    const btn = document.getElementById(btnId);
    if (btn) {
        btn.classList.add('active');
        btn.style.opacity = "0.5";
    }

    const serviceNames = {
        'forge': 'SD Forge',
        'comfy': 'ComfyUI',
        'lm': 'LM Studio'
    };
    const displayName = serviceNames[service] || service.toUpperCase();
    const displayAction = action === 'on' ? 'STARTING' : 'KILLING';

    if (Toast) Toast.show({
        text: `${displayAction} ${displayName}...`,
        duration: 'short'
    });

    try {
        // Matches Python routes: /power/forge/on, /power/lm/off, etc.
        const endpoint = `${serverUrl}/power/${service}/${action}`;

        const res = await fetch(endpoint, {
            method: 'POST'
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        if (Toast) Toast.show({
            text: `${displayName} ${action === 'on' ? 'Started' : 'Killed'}`,
            duration: 'short'
        });
    } catch (error) {
        console.error(error);
        if (Toast) Toast.show({
            text: /^HTTP \d+/.test(error && error.message) ? `The PC server answered ${error.message}` : 'Signal Sent (Or Check Connection)',
            duration: 'short'
        });
    } finally {
        setTimeout(() => {
            if (btn) {
                btn.classList.remove('active');
                btn.style.opacity = "1";
            }
        }, 1000);
    }
}
