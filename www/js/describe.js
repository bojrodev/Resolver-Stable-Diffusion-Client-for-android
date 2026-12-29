// Magic Prompt's DESCRIBE tab: an image described as tags or sentences by a vision model (its own model setting),
// with the last few kept under Recent.
(function() {
    const RECENT_MAX = 8;
    const PROMPTS = {
        // Concrete subject examples tend to leak into the tags, even on logos.
        tags: 'Describe the image as Danbooru-style tags for Stable Diffusion. Start with the main visible subject. ' +
            'Include people, their count and appearance only when clearly depicted. ' +
            'Use only positive descriptions of visible details, colors, setting, lighting and composition. ' +
            'Reply with a single comma-separated line of up to 16 concise lowercase tags.',
        sentences: 'Describe the image as a prompt for an image generator, in one paragraph of plain English: subject, appearance, clothing, pose, setting, lighting, style and composition. Reply with only the description.'
    };
    let image = null;
    const $ = id => document.getElementById(id);
    const style = () => localStorage.getItem('bojroDescribeStyle') === 'sentences' ? 'sentences' : 'tags';
    const readRecent = () => { try { return JSON.parse(localStorage.getItem('bojroDescribeRecent')) || []; } catch (e) { return []; } };

    const modeNames = { xl: 'SDXL', anima: 'Anima', flux: 'Flux', krea: 'Krea', qwen: 'Qwen' };
    let vision = null;
    let enhancedMode = null;
    let revision = 0;
    let busy = false;

    function version(enhanced) {
        $('descOutput').classList.toggle('hidden', enhanced);
        $('descEnhanced').classList.toggle('hidden', !enhanced);
        $('descPaste').classList.toggle('hidden', enhanced || MagicSource.describe.route !== 'external');
        $('descVersions').querySelectorAll('button').forEach((btn, index) => {
            const selected = enhanced === (index === 1);
            btn.classList.toggle('active', selected);
            btn.setAttribute('aria-pressed', String(selected));
        });
    }

    function resetEnhancement() {
        revision++;
        enhancedMode = null;
        $('descEnhanced').value = '';
        version(false);
        refresh();
    }

    function refresh() {
        if (enhancedMode && enhancedMode !== activeLlmMode) return resetEnhancement();
        const { baseUrl, model } = getLlmConfig();
        const prompt = MagicSource.prompt, describe = MagicSource.describe;
        const local = prompt.route === 'local';
        const sameVision = local && vision?.url === baseUrl && vision?.model === model;
        const target = modeNames[activeLlmMode];
        const hasText = !!$('descOutput').value.trim();
        $('descClearBtn').disabled = !image && !hasText;
        $('descLabel').classList.toggle('hidden', !!enhancedMode);
        $('descVersions').classList.toggle('hidden', !enhancedMode);
        $('descEnhanceBox').classList.toggle('hidden', !hasText || !target);
        $('descPromptModel').textContent = (sameVision ? 'Change prompt model · ' : 'Prompt model · ') +
            (model || 'Link a model in settings');
        $('descPromptModel').disabled = busy || !model;
        $('descPromptModel').classList.toggle('hidden', !local);
        $('descPaste').classList.toggle('hidden', describe.route !== 'external' || $('descOutput').classList.contains('hidden'));
        $('descPasteEnhanced').classList.toggle('hidden', prompt.route !== 'external');
        $('descPasteEnhanced').disabled = !!busy;
        $('descShare').disabled = !!busy;
        if (busy !== 'describe') $('descGenerateBtn').textContent = describe.label();
        if (busy !== 'enhance') {
            $('descEnhanceBtn').textContent = local ? 'Enhance with PromptMaster' :
                prompt.route === 'external' ? 'Enhance · ' + prompt.label() : 'Enhance with ' + prompt.name();
        }
        $('descEnhanceBtn').disabled = busy || !hasText || sameVision;
        $('descGenerateBtn').disabled = busy;
        if (busy !== 'enhance') {
            const hint = $('descEnhanceHint');
            if (sameVision) hint.textContent = 'Tap the model name to choose a separate text model for ' + target + '.';
            else if (enhancedMode) hint.textContent = 'Use as Prompt applies the selected version to ' + target + '.';
            else if (!local) hint.textContent = 'Uses only the original text for ' + target + '.';
            else hint.textContent = 'Enhance for ' + target + ' using only the text.' +
                (vision?.url === baseUrl ? ' Resolver unloads the vision model first.' : '');
        }
    }

    async function enhance() {
        const text = $('descOutput').value.trim();
        const mode = activeLlmMode;
        if (busy || !text || !modeNames[mode]) return;
        const start = revision;
        const source = MagicSource.prompt.snapshot();
        const current = () => start === revision && mode === activeLlmMode && source.current();
        busy = 'enhance';
        refresh();
        const btn = $('descEnhanceBtn');
        btn.textContent = 'Enhancing…';
        const hint = $('descEnhanceHint');
        try {
            hint.textContent = 'Checking prompt model…';
            if (source.route === 'external') {
                await MagicSource.handoff(source, LLM_SYSTEM_PROMPTS[mode], text);
                if (current()) $('descPasteEnhanced').scrollIntoView({block:'nearest'});
                return;
            }
            if (source.route === 'api') {
                hint.textContent = 'Writing a prompt for ' + modeNames[mode] + '…';
                const result = await MagicSource.request(source, {mode, text});
                if (result && current()) showEnhanced(result, mode);
                return;
            }
            if (!getLlmConfig().model && !await connectToLlmService()) return;
            if (!current()) return;
            const config = getLlmConfig();
            const { baseUrl, model } = config;
            if (!model) throw new Error('Link your LLM server and select a prompt model.');
            if (vision?.url === baseUrl) {
                if (vision.model === model) {
                    throw new Error('Choose PromptMaster or another text model under the Enhance button.');
                }
                hint.textContent = 'Releasing the vision model…';
                // A server without LM Studio or Ollama unloading (llama.cpp, vLLM...) swaps models itself: carry on.
                try { await LlmMemory.releaseVision(baseUrl, vision.model); }
                catch (e) { if (!/does not support LM Studio or Ollama unloading|Expected an LM Studio or Ollama server/.test(e.message || '')) throw e; }
            }
            const sameModel = () => {
                const now = getLlmConfig();
                return now.baseUrl === baseUrl && now.model === model && now.key === config.key;
            };
            if (!current()) return;
            if (!sameModel()) throw new Error('Prompt model or server changed. Check your selection.');
            hint.textContent = 'Writing a prompt for ' + modeNames[mode] + '…';
            const result = await requestLlmPrompt(mode, config, { role: 'user', content: text });
            if (!current() || !sameModel()) return;
            showEnhanced(result, mode);
        } catch (e) {
            if (current()) await window.appAlert(e.name === 'AbortError' ? 'The prompt model timed out.' : e.message,
                { title: 'Could not enhance description', danger: true });
        } finally {
            busy = false;
            refresh();
        }
    }

    function showEnhanced(text, mode) {
        $('descEnhanced').value = text;
        enhancedMode = mode;
        version(true);
        refresh();
        $('descEnhanced').scrollIntoView({ block: 'nearest' });
    }

    function pasteEnhanced() {
        if (busy || MagicSource.prompt.route !== 'external') return;
        showEnhanced($('descEnhanced').value, activeLlmMode);
        return MagicSource.paste('descEnhanced');
    }

    function setTab(tab) {
        const describe = tab === 'describe';
        MagicSource.prompt.moveToDescription(describe);
        $('descPromptSource').open = false;
        localStorage.setItem('bojroMagicTab', describe ? 'describe' : 'prompt');
        document.querySelectorAll('#llmTabs .toggle-opt').forEach(b => b.classList.toggle('active', b.dataset.tab === (describe ? 'describe' : 'prompt')));
        ['llmPromptScroll', 'llmPromptFoot'].forEach(id => $(id).classList.toggle('hidden', describe));
        ['descScroll', 'descFoot'].forEach(id => $(id).classList.toggle('hidden', !describe));
        if (describe) { syncModels(); renderRecent(); }
        ensureMagicLink(tab);
    }

    function setStyle(s) {
        if (style() !== s) revision++;
        localStorage.setItem('bojroDescribeStyle', s);
        document.querySelectorAll('#descStyleSeg .toggle-opt').forEach(b => b.classList.toggle('active', b.dataset.style === s));
    }

    function showImage(src) {
        image = src;
        vision = null;
        $('descOutput').value = '';
        const box = $('descImageBox');
        box.style.backgroundImage = src ? `url("${src}")` : '';
        box.classList.toggle('has-image', !!src);
        warn(null);
        resetEnhancement();
    }
    function clear() {
        showImage(null);
    }

    // A copy no larger than `edge` on its long side, as JPEG.
    function shrink(src, edge, quality) {
        return new Promise(resolve => {
            const im = new Image();
            im.onload = () => {
                const k = Math.min(1, edge / Math.max(im.naturalWidth, im.naturalHeight));
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(im.naturalWidth * k));
                c.height = Math.max(1, Math.round(im.naturalHeight * k));
                const g = c.getContext('2d');
                g.fillStyle = '#fff';
                g.fillRect(0, 0, c.width, c.height);
                g.drawImage(im, 0, 0, c.width, c.height);
                resolve(c.toDataURL('image/jpeg', quality));
            };
            im.onerror = () => resolve(null);
            im.src = src;
        });
    }

    function pick() { $('descFileInput').click(); }
    function picked(input) {
        const file = input.files && input.files[0];
        input.value = '';
        if (!file) return;
        const r = new FileReader();
        r.onload = () => showImage(r.result);
        r.readAsDataURL(file);
    }

    // The newest image in History.
    function useLast() {
        if (typeof db === 'undefined' || !db) return;
        try {
            db.transaction(['images'], 'readonly').objectStore('images').openCursor(null, 'prev').onsuccess = e => {
                const c = e.target.result;
                if (c && c.value && c.value.data) showImage(c.value.data);
                else if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'No images in History', duration: 'short' });
            };
        } catch (e) {}
    }

    function warn(model) {
        const box = $('descWarn');
        box.classList.toggle('hidden', !model);
        if (model) box.querySelector('.desc-warn-model').textContent = `${model} answered without seeing the picture. Pick a vision model.`;
    }

    // Describe's own model list follows Magic Prompt's (filled on LINK).
    function syncModels() {
        const src = $('llmModelSelect'), sel = $('descModelSelect');
        if (!src || !sel) return;
        sel.dataset.server = src.dataset.server || '';
        const saved = localStorage.getItem('bojroDescribeModel') || sel.value || src.value;
        sel.innerHTML = '';
        Array.from(src.options).forEach(o => { if (o.value) sel.appendChild(new Option(o.value, o.value)); });
        if (!sel.options.length) sel.appendChild(new Option('Connect first...', ''));
        sel.value = Array.from(sel.options).some(o => o.value === saved) ? saved : src.value;
        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText('descModelSelect');
        refresh();
    }
    function saveModel() {
        const select = $('descModelSelect');
        if (select.value) {
            localStorage.setItem('bojroDescribeModel', select.value);
            localStorage.setItem('bojroDescribeServer', select.dataset.server || '');
        }
        warn(null);
    }

    // true / false when the server says whether the model takes images (LM Studio, Ollama), null when it can't.
    async function canSee(baseUrl, model, headers) {
        const get = async (url, opts) => {
            const ctl = new AbortController();
            const t = setTimeout(() => ctl.abort(), 4000);
            try {
                const r = await fetch(url, { ...opts, signal: ctl.signal, preferNative: true, redirect: 'error' });
                return r.ok ? await r.json() : null;
            } catch (e) { return null; } finally { clearTimeout(t); }
        };
        const lms = await get(`${baseUrl}/api/v0/models/${encodeURIComponent(model)}`, { headers });
        if (lms && lms.type) return lms.type === 'vlm';
        const lms1 = await get(`${baseUrl}/api/v1/models`, { headers });
        const entry = lms1 && (lms1.models || lms1.data || []).find(m => m.key === model || m.id === model);
        if (entry && entry.capabilities) {
            const cap = entry.capabilities;
            return Array.isArray(cap) ? cap.includes('vision') : !!cap.vision;
        }
        const ollama = await get(`${baseUrl}/api/show`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
        if (ollama && Array.isArray(ollama.capabilities)) return ollama.capabilities.includes('vision');
        return null;
    }

    async function share() {
        if (busy || MagicSource.describe.route !== 'external') return;
        if (!image) { pick(); return; }
        const start = revision, source = MagicSource.describe.snapshot();
        try {
            await MagicSource.copyInstructions(PROMPTS[style()]);
            const pic = await shrink(image, 1024, 0.9);
            if (!source.current() || start !== revision) return;
            if (!pic) throw new Error();
            await window.Capacitor.Plugins.ResolverDevice.shareImage({
                data: pic.split(',')[1], name:'description.jpg', mime:'image/jpeg'
            });
        } catch {
            await window.appAlert('Unable to share. Copy the instructions and attach your image manually.');
        }
    }

    async function describe() {
        if (busy) return;
        const source = MagicSource.describe.snapshot();
        if (!image && source.route !== 'external') { pick(); return; }
        const start = revision;
        const src = image;
        const s = style();
        busy = 'describe';
        refresh();
        const btn = $('descGenerateBtn');
        btn.textContent = 'DESCRIBING...';
        warn(null);
        let model = $('descModelSelect').value;
        try {
            if (source.route === 'external') {
                await MagicSource.handoff(source, PROMPTS[s]);
                if (source.current() && start === revision) {
                    version(false);
                    $('descPaste').scrollIntoView({block:'nearest'});
                }
                return;
            }
            if (source.route === 'api') {
                const pic = await shrink(src, 1024, 0.9);
                if (start !== revision || !source.current()) return;
                if (!pic) throw new Error('Cannot read this image.');
                const result = await MagicSource.request(source, {image:pic, instruction:PROMPTS[s], style:s});
                if (result && start === revision && source.current()) await acceptDescription(src, result, s, null);
                return;
            }
            if (!model || !getLlmConfig().model) {
                if (!await connectToLlmService()) return;
                syncModels();
                model = $('descModelSelect').value;
                if (!model || start !== revision || !source.current()) return;
            }
            const { baseUrl, key } = getLlmConfig();
            const headers = {};
            if (key) headers['Authorization'] = 'Bearer ' + key;
            if (await canSee(baseUrl, model, headers) === false) { warn(model); return; }
            const pic = await shrink(src, 1024, 0.9);
            if (start !== revision || !source.current()) return;
            if (!pic) throw new Error('Cannot read this image.');
            const data = await LlmMemory.chat(baseUrl, model, {
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model,
                    messages: [{ role: 'user', content: [{ type: 'text', text: PROMPTS[s] }, { type: 'image_url', image_url: { url: pic } }] }],
                    temperature: 0.3,
                    max_tokens: 400,
                    stream: false
                })
            });
            if (start !== revision || !source.current() || getLlmConfig().baseUrl !== baseUrl ||
                $('descModelSelect').value !== model) return;
            // Older installations remembered the vision model name without its PC.
            saveModel();
            await acceptDescription(src, llmPromptText(data), s, {url:baseUrl, model});
        } catch (e) {
            if (start !== revision || !source.current()) return;
            if (/image|vision|multimodal|modalit/i.test(e.detail || '')) { warn(model); return; }
            await window.appAlert('Describe failed: ' + (e.message || e), { title: 'Describe Failed', danger: true });
        } finally {
            busy = false;
            refresh();
        }
    }

    async function acceptDescription(src, text, s, origin) {
        if (s === 'tags') text = text.split(/[,\n]+/).map(t => t.trim().replace(/\.$/, '')).filter(Boolean).join(', ');
        $('descOutput').value = text;
        vision = origin;
        resetEnhancement();
        if (text) {
            $('descEnhanceBox').scrollIntoView({ block: 'nearest' });
            await addRecent(src, text, s, vision);
        }
    }

    async function addRecent(src, text, s, source) {
        const img = await shrink(src, 384, 0.8);
        if (!img) return;
        const list = readRecent().filter(e => e.img !== img);
        list.unshift({ img, text, style: s, vision: source, at: Date.now() });
        for (let n = Math.min(list.length, RECENT_MAX); n > 0; n--) {
            try { localStorage.setItem('bojroDescribeRecent', JSON.stringify(list.slice(0, n))); break; } catch (e) {}
        }
        renderRecent();
    }

    function renderRecent() {
        const list = readRecent(), row = $('descRecent');
        $('descRecentWrap').classList.toggle('hidden', !list.length);
        row.innerHTML = '';
        list.forEach(e => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'desc-recent-thumb';
            b.style.backgroundImage = `url("${e.img}")`;
            b.onclick = () => {
                showImage(e.img);
                vision = e.vision || null;
                $('descOutput').value = e.text;
                setStyle(e.style || 'tags');
                refresh();
                $('descOutput').scrollIntoView({ block: 'nearest' });
            };
            row.appendChild(b);
        });
    }

    async function clearRecent() {
        if (!await window.appConfirm('', { title: 'Clear recent descriptions?', okText: 'CLEAR', danger: true })) return;
        localStorage.removeItem('bojroDescribeRecent');
        renderRecent();
    }

    async function use() {
        const enhanced = !$('descEnhanced').classList.contains('hidden') && enhancedMode === activeLlmMode;
        const text = $(enhanced ? 'descEnhanced' : 'descOutput').value.trim();
        if (!text) { await window.appAlert('Describe an image first!'); return; }
        const el = $(`${activeLlmMode}_prompt`);
        if (!el) return;
        el.value = text;
        if (typeof savePrompt === 'function') savePrompt(activeLlmMode);
        closeLlmModal();
        if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'Applied to main prompt!', duration: 'short' });
    }

    function start() {
        setStyle(style());
        $('descOutput').addEventListener('input', resetEnhancement);
        $('descEnhanced').addEventListener('input', () => { revision++; });
        $('llmModelSelect').addEventListener('change', refresh);
        setTab(localStorage.getItem('bojroMagicTab') === 'describe' ? 'describe' : 'prompt');
        const src = $('llmModelSelect');
        if (src) new MutationObserver(syncModels).observe(src, { childList: true });
    }

    window.Describe = { refresh, version, enhance, pasteEnhanced, share, setTab, setStyle, pick, picked, useLast, describe, use, clear, clearRecent, saveModel, toggleSettings: () => LlmMemory.toggleSettings('descSettingsBox') };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
