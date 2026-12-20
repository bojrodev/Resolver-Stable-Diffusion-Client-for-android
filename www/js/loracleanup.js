// Config > "Clean Up Model Data": data of LoRAs and checkpoints no longer on the server (checked against a fresh list
// each time) and thumbnails of styles that are gone, cleared after confirmation.
(function () {
    const FAV_PREFIX = 'bojroLoraFavs';

    function serverHost() {
        let host = '';
        if (typeof buildWebUIUrl === 'function') host = buildWebUIUrl();
        if (!host && typeof HOST !== 'undefined') host = HOST;
        return host || '';
    }

    function readJson(key, fallback) {
        try {
            const saved = localStorage.getItem(key);
            return saved ? JSON.parse(saved) : fallback;
        } catch (e) {
            return fallback;
        }
    }

    // Returns a Set of lowercase LoRA names from the server, or throws if the list can't be trusted.
    async function fetchInstalledNames() {
        const host = serverHost();
        if (!host) throw new Error('The app is not linked to a server.');
        const headers = typeof getHeaders === 'function' ? getHeaders() : {};
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
            // Asks Forge to rescan first (best effort), as the LoRA browser's REFRESH does.
            try {
                await fetch(`${host}/sdapi/v1/refresh-loras`, { method: 'POST', headers, signal: controller.signal });
            } catch (e) { /* the GET decides */ }
            const res = await fetch(`${host}/sdapi/v1/loras`, { headers, signal: controller.signal });
            if (!res.ok) throw new Error(`The server answered with an error (${res.status}).`);
            const data = await res.json();
            if (!Array.isArray(data)) throw new Error('The server sent a LoRA list in a format that was not recognised.');
            if (data.length === 0) throw new Error('The server reports no LoRAs at all, so there is nothing safe to compare against.');
            const names = new Set();
            data.forEach(l => {
                // Both name and alias count as installed.
                if (l && l.name) names.add(String(l.name).toLowerCase());
                if (l && l.alias) names.add(String(l.alias).toLowerCase());
            });
            if (names.size === 0) throw new Error('The server sent a LoRA list with no names in it.');
            return names;
        } catch (e) {
            if (e && e.name === 'AbortError') throw new Error('The server took too long to answer.');
            if (e instanceof TypeError) throw new Error('Could not reach the server.');
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    // Everything the user set per LoRA, keyed by lowercase name: { name, kinds }.
    function collectCustomData() {
        const found = new Map();
        const add = (rawName, kind) => {
            const key = String(rawName).toLowerCase();
            if (!found.has(key)) found.set(key, { name: String(rawName), kinds: new Set() });
            found.get(key).kinds.add(kind);
        };
        const renames = (window.LoraManager && window.LoraManager.userRenames) || {};
        Object.keys(renames).forEach(n => add(n, 'custom name'));
        const linkOff = (window.LoraManager && window.LoraManager.loraLinkDisabled) || {};
        Object.keys(linkOff).forEach(n => add(n, 'ADetailer link off'));
        Object.keys(loraConfigs || {}).forEach(n => {
            // Entries without userEdited are cached sidecar copies, not user data.
            if (loraConfigs[n] && loraConfigs[n].userEdited) add(n, 'weight / trigger / overrides');
        });
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key || !key.startsWith(FAV_PREFIX)) continue;
            const list = readJson(key, []);
            if (Array.isArray(list)) list.forEach(n => add(n, 'favourite'));
        }
        if (window.LoraVariants) window.LoraVariants.namesWithVariants().forEach(n => add(n, 'variants'));
        if (window.LoraVariants) window.LoraVariants.parentThumbNames().forEach(n => add(n, 'thumbnail'));
        if (window.LoraGroups) window.LoraGroups.memberNames().forEach(n => add(n, 'group'));
        return found;
    }

    function findStale(installed) {
        const stale = [];
        collectCustomData().forEach((info, key) => {
            if (!installed.has(key)) stale.push({ key, name: info.name, kinds: [...info.kinds] });
        });
        stale.sort((a, b) => a.name.localeCompare(b.name));
        return stale;
    }

    // Removes the given names from every per-LoRA store, including cached copies.
    function clearData(staleKeys) {
        const gone = new Set(staleKeys);
        const isGone = n => gone.has(String(n).toLowerCase());
        const LM = window.LoraManager;

        if (LM) {
            Object.keys(LM.userRenames).filter(isGone).forEach(n => delete LM.userRenames[n]);
            localStorage.setItem('bojroLoraUserRenames', JSON.stringify(LM.userRenames));
            Object.keys(LM.loraLinkDisabled).filter(isGone).forEach(n => delete LM.loraLinkDisabled[n]);
            localStorage.setItem('bojroLoraLinkDisabled', JSON.stringify(LM.loraLinkDisabled));
            if (LM.nameCache) {
                Object.keys(LM.nameCache).filter(isGone).forEach(n => delete LM.nameCache[n]);
                LM.saveNameCache();
            }
        }
        Object.keys(loraConfigs).filter(isGone).forEach(n => delete loraConfigs[n]);
        localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs));
        if (window.LoraVariants) window.LoraVariants.clearFor(isGone);
        if (window.LoraGroups) window.LoraGroups.clearFor(isGone);

        const favKeys = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(FAV_PREFIX)) favKeys.push(key);
        }
        favKeys.forEach(key => {
            const list = readJson(key, null);
            if (!Array.isArray(list)) return;
            const kept = list.filter(n => !isGone(n));
            if (kept.length !== list.length) localStorage.setItem(key, JSON.stringify(kept));
        });
        // Reload the in-memory favourites from the cleaned storage.
        if (LM && typeof LM.loadLoraFavorites === 'function') LM.loadLoraFavorites();
    }

    function esc(s) {
        return typeof escapeHtmlAttr === 'function'
            ? escapeHtmlAttr(s)
            : String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function closeModal() {
        document.getElementById('loraCleanupModal')?.remove();
        if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
    }
    window.closeLoraCleanup = closeModal;

    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    // Fetches both live lists; throws if either can't be trusted.
    // The server's thumbnails cached for LoRAs it no longer has (checkpoints' are ckptcleanup.js's).
    function clearCachedThumbs(installed) {
        const LM = window.LoraManager;
        if (!LM || !LM.metaCache) return;
        const gone = Object.keys(LM.metaCache).filter(n => !n.startsWith('ckpt_') && !installed.has(n.toLowerCase()));
        gone.forEach(n => {
            delete LM.metaCache[n];
            delete LM.thumbnailMemCache[n];
            if (LM.fs) LM.fs.deleteFile({ path: `${LM.CACHE_DIR}/${n.replace(/[^a-zA-Z0-9.\-_]/g, '_')}.jpg`, directory: 'CACHE' }).catch(() => {});
        });
        if (gone.length && typeof LM.saveMetaCache === 'function') LM.saveMetaCache();
    }

    async function findAllStale() {
        const ckpt = window.__ckptCleanup;
        const [loras, checkpoints] = await Promise.all([fetchInstalledNames(), ckpt ? ckpt.fetchInstalledKeys() : null]);
        // Archived LoRAs: their data is kept for when they're downloaded again.
        try { Object.values(JSON.parse(localStorage.getItem('bojroLoraArchive')) || {}).forEach(r => { if (r && r.name) { loras.add(String(r.name).toLowerCase()); if (r.alias) loras.add(String(r.alias).toLowerCase()); } }); } catch (e) {}
        clearCachedThumbs(loras);
        const SM = window.StyleManager;
        if (SM && SM.thumbsReady) await SM.thumbsReady;
        const styles = SM ? SM.orphanThumbNames().sort((a, b) => a.localeCompare(b)).map(n => ({ key: n, name: n, kinds: ['thumbnail'] })) : [];
        return { loras: findStale(loras), checkpoints: ckpt ? ckpt.findStale(checkpoints) : [], styles, adetailer: await staleAdetailer(), wildcards: staleWildcards() };
    }

    // ADetailer models with settings (chip name and toast words, remembered pass settings, hidden) that are no longer on
    // the PC and not archived.
    const AD_KEYS = ['bojroCustomAdetailerLabels', 'bojroAdModelSets', 'bojroAdHidden'];
    async function staleAdetailer() {
        const on = typeof readAdetailerModelNames === 'function' ? await readAdetailerModelNames() : null;
        if (!on) return [];
        const have = new Set(on);
        try { Object.values(JSON.parse(localStorage.getItem('bojroModelArchive')) || {}).forEach(r => { if (r && r.kind === 'adetailer' && r.filename) have.add(r.filename); }); } catch (e) {}
        const found = new Map(), add = (m, k) => { if (!m || have.has(m)) return; if (!found.has(m)) found.set(m, new Set()); found.get(m).add(k); };
        readJson('bojroCustomAdetailerLabels', []).forEach(e => { if (e && e.match && (e.name || e.singular || e.plural)) add(e.match, 'chip name / toast words'); });
        Object.values(readJson('bojroAdModelSets', {})).forEach(m => Object.keys(m || {}).forEach(k => add(k, 'pass settings')));
        readJson('bojroAdHidden', []).forEach(m => add(m, 'hidden'));
        return [...found].sort((x, y) => x[0].localeCompare(y[0])).map(([m, k]) => ({ key: m, name: m, kinds: [...k] }));
    }
    function clearAdetailer(models) {
        if (!models.length) return;
        const gone = new Set(models);
        localStorage.setItem('bojroCustomAdetailerLabels', JSON.stringify(readJson('bojroCustomAdetailerLabels', []).filter(e => !(e && gone.has(e.match)))));
        const sets = readJson('bojroAdModelSets', {});
        Object.values(sets).forEach(m => { if (m) gone.forEach(k => delete m[k]); });
        localStorage.setItem('bojroAdModelSets', JSON.stringify(sets));
        localStorage.setItem('bojroAdHidden', JSON.stringify(readJson('bojroAdHidden', []).filter(m => !gone.has(m))));
        if (typeof paintAdChipNames === 'function') paintAdChipNames();
    }
    // Data kept for wildcards no longer in the library: favorite, recent, import link, Scene optimization's saved answers.
    const wcKey = n => String(n || '').trim().replace(/\s+/g, '_').toLowerCase();
    function staleWildcards() {
        const W = window.Wildcards && Wildcards._parts;
        if (!W || !W.read) return [];
        const have = new Set(W.read().map(w => wcKey(w.name))), found = new Map();
        const add = (name, kind) => { const k = wcKey(name); if (!k || have.has(k)) return; if (!found.has(k)) found.set(k, { name: String(name).replace(/_/g, ' '), kinds: new Set() }); found.get(k).kinds.add(kind); };
        readJson('bojroWcFavs', []).forEach(n => add(n, 'Favorite'));
        readJson('bojroWcRecent', []).forEach(n => add(n, 'Recent'));
        readJson('bojroWcLinks', []).forEach(l => { if (l && l.name) add(l.name, 'Import link'); });
        readJson('bojroSceneReplay', []).forEach(r => { sceneNames(r).forEach(n => add(n, 'Scene saved answers')); });
        return [...found].sort((x, y) => x[1].name.localeCompare(y[1].name)).map(([k, v]) => ({ key: k, name: v.name, kinds: [...v.kinds] }));
    }
    // The wildcards a saved Scene optimization answer was for (its key's prompt skeleton).
    function sceneNames(r) {
        try { const k = JSON.parse(r.k); return [...String(k[2] || '').matchAll(/__([^_][^]*?)__/g)].map(m => m[1].replace(/^[^:]*:/, '').trim()); } catch (e) { return []; }
    }
    function clearWildcards(keys) {
        if (!keys.length) return;
        const gone = new Set(keys);
        const keep = n => !gone.has(wcKey(n));
        localStorage.setItem('bojroWcFavs', JSON.stringify(readJson('bojroWcFavs', []).filter(keep)));
        localStorage.setItem('bojroWcRecent', JSON.stringify(readJson('bojroWcRecent', []).filter(keep)));
        localStorage.setItem('bojroWcLinks', JSON.stringify(readJson('bojroWcLinks', []).filter(l => !(l && l.name) || keep(l.name))));
        localStorage.setItem('bojroSceneReplay', JSON.stringify(readJson('bojroSceneReplay', []).filter(r => sceneNames(r).every(keep))));
        if (window.Wildcards && Wildcards.render) try { Wildcards.render(); } catch (e) {}
    }
    function showModal(stale) {
        document.getElementById('loraCleanupModal')?.remove();
        const modal = document.createElement('div');
        modal.id = 'loraCleanupModal';
        modal.className = 'modal';
        const row = (name, kinds) => `
            <div class="model-item-row" style="margin:0; cursor:default;">
                <div class="card-name">${esc(name)}</div>
                <div class="card-sub" style="margin-top:1px;">${esc(kinds.join(' • '))}</div>
            </div>`;
        const section = (label, items, nameOf) => items.length
            ? `<div class="model-item-group-label" style="margin:4px 2px 0;">${label}</div>` + items.map(s => row(nameOf(s), s.kinds)).join('')
            : '';
        const rows = section('LoRAs', stale.loras, s => s.name)
            + section('Checkpoints', stale.checkpoints, s => (typeof splitCheckpointDisplayName === 'function' && splitCheckpointDisplayName(s.name).primary) || s.name)
            + section('Styles', stale.styles, s => s.name)
            + section('ADetailer models', stale.adetailer || [], s => s.name)
            + section('Wildcards', stale.wildcards || [], s => s.name);
        const ad = (stale.adetailer || []).length;
        const counts = [stale.loras.length ? plural(stale.loras.length, 'LoRA') : '', stale.checkpoints.length ? plural(stale.checkpoints.length, 'checkpoint') : '', ad ? plural(ad, 'ADetailer model') : ''].filter(Boolean).join(' and ');
        const models = stale.loras.length + stale.checkpoints.length + ad;
        const wcs = (stale.wildcards || []).length;
        const total = models + stale.styles.length + wcs;
        const said = [models ? `${counts} ${models === 1 ? 'is' : 'are'} no longer on the server.` : '',
            stale.styles.length ? `${plural(stale.styles.length, 'style thumbnail')} ${stale.styles.length === 1 ? 'belongs' : 'belong'} to a style that no longer exists.` : '',
            wcs ? `${plural(wcs, 'wildcard')} no longer ${wcs === 1 ? 'exists' : 'exist'}.` : ''].filter(Boolean).join(' ');
        modal.innerHTML = `
            <div class="modal-content" style="max-height:85vh; display:flex; flex-direction:column;">
                <div class="modal-header">
                    <h3>Clean up model data</h3>
                    <button type="button" class="close-btn" onclick="closeLoraCleanup()">×</button>
                </div>
                <div style="font-size:13px; color:var(--text-main); line-height:1.5; margin:0 0 10px;">
                    ${said} Delete ${total === 1 ? 'its' : 'their'} saved data for good?
                </div>
                <div class="scroll-indicator-wrap" style="flex: 1 1 auto; min-height: 0; display: flex;"><div id="loraCleanupList" class="col has-scroll-indicator" style="gap:8px; overflow-y:auto; min-height:0; flex:1;">${rows}</div><div class="scroll-indicator"><div class="scroll-indicator-thumb"></div></div></div>
                <div class="row" style="gap:10px; margin-top:12px;">
                    <button type="button" class="btn-small" style="flex:1; background:transparent; border:1px solid var(--border-color); color:var(--text-muted);" onclick="closeLoraCleanup()">CANCEL</button>
                    <button type="button" id="loraCleanupDeleteBtn" class="btn-small" style="flex:1; background:#f44336; color:#fff; border:none;" onclick="confirmLoraCleanup()">DELETE DATA</button>
                </div>
            </div>`;
        modal._stale = stale;
        document.body.appendChild(modal);
        // The app's scroll bar, only while the list is longer than the window.
        if (typeof window.attachScrollIndicator === 'function') window.attachScrollIndicator(document.getElementById('loraCleanupList'));
        if (typeof lockBodyScroll === 'function') lockBodyScroll();
    }

    let busy = false;

    window.openLoraCleanup = async function () {
        if (busy) return;
        busy = true;
        try {
            if (typeof Toast !== 'undefined') Toast.show({ text: 'Checking the server...', duration: 'short' });
            let stale;
            try {
                stale = await findAllStale();
            } catch (e) {
                await window.appAlert(`${e.message} Nothing was changed.`, { title: 'Cannot compare models' });
                return;
            }
            if (stale.loras.length + stale.checkpoints.length + stale.styles.length + (stale.adetailer || []).length + (stale.wildcards || []).length === 0) {
                if (typeof Toast !== 'undefined') Toast.show({ text: 'Nothing to clean up', duration: 'short' });
                return;
            }
            showModal(stale);
        } finally {
            busy = false;
        }
    };

    window.confirmLoraCleanup = async function () {
        if (busy) return;
        const modal = document.getElementById('loraCleanupModal');
        const btn = document.getElementById('loraCleanupDeleteBtn');
        if (!modal || !modal._stale) return;
        busy = true;
        if (btn) { btn.disabled = true; btn.textContent = 'CHECKING...'; }
        try {
            // Re-checked against a fresh list at delete time; nothing is deleted if the server can't be reached.
            let fresh;
            try {
                fresh = await findAllStale();
            } catch (e) {
                closeModal();
                await window.appAlert(`${e.message} Nothing was deleted.`, { title: 'Cannot clear', danger: true });
                return;
            }
            // Only what was shown and is still missing.
            const shownL = new Set(modal._stale.loras.map(s => s.key));
            const shownC = new Set(modal._stale.checkpoints.map(s => s.key));
            const goneL = fresh.loras.filter(s => shownL.has(s.key));
            const goneC = fresh.checkpoints.filter(s => shownC.has(s.key));
            const shownS = new Set(modal._stale.styles.map(s => s.key));
            const goneS = fresh.styles.filter(s => shownS.has(s.key));
            const shownA = new Set((modal._stale.adetailer || []).map(s => s.key));
            const goneA = (fresh.adetailer || []).filter(s => shownA.has(s.key));
            clearAdetailer(goneA.map(s => s.key));
            const shownW = new Set((modal._stale.wildcards || []).map(s => s.key));
            const goneW = (fresh.wildcards || []).filter(s => shownW.has(s.key));
            clearWildcards(goneW.map(s => s.key));
            clearData(goneL.map(s => s.key));
            if (window.__ckptCleanup) window.__ckptCleanup.clearData(goneC);
            if (window.StyleManager) await window.StyleManager.removeThumbs(goneS.map(s => s.key));
            closeModal();
            if (typeof Toast !== 'undefined') {
                const parts = [goneL.length ? plural(goneL.length, 'LoRA') : '', goneC.length ? plural(goneC.length, 'checkpoint') : '', goneA.length ? plural(goneA.length, 'ADetailer model') : '', goneW.length ? plural(goneW.length, 'wildcard') : '', goneS.length ? plural(goneS.length, 'style thumbnail') : ''].filter(Boolean).join(' and ');
                Toast.show({ text: `Cleared custom data for ${parts || 'nothing'}`, duration: 'long' });
            }
        } finally {
            busy = false;
        }
    };

    // Exposed for the checks in this repo's test runs; not used by the UI.
    window.__loraCleanup = { findStale, clearData, collectCustomData, fetchInstalledNames, staleAdetailer, clearAdetailer, staleWildcards, clearWildcards };
})();
