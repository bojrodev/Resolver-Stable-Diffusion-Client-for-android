// Scope automatic ejection to the configured PC. Never unload the entire server inventory.
window.LlmMemory = (() => {
    const AFTER = 'bojroLlmUnloadAfter', BEFORE = 'bojroLlmUnloadBefore';
    const PENDING = 'bojroLlmPendingUnload';
    const enabled = key => key === BEFORE ? localStorage.getItem(key) !== 'false' : localStorage.getItem(key) === 'true';
    const servers = new Map();
    const toast = text => Toast.show({ text, duration: 'long' });
    // Android may recreate the WebView between copying a prompt and tapping Generate.
    // Keep only outstanding model names for this PC, never prompts or credentials.
    function server(url) {
        if (!servers.has(url)) {
            const used = new Set();
            try {
                const saved = JSON.parse(localStorage.getItem(PENDING));
                if (saved?.url === url && Array.isArray(saved.models)) {
                    for (const name of saved.models) if (typeof name === 'string' && name) used.add(name);
                }
            } catch { /* Corrupt storage must not prevent linking. */ }
            servers.set(url, { active: 0, used, pending: new Set(), unloading: null });
        }
        return servers.get(url);
    }

    function remember(url, used) {
        if (url !== buildLlmUrl()) return;
        try {
            if (used.size) localStorage.setItem(PENDING, JSON.stringify({ url, models: [...used] }));
            else localStorage.removeItem(PENDING);
        } catch { /* The in-memory record still works when device storage is full. */ }
    }

    // Use the native HTTP path on Android. No redirects or credentials for a different server.
    async function api(url, path, signal, body) {
        const { baseUrl, key } = getLlmConfig();
        if (!baseUrl || baseUrl !== url) throw new Error('LLM server changed. Link again.');
        const headers = key ? { Authorization: 'Bearer ' + key } : {};
        const options = { headers, signal, preferNative: true, redirect: 'error', cache: 'no-store',
            connectTimeout: 4000, readTimeout: 8000 };
        if (body) {
            headers['Content-Type'] = 'application/json';
            options.method = 'POST';
            options.body = JSON.stringify(body);
        }
        const res = await fetch(url + path, options);
        if (!res.ok) {
            const error = new Error('LLM server returned HTTP ' + res.status);
            error.status = res.status;
            throw error;
        }
        const data = await res.json().catch(() => null);
        if (body && data?.error) throw new Error('The server refused to unload the model.');
        return data;
    }

    async function inventory(url, signal, provider) {
        if (provider !== 'Ollama') {
            let data;
            try {
                data = await api(url, '/api/v1/models', signal);
            } catch (e) {
                if (provider || ![400, 404, 405].includes(e.status)) throw e;
            }
            if (Array.isArray(data?.models) && data.models.length &&
                data.models.every(m => typeof m?.key === 'string' && Array.isArray(m.loaded_instances) &&
                    m.loaded_instances.every(i => typeof i?.id === 'string' && i.id))) {
                window.PromptMasterSeen?.scanned(url, data.models, true);
                return { provider: 'LM Studio', models: data.models };
            }
            if (provider) throw new Error('Could not verify LM Studio models.');
        }
        let data;
        try { data = await api(url, '/api/ps', signal); }
        catch (e) {
            if (e.status === 404) throw new Error('This server does not support LM Studio or Ollama unloading.');
            throw e;
        }
        if (!Array.isArray(data?.models) || !data.models.every(m => typeof (m?.name || m?.model) === 'string' && (m.name || m.model))) {
            throw new Error('Expected an LM Studio or Ollama server.');
        }
        window.PromptMasterSeen?.scanned(url, data.models, true);
        return { provider: 'Ollama', models: data.models };
    }

    function target(list, model, automatic) {
        if (list.provider === 'Ollama') {
            const names = list.models.map(m => m.name || m.model);
            return names.find(name => name === model) || names.find(name => name === model + ':latest');
        }
        // LM Studio accepts either a model key or a custom instance identifier for inference.
        const ids = list.models.filter(m => !automatic || !/embed|rerank/i.test(m.type || ''))
            .flatMap(m => m.loaded_instances.filter(i => m.key === model || i.id === model).map(i => i.id));
        if (ids.length > 1) throw new Error('Multiple instances match. Eject the right one in LM Studio.');
        return ids[0];
    }

    async function unload(url, models, automatic = true) {
        const state = server(url);
        if (state.active || state.unloading) throw new Error('The LLM is busy. Try again when it finishes.');
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        state.unloading = (async () => {
            let list = await inventory(url, ctrl.signal);
            let count = 0;
            for (const model of models) {
                const id = target(list, model, automatic);
                if (id) {
                    if (list.provider === 'LM Studio') {
                        await api(url, '/api/v1/models/unload', ctrl.signal, { instance_id: id });
                    } else {
                        await api(url, '/api/generate', ctrl.signal, { model: id, keep_alive: 0 });
                    }
                    // A successful POST may only have scheduled eviction.
                    for (let attempt = 0; ; attempt++) {
                        list = await inventory(url, ctrl.signal, list.provider);
                        if (!target(list, model, automatic)) break;
                        if (attempt === 7) throw new Error('The model is still loaded.');
                        await new Promise(resolve => setTimeout(resolve, 250));
                    }
                    count++;
                }
            }
            // A model may have reloaded while the other one was being released.
            // Keep all pending names for the next attempt if verification fails.
            if (models.some(model => target(list, model, automatic))) {
                throw new Error('A model was reloaded during unload.');
            }
            const previousSize = state.used.size;
            for (const model of models) state.used.delete(model);
            if (state.used.size !== previousSize) remember(url, state.used);
            return { count, provider: list.provider };
        })().catch(e => {
            // Keep a memory-management timeout distinct from cancelling an image job.
            throw new Error(ctrl.signal.aborted ? 'LLM unload timed out.' : e.message);
        });
        try { return await state.unloading; }
        finally { clearTimeout(timer); state.unloading = null; }
    }

    async function chat(url, model, options, sceneUnload = null) {
        if (!url || url !== buildLlmUrl() || !model) throw new Error('Check your LLM connection and model.');
        const state = server(url);
        if (state.unloading) throw new Error('The model is unloading. Try again in a moment.');
        state.active++;
        try {
            const response = await fetch(url + '/v1/chat/completions', {
                ...options, method: 'POST', preferNative: true, redirect: 'error'
            });
            if (!response.ok) {
                const error = new Error('HTTP ' + response.status);
                error.detail = await response.text().catch(() => '');
                throw error;
            }
            const data = await response.json();
            if (!data || data.error || typeof data !== 'object') throw new Error('The LLM server returned an error.');
            state.used.add(model);
            remember(url, state.used);
            if (sceneUnload ?? enabled(AFTER)) state.pending.add(model);
            return data;
        } finally {
            state.active--;
            // Do not unload underneath a concurrent request, even via another model alias.
            if (!state.active && state.pending.size) {
                const models = [...state.pending];
                state.pending.clear();
                try { await unload(url, models); }
                catch (e) { toast('Could not unload LLM. ' + e.message); }
            }
        }
    }

    // Release only a vision model Resolver actually used on this PC. A previous
    // auto-unload, manual eject or image job may already have released it.
    async function releaseVision(url, model) {
        const state = server(url);
        if (state.unloading) await state.unloading;
        if (state.used.has(model)) await unload(url, [model]);
    }

    async function beforeImage() {
        if (!enabled(BEFORE)) return;
        const url = buildLlmUrl();
        if (!url) return;
        const state = server(url);
        try {
            if (state.unloading) await state.unloading;
            if (state.active) throw new Error('Wait for the LLM to finish.');
            // A previous request can still occupy VRAM after a provider switch.
            // Also include both local selections, even if only one has run a chat.
            const targets = new Set(state.used);
            const localPrompt = (window.MagicSource?.prompt?.route ?? 'local') === 'local';
            const localDescribe = (window.MagicSource?.describe?.route ?? 'local') === 'local';
            function addSelection(serverKey, modelKey) {
                if (localStorage.getItem(serverKey) !== url) return;
                const model = localStorage.getItem(modelKey);
                if (model) targets.add(model);
            }
            if (localPrompt) addSelection('bojroLastLlmServer', 'bojroLastLlmModel');
            if (localDescribe) addSelection('bojroDescribeServer', 'bojroDescribeModel');

            // A passive scan alone must not silently claim the first model. Keep
            // the linked-model fallback for users who explicitly enabled unloading.
            const explicit = localStorage.getItem(BEFORE) === 'true';
            if (localPrompt && !targets.size && explicit && !getLlmConfig().model) {
                if (!await connectToLlmService({ silent: true })) throw new Error('Cannot link to the LLM server.');
            }
            const { baseUrl, model } = getLlmConfig();
            if (baseUrl !== url) throw new Error('LLM server changed.');
            const selected = document.getElementById('llmModelSelect')?.dataset?.chosen;
            if (localPrompt && model && (selected === model || (!targets.size && explicit))) targets.add(model);
            if (!targets.size) return;
            const { count, provider } = await unload(url, [...targets]);
            if (buildLlmUrl() !== url) throw new Error('LLM server changed.');
            if (count) toast(provider + (count === 1 ? ' · Model unloaded' : ' · Models unloaded'));
        } catch (e) {
            throw new Error('Image job not sent. ' + e.message + ' Retry or turn off “Unload before images” in Magic Prompt.');
        }
    }

    async function eject(button) {
        const { baseUrl, model } = getLlmConfig();
        if (!model) return toast('Link your LLM and select a model first.');
        const select = document.getElementById(button.dataset.eject);
        const chosen = select.value || (select.id === 'sceneModelSelect' ? model : '');
        if (!chosen) return toast('Select a model first.');
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        try {
            const { count, provider } = await unload(baseUrl, [chosen], false);
            toast(provider + (count ? ' · Model unloaded' : ' · Model already unloaded'));
        } catch (e) { toast('Could not unload LLM. ' + e.message); }
        finally { button.disabled = false; button.removeAttribute('aria-busy'); }
    }

    function init() {
        for (const [id, key] of [['cfgLlmUnloadAfter', AFTER], ['cfgLlmUnloadBefore', BEFORE]]) {
            const sw = document.getElementById(id);
            sw.checked = enabled(key);
            sw.addEventListener('change', () => localStorage.setItem(key, String(sw.checked)));
        }
    }
    function toggleSettings(id) {
        const box = document.getElementById(id);
        if (!box.classList.toggle('hidden')) {
            requestAnimationFrame(() => box.scrollIntoView({ block: 'nearest' }));
        }
    }
    return { chat, releaseVision, beforeImage, eject, init, toggleSettings };
})();
