// -----------------------------------------------------------
// CONFIGURATION & SETTINGS PAGE LOGIC
// -----------------------------------------------------------

// Load configuration from localStorage
function loadConnectionConfig() {
    const saved = localStorage.getItem('bojroConnectionConfig');
    if (saved) {
        try { const v = JSON.parse(saved); if (v && typeof v === 'object') connectionConfig = { ...connectionConfig, ...v }; } catch (e) {}
    }
    
    // 1. Load Local Inputs
    if (document.getElementById('cfgBaseIp')) document.getElementById('cfgBaseIp').value = connectionConfig.baseIp || '';
    if (document.getElementById('cfgPortWebUI')) document.getElementById('cfgPortWebUI').value = connectionConfig.portWebUI || 7860;
    if (document.getElementById('cfgPortLlm')) document.getElementById('cfgPortLlm').value = connectionConfig.portLlm || 1234;
    if (document.getElementById('cfgPortComfy')) document.getElementById('cfgPortComfy').value = connectionConfig.portComfy || 8188;
    // Bojro Dev Power (PC Server wake/kill signals), a separate optional companion app; restored independently of the Forge connection.
    if (document.getElementById('cfgPortWake')) document.getElementById('cfgPortWake').value = connectionConfig.portWake || 5000;

    // 2. Load External Inputs
    if (document.getElementById('extUrlForge')) document.getElementById('extUrlForge').value = connectionConfig.extForge || '';
    ComfyRemote.load(connectionConfig);
    if (document.getElementById('extUrlWake')) document.getElementById('extUrlWake').value = connectionConfig.extWake || '';
    
    // Cloudflare inputs
    if (document.getElementById('cfgCloudflareSwitch')) {
        document.getElementById('cfgCloudflareSwitch').checked = connectionConfig.isCloudflare || false;
        toggleCloudflareUI();
    }
    if (document.getElementById('cfgCfClientId')) document.getElementById('cfgCfClientId').value = connectionConfig.cfClientId || '';
    if (document.getElementById('cfgCfClientSecret')) document.getElementById('cfgCfClientSecret').value = connectionConfig.cfClientSecret || '';
    
    // 3. Update Toggle Switch
    const elMode = document.getElementById('cfgModeSwitch');
    if (elMode) {
        elMode.checked = connectionConfig.isRemote || false;
        elMode.addEventListener('change', toggleConnectionModeUI);
        toggleConnectionModeUI(); 
    }
    // Saac
    const saacEnabled = localStorage.getItem('bojroSaacEnabled') === 'true';
    const saacBtn = document.getElementById('btn-saac-trigger');
    if(saacBtn) {
        if(saacEnabled) saacBtn.classList.remove('hidden');
        else saacBtn.classList.add('hidden');
    }
    const saacSwitch = document.getElementById('cfgSaacSwitch');
    if(saacSwitch) saacSwitch.checked = saacEnabled;

    // LoRA variant thumbnails, read into memory once the app is idle (loravariants.js).
    if (window.LoraVariants) window.LoraVariants.preload();

    // Additional Upscale Features (GFPGAN/CodeFormer blend fields): off by default (legacy parameters Forge Neo no longer shows).
    const upscaleExpEnabled = localStorage.getItem('bojroUpscaleExpEnabled') === 'true';
    const upscaleExpSwitch = document.getElementById('cfgUpscaleExpSwitch');
    if (upscaleExpSwitch) upscaleExpSwitch.checked = upscaleExpEnabled;
    document.getElementById('upscaleExpFields')?.classList.toggle('hidden', !upscaleExpEnabled);

    // Never OOM (Tiled VAE Decode / UNet Always Offload): off by default; shown or hidden as one unit via .neveroom-box.
    const neverOomEnabled = localStorage.getItem('bojroNeverOomVisible') === 'true';
    const neverOomSwitch = document.getElementById('cfgNeverOomSwitch');
    if (neverOomSwitch) neverOomSwitch.checked = neverOomEnabled;
    document.querySelectorAll('.neveroom-box').forEach(el => el.classList.toggle('hidden', !neverOomEnabled));

    // Show Magic Prompt (on by default; stored as the hidden state).
    const hideMagicPrompt = localStorage.getItem('bojroHideMagicPrompt') === 'true';
    const showMagicPromptSwitch = document.getElementById('cfgShowMagicPromptSwitch');
    if (showMagicPromptSwitch) showMagicPromptSwitch.checked = !hideMagicPrompt;
    document.body.classList.toggle('hide-magic-prompt', hideMagicPrompt);

    // Show model hints (on by default; stored as the hidden state).
    const hideModelHints = localStorage.getItem('bojroHideModelHints') === 'true';
    const showModelHintsSwitch = document.getElementById('cfgShowModelHintsSwitch');
    if (showModelHintsSwitch) showModelHintsSwitch.checked = !hideModelHints;
    // Show UI hints (the model lines among them); the old Show model hints setting now names the GENERATE buttons only.
    const hideUiHints = localStorage.getItem('bojroHideUiHints') === 'true';
    const uiHintsSwitch = document.getElementById('cfgShowUiHintsSwitch');
    if (uiHintsSwitch) uiHintsSwitch.checked = !hideUiHints;
    document.body.classList.toggle('no-ui-hints', hideUiHints);
    if (typeof updateGenerateButtonLabel === 'function') updateGenerateButtonLabel();

    // Update Notifications: on or absent (default) runs the launch update check and notice board; stored as the OFF state.
    const updateNoticesSwitch = document.getElementById('cfgUpdateNoticesSwitch');
    if (updateNoticesSwitch) updateNoticesSwitch.checked = localStorage.getItem('bojroUpdateNoticesOff') !== 'true';

    // Low Bits rows under the checkpoint (off by default; set in the Checkpoint Manager).
    const showLowBits = localStorage.getItem('bojroShowLowBitsRows') === 'true';
    const showLowBitsSwitch = document.getElementById('cfgShowLowBitsSwitch');
    if (showLowBitsSwitch) showLowBitsSwitch.checked = showLowBits;
    applyLowBitsRowsVisible(showLowBits);

    // Abort Job If App Closes or Disconnects (off by default, jobabort.js).
    const abortOnCloseSwitch = document.getElementById('cfgAbortJobOnCloseSwitch');
    if (abortOnCloseSwitch) abortOnCloseSwitch.checked = localStorage.getItem('bojroAbortJobOnClose') === 'true';
    // Allow only one Artstyle LoRA (off by default, loragroups.js clearOthers()).
    const oneArtstyleSwitch = document.getElementById('cfgOneArtstyleSwitch');
    if (oneArtstyleSwitch) oneArtstyleSwitch.checked = localStorage.getItem('bojroOneArtstyle') === 'true';
    // Keep seeds and rerolls on restart (off by default, moresettings.js).
    // Check tags (off by default, tagcheck.js).
    const tagCheckSwitch = document.getElementById('cfgTagCheckSwitch');
    if (tagCheckSwitch) tagCheckSwitch.checked = localStorage.getItem('bojroTagCheck') === 'true';
    if (window.TagCheck) TagCheck.paint();
    window.ViewerCompare?.paint();
    window.Experiments?.paint();
    const keepGenSwitch = document.getElementById('cfgKeepGenSwitch');
    if (keepGenSwitch) keepGenSwitch.checked = localStorage.getItem('bojroKeepGen') === 'true';

    const promptHistorySwitch = document.getElementById('cfgPromptHistorySwitch');
    if (promptHistorySwitch) promptHistorySwitch.checked = localStorage.getItem('bojroPromptHistory') !== 'false';

    const confirmVramSwitch = document.getElementById('cfgConfirmClearVramSwitch');
    if (confirmVramSwitch) confirmVramSwitch.checked = localStorage.getItem('bojroConfirmClearVram') !== 'false';

    // Floating Brush Size (on by default).
    const floatingBrushSwitch = document.getElementById('cfgFloatingBrushSwitch');
    if (floatingBrushSwitch) floatingBrushSwitch.checked = localStorage.getItem('bojroFloatingBrushSize') !== 'false';

    // Show loading circle (on by default; stored as the hidden state).
    const hideGenSpinner = localStorage.getItem('bojroHideGenSpinner') === 'true';
    const showGenSpinnerSwitch = document.getElementById('cfgShowGenSpinnerSwitch');
    if (showGenSpinnerSwitch) showGenSpinnerSwitch.checked = !hideGenSpinner;
    applyGenSpinnerHidden(hideGenSpinner);
    // Show mode selector (on by default; stored as the hidden state).
    const showModeBarSwitch = document.getElementById('cfgShowModeBarSwitch');
    if (showModeBarSwitch) showModeBarSwitch.checked = localStorage.getItem('bojroHideModeBar') !== 'true';
    applyModeBar();
    // Show modules override (on by default; stored as the hidden state).
    const showModulesSwitch = document.getElementById('cfgShowModulesSwitch');
    if (showModulesSwitch) showModulesSwitch.checked = localStorage.getItem('bojroHideModules') !== 'true';
    document.body.classList.toggle('no-modules', localStorage.getItem('bojroHideModules') === 'true');

    // Show & Download Batch Grids: off/absent (the default) means no grids.
    const showBatchGridsSwitch = document.getElementById('cfgShowBatchGridsSwitch');
    const showBatchGrids = localStorage.getItem('bojroShowBatchGrids') === 'true';
    if (showBatchGridsSwitch) showBatchGridsSwitch.checked = showBatchGrids;
    const limitBatchGridSwitch = document.getElementById('cfgLimitBatchGridSwitch');
    if (limitBatchGridSwitch) limitBatchGridSwitch.checked = localStorage.getItem('bojroLimitBatchGrid') === 'true';
    document.getElementById('batchGridLimitRow')?.classList.toggle('hidden', !showBatchGrids);

    // Prompt Auto-Formatting (ui.js): off by default; its on-blur option shows only while it's on.
    const promptFormat = localStorage.getItem('bojroPromptFormat') === 'true';
    const promptFormatSwitch = document.getElementById('cfgPromptFormatSwitch');
    if (promptFormatSwitch) promptFormatSwitch.checked = promptFormat;
    const promptFormatBlurSwitch = document.getElementById('cfgPromptFormatBlurSwitch');
    if (promptFormatBlurSwitch) promptFormatBlurSwitch.checked = localStorage.getItem('bojroPromptFormatOnBlur') === 'true';
    document.getElementById('promptFormatBlurRow')?.classList.toggle('hidden', !promptFormat);

    // Recent Results Shown (engine.js).
    const resultStripLimitEl = document.getElementById('cfgResultStripLimit');
    if (resultStripLimitEl && typeof resultStripLimit === 'function') resultStripLimitEl.value = resultStripLimit();
    // History Images Per Page (globals.js).
    const galleryPerPageEl = document.getElementById('cfgGalleryPerPage');
    if (galleryPerPageEl && typeof galleryPerPageSetting === 'function') galleryPerPageEl.value = galleryPerPageSetting();

    // Auto-Delete Warning: on unless switched off (utils.js).
    const autoDeleteWarningSwitch = document.getElementById('cfgAutoDeleteWarningSwitch');
    if (autoDeleteWarningSwitch) autoDeleteWarningSwitch.checked = localStorage.getItem('bojroAutoDeleteWarning') !== 'false';

    const keepSourceSeedSwitch = document.getElementById('cfgKeepSourceSeedSwitch');
    if (keepSourceSeedSwitch) keepSourceSeedSwitch.checked = localStorage.getItem('bojroKeepSourceSeed') === 'true';

    const progressBridgeSwitch = document.getElementById('cfgProgressBridgeSwitch');
    if (progressBridgeSwitch) progressBridgeSwitch.checked = localStorage.getItem('bojroProgressBridgeEnabled') === 'true';

    // Show ADetailer/ControlNet default to OFF, split into SDXL/Anima and Other toggles. A one-time migration carries an old single "on" toggle into both, while neither has been touched.
    try {
        if (localStorage.getItem('bojroShowAdetailer') === 'true' &&
            localStorage.getItem('bojroShowAdetailerSdxlAnima') === null &&
            localStorage.getItem('bojroShowAdetailerOther') === null) {
            localStorage.setItem('bojroShowAdetailerSdxlAnima', 'true');
            localStorage.setItem('bojroShowAdetailerOther', 'true');
        }
        if (localStorage.getItem('bojroShowControlnet') === 'true' &&
            localStorage.getItem('bojroShowControlnetSdxlAnima') === null &&
            localStorage.getItem('bojroShowControlnetOther') === null) {
            localStorage.setItem('bojroShowControlnetSdxlAnima', 'true');
            localStorage.setItem('bojroShowControlnetOther', 'true');
        }
    } catch (e) {
        console.error("Show ADetailer/ControlNet split migration failed:", e);
    }
    // Show ADetailer / ControlNet / Forge Couple per model (showfor.js); the tabs' sections shown or hidden below.


    const showExtraAdetailerPasses = localStorage.getItem('bojroShowExtraAdetailerPasses') === 'true';
    const showExtraAdetailerPassesSwitch = document.getElementById('cfgShowExtraAdetailerPassesSwitch');
    if (showExtraAdetailerPassesSwitch) showExtraAdetailerPassesSwitch.checked = showExtraAdetailerPasses;
    document.querySelectorAll('.ad-pass-row-extra').forEach(el => el.classList.toggle('hidden', !showExtraAdetailerPasses));

    // Restored here too: its row visibility depends on the same two switches, and it runs before updateExtraAdetailerPassesToggleState().
    const adetailerControlNetEnabled = localStorage.getItem('bojroAdetailerControlNet') === 'true';
    const adetailerControlNetSwitch = document.getElementById('cfgAdetailerControlNetSwitch');
    if (adetailerControlNetSwitch) adetailerControlNetSwitch.checked = adetailerControlNetEnabled;
    document.querySelectorAll('.adetailer-cn-section').forEach(el => el.classList.toggle('feature-hidden', !adetailerControlNetEnabled));

    if (window.ShowFor) ShowFor.paintAll();

    // Recent Uploads: one switch for both RECENT histories (analyzerhistory.js); on if either key is.
    const uploadsOn = localStorage.getItem('bojroAnalyzerHistory') !== 'false' || localStorage.getItem('bojroEditHistory') !== 'false';
    ['bojroAnalyzerHistory', 'bojroEditHistory'].forEach(k => { if (localStorage.getItem(k) !== null) localStorage.setItem(k, uploadsOn ? 'true' : 'false'); });
    const uploadHistorySwitch = document.getElementById('cfgUploadHistorySwitch');
    if (uploadHistorySwitch) uploadHistorySwitch.checked = uploadsOn;
    if (window.AnalyzerHistory) AnalyzerHistory.applyVisibility();
    if (window.EditHistory) EditHistory.applyVisibility();

    // Analyzer Sticky Bar: on unless switched off (analyzer.js).
    const analyzerStickyBarSwitch = document.getElementById('cfgAnalyzerStickyBarSwitch');
    if (analyzerStickyBarSwitch) analyzerStickyBarSwitch.checked = localStorage.getItem('bojroAnalyzerStickyBar') !== 'false';

    if (typeof updateFsControlNetButtons === 'function') updateFsControlNetButtons();

    // Checkpoint Manager count beside MANAGE.
    if (typeof updateCheckpointManagerCount === 'function') updateCheckpointManagerCount();

    // Show Dev Power (on by default; stored as the hidden state).
    const hideDevPower = localStorage.getItem('bojroHideDevPower') === 'true';
    const showDevPowerSwitch = document.getElementById('cfgShowDevPowerSwitch');
    if (showDevPowerSwitch) showDevPowerSwitch.checked = !hideDevPower;
    document.getElementById('devPowerSection')?.classList.toggle('hidden', hideDevPower);

    const showFluxCache = localStorage.getItem('bojroShowFluxCache') === 'true';
    const fluxCacheSwitch = document.getElementById('cfgFluxCacheSwitch');
    if (fluxCacheSwitch) fluxCacheSwitch.checked = showFluxCache;
    document.getElementById('fluxCacheSection')?.classList.toggle('hidden', !showFluxCache);

    // Unused keys.
    localStorage.removeItem('bojroShowLivePreviewToggle');
    localStorage.removeItem('bojroCfgOneSection');
    window.syncLpMobileMethodRow?.();

    // A standing preference, not tied to the Preview switch.
    const mobileDataAllowed = localStorage.getItem('bojroLivePreviewMobileDataAllowed') === 'true';
    const mobileDataSwitch = document.getElementById('cfgLivePreviewMobileDataSwitch');
    if (mobileDataSwitch) mobileDataSwitch.checked = mobileDataAllowed;

    // Custom checkpoint/upscaler picker (always on). A no-op at boot; the lists are filled later by fetchModels()/fetchUpscalers().
    if (typeof initModelPickers === 'function') initModelPickers();
}

// NEW: Helper to toggle UI visibility
function toggleConnectionModeUI() {
    const isRemote = document.getElementById('cfgModeSwitch').checked;
    if (typeof connectionConfig !== 'undefined') {
        connectionConfig.isRemote = isRemote;
        if (typeof buildWebUIUrl === 'function') {
            HOST = buildWebUIUrl();
        }
        }


    document.getElementById('findPc')?.classList.toggle('hidden', isRemote);
    document.getElementById('container-local').classList.toggle('hidden', isRemote);
    document.getElementById('container-external').classList.toggle('hidden', !isRemote);
    document.getElementById('connModeLocal')?.classList.toggle('active', !isRemote);
    document.getElementById('connModeRemote')?.classList.toggle('active', isRemote);
}
// Connection mode's LOCAL / REMOTE buttons set the (hidden) cfgModeSwitch.
window.setConnectionMode = function(remote) {
    const el = document.getElementById('cfgModeSwitch');
    if (!el || el.checked === remote) return;
    el.checked = remote;
    el.dispatchEvent(new Event('change'));
};

// Save configuration to localStorage
function saveConnectionConfig() {
    localStorage.setItem('bojroConnectionConfig', JSON.stringify(connectionConfig));
}

// Build full URLs from base IP and ports
function buildWebUIUrl() {
    if (connectionConfig.isRemote) return connectionConfig.extForge || "";
    return constructLocalUrl(connectionConfig.portWebUI || 7860);
}

function buildComfyUrl() {
    if (connectionConfig.isRemote) return connectionConfig.extComfy || "";
    return constructLocalUrl(connectionConfig.portComfy || 8188);
}

function buildLlmUrl() {
    if (connectionConfig.isRemote) return "";
    return constructLocalUrl(connectionConfig.portLlm || 1234);
}

// Bojro Dev Power's URL: Wake keeps a remote/tunnel equivalent since the companion app can be tunnelled.
function buildWakeUrl() {
    const remote = connectionConfig.isRemote;
    const raw = (remote ? connectionConfig.extWake : connectionConfig.baseIp)?.trim();
    if (!raw) return "";
    try {
        const url = new URL(/^https?:\/\//i.test(raw) ? raw : (remote ? "https://" : "http://") + raw);
        if (url.username || url.password || url.search || url.hash) return "";
        if (remote) {
            if (url.protocol !== "https:") return "";
        } else {
            const port = Number(connectionConfig.portWake || 5000);
            if (url.pathname !== "/" || !Number.isInteger(port) || port < 1 || port > 65535) return "";
            url.port = String(port);
        }
        return url.href.replace(/\/+$/, "");
    } catch { return ""; }
}

function constructLocalUrl(port) {
    if (!connectionConfig.baseIp) return '';
    let url = connectionConfig.baseIp.trim();
    url = url.replace(/\/$/, ""); // Remove trailing slash
    url = url.replace(/^https?:\/\//, ''); // Remove protocol
    
    if (port && !url.includes(':')) {
        url += `:${port}`;
    }
    return `http://${url}`;
}

// Update connection status display
function updateConnectionStatus(service, status, message = '') {
    if(!connectionState) return;
    connectionState[service] = status;
    if (service === 'llm' && status !== 'connected') window.PromptMasterSeen?.clear();
    
    // Update UI elements based on service
    if (service === 'webui') {
        const btn = document.getElementById('webuiLinkBtn');
        const dot = document.getElementById('webuiStatusDot');
        const statusText = document.getElementById('connectionStatus');
        
        if (!btn || !dot || !statusText) return;
        
        // Remove all state classes
        btn.classList.remove('connecting', 'connected', 'disconnected');
        dot.classList.remove('connecting', 'connected', 'disconnected');
        
        if (status === 'connecting') {
            btn.classList.add('connecting');
            btn.innerText = 'LINKING...';
            dot.classList.add('connecting');
            statusText.innerText = 'Connecting...';
            statusText.style.color = 'var(--accent-primary)';
        } else if (status === 'connected') {
            btn.classList.add('connected');
            btn.innerText = 'CONNECTED';
            dot.classList.add('connected');
            statusText.innerText = `Connected to ${connectionConfig.baseIp}`;
            statusText.style.color = 'var(--success)';
        } else {
            btn.classList.add('disconnected');
            btn.innerText = 'LINK';
            dot.classList.add('disconnected');
            statusText.innerText = 'Not Connected';
            statusText.style.color = 'var(--text-muted)';
        }
    }
    
    if (service === 'llm') {
        const linked = status === 'connected';
        const text = linked ? 'CONNECTED' : status === 'connecting' ? 'LINKING...' : 'LINK';
        // Every LINK button for the LLM (Magic Prompt, Describe and the wildcard model box).
        for (const btn of document.querySelectorAll('button[onclick="connectToLlmService()"]')) {
            btn.classList.remove('connecting', 'connected', 'disconnected');
            btn.classList.add(status);
            btn.innerHTML = `<i data-lucide="${linked ? 'zap' : 'zap-off'}" width="16" height="16"></i>${text}`;
        }
        // "Checking..." only once the check has taken a moment: a quick one (opening Magic Prompt) showed the line and
        // took it away again, moving the window. The result's message (an error) shows at once.
        clearTimeout(window.__llmCheckingT);
        const setLine = t => document.querySelectorAll('#llmModal .mp-local-status').forEach(el => { el.textContent = t; });
        if (status === 'connecting') window.__llmCheckingT = setTimeout(() => setLine('Checking local LLM server...'), 700);
        else setLine(message || '');
        if (typeof lucide !== 'undefined') lucide.createIcons();
    }
}

// Settings page functions
// Configuration saves automatically on every change; the "Configuration Saved" toast fires once, when leaving the CFG tab (switchTab(), boot.js).
window.saveConfiguration = function(showToast = false) {
    // The auto-save path marks the config dirty, so the toast on leaving CFG only fires after a real edit (reset in switchTab()).
    if (!showToast) window.__cfgDirty = true;
    if (typeof Servers !== 'undefined') Servers.clear();
    // Read Local Values
    const baseIp = document.getElementById('cfgBaseIp').value.trim();
    const isRemote = document.getElementById('cfgModeSwitch').checked;
    const portWebUI = document.getElementById('cfgPortWebUI').value;
    const portLlm = document.getElementById('cfgPortLlm').value;
    const portComfy = document.getElementById('cfgPortComfy').value;
    // Bojro Dev Power's port, independent of the Forge connection.
    const portWake = document.getElementById('cfgPortWake').value;

    // Read External Values
    const extForge = document.getElementById('extUrlForge').value.trim().replace(/\/$/, "");
    const extWake = document.getElementById('extUrlWake').value.trim().replace(/\/$/, "");

    // Cloudflare Values
    const isCloudflare = document.getElementById('cfgCloudflareSwitch').checked;
    const cfClientId = document.getElementById('cfgCfClientId').value.trim();
    const cfClientSecret = document.getElementById('cfgCfClientSecret').value.trim();

    const previousLlm = buildLlmUrl();
    // Save to Config Object
    connectionConfig.baseIp = baseIp;
    connectionConfig.isRemote = isRemote;
    connectionConfig.portWebUI = portWebUI;
    connectionConfig.portLlm = portLlm;
    if (previousLlm !== buildLlmUrl()) {
        llmDiscovery = null;
        updateConnectionStatus('llm', 'disconnected');
        const select = document.getElementById('llmModelSelect');
        delete select.dataset.server;
        delete select.dataset.chosen;
        select.replaceChildren(new Option('Connect first...', ''));
        updateModelPickerTriggerText('llmModelSelect');
    }
    connectionConfig.portComfy = portComfy;
    connectionConfig.portWake = portWake;
    
    // Save New Fields
    connectionConfig.extForge = extForge;
    ComfyRemote.save(connectionConfig);
    connectionConfig.extLlm = "";
    connectionConfig.extWake = extWake;
    
    connectionConfig.isCloudflare = isCloudflare;
    connectionConfig.cfClientId = cfClientId;
    connectionConfig.cfClientSecret = cfClientSecret;

    connectionConfig.isConfigured = true;
    
    saveConnectionConfig();
    
    // Update Global HOST
    const previousHost = HOST;
    HOST = buildWebUIUrl();
    if (previousHost !== HOST && window.ForgeAuth) {
        isEngineConnected = false;
        if (window.paintGenOffline) paintGenOffline();
        const engine = document.getElementById('initEngineBtn');
        paintConnector(engine,'idle');
        ForgeAuth.update(null);
        ForgeAuth.paint();
        window.ForgeSys?._forget();
    }
    localStorage.setItem('bojroHostIp', HOST);
    
    syncComfyConnection();

    if (showToast && Toast) Toast.show({ text: 'Configuration Saved', duration: 'short' });
}

// www/js/cfg.js

// What "Reset App Configuration" resets: the options in Config, which sections are open, and prompts shown once, as on
// first install. Everything else is kept: server connections, prompts and generation settings, the queue, the gallery,
// styles, LoRAs, the Checkpoint Manager, presets, default prompts, ComfyUI templates, Character Select and app updates.
// Gallery Cache Limit is kept too: the gallery is trimmed to it at launch, so a lower one would delete images at once.
const RESET_KEYS = [
    // Interface
    'bojroTheme', 'bojroResultStripLimit', 'bojroAnalyzerHistory', 'bojroEditHistory',
    'bojroFloatingBrushSize', 'bojroHideModelHints', 'bojroHideUiHints', 'bojroHideMagicPrompt', 'bojroHideGenSpinner', 'bojroHideModeBar', 'bojroHideModules', 'bojroGalleryBadgesOff', 'bojroGalleryBadgeOff', 'bojroHideDevPower',
    'bojro_model_visibility', 'bojroTallPrompt', 'bojroTallNeg', 'bojroOneRow', 'bojroOneRowPrev', 'bojroAutoGrowPrompt', 'bojroGalleryPerPage', 'bojroGalDates', 'bojroGalDatesBy', 'bojroWildcardsOn',
    'bojroPromptColors', 'bojroGalleryCols', 'bojroGalleryWide', 'bojroAdChipNames',
    'bojroFormatBar', 'bojroFormatBarTriggers', 'bojroFormatStep', 'bojroFormatBarAd', 'bojroFormatBarEditors', 'bojroFormatBarWc',
    'bojroTagCheck', 'bojroTagCheckTrig', 'bojroTagCheckUnk', 'bojroTagCheckAlt', 'bojroTagCheckRatio', 'bojroTagCheckWarn', 'bojroTagCheckAuto',
    // Generation
    'bojroAutoDeleteWarning', 'bojroAutoSave', 'bojroGenerationPollingRate', 'bojroBackgroundPollingRate',
    'bojroKeepSourceSeed', 'bojroProgressBridgeEnabled', 'bojroShowBatchGrids', 'bojroLimitBatchGrid',
    'bojroLivePreviewMobileDataAllowed', 'bojroLpMethod', 'bojroLpMethodMobile', 'bojroLpEveryN', 'bojroLpAbort', 'bojroLpFormat', 'bojroLpBorder',
    'bojroVramProfile', 'bojroConfirmClearVram', 'bojroDockStyle', 'bojroOneArtstyle', 'bojroKeepGen', 'bojroViewerCompare', 'bojroKeepBefore', 'bojroShowCompare', 'bojroShowCivitai', 'bojroCivPanel', 'bojroCivDelPerm', 'bojroCivSaveAs', 'bojroDelOriginals',
    // Models
    'bojroShowAdetailer', 'bojroShowAdetailerOther', 'bojroShowAdetailerSdxlAnima', 'bojroAdetailerControlNet',
    'bojroShowControlnet', 'bojroShowControlnetOther', 'bojroShowControlnetSdxlAnima', 'bojroShowExtraAdetailerPasses',
    'bojroShowLowBitsRows', 'bojroShowFluxCache', 'bojroForgeCouple', 'bojroNeverOomVisible', 'bojro_upscaler2_visibility',
    ...(window.ShowFor ? ShowFor.KEYS() : []),
    // Experimental
    'bojroUpscaleExpEnabled', 'bojroPromptFormat', 'bojroPromptFormatOnBlur', 'bojroSaacEnabled',
    'bojroAbortJobOnClose', 'bojroDataUsageTracker', 'bojroDataUsagePill', 'bojroDebugLogEnabled', 'bojroDebugLogLive',
    'bojroHideFromAccessibility', 'bojroLiveUpdate', 'bojroNotificationIcon',
    // View, and prompts shown once (battery optimisation, update notices, a skipped update)
    'bojroLoraViewMode', 'bojroStyleSearchPrompts', 'bojroAnalyzerStickyBar', 'bojroBatteryOpt', 'bojroUpdateNoticesOff', 'bojro_skip_version',
    'bojroMpPrompt', 'bojroMpDescribe', 'bojroMpWcGen', 'bojroMpScene', 'bojroSceneOn', 'bojroSceneModel', 'bojroSceneUnload',
    'bojroLlmUnloadAfter', 'bojroLlmUnloadBefore', 'bojroLlmPendingUnload',
    'bojroSceneRecolor', 'bojroSceneRecolorBg', 'bojroSceneDrop', 'bojroSceneNeg',
];
// Which Config and tab sections are open.
const RESET_PREFIXES = ['bojro_vis_', 'bojro_collapse_', 'bojroShow_'];

function isResetKey(key) {
    return RESET_KEYS.includes(key) || RESET_PREFIXES.some(p => key.startsWith(p));
}

window.resetAppConfig = async function() {
    if (!await window.appConfirm('Every option in Config goes back to its default. Your server connections, prompts, gallery, styles, LoRAs, presets and other saved content are kept, and the example wildcards are put back.', { title: 'Reset App Configuration', okText: 'RESET', danger: true })) return;
    // Keys are collected first, as removing while iterating skips entries.
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (isResetKey(key)) keys.push(key);
    }
    keys.forEach(key => localStorage.removeItem(key));
    if (window.Wildcards && !Wildcards.restoreDefaults()) {
        await window.appAlert("Settings were reset. Couldn't restore the example wildcards.", { title: 'Wildcard Save Failed', danger: true });
    }
    // The page reads everything afresh; settings Android keeps its own copy of are sent again at launch.
    try { sessionStorage.setItem('bojroReturnTo', 'button[onclick="resetAppConfig()"]'); } catch (e) {}
    if (typeof paintNativeBg === 'function') paintNativeBg();
    window.location.reload();
};

// Double Prompt Box Height / Double Negative Box Height (Config > Prompts): each tab's prompt and negative boxes are
// 3 rows tall, or 6 with the option on. Single-row prompt boxes (with Auto-expand on): 1 row, growing with their text.
const PROMPT_BOX_MODES = ['xl', 'flux', 'qwen', 'anima', 'krea', 'inp'];
// The Style and LoRA editors' and ADetailer's boxes follow the same options (trigger words count as prompt).
const EDITOR_PROMPT_BOXES = ['styleEditPrompt', 'cfgTrigger', 'lvTrigger', 'img2imgPresetEdPrompt'];
const EDITOR_NEG_BOXES = ['styleEditNeg', 'cfgLoraAdditionalNegative', 'lvNegative', 'img2imgPresetEdNeg'];
function applyPromptBoxHeights() {
    const tall = key => localStorage.getItem(key) === 'true';
    const grow = localStorage.getItem('bojroAutoGrowPrompt') === 'true';
    const one = grow && localStorage.getItem('bojroOneRow') === 'true';
    const setRows = (id, key) => { const el = document.getElementById(id); if (el) el.rows = one ? 1 : tall(key) ? 6 : 3; };
    PROMPT_BOX_MODES.forEach(m => {
        setRows(`${m}_prompt`, 'bojroTallPrompt');
        setRows(`${m}_neg`, 'bojroTallNeg');
    });
    EDITOR_PROMPT_BOXES.forEach(id => setRows(id, 'bojroTallPrompt'));
    EDITOR_NEG_BOXES.forEach(id => setRows(id, 'bojroTallNeg'));
    document.querySelectorAll('textarea.fc-text, #styleFcBg, textarea[id^="styleFcR"]').forEach(el => { el.rows = one ? 1 : tall('bojroTallPrompt') ? 4 : 2; });
    document.querySelectorAll('textarea[id*="_adetailer_"][id$="_prompt"]').forEach(el => setRows(el.id, 'bojroTallPrompt'));
    document.querySelectorAll('textarea[id*="_adetailer_"][id$="_neg"]').forEach(el => setRows(el.id, 'bojroTallNeg'));
    if (typeof refitPromptBoxes === 'function' && typeof autoGrowOn !== 'undefined') refitPromptBoxes();
    const ps = document.getElementById('cfgTallPromptSwitch'), ns = document.getElementById('cfgTallNegSwitch');
    if (ps) ps.checked = tall('bojroTallPrompt');
    if (ns) ns.checked = tall('bojroTallNeg');
    const or = document.getElementById('cfgOneRowRow'), os = document.getElementById('cfgOneRowSwitch');
    if (or) or.classList.toggle('hidden', !grow);
    if (os) os.checked = localStorage.getItem('bojroOneRow') === 'true';
}
// Auto-Expand Prompt Boxes: prompt boxes grow to fit their text, never below their rows, and shrink back.
// Fitted on typing, on .value changes and when a box is shown or changes width.
const AUTOGROW_SELECTOR = PROMPT_BOX_MODES.flatMap(m => [`#${m}_prompt`, `#${m}_neg`]).concat([
    'textarea[id*="_adetailer_"][id$="_prompt"]', 'textarea[id*="_adetailer_"][id$="_neg"]',
    '#styleEditPrompt', '#styleEditNeg', '#img2imgPresetEdPrompt', '#img2imgPresetEdNeg', '#cfgTrigger', '#cfgLoraAdditionalNegative', '#lvTrigger', '#lvNegative', '#llmInput', '#llmOutput',
    'textarea[id^="in_"][id$="_text"]', 'textarea.fc-text', '#wcEditorText', '#wxText', '#styleFcBg', 'textarea[id^="styleFcR"]'
]).join(', ');
let autoGrowOn = false;
const autoGrowQueue = new Set();
let autoGrowFrame = 0;
const autoGrowWidths = new WeakMap();
const autoGrowObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    // Only a width change (or being shown) can change the fit; the fit's own height change is ignored. Fitted here, after
    // layout and before the box is drawn, so a box just shown never appears at its empty size first.
    entries.forEach(e => {
        const w = Math.round(e.contentRect.width), was = autoGrowWidths.get(e.target);
        if (was !== w) { autoGrowWidths.set(e.target, w); fitPromptBox(e.target); }
    });
}) : null;
// Editor boxes held at twice the main box's height: the pill opens the whole text.
const CAPPED_BOXES = ['cfgTrigger', 'cfgLoraAdditionalNegative', 'lvTrigger', 'lvNegative', 'styleEditPrompt', 'styleEditNeg', 'img2imgPresetEdPrompt', 'img2imgPresetEdNeg'];
// SHOW ALL / SHOW LESS is remembered per group (all its boxes, across restarts): LoRA settings, styles, img2img presets.
const CAP_GROUP = { cfgTrigger: 'lora', cfgLoraAdditionalNegative: 'lora', lvTrigger: 'lora', lvNegative: 'lora', styleEditPrompt: 'style', styleEditNeg: 'style', img2imgPresetEdPrompt: 'preset', img2imgPresetEdNeg: 'preset' };
const capKey = el => `bojroCapOpen_${CAP_GROUP[el.id] || el.id}`;
const capIsOpen = el => localStorage.getItem(capKey(el)) === 'true';
function capToggle(el) {
    const open = !capIsOpen(el), g = CAP_GROUP[el.id];
    try { localStorage.setItem(capKey(el), open ? 'true' : 'false'); } catch (e) { }
    CAPPED_BOXES.forEach(id => { const b = document.getElementById(id); if (b && (id === el.id || (g && CAP_GROUP[id] === g))) fitPromptBox(b); });
}
function capPill(el) {
    let wrap = el.parentElement;
    if (!wrap.classList.contains('cap-wrap')) {
        wrap = document.createElement('div');
        wrap.className = 'cap-wrap';
        el.parentNode.insertBefore(wrap, el);
        wrap.appendChild(el);
    }
    let pill = wrap.querySelector(':scope > .cap-btn');
    if (!pill) {
        pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'cap-btn hidden';
        pill.addEventListener('mousedown', e => e.preventDefault());
        pill.addEventListener('click', () => capToggle(el));
        wrap.appendChild(pill);
    }
    return pill;
}
function paintCap(el, state) {
    if (!CAPPED_BOXES.includes(el.id)) return;
    if (!state && !el.parentElement.classList.contains('cap-wrap')) return;
    const pill = capPill(el), wrap = el.parentElement;
    wrap.classList.toggle('capped', state === 'capped');
    pill.classList.toggle('hidden', !state);
    el.classList.toggle('cap-held', state === 'capped');
    // Opened: room under the last line for SHOW LESS.
    el.classList.toggle('cap-open', state === 'open');
    if (!state) return;
    const n = el.value.split(/[,\n]/).filter(t => t.trim()).length;
    pill.innerHTML = state === 'capped'
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>SHOW ALL · ${n} TAG${n === 1 ? '' : 'S'}`
        : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>SHOW LESS';
}
function fitPromptBox(el, shrink = true) {
    const fc = el.classList.contains('fc-bg');
    if (!autoGrowOn) paintCap(el, null);
    if (!autoGrowOn && el.style.height) el.style.height = '';
    if (!el.offsetWidth || (!autoGrowOn && !fc)) return; // hidden: fitted when shown
    const grow = () => {
        if (!autoGrowOn) return;
        // Text only added (a key): grown if it needs to be, never dropped back first.
        if (!shrink && el.style.height && !CAPPED_BOXES.includes(el.id)) {
            if (el.scrollHeight > el.clientHeight + 1) {
                const cs0 = getComputedStyle(el);
                const extra0 = cs0.boxSizing === 'border-box' ? parseFloat(cs0.borderTopWidth) + parseFloat(cs0.borderBottomWidth) : -(parseFloat(cs0.paddingTop) + parseFloat(cs0.paddingBottom));
                el.style.height = `${Math.ceil(el.scrollHeight + extra0)}px`;
            }
            return;
        }
        // Dropped back to measure: the windows scrolling it keep where they were (they'd be cut back while it's short).
        const keep = [];
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (p.scrollTop) keep.push([p, p.scrollTop]);
        // (Not the page itself: its scroll anchoring keeps what's on screen in place as boxes above it refit.)
        const restore = () => { keep.forEach(([p, t]) => { if (p.scrollTop !== t) p.scrollTop = t; }); };
        try { grow0(); } finally { restore(); }
    };
    const grow0 = () => {
        el.style.height = ''; // back to its rows, so it can shrink
        const cs = getComputedStyle(el);
        const extra = cs.boxSizing === 'border-box'
            ? parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)
            : -(parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom));
        let need = Math.ceil(el.scrollHeight + extra);
        if (CAPPED_BOXES.includes(el.id)) {
            // Measured without the room the pill takes at the bottom.
            const held = el.classList.contains('cap-held') || el.classList.contains('cap-open');
            if (held) { el.classList.remove('cap-held', 'cap-open'); need = Math.ceil(el.scrollHeight + extra); }
            // Twice the box at its usual rows (3; a box set to fewer, Single-row, is measured as 3).
            const rows = Math.max(1, el.rows || 3), lines = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
            const cap = Math.round((el.offsetHeight + (rows < 3 ? (lines / rows) * (3 - rows) : 0)) * 2);
            if (need <= cap) paintCap(el, null);
            else if (capIsOpen(el)) { paintCap(el, 'open'); need = Math.ceil(el.scrollHeight + extra); }
            else { paintCap(el, 'capped'); el.style.height = `${cap}px`; return; }
        }
        if (need > el.offsetHeight) el.style.height = `${need}px`;
    };
    // Forge Couple: fitted without the BACKGROUND tag's row, which is added only when the text would run under the tag.
    if (fc) el.classList.remove('fc-bg-row');
    grow();
    if (fc && window.ForgeCouple && ForgeCouple.needsRow(el)) { el.classList.add('fc-bg-row'); grow(); }
    if (fc || el.parentElement.classList.contains('wc-box')) placeBoxChips(el);
}
function queueAutoGrow(el) {
    autoGrowQueue.add(el);
    if (autoGrowObserver && !autoGrowWidths.has(el)) { autoGrowWidths.set(el, -1); autoGrowObserver.observe(el); }
    if (!autoGrowFrame) autoGrowFrame = requestAnimationFrame(() => {
        autoGrowFrame = 0;
        const els = [...autoGrowQueue]; autoGrowQueue.clear();
        els.forEach(el => { el.dataset.fitLen = String(el.value.length); fitPromptBox(el, true); });
    });
}
function placeBoxChips(ta) {
    const btn = ta.parentElement && ta.parentElement.classList.contains('wc-box') ? ta.parentElement.querySelector('.wc-box-btn') : null;
    const tag = ta.nextElementSibling && ta.nextElementSibling.classList.contains('fc-bgtag') ? ta.nextElementSibling : null;
    const up = ta.scrollTop, down = Math.max(0, ta.scrollHeight - ta.clientHeight - ta.scrollTop);
    const move = (el, dy, cut) => {
        el.style.transform = dy ? `translateY(${dy}px)` : '';
        el.style.clipPath = cut > 0 ? (dy < 0 ? `inset(${cut}px 0 0 0)` : `inset(0 0 ${cut}px 0)`) : '';
        el.style.visibility = cut >= el.offsetHeight ? 'hidden' : '';
    };
    // How far each can move before it meets the box's edge (inside the border).
    if (btn) move(btn, -up, up - (btn.offsetTop - ta.offsetTop - ta.clientTop));
    if (tag) {
        tag.style.transform = '';
        const room = ta.getBoundingClientRect().bottom - ta.clientTop - tag.getBoundingClientRect().bottom;
        move(tag, down, down - room);
    }
}
// Scrolling a prompt box moves its wildcard button and BACKGROUND tag with the text.
document.addEventListener('scroll', e => { if (e.target && e.target.tagName === 'TEXTAREA') placeBoxChips(e.target); }, true);
function refitPromptBoxes() {
    document.querySelectorAll(AUTOGROW_SELECTOR).forEach(el => autoGrowOn ? queueAutoGrow(el) : fitPromptBox(el));
}
// Typing fits the box at once, not on the next frame: a frame late, a new line first scrolls the text up inside the
// too-short box and then drops it back as the box grows, so the text and caret hop at every line wrap.
function autoGrowNow(el) {
    if (autoGrowObserver && !autoGrowWidths.has(el)) { autoGrowWidths.set(el, -1); autoGrowObserver.observe(el); }
    autoGrowQueue.delete(el);
    // Shorter than last time: dropped back to measure; longer: only grown.
    const len = el.value.length, was = Number(el.dataset.fitLen);
    el.dataset.fitLen = String(len);
    fitPromptBox(el, !(len >= was));
}
document.addEventListener('input', e => {
    if (e.target.matches && e.target.matches(AUTOGROW_SELECTOR) && (autoGrowOn || e.target.classList.contains('fc-bg'))) autoGrowNow(e.target);
}, true);
// Text put in by the app (LoRAs, styles, Analyze, presets, resets) sets .value, which fires no input event.
(() => {
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    if (!desc || !desc.set) return;
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
        ...desc,
        set(v) {
            desc.set.call(this, v);
            if ((autoGrowOn || this.classList.contains('fc-bg')) && this.matches(AUTOGROW_SELECTOR)) queueAutoGrow(this);
        }
    });
})();
function applyAutoGrowPromptBoxes() {
    autoGrowOn = localStorage.getItem('bojroAutoGrowPrompt') === 'true';
    const sw = document.getElementById('cfgAutoGrowSwitch');
    if (sw) sw.checked = autoGrowOn;
    refitPromptBoxes();
}
window.toggleAutoGrowPromptBoxes = function(on) {
    localStorage.setItem('bojroAutoGrowPrompt', on ? 'true' : 'false');
    applyPromptBoxHeights();
    applyAutoGrowPromptBoxes();
};
window.togglePromptBoxHeight = function(field, on) {
    const key = field === 'neg' ? 'bojroTallNeg' : 'bojroTallPrompt';
    // A double height on ends Single-row; the other double goes back to how it was before Single-row.
    if (on && localStorage.getItem('bojroOneRow') === 'true') {
        let prev = {};
        try { prev = JSON.parse(localStorage.getItem('bojroOneRowPrev') || '{}') || {}; } catch (e) {}
        const other = field === 'neg' ? 'bojroTallPrompt' : 'bojroTallNeg';
        localStorage.setItem(other, prev[other] ? 'true' : 'false');
        localStorage.setItem('bojroOneRow', 'false');
        localStorage.removeItem('bojroOneRowPrev');
    }
    localStorage.setItem(key, on ? 'true' : 'false');
    applyPromptBoxHeights();
};
// Single-row prompt boxes: on, both double heights off (remembered); off, they come back.
window.toggleOneRowBoxes = function(on) {
    if (on) {
        const t = k => localStorage.getItem(k) === 'true';
        localStorage.setItem('bojroOneRowPrev', JSON.stringify({ bojroTallPrompt: t('bojroTallPrompt'), bojroTallNeg: t('bojroTallNeg') }));
        localStorage.setItem('bojroTallPrompt', 'false');
        localStorage.setItem('bojroTallNeg', 'false');
    } else {
        let prev = {};
        try { prev = JSON.parse(localStorage.getItem('bojroOneRowPrev') || '{}') || {}; } catch (e) {}
        ['bojroTallPrompt', 'bojroTallNeg'].forEach(k => localStorage.setItem(k, prev[k] ? 'true' : 'false'));
        localStorage.removeItem('bojroOneRowPrev');
    }
    localStorage.setItem('bojroOneRow', on ? 'true' : 'false');
    applyPromptBoxHeights();
};
// Rows for a region box (Forge Couple, the Style editor's regions).
window.regionBoxRows = () => (localStorage.getItem('bojroAutoGrowPrompt') === 'true' && localStorage.getItem('bojroOneRow') === 'true' ? 1 : localStorage.getItem('bojroTallPrompt') === 'true' ? 4 : 2);
applyPromptBoxHeights();
applyAutoGrowPromptBoxes();

// Preview Border: the ring round the preview image.
function applyLivePreviewBorder() {
    const on = localStorage.getItem('bojroLpBorder') !== 'false';
    document.body.classList.toggle('lp-border-off', !on);
    const sw = document.getElementById('cfgLpBorderSwitch');
    if (sw) sw.checked = on;
}
window.toggleLivePreviewBorder = function(on) {
    localStorage.setItem('bojroLpBorder', on ? 'true' : 'false');
    applyLivePreviewBorder();
};
applyLivePreviewBorder();

// Preview Format / Method / Update Every N Steps (Config > Live Preview). Sent with each job while Live Preview is on, as
// per-job overrides that Forge Neo puts back afterwards, so its own settings are left alone. Empty = Forge's setting.
window.saveLivePreviewOverride = function(sel) {
    localStorage.setItem(sel.dataset.key, sel.value);
};
function livePreviewOverrides() {
    const out = {};
    let method = localStorage.getItem('bojroLpMethod');
    const everyN = parseInt(localStorage.getItem('bojroLpEveryN'), 10);
    // On mobile data its own method, if set ('forge' = no override).
    const mobile = localStorage.getItem('bojroLpMethodMobile') || '';
    const onMobile = window.currentNetworkType && window.currentNetworkType !== 'wifi';
    if (onMobile && mobile) method = mobile;
    if (['RGB', 'Approx NN', 'TAESD'].includes(method)) out.show_progress_type = method;
    const every = localStorage.getItem('bojroLpEveryN') || '';
    const pct = { p10: 0.1, p25: 0.25, p50: 0.5, end: 1 }[every];
    const hasPct = localStorage.getItem('bojroForgeLpPct') === '1';
    if (everyN >= 1 && everyN <= 5) {
        out.show_progress_every_n_steps = everyN;
        if (hasPct) out.use_live_previews_percent = false;
    } else if (pct && hasPct) {
        out.use_live_previews_percent = true;
        out.show_progress_every_n_percent = pct;
    }
    // Forge encodes each preview frame in this (its preview endpoint; Forge's progress fallback uses the image format).
    const fmt = localStorage.getItem('bojroLpFormat');
    if (['jpeg', 'png', 'webp'].includes(fmt)) out.live_previews_image_format = fmt;
    return out;
}
// Aborted image (Forge's live_preview_fast_interrupt): sent with every job, Live Preview on or off.
function abortImageOverride() {
    const v = localStorage.getItem('bojroLpAbort');
    if (localStorage.getItem('bojroForgeFastInt') !== '1' || (v !== 'full' && v !== 'fast')) return {};
    return { live_preview_fast_interrupt: v === 'fast' };
}
// Which of these Forge has, from its options list. Percentages are hidden on a Forge without them.
window.noteForgeLpOptions = function(o) {
    if (!o || typeof o !== 'object') return;
    try {
        localStorage.setItem('bojroForgeLpPct', 'use_live_previews_percent' in o ? '1' : '0');
        localStorage.setItem('bojroForgeFastInt', 'live_preview_fast_interrupt' in o ? '1' : '0');
    } catch (e) {}
    syncLpPercentOptions();
};
function syncLpPercentOptions() {
    const sel = document.getElementById('cfgLpEveryN');
    if (!sel) return;
    const off = localStorage.getItem('bojroForgeLpPct') === '0';
    [...sel.options].forEach(o => { if (/^(p\d+|end)$/.test(o.value)) o.hidden = off; });
    // A saved percentage shows as Forge's Setting there (that's what's used) and comes back on a Forge that has them.
    const saved = localStorage.getItem(sel.dataset.key) || '';
    const opt = [...sel.options].find(o => o.value === saved);
    sel.value = opt && !opt.hidden ? saved : '';
    if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText('cfgLpEveryN');
}
syncLpPercentOptions();
;(function () {
    // VRAM Profile defaults to Standard; the Live Preview ones to Forge's Setting.
    ['cfgLpAbort', 'cfgLpFormat', 'cfgLpMethod', 'cfgLpMethodMobile', 'cfgLpEveryN', 'vramProfile', 'cfgDockStyle'].forEach(id => {
        const sel = document.getElementById(id);
        if (!sel) return;
        const saved = localStorage.getItem(sel.dataset.key) || '';
        sel.value = [...sel.options].some(o => o.value === saved) ? saved : (id === 'vramProfile' ? 'mid' : '');
        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(id);
    });
})();

// Dock style: '' floating, 'bar', 'round', 'inset' (bar types) or 'fill'.
window.setDockStyle = function(v) {
    localStorage.setItem('bojroDockStyle', v || '');
    const b = document.body;
    b.classList.remove('dock-bar', 'dock-round', 'dock-inset', 'dock-fill');
    if (v === 'bar' || v === 'round' || v === 'inset') b.classList.add('dock-bar');
    if (v) b.classList.add('dock-' + v);
    if (typeof placeGalleryControls === 'function') requestAnimationFrame(placeGalleryControls);
};
setDockStyle(localStorage.getItem('bojroDockStyle') || '');

// Mobile Preview Method: only while Live Preview is allowed on mobile data.
window.syncLpMobileMethodRow = function () {
    const on = localStorage.getItem('bojroLivePreviewMobileDataAllowed') === 'true';
    document.getElementById('lpMobileMethodRow')?.classList.toggle('hidden', !on);
};
// Diagnostics buttons row: hidden when neither button is.
window.syncCfgToolsRow = function () {
    const row = document.getElementById('cfgToolsRow');
    if (row) row.classList.toggle('hidden', !row.querySelector('button:not(.hidden)'));
};
syncLpMobileMethodRow();
syncCfgToolsRow();

// Config search: shows options containing the query (or all of a section whose title does), opens their sections
// and marks the match. Clearing restores the sections.
let cfgSearchOpen = null; // which sections were open before searching
function cfgSearchUnmark() {
    document.querySelectorAll('#view-cfg label[data-search-text]').forEach(l => {
        l.textContent = l.dataset.searchText;
        delete l.dataset.searchText;
    });
}
// Config search helpers. A setting's indent: its left padding and margin (sub-settings are 17-51px in).
const cfgIndent = el => { const cs = getComputedStyle(el); return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.marginLeft) || 0); };
const cfgIsHint = el => /(^|\s)(cfg-hint|mp-scene-hint|ui-hint|model-hint)(\s|$)/.test(el.className || '');
// A wrapper holding several settings rows (not one row with its own label and switch).
const cfgSearchGroup = el => el.tagName === 'DIV' && !el.classList.contains('row') && el.children.length > 2 &&
    [...el.children].filter(c => c.tagName === 'DIV' && !cfgIsHint(c)).length > 2;
// Within a group: the rows that match (and a hint right under one), its headings, then their parents.
function cfgSearchNarrow(kids, has) {
    const hits = new Set();
    kids.forEach((c, i) => {
        const hit = c.tagName === 'LABEL' || has(c) || (cfgIsHint(c) && kids[i - 1] && has(kids[i - 1]) && !cfgIsHint(kids[i - 1]));
        c.classList.toggle('cfg-search-miss', !hit);
        if (hit && c.tagName !== 'LABEL' && !cfgIsHint(c)) hits.add(c);
    });
    cfgSearchParents(kids, hits);
}
// Each match's parents (rows above it with less indent, hints skipped) shown too. True if one of them is visible.
function cfgSearchParents(list, hits) {
    let shown = false;
    hits.forEach(el => {
        let lvl = cfgIndent(el);
        if (lvl <= 8) return;
        for (let j = list.indexOf(el) - 1; j >= 0 && lvl > 8; j--) {
            const p = list[j];
            if (cfgIsHint(p) || p.tagName === 'LABEL' || cfgIndent(p) >= lvl) continue;
            p.classList.remove('cfg-search-miss');
            if (!p.classList.contains('hidden')) shown = true;
            lvl = cfgIndent(p);
        }
    });
    return shown;
}
window.filterCfgSearch = function (raw) {
    const q = raw.trim().toLowerCase();
    // Only what the current mode shows: in Simple, the Advanced Control options (.cfg-adv) aren't searched.
    const simple = !document.body.classList.contains('adv-control');
    const off = el => el.classList.contains('hidden') || (simple && el.classList.contains('cfg-adv'));
    // Without the Mode selector the box stays, and its X shows only while there's something to clear.
    document.getElementById('cfgSearchWrap')?.classList.toggle('has-text', !!raw);
    const cards = [...document.querySelectorAll('#view-cfg .cfg-card')];
    cfgSearchUnmark();
    document.querySelectorAll('#view-cfg .cfg-search-miss').forEach(e => e.classList.remove('cfg-search-miss'));
    if (!q) {
        if (cfgSearchOpen) cards.forEach(card => {
            const c = card.querySelector('.cfg-accordion-content');
            c.classList.toggle('hidden', !cfgSearchOpen.has(c.id));
            const arrow = document.getElementById('arr-' + c.id);
            if (arrow) arrow.style.transform = cfgSearchOpen.has(c.id) ? 'rotate(0deg)' : 'rotate(-90deg)';
        });
        cfgSearchOpen = null;
        return;
    }
    if (!cfgSearchOpen) cfgSearchOpen = new Set(cards.map(c => c.querySelector('.cfg-accordion-content')).filter(c => !c.classList.contains('hidden')).map(c => c.id));
    const has = el => el.textContent.toLowerCase().includes(q);
    cards.forEach(card => {
        if (off(card)) { card.classList.add('cfg-search-miss'); return; }
        const title = card.querySelector('.cfg-accordion-header label');
        const content = card.querySelector('.cfg-accordion-content');
        const whole = has(title);
        const items = [...content.children];
        let any = whole;
        if (!whole) {
            const hits = new Set();
            items.forEach((el, i) => {
                // A heading (a label on its own, as Visible Tabs) goes with what's under it.
                const next = el.tagName === 'LABEL' ? items[i + 1] : null;
                const hit = has(el) || (next && has(next)) || (items[i - 1]?.tagName === 'LABEL' && has(items[i - 1]));
                el.classList.toggle('cfg-search-miss', !hit);
                if (hit) hits.add(el);
                if (hit && !off(el)) any = true;
            });
            // A group of settings (Magic Prompt's Scene options): only its matches, not the whole group.
            hits.forEach(el => { if (cfgSearchGroup(el)) cfgSearchNarrow([...el.children], has); });
            // Indented settings bring the ones they're under, level by level (a match hidden while its parent is
            // off still shows that parent, to turn on).
            if (cfgSearchParents(items, hits)) any = true;
        }
        card.classList.toggle('cfg-search-miss', !any);
        if (any) {
            content.classList.remove('hidden');
            const arrow = document.getElementById('arr-' + content.id);
            if (arrow) arrow.style.transform = 'rotate(0deg)';
        }
    });
    // Mark the match in option names (plain labels only, so their switches keep working).
    document.querySelectorAll('#view-cfg .cfg-card:not(.cfg-search-miss) label').forEach(l => {
        if (l.children.length || l.closest('.cfg-search-miss')) return;
        const t = l.textContent, i = t.toLowerCase().indexOf(q);
        if (i < 0) return;
        const mark = document.createElement('mark');
        mark.className = 'cfg-search-hit';
        mark.textContent = t.slice(i, i + q.length);
        // In one span: labels are flex rows, which would space the pieces apart.
        const span = document.createElement('span');
        span.append(t.slice(0, i), mark, t.slice(i + q.length));
        l.dataset.searchText = t;
        l.textContent = '';
        l.append(span);
    });
};
window.clearCfgSearch = function () {
    const input = document.getElementById('cfgSearch');
    if (input) input.value = '';
    window.filterCfgSearch('');
};
// The search icon in the top bar's corner opens the box in the bar's place; its X clears the search and closes it.
window.openCfgSearch = function () {
    document.getElementById('cfgTopBar')?.classList.add('hidden');
    document.getElementById('cfgSearchWrap')?.classList.remove('hidden');
    document.getElementById('cfgSearch')?.focus();
};
window.closeCfgSearch = function () {
    window.clearCfgSearch();
    document.getElementById('cfgSearch')?.blur();
    if (document.body.classList.contains('no-mode-bar') && document.body.classList.contains('adv-control')) return;
    document.getElementById('cfgSearchWrap')?.classList.add('hidden');
    document.getElementById('cfgTopBar')?.classList.remove('hidden');
};

// The Settings backup (Backup & Restore, backup.js): every option, without the presets, LoRA data and styles, which
// have their own.
window.backupAppSettings = async function() {
    try {
        const json = JSON.stringify(window.Backup.settingsPayload(), null, 2);
        // Shortened to resolver-YYYYMMDDHHMMSS.json.
        const iso = new Date().toISOString(); // e.g. "2026-09-06T17:45:33.717Z"
        const stamp = iso.slice(0, 10).replace(/-/g, '') + iso.slice(11, 19).replace(/:/g, '');
        const filename = `resolver-${stamp}.json`;

        const fs = typeof Filesystem !== 'undefined' ? Filesystem : null;
        if (fs) {
            await fs.writeFile({
                path: filename,
                data: json,
                directory: 'DOCUMENTS',
                encoding: 'utf8'
            });
            if (typeof Toast !== 'undefined') Toast.show({ text: 'Saved to Documents', duration: 'short' });
        } else {
            // Browser fallback (e.g. testing outside the native app): download link.
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
    } catch (e) {
        await window.appAlert('Backup failed: ' + e.message, { title: 'Backup Failed', danger: true });
    }
}

// Test connection functions
// Prompt, Describe, wildcards and Scene share the same selector. Only publish a list
// if it still belongs to the current PC, even when discovery finishes out of order.
// Match the local inventory only. A GGUF's size is shared by many unrelated models.
// SHA-256 file IDs from bojrodev/BojroPromptMaster_uncensored_v3-8B on Hugging Face.
window.PromptMasterSeen = (() => {
    const files = new Set([
        '917d40344a319ca6ada44b4bf1df9673ece744502da191e173017efb0cd108c9', // F16
        '680fdb97200d690681388085a09519f2c1b9ee539777eb7a7e821b167da2d2b3', // Q2_K
        '64e76e24e349a227307f88697e4cd68e630af7f5537b78280d21f791ae4005bb', // Q3_K_L
        '22ebd8aeb1b83ceae7c42987a70688ee437e867954d79fc4c7732d20c423c9e3', // Q3_K_M
        '24e8234678b665e3b5f7504e9482db97cd6e4aac7797c370d96b856da6fca21b', // Q3_K_S
        'b6f51e07fc4340e5f096ab3162e4b90f88b4a7b56d15e725b28b322f3ac1e290', // Q4_0
        'e7d384ce27178f8f32d9bf22cf4a7a29ae763a64c95b1d4ddd26dbf06b0db9f7', // Q4_K_M
        '7adcbd15cf1becefa8cb19802683336c56cbd4a06f8918f206ac8b60f2654471', // Q4_K_S
        '077576e3dd13bb0d582add8721300c0783903cc307bab3cbe292c87b89c8e25d', // Q5_0
        'cf948e551e17ea2b8d4ed7d12873888a412158f9c454a85dfe0878d5dac27848', // Q5_K_M
        'ee5a4874ab1316e733b645b9c25e983abf3580f47c657d14ad3f8d51a6a66bc4', // Q5_K_S
        '05aacc9d289bbe5ce9111f49551b69b54e7d8a02c7049323ba6143c7694e8456', // Q6_K
        '2bf5c97952c409117dd9d592775623bb25e234601e8b13daf531c7616985e9b4', // Q8_0
    ]);
    const name = /(?:^|[^a-z0-9])bojro[\s._-]*prompt[\s._-]*master(?:[\s._-]*uncensored)?[\s._-]*v3(?:$|[^a-z0-9])/i;
    function matches(m) {
        if (!m) return false;
        if ([m.id, m.name, m.key, m.model, m.display_name, m.filename, m.path]
            .some(s => typeof s === 'string' && name.test(s))) return true;
        return [m.sha256, m.digest, m.file_sha256, m.file?.sha256, m.metadata?.sha256]
            .some(s => typeof s === 'string' && files.has(s.trim().toLowerCase().replace(/^sha256:/, '')));
    }
    // Separate from MagicSource's route visibility so API and External stay hidden.
    function paint(found) {
        document.querySelector('.prompt-model-link')?.classList.toggle('pm-installed', found);
    }
    function scanned(url, models, additional = false) {
        if (url !== buildLlmUrl()) return;
        const found = models.some(matches);
        if (found || !additional) paint(found);
    }
    return { scanned, clear: () => paint(false) };
})();

let llmDiscovery = null;
const LLM_SETUP_HINT = 'Set a local PC address and LLM port in CFG > Connection first.';
async function discoverLlmModels(request, key) {
    const baseUrl = request.url;
    const headers = key ? { Authorization: 'Bearer ' + key } : {};
    let response;
    try {
        response = await CapacitorHttp.get({
            url: baseUrl + '/v1/models', headers, connectTimeout: 6000, readTimeout: 15000, disableRedirects: true
        });
    } catch {
        throw new Error('Cannot reach the local LLM server. It may be off. Check the address and port in CFG.');
    }
    if (response.status < 200 || response.status >= 300) throw new Error('Local LLM server returned HTTP ' + response.status + '.');
    const models = response.data?.data;
    if (!Array.isArray(models)) throw new Error('Local LLM server returned an invalid model list.');
    const ids = models.filter(m => typeof m?.id === 'string' && m.id.trim() &&
        !/embed|rerank/i.test(m.type || '') && !/(^|[-_/.])(embed(ding[s]?)?|rerank(er)?)([-_/.]|$)/i.test(m.id)).map(m => m.id);
    if (!ids.length) throw new Error('No chat models found on this server.');
    if (buildLlmUrl() !== baseUrl || llmDiscovery !== request) return false;
    const select = document.getElementById('llmModelSelect');
    const last = localStorage.getItem('bojroLastLlmModel') || llmSettings.model;
    window.PromptMasterSeen?.scanned(baseUrl, models);
    select.replaceChildren(...ids.map(id => new Option(id, id)));
    if (ids.includes(last)) select.value = last;
    // An automatic scan may select the first available model without user input.
    if (select.dataset.server !== baseUrl || select.dataset.chosen !== select.value) delete select.dataset.chosen;
    if (select.value === last && localStorage.getItem('bojroLastLlmServer') === baseUrl) select.dataset.chosen = last;
    select.dataset.server = baseUrl;
    if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText('llmModelSelect');
    updateConnectionStatus('llm', 'connected');
    return true;
}

window.connectToLlmService = async function({ silent = false } = {}) {
    const { baseUrl, key } = getLlmConfig();
    if (!baseUrl) {
        updateConnectionStatus('llm', 'disconnected', LLM_SETUP_HINT);
        if (!silent) await window.appAlert(LLM_SETUP_HINT);
        return false;
    }
    if (llmDiscovery?.url !== baseUrl) {
        updateConnectionStatus('llm', 'connecting');
        const request = { url: baseUrl };
        llmDiscovery = request;
        request.promise = discoverLlmModels(request, key).catch(error => {
            if (llmDiscovery !== request || buildLlmUrl() !== baseUrl) return false;
            updateConnectionStatus('llm', 'disconnected', error.message || 'Connection failed.');
            throw error;
        }).finally(() => {
            if (llmDiscovery === request) llmDiscovery = null;
        });
    }
    const request = llmDiscovery;
    try {
        const linked = await request.promise;
        if (linked && !silent) {
            const select = document.getElementById('llmModelSelect');
            if (select.dataset.server === baseUrl) select.dataset.chosen = select.value;
        }
        if (linked && !silent && !request.notified && Toast) {
            request.notified = true;
            Toast.show({ text: 'LLM connected', duration: 'short' });
        }
        return linked;
    } catch (e) {
        if (!silent && !request.notified && baseUrl === buildLlmUrl()) {
            request.notified = true;
            await window.appAlert(e.message || 'Connection failed', { title: 'Link Error', danger: true });
        }
        return false;
    }
};

window.saveLastLlmModel = function() {
    const select = document.getElementById('llmModelSelect');
    if (select && select.value) {
        select.dataset.chosen = select.value;
        localStorage.setItem('bojroLastLlmModel', select.value);
        localStorage.setItem('bojroLastLlmServer', select.dataset.server || '');
    }
    updateLlmButtonState();
}

// Initialize configuration on page load
document.addEventListener('DOMContentLoaded', function() {
    if (document.getElementById('cfgBaseIp')) {
        loadConnectionConfig();
    }
    
    loadModelVisibility(); 

    // Initialize connection status displays
    updateConnectionStatus('webui', 'disconnected');
    updateConnectionStatus('llm', 'disconnected');
});

// --- INTERFACE VISIBILITY LOGIC (UPDATED FOR COMFY) ---

window.loadModelVisibility = function() {
    const saved = localStorage.getItem('bojro_model_visibility');
    let config = null;
    try { config = saved ? JSON.parse(saved) : null; } catch (e) {}
    if (!config || typeof config !== 'object') config = { xl: true, flux: true, qwen: true, anima: true, krea: true, comfy: false };
    if (config.anima === undefined) config.anima = true; // migrate old configs
    if (config.krea === undefined) config.krea = true;

    const elXl = document.getElementById('cfgShowXl');
    const elFlux = document.getElementById('cfgShowFlux');
    const elQwen = document.getElementById('cfgShowQwen');
    const elAnima = document.getElementById('cfgShowAnima');
    const elKrea = document.getElementById('cfgShowKrea');
    const elComfy = document.getElementById('cfgShowComfy'); 

    if (elXl) elXl.checked = config.xl;
    if (elFlux) elFlux.checked = config.flux;
    if (elQwen) elQwen.checked = config.qwen;
    if (elAnima) elAnima.checked = config.anima;
    if (elKrea) elKrea.checked = config.krea;
    if (elComfy) elComfy.checked = config.comfy; 

    applyModelVisibility(config);
}

window.saveModelVisibility = function() {
    const config = {
        xl: document.getElementById('cfgShowXl').checked,
        flux: document.getElementById('cfgShowFlux').checked,
        qwen: document.getElementById('cfgShowQwen').checked,
        anima: document.getElementById('cfgShowAnima').checked,
        krea: document.getElementById('cfgShowKrea').checked,
        comfy: document.getElementById('cfgShowComfy').checked 
    };
    localStorage.setItem('bojro_model_visibility', JSON.stringify(config));
    applyModelVisibility(config);
    // Keep the Analyzer's "Use In" buttons in sync if tab visibility changes.
    if (typeof renderUseInButtons === 'function') renderUseInButtons();
}

function applyModelVisibility(config) {
    const btnXl = document.getElementById('btn-xl');
    const btnFlux = document.getElementById('btn-flux');
    const btnQwen = document.getElementById('btn-qwen');
    const btnAnima = document.getElementById('btn-anima');
    const btnKrea = document.getElementById('btn-krea');
    const dockComfy = document.getElementById('dock-comfy'); 

    if (btnXl) config.xl ? btnXl.classList.remove('hidden') : btnXl.classList.add('hidden');
    if (btnFlux) config.flux ? btnFlux.classList.remove('hidden') : btnFlux.classList.add('hidden');
    if (btnQwen) config.qwen ? btnQwen.classList.remove('hidden') : btnQwen.classList.add('hidden');
    if (btnAnima) config.anima ? btnAnima.classList.remove('hidden') : btnAnima.classList.add('hidden');
    if (btnKrea) config.krea ? btnKrea.classList.remove('hidden') : btnKrea.classList.add('hidden');
    
    if (dockComfy) config.comfy ? dockComfy.classList.remove('hidden') : dockComfy.classList.add('hidden');

    if (typeof updateModeSwitcherDensity === 'function') updateModeSwitcherDensity();
}

// Only tightens padding when all tabs are visible; text size is unchanged.
function updateModeSwitcherDensity() {
    const switcher = document.getElementById('modeSwitcher');
    if (!switcher) return;
    const visibleCount = Array.from(switcher.children).filter(el => !el.classList.contains('hidden')).length;
    switcher.classList.toggle('compact', visibleCount >= 5);
}

window.toggleCloudflareUI = function() {
    const isOn = document.getElementById('cfgCloudflareSwitch').checked;
    const cont = document.getElementById('container-cloudflare');
    if (cont) {
        if(isOn) cont.classList.remove('hidden');
        else cont.classList.add('hidden');
    }
}
window.toggleProgressBridge = async function() {
    const isChecked = document.getElementById('cfgProgressBridgeSwitch').checked;
    if (isChecked) {
        const confirmed = await window.appConfirm(
            "Enable ADetailer and upscale progress? Works with Resolver Bridge or the original Progress Bridge on Forge Neo.",
            { title: 'Progress Bridge', okText: 'ENABLE', link: { text: 'Resolver Bridge', url: BRIDGE_SETUP_URL } }
        );
        if (confirmed) {
            localStorage.setItem('bojroProgressBridgeEnabled', 'true');
        } else {
            document.getElementById('cfgProgressBridgeSwitch').checked = false;
        }
    } else {
        localStorage.setItem('bojroProgressBridgeEnabled', 'false');
    }
}
window.toggleSaac = async function() {
    const isChecked = document.getElementById('cfgSaacSwitch').checked;

    if (isChecked) {
        const hasDb = window.SaacManager ? await window.SaacManager.hasCachedDb() : false;
        const message = hasDb
            ? "Enable Character Select?"
            : "Enable Character Selector for WAI-IL Models? (This will download approx 125MB of data on first use and will show all available characters for v16+ models.)";

        const confirmed = await window.appConfirm(message, { title: 'Character Select', okText: 'ENABLE' });
        if (confirmed) {
            localStorage.setItem('bojroSaacEnabled', 'true');
            document.getElementById('btn-saac-trigger')?.classList.remove('hidden');
            if(window.SaacManager) window.SaacManager.init(); 
        } else {
            // If they cancel, turn the switch back off
            document.getElementById('cfgSaacSwitch').checked = false;
        }
    } else {
        localStorage.setItem('bojroSaacEnabled', 'false');
        document.getElementById('btn-saac-trigger')?.classList.add('hidden');
    }
}

// Off by default. No confirmation needed: just a visibility toggle for fields that default to no effect.
window.toggleUpscaleExpFeatures = function() {
    const isChecked = document.getElementById('cfgUpscaleExpSwitch').checked;
    localStorage.setItem('bojroUpscaleExpEnabled', isChecked ? 'true' : 'false');
    document.getElementById('upscaleExpFields')?.classList.toggle('hidden', !isChecked);

    // On disable, reset the underlying values to their defaults as well as hiding the fields, since runUpscaleJob() reads them regardless of visibility.
    if (!isChecked) {
        const gfpgan = document.getElementById('upscale_gfpgan_visibility');
        const cfVisibility = document.getElementById('upscale_codeformer_visibility');
        const cfWeight = document.getElementById('upscale_codeformer_weight');
        if (gfpgan) gfpgan.value = 0;
        if (cfVisibility) cfVisibility.value = 0;
        if (cfWeight) cfWeight.value = 0;
    }
}

// Visibility only; disabling does not reset Never OOM's settings.
window.toggleNeverOomVisibility = function() {
    const isChecked = document.getElementById('cfgNeverOomSwitch').checked;
    localStorage.setItem('bojroNeverOomVisible', isChecked ? 'true' : 'false');
    document.querySelectorAll('.neveroom-box').forEach(el => el.classList.toggle('hidden', !isChecked));
}

// Show Dev Power; the key stores the hidden state.
window.toggleDevPowerVisibility = function() {
    const hide = !document.getElementById('cfgShowDevPowerSwitch').checked;
    localStorage.setItem('bojroHideDevPower', hide ? 'true' : 'false');
    document.getElementById('devPowerSection')?.classList.toggle('hidden', hide);
}

// Magic Prompt: the button on every tab's Prompt title.
window.toggleMagicPromptHidden = function(on) {
    localStorage.setItem('bojroHideMagicPrompt', on ? 'true' : 'false');
    document.body.classList.toggle('hide-magic-prompt', on);
    if (window.Scene) Scene.paintVisibility();
};
// Show model hints: Flux's GGUF hint, Qwen's Z-Image Turbo hint and special GENERATE labels, which don't match every setup (Nunchaku/SVDQuant, Qwen-Image-Lightning, etc). The key stores the hidden state.
// Show UI hints: the grey how-to text across the app (body.no-ui-hints, style.css).
window.toggleUiHints = function() {
    const hide = !document.getElementById('cfgShowUiHintsSwitch').checked;
    localStorage.setItem('bojroHideUiHints', hide ? 'true' : 'false');
    document.body.classList.toggle('no-ui-hints', hide);
}
// Show model button names: QUANTUM / TURBO GENERATE on Flux / Z-Image (the setting was "Show model hints").
window.toggleModelHintsVisibility = function() {
    const hide = !document.getElementById('cfgShowModelHintsSwitch').checked;
    localStorage.setItem('bojroHideModelHints', hide ? 'true' : 'false');
    if (typeof updateGenerateButtonLabel === 'function') updateGenerateButtonLabel();
}

// Show loading circle: the spinner above the results of the main tabs and the Inpaint/img2img/Upscale tab while a job runs. On by default. Applied as a body class (see style.css) so the generation logic is untouched; takes effect immediately.
function applyGenSpinnerHidden(hidden) {
    document.body.classList.toggle('hide-gen-spinner', hidden);
}
// Show & Download Batch Grids (see batchGridsEnabled(), utils.js). Off by default; applies to jobs built after it is switched, since each job is stamped with the grid plan.
window.toggleBatchGrids = function() {
    const isChecked = document.getElementById('cfgShowBatchGridsSwitch').checked;
    localStorage.setItem('bojroShowBatchGrids', isChecked ? 'true' : 'false');
    // The size-limit row appears only with grids on (its setting is kept; see batchGridLimitEnabled(), utils.js).
    document.getElementById('batchGridLimitRow')?.classList.toggle('hidden', !isChecked);
}
window.togglePromptFormat = function() {
    const isChecked = document.getElementById('cfgPromptFormatSwitch').checked;
    localStorage.setItem('bojroPromptFormat', isChecked ? 'true' : 'false');
    document.getElementById('promptFormatBlurRow')?.classList.toggle('hidden', !isChecked);
}
// Limit Batch Grid to 1024px (see batchGridMaxEdge(), utils.js): caps the long edge at 1024px instead of 2048px.
window.toggleBatchGridLimit = function() {
    const isChecked = document.getElementById('cfgLimitBatchGridSwitch').checked;
    localStorage.setItem('bojroLimitBatchGrid', isChecked ? 'true' : 'false');
}
window.toggleUpdateNotices = function() {
    const isOn = document.getElementById('cfgUpdateNoticesSwitch').checked;
    localStorage.setItem('bojroUpdateNoticesOff', isOn ? 'false' : 'true');
}
function applyLowBitsRowsVisible(show) {
    ['lowbitsgenRow', 'lowbitsinpRow'].forEach(id => document.getElementById(id)?.classList.toggle('hidden', !show));
}
window.toggleLowBitsRows = function() {
    const isOn = document.getElementById('cfgShowLowBitsSwitch').checked;
    localStorage.setItem('bojroShowLowBitsRows', isOn ? 'true' : 'false');
    applyLowBitsRowsVisible(isOn);
}
window.toggleFloatingBrushBar = function() {
    const isOn = document.getElementById('cfgFloatingBrushSwitch').checked;
    localStorage.setItem('bojroFloatingBrushSize', isOn ? 'true' : 'false');
    if (typeof updateFloatingBrushBar === 'function') updateFloatingBrushBar();
}
// Show mode selector (Advanced Control only): off keeps the search box at the top of Config in the Mode selector's
// place (body.no-mode-bar with .adv-control, style.css). Switching it either way starts from a closed search.
function applyModeBar() {
    const off = localStorage.getItem('bojroHideModeBar') === 'true';
    if (off === document.body.classList.contains('no-mode-bar')) return;
    if (typeof window.closeCfgSearch === 'function') {
        document.body.classList.remove('no-mode-bar');
        window.closeCfgSearch();
    }
    document.body.classList.toggle('no-mode-bar', off);
}
// Show modules override: off hides Modules Override on the tabs other than SDXL (body.no-modules, style.css); what's
// set there still applies.
window.toggleModulesShown = function() {
    const hide = !document.getElementById('cfgShowModulesSwitch').checked;
    localStorage.setItem('bojroHideModules', hide ? 'true' : 'false');
    document.body.classList.toggle('no-modules', hide);
};
window.toggleModeBar = function() {
    localStorage.setItem('bojroHideModeBar', document.getElementById('cfgShowModeBarSwitch').checked ? 'false' : 'true');
    applyModeBar();
};
window.toggleGenSpinnerVisibility = function() {
    const hide = !document.getElementById('cfgShowGenSpinnerSwitch').checked;
    localStorage.setItem('bojroHideGenSpinner', hide ? 'true' : 'false');
    applyGenSpinnerHidden(hide);
}

// ADetailer's indented rows (model settings, ControlNet [ADetailer], extra passes) show while ADetailer is shown for a
// model (Show ADetailer > MANAGE, showfor.js); with none, extra passes are switched off.
window.updateExtraAdetailerPassesToggleState = function() {
    const sw = document.getElementById('cfgShowExtraAdetailerPassesSwitch');
    const anyAdetailerVisible = !!(window.ShowFor && ShowFor.any('adetailer'));
    document.getElementById('adetailerExtraRow')?.classList.toggle('hidden', !anyAdetailerVisible);
    if (sw) {
        sw.disabled = !anyAdetailerVisible;
        if (!anyAdetailerVisible && sw.checked && !window.ForgeSys?.extOff('adetailer')) {
            sw.checked = false;
            if (typeof toggleExtraAdetailerPasses === 'function') toggleExtraAdetailerPasses();
        }
    }
    const labelsRow = document.getElementById('adetailerLabelsRow');
    if (labelsRow) labelsRow.classList.toggle('hidden', !anyAdetailerVisible);
    // ControlNet [ADetailer] shows only when ADetailer and ControlNet are both shown for some model.
    const cnRow = document.getElementById('adetailerControlNetRow');
    if (cnRow) cnRow.classList.toggle('hidden', !(anyAdetailerVisible && window.ShowFor && ShowFor.any('controlnet')));
    if (window.ForgeSys && ForgeSys.paintSettings) ForgeSys.paintSettings();
}

// Turning this off resets every pass's ControlNet model to "None" (the model field is the on/off switch) and persists it, so no hidden pass keeps sending a ControlNet override.
window.toggleAdetailerControlNet = function() {
    const isChecked = document.getElementById('cfgAdetailerControlNetSwitch').checked;
    localStorage.setItem('bojroAdetailerControlNet', isChecked ? 'true' : 'false');
    document.querySelectorAll('.adetailer-cn-section').forEach(el => el.classList.toggle('feature-hidden', !isChecked));
    if (!isChecked) {
        const modes = ['xl', 'img2img', 'inp', 'qwen', 'flux', 'anima', 'krea'];
        const clear = () => {
            modes.forEach(mode => {
                let touched = false;
                for (let n = 1; n <= AD_PASSES; n++) {
                    localStorage.setItem(`bojro_${mode}_adetailer_${n}_cn_model`, 'None');
                    const modelEl = document.getElementById(`${mode}_adetailer_${n}_cn_model`);
                    if (modelEl && modelEl.value !== 'None') {
                        modelEl.value = 'None';
                        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(`${mode}_adetailer_${n}_cn_model`);
                        touched = true;
                    }
                }
                if (touched && typeof saveAdetailer === 'function') saveAdetailer(mode);
            });
        };
        if (window.AdLazy && AdLazy.quiet) AdLazy.quiet(clear); else clear();
    }
}

// User-editable model-filename to singular/plural toast wording, read by guessAdetailerLabel() (engine.js) before its built-in guesses. Stored as an array so row order is kept.
function getCustomAdetailerLabels() {
    try {
        const raw = localStorage.getItem('bojroCustomAdetailerLabels');
        const arr = raw ? JSON.parse(raw) : [];
        // Toast words are lower case: ones saved before are made so.
        let changed = false;
        arr.forEach(e => ['singular', 'plural'].forEach(f => { if (e && typeof e[f] === 'string' && e[f] !== e[f].toLowerCase()) { e[f] = e[f].toLowerCase(); changed = true; } }));
        if (changed) localStorage.setItem('bojroCustomAdetailerLabels', JSON.stringify(arr));
        return arr;
    } catch (e) { return []; }
}
function setCustomAdetailerLabels(arr) {
    localStorage.setItem('bojroCustomAdetailerLabels', JSON.stringify(arr));
}

// A list in a window cut to whole rows: the room the window leaves it (flex column), less any part row at the bottom.
// Measured on a closed row (8px gaps), so an opened row scrolls inside it.
function fitListWholeRows(list) {
    if (!list || !list.getClientRects().length) return;
    list.style.maxHeight = '';
    const rows = [...list.querySelectorAll(':scope > .adm-row')];
    const row = rows.find(r => !r.classList.contains('open')) || rows[0];
    if (!row || list.scrollHeight <= list.clientHeight + 1) return;
    const h = row.offsetHeight + 8;
    list.style.maxHeight = `${Math.max(1, Math.floor((list.clientHeight + 8) / h)) * h - 8}px`;
}
window.addEventListener('resize', () => ['adetailerLabelsList', 'acwList'].forEach(id => fitListWholeRows(document.getElementById(id))));

// ---- Class Words (ADetailer Ultimate's class names in toasts) ----
const AD_CLASS_WORDS_KEY = 'bojroAdClassWords', AD_CLASS_SORT_KEY = 'bojroAdClassWordsSort';
const AD_PAIRS = ['binoculars', 'earphones', 'eyeglasses', 'goggles', 'glasses', 'headphones', 'jeans', 'leggings', 'pants', 'pliers', 'scissors', 'shorts', 'sunglasses', 'tights', 'tongs', 'trousers', 'tweezers'];
const AD_IRREGULAR = [['child', 'children'], ['deer', 'deer'], ['fish', 'fish'], ['foot', 'feet'], ['goose', 'geese'], ['knife', 'knives'], ['leaf', 'leaves'], ['man', 'men'], ['mouse', 'mice'], ['person', 'people'], ['sheep', 'sheep'], ['shelf', 'shelves'], ['tooth', 'teeth'], ['wolf', 'wolves'], ['woman', 'women']];
function adClassWordsDefault() {
    return AD_PAIRS.map(c => ({ c, s: `pair of ${c}`, p: `pairs of ${c}`, t: 0 })).concat(AD_IRREGULAR.map(([c, p]) => ({ c, s: c, p, t: 0 })));
}
// The list as kept (the built-in words until the first change; a deleted one stays deleted).
function adClassWords() {
    try { const a = JSON.parse(localStorage.getItem(AD_CLASS_WORDS_KEY)); if (Array.isArray(a)) return a.filter(e => e && e.c); } catch (e) { }
    return adClassWordsDefault();
}
function setAdClassWords(a) { try { localStorage.setItem(AD_CLASS_WORDS_KEY, JSON.stringify(a)); } catch (e) { } }
// A class's words, matched without regard to capitals: {s, p}, or null (the spelling rules).
// Underscores count as spaces (deepfashion's short_sleeved_shirt is short sleeved shirt).
const adClassKey = c => String(c || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
window.adClassWordFor = function(name) {
    const k = adClassKey(name);
    const e = adClassWords().find(x => adClassKey(x.c) === k);
    return e && (e.s || e.p) ? { s: e.s || k, p: e.p || e.s || k } : null;
};
const adWorldModel = m => /world|yoloe/i.test(String(m));
window.AdClassWords = (() => {
    const $ = id => document.getElementById(id);
    const recent = () => localStorage.getItem(AD_CLASS_SORT_KEY) === 'recent';
    const open = new Set();
    const say = t => { if (typeof Toast !== 'undefined') Toast.show({ text: t, duration: 'short' }); };
    const preview = e => `1 ${e.s || e.c} detected • 3 ${e.p || e.s || e.c} detected`;
    function paint() {
        const list = $('acwList'); if (!list) return;
        const q = ($('acwSearch')?.value || '').trim().toLowerCase();
        $('acwSearchClear')?.classList.toggle('hidden', !q);
        const sb = $('acwSort');
        if (sb) { sb.innerHTML = `<i data-lucide="${recent() ? 'clock' : 'arrow-down-a-z'}" width="18" height="18"></i>`; sb.title = sb.ariaLabel = recent() ? 'Sort: Recently added' : 'Sort: A-Z'; }
        let words = adClassWords().filter(e => !q || e.c.toLowerCase().includes(q) || (e.s || '').toLowerCase().includes(q) || (e.p || '').toLowerCase().includes(q));
        const az = (a, b) => a.c.localeCompare(b.c, undefined, { sensitivity: 'base' });
        words.sort(recent() ? (a, b) => (b.t || 0) - (a.t || 0) || az(a, b) : az);
        list.innerHTML = words.length ? '' : `<div class="empty-note">${q ? 'No class words match.' : 'No class words. Add one below.'}</div>`;
        words.forEach(e => {
            const o = open.has(e.c), row = document.createElement('div');
            row.className = `ad-label-card adm-row acw-row${o ? ' open' : ''}`;
            row.dataset.c = e.c;
            row.innerHTML = `<div class="adm-head"><i data-lucide="${o ? 'chevron-down' : 'chevron-right'}" width="18" height="18" class="adm-chev"></i><div class="adm-name"><b></b><span></span></div>
                <button type="button" class="card-btn card-btn-delete adm-bin" title="Delete" aria-label="Delete"><i data-lucide="trash-2" width="16" height="16"></i></button></div>
                <div class="adm-body${o ? '' : ' hidden'}"><div class="row" style="gap:10px;">
                    <div class="col"><label>Singular</label><input type="text" class="acw-s" autocomplete="off" autocapitalize="none" spellcheck="false" style="text-transform:lowercase;"></div>
                    <div class="col"><label>Plural</label><input type="text" class="acw-p" autocomplete="off" autocapitalize="none" spellcheck="false" style="text-transform:lowercase;"></div>
                </div><div class="ad-label-preview"></div></div>`;
            const name = row.querySelector('.adm-name b'), sub = row.querySelector('.adm-name span'), pre = row.querySelector('.ad-label-preview');
            const show = x => { name.textContent = x.c; sub.textContent = `${x.s || x.c} / ${x.p || x.s || x.c}`; pre.textContent = preview(x); };
            show(e);
            row.querySelector('.acw-s').value = e.s || ''; row.querySelector('.acw-s').placeholder = e.c;
            row.querySelector('.acw-p').value = e.p || ''; row.querySelector('.acw-p').placeholder = adetailerPlural(e.c);
            ['s', 'p'].forEach(f => { row.querySelector(`.acw-${f}`).oninput = ev => {
                const all = adClassWords(), x = all.find(y => y.c === e.c); if (!x) return;
                x[f] = ev.target.value.toLowerCase(); setAdClassWords(all); show(x); paintCount();
            }; });
            row.querySelector('.adm-bin').onclick = ev => { ev.stopPropagation(); setAdClassWords(adClassWords().filter(y => y.c !== e.c)); open.delete(e.c); paint(); paintCount(); };
            row.querySelector('.adm-head').onclick = () => {
                const opening = !open.has(e.c);
                if (opening) open.add(e.c); else open.delete(e.c);
                const top = list.scrollTop;
                paint();
                list.scrollTop = top;
                if (opening) requestAnimationFrame(() => { const r = [...list.querySelectorAll('.acw-row')].find(x => x.dataset.c === e.c); if (r) r.scrollIntoView({ block: 'nearest', behavior: 'instant' }); });
            };
            list.appendChild(row);
        });
        if (typeof lucide !== 'undefined') lucide.createIcons();
        fitListWholeRows(list);
    }
    // A class's likely words: pair of ... for pairs (tweezers), the irregular ones (person, people), else an s.
    function wordsOf(c) {
        const last = c.split(' ').pop(), ir = AD_IRREGULAR.find(([a]) => a === c || a === last);
        if (AD_PAIRS.includes(last)) return [`pair of ${c}`, `pairs of ${c}`];
        if (ir) return [c, c.slice(0, c.length - last.length) + ir[1]];
        return [c, adetailerPlural(c)];
    }
    // Leaving the class box fills Singular and Plural (ones typed in are kept), to change before ADD.
    function guess() {
        const c = ($('acwWord')?.value || '').trim().toLowerCase().replace(/\s+/g, ' '), s = $('acwNewS'), p = $('acwNewP');
        if (!s || !p) return;
        const [ws, wp] = c ? wordsOf(c) : ['', ''];
        if (!s.dataset.edited) s.value = ws;
        if (!p.dataset.edited) p.value = wp;
    }
    function add() {
        const inp = $('acwWord'), c = (inp?.value || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (!c) { inp?.focus(); return; }
        guess();
        const sb = $('acwNewS'), pb = $('acwNewP'), [ws, wp] = wordsOf(c);
        const one = (sb?.value || '').trim().toLowerCase() || ws, many = (pb?.value || '').trim().toLowerCase() || wp;
        const all = adClassWords();
        if (!all.some(x => x.c.toLowerCase() === c)) { all.push({ c, s: one, p: many, t: Date.now() }); setAdClassWords(all); }
        else say(`${c} is already in the list`);
        inp.value = ''; open.add(all.find(x => x.c.toLowerCase() === c).c);
        [sb, pb].forEach(b => { if (b) { b.value = ''; b.dataset.edited = ''; } });
        const s = $('acwSearch'); if (s) s.value = '';
        paint(); paintCount();
        const row = [...document.querySelectorAll('#acwList .acw-row')].find(r => r.dataset.c.toLowerCase() === c);
        if (row) { row.scrollIntoView({ block: 'nearest' }); row.querySelector('.acw-s')?.focus(); }
    }
    function toggleSort() {
        const r = !recent();
        try { localStorage.setItem(AD_CLASS_SORT_KEY, r ? 'recent' : 'az'); } catch (e) { }
        say(r ? 'Recently added first' : 'A-Z');
        paint();
    }
    function clearSearch() { const s = $('acwSearch'); if (s) s.value = ''; paint(); }
    // The count on every MANAGE CLASS WORDS button.
    function paintCount() { const n = adClassWords().length; document.querySelectorAll('.acw-manage-n').forEach(el => { el.textContent = n; }); }
    function openWin() { open.clear(); $('acwModal').classList.remove('hidden'); clearSearch(); }
    function close() { $('acwModal').classList.add('hidden'); }
    return { open: openWin, close, add, guess, paint, paintCount, toggleSort, clearSearch };
})();

// ---- ADetailer models on the PC ----
const AD_HIDDEN_KEY = 'bojroAdHidden';
function adHiddenModels() { try { return new Set(JSON.parse(localStorage.getItem(AD_HIDDEN_KEY)) || []); } catch (e) { return new Set(); } }
// The models on the PC: as Forge listed them, or (not asked yet) the built-in list the menus start with.
function adModelsOnPc() {
    if (Array.isArray(window.adInstalledModels) && window.adInstalledModels.length) return window.adInstalledModels.slice();
    const s = window.AdLazy ? AdLazy.peek('xl_adetailer_1_model') : document.getElementById('xl_adetailer_1_model');
    if (!s) return [];
    if (!s._builtIn) s._builtIn = Array.from(s.options).map(o => o.value).filter(Boolean);
    return s._builtIn.slice();
}
// Every Detection Model menu: the models on the PC less the hidden ones (a pass's own model stays). Returns the count.
function fillAdetailerModelMenus() {
    return window.AdLazy ? AdLazy.quiet(fillAdetailerModelMenus0) : fillAdetailerModelMenus0();
}
function fillAdetailerModelMenus0() {
    const all = adModelsOnPc(), hidden = adHiddenModels(), shown = adMenuNames();
    let n = 0;
    ['xl', 'flux', 'qwen', 'anima', 'krea', 'inp', 'img2img'].forEach(mode => {
        Array.from({ length: AD_PASSES }, (_, i) => i + 1).forEach(slot => {
            const el = document.getElementById(`${mode}_adetailer_${slot}_model`);
            if (!el) return;
            const on = document.getElementById(`${mode}_adetailer_${slot}_enable`);
            const saved = localStorage.getItem(`bojro_${mode}_adetailer_${slot}_model`) || (on && on.checked ? el.value : '');
            el.innerHTML = '';
            all.filter(m => !hidden.has(m) || m === saved).forEach(name => el.appendChild(new Option(shown.get(name) || name, name)));
            if (saved && Array.from(el.options).some(o => o.value === saved)) el.value = saved;
            n++;
        });
    });
    if (typeof paintAdChipNames === 'function') paintAdChipNames();
    if (typeof refreshAllModelPickerTriggers === 'function') refreshAllModelPickerTriggers();
    return n;
}
window.fillAdetailerModelMenus = fillAdetailerModelMenus;
window.toggleAdModelShown = function(model, on) {
    const h = adHiddenModels();
    if (on) h.delete(model); else h.add(model);
    localStorage.setItem(AD_HIDDEN_KEY, JSON.stringify([...h]));
    const row = [...document.querySelectorAll('#adetailerLabelsList .adm-row')].find(r => r.dataset.m === model);
    if (row) row.classList.toggle('off', !on);
    fillAdetailerModelMenus();
};
const adShownName = m => String(m).replace(/\.(pt|pth|safetensors)$/i, '');
const adEntryIndex = (entries, model) => entries.findIndex(e => e && e.match === model);
const adHasSettings = e => !!(e && (e.name || e.singular || e.plural || e.display));
const adSub = e => (e && (e.name || e.singular || e.plural) ? [String(e.name || '').toUpperCase(), [e.singular, e.plural].filter(Boolean).join(' / ')].filter(Boolean).join(' · ') : 'Default settings');
// A model's display name (ADetailer Model Settings), for the Detection Model menus; the file name when it has none.
function adMenuNames() { const m = new Map(); getCustomAdetailerLabels().forEach(e => { if (e && e.match && String(e.display || '').trim()) m.set(e.match, String(e.display).trim()); }); return m; }
const adListName = (model, e) => (e && String(e.display || '').trim()) || adShownName(model);
const adListSub = (model, e) => (e && String(e.display || '').trim() ? `${adShownName(model)} · ${adSub(e)}` : adSub(e));
// A model file renamed or moved on the PC (civitai.js): what the app keeps by its name follows (the pass settings each
// tab remembers are kept under the name; values elsewhere are swapped by moveNamed()).
window.moveAdModelData = function(a, b) {
    let sets = {};
    try { sets = JSON.parse(localStorage.getItem('bojroAdModelSets')) || {}; } catch (e) { return; }
    let moved = false;
    Object.values(sets).forEach(m => { if (m && m[a] && !m[b]) { m[b] = m[a]; delete m[a]; moved = true; } });
    if (moved) try { localStorage.setItem('bojroAdModelSets', JSON.stringify(sets)); } catch (e) { }
};
const adOpenRows = new Set();
// One field of a model's row (its entry made on first use).
window.adModelInput = function(model, field, input) {
    const entries = getCustomAdetailerLabels();
    let i = adEntryIndex(entries, model);
    if (i < 0) { entries.push({ match: model, name: '', singular: '', plural: '' }); setCustomAdetailerLabels(entries); i = entries.length - 1; }
    if (field === 'name') updateAdChipName(i, input);
    else if (field === 'display') { entries[i].display = input.value.slice(0, 60); setCustomAdetailerLabels(entries); clearTimeout(window.adMenuNamesT); window.adMenuNamesT = setTimeout(fillAdetailerModelMenus, 300); }
    else { entries[i][field] = input.value.toLowerCase(); setCustomAdetailerLabels(entries); }
    const e = getCustomAdetailerLabels()[i], row = input.closest('.adm-row');
    if (row) {
        row.querySelector('.adm-name b').textContent = adListName(model, e);
        row.querySelector('.adm-name span').textContent = adListSub(model, e);
        row.querySelector('.ad-label-preview').textContent = typeof adClassBasedModel === 'function' && adClassBasedModel(model) ? 'Toast words come from Class Words.' : adetailerLabelPreview(e);
        row.querySelector('.adm-bin').classList.toggle('adm-dim', !adHasSettings(e));
    }
};
window.clearAdModelSettings = async function(model) {
    const entries = getCustomAdetailerLabels(), i = adEntryIndex(entries, model);
    let sets = {};
    try { sets = JSON.parse(localStorage.getItem('bojroAdModelSets')) || {}; } catch (e) { }
    const inSets = Object.values(sets).some(m => m && m[model]);
    if (!adHasSettings(entries[i]) && !inSets) return;
    const ok = await window.appConfirm(`Its display name, chip name, toast words and the pass settings each tab remembers for it go.`, { title: `Clear ${adShownName(model)}'s Settings?`, okText: 'CLEAR', danger: true });
    if (!ok) return;
    if (i >= 0) { entries.splice(i, 1); setCustomAdetailerLabels(entries); }
    Object.values(sets).forEach(m => { if (m) delete m[model]; });
    localStorage.setItem('bojroAdModelSets', JSON.stringify(sets));
    renderAdetailerLabelsList();
    paintAdChipNames();
};
window.openAdetailerLabelsModal = function() {
    document.getElementById('adetailerLabelsModal').classList.remove('hidden');
    renderAdetailerLabelsList();
}
window.closeAdetailerLabelsModal = function() {
    document.getElementById('adetailerLabelsModal').classList.add('hidden');
}

function renderAdetailerLabelsList() {
    const list = document.getElementById('adetailerLabelsList');
    if (!list) return;
    const entries = getCustomAdetailerLabels(), hidden = adHiddenModels();
    let sets = {};
    try { sets = JSON.parse(localStorage.getItem('bojroAdModelSets')) || {}; } catch (e) { }
    const shownAs = m => adListName(m, entries[adEntryIndex(entries, m)]);
    const models = adModelsOnPc().sort((x, y) => shownAs(x).localeCompare(shownAs(y), undefined, { sensitivity: 'base', numeric: true }));
    const w = adChipWidth();
    list.innerHTML = models.length ? '' : '<div class="empty-note">No detection models found on the PC.</div>';
    models.forEach(model => {
        const e = entries[adEntryIndex(entries, model)] || { match: model, name: '', singular: '', plural: '' };
        const open = adOpenRows.has(model), on = !hidden.has(model);
        // Several or open classes (deepfashion, YOLO-World): toast words per class, from Class Words.
        const byClass = typeof adClassBasedModel === 'function' && adClassBasedModel(model);
        const any = adHasSettings(e) || Object.values(sets).some(m => m && m[model]);
        const row = document.createElement('div');
        row.className = `ad-label-card adm-row${on ? '' : ' off'}${open ? ' open' : ''}`;
        row.dataset.m = model;
        const q = JSON.stringify(model).replace(/"/g, '&quot;');
        row.innerHTML = `
            <div class="adm-head">
                <i data-lucide="${open ? 'chevron-down' : 'chevron-right'}" width="18" height="18" class="adm-chev"></i>
                <div class="adm-name"><b></b><span></span></div>
                <button class="card-btn card-btn-delete adm-bin${any ? '' : ' adm-dim'}" title="Clear its settings" aria-label="Clear its settings" onclick="event.stopPropagation(); clearAdModelSettings(${q})"><i data-lucide="trash-2" width="16" height="16"></i></button>
                <input type="checkbox" class="bojro-switch" aria-label="Show in the Detection Model menus" ${on ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleAdModelShown(${q}, this.checked)">
            </div>
            <div class="adm-body${open ? '' : ' hidden'}">
                <div class="col"><label>Display name</label>
                    <input type="text" class="adm-display" value="${escapeHtmlAttr(e.display || '')}" placeholder="${escapeHtmlAttr(adShownName(model))}" maxlength="60" autocomplete="off" spellcheck="false" oninput="adModelInput(${q}, 'display', this)">
                </div>
                <div class="col"><label>Chip name</label>
                    <div class="row" style="gap:8px; align-items:stretch;">
                        <input type="text" class="ad-chip-name-input" value="${escapeHtmlAttr(e.name || '')}" autocomplete="off" spellcheck="false" style="text-transform:uppercase; flex:1; min-width:0;" oninput="adModelInput(${q}, 'name', this)">
                        <div class="ad-pass-chip active ad-chip-preview"><span class="ad-pass-num">1</span><input type="checkbox" checked tabindex="-1" onclick="return false"><span class="ad-pass-name"></span></div>
                    </div>
                </div>
${byClass ? '' : `                <div class="row" style="gap:10px;">
                    <div class="col"><label>Singular</label><input type="text" placeholder="face" value="${escapeHtmlAttr(e.singular || '')}" style="text-transform:lowercase;" autocapitalize="none" oninput="adModelInput(${q}, 'singular', this)"></div>
                    <div class="col"><label>Plural</label><input type="text" placeholder="faces" value="${escapeHtmlAttr(e.plural || '')}" style="text-transform:lowercase;" autocapitalize="none" oninput="adModelInput(${q}, 'plural', this)"></div>
                </div>`}
                <div class="ad-label-preview"></div>
            </div>`;
        row.querySelector('.adm-name b').textContent = adListName(model, e);
        row.querySelector('.adm-name span').textContent = adListSub(model, e);
        row.querySelector('.ad-label-preview').textContent = byClass ? 'Toast words come from Class Words.' : adetailerLabelPreview(e);
        row.querySelector('.ad-chip-preview .ad-pass-name').textContent = e.name || '';
        row.querySelector('.ad-chip-preview').style.width = `${w}px`;
        row.querySelector('.adm-head').onclick = () => {
            if (adOpenRows.has(model)) adOpenRows.delete(model); else adOpenRows.add(model);
            const o = adOpenRows.has(model);
            row.classList.toggle('open', o);
            row.querySelector('.adm-body').classList.toggle('hidden', !o);
            row.querySelector('.adm-chev').outerHTML = `<i data-lucide="${o ? 'chevron-down' : 'chevron-right'}" width="18" height="18" class="adm-chev"></i>`;
            if (typeof lucide !== 'undefined') lucide.createIcons();
            if (o) requestAnimationFrame(() => row.isConnected && row.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
        };
        list.appendChild(row);
    });
    const sw = document.getElementById('adChipNamesSwitch');
    if (sw) sw.checked = adChipNamesOn();
    if (typeof lucide !== 'undefined') lucide.createIcons();
    // MANAGE CLASS WORDS while a world model is on the PC; the window grows by it, so the list keeps its rows.
    const world = models.some(adWorldModel), cwb = document.getElementById('acwOpenBtn');
    if (cwb) cwb.classList.toggle('hidden', !world);
    document.getElementById('adetailerLabelsModal')?.classList.toggle('has-cw', world);
    if (window.AdClassWords) AdClassWords.paintCount();
    fitListWholeRows(list);
}

// ---- Chip names ----
const AD_CHIP_NAMES_KEY = 'bojroAdChipNames';
function adChipNamesOn() { return localStorage.getItem(AD_CHIP_NAMES_KEY) !== 'false'; }
window.toggleAdChipNames = function(on) {
    localStorage.setItem(AD_CHIP_NAMES_KEY, on ? 'true' : 'false');
    paintAdChipNames();
};
// The narrowest pass chip (four to a row): measured from one on screen, else worked out from the app's width.
function adChipWidth() {
    const c = [...document.querySelectorAll('.ad-pass-chip:not(.ad-chip-preview)')].find(x => x.offsetWidth > 0);
    if (c) { try { localStorage.setItem('bojroAdChipW', String(c.offsetWidth)); } catch (e) { } return c.offsetWidth; }
    const saved = Number(localStorage.getItem('bojroAdChipW'));
    if (saved > 0) return saved;
    return Math.floor((Math.min(window.innerWidth, 650) - 32 - 34 - 18) / 4);
}
// Whether a name fits on a chip's second line (its own font, upper case).
let adChipCanvas = null;
function adChipNameFits(text) {
    const probe = document.querySelector('.ad-chip-preview .ad-pass-name, .ad-pass-name');
    if (!probe) return true;
    const cs = getComputedStyle(probe);
    adChipCanvas = adChipCanvas || document.createElement('canvas').getContext('2d');
    adChipCanvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const room = adChipWidth() - 16 - 2;
    return adChipCanvas.measureText(String(text).toUpperCase()).width <= room;
}
// A typed name is kept only while it fits; past that the box shows the last one that did, and flashes.
window.updateAdChipName = function(index, input) {
    const entries = getCustomAdetailerLabels();
    if (!entries[index]) return;
    let v = input.value;
    if (!adChipNameFits(v)) {
        // Back to what was there before this keystroke (or, if that was too long too, cut to fit).
        const last = typeof input._last === 'string' ? input._last : (entries[index].name || '');
        const pos = Math.max(0, (input.selectionStart || 0) - (v.length - last.length));
        v = last;
        while (v && !adChipNameFits(v)) v = v.slice(0, -1);
        input.value = v;
        try { input.setSelectionRange(Math.min(pos, v.length), Math.min(pos, v.length)); } catch (e) { }
        input.classList.add('full');
        clearTimeout(input._full);
        input._full = setTimeout(() => input.classList.remove('full'), 700);
    }
    input._last = v;
    entries[index].name = v.trim();
    setCustomAdetailerLabels(entries);
    const prev = input.closest('.ad-label-card')?.querySelector('.ad-chip-preview .ad-pass-name');
    if (prev) prev.textContent = v;
    paintAdChipNames();
};
// Each pass chip: the name set for its detection model (blank when none).
window.paintAdChipNames = function() {
    const on = adChipNamesOn();
    document.body.classList.toggle('ad-chip-names', on);
    if (!on) return;
    const byModel = new Map(getCustomAdetailerLabels().filter(e => e.match).map(e => [e.match, e.name || '']));
    document.querySelectorAll('.ad-pass-chip[id*="-adetailer-pass-chip-"]').forEach(chip => {
        const m = chip.id.match(/^(.+)-adetailer-pass-chip-(\d+)$/);
        if (!m) return;
        const sel = document.getElementById(`${m[1]}_adetailer_${m[2]}_model`);
        const model = (sel && sel.value) || localStorage.getItem(`bojro_${m[1]}_adetailer_${m[2]}_model`) || '';
        let span = chip.querySelector('.ad-pass-name');
        if (!span) { span = document.createElement('span'); span.className = 'ad-pass-name'; chip.appendChild(span); }
        span.textContent = byModel.get(model) || '';
    });
};
document.addEventListener('change', e => { if (e.target && /_adetailer_\d+_model$/.test(e.target.id || '')) paintAdChipNames(); });
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => paintAdChipNames()); else setTimeout(() => paintAdChipNames(), 0);
window.addEventListener('load', () => setTimeout(() => paintAdChipNames(), 300));

// A tab's passes built later (adlazy.js): its menus, the ADetailer Config settings and the per-model switches.
if (window.AdLazy) AdLazy.onBuilt((mode, root) => {
    const flag = key => localStorage.getItem(key) === 'true';
    root.querySelectorAll('.ad-pass-row-extra').forEach(el => el.classList.toggle('hidden', !flag('bojroShowExtraAdetailerPasses')));
    if (window.paintAdPassChips) paintAdPassChips(root);
    root.querySelectorAll('.adetailer-cn-section').forEach(el => el.classList.toggle('feature-hidden', !flag('bojroAdetailerControlNet')));
    const one = localStorage.getItem('bojroAutoGrowPrompt') === 'true' && flag('bojroOneRow');
    root.querySelectorAll('textarea[id*="_adetailer_"][id$="_prompt"]').forEach(el => { el.rows = one ? 1 : flag('bojroTallPrompt') ? 6 : 3; });
    root.querySelectorAll('textarea[id*="_adetailer_"][id$="_neg"]').forEach(el => { el.rows = one ? 1 : flag('bojroTallNeg') ? 6 : 3; });
    if (Array.isArray(window.adInstalledModels) && window.adInstalledModels.length) fillAdetailerModelMenus();
    // Models the bridge downloaded since (civitai.js addAdetailer()).
    (window.adAddedModels || []).forEach(n => root.querySelectorAll('select[id$="_model"][id*="_adetailer_"]').forEach(sel => {
        if (![...sel.options].some(o => o.value === n)) sel.appendChild(new Option(adMenuNames().get(n) || n, n));
        const saved = localStorage.getItem(`bojro_${sel.id}`);
        if (saved === n) sel.value = n;
    }));
    // The passes' ControlNet areas where the tab's model has ControlNet shown (as ShowFor.paintMode(), showfor.js).
    if (window.ShowFor) root.querySelectorAll('.adetailer-cn-section').forEach(el => el.classList.toggle('cn-off', !ShowFor.on('controlnet', ShowFor.modelOf(mode))));
    paintAdChipNames();
});

// The toast a row produces, for its preview line.
function adetailerLabelPreview(entry) {
    const one = entry.singular || 'face', many = entry.plural || 'faces';
    return `1 ${one} detected • 3 ${many} detected`;
}

// Passes 5-8: a second row of chips, hidden by default and toggled with this switch for all modes. Only the chip row is touched here; selectAdetailerPass() handles each pass's fields. Turning it off resets every mode to pass 1 so an extra pass isn't left selected and hidden.
window.toggleExtraAdetailerPasses = function() {
    const isChecked = document.getElementById('cfgShowExtraAdetailerPassesSwitch').checked;
    localStorage.setItem('bojroShowExtraAdetailerPasses', isChecked ? 'true' : 'false');
    if (!isChecked && typeof selectAdetailerPass === 'function') {
        const all = () => ['xl', 'flux', 'qwen', 'anima', 'krea', 'inp', 'img2img'].forEach(mode => selectAdetailerPass(mode, 1));
        if (window.AdLazy) AdLazy.quiet(all); else all();
    }
    document.querySelectorAll('.ad-pass-row-extra').forEach(el => el.classList.toggle('hidden', !isChecked));
    if (isChecked) warnAdetailerMaxTabs();
}

// Forge passes ADetailer-Neo at most Max Tabs + 1 passes, ADetailer Ultimate Max Tabs; no popup if all 8 already run. With Resolver Bridge 1.6.6:
// the tabs Forge runs with (a changed Max Tabs waits for a UI reload), and SET & RELOAD sets 8 and reloads.
async function warnAdetailerMaxTabs() {
    const run = window.ForgeSys && ForgeSys.runningAdTabs ? ForgeSys.runningAdTabs() : null;
    const extra = window.adetailerKind && adetailerKind() === 'ultimate' ? 0 : 1;
    const all = window.adPassLimit ? adPassLimit() : 8, tabsFor = extra ? 8 : all;
    if (run !== null) {
        if (run + extra >= all) return;
        const yes = await window.appConfirm(`Forge runs ${run + extra} of the ${all} passes. Set ADetailer max tabs to ${tabsFor} and reload Forge's UI?`,
            { title: 'Extra ADetailer Passes', okText: 'SET & RELOAD', cancelText: 'LATER' });
        if (yes) ForgeSys.setAdTabsTo(tabsFor, true);
        return;
    }
    let tabs = null;
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5000);
        const res = await fetch(`${HOST}/sdapi/v1/options`, { headers: getHeaders(), signal: ctrl.signal });
        clearTimeout(t);
        tabs = Number((await res.json())?.ad_max_models) || null;
    } catch (e) { }
    if (tabs && tabs + extra >= all) return;
    const runs = tabs ? `Forge is set to run ${tabs + extra}` : `By default, Forge runs ${4 + extra}`;
    window.appAlert(`${runs} ADetailer passes. To use all ${all}, set Settings > ADetailer > Max Tabs to ${tabsFor} in Forge, then reload the UI.`, { title: 'Extra ADetailer Passes' });
}


// Recent Uploads off: hides both RECENT buttons, stops saving and, once confirmed, clears them.
window.toggleRecentUploads = async function(on, el) {
    const histories = [window.AnalyzerHistory, window.EditHistory].filter(Boolean);
    if (!on) {
        const counts = await Promise.all(histories.map(async h => (await h.list()).length));
        if (counts.some(n => n)) {
            const ok = await window.appConfirm('Analyze and Crop & Edit upload history will be cleared.',
                { title: 'Recent Uploads', okText: 'TURN OFF', cancelText: 'CANCEL', danger: true });
            if (!ok) { if (el) el.checked = true; return; }
            await Promise.all(histories.map(h => h.clear()));
        }
    }
    ['bojroAnalyzerHistory', 'bojroEditHistory'].forEach(k => localStorage.setItem(k, on ? 'true' : 'false'));
    histories.forEach(h => h.applyVisibility());
}

// Analyzer Sticky Bar: applies at once; an open panel closes when switched off.
window.toggleAnalyzerStickyBar = function() {
    const isChecked = document.getElementById('cfgAnalyzerStickyBarSwitch').checked;
    localStorage.setItem('bojroAnalyzerStickyBar', isChecked ? 'true' : 'false');
    if (typeof updateAnalyzerStickyBar === 'function') updateAnalyzerStickyBar();
}

// Standard "Show X" pattern: off by default.
window.toggleFluxCacheVisibility = function() {
    const isChecked = document.getElementById('cfgFluxCacheSwitch').checked;
    localStorage.setItem('bojroShowFluxCache', isChecked ? 'true' : 'false');
    document.getElementById('fluxCacheSection')?.classList.toggle('hidden', !isChecked);
}

// Not tied to the Preview switch.
window.saveLivePreviewMobileDataAllowed = function() {
    const isChecked = document.getElementById('cfgLivePreviewMobileDataSwitch').checked;
    localStorage.setItem('bojroLivePreviewMobileDataAllowed', isChecked ? 'true' : 'false');
    syncLpMobileMethodRow();
    if (typeof refreshLivePreviewToggleInteractivity === 'function') refreshLivePreviewToggleInteractivity();
}

// Hide From Accessibility Services (off by default). The native side keeps its own copy, applied at launch.
;(function () {
    const KEY = 'bojroHideFromAccessibility';
    const send = hide => { try { window.Capacitor?.Plugins?.ResolverDevice?.setHideFromAccessibility?.({ hide }); } catch (e) { } };
    window.toggleHideFromAccessibility = function () {
        const hide = document.getElementById('cfgHideA11ySwitch').checked;
        localStorage.setItem(KEY, hide ? 'true' : 'false');
        send(hide);
    };
    const hide = localStorage.getItem(KEY) === 'true';
    const sw = document.getElementById('cfgHideA11ySwitch');
    if (sw) sw.checked = hide;
    // Keeps the native copy in step, e.g. after Restore Settings.
    send(hide);
})();

// Status bar icon of the progress and Generation Complete notifications (in the app only); the service reads the native copy.
;(function () {
    const KEY = 'bojroNotificationIcon';
    const ICONS = ['logo', 'badge', 'bold', 'sparkles'];
    const device = () => window.Capacitor?.Plugins?.ResolverDevice;
    const saved = () => { const v = localStorage.getItem(KEY); return ICONS.includes(v) ? v : 'logo'; };
    function show(icon) {
        document.querySelectorAll('#cfgNotifIconRow .notif-icon-btn').forEach(b => {
            const on = b.dataset.icon === icon;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
    }
    async function sendToNative(icon) {
        try { await device()?.setNotificationIcon({ icon }); } catch (e) { }
    }
    window.setNotificationIcon = function (icon) {
        if (!ICONS.includes(icon)) return;
        localStorage.setItem(KEY, icon);
        show(icon);
        sendToNative(icon);
    };
    (function init() {
        show(saved());
        if (!device()) return;
        document.getElementById('cfgNotifIconRow')?.classList.remove('hidden');
        // Keeps the native copy in step, e.g. after Reset App Configuration.
        sendToNative(saved());
    })();
})();

// Live Update progress notification (Android 16+, off by default); the service reads the native copy.
;(function () {
    const KEY = 'bojroLiveUpdate';
    const FILTER_PATH = 'Settings › Notifications › Sort and filter notifications (older One UI: Advanced settings › Filter notifications)';
    const device = () => window.Capacitor?.Plugins?.ResolverDevice;
    let isSamsung = false;

    async function sendToNative(on) {
        try { await device()?.setLiveUpdate({ enabled: on }); } catch (e) { }
    }
    async function openSettings() {
        try { await device().openNotificationSettings(); } catch (e) { }
    }

    window.toggleLiveUpdate = async function () {
        const on = document.getElementById('cfgLiveUpdateSwitch').checked;
        localStorage.setItem(KEY, on ? 'true' : 'false');
        sendToNative(on);
        if (!isSamsung) return;
        const message = on
            ? `On Samsung phones, the Live Update also leaves an empty "1 more notification" entry, and clearing either clears both.\n\nTo stop this, go to ${FILTER_PATH} and turn off Background activities.`
            : `If you turned off Background activities for Live Updates, you can turn it back on in ${FILTER_PATH}.`;
        if (await window.appConfirm(message, { title: 'Live Update Notification', okText: 'OPEN SETTINGS', cancelText: 'NOT NOW' })) openSettings();
    };

    (async function init() {
        const on = localStorage.getItem(KEY) === 'true';
        const sw = document.getElementById('cfgLiveUpdateSwitch');
        if (sw) sw.checked = on;
        if (!device()) return;
        try {
            const info = await device().getDeviceInfo();
            isSamsung = /samsung/i.test(info.manufacturer || '');
            if (info.sdk >= 36) document.getElementById('cfgLiveUpdateRow')?.classList.remove('hidden');
        } catch (e) { return; }
        // Keeps the native copy in step, e.g. after Reset App Configuration.
        sendToNative(on);
    })();
})();

// ---- Gallery columns ----
window.setGalleryColumns = function(c) {
    localStorage.setItem('bojroGalleryCols', c);
    applyGalleryLayout();
};
window.setGalleryWide = function(on) {
    localStorage.setItem('bojroGalleryWide', on ? 'true' : 'false');
    applyGalleryLayout();
};
function applyGalleryLayout() {
    const c = localStorage.getItem('bojroGalleryCols') || 'auto', wide = localStorage.getItem('bojroGalleryWide') !== 'false';
    ['3', '4', '5'].forEach(n => document.body.classList.toggle('gal-cols-' + n, c === n));
    document.body.classList.toggle('gal-wide', wide);
    document.querySelectorAll('#cfgGalleryCols .toggle-opt').forEach(b => b.classList.toggle('active', b.dataset.c === c));
    const sw = document.getElementById('cfgGalleryWideSwitch');
    if (sw) sw.checked = wide;
    checkGalleryColumns();
}
// The columns the grid shows; a change re-pages the gallery so the last row stays full.
function checkGalleryColumns() {
    const grid = document.getElementById('savedGalleryGrid');
    if (!grid || !grid.offsetParent) return;
    const n = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 3;
    if (n === galleryColumnCount) return;
    // Keep the first image shown on the page it lands on.
    const first = (galleryPage - 1) * galleryPerPage();
    galleryColumnCount = n;
    galleryPage = Math.floor(first / galleryPerPage()) + 1;
    if (typeof window.loadGallery === 'function') window.loadGallery();
}
(function () {
    const go = () => {
        applyGalleryLayout();
        const grid = document.getElementById('savedGalleryGrid');
        if (grid && window.ResizeObserver) new ResizeObserver(() => checkGalleryColumns()).observe(grid);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();

// Config > History & Results > Delete originals on the PC.
document.addEventListener('DOMContentLoaded', () => { const sw = document.getElementById('cfgDelOriginalsSwitch'); if (sw) sw.checked = localStorage.getItem('bojroDelOriginals') === 'true'; });
