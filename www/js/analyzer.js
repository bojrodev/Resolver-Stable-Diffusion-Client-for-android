// The Analyzer tab below the uploaded image: (1) result cards (Prompt, Negative, a Settings card of
// tappable chips; renderAnalyzerMeta() is called from engine.js once metadata is read), (2) the
// "Send image to" actions, (3) an optional sticky action bar.
// Everything shown comes from the image file, so it is set with textContent, never innerHTML.
(function () {
    'use strict';

    // ---- settings: parsing ----

    const CANONICAL_LABEL = {
        'steps': 'Steps',
        'sampler': 'Sampler',
        'schedule type': 'Scheduler',
        'scheduler': 'Scheduler',
        'cfg scale': 'CFG',
        'cfg': 'CFG',
        'size': 'Size',
        'seed': 'Seed',
        'variation seed': 'Variation seed',
        'model': 'Model'
    };
    const PRIMARY_ORDER = ['Steps', 'Sampler', 'Scheduler', 'CFG', 'Size', 'Seed', 'Variation seed', 'Model'];

    // { primary: [{label, value}, ...in PRIMARY_ORDER], more: [...everything else] }
    function groupSettings(paramsLine, seed, skip) {
        const pairs = parseParamPairs(paramsLine).filter(p => !(skip && skip(p.key)));
        if (seed) pairs.push({ key: 'Seed', value: String(seed) });
        const primaryByLabel = {};
        const more = [];
        pairs.forEach(p => {
            const label = CANONICAL_LABEL[p.key.toLowerCase()] || p.key;
            if (PRIMARY_ORDER.includes(label) && !primaryByLabel[label]) {
                primaryByLabel[label] = { label, value: p.value };
            } else {
                more.push({ label, value: p.value });
            }
        });
        return { primary: PRIMARY_ORDER.filter(l => primaryByLabel[l]).map(l => primaryByLabel[l]), more };
    }

    // ---- copying ----

    // Copy to clipboard (modern API, textarea fallback); no own toast where Android 13+ shows one.
    window.copyAnalyzerText = async function (text, chipEl) {
        let viaModernApi = false;
        try {
            await navigator.clipboard.writeText(text);
            viaModernApi = true;
        } catch (e) {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.cssText = 'position:fixed; opacity:0; pointer-events:none;';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (err) {}
            ta.remove();
        }
        if (chipEl) {
            chipEl.classList.add('ana-chip-copied');
            setTimeout(() => chipEl.classList.remove('ana-chip-copied'), 600);
        }
        if (typeof Toast !== 'undefined' && Toast) {
            const systemAlreadyShowsOne = viaModernApi && typeof window.androidShowsOwnClipboardToast === 'function' && window.androidShowsOwnClipboardToast();
            if (!systemAlreadyShowsOne) Toast.show({ text: 'Copied', duration: 'short' });
        }
    };

    // ---- chips ----

    function makeChip(label, value, copyText, extraClass) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ana-chip' + (extraClass ? ' ' + extraClass : '');
        const key = document.createElement('span');
        key.className = 'ana-chip-key';
        key.textContent = label;
        const val = document.createElement('span');
        val.className = 'ana-chip-val';
        val.textContent = value;
        chip.appendChild(key);
        chip.appendChild(val);
        // A LoRA / Model with the browser on (chip._find): a tap opens its page in the browser (installed or not), a long
        // press copies (an installed LoRA: its tag with its trigger words, chip._copy).
        let held = null, wasHeld = false;
        chip.addEventListener('pointerdown', () => { wasHeld = false; if (chip._find) held = setTimeout(() => { wasHeld = true; if (navigator.vibrate) try { navigator.vibrate(15); } catch (x) {} }, 500); });
        chip.addEventListener('pointerup', () => { if (wasHeld) window.copyAnalyzerText(chip._copy || copyText, chip); });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => chip.addEventListener(ev, () => clearTimeout(held)));
        chip.addEventListener('contextmenu', e => { if (chip._find) e.preventDefault(); });
        chip.addEventListener('click', () => {
            if (wasHeld) { wasHeld = false; return; }
            // An installed LoRA: its tag with its trigger words (chip._copy, read when the list answers).
            if (chip._find) chip._find(); else window.copyAnalyzerText(chip._copy || copyText, chip);
        });
        return chip;
    }
    // ---- installed or not: LoRAs (below) and the checkpoint ----
    const browserOn = () => { try { return localStorage.getItem('bojroShowCivitai') === 'true' && !!window.CivitaiTab; } catch (e) { return false; } };
    const FIND_ICON = '<svg class="ana-chip-find" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>';
    // Marks a chip installed / not installed; with the browser on, installed or not: the search icon and a tap that opens
    // it in the browser (a long press copies).
    function markChip(chip, installed, keyText, find) {
        chip.classList.remove('lora-installed', 'lora-missing');
        chip.classList.add(installed ? 'lora-installed' : 'lora-missing');
        if (!installed) chip.querySelector('.ana-chip-key').textContent = keyText;
        if (!browserOn()) return;
        chip._find = find;
        if (!chip.querySelector('.ana-chip-find')) chip.querySelector('.ana-chip-val').insertAdjacentHTML('beforeend', FIND_ICON);
    }
    // Forge's checkpoints (cached for a few minutes), or null.
    let ckptCache = null;
    async function getCheckpoints() {
        if (typeof HOST === 'undefined' || !HOST) return null;
        if (ckptCache && ckptCache.host === HOST && Date.now() - ckptCache.at < 5 * 60 * 1000) return ckptCache.list;
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4000);
            const res = await fetch(`${HOST}/sdapi/v1/sd-models`, { headers: typeof getHeaders === 'function' ? getHeaders() : {}, signal: controller.signal });
            clearTimeout(timer);
            if (!res.ok) return null;
            const list = await res.json();
            if (!Array.isArray(list)) return null;
            ckptCache = { at: Date.now(), host: HOST, list };
            return list;
        } catch (e) { return null; }
    }
    // The image's checkpoint among Forge's: by its short hash, else by name (no folder, file type or hash, any case).
    const stemOf = t => String(t || '').replace(/\s*\[[0-9a-f]+\]\s*$/i, '').split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|gguf|pt|pth|bin|sft)$/i, '').trim().toLowerCase();
    function haveCheckpoint(list, info) {
        const hash = String(info.modelHash || '').toLowerCase();
        return list.some(m => (hash && [m.hash, m.sha256, (/\[([0-9a-f]+)\]\s*$/i.exec(m.title || '') || [])[1]].some(h => h && String(h).toLowerCase().startsWith(hash)))
            || (info.model && [m.model_name, m.title, m.filename].some(n => n && stemOf(n) === stemOf(info.model))));
    }
    function markModel(chip, info) {
        if (!chip || !(info.model || info.modelHash)) return;
        chip.classList.add('ana-chip-model');
        const myToken = typeof anaLoadToken !== 'undefined' ? anaLoadToken : null;
        getCheckpoints().then(list => {
            if (!list || (myToken !== null && myToken !== anaLoadToken)) return;
            markChip(chip, haveCheckpoint(list, info), 'Model \u00b7 not installed', () => CivitaiTab.findFor({ kind: 'checkpoint', name: info.model || '', hash: info.modelHash || '' }));
        });
    }
    // "Lora hashes" in the image's settings: name -> hash.
    function loraHashes(params) {
        const out = new Map(), m = /Lora hashes:\s*"([^"]*)"/i.exec(String(params || ''));
        if (m) m[1].split(',').forEach(p => { const i = p.lastIndexOf(':'); if (i > 0) out.set(p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim()); });
        return out;
    }

    function renderSettings(info) {
        const box = document.getElementById('anaSettingsBox');
        const chips = document.getElementById('anaSettingsChips');
        const more = document.getElementById('anaSettingsMore');
        const moreBtn = document.getElementById('anaSettingsMoreBtn');
        chips.textContent = '';
        more.textContent = '';
        more.classList.add('hidden');

        // A Forge Couple image's settings are shown with its prompt (renderCouple()).
        const groups = groupSettings(info.params, info.seed, info.__fc ? k => /^forge_couple/i.test(k) : null);
        if (!groups.primary.length && !groups.more.length) {
            box.classList.add('hidden');
            moreBtn.classList.add('hidden');
            return;
        }
        box.classList.remove('hidden');
        groups.primary.forEach(g => chips.appendChild(makeChip(g.label, g.value, g.value)));
        groups.more.forEach(g => more.appendChild(makeChip(g.label, g.value, g.value)));
        markModel([...chips.children, ...more.children].find(c => c.querySelector('.ana-chip-key').textContent === 'Model'), info);
        if (groups.more.length) {
            moreBtn.textContent = `More (${groups.more.length})`;
            moreBtn.classList.remove('hidden');
        } else {
            moreBtn.classList.add('hidden');
        }
    }

    window.toggleAnaSettingsMore = function () {
        const more = document.getElementById('anaSettingsMore');
        const btn = document.getElementById('anaSettingsMoreBtn');
        const opening = more.classList.contains('hidden');
        more.classList.toggle('hidden', !opening);
        btn.textContent = opening ? 'Less' : `More (${more.children.length})`;
    };

    // ---- prompt cards: collapse when long ----

    const COLLAPSED_PX = 68; // keep in step with .ana-text.ana-collapsed (style.css)
    const ANA_OPEN = 'bojroAnaOpen';

    // A prompt with LoRA tags orange and wildcard syntax cyan, as in the prompt box (HTML).
    function colourPrompt(text, wild) {
        // Tags the image's wildcard picks gave: cyan (TRY's way).
        if (wild && window.WcAdvanced && WcAdvanced.wildHtml) return WcAdvanced.wildHtml(text, wild).html;
        // Color-coded prompts on: brackets, weights and the rest too, as in the prompt boxes.
        if (window.PromptColors && PromptColors.on()) return PromptColors.html(text, false);
        const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        return esc(text).replace(/&lt;(?:lora|lyco):[^&]*?&gt;|__[^_\s](?:(?!__)[^\n])*?__|\{[^{}\n]*\|[^{}\n]*\}/gi,
            m => `<span class="${m.startsWith('&lt;') ? 'lo' : 'wc'}">${m}</span>`);
    }
    // The tags the analyzed image's wildcard picks gave (plain tags), as a test; null when its picks aren't known.
    function picksWild() {
        const wc = window.anaPicks, E = window.WcEngine;
        if (!wc || !Array.isArray(wc.picks) || !E) return null;
        const got = new Set();
        wc.picks.forEach(p => { if (typeof p.pick === 'string') p.pick.split(/,|\n|\bBREAK\b/).forEach(t => { const k = E.plainTag(t.replace(/<[^<>]*>/g, ' ')); if (k) got.add(k); }); });
        if (!got.size) return null;
        // A pick inside a typed tag ("__colour__ dress" gave "red dress"): those words only, the longest such.
        const words = [...got].sort((x, y) => y.length - x.length);
        return k => got.has(k) || words.find(w => (' ' + k + ' ').indexOf(' ' + w + ' ') >= 0) || false;
    }
    // The coloured copy shown in place of the (read-only) box, which keeps the text for copying.
    function paintColour(textareaId) {
        const el = document.getElementById(textareaId);
        let view = el.parentElement.querySelector(':scope > .ana-colour');
        if (!view) { view = document.createElement('div'); view.className = 'ana-colour'; el.after(view); }
        view.innerHTML = colourPrompt(el.value, textareaId === 'anaMetaPos' ? picksWild() : null);
        el.style.display = 'none';
        return view;
    }
    function setUpCollapsible(textareaId) {
        const el = document.getElementById(textareaId);
        const wrap = document.getElementById(textareaId + 'Wrap');
        const btn = document.getElementById(textareaId + 'Toggle');
        wrap.classList.remove('ana-collapsed');
        const view = paintColour(textareaId);
        if (view.scrollHeight > COLLAPSED_PX + 6) {
            // Opened last time (Show more): opened again until Show less.
            const open = localStorage.getItem(ANA_OPEN) === 'true';
            wrap.classList.toggle('ana-collapsed', !open);
            btn.textContent = open ? 'Show less' : 'Show more';
            btn.classList.remove('hidden');
        } else {
            btn.classList.add('hidden');
        }
    }

    // Forge Couple's background and regions (renderCouple()): each long one folded, with its own SHOW MORE.
    function setUpRegionCollapse() {
        const box = document.getElementById('anaFcBox');
        if (!box || box.offsetParent === null) return;
        box.querySelectorAll('.fc-ana-reg').forEach(reg => {
            const t = reg.querySelector('.t');
            let btn = reg.querySelector(':scope > .ana-more-btn');
            t.classList.remove('ana-collapsed');
            if (t.scrollHeight <= COLLAPSED_PX + 6) { if (btn) btn.remove(); return; }
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ana-more-btn';
                btn.onclick = () => {
                    const folding = !t.classList.contains('ana-collapsed');
                    try { localStorage.setItem(ANA_OPEN, folding ? 'false' : 'true'); } catch (e) {}
                    t.classList.toggle('ana-collapsed', folding); btn.textContent = folding ? 'Show more' : 'Show less';
                };
                reg.appendChild(btn);
            }
            // Opened last time (Show more here or on the prompt): opened again.
            const open = localStorage.getItem(ANA_OPEN) === 'true';
            t.classList.toggle('ana-collapsed', !open);
            btn.textContent = open ? 'Show less' : 'Show more';
        });
    }
    // Re-measures the prompt boxes; they size to 0 when the image is analysed while the tab is hidden.
    window.refreshAnalyzerTextSizing = function () {
        ['anaMetaPos', 'anaMetaNeg'].forEach(id => {
            const el = document.getElementById(id);
            if (el && el.value && el.parentElement.offsetParent !== null) setUpCollapsible(id);
        });
        setUpRegionCollapse();
    };

    window.toggleAnaCollapse = function (textareaId) {
        const wrap = document.getElementById(textareaId + 'Wrap');
        const btn = document.getElementById(textareaId + 'Toggle');
        const collapsing = !wrap.classList.contains('ana-collapsed');
        wrap.classList.toggle('ana-collapsed', collapsing);
        btn.textContent = collapsing ? 'Show more' : 'Show less';
        try { localStorage.setItem(ANA_OPEN, collapsing ? 'false' : 'true'); } catch (e) {}
    };

    // ---- LoRAs in the prompt ----

    const LORA_TAG = /<(?:lora|lyco):([^:>]+)(?::([^>]*))?>/gi;

    function namesFrom(list) {
        const names = new Set();
        (list || []).forEach(l => {
            if (l && l.name) names.add(String(l.name).toLowerCase());
            if (l && l.alias) names.add(String(l.alias).toLowerCase());
        });
        return names;
    }

    // Installed LoRA names from the server (cached for a few minutes), or null if unavailable.
    let installedCache = null; // { at, host, names }
    async function getInstalledLoraNames() {
        if (window.LoraManager && Array.isArray(window.LoraManager.allLoras) && window.LoraManager.allLoras.length) {
            return namesFrom(window.LoraManager.allLoras);
        }
        if (typeof HOST === 'undefined' || !HOST) return null;
        if (installedCache && installedCache.host === HOST && Date.now() - installedCache.at < 5 * 60 * 1000) {
            return installedCache.names;
        }
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4000);
            const res = await fetch(`${HOST}/sdapi/v1/loras`, {
                headers: typeof getHeaders === 'function' ? getHeaders() : {},
                signal: controller.signal
            });
            clearTimeout(timer);
            if (!res.ok) return null;
            const list = await res.json();
            const names = namesFrom(list);
            installedCache = { at: Date.now(), host: HOST, names, list: Array.isArray(list) ? list : [] };
            return names;
        } catch (e) {
            return null;
        }
    }

    // An installed LoRA's trigger words (its settings, else its .json on the PC), by its tag name.
    async function triggerOf(lower) {
        const all = (window.LoraManager && LoraManager.allLoras && LoraManager.allLoras.length ? LoraManager.allLoras : (installedCache && installedCache.list)) || [];
        const l = all.find(x => String(x.name).toLowerCase() === lower || String(x.alias).toLowerCase() === lower);
        const name = l ? l.name : Object.keys(typeof loraConfigs !== 'undefined' ? loraConfigs : {}).find(n => n.toLowerCase() === lower);
        if (!name) return '';
        try {
            const c = typeof loadSidecarConfig === 'function' ? await loadSidecarConfig(name, l && l.path) : loraConfigs[name];
            return String((c && c.trigger) || '').split('\n').map(x => x.trim()).filter(Boolean).join(', ').replace(/,\s*$/, '');
        } catch (e) { return ''; }
    }

    function renderLoras(promptText, params) {
        const holder = document.getElementById('anaPromptLoras');
        holder.textContent = '';
        const found = [];
        LORA_TAG.lastIndex = 0;
        let m;
        while ((m = LORA_TAG.exec(promptText || '')) !== null) {
            found.push({ tag: m[0], name: m[1].trim(), weight: (m[2] || '').trim() });
        }
        if (!found.length) {
            holder.classList.add('hidden');
            return;
        }
        holder.classList.remove('hidden');
        const chips = found.map(f => {
            const chip = makeChip('LoRA', f.weight ? `${f.name} \u00b7 ${f.weight}` : f.name, f.tag, 'ana-chip-lora');
            holder.appendChild(chip);
            return { chip, name: f.name.toLowerCase(), shown: f.name, tag: f.tag };
        });
        const hashes = loraHashes(params);
        // With the browser on: what a tap and a hold do (off: a tap copies, no hint).
        if (browserOn()) {
            const hint = document.createElement('div');
            hint.className = 'ui-hint ana-lora-hint';
            hint.textContent = 'Tap: browser page \u00b7 Hold: copy';
            holder.appendChild(hint);
        }

        // Chips show as "not known yet" and are updated when the server answers.
        const myToken = typeof anaLoadToken !== 'undefined' ? anaLoadToken : null;
        getInstalledLoraNames().then(names => {
            if (!names) return;
            if (myToken !== null && myToken !== anaLoadToken) return;
            chips.forEach(({ chip, name, shown, tag }) => {
                markChip(chip, names.has(name), 'LoRA \u00b7 not installed', () => CivitaiTab.findFor({ kind: 'lora', name: shown, hash: hashes.get(name) || '' }));
                if (names.has(name)) triggerOf(name).then(t => { if (t) chip._copy = `${tag}, ${t}`; });
            });
        });
    }

    // ---- entry points ----

    // An image made with Forge Couple: its background and regions in boxes of their own, details to open.
    function renderCouple(info) {
        const fc = window.ForgeCouple && ForgeCouple.parseInfo ? ForgeCouple.parseInfo(info) : null;
        const wrap = document.getElementById('anaMetaPosWrap');
        let box = document.getElementById('anaFcBox');
        const label = wrap.parentElement.querySelector('label');
        if (label) label.textContent = fc ? 'Prompt · Forge Couple' : 'Prompt';
        if (!fc) { if (box) box.remove(); wrap.classList.remove('hidden'); return null; }
        if (!box) { box = document.createElement('div'); box.id = 'anaFcBox'; wrap.after(box); }
        wrap.classList.add('hidden');
        document.getElementById('anaMetaPosToggle').classList.add('hidden');
        const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const lo = colourPrompt;
        const copyIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
        const texts = [];
        const reg = (name, where, text, bg) => { texts.push(text); return `<div class="fc-ana-reg${bg ? ' bg' : ''}"><div class="h"><b>${esc(name)}</b><span class="where">${esc(where)}</span><button type="button" class="btn-icon" style="width:28px; height:28px;" title="Copy" data-copy="${texts.length - 1}">${copyIcon}</button></div><div class="t">${lo(text) || '<span style="opacity:.5">(empty)</span>'}</div></div>`; };
        const n = fc.regions.length, adv = fc.mode === 'advanced';
        const sum = [adv ? 'ADVANCED' : 'BASIC', `${n} REGIONS`].concat(adv ? [] : [fc.dir === 'v' ? 'TOP TO BOTTOM' : 'LEFT TO RIGHT']);
        const weight = w => (w != null && !isNaN(w) ? ` · weight ${w}` : '');
        let h = `<div class="fc-ana-sum">${sum.map(t => `<span>${t}</span>`).join('')}</div>`;
        if (fc.bg != null) h += reg('Background', `whole image${weight(fc.bgw)}`, fc.bg, true);
        fc.regions.forEach((r, i) => { h += reg(fc.names[i], fc.where[i] + (adv && r.w !== 1 ? weight(r.w) : ''), r.text); });
        const tile = (r, i) => { const [x1, x2, y1, y2] = r.box; const short = adv || n > 3 ? String(i + 1) : fc.names[i][0]; return `<div style="left:${x1 * 100}%;width:${(x2 - x1) * 100}%;top:${y1 * 100}%;height:${(y2 - y1) * 100}%">${short}</div>`; };
        const kv = [['MODE', adv ? 'Advanced' : 'Basic']].concat(adv ? [] : [['DIRECTION', fc.dir === 'v' ? 'Vertical' : 'Horizontal']])
            .concat([['BACKGROUND', fc.bg != null ? `${fc.bgAt}${fc.bgw != null ? ` · ${fc.bgw}` : ''}` : 'None'], ['HI-RES FIX', fc.hr ? 'Regions kept' : 'Not used'], ['SEPARATOR', fc.sep]]);
        h += `<button type="button" class="fc-ana-more" aria-expanded="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>REGION DETAILS</button>`
            + `<div class="fc-ana-det hidden"><div class="fc-ana-map">${fc.regions.map(tile).join('')}</div><div class="fc-ana-kv">${kv.map(([k, v]) => `<b>${k}</b><span>${esc(v)}</span>`).join('')}</div></div>`;
        box.innerHTML = h;
        box.querySelectorAll('[data-copy]').forEach(b => { b.onclick = () => window.copyAnalyzerText(texts[+b.dataset.copy]); });
        setUpRegionCollapse();
        const more = box.querySelector('.fc-ana-more');
        more.onclick = () => {
            const open = box.querySelector('.fc-ana-det').classList.toggle('hidden') === false;
            more.setAttribute('aria-expanded', open ? 'true' : 'false');
            more.querySelector('path').setAttribute('d', open ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6');
        };
        return fc;
    }

    window.renderAnalyzerMeta = function (info) {
        document.getElementById('anaMetaPos').value = info.pos || '(empty)';
        setUpCollapsible('anaMetaPos');
        info.__fc = !!renderCouple(info);
        renderLoras(info.pos, info.params);

        const negBox = document.getElementById('anaMetaNegBox');
        if (info.neg) {
            negBox.classList.remove('hidden');
            document.getElementById('anaMetaNeg').value = info.neg;
            setUpCollapsible('anaMetaNeg');
        } else {
            negBox.classList.add('hidden');
        }

        renderSettings(info);
    };

    window.resetAnalyzerMeta = function () {
        ['anaMetaPos', 'anaMetaNeg'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.value = ''; el.style.height = ''; }
            document.getElementById(id + 'Wrap')?.classList.remove('ana-collapsed');
            document.getElementById(id + 'Toggle')?.classList.add('hidden');
        });
        const loras = document.getElementById('anaPromptLoras');
        if (loras) { loras.textContent = ''; loras.classList.add('hidden'); }
        document.getElementById('anaFcBox')?.remove();
        document.getElementById('anaMetaPosWrap')?.classList.remove('hidden');
        ['anaSettingsChips', 'anaSettingsMore'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = '';
        });
        document.getElementById('anaSettingsMore')?.classList.add('hidden');
        document.getElementById('anaSettingsMoreBtn')?.classList.add('hidden');
        document.getElementById('anaSettingsBox')?.classList.add('hidden');
        document.getElementById('anaMetaNegBox')?.classList.add('hidden');
    };

    // ---- Send image to (image only; prompt/settings go through "Use In") ----
    // Uses the same entry points as the fullscreen viewer. A data-URL copy is sent, not the preview's
    // blob URL, which is released when the image is removed.
    async function analyzerImageDataUrl() {
        const preview = document.getElementById('anaPreview');
        // The original, not the on-screen copy.
        const src = preview && (preview.fullSrc || preview.getAttribute('src'));
        if (!src) return null;
        try {
            const blob = await fetchImageBlob(src);
            return await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        } catch (e) {
            return null;
        }
    }

    // One send at a time.
    let sendInFlight = false;
    async function guardedSend(send) {
        if (sendInFlight) return;
        sendInFlight = true;
        const buttons = Array.from(document.querySelectorAll('#anaSendButtons button'));
        buttons.forEach(b => { b.disabled = true; });
        try {
            const myToken = anaLoadToken;
            const dataUrl = await analyzerImageDataUrl();
            if (!dataUrl) {
                if (typeof Toast !== 'undefined' && Toast && myToken === anaLoadToken) Toast.show({ text: "Couldn't read the image", duration: 'short' });
                return;
            }
            // Removed or replaced while it was being copied: don't send what the user has since dismissed
            if (myToken !== anaLoadToken) return;
            send(dataUrl);
        } finally {
            sendInFlight = false;
            buttons.forEach(b => { b.disabled = false; });
        }
    }

    // topMode: 'img2img' | 'inpaint' | 'upscale'
    window.sendAnalyzedImageTo = function (topMode) {
        return guardedSend(dataUrl => {
            startEditorMetadataCapture(dataUrl); // so img2img's import-from-metadata buttons work afterwards
            if (typeof rememberEditorReturn === 'function') rememberEditorReturn();
            // Analyze stays until the image is ready, then the tab and editor change together.
            showEditorWithImage(dataUrl, () => {
                window.switchTab('inp');
                window.setInpaintTopMode(topMode);
            });
        });
    };

    window.sendAnalyzedImageToControlNet = function () {
        return guardedSend(dataUrl => sendImageToControlNet(dataUrl, false));
    };

    // Shown when ControlNet is enabled in Settings (kept in step by updateFsControlNetButtons()).
    window.updateAnalyzerSendButtons = function () {
        document.getElementById('anaSendCnBtn')?.classList.toggle('hidden', !isControlNetEnabledAnywhere());
    };

    // ---- sticky action bar ----
    // A slim bar at the top (thumbnail, USE IN, SEND TO, remove) shown once the image has scrolled off.
    // Its panels use the same options as the full rows (getUseInModes() in engine.js).

    // Space the bar takes; the image counts as scrolled off once its bottom edge passes under it.
    const STICKY_BAR_PX = 64;
    let imageScrolledOff = false;
    let stickyMenuKind = null;

    function closeStickyMenu() {
        stickyMenuKind = null;
        const menu = document.getElementById('anaStickyMenu');
        if (menu) { menu.textContent = ''; menu.classList.add('hidden'); }
    }
    // Android back closes an open sticky menu (boot.js).
    window.closeAnaStickyMenu = () => {
        if (!stickyMenuKind) return false;
        closeStickyMenu();
        return true;
    };

    // Analyzer Sticky Bar: on unless switched off.
    function stickyBarEnabled() {
        return localStorage.getItem('bojroAnalyzerStickyBar') !== 'false';
    }

    function applyStickyVisibility() {
        const preview = document.getElementById('anaPreview');
        const hasImage = !!(preview && preview.getAttribute('src'));
        const show = stickyBarEnabled() && hasImage && imageScrolledOff;
        document.getElementById('anaStickyBar')?.classList.toggle('hidden', !show);
        if (!show) closeStickyMenu();
    }

    // Keeps the bar in step with the loaded image and its metadata.
    window.updateAnalyzerStickyBar = function () {
        const preview = document.getElementById('anaPreview');
        const src = preview && preview.getAttribute('src');
        const thumb = document.getElementById('anaStickyThumb');
        // A small copy once made; until then the preview's own image.
        if (thumb) { if (src) thumb.src = preview.thumbSrc || src; else thumb.removeAttribute('src'); }
        // Use In needs metadata; sending the image doesn't
        document.getElementById('anaStickyUseInBtn')?.classList.toggle('hidden', !currentAnalyzedPrompts);
        applyStickyVisibility();
    };

    window.scrollAnalyzerToTop = function () {
        window.scrollTo({ top: 0, behavior: 'instant' });
    };

    function stickyMenuItems(kind) {
        if (kind === 'usein') {
            return getUseInModes().map(m => ({ label: m.label, run: () => window[m.fn]() }));
        }
        const items = [
            { label: 'INPAINT', run: () => window.sendAnalyzedImageTo('inpaint') },
            { label: 'IMG2IMG', run: () => window.sendAnalyzedImageTo('img2img') },
            { label: 'UPSCALE', run: () => window.sendAnalyzedImageTo('upscale') }
        ];
        if (isControlNetEnabledAnywhere()) items.push({ label: 'CONTROLNET', run: () => window.sendAnalyzedImageToControlNet() });
        return items;
    }

    window.toggleAnaStickyMenu = function (kind) {
        if (stickyMenuKind === kind) { closeStickyMenu(); return; }
        const menu = document.getElementById('anaStickyMenu');
        if (!menu) return;
        menu.textContent = '';
        stickyMenuItems(kind).forEach(item => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-small ana-send-btn';
            btn.textContent = item.label;
            btn.addEventListener('click', () => { closeStickyMenu(); item.run(); });
            menu.appendChild(btn);
        });
        menu.classList.remove('hidden');
        stickyMenuKind = kind;
    };

    // A tap anywhere outside the bar puts the open panel away.
    document.addEventListener('pointerdown', (e) => {
        if (stickyMenuKind && !document.getElementById('anaStickyBar').contains(e.target)) closeStickyMenu();
    });

    // Leaving the Analyzer closes any open panel.
    (function watchLeavingTab() {
        const view = document.getElementById('view-ana');
        if (!view) return;
        new MutationObserver(() => {
            if (view.classList.contains('hidden')) closeStickyMenu();
        }).observe(view, { attributes: true, attributeFilter: ['class'] });
    })();

    // Shown once the SEND TO buttons (the last of the image's controls) are off the top; hidden again as they come back
    // (also fires when the image is removed and they're hidden).
    (function observeImage() {
        const gallery = document.getElementById('anaSendBlock');
        if (!gallery || typeof IntersectionObserver === 'undefined') return;
        new IntersectionObserver((entries) => {
            const entry = entries[entries.length - 1];
            // Above the band the bar takes (not below the screen): its bottom at or above the band's edge. Hidden: never.
            const r = entry.boundingClientRect, edge = entry.rootBounds ? entry.rootBounds.top : STICKY_BAR_PX;
            imageScrolledOff = !entry.isIntersecting && r.height > 0 && r.bottom <= edge + 1;
            applyStickyVisibility();
        }, { rootMargin: `-${STICKY_BAR_PX}px 0px 0px 0px`, threshold: 0 }).observe(gallery);
    })();

    // Exposed for the test suite.
    window.__analyzerInternals = { parseParamPairs, groupSettings };
})();
