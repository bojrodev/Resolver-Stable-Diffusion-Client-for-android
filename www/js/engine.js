// -----------------------------------------------------------
// JOB BUILDER & GENERATION ENGINE
// -----------------------------------------------------------

// Running jobs' local cancel switches, so ABORT works on a stalled connection.
const activeJobs = new Set();
// Reserve the Forge action synchronously, including checks, confirmations and
// model unloading. A changed connection must never receive a pending job.
let forgeRun = null;
function checkForgeHost(run = forgeRun) {
    if (run && HOST !== run.host) {
        throw new Error('Forge connection changed. Check the original server before starting again.');
    }
}
function onForgeHost() {
    return !forgeRun || forgeRun.host === HOST;
}
// Debug log (Config > Diagnostics); does nothing while it's off.
const dlog = (m) => { if (window.dbg) window.dbg(m); };
// Debug log: process and network state, and the same server request made natively and from the WebView.
let diagLast = 0;
function runDiag(reason) {
    if (!onForgeHost()) return;
    const d = window.Capacitor?.Plugins?.ResolverDevice;
    if (localStorage.getItem('bojroDebugLogEnabled') !== 'true' || !d?.diag || Date.now() - diagLast < 30000) return;
    diagLast = Date.now();
    const headers = { ...getHeaders() };
    if (window.ForgeAuth?.header()) headers.Authorization = ForgeAuth.header();
    if (connectionConfig?.isRemote && connectionConfig.isCloudflare) {
        if (connectionConfig.cfClientId) headers['CF-Access-Client-Id'] = connectionConfig.cfClientId;
        if (connectionConfig.cfClientSecret) headers['CF-Access-Client-Secret'] = connectionConfig.cfClientSecret;
    }
    if (window.ForgeAuth && ForgeAuth.header()) headers.Authorization = ForgeAuth.header();
    const url = `${HOST}/sdapi/v1/progress?skip_current_image=true`;
    const webview = (async () => {
        const ctrl = new AbortController(), t0 = Date.now();
        const t = setTimeout(() => ctrl.abort(), 5000);
        try {
            const res = await window.originalFetch(url, { headers, signal: ctrl.signal });
            await res.text();
            return `HTTP ${res.status} in ${Date.now() - t0}ms`;
        } catch (e) {
            return `${ctrl.signal.aborted ? 'no answer' : e.message} after ${Date.now() - t0}ms`;
        } finally { clearTimeout(t); }
    })();
    Promise.all([d.diag({ url, headers }), webview])
        .then(([r, wv]) => dlog(`diag (${reason}): importance ${r.importance}, network ${r.net}, data saver ${{ 1: 'off', 2: 'on (exempt)', 3: 'on' }[r.restrictBg] || r.restrictBg}, power saving ${r.powerSave ? 'on' : 'off'}, doze ${r.idle ? 'on' : 'off'}; native request ${r.probe}; WebView request ${wv}`))
        .catch(e => dlog('diag failed: ' + e));
}
// Debug log: one line describing a job.
function describeJob(job) {
    const p = job.payload || {};
    const ad = (p.alwayson_scripts?.ADetailer?.args || []).filter(a => a && typeof a === 'object').length;
    const cn = (p.alwayson_scripts?.ControlNet?.args || []).filter(u => u && u.enabled).length;
    return `${job.mode}${job.mode === 'inp' ? '/' + (job.inpSubMode || '') : ''}, ${job.modelTitle || '?'}, ${p.width}x${p.height}, ${p.steps} steps, sampler ${p.sampler_name}/${p.scheduler || '-'}`
        + `${p.enable_hr ? `, Hi-Res x${p.hr_scale} ${p.hr_second_pass_steps || p.steps} steps` : ''}${ad ? `, ADetailer ${ad} passes` : ''}${cn ? `, ControlNet ${cn}` : ''}`
        + `, batch ${p.n_iter || 1}x${p.batch_size || 1}${p.denoising_strength != null && job.mode === 'inp' ? `, denoise ${p.denoising_strength}` : ''}`;
}
// A finished image that takes longer than this to arrive shows DOWNLOADING... on the button.
const DOWNLOADING_LABEL_DELAY_MS = 1500;
// A failure caused by the connection, not the server: Forge may still be running the job (jobabort.js).
function connectionLostError(message) {
    const e = new Error(message);
    e.connectionLost = true;
    return e;
}
// After ABORT, idle time before the job is dropped locally.
const ABORT_GRACE_MS = 5000;

function makeAbortError() {
    const e = new Error('Aborted');
    e.name = 'AbortError';
    return e;
}

// Timers for the job path. Android's WebView slows hidden-page timers to about one a minute after 5 min,
// so while hidden a native tick (ResolverDevice) also fires any that are overdue.
const BgTimer = (() => {
    const pending = new Map();
    let nextId = 1, ticking = false, idleTicks = 0, listening = false;
    const device = () => window.Capacitor?.Plugins?.ResolverDevice;
    function fire(id) {
        const e = pending.get(id);
        if (!e) return;
        pending.delete(id);
        clearTimeout(e.t);
        e.fn();
    }
    let lastTick = 0;
    function onTick() {
        const now = Date.now();
        if (lastTick && now - lastTick > 3000) dlog(`native tick gap ${now - lastTick}ms`);
        lastTick = now;
        for (const [id, e] of [...pending]) if (e.due <= now) fire(id);
        if (pending.size) idleTicks = 0;
        else if (++idleTicks >= 6) stop();
    }
    function start() {
        const d = device();
        if (ticking || !d?.startTicks) return;
        ticking = true; idleTicks = 0; lastTick = 0;
        if (!listening) { listening = true; d.addListener('tick', onTick); }
        d.startTicks().catch(e => { ticking = false; dlog('native ticks failed to start: ' + e); });
    }
    function stop() {
        if (!ticking) return;
        ticking = false;
        device()?.stopTicks().catch(() => {});
    }
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) stop();
        else if (pending.size) start();
    });
    return {
        set(fn, ms) {
            const id = nextId++;
            pending.set(id, { fn, due: Date.now() + ms, t: setTimeout(() => fire(id), ms) });
            if (document.hidden) start();
            return id;
        },
        clear(id) {
            const e = pending.get(id);
            if (e) { clearTimeout(e.t); pending.delete(id); }
        }
    };
})();

// fetch() with a time limit that also stops when jobSignal aborts.
async function timedFetch(url, options, ms, jobSignal, readJson) {
    const ctrl = new AbortController();
    const timer = BgTimer.set(() => ctrl.abort(), ms);
    const onJobAbort = () => ctrl.abort();
    if (jobSignal) {
        if (jobSignal.aborted) ctrl.abort();
        else jobSignal.addEventListener('abort', onJobAbort);
    }
    try {
        const res = await fetch(url, { ...options, signal: ctrl.signal, preferNative: true });
        const data = readJson ? await res.json() : null;
        return { res, data };
    } catch (e) {
        if (jobSignal && jobSignal.aborted) throw makeAbortError();
        if (ctrl.signal.aborted) throw new Error('The server took too long to answer.');
        throw e;
    } finally {
        BgTimer.clear(timer);
        if (jobSignal) jobSignal.removeEventListener('abort', onJobAbort);
    }
}

// setTimeout as a promise that rejects with AbortError if the job is aborted.
function abortableSleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal && signal.aborted) return reject(makeAbortError());
        const t = BgTimer.set(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
        const onAbort = () => { BgTimer.clear(t); reject(makeAbortError()); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
}

// Waits for promise, but gives up (resolving undefined) after ms, and rejects on abort.
function withDeadline(promise, ms, signal) {
    return Promise.race([promise, abortableSleep(ms, signal)]);
}

// Returns null on any failure (feature off, endpoint unreachable, bad response); callers fall back to no bridge data.
async function fetchBridgeStatus() {
    if (!onForgeHost()) return null;
    if (localStorage.getItem('bojroProgressBridgeEnabled') !== 'true') return null;
    try {
        const { res, data } = await timedFetch(`${HOST}/forge-neo-progress-bridge/status`, { headers: getHeaders() }, 8000, null, true);
        return res.ok ? data : null;
    } catch (e) {
        return null;
    }
}

// A drop in `current` means a new upscale pass started (Upscaler 1 then 2): bank the finished pass's total so the combined count keeps growing.
// Guesses a noun from an ADetailer model's filename (the bridge reports only a count); null if no known class matches. The user's custom mappings (cfg.js, Settings > ADetailer Model Toast Text) are checked first.
function guessAdetailerLabel(modelFilename) {
    const m = (modelFilename || '').toLowerCase();
    const own = adModelWords(modelFilename);
    if (own) return own;
    if (m.includes('face')) return { singular: 'face', plural: 'faces' };
    if (m.includes('hand')) return { singular: 'hand', plural: 'hands' };
    if (m.includes('eye')) return { singular: 'eye', plural: 'eyes' };
    if (m.includes('foot') || m.includes('feet')) return { singular: 'foot', plural: 'feet' };
    if (m.includes('person')) return { singular: 'person', plural: 'people' };
    return null;
}

// The words set for a model in its settings (Singular / Plural; one alone gives the other), or null.
function adModelWords(modelFilename) {
    const m = String(modelFilename || '').toLowerCase();
    if (!m || typeof getCustomAdetailerLabels !== 'function') return null;
    const e = getCustomAdetailerLabels().find(x => x && x.match && (x.singular || x.plural) && m.includes(x.match.toLowerCase()));
    if (!e) return null;
    const one = e.singular || e.plural;
    return { singular: one, plural: e.plural || adetailerPlural(one) };
}
// A model with several classes (deepfashion) or open ones (YOLO-World, YOLOE): its words are Class Words', per class.
function adClassBasedModel(model) {
    const i = model && typeof adModelClassInfo === 'function' ? adModelClassInfo(model) : null;
    return !!(i && (i.open || (Array.isArray(i.classes) && i.classes.length > 1)));
}
// The words for what a pass found: a single-class model's own (its settings: "pair of eyes"); otherwise the class's
// Class Words; otherwise the class name, spaces for underscores, with the spelling rules.
function adWordsFor(cls, model) {
    if (!adClassBasedModel(model)) { const own = adModelWords(model); if (own) return own; }
    const name = String(cls || '').trim().replace(/_/g, ' ').replace(/\s+/g, ' ') || 'object';
    const w = typeof adClassWordFor === 'function' ? adClassWordFor(name) : null;
    return w ? { singular: w.s, plural: w.p } : { singular: name, plural: adetailerPlural(name) };
}
// A class name in the plural: people, feet, glasses, bottles, benches, cherries.
function adetailerPlural(name) {
    const words = String(name).split(' '), last = words.pop(), low = last.toLowerCase();
    let out;
    // Already plural (glasses, scissors): as it is.
    if (/s$/.test(low) && !/(ss|us|is)$/.test(low)) out = last;
    else if (/(s|x|z|ch|sh)$/.test(low)) out = `${last}es`;
    else if (/[^aeiou]y$/.test(low)) out = `${last.slice(0, -1)}ies`;
    else out = `${last}s`;
    return [...words, out].join(' ');
}
// What ADetailer Ultimate found, by class, in the order first found: [{lab, n}], or null when the bridge sent no classes.
function adetailerClassCounts(classes, model) {
    if (!Array.isArray(classes) || !classes.length) return null;
    const by = new Map();
    classes.forEach(c => {
        const lab = adWordsFor(c, model), name = lab.singular;
        const e = by.get(name) || { lab, n: 0 };
        e.n++; by.set(name, e);
    });
    return [...by.values()];
}
// The area being redrawn: its class (Class Words' singular) and, with more of that class, which of them: "clock 1/2".
// A merged area: its classes. Before the first is redrawn: the first. null when not known.
// counts (bridge 1.7): per area {class: n}; an area holding more than one box (MERGE) shows them all, "2 clocks,
// 1 bottle". invert (MERGE AND INVERT): everything but what was found is redrawn.
function adetailerAreaText(order, box, counts, invert, maxKinds, model) {
    if (!Array.isArray(order) || !order.length) return null;
    if (invert) return 'background';
    const i = typeof box === 'number' ? Math.min(Math.max(box, 0), order.length - 1) : 0;
    const held = Array.isArray(counts) && counts[i] && typeof counts[i] === 'object' ? Object.entries(counts[i]).filter(([, n]) => n > 0) : [];
    if (held.reduce((t, [, n]) => t + n, 0) > 1) {
        return adetailerClassText(held.map(([c, n]) => ({ n, lab: adWordsFor(c, model) })), maxKinds);
    }
    const key = a => (Array.isArray(a) ? a : [a]).map(String).join('\u0000');
    const cur = order[i];
    if (!cur || !(Array.isArray(cur) ? cur.length : cur)) return null;
    const word = c => adWordsFor(c, model).singular;
    const label = (Array.isArray(cur) ? cur : [cur]).map(word).join(', ');
    const all = order.filter(a => key(a) === key(cur)).length;
    if (all < 2) return label;
    return `${label} ${order.slice(0, i + 1).filter(a => key(a) === key(cur)).length}/${all}`;
}
// "2 clocks, 1 bottle", up to three classes (or maxKinds), then "+N more".
function adetailerClassText(counts, maxKinds) {
    const k = maxKinds > 0 ? maxKinds : 3;
    const say = c => `${c.n} ${c.n === 1 ? c.lab.singular : c.lab.plural}`;
    const shown = counts.slice(0, k).map(say).join(', ');
    return counts.length > k ? `${shown} +${counts.length - k} more` : shown;
}
// The generate button's 2nd row: the area being redrawn when there is more than one to follow (the pass redraws several
// areas, or a merged area of several things), as shorter and shorter forms (fewer classes) for the row to fit; null
// for a single one.
function adetailerAreaRow(order, box, counts, invert, model) {
    if (invert || !Array.isArray(order) || !order.length) return null;
    const i = typeof box === 'number' ? Math.min(Math.max(box, 0), order.length - 1) : 0;
    const held = Array.isArray(counts) && counts[i] && typeof counts[i] === 'object' ? Object.values(counts[i]).filter(n => n > 0).reduce((t, n) => t + n, 0) : 0;
    const full = adetailerAreaText(order, box, counts, false, 0, model);
    if (!full || !(held > 1 || order.length > 1)) return null;
    if (held < 2) return [full];
    // The shortest: "2 shirts +3" (no "more").
    const forms = [3, 2, 1].map(k => adetailerAreaText(order, box, counts, false, k, model));
    const last = forms[forms.length - 1];
    if (last && / more$/.test(last)) forms.push(last.replace(/ more$/, ''));
    return forms.filter((t, j, a) => t && a.indexOf(t) === j);
}
// The generate button with a 2nd row kept to one line: only the 2nd row shrinks (just enough, to 9px), then the next
// (shorter) form is used. Full screen too: there only the 1st row is fitted (fitLpGenText).
// Text wider than its box, to the fraction of a pixel: the row's "..." shows at any overflow, which scrollWidth (whole
// pixels) can miss.
function genRowOver(el) {
    const r = document.createRange();
    r.selectNodeContents(el);
    const cs = getComputedStyle(el), room = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    return el.scrollWidth > el.clientWidth || r.getBoundingClientRect().width > room + 0.01;
}
function setGenBtnRows(btn, label, rows) {
    const key = label + '\u0001' + rows.join('\u0002');
    if (btn._genRowsKey === key && btn.querySelector('.gen-row2')) return;
    btn._genRowsKey = key;
    btn.textContent = '';
    const w = document.createElement('div');
    w.className = 'gen-rows';
    const top = document.createElement('div');
    top.textContent = label;
    const row = document.createElement('div');
    row.className = 'gen-row2';
    w.append(top, row);
    btn.append(w);
    for (const t of rows) {
        row.textContent = t;
        row.style.fontSize = '';
        let size = parseFloat(getComputedStyle(row).fontSize) || 14;
        while (genRowOver(row) && size > 9) { size -= 0.5; row.style.fontSize = `${size}px`; }
        if (!genRowOver(row)) return;
    }
}

// How many of a unit's detections ADetailer will process: Max Masks (ad_mask_k) keeps only the k best masks (by the Area/Confidence filter method), but the bridge reports what was detected. 0, empty or unset means unlimited. If the bridge ever reports a filtered count, min() makes this a no-op.
function adetailerProcessedCount(detectedCount, unitConfig) {
    const k = Number(unitConfig?.ad_mask_k);
    return (k > 0) ? Math.min(detectedCount, k) : detectedCount;
}

// A drop in `current` means a new upscale pass started: bank the finished pass's total. expectSecondPass shows total*2 up front, and is only safe when nothing can be cached for this image yet (see upscaledImageHashes), since Forge may skip a cached pass.
function createTileTracker(expectSecondPass) {
    let banked = 0;
    let lastCurrent = -1;
    let lastTotal = 0;
    let inFirstPass = true;
    return function(current, total) {
        if (current < lastCurrent) {
            banked += lastTotal;
            inFirstPass = false;
        }
        lastCurrent = current;
        lastTotal = total;
        const denominator = banked + (inFirstPass && expectSecondPass ? total * 2 : total);
        return { numerator: banked + current, denominator };
    };
}

// Source images already upscaled this session, by a cheap hash. Forge can cache a tiled pass keyed on image + settings and skip work (and bridge reporting), which is impossible only the first time an image is upscaled.
const upscaledImageHashes = new Set();

// Low Bits (Forge's "Diffusion in Low Bits", which also decides whether LoRAs are patched on the fly) is set per checkpoint (Checkpoint Manager) and applies on every tab. A checkpoint with nothing set uses Automatic.
const LOW_BITS_DEFAULT = "Automatic";
const LOW_BITS_MIGRATED_KEY = 'bojro_low_bits_per_checkpoint';

function lowBitsModelKey(title) {
    if (!title || /loading|link first/i.test(title)) return null;
    return 'bojro_low_bits_model_' + String(title).toLowerCase().replace(/\s*\[[0-9a-f]+\]\s*$/, '').trim();
}

// The checkpoint currently chosen in the Inpaint / img2img view.
function currentInpModelTitle() {
    const id = (typeof currentInpaintTopMode !== 'undefined' && currentInpaintTopMode === 'img2img') ? 'img2img_modelSelect' : 'inp_modelSelect';
    const el = document.getElementById(id);
    return el ? el.value : '';
}

// The checkpoint selected for a tab ('inp'/'img2img' = whichever of the two is in front).
function currentModelTitleFor(mode) {
    if (mode === 'inp' || mode === 'img2img') return currentInpModelTitle();
    const el = document.getElementById(`${mode || 'xl'}_modelSelect`);
    return el ? el.value : '';
}

function getLowBitsForMode(mode, modelTitle) {
    try {
        const mk = lowBitsModelKey(modelTitle !== undefined ? modelTitle : currentModelTitleFor(mode));
        const value = mk && localStorage.getItem(mk);
        if (value) return value;
    } catch (e) { /* storage blocked: fall through to the default */ }
    return LOW_BITS_DEFAULT;
}

// One-off move from the old per-tab values: each checkpoint already on the server keeps the value its own type's tab had. Checkpoints added later start on Automatic.
window.migrateLowBitsToCheckpoints = function (models) {
    try {
        if (localStorage.getItem(LOW_BITS_MIGRATED_KEY) || !Array.isArray(models) || !models.length) return;
        models.forEach(m => {
            const mk = lowBitsModelKey(m.title);
            if (!mk || localStorage.getItem(mk)) return;
            const arch = window.LoraManager ? window.LoraManager.detectCheckpointArchitecture(m.title) : 'xl';
            const old = localStorage.getItem(`bojro_low_bits_${arch}`) || localStorage.getItem('bojro_global_low_bits');
            if (old && old !== LOW_BITS_DEFAULT) localStorage.setItem(mk, old);
        });
        localStorage.setItem(LOW_BITS_MIGRATED_KEY, 'true');
        ['xl', 'flux', 'qwen', 'anima', 'krea', 'inp', 'global'].forEach(k => localStorage.removeItem(`bojro_low_bits_${k}`));
    } catch (e) { /* retried next launch */ }
};

// The optional Low Bits rows (Config > Models > Show Low Bits) show and edit the value of the checkpoint in front.
window.refreshLowBitsControls = function () {
    const show = (selectId, mode) => {
        const sel = document.getElementById(selectId);
        if (!sel) return;
        const want = getLowBitsForMode(mode);
        sel.value = [...sel.options].some(o => o.value === want) ? want : LOW_BITS_DEFAULT;
        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(selectId);
    };
    show('gen_low_bits', typeof currentMode !== 'undefined' ? currentMode : 'xl');
    show('inp_low_bits', 'inp');
};

window.saveLowBits = function (which) {
    const sel = document.getElementById(which === 'inp' ? 'inp_low_bits' : 'gen_low_bits');
    if (!sel) return;
    try {
        const mk = lowBitsModelKey(currentModelTitleFor(which === 'inp' ? 'inp' : currentMode));
        if (!mk) return;
        if (sel.value === LOW_BITS_DEFAULT) localStorage.removeItem(mk);
        else localStorage.setItem(mk, sel.value);
    } catch (e) { /* not persisted */ }
};

function buildNeverOomScriptPayload(mode) {
    // Forge's built-in script forcing tiled VAE decode / UNet offload. Key "never oom integrated", args [UNet always-offload, VAE always-tiled].
    const unetEl = document.getElementById(`${mode}_neveroom_unet`);
    const vaeEl = document.getElementById(`${mode}_neveroom_vae`);
    const unetEnabled = unetEl ? unetEl.checked : false;
    const vaeEnabled = vaeEl ? vaeEl.checked : false;
    if (!unetEnabled && !vaeEnabled) return {};
    return {
        "never oom integrated": {
            "args": [unetEnabled, vaeEnabled]
        }
    };
}

// Builds the alwayson_scripts.ADetailer entry for up to 4 stacked passes; returns {} when none are enabled.
// LoRA Link (per-pass MORE SETTINGS toggle): extracts <lora:name:weight> tags from the mode's main prompt for LoRAs with "Link to ADetailer" enabled (LoraManager.isLoraLinkEnabled; on by default, opt-out per LoRA). Tag only, no trigger words, as a trigger word can confuse an unrelated pass. Returns the verbatim tags in first-appearance order, deduplicated by LoRA name (case-insensitive); an empty array if none qualify or LoraManager isn't available yet.
function extractLinkableLoraTags(mode) {
    const realMode = mode === 'img2img' ? 'inp' : mode;
    const promptEl = document.getElementById(`${realMode}_prompt`);
    if (!promptEl || !promptEl.value || !window.LoraManager) return [];
    const matches = promptEl.value.match(/<lora:[^:>]+:[^>]+>/g) || [];
    const seen = new Set();
    const result = [];
    for (const tag of matches) {
        const nameMatch = tag.match(/^<lora:([^:>]+):/);
        if (!nameMatch) continue;
        const key = nameMatch[1].toLowerCase();
        if (seen.has(key)) continue;
        if (!LoraManager.isLoraLinkEnabled(nameMatch[1])) continue;
        seen.add(key);
        result.push(tag);
    }
    return result;
}

// The size of the image ADetailer works on for this mode: the Inpaint/img2img target size, or width x height times the Hi-Res Fix scale, rounded to a multiple of 8. Null if unknown (nothing size-related is sent).
function adetailerOutputSize(mode) {
    let w, h;
    if (mode === 'inp' || mode === 'img2img') {
        w = typeof editorTargetW !== 'undefined' ? editorTargetW : NaN;
        h = typeof editorTargetH !== 'undefined' ? editorTargetH : NaN;
    } else {
        w = parseInt(document.getElementById(`${mode}_width`)?.value);
        h = parseInt(document.getElementById(`${mode}_height`)?.value);
        const hrOn = document.getElementById(`${mode}_hr_enable`)?.checked;
        const scale = parseFloat(document.getElementById(`${mode}_hr_scale`)?.value);
        if (hrOn && scale > 0) { w = Math.floor(w * scale); h = Math.floor(h * scale); }
    }
    if (!(w > 0) || !(h > 0)) return null;
    const to8 = v => Math.max(8, Math.round(v / 8) * 8);
    return { w: to8(w), h: to8(h) };
}

// An ADetailer pass's prompt tags also in the main negative, and its negative tags also in the main prompt, are
// left out (tags compared as duplicate removal does: "(heart eyes:1.2)" is "heart eyes"). LoRA tags and BREAK stay.
function adPromptsAgainstMain(pl) {
    const args = pl && pl.alwayson_scripts && pl.alwayson_scripts.ADetailer && pl.alwayson_scripts.ADetailer.args;
    if (!Array.isArray(args) || typeof bareTag !== 'function') return 0;
    const keys = t => new Set(String(t || '').split(/[,\n]/).map(x => x.trim()).filter(x => x && !/^<|^BREAK$|^\[SEP\]$/i.test(x)).map(bareTag).filter(Boolean));
    const pos = keys(pl.prompt), neg = keys(pl.negative_prompt);
    let n = 0;
    const drop = (text, against) => String(text).split(/(\s*[,\n]\s*)/).reduce((out, piece, i, arr) => {
        if (i % 2) return out;
        const t = piece.trim(), k = t && !/^<|^BREAK$|^\[SEP\]$/i.test(t) ? bareTag(t) : '';
        if (k && against.has(k)) { n++; return out; }
        return out + (out ? ', ' : '') + piece.trim();
    }, '').replace(/^[\s,]+|[\s,]+$/g, '');
    args.forEach(u => {
        if (!u || typeof u !== 'object') return;
        if (u.ad_prompt) u.ad_prompt = drop(u.ad_prompt, neg);
        if (u.ad_negative_prompt) u.ad_negative_prompt = drop(u.ad_negative_prompt, pos);
    });
    if (n && typeof dlog === 'function') dlog(`ADetailer: ${n} tag(s) left out (in the main prompt's other box)`);
    return n;
}
// The size ADetailer redraws a whole picture at (Inpaint only masked off): the image's own, Hi-Res scale applied.
function fitAdetailerSize(pl) {
    const args = pl && pl.alwayson_scripts && pl.alwayson_scripts.ADetailer && pl.alwayson_scripts.ADetailer.args;
    if (!Array.isArray(args)) return;
    let w = Number(pl.width), h = Number(pl.height);
    if (!(w > 0) || !(h > 0)) return;
    if (pl.enable_hr) {
        const rx = Number(pl.hr_resize_x), ry = Number(pl.hr_resize_y), s = Number(pl.hr_scale);
        if (rx > 0 && ry > 0) { w = rx; h = ry; } else if (s > 0) { w = Math.floor(w * s); h = Math.floor(h * s); }
    }
    const to8 = v => Math.max(8, Math.round(v / 8) * 8);
    args.forEach(u => { if (u && typeof u === 'object' && u.ad_use_inpaint_width_height) { u.ad_inpaint_width = to8(w); u.ad_inpaint_height = to8(h); } });
}
// A pass as the installed ADetailer takes it: a field it doesn't know is left out (it would skip the whole pass), and a
// MediaPipe detector saved under the other ADetailer's name ("mediapipe_face_full.tflite" / "mediapipe_face_full") goes
// under this one's.
function fitAdetailerUnit(unit) {
    let fields = null;
    try { const f = localStorage.getItem('bojroAdHost') === HOST && JSON.parse(localStorage.getItem('bojroAdFields') || 'null'); if (Array.isArray(f) && f.length) fields = new Set(f); } catch (e) { }
    if (fields) {
        const out = Object.keys(unit).filter(k => !fields.has(k) && !k.startsWith('_resolver'));
        out.forEach(k => delete unit[k]);
        if (out.length && typeof dlog === 'function') dlog(`ADetailer: ${out.join(', ')} left out (not taken by this ADetailer)`);
    }
    const have = window.adInstalledModels, m = String(unit.ad_model || '');
    if (Array.isArray(have) && have.length && m.startsWith('mediapipe_') && !have.includes(m)) {
        const other = m.endsWith('.tflite') ? m.slice(0, -7) : m + '.tflite';
        if (have.includes(other)) unit.ad_model = other;
    }
    return unit;
}
// Typed classes as a model with fixed classes names them (deepfashion's short_sleeved_shirt for "short sleeved shirt" or
// "short sleeved shirts"); others, and models with open classes, as typed.
function adModelClassNames(model, typed) {
    const i = model && typeof adModelClassInfo === 'function' ? adModelClassInfo(model) : null;
    if (!i || i.open || !Array.isArray(i.classes) || !i.classes.length) return typed;
    const key = c => String(c || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
    const forms = c => {
        const w = typeof adClassWordFor === 'function' ? adClassWordFor(c) : null, k = key(c);
        return new Set([k, key(adetailerPlural(k)), ...(w ? [key(w.s), key(w.p)] : [])]);
    };
    const all = i.classes.map(c => [c, forms(c)]);
    return typed.map(t => { const k = key(t), hit = all.find(([, f]) => f.has(k)); return hit ? hit[0] : t; });
}
// A pass's MORE SETTINGS options. Classes, checkpoint, sampler / scheduler, steps and CFG for either ADetailer;
// the rest for ADetailer Ultimate only. A blank box means off (or the main setting).
function addAdetailerExtras(unit, mode, n, adPrompt) {
    const g = f => document.getElementById(`${mode}_adetailer_${n}_${f}`);
    const v = f => String(g(f)?.value ?? '').trim(), on = f => !!g(f)?.checked;
    const num = f => { const x = parseFloat(v(f)); return isNaN(x) ? null : x; };
    const ult = window.adetailerKind && adetailerKind() === 'ultimate';
    // The box keeps a trailing ", " for the next class: sent as the classes alone.
    const clsHidden = !!(window.adClassRowsHidden && adClassRowsHidden(mode, n));
    const classes = clsHidden ? '' : adModelClassNames(g('model')?.value, (v('classes') || '').split(',').map(x => x.trim()).filter(Boolean)).join(', ');
    if (classes) {
        if (ult && on('classes_exclude') && (!window.adExcludeUsable || adExcludeUsable(mode, n))) { unit.ad_model_classes_exclude = true; unit.ad_model_classes_excluded = classes; }
        else unit.ad_model_classes = classes;
    }
    const ck = v('ckpt');
    if (ck) { unit.ad_use_checkpoint = true; unit.ad_checkpoint = ck; }
    const sa = v('sampler'), sc = v('scheduler');
    if (sa || sc) { unit.ad_use_sampler = true; unit.ad_sampler = sa || 'Use same sampler'; unit.ad_scheduler = sc || 'Use same scheduler'; }
    const st = num('steps');
    if (st > 0) { unit.ad_use_steps = true; unit.ad_steps = Math.round(st); }
    const cf = num('cfg');
    if (cf > 0) { unit.ad_use_cfg_scale = true; unit.ad_cfg_scale = cf; }
    if (!ult) return unit;
    if (on('classes_seq') && (!window.adSeqUsable || adSeqUsable(mode, n)) && !(window.adClassRowsHidden && adClassRowsHidden(mode, n))) unit.ad_classes_sequential = true;
    // Group by class: a marker the bridge takes off before Ultimate reads the pass (sent only when it can).
    if (on('group_classes') && window.adGroupUsable && adGroupUsable(mode, n) && !(window.adClassRowsHidden && adClassRowsHidden(mode, n))) unit._resolver_group = true;
    const idx = v('indices');
    if (idx) unit.ad_inpaint_indices = idx;
    const ds = num('det_size');
    if (ds > 0) unit.ad_detection_resolution = Math.min(2048, Math.round(ds));
    if (on('bbox_mask')) unit.ad_use_bbox_mask = true;
    const mc = v('masked_content');
    if (mc && mc !== 'original') unit.ad_inpaint_masked_content = mc;
    const rs = num('res_scale');
    if (rs > 0) { unit.ad_use_resolution_scale = true; unit.ad_resolution_scale = Math.min(8, Math.max(0.5, rs)); }
    const dd = num('dyn_denoise');
    if (dd > 0) unit.ad_dynamic_denoise_power = Math.min(8, dd);
    if (on('hires_only')) unit.ad_apply_on_hires_only = true;
    // "Use preferred": the pass checkpoint's own (Checkpoint Manager), worked out now; nothing (Main) without one.
    const usePref = f => { try { return localStorage.getItem(`bojro_use_preferred_module_${mode}_adetailer_${n}_${f}`) === 'true'; } catch (e) { return false; } };
    const prefOf = f => {
        if (!ck || typeof getCheckpointConfig !== 'function') return '';
        const x = (getCheckpointConfig(ck) || {})[f];
        return x && !/^(Automatic|None)$/.test(x) ? x : '';
    };
    // SDXL checkpoints carry their own VAE and text encoders: nothing is sent there.
    const xl = mode === 'xl';
    const vae = xl ? '' : usePref('vae') ? prefOf('vae') : v('vae');
    if (vae) { unit.ad_use_vae = true; unit.ad_vae = vae; }
    const te = xl ? '' : usePref('te') ? prefOf('te') : v('te');
    if (te) { unit.ad_use_text_encoder = true; unit.ad_text_encoder = te; }
    // Clip skip: the pass checkpoint's own (Checkpoint Manager); with none, the main job's applies.
    const cs = ck && typeof getCheckpointConfig === 'function' ? parseInt((getCheckpointConfig(ck) || {}).clipSkip, 10) : 0;
    if (cs >= 1) { unit.ad_use_clip_skip = true; unit.ad_clip_skip = Math.min(12, Math.round(cs)); }
    // ADD: the text goes with the main prompt (its LoRAs already there, so LoRA link adds nothing); moved to
    // ad_prompt_append / ad_negative_prompt_append when sent (payloadForForge, utils.js).
    const add = { prompt: v('prompt_mode') === 'add', neg: v('neg_mode') === 'add' };
    if (add.prompt) unit.ad_prompt = adPrompt;
    if (add.prompt || add.neg) unit._resolver_add = add;
    return unit;
}
function buildAdetailerScriptPayload(mode) {
    // ADetailer hidden for the model in use (Config > Extensions, or the extension off in Forge): nothing sent.
    if (window.ShowFor && !ShowFor.on('adetailer', ShowFor.modelOf(mode))) return {};
    if (window.ForgeSys && ForgeSys.extOff && ForgeSys.extOff('adetailer')) return {};
    // Avoid building lazy pass DOM on first Generate when no pass is saved as enabled.
    if (window.AdLazy && !AdLazy.isBuilt(mode)) {
        let anySaved = false;
        for (let n = 1, last = adPassShown(); n <= last; n++) {
            if (localStorage.getItem(`bojro_${mode}_adetailer_${n}_enable`) === 'true') { anySaved = true; break; }
        }
        if (!anySaved) return {};
    }
    const units = [];
    const outputSize = adetailerOutputSize(mode);
    for (let n = 1, last = adPassShown(); n <= last; n++) {
        const enableEl = document.getElementById(`${mode}_adetailer_${n}_enable`);
        if (!enableEl || !enableEl.checked) continue;

        const model = document.getElementById(`${mode}_adetailer_${n}_model`).value;
        const confidence = numOr(document.getElementById(`${mode}_adetailer_${n}_confidence`).value, 0.3);
        const denoise = numOr(document.getElementById(`${mode}_adetailer_${n}_denoise`).value, 0.4);
        const maskBlur = numOr(document.getElementById(`${mode}_adetailer_${n}_mask_blur`).value, 4, true);
        const padding = numOr(document.getElementById(`${mode}_adetailer_${n}_padding`).value, 32, true);
        // Blank is a deliberate value: ADetailer's signal to use the main prompt/negative. Not trimmed.
        const adPrompt = document.getElementById(`${mode}_adetailer_${n}_prompt`)?.value || '';
        // Only does anything when the pass has its own custom prompt (an empty ad_prompt already reuses the main prompt, LoRAs included). Payload-only: the textarea and its saved value are untouched.
        const loraLinkEl = document.getElementById(`${mode}_adetailer_${n}_lora_link`);
        let finalAdPrompt = adPrompt;
        if (loraLinkEl?.checked && adPrompt.trim()) {
            const linkedTags = extractLinkableLoraTags(mode);
            if (linkedTags.length > 0) finalAdPrompt = `${linkedTags.join(', ')}, ${adPrompt}`;
        }
        const adNegative = document.getElementById(`${mode}_adetailer_${n}_neg`)?.value || '';
        // Empty (the "Unlimited" placeholder state, see normalizeMaxMasksField()) and 0 both mean no limit for ad_mask_k; parseInt(...) || 0 collapses both.
        // The field is ad_mask_k (renamed upstream from ad_mask_k_largest, which ADetailer-Neo rejects as an extra input). ad_mask_filter_method ("Area"/"Confidence") is exposed as an AREA/CONFIDENCE toggle (setAdetailerFilterMethod(), ui.js).
        const maxMasks = parseInt(document.getElementById(`${mode}_adetailer_${n}_max_masks`)?.value) || 0;
        const maskMerge = document.getElementById(`${mode}_adetailer_${n}_mask_merge`)?.value || 'None';
        const filterMethod = document.getElementById(`${mode}_adetailer_${n}_filter_method`)?.value || 'Area';
        // Defaults to true if the checkbox isn't found, never silently switching to whole-picture inpainting.
        const inpaintOnlyMaskedEl = document.getElementById(`${mode}_adetailer_${n}_inpaint_only_masked`);
        const inpaintOnlyMasked = inpaintOnlyMaskedEl ? inpaintOnlyMaskedEl.checked : true;
        // Its ControlNet area hidden (ControlNet not shown for this tab's model, showfor.js): not sent.
        const cnShown = !window.ShowFor || ShowFor.on('controlnet', ShowFor.modelOf(mode));
        const cnModel = (cnShown && document.getElementById(`${mode}_adetailer_${n}_cn_model`)?.value) || 'None';
        const cnModule = document.getElementById(`${mode}_adetailer_${n}_cn_module`)?.value || 'none';
        const cnWeight = parseFloat(document.getElementById(`${mode}_adetailer_${n}_cn_weight`)?.value);
        const cnGuidanceStart = parseFloat(document.getElementById(`${mode}_adetailer_${n}_cn_guidance_start`)?.value);
        const cnGuidanceEnd = parseFloat(document.getElementById(`${mode}_adetailer_${n}_cn_guidance_end`)?.value);

        const unit = {
            "ad_model": model,
            "ad_prompt": finalAdPrompt,
            "ad_negative_prompt": adNegative,
            "ad_confidence": confidence,
            "ad_mask_k": maxMasks,
            "ad_mask_filter_method": filterMethod,
            "ad_mask_merge_invert": maskMerge,
            "ad_mask_blur": maskBlur,
            "ad_denoising_strength": denoise,
            "ad_inpaint_only_masked": inpaintOnlyMasked,
            "ad_inpaint_only_masked_padding": padding
        };
        // With Inpaint Only Masked OFF the whole picture is redrawn at the size ADetailer picks; with the server's "match inpaint bbox size" option on that comes from the detected box, squashing the image. Send the image's own size (ADetailer's separate width/height fields) to keep the aspect ratio. Only sent in this case.
        if (!inpaintOnlyMasked && outputSize) {
            unit["ad_use_inpaint_width_height"] = true;
            unit["ad_inpaint_width"] = outputSize.w;
            unit["ad_inpaint_height"] = outputSize.h;
        }
        // ControlNet fields are sent only when a pass has ControlNet configured: Forge Neo's ADetailer build rejects unknown fields, so they are left out unless the pass's ControlNet model is set.
        if (cnModel !== 'None') {
            unit["ad_controlnet_model"] = cnModel;
            // The preprocessor field (ad_controlnet_module): "none" (the schema default) when unset.
            unit["ad_controlnet_module"] = cnModule;
            // Clamped: ADetailer's schema caps this at 1.0, and an older saved value could exceed it.
            const clampedWeight = isNaN(cnWeight) ? 1.0 : Math.max(0, Math.min(1, cnWeight));
            unit["ad_controlnet_weight"] = clampedWeight;
            // ADetailer-Neo combines guidance start/end into ONE field, a 2-element tuple (ad_controlnet_guidance_start_end); ADetailer Ultimate has two (ad_controlnet_guidance_start / _end). The UI keeps two inputs (as the main ControlNet section).
            const clampedStart = isNaN(cnGuidanceStart) ? 0.0 : Math.max(0, Math.min(1, cnGuidanceStart));
            const clampedEnd = isNaN(cnGuidanceEnd) ? 1.0 : Math.max(0, Math.min(1, cnGuidanceEnd));
            if (window.adetailerKind && adetailerKind() === 'ultimate') { unit["ad_controlnet_guidance_start"] = clampedStart; unit["ad_controlnet_guidance_end"] = clampedEnd; }
            else unit["ad_controlnet_guidance_start_end"] = [clampedStart, clampedEnd];
        }
        addAdetailerExtras(unit, mode, n, adPrompt);
        units.push(fitAdetailerUnit(unit));
    }

    if (units.length === 0) return {};

    return {
        "ADetailer": {
            // ADetailer Ultimate: enable, skip img2img, then one per tab (a pass in the skip slot would leave its default
            // 1st tab to run as well). ADetailer-Neo: enable, then the passes.
            "args": window.adetailerKind && adetailerKind() === 'ultimate' ? [true, false, ...units] : [true, ...units]
        }
    };
}

// Shared by all 7 generation modes. ControlNet's args always contain all 3 units, each with its own "enabled" flag.
// Builds the 7-arg "soft inpainting" script entry (enabled, schedule bias, preservation strength, transition contrast boost, mask influence, difference threshold, difference contrast).
function buildSoftInpaintingScriptPayload(enabled) {
    return {
        "soft inpainting": {
            "args": [
                !!enabled, // Enabled
                1.0, // Schedule Bias
                0.5, // Preservation Strength
                4.0, // Transition Contrast Boost
                0.0, // Mask Influence
                0.5, // Difference Threshold
                2.0 // Difference Contrast
            ]
        }
    };
}

function buildControlNetScriptPayload(mode, sourceImg) {
    // ControlNet hidden for the model in use (Config > Extensions, or the extension off in Forge): nothing sent, even if
    // its switch is still on (e.g. Inpaint / img2img moved to a checkpoint whose model has it hidden).
    if (window.ShowFor && !ShowFor.on('controlnet', ShowFor.modelOf(mode))) return {};
    const cnUnits = [];
    let anyCnEnabled = false;
    // The 5 main tabs have no source image (sourceImg is null), so unit 1's image is remembered as units 2/3's fallback.
    const isMainTabMode = ['xl', 'flux', 'qwen', 'anima', 'krea'].includes(mode);
    let unit0Image = null;
    // Only the units Forge's UI has (cnunits.js); others keep their settings for when it has more.
    for (let u = 0; u < (window.cnUnitCount ? cnUnitCount() : 3); u++) {
        const cnEnableEl = document.getElementById(`${mode}_cn_${u}_enable`);
        const isEnabled = !!(cnEnableEl && cnEnableEl.checked);
        if (isEnabled) anyCnEnabled = true;

        // Per-unit control image, falling back to the mode's source image, or on the 5 main tabs to unit 1's image.
        const dedicatedControlImg = (typeof controlNetImages !== 'undefined' && controlNetImages[mode]) ? controlNetImages[mode][u] : null;
        if (u === 0) unit0Image = dedicatedControlImg;
        const fallbackImg = (isMainTabMode && u > 0) ? unit0Image : sourceImg;
        const rawControlImg = dedicatedControlImg || fallbackImg;

        // Settings the preprocessor doesn't use are left out, so Forge uses its own defaults (see refreshControlNetParams(), network.js).
        const cnModule = document.getElementById(`${mode}_cn_${u}_module`)?.value || "none";
        const cnSpec = controlNetPreprocessorSpec(cnModule);
        const cnNum = (f) => parseFloat(document.getElementById(`${mode}_cn_${u}_${f}`)?.value);
        const cnUnit = {
            "enabled": isEnabled,
            // Forge's native ControlNet extension accepts "image", not "input_image" (a Mikubill alias that was being filtered out).
            "image": rawControlImg ? rawControlImg.split(',')[1] : "",
            "module": cnModule,
            // A model select's "Loading..." placeholder has no value="", so its value is that text; treat it as unset rather than sending it as a model name.
            "model": (() => { const v = document.getElementById(`${mode}_cn_${u}_model`)?.value; return (!v || v === 'Loading...') ? "None" : v; })(),
            // Weight and Guidance End fall back to 1.0 only when unreadable (NaN), not when 0 (the sliders can land on 0.00).
            "weight": (() => { const w = parseFloat(document.getElementById(`${mode}_cn_${u}_weight`)?.value); return isNaN(w) ? 1.0 : w; })(),
            "resize_mode": parseInt(document.getElementById(`${mode}_cn_${u}_resize`)?.value) || 0,
            "guidance_start": parseFloat(document.getElementById(`${mode}_cn_${u}_start`)?.value) || 0.0,
            "guidance_end": (() => { const g = parseFloat(document.getElementById(`${mode}_cn_${u}_end`)?.value); return isNaN(g) ? 1.0 : g; })(),
            // Forge returns the preprocessor visualisation (edge/pose/depth map) only when this is true.
            "save_detected_map": false
        };
        if (!cnSpec.model) delete cnUnit.model;
        if (cnSpec.controlMode) cnUnit.control_mode = parseInt(document.getElementById(`${mode}_cn_${u}_control_mode`)?.value) || 0;
        // Left out, these are -1, which Forge's bound_check_params() replaces with the preprocessor's default.
        if (cnSpec.res) cnUnit.processor_res = parseInt(document.getElementById(`${mode}_cn_${u}_res`)?.value) || 512;
        ['threshold_a', 'threshold_b'].forEach((key, i) => {
            const s = cnSpec.sliders[i];
            if (!s) return;
            const v = cnNum(i === 0 ? 'thresh_a' : 'thresh_b');
            cnUnit[key] = isNaN(v) ? s[3] : v;
        });
        cnUnits.push(cnUnit);
    }

    if (!anyCnEnabled) return {};

    return {
        "controlnet": { "args": cnUnits }
    };
}

// The main tabs have no source image to fall back to, so catch an enabled unit with nothing to send here rather than failing server-side.
function controlNetMissingRequiredImage(cnScripts) {
    if (!cnScripts.controlnet) return false;
    return cnScripts.controlnet.args.some(u => u.enabled && !u.image);
}

// Every job is stamped with the batch-grid options as they were when built: gridMaxEdge > 0 means build a grid on the device, at most this many px on its long edge (batchGridMaxEdge(), utils.js). A queued job keeps its own plan.
function buildJobFromUI() {
    const job = buildJobFromUIRaw();
    if (job) { job.gridMaxEdge = batchGridMaxEdge(); job.server = HOST; }
    if (job && window.MoreSettings) window.MoreSettings.apply(job);
    if (job && typeof applyCheckpointClipSkip === 'function') applyCheckpointClipSkip(job);
    if (job && window.ForgeCouple && !window.ForgeCouple.apply(job)) return null;
    if (job && window.Scene) Scene.mark(job);
    // The prompt as typed (style:: put in later), kept with each image for Reroll (wcreroll.js).
    if (job && job.payload) job.typedPrompt = job.payload.prompt;
    // The styles picked, for MOST USED / RECENTLY USED.
    if (job && window.StyleManager) { const sel = StyleManager.getSelectedStylesForMode(currentTask === 'inp' ? 'inp' : currentMode); if (sel.size) job.styleNames = [...sel]; }
    if (job && window.WcReroll) WcReroll.mark(job);
    if (job && window.PromptHistory) PromptHistory.record(currentTask === 'inp' ? 'inp' : currentMode, job);
    return job;
}

function buildJobFromUIRaw() {
    // FIX 1: Prioritize Inpaint Task Check BEFORE Qwen Mode Check

    let payload = {};
    let overrides = {};
    // CRITICAL: Ensure we use the new calculated profiles
    overrides["forge_inference_memory"] = getVramMapping();
    overrides["forge_unet_storage_dtype"] = getLowBitsForMode(currentTask === 'inp' ? 'inp' : currentMode);
    // do_not_save_grid only stops Forge writing the grid to disk; return_grid controls the API response. Always false: grids are built on the device (batchGridsEnabled(), utils.js).
    overrides["return_grid"] = false;

    // If Inpainting, read from new controls
    if (currentTask === 'inp') {
        const isImg2img = currentInpaintTopMode === 'img2img';
        const model = isImg2img
            ? document.getElementById('img2img_modelSelect').value
            : document.getElementById('inp_modelSelect').value;
        const prompt = document.getElementById('inp_prompt').value;
        if (!model || model.includes('Loading')) {
            // appAlert() returns a truthy Promise, so fire it without awaiting and return the falsy value callers check.
            window.appAlert("Select Model");
            window.__buildJobOwnMessageShown = true;
            return null;
        }

        // Batch Count is sent as n_iter (API batch_size is always 1): real tensor batching breaks Kontext/img2img-conditioned models (shape mismatch against a size-1 reference embedding).
        const uiBatchCount = parseInt(document.getElementById('inp_batch_count').value) || 1;
        payload = {
            "prompt": prompt,
            "negative_prompt": document.getElementById('inp_neg').value,
            "steps": parseInt(document.getElementById('inp_steps').value),
            "cfg_scale": parseFloat(document.getElementById('inp_cfg').value),
            // Resize to editor crop resolution
            "width": editorTargetW,
            "height": editorTargetH,
            "sampler_name": document.getElementById('inp_sampler').value,
            "scheduler": document.getElementById('inp_scheduler').value,
            "batch_size": 1,
            "n_iter": uiBatchCount,
            "save_images": true,
            // Opt out of a grid explicitly in the payload.
            "do_not_save_grid": true
        };
        // Mask blur is only included for genuine masked Inpaint requests.
        if (!isImg2img) {
            payload.mask_blur = numOr(document.getElementById('inp_mask_blur').value, 4, true);
        }

        if (!sourceImageB64) {
            window.appAlert("Image missing!");
            window.__buildJobOwnMessageShown = true;
            return null;
        }

        // init_images must be a list
        payload.init_images = [sourceImageB64.split(',')[1]];
        payload.denoising_strength = parseFloat(document.getElementById('denoisingStrength').value);
        payload.resize_mode = 0;
        if (localStorage.getItem('bojroKeepSourceSeed') === 'true') {
            const sourceSeed = seedFromTextChunks(inpSourceTextChunks);
            if (sourceSeed !== null) payload.seed = parseSeedValue(sourceSeed);
        }

        // img2img sends no mask-related fields (which is what makes it whole-image); the mask/fill/padding/soft-inpaint logic below is Inpaint only.
        if (!isImg2img && maskCanvas) {
            const cleanMask = maskCanvas.toDataURL().split(',')[1];
            payload.mask = cleanMask;
            payload.inpainting_mask_invert = 0;

            // NEW LOGIC: Get the fill mode from UI (Default to 1: Original if error)
            // 0=fill, 1=original, 2=latent noise, 3=latent nothing
            const contentMode = parseInt(document.getElementById('inp_content').value);
            payload.inpainting_fill = isNaN(contentMode) ? 1 : contentMode;

            if (currentInpaintMode === 'mask') {
                // Masked Only Mode
                payload.inpaint_full_res = true;
                // Get padding from UI, default to 32 if parsing fails
                payload.inpaint_full_res_padding = numOr(document.getElementById('inp_padding').value, 32, true);
            } else {
                // Whole Picture Mode
                payload.inpaint_full_res = false;
            }
        }

        // Soft Inpainting only applies to genuine masked Inpaint too
        const useSoftInpaint = !isImg2img && document.getElementById('inp_soft_inpaint').checked;
        payload.alwayson_scripts = buildSoftInpaintingScriptPayload(useSoftInpaint);
        if (useSoftInpaint) {
            // Recommendation: Increase mask blur slightly for soft inpainting
            if (payload.mask_blur < 8) payload.mask_blur = 8;
        }

        // Extras for both Inpaint and img2img, with separately-prefixed fields (the VAE for whole-image edits may differ from masked inpainting).
        const fieldPrefix = isImg2img ? 'img2img' : 'inp';
        let extraModules = [];

        const vaeSel = document.getElementById(`${fieldPrefix}_vae`);
        const teSel = document.getElementById(`${fieldPrefix}_te`);
        const vaeVal = vaeSel ? vaeSel.value : 'Automatic';
        const teVal = teSel ? teSel.value : 'None';
        // Reads _clip/_t5 too, only for Flux detection (the fields are hidden but not cleared otherwise). '' means nothing selected.
        const isFluxCheckpoint = window.LoraManager && window.LoraManager.detectCheckpointArchitecture(model) === 'flux';
        const clipSel = document.getElementById(`${fieldPrefix}_clip`);
        const t5Sel = document.getElementById(`${fieldPrefix}_t5`);
        const clipVal = isFluxCheckpoint && clipSel ? clipSel.value : '';
        const t5Val = isFluxCheckpoint && t5Sel ? t5Sel.value : '';
        extraModules = [vaeVal, teVal, clipVal, t5Val].filter(v => v && v !== 'Automatic' && v !== 'None');

        const adScripts = typeof buildAdetailerScriptPayload === 'function' ? buildAdetailerScriptPayload(fieldPrefix) : {};
        const neverOomScripts = typeof buildNeverOomScriptPayload === 'function' ? buildNeverOomScriptPayload(fieldPrefix) : {};
        const combinedExtraScripts = { ...adScripts, ...neverOomScripts };
        if (Object.keys(combinedExtraScripts).length > 0) {
            payload.alwayson_scripts = { ...(payload.alwayson_scripts || {}), ...combinedExtraScripts };
        }

        // Wrapper around buildControlNetScriptPayload() passing sourceImageB64 as the per-unit fallback image.
        const cnScripts = buildControlNetScriptPayload(fieldPrefix, sourceImageB64);
        if (Object.keys(cnScripts).length > 0) {
            payload.alwayson_scripts = { ...(payload.alwayson_scripts || {}), ...cnScripts };
        }

        // Use Model Override logic for generic Inpaint / img2img
        // AND CRITICALLY: Unload any Flux/SDXL modules that might be lingering
        overrides["sd_model_checkpoint"] = model;
        overrides["forge_additional_modules"] = extraModules; // FORCE CLEAR unless a VAE/TE was explicitly selected
        overrides["sd_vae"] = "Automatic"; // RESET VAE
        // Independent per sub-mode (see saveInpaintColorCorrection(), utils.js).
        const colorCorrectionEl = document.getElementById(`${fieldPrefix}_color_correction`);
        overrides["img2img_color_correction"] = colorCorrectionEl ? colorCorrectionEl.checked : false;

        payload.override_settings = overrides;

        return {
            mode: 'inp',
            inpSubMode: isImg2img ? 'img2img' : 'inpaint',
            modelTitle: model,
            payload: payload,
            desc: `${isImg2img ? 'img2img' : 'Inpaint'}: ${prompt.substring(0,20)}...`
        };
    }

    // --- NEO HOOK: DELEGATE TO NEO IF QWEN MODE ---
    // Moved below currentTask check to prevent hijacking
    if (currentMode === 'qwen' && window.Neo && window.Neo.buildJob) {
        return window.Neo.buildJob();
    }

    // Existing XL / Flux / Anima Logic
    const mode = currentMode;
    let targetModelTitle;
    if (mode === 'xl') targetModelTitle = document.getElementById('xl_modelSelect').value;
    else if (mode === 'anima') targetModelTitle = document.getElementById('anima_modelSelect').value;
    else if (mode === 'krea') targetModelTitle = document.getElementById('krea_modelSelect').value;
    else targetModelTitle = document.getElementById('flux_modelSelect').value;
    if (!targetModelTitle || targetModelTitle.includes("Link first")) return null;

    if (mode === 'xl') {
        overrides["forge_additional_modules"] = [];
        overrides["sd_vae"] = "Automatic";

        const adetailerScripts = buildAdetailerScriptPayload('xl');
        const neverOomScripts = buildNeverOomScriptPayload('xl');
        // txt2img modes have no source image; each unit's image comes from its own upload.
        const cnScripts = buildControlNetScriptPayload('xl', null);
        if (controlNetMissingRequiredImage(cnScripts)) {
            Toast.show({ text: "Load a reference image for ControlNET, or disable it.", duration: 'short' });
            window.__buildJobOwnMessageShown = true;
            return null;
        }
        // "soft inpainting" is an img2img-only extension: sending it on a main tab's outer request is rejected (HTTP 422), so it is not sent on any main tab.
        const xlCombinedScripts = { ...adetailerScripts, ...neverOomScripts, ...cnScripts };

        payload = {
            "prompt": document.getElementById('xl_prompt').value,
            "negative_prompt": document.getElementById('xl_neg').value,
            "steps": parseInt(document.getElementById('xl_steps').value),
            "cfg_scale": parseFloat(document.getElementById('xl_cfg').value),
            "width": parseInt(document.getElementById('xl_width').value),
            "height": parseInt(document.getElementById('xl_height').value),
            "batch_size": parseInt(document.getElementById('xl_batch_size').value) || 1,
            "n_iter": parseInt(document.getElementById('xl_batch_count').value) || 1,
            "sampler_name": document.getElementById('xl_sampler').value,
            "scheduler": document.getElementById('xl_scheduler').value,
            "seed": parseSeedValue(document.getElementById('xl_seed').value),
            "save_images": true,
            // No combined grid for batches (as Inpaint/img2img).
            "do_not_save_grid": true,
            // High Res Fix Injection
            ...(document.getElementById('xl_hr_enable') && document.getElementById('xl_hr_enable').checked ? {
                "enable_hr": true,
                "hr_scale": parseFloat(document.getElementById('xl_hr_scale').value),
                "hr_upscaler": document.getElementById('xl_hr_upscaler').value,
                "hr_second_pass_steps": parseInt(document.getElementById('xl_hr_steps').value),
                "denoising_strength": parseFloat(document.getElementById('xl_hr_denoise').value),
                "hr_cfg": parseFloat(document.getElementById('xl_hr_cfg').value),
                "hr_additional_modules": ["Use same choices"]
            } : {}),
            // ADetailer + Never OOM Injection
            ...(Object.keys(xlCombinedScripts).length > 0 ? { "alwayson_scripts": xlCombinedScripts } : {}),
            // ControlNet's extension reads a top-level resize_mode from the request; only sent when ControlNet is enabled, taken from unit 0 in cnScripts.
            ...(cnScripts.controlnet ? { "resize_mode": cnScripts.controlnet.args[0].resize_mode } : {}),
            "override_settings": overrides
        };
    } else if (mode === 'anima') {
        // Anima needs its own VAE/Text Encoder override (as Flux's VAE/CLIP/T5, with 2 modules).
        const modulesList = [document.getElementById('anima_vae').value, document.getElementById('anima_te').value].filter(v => v && v !== "Automatic" && v !== "None");
        // Always sent, even when empty: the runJob() module sync leaves the server's stored modules equal to each job's, so a mode sending nothing would inherit the previous mode's.
        overrides["forge_additional_modules"] = modulesList;

        overrides["forge_unet_storage_dtype"] = getLowBitsForMode('anima');

        const animaAdetailerScripts = buildAdetailerScriptPayload('anima');
        const animaNeverOomScripts = buildNeverOomScriptPayload('anima');
        const animaCnScripts = buildControlNetScriptPayload('anima', null);
        if (controlNetMissingRequiredImage(animaCnScripts)) {
            Toast.show({ text: "Load a reference image for ControlNET, or disable it.", duration: 'short' });
            window.__buildJobOwnMessageShown = true;
            return null;
        }
        const animaCombinedScripts = { ...animaAdetailerScripts, ...animaNeverOomScripts, ...animaCnScripts };

        payload = {
            "prompt": document.getElementById('anima_prompt').value,
            "negative_prompt": document.getElementById('anima_neg').value,
            "steps": parseInt(document.getElementById('anima_steps').value),
            "cfg_scale": parseFloat(document.getElementById('anima_cfg').value),
            "width": parseInt(document.getElementById('anima_width').value),
            "height": parseInt(document.getElementById('anima_height').value),
            "batch_size": parseInt(document.getElementById('anima_batch_size').value) || 1,
            "n_iter": parseInt(document.getElementById('anima_batch_count').value) || 1,
            "sampler_name": document.getElementById('anima_sampler').value,
            "scheduler": document.getElementById('anima_scheduler').value,
            "seed": parseSeedValue(document.getElementById('anima_seed').value),
            "save_images": true,
            // No combined grid for batches (as Inpaint/img2img).
            "do_not_save_grid": true,
            // High Res Fix Injection
            ...(document.getElementById('anima_hr_enable') && document.getElementById('anima_hr_enable').checked ? {
                "enable_hr": true,
                "hr_scale": parseFloat(document.getElementById('anima_hr_scale').value),
                "hr_upscaler": document.getElementById('anima_hr_upscaler').value,
                "hr_second_pass_steps": parseInt(document.getElementById('anima_hr_steps').value),
                "denoising_strength": parseFloat(document.getElementById('anima_hr_denoise').value),
                "hr_cfg": parseFloat(document.getElementById('anima_hr_cfg').value),
                "hr_additional_modules": ["Use same choices"]
            } : {}),
            // ADetailer + Never OOM Injection
            ...(Object.keys(animaCombinedScripts).length > 0 ? { "alwayson_scripts": animaCombinedScripts } : {}),
            ...(animaCnScripts.controlnet ? { "resize_mode": animaCnScripts.controlnet.args[0].resize_mode } : {}),
            "override_settings": overrides
        };
    } else if (mode === 'krea') {
        // Krea 2: 12B DiT, flow-matching, Qwen3-VL text encoder + Qwen-Image VAE
        const modulesList = [document.getElementById('krea_vae').value, document.getElementById('krea_te').value].filter(v => v && v !== "Automatic" && v !== "None");
        // Always sent, even when empty (see the Anima module list above).
        overrides["forge_additional_modules"] = modulesList;

        overrides["forge_unet_storage_dtype"] = getLowBitsForMode('krea');

        const kreaAdetailerScripts = buildAdetailerScriptPayload('krea');
        const kreaNeverOomScripts = buildNeverOomScriptPayload('krea');
        const kreaCnScripts = buildControlNetScriptPayload('krea', null);
        if (controlNetMissingRequiredImage(kreaCnScripts)) {
            Toast.show({ text: "Load a reference image for ControlNET, or disable it.", duration: 'short' });
            window.__buildJobOwnMessageShown = true;
            return null;
        }
        const kreaCombinedScripts = { ...kreaAdetailerScripts, ...kreaNeverOomScripts, ...kreaCnScripts };

        payload = {
            "prompt": document.getElementById('krea_prompt').value,
            "negative_prompt": document.getElementById('krea_neg').value,
            "steps": parseInt(document.getElementById('krea_steps').value),
            "cfg_scale": parseFloat(document.getElementById('krea_cfg').value),
            "width": parseInt(document.getElementById('krea_width').value),
            "height": parseInt(document.getElementById('krea_height').value),
            "batch_size": parseInt(document.getElementById('krea_batch_size').value) || 1,
            "n_iter": parseInt(document.getElementById('krea_batch_count').value) || 1,
            "sampler_name": document.getElementById('krea_sampler').value,
            "scheduler": document.getElementById('krea_scheduler').value,
            "seed": parseSeedValue(document.getElementById('krea_seed').value),
            "save_images": true,
            // No combined grid for batches (as Inpaint/img2img).
            "do_not_save_grid": true,
            ...(document.getElementById('krea_hr_enable') && document.getElementById('krea_hr_enable').checked ? {
                "enable_hr": true,
                "hr_scale": parseFloat(document.getElementById('krea_hr_scale').value),
                "hr_upscaler": document.getElementById('krea_hr_upscaler').value,
                "hr_second_pass_steps": parseInt(document.getElementById('krea_hr_steps').value),
                "denoising_strength": parseFloat(document.getElementById('krea_hr_denoise').value),
                "hr_cfg": parseFloat(document.getElementById('krea_hr_cfg').value),
                "hr_additional_modules": ["Use same choices"]
            } : {}),
            // ADetailer Injection
            ...(Object.keys(kreaCombinedScripts).length > 0 ? { "alwayson_scripts": kreaCombinedScripts } : {}),
            ...(kreaCnScripts.controlnet ? { "resize_mode": kreaCnScripts.controlnet.args[0].resize_mode } : {}),
            "override_settings": overrides
        };
    } else {
        const modulesList = [document.getElementById('flux_vae').value, document.getElementById('flux_clip').value, document.getElementById('flux_t5').value].filter(v => v && v !== "Automatic");
        // Always sent, even when empty (see the Anima module list above).
        overrides["forge_additional_modules"] = modulesList;
        
        overrides["forge_unet_storage_dtype"] = getLowBitsForMode('flux');
        
        const distCfg = parseFloat(document.getElementById('flux_distilled').value);

        // --- NEW FLUX CACHE (FBC) LOGIC START ---
        let scriptsPayload = {};
        const useCache = document.getElementById('flux_cache_enable').checked;
        
        if (useCache) {
            scriptsPayload["First Block Cache / TeaCache"] = {
                "args": [
                    true,                                           // Enabled
                    "First Block Cache",                            // Method
                    parseFloat(document.getElementById('flux_cache_threshold').value), // Threshold
                    parseInt(document.getElementById('flux_cache_start').value),       // Uncached start
                    parseInt(document.getElementById('flux_cache_max').value),         // Max consecutive
                    document.getElementById('flux_cache_last').checked                 // Skip last step? (Checked = True)
                ]
            };
        }
        // --- NEW FLUX CACHE (FBC) LOGIC END ---

        const fluxAdetailerScripts = buildAdetailerScriptPayload('flux');
        Object.assign(scriptsPayload, fluxAdetailerScripts);
        Object.assign(scriptsPayload, buildNeverOomScriptPayload('flux'));
        const fluxCnScripts = buildControlNetScriptPayload('flux', null);
        if (controlNetMissingRequiredImage(fluxCnScripts)) {
            Toast.show({ text: "Load a reference image for ControlNET, or disable it.", duration: 'short' });
            window.__buildJobOwnMessageShown = true;
            return null;
        }
        Object.assign(scriptsPayload, fluxCnScripts);

        payload = {
            "prompt": document.getElementById('flux_prompt').value,
            "negative_prompt": "",
            "steps": parseInt(document.getElementById('flux_steps').value),
            "cfg_scale": parseFloat(document.getElementById('flux_cfg').value),
            "distilled_cfg_scale": isNaN(distCfg) ? 3.5 : distCfg,
            "width": parseInt(document.getElementById('flux_width').value),
            "height": parseInt(document.getElementById('flux_height').value),
            "batch_size": parseInt(document.getElementById('flux_batch_size').value) || 1,
            "n_iter": parseInt(document.getElementById('flux_batch_count').value) || 1,
            "sampler_name": document.getElementById('flux_sampler').value,
            "scheduler": document.getElementById('flux_scheduler').value,
            "seed": parseSeedValue(document.getElementById('flux_seed').value),
            "save_images": true,
            // No combined grid for batches (as Inpaint/img2img).
            "do_not_save_grid": true,
            "alwayson_scripts": scriptsPayload,
            ...(fluxCnScripts.controlnet ? { "resize_mode": fluxCnScripts.controlnet.args[0].resize_mode } : {}),
            // High Res Fix Injection
            ...(document.getElementById('flux_hr_enable') && document.getElementById('flux_hr_enable').checked ? {
                "enable_hr": true,
                "hr_scale": parseFloat(document.getElementById('flux_hr_scale').value),
                "hr_upscaler": document.getElementById('flux_hr_upscaler').value,
                "hr_second_pass_steps": parseInt(document.getElementById('flux_hr_steps').value),
                "denoising_strength": parseFloat(document.getElementById('flux_hr_denoise').value),
                "hr_cfg": parseFloat(document.getElementById('flux_hr_cfg').value),
                "hr_additional_modules": ["Use same choices"]
            } : {}),
            "override_settings": overrides
        };
    }
    return {
        mode: mode,
        modelTitle: targetModelTitle,
        payload: payload,
        desc: `${payload.prompt.substring(0, 30)}...`
    };
}

// -----------------------------------------------------------
// QUEUE MANAGEMENT
// -----------------------------------------------------------

// Stops the background service and its progress notification.
async function stopProgressService(owner = 'forge') {
    progressReports.delete(owner);
    if (progressReports.size) {
        if (progressOwner !== owner) return;
        progressOwner = progressReports.keys().next().value;
        return refreshProgressService(true);
    }
    progressOwner = null;
    clearTimeout(pendingProgress);
    pendingProgress = null;
    try { await progressService()?.stop(); } catch (e) { }
}
// A freshly loaded page has no job, so clear any progress notification left by a page Android killed mid-job.
stopProgressService();

// Notification taps open where the last job's results (completion) or progress are, without animation.
let lastJobTarget = null;
function scrollToForTap(el, how) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const dock = document.querySelector('.glass-dock')?.getBoundingClientRect().top ?? window.innerHeight;
    // 'centre' centres the element above the dock; otherwise its top sits just above the dock.
    const y = how === 'centre' ? r.top + r.height / 2 - dock / 2 : r.top - dock + 8;
    window.scrollTo({ top: Math.max(0, window.scrollY + y), behavior: 'instant' });
}
function openJobTarget(kind, completedTab) {
    const comfy = kind === 'complete' ? completedTab === 'comfy' : progressOwner === 'comfy';
    const t = comfy ? {tab:'comfy'} : lastJobTarget;
    if (!t) return;
    const fs = document.getElementById('fullScreenModal');
    if (fs && !fs.classList.contains('hidden') && typeof window.closeFsModal === 'function') window.closeFsModal();
    window.switchTab(t.tab);
    if (t.tab === 'que') return;
    if (t.tab === 'comfy') {
        requestAnimationFrame(() => scrollToForTap(document.getElementById(kind === 'complete' ? 'comfyGalleryContainer' : 'comfy-result-area'), 'centre'));
        return;
    }
    if (t.tab === 'gen' && t.mode && typeof setMode === 'function') setMode(t.mode);
    if (t.tab === 'inp' && t.sub && typeof setInpaintTopMode === 'function') setInpaintTopMode(t.sub);
    const inp = t.tab === 'inp';
    requestAnimationFrame(() => {
        if (kind === 'complete') {
            // The newest image (a batch's last; not its grid) opens in the viewer, centred under it for when it closes.
            const img = document.querySelector(`#${inp ? 'inpGallery' : 'gallery'} .gen-result:not([data-grid])`);
            scrollToForTap(img, 'centre');
            if (img) img.click();
            return;
        }
        const preview = document.getElementById(inp ? 'inpLivePreviewImg' : 'livePreviewImg');
        if (preview && !preview.classList.contains('hidden')) scrollToForTap(preview, 'centre');
        // No preview: the rows above the results strip sit just above the dock, as when there are no images.
        else scrollToForTap(document.getElementById(inp ? 'inpGallery' : 'gallery'), 'above-dock');
    });
}
window.Capacitor?.Plugins?.ResolverDevice?.addListener?.('notificationTap', () => openJobTarget('progress'));
if (LocalNotifications && LocalNotifications.addListener) {
    LocalNotifications.addListener('localNotificationActionPerformed', a => {
        if (a?.notification?.id === 2002) openJobTarget('complete', a.notification.extra?.tab);
    });
}

// Cancels the current server-side generation; shared by the ABORT button and the batch queue's ABORT.
function sendInterrupt(host = forgeRun?.host ?? HOST) {
    if (host !== HOST) return Promise.resolve();
    return timedFetch(`${HOST}/sdapi/v1/interrupt`, { method: 'POST', headers: getHeaders() }, 8000)
        .catch(e => console.error("Interrupt failed:", e));
}

// Waits for the partial result while the server finishes or the reply downloads.
async function dropJobWhenIdle(job) {
    const host = forgeRun?.host ?? HOST;
    let idleMs = 0, busyMs = 0;
    while (activeJobs.has(job) && !job.signal.aborted) {
        await new Promise(r => BgTimer.set(r, 500));
        // Waits up to a minute for a busy server; a downloading reply always.
        // A pending native reply may still be downloading.
        if (job.responseStarted || ((job.serverBusy || job.replyPending) && (busyMs += 500) < 60000)) { idleMs = 0; continue; }
        idleMs += 500;
        if (idleMs >= ABORT_GRACE_MS) {
            if (!activeJobs.has(job)) return;
            job.abort();
            sendInterrupt(host);
        }
    }
}

// SKIP: shown while the running job has more images to come ({ job, iter, total }, runJob()). The skipped image is
// left out of the results.
let skipState = null;
function paintSkip() {
    const show = !!(skipState && skipState.total > 1 && skipState.iter < skipState.total);
    ['skipGenBtn', 'skipInpGenBtn', 'skipQueueBtn'].forEach(id => document.getElementById(id)?.classList.toggle('hidden', !show));
}
window.skipCurrentImage = async function() {
    if (!skipState || skipState.iter >= skipState.total) return;
    skipState.job.skippedIters.add(skipState.split ? 1 : skipState.iter);
    if (!onForgeHost()) return;
    skipState.job.skipAdvance = skipState.split ? 1 : skipState.iter;
    dlog(`SKIP pressed (image ${skipState.iter} of ${skipState.total})`);
    if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'Skipped', duration: 'short' });
    try { await fetch(`${HOST}/sdapi/v1/skip`, { method: 'POST', headers: getHeaders() }); } catch (e) {}
};

let lastAbortToastAt = 0;
window.interruptGeneration = async function() {
    dlog(`ABORT pressed (${activeJobs.size} job(s) running)`);
    // A Generate's images still to come (one request each) aren't sent.
    if (isSingleJobRunning) isAborting = true;
    activeJobs.forEach(job => {
        if (job.dropAtOnce || job.abortRequested || !job.requestSent || !job.serverSawJob) {
            // Upscale, second press, still settling, or not on the server yet: drop now.
            job.abort();
            activeJobs.delete(job);
            // In case it arrives late, interrupt again unless a new job has started.
            if (job.requestSent) {
                const run = forgeRun;
                setTimeout(() => { if (!activeJobs.size && (!forgeRun || forgeRun === run)) sendInterrupt(run?.host); }, 3000);
            }
        } else {
            job.abortRequested = true;
            dropJobWhenIdle(job);
        }
    });
    // Once: a second press (dropping the job) doesn't repeat it.
    if (typeof Toast !== 'undefined' && Toast && Date.now() - lastAbortToastAt > 3000) Toast.show({ text: 'Aborted', duration: 'short' });
    lastAbortToastAt = Date.now();
    await sendInterrupt();
    // Nothing running here (Forge's own job was stopped): ABORT goes back to disabled.
    if (!activeJobs.size && !isQueueRunning && !isSingleJobRunning) ['abortGenBtn', 'abortInpGenBtn', 'abortQueueBtn'].forEach(id => setAbortButtonState(id, false));
}

// Enables or greys out an ABORT button depending on whether something is running.
function setAbortButtonState(btnId, isRunning) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.disabled = !isRunning;
    btn.classList.toggle('running', isRunning);
}

// Items always go into QUEUE first, never straight into ACTIVE, so more can be added while a batch runs. Completed jobs keep only prompt/negative/mode: base64 images would exceed localStorage's quota.
function stripLargePayloadFields(payload) {
    if (!payload) return payload;
    const stripped = { ...payload };
    delete stripped.init_images;
    delete stripped.mask;
    if (stripped.alwayson_scripts?.controlnet?.args?.[0]?.image) {
        stripped.alwayson_scripts = {
            ...stripped.alwayson_scripts,
            controlnet: {
                ...stripped.alwayson_scripts.controlnet,
                args: [{ ...stripped.alwayson_scripts.controlnet.args[0], image: undefined }]
            }
        };
    }
    return stripped;
}

// Parses a seed field, defaulting to -1 (random) for empty or non-numeric input (0 is a valid seed).
function parseSeedValue(raw) {
    if (raw === null || raw === undefined) return -1;
    const trimmed = String(raw).trim();
    if (trimmed === '') return -1;
    const parsed = parseInt(trimmed, 10);
    return isNaN(parsed) ? -1 : parsed;
}


// Catches any LoRA change, now that unloadModel() fires from only a couple of triggers (it was narrowed to removals to limit a rare Forge/CUDA crash).
function loraSetChanged(previous, current) {
    if (previous.size !== current.size) return true;
    for (const tag of previous) if (!current.has(tag)) return true;
    return false;
}

const MAX_COMPLETED_HISTORY = 50;

window.addToQueue = function() {
    let job;
    // The same pre-build tidy-up as Generate (duplicate tags, closing comma), so a queued job carries the same prompt.
    if (typeof dedupePromptTagsForMode === 'function') dedupePromptTagsForMode(currentMode);
    window.__buildJobOwnMessageShown = false;
    try {
        job = buildJobFromUI();
    } catch (e) {
        console.error(e);
        window.appAlert("Couldn't add to queue: " + e.message);
        return;
    }
    if (!job) {
        if (!window.__buildJobOwnMessageShown) window.appAlert("Please select a model first.");
        window.__buildJobOwnMessageShown = false;
        return;
    }
    job.id = Date.now().toString();
    job.timestamp = new Date().toLocaleString();

    // All combinations with more than a run makes: all of them as jobs, or just this one (wildcards.js).
    const pushJobs = async () => {
        const ask = await Wildcards.comboAsk(job, true);
        if (!ask) return false;
        const jobs = ask === 'now' ? [job] : Wildcards.comboJobsOf(job, ask);
        queueState.next.push(...jobs);
        if (jobs.length > 1 && typeof Toast !== 'undefined') Toast.show({ text: `Queued ${jobs.length} jobs`, duration: 'short' });
        return true;
    };
    const added = () => {
        saveQueueState();
        renderQueueAll();
        const badge = document.getElementById('queueBadge');
        badge.style.transform = "scale(1.5)";
        setTimeout(() => badge.style.transform = "scale(1)", 200);
    };
    if (job.combos && window.Wildcards && Wildcards.comboAsk) { pushJobs().then(ok => { if (ok) added(); }); return; }
    queueState.next.push(job);
    added();
}

// Escapes text before interpolating it into innerHTML: job.desc is a raw prompt slice that contains literal <lora:...> tags.
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// Also escapes both quote characters, so it is safe inside quoted attributes and inline handler strings; used wherever a value isn't known to be plain text (workflow data, server names, imported files).
function escapeHtmlAttr(text) {
    return escapeHtml(text).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
}

// Escaped name with each short outermost (...) / [...] in a .name-group, so it wraps whole.
function nameHtmlKeepBrackets(text) {
    const s = String(text == null ? '' : text);
    let out = '', depth = 0, start = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '(' || c === '[') {
            if (depth++ === 0) { out += escapeHtmlAttr(s.slice(start, i)); start = i; }
        } else if ((c === ')' || c === ']') && depth > 0 && --depth === 0) {
            const part = escapeHtmlAttr(s.slice(start, i + 1));
            out += i + 1 - start <= 20 ? `<span class="name-group">${part}</span>` : part;
            start = i + 1;
        }
    }
    return out + escapeHtmlAttr(s.slice(start));
}
// A LoRA list name as [name, [lines under it]]: a trailing "(...)" (and any " - ..." after it), or else what follows
// the first " - ", goes on lines under the name, in the order written; further " - "s there show as " • ".
function splitLoraName(text) {
    const s = String(text == null ? '' : text).trim();
    const dots = t => t.trim().replace(/\s+-\s+/g, ' • ');
    let m = /^(.*\S)\s*\(([^()]*)\)\s*(?:-\s*(.+))?$/.exec(s);
    if (m && m[2].trim()) {
        // "Name - Outfit (Series)": the outfit, then the series.
        const h = /^(.*?\S)\s+-\s+(.+)$/.exec(m[1]);
        return h ? [h[1], [dots(h[2]), m[2].trim()].concat(m[3] ? [dots(m[3])] : [])]
            : [m[1], [m[2].trim()].concat(m[3] ? [dots(m[3])] : [])];
    }
    m = /^(.*?\S)\s+-\s+(.+)$/.exec(s);
    return m ? [m[1], [dots(m[2])]] : [s, []];
}
// A LoRA or variant name as the list's orange active name: what follows a " - " and any "(...)" dropped ("Artist (AAA)"
// and "Artist - 2d" are "Artist"); a name that is nothing else is kept as it is.
function loraActiveName(text) {
    const s = String(text == null ? '' : text).trim();
    const m = /^(.*?\S)\s*(?:\s-\s*|-\s)(.*)$/.exec(s);
    const out = (m ? m[1] : s).replace(/\s*\\?\([^()]*\\?\)/g, '').replace(/\s{2,}/g, ' ').trim();
    return out || s;
}
// A LoRA list row's name (lora-item-name): the name, and the lines under it (joined on one if there's no room,
// LoraManager.fitNameLines()).
function loraNameHtml(text) {
    const [name, lines] = splitLoraName(text);
    return nameHtmlKeepBrackets(name) + lines.map(l => `<span class="lora-item-sub">${escapeHtmlAttr(l)}</span>`).join('');
}

window.renderQueueAll = function() {
    Recovery.show();
    renderList('ongoing', queueState.ongoing);
    renderList('next', queueState.next);
    renderList('completed', queueState.completed);
    updateQueueBadge();
}

// The Queue tab's cards (queueui.js).
window.renderList = function(type, listData) {
    if (window.QueueUI) QueueUI.renderList(type, listData);
}

// Android 13+ shows its own "Copied to clipboard" toast, so the app's toast is suppressed there (detected via navigator.userAgent).
window.androidShowsOwnClipboardToast = function() {
    const match = navigator.userAgent.match(/Android\s+(\d+)/);
    return !!match && parseInt(match[1], 10) >= 13;
}

window.copyPromptViewField = async function(fieldId) {
    const el = document.getElementById(fieldId);
    if (!el) return;
    const text = el.value;

    let copiedViaModernApi = false;
    try {
        // Awaited: writeText() rejects asynchronously, so a bare try/catch would never reach the execCommand() fallback.
        await navigator.clipboard.writeText(text);
        copiedViaModernApi = true;
    } catch (e) {
        el.select();
        el.setSelectionRange(0, 99999);
        document.execCommand('copy');
    }

    // Clears the visible selection highlight either way.
    el.blur();
    if (window.getSelection) window.getSelection().removeAllRanges();

    if (typeof Toast !== 'undefined' && Toast) {
        const systemAlreadyShowsOne = copiedViaModernApi && window.androidShowsOwnClipboardToast();
        if (!systemAlreadyShowsOne) Toast.show({ text: 'Copied', duration: 'short' });
    }
}

window.removeJob = function(type, index) {
    // ongoing[0] is what processQueue()'s loop is awaiting, so removing it would crash or mark the wrong job complete. Use ABORT for what's running; removal is only for waiting items.
    if (type === 'ongoing' && index === 0 && isQueueRunning) {
        if (Toast) Toast.show({ text: 'Use ABORT to stop the current generation', duration: 'short' });
        return;
    }
    queueState[type].splice(index, 1);
    saveQueueState();
    renderQueueAll();
}

window.clearQueueSection = function(type) {
    if (type === 'ongoing' && isQueueRunning) return;
    queueState[type] = [];
    saveQueueState();
    renderQueueAll();
}

// Which kind of job is running: 'gen' (the main tabs), 'inp' (Inpaint / img2img), 'up' (Upscale), 'queue' (START BATCH).
let singleJobGroup = null;
let isUpscaleRunning = false;
// Buttons a running job is showing its progress on (runJob()).
const runJobButtons = new Set();
// START BATCH sits beside CLEAR at its label's width, which it keeps while reading BUSY.
function naturalButtonWidth(b) {
    const c = b.cloneNode(true);
    c.removeAttribute('id');
    c.style.cssText += ';position:absolute;visibility:hidden;left:-9999px;top:0;width:auto';
    document.body.appendChild(c);
    const w = c.getBoundingClientRect().width;
    c.remove();
    return w;
}
// Other buttons that would start a job dim and read BUSY while one runs.
// A button a running job is using for its own progress is left to it.
function refreshBusyButtons() {
    const running = new Set();
    if (isQueueRunning) running.add('queue');
    if (isSingleJobRunning && singleJobGroup) running.add(singleJobGroup);
    if (isUpscaleRunning) running.add('up');
    const busyFor = {
        genBtn: running.has('inp') || running.has('up'),
        inpGenBtn: running.has('gen') || running.has('up') || running.has('queue'),
        upscaleBtn: running.has('gen') || running.has('inp') || running.has('queue'),
        startQueueBtn: running.has('gen') || running.has('inp') || running.has('up'),
    };
    Object.entries(busyFor).forEach(([id, busy]) => {
        const b = document.getElementById(id);
        if (!b) return;
        if (runJobButtons.has(id)) busy = false;
        // textContent: innerText is "" while the app is hidden behind a viewer.
        if (busy && !b.classList.contains('gen-busy')) {
            b.dataset.busyLabel = b.textContent;
            if (id === 'startQueueBtn') b.style.minWidth = naturalButtonWidth(b) + 'px';
            b.classList.add('gen-busy');
            b.disabled = true;
            b.textContent = 'BUSY';
        } else if (!busy && b.classList.contains('gen-busy')) {
            b.classList.remove('gen-busy');
            b.style.minWidth = '';
            b.disabled = false;
            // Put back unless something relabelled it meanwhile.
            if (b.textContent === 'BUSY') b.textContent = b.dataset.busyLabel || 'GENERATE';
        }
    });
    paintGenOffline();
}
window.refreshBusyButtons = refreshBusyButtons;

// Generate can't be tapped while Resolver isn't connected to Forge (greyed, not disabled, so code reading .disabled as
// "a job is running" isn't misled). Called from refreshBusyButtons() and connect().
function paintGenOffline() {
    ['genBtn', 'inpGenBtn'].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.classList.toggle('gen-offline', !isEngineConnected && !runJobButtons.has(id));
    });
}
window.paintGenOffline = paintGenOffline;
document.addEventListener('DOMContentLoaded', paintGenOffline);

// True while a generation, queue or upscale is running (Forge would hold a second request until it finished).
function jobAlreadyRunning() {
    if (!isQueueRunning && !isSingleJobRunning && !isUpscaleRunning && !activeJobs.size) return false;
    if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'A job is already running', duration: 'short' });
    return true;
}

// Forge runs one job at a time, so one it's still running would hold a new one back: says so and enables ABORT to stop it.
// An unreachable server counts as free (the job's own errors cover that).
async function forgeBusyWithOtherJob() {
    // Free now: an earlier "busy" toast no longer applies.
    const free = () => {
        if (typeof Toast !== 'undefined' && Toast && Toast.dismiss) Toast.dismiss('Forge is busy with another job');
        return false;
    };
    try {
        const { data } = await timedFetch(`${HOST}/sdapi/v1/progress?skip_current_image=true`, { headers: getHeaders() }, 3000, null, true);
        if (!data || !data.state || !data.state.job) return free();
    } catch (e) {
        return free();
    }
    ['abortGenBtn', 'abortInpGenBtn', 'abortQueueBtn'].forEach(id => setAbortButtonState(id, true));
    if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'Forge is busy with another job', duration: 'long' });
    return true;
}

// Images a job adds to the gallery: its batch, plus the batch grid when one is made.
function jobGalleryImageCount(job) {
    const n = ((job.payload && job.payload.n_iter) || 1) * ((job.payload && job.payload.batch_size) || 1);
    return n + (job.gridMaxEdge > 0 && n > 1 ? 1 : 0);
}

// The queue job whose first image becomes its card's thumbnail.
let queueThumbJob = null;
window.processQueue = async function() {
    await queueReady;
    if (jobAlreadyRunning() || await forgeBusyWithOtherJob()) return;
    if (!onForgeHost()) return window.appAlert('Forge connection changed. Start again on the selected server.');
    if (queueState.ongoing.length) return window.appAlert('Review the paused batch first. Restore it or skip the interrupted job.');
    if (queueState.next.some(job => job.server && job.server !== HOST))
        return window.appAlert('Some jobs belong to a different Forge server. Switch back or remove them before starting.');
    if (queueState.next.length === 0) {
        await window.appAlert("Queue empty!");
        return;
    }

    // Auto-Delete Warning for the whole queue's images, before the first job. With it off, only a batch that itself
    // exceeds the cache limit is warned about (a normal batch against a full gallery just prunes the oldest).
    const totalImagesThisBatch = queueState.next.reduce((acc, job) => acc + jobGalleryImageCount(job), 0);
    const cacheLimit = typeof getGalleryCacheLimit === 'function' ? getGalleryCacheLimit() : 30;
    const overflowCount = totalImagesThisBatch - cacheLimit;
    const autoDelete = await window.confirmAutoDelete(totalImagesThisBatch);
    if (autoDelete === false) return;
    if (autoDelete === null && overflowCount > 0) {
        const proceed = await window.appConfirm(
            `This batch will generate ${totalImagesThisBatch} images, the first ${overflowCount} will be deleted before the batch finishes as your Gallery Cache Limit is ${cacheLimit}.\n\nContinue anyway?`,
            { title: 'Gallery Cache Limit', okText: 'CONTINUE' }
        );
        if (!proceed) return;
    }

    if (!onForgeHost()) return window.appAlert('Forge connection changed. Start again on the selected server.');
    // Move everything waiting in QUEUE into ACTIVE; items added later wait for the next START BATCH.
    if (queueState.next.some(job => job.server && job.server !== HOST)) return window.appAlert('Queue server changed. Check the queue before starting.');
    queueState.ongoing.push(...queueState.next);
    queueState.next = [];
    if (!await saveQueueState() || !onForgeHost()) {
        queueState.next.unshift(...queueState.ongoing);
        queueState.ongoing = [];
        renderQueueAll();
        saveQueueState();
        return;
    }
    isQueueRunning = true;
    renderQueueAll();
    refreshBusyButtons();
    lastJobTarget = { tab: 'que' };
    if (window.JobAbort) JobAbort.started();
    let connectionLost = false;
    isAborting = false;
    let usage = window.DataUsage ? DataUsage.begin('gen', 'QUEUE') : null;
    let usageStatus = 'ok';

    // --- 1. START PROTECTION ---
    if (typeof window.activateKeepAlive === 'function') window.activateKeepAlive();

    // Declared before the try block so finally can always reach them.
    const btn = document.getElementById('startQueueBtn');
    const oldText = btn ? btn.innerText : '';

    try {
        // --- 2. Calculate Steps ---
        totalBatchSteps = queueState.ongoing.reduce((acc, job) => {
            let perImage = job.payload.steps || 0;
            if (job.payload.enable_hr) {
                perImage += (job.payload.hr_second_pass_steps || 0);
            }
            return acc + ((job.payload.n_iter || 1) * perImage);
        }, 0);

        currentBatchProgress = 0;
        queueADetailerGrowthCarried = 0;

        // --- 3. UI Setup ---
        document.getElementById('queueProgressBox').classList.remove('hidden');
        // Reset the queue's progress text so it doesn't show the previous run's last value (e.g. "Step 220 / 220") until the first poll.
        document.getElementById('queueProgressText').innerText = `0 / ${totalBatchSteps} Steps`;
        btn.innerText = "RUNNING...";
        btn.disabled = true;
        setAbortButtonState('abortQueueBtn', true);

        queueJobsDone = 0;
        updateBatchNotification("Starting queue", true, `0 / ${totalBatchSteps}`);

        // --- 4. The Loop (Only ONE loop) ---
        dlog(`queue start: ${queueState.ongoing.length} jobs, ${totalBatchSteps} steps`);
        runDiag('queue start');
        while (queueState.ongoing.length > 0) {
            const job = queueState.ongoing[0];
            // Its card's progress line and thumbnail (queueui.js).
            if (window.QueueUI) QueueUI.jobStart();
            queueThumbJob = job;
            renderList('ongoing', queueState.ongoing);
            ListSort.recordJob(job);
            try {
                dlog(`queue job start (${queueState.ongoing.length} left)`);
                // style::NAME first too, so a style's own wildcards are picked (runJob() fills in ones a wildcard picks).
                if (window.StyleManager && StyleManager.expandTokens) StyleManager.expandTokens(job.payload);
                if (window.RandomTokens) { await RandomTokens.ready(job); RandomTokens.rollSeed(job); }
                await runGenerationParts(job, true, null);
                // All combinations off once its batch is done.
                if (!isAborting && job.combos && (!job.comboPart || job.comboPart[0] === job.comboPart[1]) && window.MoreSettings && MoreSettings.combosOff) MoreSettings.combosOff(job.mode);

                // If aborted while this job ran, don't record it as completed (abortQueue() already cleared the array).
                if (isAborting) { usageStatus = 'aborted'; break; }

                const finishedJob = queueState.ongoing.shift();
                if (!finishedJob) break;
                queueJobsDone++;
                finishedJob.finishedAt = new Date().toLocaleString();
                finishedJob.payload = stripLargePayloadFields(finishedJob.payload);
                queueState.completed.push(finishedJob);
                if (queueState.completed.length > MAX_COMPLETED_HISTORY) {
                    queueState.completed.splice(0, queueState.completed.length - MAX_COMPLETED_HISTORY);
                }
                const saved = await saveQueueState();
                renderQueueAll();
                if (!saved) { usageStatus = 'failed'; break; }
            } catch (e) {
                if (isAborting || e.name === 'AbortError') {
                    // ABORT from the queue, or from the Generate tab during a batch.
                    dlog('queue aborted');
                    usageStatus = 'aborted';
                    break;
                }
                usageStatus = 'failed';
                connectionLost = !!e.connectionLost;
                dlog('queue job failed: ' + e.message);
                // Forge's error: the job's images not made yet take its place, so resuming carries on from there.
                if (e.remainingParts?.length && queueState.ongoing[0]) {
                    const was = queueState.ongoing[0];
                    queueState.ongoing.splice(0, 1, ...e.remainingParts.map((r, i) => Object.assign(r, { id: `${was.id}r${i}`, timestamp: was.timestamp })));
                    saveQueueState();
                    renderQueueAll();
                }
                console.error(e);
                updateBatchNotification("Batch paused: error", true, "");
                await window.appAlert("Batch paused: " + e.message);
                break; // Stop loop on error
            }
        }

        // Runs when the loop exits without an uncaught throw (normal completion, abort, or an in-loop error turned into a break).
        dlog(`queue end (${queueState.ongoing.length} left)`);
        // Recorded now, not after the popups below are dismissed.
        if (usage) { DataUsage.end(usage, usageStatus); usage = null; }
        if (usageStatus === 'ok' && queueState.ongoing.length === 0 && typeof sendCompletionNotification === 'function') {
            // Clears the progress notification first, as Generate and Upscale do.
            await stopProgressService();
            await sendCompletionNotification("Images ready");
        }
        // In the background the notification says it.
        if (usageStatus === 'ok' && queueState.ongoing.length === 0 && !document.hidden && typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'Queue complete', duration: 'short' });
    } finally {
        // --- 5+6. Cleanup + STOP PROTECTION ---
        // In finally, so a throw above can't leave the queue state, button and wake lock stuck.
        if (window.JobAbort) JobAbort.ended(connectionLost);
        if (usage) DataUsage.end(usage, usageStatus);
        isQueueRunning = false;
        isAborting = false;
        renderQueueAll();
        if (btn) {
            btn.innerText = oldText;
            btn.disabled = false;
        }
        refreshBusyButtons();
        setAbortButtonState('abortQueueBtn', false);
        const progressBox = document.getElementById('queueProgressBox');
        if (progressBox) progressBox.classList.add('hidden');

        if (typeof window.deactivateKeepAlive === 'function') window.deactivateKeepAlive();
        await stopProgressService();
    }
}

// Cancels the running batch item and discards the rest of ACTIVE (not requeued); QUEUE is untouched.
window.abortQueue = async function() {
    // Not running here: ABORT was enabled for a job Forge is still running (forgeBusyWithOtherJob()).
    if (!isQueueRunning) { await window.interruptGeneration(); return; }

    isAborting = true;
    queueState.ongoing = [];
    saveQueueState();
    renderQueueAll();

    await window.interruptGeneration();
}

window.generate = async function() {
    if (jobAlreadyRunning() || await forgeBusyWithOtherJob()) return;
    if (!onForgeHost()) return window.appAlert('Forge connection changed. Start again on the selected server.');
    // Tag check: "Warn before generating" names unknown words (a toast; the job still runs).
    if (window.TagCheck && TagCheck.warn) try { TagCheck.warn(currentMode); } catch (e) { }
    let job;
    // Set by buildJobFromUI()/Neo.buildJob() before a return null that already showed its own message, to avoid a second generic "Please select a model first." popup. Reset after being read.
    window.__buildJobOwnMessageShown = false;
    // Covers generating without leaving the prompt/negative box (dedupePromptTagsOnBlur() never fires then). Must run before buildJobFromUI() reads the DOM.
    if (typeof dedupePromptTagsForMode === 'function') dedupePromptTagsForMode(currentMode);
    try {
        job = buildJobFromUI();
    } catch (e) {
        console.error(e);
        await window.appAlert("Couldn't start generation: " + e.message);
        return;
    }
    if (!job) {
        if (!window.__buildJobOwnMessageShown) {
            await window.appAlert("Please select a model first.");
        }
        window.__buildJobOwnMessageShown = false;
        return;
    }

    // All combinations with more than a run makes: queue them all instead, or this run now (wildcards.js).
    const comboAsk = window.Wildcards && Wildcards.comboAsk ? await Wildcards.comboAsk(job, false) : 'now';
    if (!comboAsk) return;
    if (comboAsk !== 'now') {
        job.id = Date.now().toString();
        job.timestamp = new Date().toLocaleString();
        const jobs = Wildcards.comboJobsOf(job, comboAsk);
        queueState.next.push(...jobs);
        saveQueueState();
        renderQueueAll();
        if (typeof Toast !== 'undefined') Toast.show({ text: `Queued ${jobs.length} job${jobs.length === 1 ? '' : 's'}`, duration: 'short' });
        return;
    }

    // The same Gallery Cache Limit warning as processQueue(), for this job's image count (generate() bypasses processQueue()).
    const genThisJobImages = jobGalleryImageCount(job);
    const genCacheLimit = typeof getGalleryCacheLimit === 'function' ? getGalleryCacheLimit() : 30;
    const genOverflowCount = genThisJobImages - genCacheLimit;
    const genAutoDelete = await window.confirmAutoDelete(genThisJobImages);
    if (genAutoDelete === false) return;
    if (genAutoDelete === null && genOverflowCount > 0) {
        const proceed = await window.appConfirm(
            `This will generate ${genThisJobImages} image${genThisJobImages === 1 ? '' : 's'}, the first ${genOverflowCount} will be deleted before it finishes as your Gallery Cache Limit is ${genCacheLimit}.\n\nContinue anyway?`,
            { title: 'Gallery Cache Limit', okText: 'CONTINUE' }
        );
        if (!proceed) return;
    }

    if (!onForgeHost()) return window.appAlert('Forge connection changed. Start again on the selected server.');
    // --- 1. START PROTECTION ---
    if (typeof window.activateKeepAlive === 'function') window.activateKeepAlive();

    updateBatchNotification('Preparing generation', true);
    isSingleJobRunning = true;
    isAborting = false;
    singleJobGroup = job.mode === 'inp' ? 'inp' : 'gen';
    refreshBusyButtons();
    lastJobTarget = { tab: job.mode === 'inp' ? 'inp' : 'gen', mode: job.mode, sub: job.inpSubMode };
    if (window.JobAbort) JobAbort.started();
    let connectionLost = false;
    setAbortButtonState('abortGenBtn', true);
    setAbortButtonState('abortInpGenBtn', true);
    const usage = window.DataUsage ? DataUsage.begin('gen', dataUsageLabel(job), { mode: job.mode }) : null;
    let usageStatus = 'ok';

    try {
        // Run the job (with wildcards and a Batch Count, one request per image; wildcards.js)
        const genBtn = document.getElementById(job.mode === 'inp' ? 'inpGenBtn' : 'genBtn');
        ListSort.recordJob(job);
        // style::NAME first too, so a style's own wildcards are picked (runJob() fills in ones a wildcard picks).
        if (window.StyleManager && StyleManager.expandTokens) StyleManager.expandTokens(job.payload);
        if (window.RandomTokens) { await RandomTokens.ready(job); RandomTokens.rollSeed(job); }
        await runGenerationParts(job, false, genBtn);
        // All combinations off once its batch is done.
        if (isAborting) usageStatus = 'aborted';
        else if (job.combos && (!job.comboPart || job.comboPart[0] === job.comboPart[1]) && window.MoreSettings && MoreSettings.combosOff) MoreSettings.combosOff(job.mode);
    } catch (e) {
        usageStatus = e.name === 'AbortError' ? 'aborted' : 'failed';
        connectionLost = !!e.connectionLost;
        dlog(`generation ${usageStatus}: ${e.message}`);
        // Aborted: no error popup and no completion notification (finally still cleans up).
        if (e.name === 'AbortError') return;
        console.error("Generation Error:", e);
        // This native alert (the "Error: Failed to fetch" popup) is shared by every mode, so use the in-app dialog.
        if (onForgeHost() && window.ForgeSys?.can() && /out of memory|server error 500/i.test(e.message)) {
            const yes = await window.appConfirm(e.message, { title: 'Generation Failed', okText: 'RESTART FORGE', cancelText: 'CLOSE' });
            if (yes && onForgeHost()) await ForgeSys.restart(true);
        } else await window.appAlert("Error: " + e.message, { title: 'Generation Failed', danger: true });
    } finally {
        if (window.JobAbort) JobAbort.ended(connectionLost);
        if (usage) DataUsage.end(usage, usageStatus);
        // --- 2. ALWAYS CLEAN UP ---
        isSingleJobRunning = false;
        isAborting = false;
        singleJobGroup = null;
        refreshBusyButtons();
        setAbortButtonState('abortGenBtn', false);
        setAbortButtonState('abortInpGenBtn', false);

        // --- 3. STOP PROTECTION ---
        if (typeof window.deactivateKeepAlive === 'function') window.deactivateKeepAlive();

        await stopProgressService();
    }

    if (usageStatus === 'ok') toastIfUnwatched(job.mode === 'inp' ? 'inpGenBtn' : 'genBtn', 'Generation complete');
    // Send completion notification
    if (usageStatus === 'ok' && typeof sendCompletionNotification === 'function') {
        // "Images" for a Batch Count or Batch Size above 1.
        const imageCount = job && job.payload ? (job.payload.n_iter || 1) * (job.payload.batch_size || 1) : 1;
        await sendCompletionNotification(imageCount > 1 ? "Images ready" : "Image ready");
    }
}

// With the app in front: a toast when a job finishes and its button isn't on screen (another tab, scrolled away, or a
// window over it). Not while Live Preview is full screen, which shows the result itself.
function toastIfUnwatched(btnId, text) {
    if (document.hidden || document.body.classList.contains('lp-fs-open')) return;
    const b = document.getElementById(btnId);
    const r = b && b.getClientRects().length ? b.getBoundingClientRect() : null;
    const top = r && r.bottom > 0 && r.top < window.innerHeight ? document.elementFromPoint(r.left + r.width / 2, Math.max(0, r.top) + Math.min(r.height, window.innerHeight - Math.max(0, r.top)) / 2) : null;
    if (top && b.contains(top)) return;
    if (typeof Toast !== 'undefined' && Toast) Toast.show({ text, duration: 'short' });
}

window.clearGenResults = function() {
    if (currentTask === 'inp') {
        const gal = document.getElementById('inpGallery');
        if (gal) gal.innerHTML = '';
    } else {
        const gal = document.getElementById('gallery');
        if (gal) gal.innerHTML = '';
    }
}

// Live Preview: shows the in-progress frame the API returns on each poll (fetched only when livePreviewCheck is checked; see pollProgressOnce) above the results gallery. clearLivePreviewImage() runs when the first real result is shown (addResult() in runJob()), holding the last frame until then, and whenever a job ends another way.
const LIVE_PREVIEW_IMG_IDS = ['livePreviewImg', 'inpLivePreviewImg'];
// While Live Preview is full screen: where its ABORT and GENERATE came from, to put them back.
let lpFullscreenReturn = null;

// True when some of the job's preview area is on screen: app in view, its tab shown, no window over it.
function livePreviewAreaVisible(mode) {
    if (lpFullscreenReturn) return !document.hidden;
    const img = document.getElementById(mode === 'inp' ? 'inpLivePreviewImg' : 'livePreviewImg');
    if (!img || document.hidden || !img.parentElement.getClientRects().length) return false;
    if ([...document.querySelectorAll('.modal:not(.hidden)')].some(m => m.getClientRects().length)) return false;
    // Before the first frame the image is hidden; its spot is just above the results strip and may sit behind the dock
    // (scrolled to the bottom), so the screen's own bottom is the limit there.
    const hidden = img.classList.contains('hidden');
    const r = hidden ? img.nextElementSibling.getBoundingClientRect() : img.getBoundingClientRect();
    const bottom = hidden ? r.top + img.parentElement.clientWidth : r.bottom;
    const limit = hidden ? window.innerHeight : (document.querySelector('.glass-dock')?.getBoundingClientRect().top ?? window.innerHeight);
    return bottom > 0 && r.top < limit;
}
// Live Preview frames from Forge Neo's own preview endpoint, the one its WebUI page uses (/internal/progress). It encodes
// them in its Live Preview Format (JPEG by default) and sends one only when it's new, while /sdapi/v1/progress uses the
// saved-image format (PNG by default). It isn't part of the public API (it's missing when Forge runs API-only, and an
// update could change it), so the job's frames go back to coming with the progress checks if it doesn't answer as
// expected: for the rest of the app session if it isn't there or doesn't know the job, for the rest of the job if the
// connection drops or the server answers with an error (5xx). The job is matched by the ID sent with it (force_task_id).
let internalPreviewOff = false;
function newPreviewTaskId() {
    return `task(bojro-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)})`;
}
// Live Preview Format / Method / Every N Steps (livePreviewOverrides(), cfg.js), added to the job's own overrides while Live Preview is on.
function livePreviewJobSettings(payload) {
    const extra = document.getElementById('livePreviewCheck')?.checked === true && typeof livePreviewOverrides === 'function' ? livePreviewOverrides() : {};
    if (typeof abortImageOverride === 'function') Object.assign(extra, abortImageOverride());
    return Object.keys(extra).length ? { override_settings: { ...(payload.override_settings || {}), ...extra } } : {};
}
// Returns 'frame' (shown), 'none' (job finished, nothing to show), 'wait' (no new frame yet; ask again) or 'fail'.
async function fetchInternalPreview(pv, sig) {
    if (!onForgeHost()) return null;
    let res, data = null;
    try {
        ({ res } = await timedFetch(`${HOST}/internal/progress`, {
            method: 'POST',
            headers: { ...getHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ id_task: pv.taskId, id_live_preview: pv.lastId, live_preview: true })
        }, 5000, sig, false));
        const text = await res.text();
        try { data = JSON.parse(text); } catch (e) { /* not JSON, e.g. an HTML error page */ }
    } catch (e) {
        if (sig.aborted) throw e;
        return offForJob('unreachable');
    }
    // A server error is passing (a restart, a gateway timeout); anything else means the endpoint isn't what it should be.
    if (res.status >= 500) return offForJob(`HTTP ${res.status}`);
    if (!res.ok || !data || typeof data.active !== 'boolean') return offForSession(`HTTP ${res.status}${data ? '' : ', not JSON'}`);
    if (data.completed) return 'none';
    if (!data.active) {
        // Not started yet, or Forge doesn't know the job. Once the progress checks have seen it running, three answers
        // in a row that it's unknown mean the ID isn't being used.
        if (!data.queued && pv.jobRunning() && ++pv.unknown >= 3) return offForSession('job not recognised');
        return 'wait';
    }
    pv.unknown = 0;
    if (typeof data.id_live_preview === 'number') pv.lastId = data.id_live_preview;
    if (typeof data.live_preview === 'string' && data.live_preview.startsWith('data:image/')) {
        updateLivePreviewImage(data.live_preview);
        return 'frame';
    }
    return 'wait';
    function offForSession(why) {
        internalPreviewOff = true;
        dlog(`Live Preview: preview endpoint unusable (${why}), using progress checks from now on`);
        return 'fail';
    }
    function offForJob(why) {
        pv.off = true;
        dlog(`Live Preview: preview endpoint ${why}, using progress checks for this job`);
        return 'fail';
    }
}

// Results added but not yet shown (still decoding); while any are, the job's end leaves the preview to them (addResult()).
let resultRevealsPending = 0;
// The results strip whose newest result opens in the viewer once its new results are shown (set when Live Preview full
// screen closes for them).
let resultCentreGal = null;
// A batch grid on its way for the results gallery the viewer opens on (Live Preview full screen), and its fallback timer.
let gridForViewer = null, gridForViewerTimer = null;
// Counts frames, so a slow decode can't replace a newer frame or reappear after the preview was cleared.
let livePreviewFrameSeq = 0;
// A pass's "N found" toast waits for the live preview's next picture, the new ADetailer area (ADetailer Ultimate
// reports its detections a while before it paints them). Without the live preview on screen it shows at once; it
// waits 8 s at most, and a job's end shows it too.
// sinceSeq: the live preview's picture count at the previous bridge check. A new picture since then came with the
// detection (Ultimate's box picture): the toast shows with it (now, or once it's drawn).
// Shown with its picture, a toast is held until the next new picture comes (ADetailer at work), then fades: 8 s at most.
let adToastWait = null, adToastFrame = '', adShownSeq = 0, adToastHeld = null;
function adToastSoon(text, previewOn, sinceSeq) {
    adToastFlush();
    adToastLetGo();
    if (!previewOn) { Toast.show({ text, duration: 'short' }); return; }
    if (typeof sinceSeq === 'number' && livePreviewFrameSeq !== sinceSeq && adShownSeq === livePreviewFrameSeq) { adToastHold(text); return; }
    adToastWait = { text, timer: setTimeout(() => adToastFlush(), 8000) };
}
// withPicture: its picture is on screen now (held until the next); otherwise (8 s passed, the job ended) a short toast.
function adToastFlush(withPicture) {
    const w = adToastWait;
    adToastWait = null;
    if (!w) return;
    clearTimeout(w.timer);
    if (withPicture) { adToastHold(w.text); return; }
    if (!document.hidden && typeof Toast !== 'undefined' && Toast) Toast.show({ text: w.text, duration: 'short' });
}
function adToastHold(text) {
    adToastLetGo();
    if (document.hidden || typeof Toast === 'undefined' || !Toast) return;
    Toast.show({ text, duration: 'hold' });
    adToastHeld = { text, seq: adShownSeq, timer: setTimeout(adToastLetGo, 8000) };
}
function adToastLetGo() {
    const h = adToastHeld;
    adToastHeld = null;
    if (!h) return;
    clearTimeout(h.timer);
    Toast.dismiss(h.text);
}
function updateLivePreviewImage(base64Data) {
    // Both the main tab's frame and the Inpaint/img2img tab's, as a job started on one tab can finish while the other is open.
    // Takes a whole data: URI (the preview endpoint's) or bare base64 (the progress checks').
    const src = base64Data.startsWith('data:') ? base64Data : base64ToDataUrl(base64Data);
    const seq = ++livePreviewFrameSeq;
    // Decoded off screen first: swapping an undecoded image in showed nothing for a moment (e.g. a new ADetailer pass's first frame).
    const next = new Image();
    next.src = src;
    (next.decode ? next.decode() : Promise.resolve()).catch(() => {}).then(() => {
        if (seq !== livePreviewFrameSeq) return;
        LIVE_PREVIEW_IMG_IDS.forEach(id => {
            const img = document.getElementById(id);
            if (!img) return;
            img.src = src;
            img.classList.remove('hidden');
        });
        if (lpFullscreenReturn) document.getElementById('lpFsImage').src = src;
        // A new picture (not the last one sent again): the area a waiting ADetailer toast was for is on screen now.
        if (src !== adToastFrame) {
            adToastFrame = src; adShownSeq = seq;
            if (adToastHeld && seq > adToastHeld.seq) adToastLetGo();  // the next picture: a held toast starts its fade
            adToastFlush(true);
        }
    });
}

// Resolves once the app's images on screen have decoded.
function appImagesOnScreenDecoded() {
    const onScreen = [...document.querySelectorAll('.container img')].filter(i => {
        if (!i.getAttribute('src') || !i.getClientRects().length) return false;
        const r = i.getBoundingClientRect();
        return r.bottom > 0 && r.top < window.innerHeight;
    });
    // Chrome can skip a re-shown large image until it decodes at its shown size; "sync" draws it with the rest.
    onScreen.forEach(i => { i.decoding = 'sync'; });
    return Promise.all(onScreen.map(i => (i.decode ? i.decode() : Promise.resolve()).catch(() => {})));
}
// Set when the app behind the viewer was already drawn before it closed, so no cover is needed.
let viewerClosesDrawn = false;
// A closing overlay (image viewer, Live Preview full screen) stays drawn until the images behind it have decoded (0.4s
// at most), so they don't show blank; it lets taps through meanwhile. onGone runs once it's gone.
function coverUntilAppDrawn(el, onGone) {
    if (!el || document.querySelector('.modal:not(.hidden)')) { if (onGone) onGone(); return; }
    el.classList.add('closing-cover');
    let done = false;
    const uncover = () => {
        if (done) return;
        done = true;
        requestAnimationFrame(() => {
            el.classList.remove('closing-cover');
            if (onGone) onGone();
        });
    };
    appImagesOnScreenDecoded().then(uncover);
    BgTimer.set(uncover, 400);
}

// Full screen: GENERATE's text keeps its lines, with the font shrunk until the longest fits.
let lpGenTextObserver = null;
function fitLpGenText(gen) {
    if (!gen) return;
    gen.style.fontSize = '';
    gen.style.letterSpacing = '';
    if (!gen.classList.contains('lp-fs-gen')) return;
    const cs = getComputedStyle(gen);
    const full = parseFloat(cs.fontSize) || 14, spacing = parseFloat(cs.letterSpacing) || 0;
    // Fitted with every digit as the widest, so STEP 37 / 273 and STEP 38 / 273 get one size; the text is put back after.
    // Every number as long as the longest (STEP 8 / 273 as STEP 888 / 888), so the size holds as the step grows.
    const wide = lpWidestDigit(cs), texts = [];
    const walk = document.createTreeWalker(gen, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) if (/[0-9]/.test(t.nodeValue)) texts.push([t, t.nodeValue]);
    const longest = Math.max(0, ...texts.map(([, v]) => Math.max(...v.match(/[0-9]+/g).map(d => d.length))));
    texts.forEach(([t, v]) => { t.nodeValue = v.replace(/[0-9]+/g, wide.repeat(longest)); });
    let size = full;
    // With an ADetailer area row (setGenBtnRows): the step row only; the area row fits itself.
    const fit = gen.querySelector('.gen-rows > div:first-child') || gen;
    try {
        const over = () => fit === gen ? fit.scrollWidth > fit.clientWidth + 1 : genRowOver(fit);
        while (over() && size > 8) {
            size -= 0.5;
            gen.style.setProperty('font-size', `${size}px`, 'important');
            // Letter spacing shrinks with the font.
            if (spacing) gen.style.setProperty('letter-spacing', `${(spacing * size / full).toFixed(2)}px`, 'important');
        }
        if (spacing && over()) gen.style.setProperty('letter-spacing', '0px', 'important');
    } finally {
        texts.forEach(([t, v]) => { t.nodeValue = v; });
        // Its own changes are not new text.
        if (lpGenTextObserver) lpGenTextObserver.takeRecords();
    }
}
// The widest digit in a font (measured once per font).
const lpDigitCache = {};
function lpWidestDigit(cs) {
    const font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if (lpDigitCache[font]) return lpDigitCache[font];
    let best = '0', w = -1;
    try {
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = font;
        for (const d of '0123456789') { const x = ctx.measureText(d).width; if (x > w) { w = x; best = d; } }
    } catch (e) {}
    return (lpDigitCache[font] = best);
}
// Removes the closing full screen's copies of ABORT and GENERATE once it has gone (closeLivePreviewFullscreen()).
let lpButtonsHome = null;
// Run once the real buttons are back on the tab (a job that ended while they were in full screen).
const lpAfterClose = [];
function afterLpFullscreen(btn, fn) {
    if (btn && btn.classList.contains('lp-fs-gen')) lpAfterClose.push(fn);
    else fn();
}
// The real ABORT and GENERATE buttons are moved into the fullscreen view and back, so they look and behave exactly
// as on the tab. No gestures; tapping the image, back or the job ending closes it.
window.openLivePreviewFullscreen = function(fromImg) {
    if (lpFullscreenReturn || !fromImg.getAttribute('src')) return;
    if (lpButtonsHome) lpButtonsHome();
    const inp = fromImg.id === 'inpLivePreviewImg';
    const abort = document.getElementById(inp ? 'abortInpGenBtn' : 'abortGenBtn');
    const gen = document.getElementById(inp ? 'inpGenBtn' : 'genBtn');
    const skip = document.getElementById(inp ? 'skipInpGenBtn' : 'skipGenBtn');
    if (!abort || !gen) return;
    document.getElementById('lpFsImage').src = fromImg.src;
    lpFullscreenReturn = [abort, gen].concat(skip ? [skip] : []).map(el => ({ el, parent: el.parentNode, next: el.nextSibling }));
    abort.classList.add('lp-fs-abort');
    gen.classList.add('lp-fs-gen');
    if (skip) skip.classList.add('lp-fs-abort', 'lp-fs-skip');
    // Icons while full screen (the words come back with them, closeLivePreviewFullscreen()).
    [[abort, 'square', 'Abort'], [skip, 'skip-forward', 'Skip']].forEach(([el, icon, name]) => {
        if (!el) return;
        el.dataset.lpWords = el.innerHTML;
        el.setAttribute('aria-label', name);
        el.innerHTML = `<i data-lucide="${icon}" width="${icon === 'square' ? 18 : 20}" height="${icon === 'square' ? 18 : 20}"${icon === 'square' ? ' fill="currentColor"' : ''}></i>`;
    });
    if (window.lucide) lucide.createIcons();
    // Close, GENERATE (centred), ABORT (SKIP in its place while more images are to come, style.css).
    document.getElementById('lpFsControls').append(gen, abort);
    if (skip) document.getElementById('lpFsControls').append(skip);
    if (lpGenTextObserver) lpGenTextObserver.disconnect();
    lpGenTextObserver = new MutationObserver(() => fitLpGenText(gen));
    lpGenTextObserver.observe(gen, { childList: true, characterData: true, subtree: true });
    requestAnimationFrame(() => fitLpGenText(gen));
    document.getElementById('lpFullscreen').classList.remove('hidden');
    document.body.classList.add('lp-fs-open');
    syncStatusBar();
};
// The status bar stays hidden while Live Preview or the image viewer is full screen, and while the finished image
// moves from one to the other (at most 3s).
let statusBarHidden = false, viewerComing = false, viewerComingTimer = 0;
function syncStatusBar() {
    const viewer = document.getElementById('fullScreenModal');
    const viewerOpen = !!(viewer && !viewer.classList.contains('hidden'));
    if (viewerOpen) viewerComing = false;
    const hidden = document.body.classList.contains('lp-fs-open') || !!resultCentreGal || viewerComing || viewerOpen;
    if (hidden === statusBarHidden) return;
    statusBarHidden = hidden;
    // Its shadow (#statusBarScrim) goes with it.
    document.body.classList.toggle('sb-hidden', hidden);
    const p = window.Capacitor?.Plugins?.ResolverDevice?.setStatusBarHidden?.({ hidden });
    if (p && p.catch) p.catch(() => {});
}
window.closeLivePreviewFullscreen = function() {
    if (!lpFullscreenReturn) return;
    const ret = lpFullscreenReturn;
    lpFullscreenReturn = null;
    if (lpGenTextObserver) { lpGenTextObserver.disconnect(); lpGenTextObserver = null; }
    // Still copies stay in the closing full screen so its toolbar doesn't change; the real buttons go back now.
    const copies = ret.map(({ el }) => {
        // Without the id (no duplicates), so its look is copied over inline.
        const cs = getComputedStyle(el);
        const c = el.cloneNode(true);
        c.removeAttribute('id');
        ['background', 'color', 'border-color', 'border-width', 'border-style', 'border-radius', 'opacity', 'box-shadow', 'font-size', 'font-weight', 'font-family', 'letter-spacing', 'line-height', 'text-transform', 'text-align', 'white-space', 'padding', 'height', 'min-height', 'display', 'flex-direction', 'align-items', 'justify-content', 'box-sizing', 'overflow']
            .forEach(p => c.style.setProperty(p, cs.getPropertyValue(p), 'important'));
        el.replaceWith(c);
        return c;
    });
    ret.forEach(({ el, parent, next }) => {
        if (el.dataset.lpWords != null) { el.innerHTML = el.dataset.lpWords; delete el.dataset.lpWords; el.removeAttribute('aria-label'); }
        el.classList.remove('lp-fs-abort', 'lp-fs-gen', 'lp-fs-skip');
        el.style.fontSize = '';
        el.style.letterSpacing = '';
        parent.insertBefore(el, next);
    });
    lpAfterClose.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
    const home = () => {
        if (lpButtonsHome !== home) return;
        lpButtonsHome = null;
        copies.forEach(c => c.remove());
    };
    lpButtonsHome = home;
    document.getElementById('lpFullscreen').classList.add('hidden');
    document.body.classList.remove('lp-fs-open');
    coverUntilAppDrawn(document.getElementById('lpFullscreen'), home);
    syncStatusBar();
};
// keepFullscreen: Live Preview full screen stays open (the Queue's next job is coming).
function clearLivePreviewImage(keepFullscreen) {
    livePreviewFrameSeq++;
    // The job is over, so a full screen preview closes too.
    if (!keepFullscreen) window.closeLivePreviewFullscreen?.();
    LIVE_PREVIEW_IMG_IDS.forEach(id => {
        const img = document.getElementById(id);
        if (!img) return;
        img.classList.add('hidden');
        img.src = '';
    });
}

// Builds a batch grid on the device from a job's returned images (nothing extra is downloaded). Layout as Forge's: rows = round(sqrt(n)), columns = ceil(n / rows), filled in generation order, empty spots black. Scaled down (never up) so the long edge is at most maxEdge; each image is fitted inside its cell. Carries no generation info. If the browser can't produce the requested size (a too-large canvas returns nothing), it retries at half and then a quarter.
async function buildLocalBatchGrid(dataUrls, maxEdge) {
    const n = dataUrls.length;
    if (n < 2) return null;
    const imgs = await Promise.all(dataUrls.map(async src => {
        const im = new Image();
        im.src = src;
        await im.decode();
        return im;
    }));
    for (const edge of [maxEdge, Math.floor(maxEdge / 2), Math.floor(maxEdge / 4)]) {
        const url = drawBatchGrid(imgs, edge);
        if (url) return url;
    }
    return null;
}

function drawBatchGrid(imgs, maxEdge) {
    const n = imgs.length;
    const rows = Math.min(n, Math.max(1, Math.round(Math.sqrt(n))));
    const cols = Math.ceil(n / rows);
    const cellW = Math.max(...imgs.map(i => i.naturalWidth));
    const cellH = Math.max(...imgs.map(i => i.naturalHeight));
    const scale = Math.min(1, maxEdge / Math.max(cols * cellW, rows * cellH));
    const tw = Math.max(1, Math.floor(cellW * scale));
    const th = Math.max(1, Math.floor(cellH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = cols * tw;
    canvas.height = rows * th;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Batch grid layout: everything is placed on whole pixels, and an image within 0.5% (min 2px) of filling its tile is drawn to fill it, so rows have no seam.
    const snapTol = full => Math.max(2, full * 0.005);
    imgs.forEach((im, idx) => {
        const s = Math.min(tw / im.naturalWidth, th / im.naturalHeight);
        const fitW = im.naturalWidth * s;
        const fitH = im.naturalHeight * s;
        const dw = (tw - fitW <= snapTol(tw)) ? tw : Math.round(fitW);
        const dh = (th - fitH <= snapTol(th)) ? th : Math.round(fitH);
        const x = (idx % cols) * tw + Math.floor((tw - dw) / 2);
        const y = Math.floor(idx / cols) * th + Math.floor((th - dh) / 2);
        ctx.drawImage(im, x, y, dw, dh);
    });
    const url = canvas.toDataURL('image/png');
    // "data:," is what a canvas that could not be allocated hands back.
    return url.startsWith('data:image/png') ? url : null;
}

const LONG_PRESS_MS = 500;
// Debounces long-press actions so one press shows one toast.
let lastLongPressActionTime = 0;
const LONG_PRESS_DEBOUNCE_MS = 1000;

// Long-pressing a result thumbnail sends that image's own seed (read from its PNG metadata) to the active mode's seed field. Used on the main results gallery.
async function sendSeedFromResultImage(img) {
    const mode = typeof currentMode !== 'undefined' ? currentMode : null;
    const seedEl = mode ? document.getElementById(`${mode}_seed`) : null;
    if (!seedEl) return false;
    const src = resultFullSrc(img);
    const seed = await extractSeedFromDataUrl(src);
    if (seed === null) return false;
    seedEl.value = seed;
    if (typeof normalizeSeedField === 'function') normalizeSeedField(seedEl);
    // Its Variation seed and strength too, when it used them (a random one is written down as the seed it got).
    let withVar = false;
    try {
        const meta = await readPngMetadata(await (await fetch(src)).blob());
        const info = meta && typeof parseGenInfo === 'function' ? parseGenInfo(meta) : null;
        if (info && info.varSeed && parseFloat(info.varStrength) > 0 && window.MoreSettings && MoreSettings.fromAnalyzed) {
            MoreSettings.fromAnalyzed(mode, { varSeed: info.varSeed, varStrength: info.varStrength });
            withVar = true;
        }
    } catch (e) { /* the seed alone */ }
    if (Toast) Toast.show({ text: withVar ? 'Seed and variation seed sent' : 'Seed sent', duration: 'short' });
}

// Long-pressing a result in the Inpaint / img2img / Upscale tab sends it to the Upscaler, replacing the loaded image.
function sendResultToUpscaler(img) {
    return sendImageToUpscaler(resultFullSrc(img), img.dataset.badges ? img.dataset.badges.split(',') : null);
}

// Runs onLongPress after a long press on a result thumbnail, and suppresses the click that follows so the fullscreen viewer doesn't also open.
function attachLongPress(img, onLongPress) {
    let pressTimer = null;
    let firedThisPress = false;
    // Ignores the compatibility mouse events some webviews fire after touch events for the same press.
    let touchJustHappened = false;

    const start = () => {
        firedThisPress = false;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(async () => {
            firedThisPress = true;
            const now = Date.now();
            if (now - lastLongPressActionTime < LONG_PRESS_DEBOUNCE_MS) return;
            lastLongPressActionTime = now;
            await onLongPress(img);
        }, LONG_PRESS_MS);
    };
    const cancel = () => { clearTimeout(pressTimer); };

    img.addEventListener('touchstart', () => {
        touchJustHappened = true;
        start();
    }, { passive: true });
    img.addEventListener('touchend', () => {
        cancel();
        setTimeout(() => { touchJustHappened = false; }, 1000);
    });
    img.addEventListener('touchmove', cancel);
    img.addEventListener('touchcancel', () => {
        cancel();
        setTimeout(() => { touchJustHappened = false; }, 1000);
    });
    img.addEventListener('mousedown', () => {
        if (touchJustHappened) return;
        start();
    });
    img.addEventListener('mouseup', cancel);
    img.addEventListener('mouseleave', cancel);

    img.addEventListener('click', (e) => {
        if (firedThisPress) {
            e.stopImmediatePropagation();
            e.preventDefault();
            firedThisPress = false;
        }
    }, true);
}

// Makes Forge's stored VAE / text-encoder modules and Low Bits match what this job asks for, as picking them in the WebUI would.
// Modules: matching the stored value avoids Forge's "Model Selected" logs on every generation.
// Low Bits: the per-request override is stripped by the Neo sanitiser (network.js), and Forge only re-reads the stored value ("Patch LoRAs on-the-fly") when the checkpoint or modules change in the same options request. So when only Low Bits differs, the modules are flipped away and back to force the re-read.
// Best effort: on failure the generation still goes out with the per-request override.
function pickAnyModuleName() {
    const sel = document.querySelectorAll('select[id$="_vae"], select[id$="_te"], select[id$="_clip"], select[id$="_t5"]');
    for (const s of sel) {
        if (s.id.startsWith('modulePair')) continue;
        for (const o of s.options) {
            if (o.value && o.value !== 'Automatic' && o.value !== 'None') return o.value;
        }
    }
    return null;
}

async function syncJobServerOptions(job, serverOpts) {
    const run = forgeRun;
    const update = payload => {
        if (run !== forgeRun) throw new Error('This Forge job has already ended.');
        checkForgeHost(run);
        return postOption(payload);
    };
    let storedBits = null, back = null;
    try {
        const ov = job.payload?.override_settings || {};
        const wantedMods = Array.isArray(ov.forge_additional_modules) ? ov.forge_additional_modules : null;
        const wantedBits = typeof ov.forge_unet_storage_dtype === 'string' && ov.forge_unet_storage_dtype ? ov.forge_unet_storage_dtype : null;
        if (!serverOpts || (!wantedMods && !wantedBits)) return;

        const storedMods = Array.isArray(serverOpts.forge_additional_modules) ? serverOpts.forge_additional_modules : [];
        storedBits = typeof serverOpts.forge_unet_storage_dtype === 'string' ? serverOpts.forge_unet_storage_dtype : null;
        // Forge stores modules as full paths in its own sorted order, so compare file names as a sorted set.
        const nameSet = (list) => list.map(v => String(v).split(/[\\/]/).pop()).sort().join('\n');
        const modsDiffer = !!wantedMods && nameSet(storedMods) !== nameSet(wantedMods);
        // No stored value reported (older server): nothing to compare.
        const bitsDiffer = !!wantedBits && storedBits !== null && storedBits !== wantedBits;
        if (!modsDiffer && !bitsDiffer) return;

        const body = {};
        if (modsDiffer) body.forge_additional_modules = wantedMods;
        if (bitsDiffer) body.forge_unet_storage_dtype = wantedBits;
        await update(body);

        if (bitsDiffer && !modsDiffer) {
            back = wantedMods || storedMods;
            const temp = back.length ? [] : (pickAnyModuleName() ? [pickAnyModuleName()] : null);
            if (!temp) { console.warn('Low Bits stored but Forge could not be made to re-read it (no module to toggle).'); return; }
            await update({ "forge_additional_modules": temp });
            await update({ "forge_additional_modules": back });
        }
    } catch (e) {
        console.warn('Server option sync skipped:', e);
        // Partial failure: restore the previous state so the next job retries.
        if (storedBits !== null) { try { await update({ "forge_unet_storage_dtype": storedBits }); } catch (e2) {} }
        if (back) { try { await update({ "forge_additional_modules": back }); } catch (e3) {} }
    }
}

// Gallery badges for a job: HR, INP (Inpaint) or IMG (img2img), AD, CN (main ControlNet only), FC (Forge Couple).
// adDetections: what the Progress Bridge reported ADetailer found in the whole job, or null if it never reported (no
// bridge, or a report missed between polls). AD needs ADetailer in the request, and is left off only when it found nothing.
function galleryBadgesFor(job, adDetections = null) {
    const badges = [];
    if (job.payload && job.payload.enable_hr) badges.push('HR');
    if (job.payload && job.payload.alwayson_scripts && job.payload.alwayson_scripts.ADetailer && adDetections !== 0) badges.push('AD');
    if (job.payload && job.payload.alwayson_scripts && Object.keys(job.payload.alwayson_scripts).some(k => k.toLowerCase() === 'controlnet')) badges.push('CN');
    if (job.payload && job.payload.alwayson_scripts && job.payload.alwayson_scripts['forge couple']) badges.push('FC');
    // A job without inpSubMode (queued before it existed) is img2img when it sends no mask.
    if (job.mode === 'inp') badges.push((job.inpSubMode || (job.payload && job.payload.mask ? 'inpaint' : 'img2img')) === 'img2img' ? 'IMG' : 'INP');
    return badges;
}

// The progress notification's name for a job's mode.
function notificationLabel(job) {
    if (job.mode === 'inp') return (job.inpSubMode || (job.payload && job.payload.mask ? 'inpaint' : 'img2img')) === 'img2img' ? 'Img2Img' : 'InPaint';
    return { xl: 'SDXL', anima: 'Anima', qwen: 'Qwen', flux: 'Flux', krea: 'Krea' }[job.mode] || String(job.mode || '');
}

// Data Usage history label for a job.
function dataUsageLabel(job) {
    if (job.mode === 'inp') return (job.inpSubMode || (job.payload && job.payload.mask ? 'inpaint' : 'img2img')) === 'img2img' ? 'IMG2IMG' : 'INPAINT';
    return { xl: 'SDXL', anima: 'ANIMA', qwen: 'QWEN', flux: 'FLUX', krea: 'KREA' }[job.mode] || String(job.mode || '').toUpperCase();
}

// True when /progress answers and shows no job running; false if it can't be reached.
async function serverLooksIdle(signal) {
    if (!onForgeHost()) return false;
    try {
        const { data } = await timedFetch(`${HOST}/sdapi/v1/progress?skip_current_image=true`, { headers: getHeaders() }, 10000, signal, true);
        return !!data && (!data.state || data.state.job === '');
    } catch (e) {
        if (e.name === 'AbortError') throw e;
        return false;
    }
}

// A result opened in the viewer after Live Preview full screen (centred in its strip first).
function openResultInViewer(el) {
    scrollToForTap(el, 'centre');
    if (!el) { syncStatusBar(); return; }
    viewerComing = true;
    clearTimeout(viewerComingTimer);
    viewerComingTimer = setTimeout(() => { viewerComing = false; syncStatusBar(); }, 3000);
    el.click();
}

// One path for queued and immediate batches. An interrupt can finish the active
// request normally, so check the abort flag even when runJob resolves.
async function runGenerationParts(job, queued, button) {
    const parts = window.Scene ? await Scene.parts(job, button) : window.Wildcards ? Wildcards.parts(job) : [job];
    const sink = parts.length > 1 ? { imgs: [], add: null } : null;
    try {
        for (const [index, part] of parts.entries()) {
            if (sink) part._gridSink = sink;
            window.RandomTokens?.running(index);
            try {
                if (isAborting) throw makeAbortError();
                await runJob(part, queued);
                if (isAborting) throw makeAbortError();
            } catch (error) {
                if (isAborting || error.name === 'AbortError') {
                    window.RandomTokens?.rollback(index);
                    window.Wildcards?.comboAbort?.(part);
                    throw makeAbortError();
                }
                // Keep unfinished parts for manual resume. Never resubmit on error.
                if (queued && /^Server Error 5\d\d\b/.test(error.message || '')) {
                    error.remainingParts = parts.slice(index);
                }
                throw error;
            } finally {
                if (sink) delete part._gridSink;
            }
        }
    } finally {
        window.RandomTokens?.running(null);
        finishSplitGrid(sink, job.gridMaxEdge);
    }
}

// One batch grid for a batch made as one request per image (runJob fills sink.imgs; sink.add is the last image's
// own addResult). Not awaited.
function finishSplitGrid(sink, edge) {
    if (!sink || sink.imgs.length < 2 || !(edge > 0) || !sink.add) return;
    (async () => {
        try { const url = await buildLocalBatchGrid(sink.imgs, edge); if (url) sink.add(url, true); }
        catch (e) { console.warn('Could not build the batch grid:', e); }
    })();
}
// Forge's reason in an error reply (its "errors" / "detail" / "error"; a 422's field list), one line, or ''.
async function forgeReason(res) {
    try {
        const t = await res.text();
        let j = null;
        try { j = JSON.parse(t); } catch (e) {}
        let d = j && typeof j === 'object' ? (j.errors || j.detail || j.error || j.message || '') : t;
        if (Array.isArray(d)) d = d.map(x => (x && x.msg ? `${[].concat(x.loc || []).slice(-1)[0] || ''}: ${x.msg}`.replace(/^: /, '') : String(x))).join('; ');
        else if (d && typeof d === 'object') d = d.message || d.error || JSON.stringify(d);
        d = String(d || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        return d.length > 200 ? d.slice(0, 199) + '…' : d;
    } catch (e) { return ''; }
}
async function runJob(job, isBatch = false) {
    // ABORT already pressed for this Generate or batch: nothing more is sent (104).
    if (isAborting) throw makeAbortError();
    checkForgeHost();
    // A prompt with AND: no trailing commas, or Forge doesn't read the last part's weight (":0.5, " is text).
    if (job && job.payload && typeof job.payload.prompt === 'string' && /\bAND\b/.test(job.payload.prompt)) job.payload.prompt = job.payload.prompt.replace(/[\s,]+$/, '');
    // style::NAME in its prompts (styles.js).
    if (window.StyleManager && StyleManager.expandTokens) StyleManager.expandTokens(job.payload);
    // Tags doubled by wildcards, random:: or the scene model (ui.js).
    if (typeof dedupeJobPayload === 'function') dedupeJobPayload(job);
    // Tags in the negative out of the prompt; ~word out of both (ui.js).
    if (typeof negativeBlocksJob === 'function') negativeBlocksJob(job);
    // ADetailer's whole-picture size from this image's own (random:: ratio sets it per image).
    fitAdetailerSize(job.payload);
    adPromptsAgainstMain(job.payload);
    // Steering tags (~word~) never go to Forge, wildcards or not; nor, in tag-style tabs, a stray ~.
    const natSteer = !(typeof usesAutoComma === 'function' ? usesAutoComma(job.mode) : ['xl', 'anima'].includes(job.mode));
    if (window.WcEngine && WcEngine.steerSplit) ['prompt', 'hr_prompt'].forEach(k => { if (typeof job.payload[k] === 'string' && /~/.test(job.payload[k])) job.payload[k] = WcEngine.steerSplit(job.payload[k], natSteer).text; });
    // ADetailer detections the Progress Bridge reported in this job (galleryBadgesFor()); null until it reports.
    let adDetectionsInJob = null;
    // --- UPDATED ISOLATION LOGIC ---
    const isInpaintJob = job.mode === 'inp';

    // Select specific elements based on job mode
    const btnId = isInpaintJob ? 'inpGenBtn' : 'genBtn';
    const spinnerId = isInpaintJob ? 'inpLoadingSpinner' : 'loadingSpinner';
    const galleryId = isInpaintJob ? 'inpGallery' : 'gallery';

    const btn = document.getElementById(btnId);
    const spinner = document.getElementById(spinnerId);
    const gal = document.getElementById(galleryId);

    btn.disabled = true;
    spinner.style.display = 'block';
    runJobButtons.add(btnId);
    if (btn.classList.contains('gen-busy')) btn.classList.remove('gen-busy');
    refreshBusyButtons();

    // Declared outside try/finally so cleanup can always reach it.
    let progressPollTimeout = null;
    let progressVisibilityHandler = null;
    const jobAbort = new AbortController();
    const sig = jobAbort.signal;
    activeJobs.add(jobAbort);

    try {
        // The button reads "SETTLING..." from the start of the job until the first real step count. The finally block below restores the real label on every exit.
        // An image of a batch made one per request keeps "Batch x/y" on the first row.
        const settling = job.splitOf ? `Batch ${job.splitOf[0]}/${job.splitOf[1]}\nSETTLING...` : 'SETTLING...';
        btn.innerText = settling;
        // Start the background service while the app is in front; Android 12+ blocks it from the background.
        if (!isBatch) updateBatchNotification("Settling...", true, "");
        dlog(`job start: ${describeJob(job)}`);
        await LlmMemory.beforeImage();
        if (sig.aborted) throw makeAbortError();
        checkForgeHost();

        // Unload before an SDXL job that follows a diffusers-based one (Flux/Qwen/Anima/Krea), to avoid a stuck "patch LoRAs on-the-fly" state.
        if (job.mode === 'xl' && lastGeneratedMode && ['flux', 'qwen', 'anima', 'krea'].includes(lastGeneratedMode)) {
            if (onForgeHost() && typeof unloadModel === 'function') {
                await withDeadline(unloadModel(true).catch(() => {}), 15000, sig);
            }
        }

        // Unload when this job's LoRA set differs from the last generated one (skipped on the first job of a session).
        const thisJobLoraSet = extractLoraTags(job.payload?.prompt);
        if (lastGeneratedLoraSet !== null && loraSetChanged(lastGeneratedLoraSet, thisJobLoraSet)) {
            btn.innerText = settling;
            dlog('LoRA set changed: unloading the model');
            if (onForgeHost() && typeof unloadModel === 'function') {
                await withDeadline(unloadModel(true).catch(() => {}), 15000, sig);
            }
            await abortableSleep(2500, sig);
        }

        let isReady = false;
        let attempts = 0;
        // Last options reported by Forge, reused by the module sync.
        let serverOpts = null;
        // Failed or timed-out options reads in a row; a few are tolerated on a patchy connection.
        let optsFailures = 0;
        // Check whether the requested model is loaded: fetch options, normalise names, POST options on mismatch.
        while (!isReady && attempts < 40) {
            checkForgeHost();
            let opts;
            try {
                ({ data: opts } = await timedFetch(`${HOST}/sdapi/v1/options`, { headers: getHeaders() }, 15000, sig, true));
                optsFailures = 0;
                if (opts && 'samples_format' in opts) window.ImageFormat?.note(opts.samples_format);
                if (opts && window.noteForgeResStep) window.noteForgeResStep(opts.res_step);
                if (opts && window.noteForgeLpOptions) window.noteForgeLpOptions(opts);
                if (opts && window.ForgeSys && ForgeSys.noteOptions) ForgeSys.noteOptions(opts);
            } catch (e) {
                if (e.name === 'AbortError') throw e;
                if (++optsFailures >= 5) throw connectionLostError("Couldn't reach the server: " + e.message);
                attempts++;
                await abortableSleep(1500, sig);
                continue;
            }
            serverOpts = opts;

            // Normalize: lowercase, remove hash, remove path
            if (normalize(opts.sd_model_checkpoint) === normalize(job.modelTitle)) {
                isReady = true;
                break;
            }

            if (attempts % 5 === 0) {
                // Unload before the first checkpoint-switch attempt only, so an in-progress load isn't interrupted.
                if (onForgeHost() && attempts === 0 && typeof unloadModel === 'function') {
                    await withDeadline(unloadModel(true).catch(() => {}), 15000, sig);
                }

                // Force overrides here as well to ensure alignment
                const loadPayload = {
                    "sd_model_checkpoint": job.modelTitle,
                    "forge_unet_storage_dtype": job.payload?.override_settings?.forge_unet_storage_dtype || getLowBitsForMode(job.mode, job.modelTitle)
                };

                // SDXL and Inpaint jobs clear VAE/text-encoder modules before the checkpoint loads, so modules from Qwen/Flux don't stay attached.
                if (job.mode === 'inp' || job.mode === 'xl') {
                    loadPayload["forge_additional_modules"] = [];
                    loadPayload["sd_vae"] = "Automatic";
                }

                checkForgeHost();
                await withDeadline(postOption(loadPayload), 15000, sig);
            }
            attempts++;
            await abortableSleep(1500, sig);
        }
        if (!isReady) throw new Error("Timeout: Server failed to load model.");
        dlog(`model ready${attempts ? ` after ${attempts} checks (switched)` : ''}`);

        await withDeadline(syncJobServerOptions(job, serverOpts), 30000, sig);

        // Short settle delay after a real checkpoint switch.
        if (attempts > 0) {
            btn.innerText = settling;
            await abortableSleep(2500, sig);
        }

        // Re-asserts "SETTLING..." as the request goes out.
        btn.innerText = settling;
        // A queue keeps showing its running step count between jobs.
        if (!isBatch) await updateBatchNotification("Settling...", true, "");

        // Base and Hi-Res second-pass step totals come from settings, not Forge's progress. img2img/Inpaint under 1.0 denoising run fewer steps (same formula as the Denoising hint).
        const effectiveBaseSteps = job.mode === 'inp' && typeof job.payload.denoising_strength === 'number'
            ? Math.floor(Math.min(job.payload.denoising_strength, 0.999) * job.payload.steps) + 1
            : job.payload.steps;
        const perImagePhases = [effectiveBaseSteps];
        if (job.payload.enable_hr) perImagePhases.push(job.payload.hr_second_pass_steps || 0);
        const nIterCount = job.payload.n_iter || 1;
        job.skippedIters = new Set();
        // A Batch Count split for wildcards (wildcards.js) counts across its requests.
        skipState = job.splitOf ? { job, iter: job.splitOf[0], total: job.splitOf[1], split: true } : { job, iter: 1, total: nIterCount };
        paintSkip();
        // One image's known phases only; ADetailer passes are tracked separately per image.
        const knownPhaseTotals = perImagePhases;
        const deterministicPerImage = perImagePhases.reduce((a, b) => a + b, 0);

        // ADetailer pass count is unknown until it runs; this estimate is only for the first display and as a fallback.
        const adArgs = job.payload.alwayson_scripts?.ADetailer?.args;
        const adetailerEnabled = adArgs?.[0] === true;
        // One ADetailer pass's steps as Forge runs them: its Steps (the pass's own, else the job's) x its Denoise, rounded
        // down, plus one. Denoise by size changes it per box, so that stays an estimate.
        const adPassSteps = u => {
            const steps = u && u.ad_use_steps && u.ad_steps > 0 ? u.ad_steps : job.payload.steps;
            const d = u && typeof u.ad_denoising_strength === 'number' ? u.ad_denoising_strength : 0.4;
            return Math.floor(Math.min(d, 0.999) * steps) + 1;
        };
        const adPassUnits = (adArgs || []).filter(u => u && typeof u === 'object');
        let adEstimate = 0;
        // A pass's steps by its unit_index (Progress Bridge); the average when not known.
        const adStepsOf = i => typeof i === 'number' && adPassUnits[i] ? adPassSteps(adPassUnits[i]) : adEstimate;
        if (adetailerEnabled) {
            // Average denoising strength across the enabled ADetailer passes, used as a per-pass estimate.
            const units = adArgs.filter(u => u && typeof u === 'object');
            adEstimate = units.length > 0
                ? Math.round(units.reduce((sum, u) => sum + adPassSteps(u), 0) / units.length)
                : adPassSteps(null);
        }
        const jobTotalSteps = (job.payload.n_iter || 1) * (deterministicPerImage + adEstimate);
        // Per-batch display floor. ADetailer's estimate enters only via the dynamic growth path below.
        let maxStepShown = 0; // used only by the no-per-job-state fallback path

        // phaseIndex: current pass within this batch (0 = base, 1 = Hi-Res, 2+ = ADetailer). Known phases use their configured total; only ADetailer passes grow it dynamically.
        let phaseIndex = 0;
        let accumulatedKnownSteps = 0;
        let lastJobNo = -1;
        let lastPassTotal = 0; // only meaningful once phaseIndex is past the known phases (ADetailer)
        // totalChanged covers a pass boundary with no job_no change, but must not fire for the stale sampling_steps echo right after a job_no change that was already handled.
        let suppressTotalChangedUntilProgress = false;
        let lastSamplingStep = -1;
        // Whether the current phase has been seen mid-sampling (a step done, not finished). A phase only counts as ended if it was watched running.
        let phaseSawInFlight = false;
        let lastDisplayTotal = jobTotalSteps; // updated as real totals come in; used as the accurate carryover once this job finishes
        // A queued job's first polls can show the previous job's leftover state. The job isn't treated as started until sampling_steps matches its known base-phase total.
        let thisJobConfirmedStarted = false;
        // Fallback deadline for that guard, so a total that never matches this app's formula can't freeze the display. Wall-clock based, since background polling is 10x slower. 1500ms covers a few foreground polls.
        const thisJobConfirmationDeadline = Date.now() + 1500;
        // Leftovers that are positively identifiable (Forge's empty job, or a poll already at its finish line) wait out a much longer deadline than a mere total mismatch. The long limit only ensures something is eventually shown.
        const thisJobStrongStaleDeadline = Date.now() + 120000;
        // 5: the last poll held back as possible leftovers. Leftovers don't move, so a step count going up between two
        // such polls (same total, not finished) is this job running, even while Forge reports itself idle.
        let unconfirmedPrev = null;
        let lastIdleStep = null;

        // Stall detection: step count unchanged for several consecutive polls (e.g. a server-side tiled Hi-Res upscale, which exposes no progress).
        let lastShownMsg = '';
        let lastMsgChangedAt = Date.now();
        // Measured in time, so the polling rate doesn't change it.
        const STALL_MS_BEFORE_INDICATOR = 5000;
        // Requires a minimum step count so normal startup latency isn't read as a stall.
        const MIN_STEP_BEFORE_STALL_INDICATOR = 5;

        // A pass only counts once it has shown real progress (sampling_step >= 1), which ignores the phantom extra job_no transition after ADetailer.
        let adPassesCommitted = 0;
        let currentAdJobSeenProgress = false;
        let adBridgeSeq = livePreviewFrameSeq;  // the live preview's picture count at the last bridge check (toast timing)
        // Per-batch step total: sums each unit's count as unit_index or batch_index changes, within the current image only.
        let adCumulativeCount = 0;
        // The same, in steps: each pass at its own count.
        let adCommittedSteps = 0, adCumulativeSteps = 0;
        let lastSeenUnitIndex = null, lastSeenAdSeq = null;
        // What ADetailer found in the image being made (Progress Bridge), for the notification: "[1 face, 2 hands]".
        let adFound = {}, adFoundImage = 0, adLast = null;
        // ADetailer Ultimate + bridge 1.7: the areas being redrawn, in order, and which one is now.
        let adArea = null;
        // The bridge's box now and its pass's settings (for ADetailer-Neo's [face 2/3]).
        let adBoxNow = null, adPassCfgNow = null;
        // The area row shown, and one waiting for its redraw to show (lpFrames: preview frames received).
        let areaShown = null, areaPend = null, lpFrames = 0, areaPrev = { job: null, step: 0 };
        // Only the pass running now.
        const adNote = () => {
            const area = adArea && adArea.img === currentBatchNumber ? adetailerAreaText(adArea.order, adArea.box, adArea.counts, adArea.invert, 0, adArea.model) : null;
            if (area) return ` [${area}]`;
            return adLast && adFoundImage === currentBatchNumber ? ` [${adLast.text || `${adLast.n} ${adLast.n === 1 ? adLast.lab.singular : adLast.lab.plural}`}]` : '';
        };
        let lastSeenBatchIndex = null; // batch-size's own equivalent of unit_index - distinguishes image slots sharing one base pass
        // 1-based, shown as "Batch N/M" when nIterCount > 1. Reset is bounded at nIterCount - 1 boundaries.
        let currentBatchNumber = 1;
        // Sum of each previous batch's final total, for the job queue's whole-job total.
        let completedBatchesStepsSoFar = 0;
        let pendingBoundaryCheck = false; // defers trusting sampling_steps right at a job_no change - the exact staleness window varies, so this waits for real per-step progress rather than a fixed poll count

        // Never lets the numerator or total shrink within the current batch (reset at each image boundary).
        let maxStepInBatchShown = 0;
        let maxDisplayTotalShown = deterministicPerImage; // deterministic-only floor - ADetailer's estimate enters via dynamic growth, not this floor
        let maxBatchTotalShown = 0;
        // Tiled-upscale state, folded into the running step count (see bridge.upscale handling below).
        // Tiled upscale runs per image, so one gap can contain several tile phases:
        // - tilePreGapBaseline: step count when the first tile phase in this gap began (null if none yet).
        // - tilesBankedThisGap: sum of the declared totals of completed tile phases.
        // - tilePhaseActive: whether a tile phase is running now.
        // - currentTileTotal: the active phase's total, so mid-phase changes adjust the denominator.
        let tilePreGapBaseline = null;
        let tilesBankedThisGap = 0;
        let tilePhaseActive = false;
        let currentTileTotal = 0;

        // Defined once per job rather than per poll.
        const startNewBatch = () => {
            completedBatchesStepsSoFar += maxDisplayTotalShown;
            currentBatchNumber = Math.min(currentBatchNumber + 1, nIterCount);
            if (skipState && skipState.job === job) { skipState.iter = currentBatchNumber; paintSkip(); }
            phaseIndex = 0;
            accumulatedKnownSteps = 0;
            adCumulativeCount = 0;
            adCommittedSteps = 0; adCumulativeSteps = 0;
            lastSeenUnitIndex = null;
            lastSeenAdSeq = null;
            lastSeenBatchIndex = null;
            adPassesCommitted = 0;
            maxStepInBatchShown = 0;
            maxDisplayTotalShown = deterministicPerImage;
            tilePreGapBaseline = null;
            tilesBankedThisGap = 0;
            tilePhaseActive = false;
            currentTileTotal = 0;
        };

        // Race guard: discards a straggler poll's result once the job is done.
        let jobFinished = false;

        // Self-rescheduling timeout at the Generation Polling Rate, or the background rate while hidden. The finally block in pollProgressOnce() reschedules on every exit path.
        const onProgressVisibilityChange = () => {
            if (!document.hidden && !jobFinished && !sig.aborted) {
                // Poll immediately when returning to the foreground.
                BgTimer.clear(progressPollTimeout);
                pollProgressOnce();
            }
        };
        progressVisibilityHandler = onProgressVisibilityChange;
        document.addEventListener('visibilitychange', onProgressVisibilityChange);

        // Makes a second call while one is running a no-op.
        let pollInFlight = false;
        // Failed polls in a row, and idle polls after this job started (the result is on its way).
        let pollFailures = 0, pollCount = 0, lastPollStage = '';
        let idleSince = 0;
        // Whether a poll has shown this job running.
        let serverSawJob = false;
        // Live Preview: the step the last check reported, and the step of the last frame downloaded. Forge sends the
        // latest frame with every check, so one is only asked for when the step has moved on since the last.
        let previewSeenStep = '', previewFrameStep = null;
        // This job's state for the preview endpoint (fetchInternalPreview()).
        const previewEndpoint = { taskId: newPreviewTaskId(), lastId: -1, unknown: 0, off: false, jobRunning: () => thisJobConfirmedStarted };

        async function pollProgressOnce() {
            if (jobFinished || pollInFlight || sig.aborted) return;
            pollInFlight = true;
            try {
                // No preview image unless Live Preview is on and its area could be seen.
                const livePreviewActive = document.getElementById('livePreviewCheck')?.checked === true && livePreviewAreaVisible(job.mode);
                const viaEndpoint = !internalPreviewOff && !previewEndpoint.off;
                // Frames come with this check only when the preview endpoint isn't being used.
                const wantFrame = livePreviewActive && !viaEndpoint && previewSeenStep !== previewFrameStep;
                if (!onForgeHost()) return;
                const progressUrl = wantFrame
                    ? `${HOST}/sdapi/v1/progress`
                    : `${HOST}/sdapi/v1/progress?skip_current_image=true`;
                const { data } = await timedFetch(progressUrl, { headers: getHeaders() }, 10000, sig, true);
                if (jobFinished || sig.aborted) return; // finished while the fetch was in flight
                if (pollFailures) dlog(`progress check working again after ${pollFailures} failure(s)`);
                pollFailures = 0;
                // Logged on the first check, each new stage and every tenth check.
                const stage = `${data.state?.sampling_steps}|${data.state?.job_no}|${data.state?.job}`;
                if (++pollCount % 10 === 1 || stage !== lastPollStage) dlog(`progress check ${pollCount}: ${Math.round((data.progress || 0) * 100)}%, step ${data.state?.sampling_step}/${data.state?.sampling_steps}, ${data.state?.job || 'idle'}`);
                lastPollStage = stage;
                previewSeenStep = `${stage}|${data.state?.sampling_step}`;
                if (wantFrame) previewFrameStep = previewSeenStep;
                if (livePreviewActive && window.DataUsage) DataUsage.markLive('gen');
                if (wantFrame && data.current_image) {
                    updateLivePreviewImage(data.current_image);
                    lpFrames++;
                }
                // Via the preview endpoint: asked once the step has moved on, and again each check until the new frame is in.
                if (livePreviewActive && viaEndpoint && previewSeenStep !== previewFrameStep) {
                    const got = await fetchInternalPreview(previewEndpoint, sig);
                    if (jobFinished || sig.aborted) return;
                    if (got === 'frame' || got === 'none') previewFrameStep = previewSeenStep;
                    if (got === 'frame') lpFrames++;
                }
                const bridge = await fetchBridgeStatus();
                const adSinceSeq = adBridgeSeq;
                adBridgeSeq = livePreviewFrameSeq;
                if (jobFinished || sig.aborted) return;
                const state = data.state || {};
                jobAbort.serverBusy = !!state.job;
                if (state.job) serverSawJob = jobAbort.serverSawJob = true;
                // Server idle after this job ran: the image is done and still downloading. Not while the step count is still
                // going up: Forge can report idle while sampling (5).
                const stillStepping = typeof state.sampling_step === 'number' && lastIdleStep !== null && state.sampling_step > lastIdleStep && state.sampling_step < (state.sampling_steps || 0);
                lastIdleStep = typeof state.sampling_step === 'number' ? state.sampling_step : null;
                if (thisJobConfirmedStarted && state.job === '' && !stillStepping) {
                    if (!idleSince) idleSince = Date.now();
                    if (Date.now() - idleSince >= DOWNLOADING_LABEL_DELAY_MS) {
                        btn.innerText = 'DOWNLOADING...';
                        return;
                    }
                } else {
                    idleSince = 0;
                }
                const hasJobInfo = typeof state.job_no === 'number'
                    && typeof state.sampling_step === 'number'
                    && typeof state.sampling_steps === 'number'
                    && state.sampling_steps > 0;

                let currentStepInBatch, displayTotal;
                let displayTotalIsBridgeConfirmed = false; // lets the global clamp below correct downward once real data replaces a guess

                if (hasJobInfo) {
                    if (!thisJobConfirmedStarted) {
                        // Rejects a poll that is already at its finish line (the previous job's final state) even if the total matches.
                        const looksAlreadyComplete = state.sampling_step >= state.sampling_steps;
                        // Rejects a poll with an empty state.job (Forge's idle signature). Kept separate from hasJobInfo, which also gates the deadline fallback.
                        const looksIdle = state.job === '';
                        // Two deadlines: positively identified leftovers (idle or finished) use the long one; a mere total mismatch uses the short one.
                        const looksStrongStale = looksAlreadyComplete || looksIdle;
                        const stillWaitingOnLeftovers = looksStrongStale
                            ? Date.now() < thisJobStrongStaleDeadline
                            : (state.sampling_steps !== knownPhaseTotals[0] && Date.now() < thisJobConfirmationDeadline);
                        const rising = !!unconfirmedPrev && state.sampling_steps === unconfirmedPrev.steps
                            && state.sampling_step > unconfirmedPrev.step && !looksAlreadyComplete;
                        unconfirmedPrev = { step: state.sampling_step, steps: state.sampling_steps };
                        if (rising && stillWaitingOnLeftovers) dlog(`progress confirmed by the step count going up (${state.sampling_step}/${state.sampling_steps}${looksIdle ? ', Forge says idle' : ''})`);
                        if (stillWaitingOnLeftovers && !rising) {
                            // Possibly stale data: don't adopt it as the baseline, and wait for a genuine poll until the relevant deadline passes (1.5s for a mismatch, 120s for idle/finished leftovers).
                            // The button shows "SETTLING..." meanwhile.
                            btn.innerText = 'SETTLING...';
                            return;
                        }
                        thisJobConfirmedStarted = true;
                    }
                    // A new pass is detected by job_no changing, sampling_step dropping substantially, or sampling_steps changing while job_no stays the same.
                    const droppedSubstantially = lastSamplingStep !== -1 && (lastSamplingStep - state.sampling_step) >= 5;
                    const totalChanged = !suppressTotalChangedUntilProgress && lastPassTotal !== 0 && state.sampling_steps !== lastPassTotal;
                    const jobNoChanged = state.job_no !== lastJobNo;
                    const isNewPass = jobNoChanged || (state.job_no === lastJobNo && (droppedSubstantially || totalChanged));
                    if (jobNoChanged) suppressTotalChangedUntilProgress = true;
                    // A genuine image boundary resets to a fresh per-image display ("Batch N/M - Step X/Y"), since Forge's boundary signals are inconsistent.
                    if (isNewPass) {
                        if (lastJobNo !== -1 && job.skipAdvance === currentBatchNumber) {
                            // The skipped image ends here, whatever phase it was in.
                            job.skipAdvance = null;
                            pendingBoundaryCheck = false;
                            if (currentBatchNumber < nIterCount) startNewBatch();
                        } else if (lastJobNo !== -1) {
                            // Banks any tiled-upscale contribution (visible only through the bridge) into the permanent accumulator, so the next phase continues from it. Includes a still-active tile phase, just in case.
                            if (tilePhaseActive) tilesBankedThisGap += currentTileTotal;
                            if (tilesBankedThisGap > 0) {
                                accumulatedKnownSteps += tilesBankedThisGap;
                                tilesBankedThisGap = 0;
                            }
                            tilePreGapBaseline = null;
                            tilePhaseActive = false;
                            currentTileTotal = 0;
                            // Commits the pass that just ended before resetting for the one starting now.
                            if (phaseIndex < knownPhaseTotals.length) {
                                // Known phase (base/Hi-Res): committed as finished only if it was watched running (phaseSawInFlight). Otherwise the real job is replacing a baseline that was never its own, so it re-baselines without advancing phaseIndex.
                                if (phaseSawInFlight) {
                                    accumulatedKnownSteps += knownPhaseTotals[phaseIndex];
                                    phaseIndex++;
                                }
                            } else if (adetailerEnabled && currentAdJobSeenProgress) {
                                // An ADetailer phase that showed real progress: commit it.
                                adPassesCommitted++;
                                adCommittedSteps += adStepsOf(lastSeenUnitIndex);
                            }
                            // ADetailer disabled, or an ADetailer-range phase that never showed progress (phantom final phase): not counted.
                            if (phaseIndex >= knownPhaseTotals.length && nIterCount > 1 && currentBatchNumber < nIterCount) {
                                // Image-boundary reset, capped by currentBatchNumber at the genuine boundaries possible between nIterCount images. Only when nIterCount > 1.
                                if (jobNoChanged) {
                                    // Forge's sampling_steps can echo the just-ended pass for a few polls after a job_no change, so wait for real non-zero progress within the new job_no.
                                    pendingBoundaryCheck = true;
                                } else if (state.sampling_steps === knownPhaseTotals[0]) {
                                    // droppedSubstantially or totalChanged already confirm sampling_steps changed: trust immediately.
                                    startNewBatch();
                                }
                            } else {
                                // Nothing to defer for this transition: clear any stale pending check.
                                pendingBoundaryCheck = false;
                            }
                        }
                        lastJobNo = state.job_no;
                        currentAdJobSeenProgress = false; // reset for the new phase
                        phaseSawInFlight = false; // ...and for this one too: a new phase hasn't been watched yet
                    } else if (pendingBoundaryCheck && state.sampling_step >= 1) {
                        // Real progress made within the same job_no: sampling_steps is now settled.
                        pendingBoundaryCheck = false;
                        if (phaseIndex >= knownPhaseTotals.length && nIterCount > 1 && currentBatchNumber < nIterCount && state.sampling_steps === knownPhaseTotals[0]) {
                            startNewBatch();
                        }
                    }
                    // Mid-sampling: at least one step done and not yet finished.
                    if (state.sampling_step >= 1 && state.sampling_step < state.sampling_steps) {
                        phaseSawInFlight = true;
                    }
                    if (state.sampling_step >= 1) {
                        currentAdJobSeenProgress = true;
                        suppressTotalChangedUntilProgress = false;
                    }
                    lastPassTotal = state.sampling_steps;
                    lastSamplingStep = state.sampling_step;

                    // Known phases use their configured total. Further growth counts only if ADetailer is enabled (spurious extra phases are ignored). ADetailer passes use steps * denoising_strength as an estimate.
                    let currentStepFromKnown = accumulatedKnownSteps;
                    let totalFromKnown = accumulatedKnownSteps;
                    if (phaseIndex < knownPhaseTotals.length) {
                        const currentPhaseTotal = knownPhaseTotals[phaseIndex];
                        currentStepFromKnown += Math.min(state.sampling_step, currentPhaseTotal);
                        totalFromKnown += currentPhaseTotal;
                        currentStepInBatch = currentStepFromKnown;
                        displayTotal = totalFromKnown;
                    } else if (adetailerEnabled) {
                        if (bridge && !bridge.errors?.length && bridge.adetailer?.active && typeof bridge.adetailer.count === 'number' && typeof bridge.adetailer.unit_index === 'number') {
                            // A change in unit_index or batch_index means new data (batch_index covers jobs spanning several image slots in one base pass). null falls back to unit_index.
                            const batchIndexKnown = typeof bridge.adetailer.batch_index === 'number';
                            // Bridge 1.6.7+: seq, one more per detection (one pass can detect once per class).
                            const seqKnown = typeof bridge.adetailer.seq === 'number';
                            const isGenuinelyNew = lastSeenUnitIndex !== bridge.adetailer.unit_index
                                || (batchIndexKnown && lastSeenBatchIndex !== bridge.adetailer.batch_index)
                                || (seqKnown && lastSeenAdSeq !== null && lastSeenAdSeq !== bridge.adetailer.seq);
                            if (seqKnown) lastSeenAdSeq = bridge.adetailer.seq;
                            if (isGenuinelyNew) adArea = null;
                            adBoxNow = typeof bridge.adetailer.box === 'number' ? bridge.adetailer.box : null;
                            adPassCfgNow = adArgs.filter(u => u && typeof u === 'object')[bridge.adetailer.unit_index] || null;
                            if (Array.isArray(bridge.adetailer.order) && bridge.adetailer.order.length) {
                                const cfgNow = adArgs.filter(u => u && typeof u === 'object')[bridge.adetailer.unit_index];
                                adArea = { order: bridge.adetailer.order, box: bridge.adetailer.box, counts: Array.isArray(bridge.adetailer.counts) ? bridge.adetailer.counts : null, invert: !!(cfgNow && cfgNow.ad_mask_merge_invert === 'Merge and Invert'), model: cfgNow && cfgNow.ad_model, img: currentBatchNumber };
                            }
                            if (isGenuinelyNew) {
                                lastSeenUnitIndex = bridge.adetailer.unit_index;
                                if (batchIndexKnown) lastSeenBatchIndex = bridge.adetailer.batch_index;
                                // The passes only (ADetailer Ultimate's list also holds skip img2img before them).
                                const enabledUnits = adArgs.filter(u => u && typeof u === 'object');
                                const unitConfig = enabledUnits[bridge.adetailer.unit_index];
                                // Merge / Merge and Invert (ad_mask_merge_invert) combine all detections in a unit into one mask, so they cost one pass. Only the total needs this; adPassesCommitted counts observed transitions.
                                const mergeActive = unitConfig && unitConfig.ad_mask_merge_invert !== 'None';
                                // Passes are capped by Max Masks first, then collapsed to one by merge. The toast keeps the raw detected count.
                                const processedCount = adetailerProcessedCount(bridge.adetailer.count, unitConfig);
                                adDetectionsInJob = (adDetectionsInJob || 0) + bridge.adetailer.count;
                                if (adFoundImage !== currentBatchNumber) { adFound = {}; adFoundImage = currentBatchNumber; }
                                const found = bridge.adetailer.count > 0 && guessAdetailerLabel(unitConfig?.ad_model);
                                // ADetailer Ultimate (bridge 1.6.7+): the class of each box, ahead of the guess from the file name.
                                const byClass = bridge.adetailer.count > 0 ? adetailerClassCounts(bridge.adetailer.classes, unitConfig?.ad_model) : null;
                                if (byClass) byClass.forEach(c => { (adFound[c.lab.singular] = adFound[c.lab.singular] || { lab: c.lab, n: 0 }).n += c.n; });
                                else if (found) (adFound[found.singular] = adFound[found.singular] || { lab: found, n: 0 }).n += bridge.adetailer.count;
                                adLast = byClass ? { n: bridge.adetailer.count, text: adetailerClassText(byClass) } : found ? { lab: found, n: bridge.adetailer.count } : null;
                                adCumulativeCount += mergeActive ? Math.min(1, processedCount) : processedCount;
                                adCumulativeSteps += (mergeActive ? Math.min(1, processedCount) : processedCount) * adStepsOf(bridge.adetailer.unit_index);
                                // Skipped while hidden: queued toasts would all play on returning to the app.
                                if (bridge.adetailer.count > 0 && Toast && !document.hidden && byClass) {
                                    adToastSoon(`${adetailerClassText(byClass)} detected`, livePreviewActive, adSinceSeq);
                                } else if (bridge.adetailer.count > 0 && Toast && !document.hidden) {
                                    const label = guessAdetailerLabel(unitConfig?.ad_model);
                                    if (label) {
                                        const noun = bridge.adetailer.count === 1 ? label.singular : label.plural;
                                        adToastSoon(`${bridge.adetailer.count} ${noun} detected`, livePreviewActive, adSinceSeq);
                                    }
                                }
                            }
                        }
                        const adCommittedTotal = adCommittedSteps;
                        const adNow = adStepsOf(lastSeenUnitIndex);
                        const currentPassContribution = currentAdJobSeenProgress ? Math.min(state.sampling_step, adNow) : 0;
                        currentStepInBatch = accumulatedKnownSteps + adCommittedTotal + currentPassContribution;
                        // Once the bridge reports a real count for this image, trust it over the cruder pass-counting estimate.
                        let adDisplayTotal = adCumulativeCount > 0
                            ? adCumulativeSteps
                            : adCommittedTotal + (currentAdJobSeenProgress ? adNow : 0);
                        displayTotal = accumulatedKnownSteps + adDisplayTotal;
                        displayTotalIsBridgeConfirmed = adCumulativeCount > 0;
                        // Never show more than 100% when the trusted bridge total is below the pass-built numerator.
                        currentStepInBatch = Math.min(currentStepInBatch, displayTotal);
                    } else {
                        currentStepInBatch = accumulatedKnownSteps;
                        displayTotal = accumulatedKnownSteps;
                    }
                } else if (data.progress > 0) {
                    // Fallback with no per-job state yet (e.g. model still loading): scaled against the current batch's base+Hi-Res total only.
                    // None before Forge reports sampling steps (LoRAs and prompt still being prepared): SETTLING... stays.
                    const rawStep = data.state && data.state.sampling_steps > 0 ? Math.round(data.progress * deterministicPerImage) : 0;
                    maxStepShown = Math.min(Math.max(maxStepShown, rawStep), deterministicPerImage);
                    currentStepInBatch = maxStepShown;
                    displayTotal = deterministicPerImage;
                } else {
                    if (btn.innerText.includes("Step")) {
                        if (!isBatch) updateBatchNotification("Finalizing...", false, "");
                    }
                    return;
                }

                // Numerator never shrinks. The total follows the same rule except once the bridge confirms a real number, which may correct it downward.
                maxStepInBatchShown = Math.max(maxStepInBatchShown, currentStepInBatch);
                currentStepInBatch = maxStepInBatchShown;
                if (displayTotalIsBridgeConfirmed) {
                    maxDisplayTotalShown = displayTotal;
                    // Caps the numerator at the corrected total, and corrects the persistent tracker too.
                    currentStepInBatch = Math.min(currentStepInBatch, maxDisplayTotalShown);
                    maxStepInBatchShown = currentStepInBatch;
                } else {
                    maxDisplayTotalShown = Math.max(maxDisplayTotalShown, displayTotal);
                    displayTotal = maxDisplayTotalShown;
                }

                if (bridge && !bridge.errors?.length && bridge.upscale?.active && typeof bridge.upscale.current === 'number' && typeof bridge.upscale.total === 'number') {
                    if (!tilePhaseActive) {
                        // A new tile phase started: the first this gap, or a later image's in a batch_size>1 job.
                        tilePhaseActive = true;
                        if (tilePreGapBaseline === null) {
                            // Only the first tile phase in a gap sets the baseline; later ones count from it plus tilesBankedThisGap.
                            tilePreGapBaseline = maxStepInBatchShown;
                        }
                        currentTileTotal = bridge.upscale.total;
                        maxDisplayTotalShown += currentTileTotal;
                        displayTotal = maxDisplayTotalShown;
                        if (Toast) Toast.show({ text: `Added ${currentTileTotal} upscale tile steps`, duration: 'short' });
                    } else if (bridge.upscale.total !== currentTileTotal) {
                        // Total changed mid-phase: adjust the denominator by the difference.
                        maxDisplayTotalShown += (bridge.upscale.total - currentTileTotal);
                        displayTotal = maxDisplayTotalShown;
                        currentTileTotal = bridge.upscale.total;
                    }
                    const tileAdjustedStep = tilePreGapBaseline + tilesBankedThisGap + bridge.upscale.current;
                    currentStepInBatch = Math.max(currentStepInBatch, tileAdjustedStep);
                    maxStepInBatchShown = currentStepInBatch;
                } else if (tilePhaseActive) {
                    // Tile phase ended: bank its full declared total, since the bridge can go inactive before reporting the last tile or two.
                    tilesBankedThisGap += currentTileTotal;
                    currentTileTotal = 0;
                    currentStepInBatch = Math.max(currentStepInBatch, tilePreGapBaseline + tilesBankedThisGap);
                    maxStepInBatchShown = currentStepInBatch;
                    tilePhaseActive = false;
                }

                const msg = `Step ${currentStepInBatch} / ${displayTotal}`;
                // Literal line break rather than relying on word wrap.
                const batchLabel = nIterCount > 1 ? `Batch ${currentBatchNumber}/${nIterCount}\n` : job.splitOf ? `Batch ${job.splitOf[0]}/${job.splitOf[1]}\n` : '';

                // Compares the full message, and appends a "still working" hint when the same message repeats for several polls.
                if (msg !== lastShownMsg) {
                    lastMsgChangedAt = Date.now();
                    lastShownMsg = msg;
                }
                // Without the bridge there is no tile count. A stall at the base/Hi-Res boundary with a model upscaler is shown plainly rather than folded into a guessed step count.
                const stalledAtHrBoundary = Date.now() - lastMsgChangedAt >= STALL_MS_BEFORE_INDICATOR && currentStepInBatch >= MIN_STEP_BEFORE_STALL_INDICATOR;
                const likelyTilePhase = !bridge && phaseIndex === 0 && job.payload.enable_hr && job.payload.hr_upscaler && !job.payload.hr_upscaler.startsWith('Latent');
                let displayMsg = msg;
                // Stalled while ADetailer runs a pass with its own checkpoint: Forge is loading a checkpoint (the pass's, or the
                // job's back after it). Forge's progress still shows the last pass here, so the bridge's pass is what counts.
                const adUnitNow = bridge && !bridge.errors?.length && bridge.adetailer?.active && typeof bridge.adetailer.unit_index === 'number'
                    ? adArgs.filter(u => u && typeof u === 'object')[bridge.adetailer.unit_index] : null;
                const ckKey = t => typeof checkpointConfigKey === 'function' ? checkpointConfigKey(t) : String(t || '');
                const loadingPassModel = !!adUnitNow && !!adUnitNow.ad_use_checkpoint && !!adUnitNow.ad_checkpoint && ckKey(adUnitNow.ad_checkpoint) !== ckKey(job.modelTitle);
                if (stalledAtHrBoundary && likelyTilePhase) {
                    displayMsg = 'UPSCALING...';
                } else if (stalledAtHrBoundary) {
                    // In a batch it replaces the step line, as UPSCALING... does, so the label stays two lines.
                    // Full screen (Live Preview): on a line of its own, so the label stays readable (white-space: pre there).
                    displayMsg = batchLabel ? (loadingPassModel ? 'LOADING MODEL...' : 'PROCESSING...')
                        : `${msg}${btn.classList.contains('lp-fs-gen') ? '\n' : ' '}(${loadingPassModel ? 'Loading model' : 'Processing'}...)`;
                }
                // Nothing done yet (Forge still loading or preparing): SETTLING..., not "Step 0".
                const genLabel = currentStepInBatch === 0 && completedBatchesStepsSoFar === 0 ? 'SETTLING...' : batchLabel + displayMsg;
                // 2nd row: the ADetailer area when there is more than one to follow (not over SETTLING, a batch's 2 rows, or
                // a stall's (PROCESSING...) / (LOADING MODEL...), which take the row over).
                let areaRows = null;
                if (genLabel !== 'SETTLING...' && !batchLabel && !stalledAtHrBoundary && phaseIndex >= knownPhaseTotals.length) {
                    if (adArea && adArea.img === currentBatchNumber) areaRows = adetailerAreaRow(adArea.order, adArea.box, adArea.counts, adArea.invert, adArea.model);
                    else if (adLast && adLast.lab && adFoundImage === currentBatchNumber && bridge?.adetailer?.active) {
                        const n = adetailerProcessedCount(adLast.n, adPassCfgNow);
                        const merged = adPassCfgNow && adPassCfgNow.ad_mask_merge_invert && adPassCfgNow.ad_mask_merge_invert !== 'None';
                        if (n > 1 && !merged && typeof adBoxNow === 'number') areaRows = [`${adLast.lab.singular} ${Math.min(adBoxNow + 1, n)}/${n}`];
                        else if (n > 1 && merged && adPassCfgNow.ad_mask_merge_invert === 'Merge') areaRows = [`${n} ${adLast.lab.plural}`];
                    }
                }
                // A new area shows once its redraw does: its sampling started (the step count restarted) and, with Live
                // Preview on, a frame came after that.
                if (areaRows) {
                    const key = areaRows.join('\u0001');
                    if (areaShown && areaShown.key === key) areaPend = null;
                    else {
                        // Measured from the check before this one, so a redraw that started with this check counts.
                        if (!areaPend || areaPend.key !== key) areaPend = { key, rows: areaRows, job: areaPrev.job, step: areaPrev.step, from: null };
                        // Started: a new job, the step count gone back, or nothing sampled yet when it was set up (the first
                        // area can run in the detection's job, from step 0).
                        if (areaPend.from === null && (state.job_no !== areaPend.job || (state.sampling_step || 0) < areaPend.step || areaPend.step === 0)) areaPend.from = lpFrames;
                        if (areaPend.from !== null && (state.sampling_step || 0) >= 1 && (!livePreviewActive || lpFrames > areaPend.from)) { areaShown = { key, rows: areaRows }; areaPend = null; }
                    }
                    areaRows = areaShown ? areaShown.rows : null;
                } else { areaShown = null; areaPend = null; }
                areaPrev = { job: state.job_no, step: state.sampling_step || 0 };
                if (!areaRows) btn.innerText = genLabel;
                else setGenBtnRows(btn, genLabel, areaRows.map(t => `[${t}]`));
                // The job queue needs the whole-job total, so earlier images' contributions are added back to the per-image display.
                lastDisplayTotal = completedBatchesStepsSoFar + displayTotal;

                if (isBatch) {
                    const actualTotal = currentBatchProgress + completedBatchesStepsSoFar + currentStepInBatch;
                    // totalBatchSteps (globals.js) is the deterministic whole-queue total. queueADetailerGrowthCarried adds the real ADetailer growth of finished jobs and thisJobADetailerGrowth that of the current job, keeping the total in lockstep.
                    const thisJobADetailerGrowth = Math.max(0, (completedBatchesStepsSoFar + displayTotal) - (currentBatchNumber * deterministicPerImage));
                    let batchTotalDisplay = totalBatchSteps + queueADetailerGrowthCarried + thisJobADetailerGrowth;
                    maxBatchTotalShown = Math.max(maxBatchTotalShown, batchTotalDisplay);
                    batchTotalDisplay = maxBatchTotalShown;
                    document.getElementById('queueProgressText').innerText = `${actualTotal} / ${batchTotalDisplay} Steps`;
                    // With ADetailer working (after the known phases), the image in the batch it's on (Resolver Bridge's batch_index).
                    const adOn = adetailerEnabled && phaseIndex >= knownPhaseTotals.length && typeof lastSeenBatchIndex === 'number' ? lastSeenBatchIndex : null;
                    if (window.QueueUI) QueueUI.progress(completedBatchesStepsSoFar + currentStepInBatch, completedBatchesStepsSoFar + displayTotal + (nIterCount - currentBatchNumber) * deterministicPerImage, currentBatchNumber, queueState.ongoing[0], adOn);
                    updateBatchNotification(`Queue ${queueJobsDone + 1}/${queueJobsDone + queueState.ongoing.length}`, false, `${actualTotal} / ${batchTotalDisplay}${adNote()}`);
                } else {
                    updateBatchNotification(nIterCount > 1 ? `${notificationLabel(job)} ${currentBatchNumber}/${nIterCount}` : job.splitOf ? `${notificationLabel(job)} ${job.splitOf[0]}/${job.splitOf[1]}` : notificationLabel(job), false, msg + adNote());
                }
            } catch (e) {
                jobAbort.serverBusy = false;
                // Shown after a few failed polls; the next good poll replaces it.
                if (!jobFinished && e.name !== 'AbortError') { dlog('progress check failed: ' + e.message); runDiag('progress check failed'); }
                if (!jobFinished && e.name !== 'AbortError' && ++pollFailures >= 3) btn.innerText = 'RECONNECTING...';
            } finally {
                pollInFlight = false;
                if (!jobFinished && !sig.aborted) {
                    // Shares the user-configurable polling rate with the upscale poll (Settings > Generation Polling Rate).
                    const delay = document.hidden ? getBackgroundPollingRate() : getGenerationPollingRate();
                    progressPollTimeout = BgTimer.set(pollProgressOnce, delay);
                }
            }
        }
        progressPollTimeout = BgTimer.set(pollProgressOnce, getGenerationPollingRate());

        const endpoint = job.mode === 'inp' ? '/sdapi/v1/img2img' : '/sdapi/v1/txt2img';

        // Resent only if the server never started it, so it can't generate twice.
        let res;
        for (let sendAttempt = 0; ; sendAttempt++) {
            checkForgeHost();
            jobAbort.requestSent = true;
            dlog(`request sent${sendAttempt ? ` (resend ${sendAttempt})` : ''}`);
            try {
                // Native replies give no sign of downloading, so ABORT's grace period allows for them.
                jobAbort.replyPending = !!(window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.CapacitorHttp);
                res = await fetch(`${HOST}${endpoint}`, {
                    method: 'POST',
                    headers: getHeaders(),
                    // The ID lets the preview endpoint find this job (fetchInternalPreview()); the stored payload is left as it is.
                    // Commas beside BREAK left out (payloadForForge(), utils.js).
                    body: JSON.stringify({ ...payloadForForge(job.payload), force_task_id: previewEndpoint.taskId, ...livePreviewJobSettings(job.payload) }),
                    signal: sig,
                    preferNative: true
                }).finally(() => { jobAbort.replyPending = false; });
                jobAbort.responseStarted = true;
                dlog(`reply ${res.status}`);
            } catch (e) {
                dlog('request failed: ' + e.message);
                if (sig.aborted) throw makeAbortError();
                checkForgeHost();
                if (sendAttempt < 3 && !serverSawJob && !thisJobConfirmedStarted && await serverLooksIdle(sig)) {
                    await abortableSleep(1500 * (sendAttempt + 1), sig);
                    continue;
                }
                throw connectionLostError(serverSawJob || thisJobConfirmedStarted
                    ? "The connection dropped while the server was working on this image, so it couldn't be collected. Check your connection and try again."
                    : "Couldn't send the job to the server: " + e.message);
            }
            break;
        }

        BgTimer.clear(progressPollTimeout);
        document.removeEventListener('visibilitychange', progressVisibilityHandler);
        jobFinished = true;
        adToastFlush();
        adToastLetGo();
        // On success the last live-preview frame stays on screen until the first real image is shown (addResult()). A failed response clears it at once; finally{} clears it on any other exit.
        if (!res.ok) {
            if (typeof clearLivePreviewImage === 'function') clearLivePreviewImage();
            // Gateway/tunnel timeouts (e.g. Cloudflare 524): the reply is lost.
            if (res.status === 502 || res.status === 504 || (res.status >= 520 && res.status <= 527)) {
                throw new Error(`The connection to the server timed out (error ${res.status}), so the image couldn't be collected.`);
            }
            const why = await forgeReason(res);
            throw new Error(`Server Error ${res.status}${why ? `: ${why}` : ''}`);
        }

        // Recorded only after a real success.
        lastGeneratedLoraSet = thisJobLoraSet;
        lastGeneratedMode = job.mode;
        // Remembers which main tab last generated, for boot.js to restore.
        if (['xl', 'flux', 'qwen', 'anima', 'krea'].includes(job.mode)) localStorage.setItem('bojroLastGenTab', job.mode);

        if (window.DataUsage) DataUsage.addSteps('gen', lastDisplayTotal);
        let data;
        try {
            data = await res.json();
        } catch (e) {
            if (sig.aborted) throw makeAbortError();
            throw connectionLostError("The image was generated, but the connection dropped while downloading it.");
        }
        if (isBatch) {
            currentBatchProgress += lastDisplayTotal;
            // Carries this job's final ADetailer growth forward for the next job.
            queueADetailerGrowthCarried += Math.max(0, lastDisplayTotal - (nIterCount * deterministicPerImage));
        }

        dlog(`${data.images ? data.images.length : 0} image(s) received`);
        if ((!data.images || !data.images.length) && !sig.aborted && typeof Toast !== 'undefined') Toast.show({ text: 'Forge sent back no image', duration: 'long' });
        if (data.images) {
            const expectedImages = (job.payload.batch_size || 1) * (job.payload.n_iter || 1);
            // Skipped images (SKIP) are left out; the batch grid is then not made.
            if (job.skippedIters && job.skippedIters.size && data.images.length === expectedImages) {
                const per = job.payload.batch_size || 1;
                data.images = data.images.filter((_, i) => !job.skippedIters.has(Math.floor(i / per) + 1));
            }

            // Shown first; the History save (saveImageToDBInBackground(), utils.js) runs behind it.
            const jobBadges = galleryBadgesFor(job, adDetectionsInJob);
            const sourceUrl = job.payload.init_images && job.payload.init_images[0] ? base64ToDataUrl(job.payload.init_images[0]) : null;
            // This job's queue card, held here: the batch grid arrives after the job ends, when queueThumbJob is the next job.
            const thumbJob = queueThumbJob;
            const addResult = (finalB64, isGrid) => {
                const saved = saveImageToDBInBackground(finalB64, null, isGrid ? null : jobBadges, isGrid ? null : job.wcPicks);
                if (isBatch && thumbJob && window.QueueUI) QueueUI.thumb(thumbJob, finalB64, saved, isGrid);
                if (sourceUrl && !isGrid && window.ViewerCompare) ViewerCompare.remember(finalB64, sourceUrl);
                // Its before image kept with it in History (beforestore.js): fetched now, while Resolver Bridge has it.
                if (!isGrid && window.BeforeStore) BeforeStore.keep(saved, finalB64, sourceUrl);

                const img = document.createElement('img');
                img.src = finalB64;
                img.className = 'gen-result';
                setImageSizeFromPng(img, finalB64);
                // Loaded straight away, not lazily: it's kept hidden until decoded (below), and a hidden lazy image never loads.
                img.loading = "eager";
                img.dataset.dbId = '';
                if (!isGrid && jobBadges.length) img.dataset.badges = jobBadges.join(',');
                if (isGrid) img.dataset.grid = '1';
                saved.then(newId => { img.dataset.dbId = newId != null ? String(newId) : ''; });
                img.onclick = async () => {
                    // Usually already saved; otherwise wait so the viewer gets the image's History id.
                    await saved;
                    // Gathers every image in this results gallery so the fullscreen viewer can cycle through them.
                    const allImgs = Array.from(gal.querySelectorAll('.gen-result'));
                    const items = allImgs.map(el => ({
                        id: el.dataset.dbId ? parseInt(el.dataset.dbId) : null,
                        data: resultFullSrc(el),
                        domElement: el
                    }));
                    window.openFullscreen(items, allImgs.indexOf(img));
                };
                // Not on a grid: it has no seed of its own. Inpaint / img2img results send to the Upscaler instead.
                if (!isGrid) attachLongPress(img, isInpaintJob ? sendResultToUpscaler : sendSeedFromResultImage);

                if (gal.firstChild) gal.insertBefore(img, gal.firstChild);
                else gal.appendChild(img);
                trimResultStrip(gal);
                // Kept out of sight until it's decoded, then shown in the same frame the last live frame goes (not for the grid,
                // which can land after the next queued job has started); shown half-drawn, it flashed. Shown anyway after 1.5s.
                img.style.display = 'none';
                let shown = false;
                if (!isGrid) resultRevealsPending++;
                const reveal = () => {
                    if (shown) return;
                    shown = true;
                    requestAnimationFrame(() => {
                        img.style.display = '';
                        stripCopyLater(img, finalB64, gal);
                        if (isGrid) {
                            if (gridForViewer === gal) { gridForViewer = null; clearTimeout(gridForViewerTimer); openResultInViewer(img); }
                            return;
                        }
                        resultRevealsPending--;
                        // Live Preview full screen: with another Queue job to come it stays, showing this result until that
                        // job's frames; otherwise the newest result (a batch's last) opens in the viewer once all are shown.
                        const lpStays = lpFullscreenReturn && ((isBatch && queueState.ongoing.length > 1) || (!isAborting && job.splitOf && job.splitOf[0] < job.splitOf[1]));
                        if (lpStays) document.getElementById('lpFsImage').src = finalB64;
                        else if (lpFullscreenReturn) resultCentreGal = gal;
                        if (typeof clearLivePreviewImage === 'function') clearLivePreviewImage(lpStays);
                        if (resultCentreGal === gal && !resultRevealsPending) {
                            resultCentreGal = null;
                            const newest = gal.querySelector('.gen-result:not([data-grid])');
                            // The batch's grid on its way: it opens when it lands (the newest image if it doesn't within 5s).
                            const gridComing = newest && job.gridMaxEdge > 0 && !isAborting && (job._gridSink ? !!(job.splitOf && job.splitOf[0] === job.splitOf[1] && job._gridSink.imgs.length >= 2) : expectedImages > 1 && data.images.length === expectedImages);
                            if (gridComing) {
                                gridForViewer = gal;
                                viewerComing = true;
                                clearTimeout(gridForViewerTimer);
                                gridForViewerTimer = setTimeout(() => { if (gridForViewer === gal) { gridForViewer = null; openResultInViewer(newest); } }, 5000);
                            } else openResultInViewer(newest);
                        }
                    });
                };
                (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(reveal);
                BgTimer.set(reveal, 1500);
                const autoDl = document.getElementById('autoDlCheck');
                if (autoDl && autoDl.checked) saveToMobileGallery(finalB64);
            };

            if (data.images.length) window.ImageFormat?.checkResult(data.images[0]);
            for (const b64 of data.images) {
                addResult(base64ToDataUrl(b64), false);
            }
            // Part of a batch made one image per request: its images go to the batch's own grid (finishSplitGrid).
            if (job._gridSink) { data.images.forEach(b => job._gridSink.imgs.push(base64ToDataUrl(b))); job._gridSink.add = addResult; }
            if (window.DataUsage && data.images.length) DataUsage.addImages('gen', data.images.length, base64ToDataUrl(data.images[0]));

            // Show & Download Batch Grids: Forge was asked for no grid, so one is built here from the received images (see batchGridsEnabled(), utils.js), only when exactly the expected number came back. Not awaited, so the job and queue don't wait; added when ready.
            if (!job._gridSink && job.gridMaxEdge > 0 && expectedImages > 1 && data.images.length === expectedImages) {
                const gridSources = data.images.map(base64ToDataUrl);
                (async () => {
                    try {
                        const gridUrl = await buildLocalBatchGrid(gridSources, job.gridMaxEdge);
                        if (gridUrl) addResult(gridUrl, true);
                    } catch (err) {
                        console.warn('Could not build the batch grid:', err);
                    }
                })();
            }
        }
    } catch (e) {
        throw e;
    } finally {
        dlog('job end');
        // Skipped, with the next image of its set to come: the last frame stays until that image's arrives.
        const frameStays = !sig.aborted && job.splitOf && job.splitOf[0] < job.splitOf[1] && job.skippedIters && job.skippedIters.size > 0;
        // Live Preview full screen stays open between a batch's images.
        const moreToCome = !sig.aborted && !isAborting && !!job.splitOf && job.splitOf[0] < job.splitOf[1];
        const lpBetween = moreToCome && !!lpFullscreenReturn;
        if (skipState && skipState.job === job) { skipState = null; paintSkip(); }
        activeJobs.delete(jobAbort);
        // Also stops any poll still in flight from relabelling the button.
        jobAbort.abort();
        if (progressPollTimeout) BgTimer.clear(progressPollTimeout);
        if (progressVisibilityHandler) document.removeEventListener('visibilitychange', progressVisibilityHandler);
        // No stale in-progress frame outlives the job; a result still decoding clears it when it's shown (addResult()).
        if (!resultRevealsPending && !frameStays && typeof clearLivePreviewImage === 'function') clearLivePreviewImage(lpBetween);
        spinner.style.display = 'none';
        afterLpFullscreen(btn, () => {
            btn.disabled = false;
            // --- NEO HOOK: BUTTON TEXT ---
            // Another image of the batch to come: its batch line and SETTLING... until it starts.
            btn.innerText = moreToCome && !isAborting ? `Batch ${job.splitOf[0] + 1}/${job.splitOf[1]}\nSETTLING...` : getGenerateButtonLabel(currentMode);
            runJobButtons.delete(btnId);
            refreshBusyButtons();
        });
    }
}

// -----------------------------------------------------------
// GALLERY RENDERER
// -----------------------------------------------------------

// True while a loadGallery() call waits on pending saves; a second call shares the queued reload.
let galleryReloadQueued = false;
// Only the latest load swaps its grid in.
let galleryLoadSeq = 0;
// Waiting for the next grid swap (loadGallery(onShown)).
const galleryShownCallbacks = [];
// History's grid is rebuilt in the background once new images are saved and the app is idle, so it opens up to date.
let galleryRefreshQueued = false;
// A tile per image, kept between rebuilds (loadGallery): a batch saving images one by one rebuilt the page each time,
// making and decoding every thumbnail again (History lagged while a batch ran). Unchanged tiles are moved into the new
// page as they are; only new or changed ones are made. Holds the page on show only.
const galleryTiles = new Map();
function scheduleGalleryRefresh() {
    // History not on show: nothing to do now (opening it loads it).
    const gv = document.getElementById('view-gal');
    if (gv && gv.classList.contains('hidden')) return;
    if (galleryRefreshQueued) return;
    galleryRefreshQueued = true;
    const run = () => { galleryRefreshQueued = false; window.loadGallery(); };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 5000 });
    else setTimeout(run, 1000);
}

// onShown runs as the new grid is swapped in (in the same step), or straight away if there's nothing to load.
window.loadGallery = function(onShown, fresh = false) {
    const grid = document.getElementById('savedGalleryGrid');
    if (!grid) { if (onShown) onShown(); return; }
    // Results are shown before they are saved (saveImageToDBInBackground(), utils.js), so wait for pending saves first.
    if (imageSavesPending > 0) {
        if (onShown) galleryShownCallbacks.push(onShown);
        if (!galleryReloadQueued) {
            galleryReloadQueued = true;
            imageSaveChain.then(() => { galleryReloadQueued = false; window.loadGallery(null, true); });
        }
        return;
    }
    if (onShown) galleryShownCallbacks.push(onShown);
    const shown = () => galleryShownCallbacks.splice(0).forEach(f => { try { f(); } catch (e) { console.error(e); } });
    const paginationRow = document.getElementById('galleryPaginationRow');
    if (!db) { shown(); return; }
    const seq = ++galleryLoadSeq;
    // The light copy (gallerylite.js), made once for galleries saved before it; the full store if it can't be had.
    const note = text => { grid.innerHTML = `<div class="empty-note" style="margin-top:20px;grid-column:1/-1;">${text}</div>`; };
    const lite = window.GalleryLite ? GalleryLite.list((i, n) => { if (seq === galleryLoadSeq) note(`Preparing History... ${i} / ${n}`); }, fresh) : Promise.resolve(null);
    lite.then(list => {
        if (seq !== galleryLoadSeq) return;
        if (list) { GalleryLite.logMemory(list.length); show(list); return; }
        db.transaction(["images"], "readonly").objectStore("images").getAll().onsuccess = e => show(e.target.result);
    });
    const show = async imgs => {
        if (seq !== galleryLoadSeq) return;
        if (imgs && window.GalleryDates) imgs = GalleryDates.byTime(imgs);
        // ★: favourites only (galleryfavs.js).
        const favOnly = !!(window.GalleryFavs && GalleryFavs.only());
        if (window.GalleryFavs && imgs) {
            imgs = GalleryFavs.filter(imgs);
            if (favOnly && !imgs.length) {
                if (paginationRow) paginationRow.classList.add('hidden');
                grid.innerHTML = '<div class="empty-note" style="margin-top:20px;grid-column:1/-1;">Empty.</div>';
                allGalleryImagesData = [];
                shown();
                return;
            }
        }
        if (window.HistorySearch && HistorySearch.active() && imgs && imgs.length) {
            imgs = (await HistorySearch.filter(imgs.slice().reverse())).reverse();
            if (seq !== galleryLoadSeq) return;
            if (!imgs.length) {
                if (paginationRow) paginationRow.classList.add('hidden');
                grid.innerHTML = '<div class="empty-note" style="margin-top:20px;grid-column:1/-1;">No matches.</div>';
                allGalleryImagesData = [];
                shown();
                return;
            }
        }

        // Built off-screen and swapped in atomically.
        const newContent = document.createDocumentFragment();

        if (!imgs || imgs.length === 0) {
            const emptyMsg = document.createElement('div');
            emptyMsg.className = 'empty-note';
            emptyMsg.style.cssText = 'margin-top:20px;grid-column:1/-1;';
            emptyMsg.textContent = 'Empty.';
            newContent.appendChild(emptyMsg);
            if (paginationRow) paginationRow.classList.add('hidden');
            grid.innerHTML = "";
            grid.appendChild(newContent);
            shown();
            // DELETE ALL is greyed out when the gallery is empty (set on both branches since this re-runs on every load).
            const clearAllBtn = document.getElementById('galClearAllBtn');
            if (clearAllBtn) clearAllBtn.disabled = true;
            // Pagination stays hidden when the gallery is empty.
            return;
        }
        const clearAllBtn = document.getElementById('galClearAllBtn');
        if (clearAllBtn) clearAllBtn.disabled = false;

        const reversed = imgs.reverse();
        // The full all-pages dataset for the fullscreen viewer's cross-page navigation.
        allGalleryImagesData = reversed;
        const totalPages = Math.ceil(reversed.length / galleryPerPage());
        if (galleryPage < 1) galleryPage = 1;
        if (galleryPage > totalPages) galleryPage = totalPages;

        const start = (galleryPage - 1) * galleryPerPage();
        const end = start + galleryPerPage();
        const pageItems = reversed.slice(start, end);
        const thumbs = [];
        // Favourites are one group, without date sections.
        const dateSections = window.GalleryDates && !favOnly ? GalleryDates.sections(pageItems) : null;

        const badgesOffKey = [...galleryBadgesOff()].sort().join(',');
        const keep = new Set(), placeholders = [];
        pageItems.forEach((item, index) => {
            // The same image, thumbnail and badges as on the page before: its tile as it is (selection and star brought
            // up to date).
            const tileKey = [item.thumbnail ? item.thumbnail.length + ':' + item.thumbnail.slice(-48) : String((item.data || '').length), item.fmt || item.jpg, (item.badges || []).join(','), item.upscale ? 'UP' : '', item.video ? 'V' : '', badgesOffKey].join('|');
            const old = galleryTiles.get(item.id);
            keep.add(item.id);
            if (old && old.key === tileKey) {
                const c = old.el, sel = isSelectionMode && selectedImageIds.has(item.id);
                c.classList.toggle('gal-selected', sel);
                const tk = c.querySelector('.gal-tick'); if (tk) tk.classList.toggle('hidden', !sel);
                if (window.GalleryFavs) { const st = c.querySelector('.gal-fav'); if (st) st.replaceWith(GalleryFavs.star(item.id)); }
                if (dateSections) dateSections.before(item, newContent);
                // It stays on the page on show until the swap (a placeholder holds its place here).
                const ph = document.createComment('tile');
                ph._tile = c; placeholders.push(ph);
                newContent.appendChild(ph);
                return;
            }
            const container = document.createElement('div');
            container.style.position = 'relative';
            const img = document.createElement('img');
            // The small thumbnail (generateThumbnail(), utils.js); the full image only if there's none.
            img.src = item.thumbnail || item.data;
            // The viewer's full image starts loading as the finger goes down.
            if (item.video) {
                const play = document.createElement('span');
                play.className = 'cn-video-play';
                play.textContent = '▶';
                container.appendChild(play);
                img.alt = 'Play ' + item.video.name;
            } else if (window.GalleryLite) img.addEventListener('pointerdown', () => GalleryLite.prefetch(item.id), { passive: true });
            img.className = 'gal-thumb';
            // A long press (and slide) is selection's: not Android's image drag.
            img.draggable = false;
            // Decoded before the grid is swapped in (below), so the page appears with its thumbnails.
            img.loading = 'eager';
            img.decoding = 'sync';
            thumbs.push(img);
            // Its place on the page when tapped (a kept tile moves when new images come in).
            img.onclick = () => {
                if (isSelectionMode) toggleSelectionForId(item.id, container);
                else { const at = [...(container.parentNode || grid).querySelectorAll(':scope > [data-id]')].indexOf(container); window.openFullscreenFromGallery(at < 0 ? index : at); }
            };
            // Long press: selection mode with this image selected; sliding on selects a run (galleryDragSelect).
            attachLongPress(img, () => {
                // Already selecting and this one's selected: the press (and slide) unselects instead.
                const unselect = isSelectionMode && selectedImageIds.has(item.id);
                if (!isSelectionMode) window.toggleGallerySelectionMode();
                galleryDragSelect.start(container, unselect);
            });
            const tick = document.createElement('div');
            tick.className = 'gal-tick hidden';
            // Selection-mode circle.
            const ring = document.createElement('div');
            ring.className = 'gal-select-ring';
            container.appendChild(img);
            container.appendChild(ring);
            container.appendChild(tick);
            if (window.GalleryFavs) container.appendChild(GalleryFavs.star(item.id));
            // Gallery badges: the format (JPG / PNG / WEBP), HR, INP/IMG, AD, CN, FC, UP; each can be turned off (Config >
            // Interface > Gallery badges). A light copy from before formats were noted knows only JPEG or not (PNG then).
            const fmt = item.fmt || (item.jpg !== undefined ? (item.jpg ? 'jpg' : 'png') : ({ 'image/jpeg': 'jpg', 'image/webp': 'webp' }[imageMimeFromBase64(item.data || '')] || 'png'));
            const badgesOff = galleryBadgesOff();
            const badgeNames = [...(item.badges || []), ...(item.upscale ? ['UP'] : []), fmt.toUpperCase()].filter(n => !badgesOff.has(n));
            const badgeOrder = ['JPG', 'PNG', 'WEBP', 'HR', 'INP', 'IMG', 'AD', 'CN', 'FC', 'UP'];
            if (!item.video && badgeNames.length) {
                const badgeRow = document.createElement('div');
                badgeRow.className = 'gal-badges';
                badgeOrder.filter(n => badgeNames.includes(n)).forEach(n => {
                    const b = document.createElement('div');
                    b.className = 'gal-badge gal-badge-' + n.toLowerCase();
                    b.textContent = n;
                    badgeRow.appendChild(b);
                });
                container.appendChild(badgeRow);
            }
            // Keeps a selection across page changes.
            if (isSelectionMode && selectedImageIds.has(item.id)) {
                tick.classList.remove('hidden');
                container.classList.add('gal-selected');
            }
            container.dataset.id = item.id;
            galleryTiles.set(item.id, { el: container, key: tileKey });
            if (dateSections) dateSections.before(item, newContent);
            newContent.appendChild(container);
        });
        // Tiles kept for this page only.
        [...galleryTiles.keys()].forEach(id => { if (!keep.has(id)) galleryTiles.delete(id); });

        const ready = i => new Promise(r => { if (i.complete && i.naturalWidth) r(); else { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); } })
            .then(() => (i.decode ? i.decode() : null)).catch(() => {});
        await Promise.race([
            Promise.all(thumbs.map(ready)),
            new Promise(r => setTimeout(r, 3000))
        ]);
        if (seq !== galleryLoadSeq) return;
        placeholders.forEach(ph => ph.replaceWith(ph._tile));
        // Atomic swap of the grid.
        grid.innerHTML = "";
        grid.appendChild(newContent);
        shown();

        document.getElementById('pageIndicator').textContent = `${galleryPage} / ${totalPages}`;
        document.getElementById('prevPageBtn').disabled = galleryPage === 1;
        document.getElementById('nextPageBtn').disabled = galleryPage === totalPages;
        lucide.createIcons();
        // Pagination is revealed only when there is more than one page.
        if (paginationRow) paginationRow.classList.toggle('hidden', totalPages <= 1);
        // The page controls' place follows the new page.
        placeGalleryControls();
        updateGallerySelectAll();
    }
}

// Saved on blur, at least 1; stays on the page holding the current first image.
window.saveGalleryPerPage = function(el) {
    const typed = parseInt(el.value, 10);
    const n = isNaN(typed) ? DEFAULT_ITEMS_PER_PAGE : Math.max(1, typed);
    el.value = n;
    const firstShown = (galleryPage - 1) * galleryPerPage();
    localStorage.setItem('bojroGalleryPerPage', String(n));
    galleryPage = Math.floor(firstShown / n) + 1;
    loadGallery();
};

window.changeGalleryPage = function(dir) {
    galleryPage += dir;
    // At the top of the new page, once it's shown.
    loadGallery(() => window.scrollTo({ top: 0, behavior: 'instant' }));
};

// Page controls floating above the dock while the ones under the grid are off screen.
(function () {
    let float = null, queued = false, dockEl = null;
    const arrow = d => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="currentColor"/></svg>`;
    function build() {
        float = document.createElement('div');
        float.id = 'galFloatPager';
        float.className = 'gal-float-pager hidden';
        float.innerHTML = `<button type="button" class="btn-small gal-page-btn" data-d="-1" aria-label="Previous page">${arrow('M16 4 6 12l10 8z')}</button>` +
            `<span class="gal-float-num"></span><button type="button" class="btn-small gal-page-btn" data-d="1" aria-label="Next page">${arrow('m8 4 10 8-10 8z')}</button>`;
        float.querySelectorAll('button').forEach(b => { b.onclick = () => changeGalleryPage(+b.dataset.d); });
        document.body.appendChild(float);
    }
    function paint() {
        queued = false;
        if (!dockEl || !dockEl.isConnected) dockEl = document.querySelector('.glass-dock');
        const view = document.getElementById('view-gal'), rows = document.getElementById('galleryPaginationRow'), dock = dockEl;
        if (!view || !rows || !dock) return;
        if (!float) build();
        const d = dock.getBoundingClientRect(), r = rows.getBoundingClientRect();
        const show = !!view.getClientRects().length && !rows.classList.contains('hidden')
            && (r.top > d.top - 4 || r.bottom < 0);
        // Written only when it changes: a write each frame made every scroll frame lay the page out again.
        if (float.classList.contains('hidden') === show) float.classList.toggle('hidden', !show);
        if (!show) return;
        const bottom = `${Math.round(window.innerHeight - d.top + 10)}px`, num = document.getElementById('pageIndicator')?.textContent || '';
        if (float.style.bottom !== bottom) float.style.bottom = bottom;
        const nb = float.querySelector('.gal-float-num');
        if (nb.textContent !== num) nb.textContent = num;
        const [p, b] = [document.getElementById('prevPageBtn'), document.getElementById('nextPageBtn')];
        const [fp, fb] = [float.querySelector('[data-d="-1"]'), float.querySelector('[data-d="1"]')];
        if (fp.disabled !== !!(p && p.disabled)) fp.disabled = !!(p && p.disabled);
        if (fb.disabled !== !!(b && b.disabled)) fb.disabled = !!(b && b.disabled);
    }
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    document.addEventListener('DOMContentLoaded', () => {
        // History's own changes (a tab switch, a page drawn, the page number); windows sit above it anyway.
        const view = document.getElementById('view-gal');
        if (view) new MutationObserver(queue).observe(view, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style'] });
    });
    window.paintGalleryFloatPager = queue;
})();

// Gallery badges turned off (Config > Interface > Gallery badges): PNG at first; all, if the old switch was off.
const GALLERY_BADGES = [['AD', 'ADetailer found something'], ['CN', 'ControlNet'], ['FC', 'Forge Couple'], ['HR', 'Hi-Res Fix'], ['IMG', 'img2img'],
    ['INP', 'Inpaint'], ['JPG', 'JPEG image'], ['PNG', 'PNG image'], ['UP', 'Upscaled'], ['WEBP', 'WEBP image']];
let badgesOffSeen = null;
function galleryBadgesOff() {
    const a = localStorage.getItem('bojroGalleryBadgeOff'), b = localStorage.getItem('bojroGalleryBadgesOff');
    if (badgesOffSeen && badgesOffSeen.a === a && badgesOffSeen.b === b) return new Set(badgesOffSeen.set);
    let set = null;
    try {
        const v = JSON.parse(a);
        if (Array.isArray(v)) set = new Set(v);
    } catch (e) {}
    if (!set) set = new Set(b === 'true' ? GALLERY_BADGES.map(x => x[0]) : ['PNG']);
    badgesOffSeen = { a, b, set };
    return new Set(set);
}
window.openGalleryBadges = function() {
    document.getElementById('galleryBadgesModal')?.remove();
    const off = galleryBadgesOff();
    const m = document.createElement('div');
    m.id = 'galleryBadgesModal';
    m.className = 'modal';
    m.innerHTML = `<div class="modal-content"><div class="modal-header"><h3>Gallery Badges</h3><div style="display:flex; gap:8px; align-items:center;"><button type="button" class="close-btn" aria-label="Close">×</button></div></div>
        <div class="col" style="gap: 4px;">${GALLERY_BADGES.map(([n, d]) => `<div class="gb-row"><label class="gb-name" for="gb-${n}"><span class="gal-badge">${n}</span><span>${d}</span></label><input type="checkbox" id="gb-${n}" class="bojro-switch" data-b="${n}"${off.has(n) ? '' : ' checked'}></div>`).join('')}</div></div>`;
    const close = () => m.remove();
    m.querySelector('.close-btn').onclick = close;
    let down = false;
    m.addEventListener('pointerdown', e => { down = e.target === m; });
    m.addEventListener('click', e => { if (down && e.target === m) close(); down = false; });
    m.querySelectorAll('input[data-b]').forEach(i => {
        i.onchange = () => {
            const now = galleryBadgesOff();
            if (i.checked) now.delete(i.dataset.b); else now.add(i.dataset.b);
            try { localStorage.setItem('bojroGalleryBadgeOff', JSON.stringify([...now])); } catch (e) {}
            if (typeof window.loadGallery === 'function' && !document.getElementById('view-gal')?.classList.contains('hidden')) window.loadGallery();
        };
    });
    document.body.appendChild(m);
};

// A thumbnail's badges go smaller only when they don't fit on one line.
function fitGalleryBadges() {
    document.querySelectorAll('#savedGalleryGrid .gal-badges').forEach(row => {
        row.classList.remove('compact');
        if (row.scrollWidth > row.clientWidth + 0.5) row.classList.add('compact');
    });
}

// A short page is stretched so its page controls sit just above the dock; a long one keeps them under its last row.
function placeGalleryControls() {
    const view = document.getElementById('view-gal');
    const rows = document.getElementById('galleryPaginationRow');
    const dock = document.querySelector('.glass-dock');
    if (!view || !rows || !dock || !view.getClientRects().length) return;
    fitGalleryBadges();
    const grid = document.getElementById('savedGalleryGrid');
    const header = document.getElementById('galClearAllBtn')?.closest('.row');
    view.style.minHeight = '';
    if (grid) grid.style.marginBottom = '';
    if (header) header.style.marginBottom = '10px'; // its inline value
    if (rows.classList.contains('hidden')) return;
    const d = dock.getBoundingClientRect();
    const gap = Math.max(12, Math.round(window.innerWidth - d.right));
    let line = d.top - gap;
    const top = view.getBoundingClientRect().top + window.scrollY;
    // The dock's room under the page can exceed the space under the line, making a page that fits scroll; the line comes
    // up by the difference, measured with the page held to the screen's height.
    view.style.minHeight = `${Math.max(0, Math.round(line - top))}px`;
    const room = document.documentElement.scrollHeight - (rows.getBoundingClientRect().bottom + window.scrollY);
    const extra = Math.ceil(room - (window.innerHeight - line));
    if (extra > 0 && extra <= 40) line -= extra;
    view.style.minHeight = `${Math.max(0, Math.round(line - top))}px`;
    // Up to 20px too long: the 10px gaps above the controls, then under the header, shrink so it fits.
    const over = Math.round(rows.getBoundingClientRect().bottom + window.scrollY - line);
    if (grid && header && over > 0 && over <= 20) {
        grid.style.marginBottom = `${Math.max(0, 10 - over)}px`;
        header.style.marginBottom = `${10 - Math.max(0, over - 10)}px`;
    }
}
window.addEventListener('resize', () => placeGalleryControls());
if (typeof ResizeObserver === 'function') {
    let queued = false;
    const ro = new ResizeObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; placeGalleryControls(); });
    });
    // The grid, the header row (it changes for selection) and the dock.
    [document.getElementById('savedGalleryGrid'), document.getElementById('galClearAllBtn')?.closest('.row'), document.querySelector('.glass-dock')]
        .forEach(el => { if (el) ro.observe(el); });
}
// The selection bar over the dock while selecting.
function setGallerySelectBar(on) {
    document.getElementById('galSelectBar')?.classList.toggle('hidden', !on);
    document.querySelector('.glass-dock')?.classList.toggle('selecting', on);
    // The header's select-all circle first, as it can change the page's layout.
    updateGallerySelectAll();
    placeGalleryControls();
}

// Selection mode starts with a long press on a thumbnail, and ends with CANCEL, back, leaving History or deleting.
window.toggleGallerySelectionMode = function() {
    isSelectionMode = !isSelectionMode;
    const clearBtn = document.getElementById('galClearAllBtn');

    if (isSelectionMode) {
        document.getElementById('savedGalleryGrid')?.classList.add('selecting');
        // DELETE ALL gives way to the select-all circle.
        if(clearBtn) clearBtn.style.display = 'none';
        document.getElementById('galSearchBtn')?.classList.add('hidden');
        document.getElementById('galDateBtn')?.classList.add('hidden');
        document.getElementById('galFavBtn')?.classList.add('hidden');
    } else {
        selectedImageIds.clear();
        document.getElementById('savedGalleryGrid')?.classList.remove('selecting');
        document.querySelectorAll('.gal-tick').forEach(t => t.classList.add('hidden'));
        document.querySelectorAll('#savedGalleryGrid .gal-selected').forEach(c => c.classList.remove('gal-selected'));
        updateDeleteBtn();
        if(clearBtn) clearBtn.style.display = '';
        document.getElementById('galSearchBtn')?.classList.remove('hidden');
        document.getElementById('galDateBtn')?.classList.remove('hidden');
        document.getElementById('galFavBtn')?.classList.remove('hidden');
    }
    // Placed once the header has changed for selection.
    setGallerySelectBar(isSelectionMode);
}

window.toggleSelectionForId = function(id, container) {
    const tick = container.querySelector('.gal-tick');
    if (selectedImageIds.has(id)) {
        selectedImageIds.delete(id);
        tick.classList.add('hidden');
        container.classList.remove('gal-selected');
    } else {
        selectedImageIds.add(id);
        tick.classList.remove('hidden');
        container.classList.add('gal-selected');
    }
    // Select-all and a drag paint once when they're done; the SAVED marks don't change with the selection.
    if (gallerySelBatch) return;
    updateDeleteBtn();
    updateGallerySelectAll(false);
}
let gallerySelBatch = 0;
function gallerySelectMany(fn) {
    gallerySelBatch++;
    try { fn(); } finally { gallerySelBatch--; }
    updateDeleteBtn();
    updateGallerySelectAll(false);
}
// Long press and slide selects every image from the pressed one to the one under the finger, in reading order;
// going back unticks what this slide added. The page scrolls near the top or bottom.
const galleryDragSelect = (() => {
    let drag = null, scrollRaf = 0, lastY = 0, lastX = 0;
    const grid = () => document.getElementById('savedGalleryGrid');
    const cellAt = (x, y) => {
        const el = document.elementFromPoint(x, y);
        const c = el && el.closest && el.closest('#savedGalleryGrid > div[data-id]');
        return c || null;
    };
    function apply() {
        if (!drag) return;
        const c = cellAt(lastX, lastY);
        if (!c) return;
        const cells = galleryPageCells();
        const a = cells.indexOf(drag.from), b = cells.indexOf(c);
        if (a < 0 || b < 0) return;
        const lo = Math.min(a, b), hi = Math.max(a, b);
        // A run selects, or unselects if it started on a selected image; what it changed goes back as the finger retreats.
        gallerySelectMany(() => cells.forEach((cell, i) => {
            const id = +cell.dataset.id;
            const inRun = i >= lo && i <= hi;
            const isSel = selectedImageIds.has(id);
            if (inRun && isSel === drag.unselect) { toggleSelectionForId(id, cell); drag.changed.add(id); }
            else if (!inRun && drag.changed.has(id)) { toggleSelectionForId(id, cell); drag.changed.delete(id); }
        }));
    }
    function autoScroll() {
        scrollRaf = 0;
        if (!drag) return;
        const dock = document.querySelector('.glass-dock')?.getBoundingClientRect().top ?? window.innerHeight;
        const EDGE = 60;
        let dy = 0;
        if (lastY < EDGE) dy = -Math.ceil((EDGE - lastY) / 4);
        else if (lastY > dock - EDGE) dy = Math.ceil((lastY - (dock - EDGE)) / 4);
        if (dy) { window.scrollBy(0, dy); apply(); scrollRaf = requestAnimationFrame(autoScroll); }
    }
    // While selecting, a sideways swipe from a thumbnail starts a run; a vertical one scrolls.
    let pending = null;
    document.addEventListener('touchstart', e => {
        // A run left over from a touch whose end never arrived doesn't outlive the next one.
        if (drag && e.touches.length === 1) end();
        pending = null;
        if (!isSelectionMode || e.touches.length !== 1) return;
        const t = e.touches[0];
        const cell = e.target.closest && e.target.closest('#savedGalleryGrid > div[data-id]');
        if (cell) pending = { cell, x: t.clientX, y: t.clientY };
    }, { capture: true, passive: true });
    function move(e) {
        if (!drag && pending && e.touches.length === 1) {
            const t = e.touches[0];
            const dx = t.clientX - pending.x, dy = t.clientY - pending.y;
            if (Math.hypot(dx, dy) >= 10) {
                const cell = pending.cell;
                pending = null;
                lastX = t.clientX; lastY = t.clientY;
                if (Math.abs(dx) > Math.abs(dy) && isSelectionMode) {
                    drag = { from: cell, unselect: selectedImageIds.has(+cell.dataset.id), changed: new Set() };
                    apply();
                }
            }
        }
        if (!drag) return;
        const t = e.touches[0];
        if (!t) return;
        if (e.cancelable) e.preventDefault(); // the slide selects; the page doesn't scroll under it
        lastX = t.clientX; lastY = t.clientY;
        apply();
        if (!scrollRaf) scrollRaf = requestAnimationFrame(autoScroll);
    }
    function end() {
        drag = null;
        pending = null;
        if (scrollRaf) cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
    }
    document.addEventListener('touchmove', move, { passive: false, capture: true });
    document.addEventListener('touchend', end, { capture: true });
    document.addEventListener('touchcancel', end, { capture: true });
    // Nothing native (an image drag, a context menu) takes over a press in the grid.
    ['dragstart', 'contextmenu'].forEach(t => document.addEventListener(t, e => {
        if (e.target && e.target.closest && e.target.closest('#savedGalleryGrid')) e.preventDefault();
    }, true));
    return {
        start(cell, unselect) {
            const g = grid();
            if (!g || !cell || !g.contains(cell)) return;
            drag = { from: cell, unselect: !!unselect, changed: new Set() };
            const r = cell.getBoundingClientRect();
            lastX = r.left + r.width / 2; lastY = r.top + r.height / 2;
            apply();
        }
    };
})();

// The select-all circle is filled when every image on the page is selected (by it or one by one).
function galleryPageCells() {
    return [...document.querySelectorAll('#savedGalleryGrid > div[data-id]')];
}
function updateGallerySelectAll(marks = true) {
    const el = document.getElementById('galSelectAll');
    if (!el) return;
    el.classList.toggle('hidden', !isSelectionMode);
    document.getElementById('galSelectHeadCount')?.classList.toggle('hidden', !isSelectionMode);
    if (marks) paintSavedMarks();
    const cells = galleryPageCells();
    const all = isSelectionMode && cells.length > 0 && cells.every(c => selectedImageIds.has(+c.dataset.id));
    el.classList.toggle('all', all);
    el.querySelector('.gal-tick')?.classList.toggle('hidden', !all);
}
// Selects every image on the page, or unselects them all if they all are; selection mode stays on either way.
window.toggleGallerySelectAll = function() {
    const cells = galleryPageCells();
    const all = cells.length > 0 && cells.every(c => selectedImageIds.has(+c.dataset.id));
    gallerySelectMany(() => cells.forEach(c => { if (selectedImageIds.has(+c.dataset.id) === all) toggleSelectionForId(+c.dataset.id, c); }));
};

window.updateDeleteBtn = function() {
    document.getElementById('galSelectHeadCount').textContent = `${selectedImageIds.size} selected`;
    document.getElementById('galDownloadBtn').disabled = !selectedImageIds.size;
    const share = document.getElementById('galShareBtn');
    if (share) share.disabled = !selectedImageIds.size;
    // Nothing selected: nothing to delete.
    document.getElementById('galDeleteBtn').disabled = !selectedImageIds.size;
    if (window.GalleryFavs) GalleryFavs.paintSelect();
}

// SAVED along the bottom of images already saved to the device, while selecting.
let savedMarkSeq = 0;
async function paintSavedMarks() {
    const seq = ++savedMarkSeq;
    const clear = () => document.querySelectorAll('#savedGalleryGrid .gal-saved-mark').forEach(m => m.remove());
    if (!isSelectionMode || !window.GalleryLite || !GalleryLite.keyOf) { clear(); return; }
    const saved = new Set(savedImageKeys());
    const cells = galleryPageCells();
    const keys = saved.size ? await Promise.all(cells.map(c => GalleryLite.keyOf(+c.dataset.id))) : [];
    if (seq !== savedMarkSeq) return;
    if (!isSelectionMode) { clear(); return; }
    // Only where it changes.
    cells.forEach((cell, i) => {
        const on = !!(keys[i] && saved.has(keys[i])), mark = cell.querySelector('.gal-saved-mark');
        if (on && !mark) {
            const m = document.createElement('div');
            m.className = 'gal-saved-mark';
            m.textContent = 'SAVED';
            cell.appendChild(m);
        } else if (!on && mark) mark.remove();
    });
}
// DOWNLOAD: the selected images to the device; ones already there are shown first, ticked, to untick.
window.downloadSelectedImages = async function() {
    if (!selectedImageIds.size || !window.GalleryLite) return;
    const ids = [...selectedImageIds];
    const saved = new Set(savedImageKeys());
    const keys = await Promise.all(ids.map(id => GalleryLite.keyOf(id)));
    const already = ids.filter((id, i) => keys[i] && saved.has(keys[i]));
    let skip = new Set();
    if (already.length) {
        const grid = document.createElement('div');
        grid.className = 'gal-dl-grid';
        const thumbs = new Map([...document.querySelectorAll('#savedGalleryGrid > div[data-id]')].map(c => [+c.dataset.id, c.querySelector('img') && c.querySelector('img').src]));
        already.forEach(id => {
            const t = document.createElement('div');
            t.className = 'gal-dl-tile on';
            t.innerHTML = `<img alt="" src="${thumbs.get(id) || ''}"><span class="gal-dl-tick"></span><div class="gal-saved-mark">SAVED</div>`;
            t.onclick = () => { t.classList.toggle('on'); if (t.classList.contains('on')) skip.delete(id); else skip.add(id); };
            grid.appendChild(t);
        });
        const n = ids.length, k = already.length;
        const ok = await window.appConfirm(`${k === n ? (k === 1 ? 'It is' : 'They are all') : `${k} of the ${n} are`} already saved on your device. Untick any you don't want saved again.`, { title: 'Already Saved', okText: 'DOWNLOAD', extra: grid });
        if (!ok) return;
    }
    const todo = ids.filter(id => !skip.has(id));
    let n = 0;
    for (const id of todo) {
        if (allGalleryImagesData.some(item => item.id === id && item.video)) {
            if ((await ComfyVideo.historyAction(id,true))?.cancelled) break;
            continue;
        }
        const data = await GalleryLite.load(id);
        if (data && await saveToMobileGallery(data, 'bojro', '', null, true)) n++;
    }
    // One toast for them all (the app; a browser shows its own downloads).
    if (n && window.Capacitor && window.Capacitor.isNative && typeof Toast !== 'undefined') Toast.show({ text: n === 1 ? 'Image saved' : `${n} images saved`, duration: 'short' });
    toggleGallerySelectionMode();
};

// Config > History & Results > Delete originals on the PC (bridge 1.6.0): the images Forge saved with the same
// generation info, recycled when they're deleted here (the viewer's trash, selection's DELETE), or deleted for good
// with Config > Interface > Delete permanently.
const originalsOn = () => localStorage.getItem('bojroDelOriginals') === 'true';
// Each image's generation info (and seed), read before it leaves History.
async function originalsOf(ids) {
    if (!originalsOn() || !(window.ForgeSys && ForgeSys.has && ForgeSys.has('1.6.0')) || !db) return null;
    const recs = await Promise.all(ids.map(id => new Promise(res => {
        try { const r = db.transaction(['images'], 'readonly').objectStore('images').get(id); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); }
        catch (e) { res(null); }
    })));
    const out = [];
    for (const rec of recs) {
        if (!rec || !rec.data) continue;
        try {
            const params = await readPngMetadata(await (await fetch(rec.data)).blob());
            if (params) out.push({ params, seed: (params.match(/Seed:\s*(-?\d+)/) || [])[1] || '' });
        } catch (e) {}
    }
    return out;
}
function deleteOriginals(items) {
    if (!items || !items.length) return;
    // Delete permanently (Config > Interface) also covers these, when the PC allows permanent deletion (bridge 1.8).
    const permanent = localStorage.getItem('bojroCivDelPerm') === 'true' && !!window.ForgeAuth?.allowed('permanentDelete');
    ForgeSys.call('outputs/delete', { items, permanent }, 60000)
        .then(r => { if (typeof dlog === 'function') dlog(`originals on the PC deleted: ${(r && r.deleted) || 0} of ${items.length}${r && r.files && r.files.length ? ` (${r.files.join(', ')})` : ''}`); })
        .catch(e => { if (typeof Toast !== 'undefined') Toast.show({ text: `Couldn't delete the original on the PC: ${e.message || e}`, duration: 'long' }); });
}
window.setDeleteOriginals = async function(sw) {
    if (sw.checked && !(window.ForgeSys && ForgeSys.has && ForgeSys.has('1.6.0'))) {
        sw.checked = false;
        await window.appAlert('Pair with Resolver Bridge in Config > Connection first.', { title: 'Delete Originals' });
        return;
    }
    localStorage.setItem('bojroDelOriginals', sw.checked ? 'true' : 'false');
};

window.deleteSelectedImages = async function() {
    if (selectedImageIds.size === 0) return;
    // The dialog stays up until the grid without them is ready, then goes as it's swapped in.
    const sel = [...selectedImageIds], n = sel.length;
    // Favourites only with Include N favourites ticked; the title counts what would go.
    const favs = window.GalleryFavs ? GalleryFavs.ids() : new Set(), k = sel.filter(id => favs.has(id)).length;
    const titleOf = withFavs => { const m = withFavs ? n : n - k; return `Delete ${m} item${m === 1 ? '' : 's'}?`; };
    const box = document.getElementById('appConfirmCheck'), okBtn = document.getElementById('appConfirmOkBtn');
    const onShow = () => {
        if (!k || !box) return;
        const paint = () => { document.getElementById('appConfirmTitle').textContent = titleOf(box.checked); okBtn.disabled = !box.checked && n === k; };
        box.onchange = paint;
        paint();
    };
    const confirmed = await window.appConfirm('', { title: titleOf(false), okText: 'DELETE', danger: true, keepOpenOnOk: true, onShow, checkbox: k ? `Include ${k} favorite${k === 1 ? '' : 's'}` : undefined });
    const withFavs = !k || window.appConfirmChecked();
    if (box) box.onchange = null;
    if (!confirmed) { if (okBtn) okBtn.disabled = false; return; }
    const gone = withFavs ? sel : sel.filter(id => !favs.has(id));
    const originals = await originalsOf(gone);
    if (k && withFavs && window.GalleryFavs) { const left = GalleryFavs.ids(); gone.forEach(id => left.delete(id)); GalleryFavs.save(left); }
    let closed = false;
    const close = () => { if (!closed) { closed = true; window.closeAppConfirm(); } };
    setTimeout(close, 3000); // never left up
    const tx = db.transaction(["images"], "readwrite");
    const store = tx.objectStore("images");
    gone.forEach(id => store.delete(id));
    tx.onerror = tx.onabort = close;
    tx.oncomplete = () => {
        deleteOriginals(originals);
        gone.forEach(id => window.removeFromGenResultsById(id));
        loadGallery(() => {
            close();
            // Reuses toggleGallerySelectionMode()'s exit branch.
            if (isSelectionMode) window.toggleGallerySelectionMode();
        });
    };
}

// The selected images through the share sheet at once: each is put in the share folder in turn (native,
// ResolverDevicePlugin.shareStage), then one sheet for them all.
window.shareSelectedImages = async function() {
    const ids = [...selectedImageIds];
    if (!ids.length) return;
    const device = window.Capacitor?.Plugins?.ResolverDevice;
    const HOLD = `Preparing ${ids.length} item${ids.length === 1 ? '' : 's'}...`;
    if (ids.length > 2 && typeof Toast !== 'undefined') Toast.show({ text: HOLD, duration: 'hold' });
    try {
        const files = [], names = new Set();
        for (let i = 0; i < ids.length; i++) {
            const rec = await new Promise(res => {
                try {
                    const q = db.transaction(['images'], 'readonly').objectStore('images').get(ids[i]);
                    q.onsuccess = () => res(q.result || null);
                    q.onerror = () => res(null);
                } catch (e) { res(null); }
            });
            if (rec?.video) {
                if (rec.video.file) await window.Capacitor.Plugins.ComfyVideo.stageShare({file:rec.video.file,reset:!files.length});
                files.push({blob:rec.videoBlob,name:rec.video.name,video:true,mime:rec.videoBlob?.type || 'video/*'});
                continue;
            }
            const data = rec && rec.data;
            if (!data) continue;
            let name = typeof buildOutputFileName === 'function' ? await buildOutputFileName(data, 'bojro', '', null) : `bojro-${ids[i]}.png`;
            // Two with the same name would overwrite each other in the share folder.
            if (names.has(name)) name = name.replace(/(\.[a-z0-9]+)?$/i, m => `-${i + 1}${m}`);
            names.add(name);
            const mime = (data.match(/^data:([^;]+);/) || [])[1] || 'image/png';
            if (device && device.shareStage) await device.shareStage({ data: data.split(',')[1], name, mime, reset: !files.length });
            files.push({ data, name, mime });
        }
        if (!files.length) throw new Error('no images');
        if (device && device.shareStaged) {
            const videos = files.filter(f => f.video).length;
            await device.shareStaged({mime:videos === files.length ? 'video/*' : videos ? '*/*' : 'image/*'});
        }
        else if (device && device.shareImage && files.length === 1) await device.shareImage({ data: files[0].data.split(',')[1], name: files[0].name, mime: files[0].mime });
        else {
            const list = await Promise.all(files.map(async f => new File([f.blob || await fetchImageBlob(f.data)], f.name, { type: f.mime })));
            await navigator.share({ files: list });
        }
    } catch (e) {
        if (!(e && e.name === 'AbortError') && typeof Toast !== 'undefined') Toast.show({ text: "Couldn't share the images", duration: 'short' });
    } finally {
        if (typeof Toast !== 'undefined') Toast.dismiss(HOLD);
    }
};

// -----------------------------------------------------------
// NEW: SEND TO INPAINT EDITOR
// -----------------------------------------------------------

// Starts reading the prompt/negative from an image's PNG metadata for the editor to commit on PROCEED (see inpSourceMetadata, globals.js). Shared by the viewer's edit button (editCurrentFs) and the Analyzer's "Send image to" row (analyzer.js).
function startEditorMetadataCapture(src) {
    editorPendingBadges = null;
    // Same capture as openEditorFromFile() (editor.js): the canvas re-encode on PROCEED would otherwise discard the metadata. src can be a data: or blob: URL.
    const image = fetchImageBlob(src);
    editorPendingMetadataPromise = image.then(readImportablePromptsFromBlob).catch(() => null);
    editorPendingTextChunksPromise = image.then(readPngTextChunks).catch(() => null);
}

// Opens the shared crop editor over the Inpaint tab with this image (img2img / Inpaint / Upscale share it).
function showEditorWithImage(src, beforeShow) {
    // Kept in Crop & Edit's RECENT too, as an image picked from the phone is.
    if (typeof EditHistory !== 'undefined') fetchImageBlob(src).then(b => EditHistory.save(b)).catch(() => {});
    // Opens once the image is decoded (loadEditorImage(), editor.js).
    loadEditorImage(src, beforeShow);
}

// Loads an image straight into the shared source image (as PROCEED would, without the crop step) and opens the Upscale panel. Everything is loaded and decoded before the tab changes, so the switch itself is instant with nothing flashing.
async function sendImageToUpscaler(src, badges = null) {
    if (!src) return false;
    let dataUrl = src;
    let img;
    try {
        if (!src.startsWith('data:')) {
            const blob = await fetchImageBlob(src);
            dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        }
        img = new Image();
        img.src = dataUrl;
        await img.decode();
        startEditorMetadataCapture(dataUrl);
        inpSourceMetadata = editorPendingMetadataPromise ? await editorPendingMetadataPromise : null;
        editorPendingMetadataPromise = null;
        inpSourceTextChunks = editorPendingTextChunksPromise ? await editorPendingTextChunksPromise : null;
        editorPendingTextChunksPromise = null;
        // Badges carried into the upscale.
        upscaleSourceBadges = badges;
        const previewImg = document.getElementById('upscalePreviewImg');
        if (previewImg) {
            previewImg.src = dataUrl;
            await previewImg.decode();
            if (typeof updateUpscaleResolutionHint === 'function') updateUpscaleResolutionHint();
        }
    } catch (e) {
        console.error('Send to Upscaler failed:', e);
        if (Toast) Toast.show({ text: 'Could not send to Upscaler', duration: 'short' });
        return false;
    }

    sourceImageB64 = dataUrl;
    editorImage = img;
    editorTargetW = img.naturalWidth;
    editorTargetH = img.naturalHeight;
    resetInpaintCanvas();
    // As PROCEED: any ControlNet image belonged to the previous source image.
    if (typeof clearControlNetImage === 'function') {
        ['inp', 'img2img'].forEach(mode => {
            for (let u = 0; u < (window.CN_MAX || 3); u++) clearControlNetImage(mode, u);
        });
    }
    document.getElementById('img-input-container').classList.add('hidden');
    document.getElementById('inpTopModeSwitcher').classList.remove('hidden');

    // One synchronous block: the next paint shows the finished Upscale panel.
    window.switchTab('inp');
    window.setInpaintTopMode('upscale');
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (Toast) Toast.show({ text: 'Sent to Upscaler', duration: 'short' });
    return true;
}

window.editCurrentFs = async function() {
    if (window.GalleryLite) await GalleryLite.settle();
    const src = document.getElementById('fsImage').src;
    if (!src) return;

    startEditorMetadataCapture(src);
    // Badges carried into an upscale.
    const viewed = currentGalleryImages[currentGalleryIndex];
    const viewedBadges = viewed ? (viewed.badges || (viewed.domElement && viewed.domElement.dataset.badges ? viewed.domElement.dataset.badges.split(',') : null)) : null;
    editorPendingBadges = viewedBadges && viewedBadges.length ? [...viewedBadges] : null;

    if (typeof rememberEditorReturn === 'function') rememberEditorReturn({ images: currentGalleryImages, index: currentGalleryIndex, fromGrid: fullscreenOpenedFromGalleryGrid });
    // The viewer stays until the image is ready; then it closes and the editor opens in the same frame.
    showEditorWithImage(src, () => {
        window.closeFsModal();
        window.switchTab('inp');
    });
};

// Reflects sourceImageB64 in the Upscale panel's preview. "Remove image" calls the shared clearInpaintImage().
function renderUpscalePreview() {
    const previewImg = document.getElementById('upscalePreviewImg');
    if (!previewImg) return;
    // Direct property assignment so listeners don't stack. naturalWidth/Height aren't reliable until load.
    previewImg.onload = () => { upscaleKeepFrom('w'); updateUpscaleResolutionHint(); };
    if (sourceImageB64 && previewImg.src !== sourceImageB64) previewImg.src = sourceImageB64;
}

// Input/output resolution hint under the Upscale preview, computed from the active resize mode. Called on image load, field input and mode toggle.
window.updateUpscaleResolutionHint = function() {
    const el = document.getElementById('upscaleResolutionHint');
    if (!el) return;
    const previewImg = document.getElementById('upscalePreviewImg');
    const inW = previewImg?.naturalWidth || 0;
    const inH = previewImg?.naturalHeight || 0;
    if (!inW || !inH) {
        el.textContent = '— × — → — × —';
        return;
    }

    const isFactor = document.getElementById('upscale_resize_mode')?.value !== '1';
    let outW, outH;
    if (isFactor) {
        const factor = parseFloat(document.getElementById('upscale_factor')?.value) || 1;
        outW = Math.round(inW * factor);
        outH = Math.round(inH * factor);
    } else {
        outW = parseInt(document.getElementById('upscale_width')?.value) || inW;
        outH = parseInt(document.getElementById('upscale_height')?.value) || inH;
    }

    el.textContent = `${inW} × ${inH} → ${outW} × ${outH}`;
}

// TO SIZE > Keep Aspect Ratio: the field typed in ('w' or 'h') sets the other from the image's own ratio.
window.upscaleKeepFrom = function(which) {
    if (!document.getElementById('upscale_keep_ratio')?.checked) return;
    const img = document.getElementById('upscalePreviewImg'), inW = img?.naturalWidth || 0, inH = img?.naturalHeight || 0;
    if (!inW || !inH) return;
    const wEl = document.getElementById('upscale_width'), hEl = document.getElementById('upscale_height');
    if (which === 'h') { const h = parseInt(hEl.value); if (h > 0) wEl.value = Math.max(8, Math.round(h * inW / inH)); }
    else { const w = parseInt(wEl.value); if (w > 0) hEl.value = Math.max(8, Math.round(w * inH / inW)); }
};
// Keep Aspect Ratio on: Crop to Fit greyed out (the size always matches the image, so nothing is cropped).
window.setUpscaleKeepRatio = function(on, quiet) {
    const sw = document.getElementById('upscale_keep_ratio');
    if (sw) sw.checked = !!on;
    if (!quiet) { try { localStorage.setItem('bojroUpscaleKeepRatio', on ? 'true' : 'false'); } catch (e) {} }
    const row = document.getElementById('upscaleCropRow'), crop = document.getElementById('upscale_crop');
    if (row) row.classList.toggle('is-disabled', !!on);
    if (crop) crop.disabled = !!on;
    document.getElementById('upscaleKeepHint')?.classList.toggle('hidden', !on);
    if (on) upscaleKeepFrom('w');
    updateUpscaleResolutionHint();
};

// Toggles the two Extras resize modes: 0 = scale by factor, 1 = exact width and height.
window.setUpscaleResizeMode = function(mode) {
    const isFactor = mode === 'factor';
    document.getElementById('upscale-resize-factor').classList.toggle('active', isFactor);
    document.getElementById('upscale-resize-size').classList.toggle('active', !isFactor);
    document.getElementById('upscaleFactorFields').classList.toggle('hidden', !isFactor);
    document.getElementById('upscaleSizeFields').classList.toggle('hidden', isFactor);
    document.getElementById('upscale_resize_mode').value = isFactor ? '0' : '1';
    updateUpscaleResolutionHint();
}

// Submits the Upscale tab to Forge's Extras API.
window.runUpscaleJob = async function() {
    if (jobAlreadyRunning()) return;
    if (!sourceImageB64) {
        await window.appAlert("Please select an image first.");
        return;
    }
    // Freeze the source, options and metadata together before any await.
    const source = sourceImageB64;
    const chunks = inpSourceTextChunks;
    const copyMetadata = !!document.getElementById('upscale_copy_metadata')?.checked;
    const isFactorMode = document.getElementById('upscale_resize_mode').value === '0';
    const upscaler1 = document.getElementById('upscale_upscaler_1').value;
    const upscaler2 = document.getElementById('upscale_upscaler_2').value;

    const payload = {
        resize_mode: isFactorMode ? 0 : 1,
        show_extras_results: true,
        gfpgan_visibility: parseFloat(document.getElementById('upscale_gfpgan_visibility').value) || 0,
        codeformer_visibility: parseFloat(document.getElementById('upscale_codeformer_visibility').value) || 0,
        codeformer_weight: parseFloat(document.getElementById('upscale_codeformer_weight').value) || 0,
        upscaling_resize: parseFloat(document.getElementById('upscale_factor').value) || 2,
        upscaling_resize_w: parseInt(document.getElementById('upscale_width').value) || 1024,
        upscaling_resize_h: parseInt(document.getElementById('upscale_height').value) || 1024,
        upscaling_crop: document.getElementById('upscale_crop').checked,
        upscaler_1: upscaler1,
        upscaler_2: upscaler2,
        extras_upscaler_2_visibility: parseFloat(document.getElementById('upscale_upscaler_2_visibility').value) || 0,
        upscale_first: false,
        image: source.split(',')[1]
    };

    // Scale for the file name: the factor, or the width ratio in TO SIZE mode.
    const scaleValue = payload.resize_mode === 1 && editorTargetW
        ? payload.upscaling_resize_w / editorTargetW
        : payload.upscaling_resize;
    const upscaleScaleTag = String(parseFloat((Number(scaleValue) || 0).toFixed(2)));
    // Source seed for the file name.
    const upscaleSourceSeed = seedFromTextChunks(chunks);
    const jobBadges = upscaleSourceBadges;

    if (await forgeBusyWithOtherJob()) return;
    // The upscaled image is saved to the gallery too.
    if (await window.confirmAutoDelete(1, 'Upscaling') === false) return;

    if (!onForgeHost()) return window.appAlert('Forge connection changed. Start again on the selected server.');
    const btn = document.getElementById('upscaleBtn');
    const spinner = document.getElementById('inpLoadingSpinner');
    const resultGal = document.getElementById('inpGallery');
    const oldText = btn ? btn.innerText : '';
    // SETTLING... until the upscale starts (the bridge's tile count, or Forge's progress), then UPSCALING... or tile steps.
    if (btn) { btn.disabled = true; btn.innerText = "SETTLING..."; }
    isUpscaleRunning = true;
    refreshBusyButtons();
    if (spinner) spinner.style.display = 'block';
    // Enables the Upscale abort button, which uses /sdapi/v1/interrupt.
    setAbortButtonState('abortInpGenBtn', true);
    // An interrupted upscale has no partial result worth waiting for, so ABORT drops it at once.
    const upAbort = new AbortController();
    const upSig = upAbort.signal;
    upAbort.dropAtOnce = true;
    activeJobs.add(upAbort);
    const usage = window.DataUsage ? DataUsage.begin('up', 'UPSCALE') : null;
    let usageStatus = 'ok';
    // Start while the app is in front (Android 12+ blocks a background start).
    window.activateKeepAlive('upscale');
    const upNotify = !isQueueRunning && !isSingleJobRunning;
    const upOwnsNotification = () => upNotify && !isQueueRunning && !isSingleJobRunning;
    updateBatchNotification("Preparing upscale", true, "", "upscale");
    if (upNotify) { lastJobTarget = { tab: 'inp', sub: 'upscale' }; }
    if (window.JobAbort) JobAbort.started();
    let connectionLost = false;

    // A second pass is only guessed when this image has not been upscaled before; marked immediately.
    const imageHash = window.LoraManager.simpleHash(source);
    const expectSecondPass = !upscaledImageHashes.has(imageHash)
        && upscaler2 !== 'None' && payload.extras_upscaler_2_visibility > 0;
    upscaledImageHashes.add(imageHash);

    // Bridge polling only starts if the feature is on.
    let upscalePollTimeout = null;
    let upscaleJobDone = false;
    const upscaleTileTracker = createTileTracker(expectSecondPass);
    let lastKnownTotal = null; // real total once seen, used to show a genuinely-complete state on success
    let bridgeSawActive = false;
    let bridgeMissing = false;
    let upscaleDoneAt = 0;
    // Poll delay has a small floor to avoid hammering a low-latency connection.
    async function pollUpscaleBridge() {
        if (upscaleJobDone || upSig.aborted) return;
        const bridge = await fetchBridgeStatus();
        if (upscaleJobDone || upSig.aborted) return;
        if (!bridge) bridgeMissing = true;
        if (bridge && !bridge.errors?.length && bridge.upscale?.active && typeof bridge.upscale.current === 'number' && typeof bridge.upscale.total === 'number') {
            bridgeSawActive = true;
            const { numerator, denominator } = upscaleTileTracker(bridge.upscale.current, bridge.upscale.total);
            lastKnownTotal = denominator;
            if (btn) btn.innerText = `Step ${numerator} / ${denominator}`;
            if (upOwnsNotification()) updateBatchNotification("Upscaling", false, `${numerator} / ${denominator}`, "upscale");
        } else if (bridge && bridgeSawActive && !bridge.upscale?.active && btn) {
            // Upscale finished on the server; the image is still coming down.
            if (!upscaleDoneAt) upscaleDoneAt = Date.now();
            if (Date.now() - upscaleDoneAt >= DOWNLOADING_LABEL_DELAY_MS) btn.innerText = 'DOWNLOADING...';
        }
        if (!upscaleJobDone && !upSig.aborted) upscalePollTimeout = BgTimer.set(pollUpscaleBridge, document.hidden ? getBackgroundPollingRate() : getGenerationPollingRate());
    }
    if (localStorage.getItem('bojroProgressBridgeEnabled') === 'true') upscalePollTimeout = BgTimer.set(pollUpscaleBridge, getGenerationPollingRate());
    // Without the bridge (or if it doesn't answer), Forge's progress says when the upscale is running.
    let upscaleStartPoll = null;
    async function pollUpscaleStart() {
        if (!onForgeHost()) return;
        if (upscaleJobDone || upSig.aborted) return;
        try {
            const { data } = await timedFetch(`${HOST}/sdapi/v1/progress?skip_current_image=true`, { headers: getHeaders() }, 3000, null, true);
            if (upscaleJobDone || upSig.aborted) return;
            const bridgeOn = localStorage.getItem('bojroProgressBridgeEnabled') === 'true' && !bridgeMissing;
            if (data && data.state && data.state.job) {
                if (!bridgeOn) {
                    if (btn && btn.textContent === 'SETTLING...') {
                        btn.innerText = 'UPSCALING...';
                        if (upOwnsNotification()) updateBatchNotification("Upscaling...", true, "", "upscale");
                    }
                    return;
                }
                // The bridge's progress has taken over.
                if (bridgeSawActive) return;
            }
        } catch (e) {}
        if (!upscaleJobDone && !upSig.aborted) upscaleStartPoll = BgTimer.set(pollUpscaleStart, document.hidden ? getBackgroundPollingRate() : Math.max(250, getGenerationPollingRate()));
    }
    try {
        await LlmMemory.beforeImage();
        if (upSig.aborted) throw makeAbortError();
        upscaleStartPoll = BgTimer.set(pollUpscaleStart, Math.max(250, getGenerationPollingRate()));
        checkForgeHost();
        localStorage.setItem('bojro_upscale_upscaler_1', upscaler1);
        localStorage.setItem('bojro_upscale_upscaler_2', upscaler2);

        // Never resent automatically: a resend uploads the image again and can upscale it twice.
        upAbort.requestSent = true;
        dlog('upscale request sent');
        let res, data;
        try {
            res = await fetch(`${HOST}/sdapi/v1/extra-single-image`, {
                method: 'POST',
                headers: getHeaders(),
                body: JSON.stringify(payload),
                signal: upSig,
                preferNative: true
            });
        } catch (e) {
            if (upSig.aborted) throw makeAbortError();
            throw connectionLostError("The connection dropped, so the upscale couldn't be completed. Check your connection and try again.");
        }
        if (!res.ok) {
            if (res.status === 502 || res.status === 504 || (res.status >= 520 && res.status <= 527)) {
                throw new Error(`The connection to the server timed out (error ${res.status}), so the image couldn't be collected.`);
            }
            const why = await forgeReason(res);
            throw new Error(`Server Error ${res.status}${why ? `: ${why}` : ''}`);
        }
        try {
            data = await res.json();
        } catch (e) {
            if (upSig.aborted) throw makeAbortError();
            throw new Error("The image was upscaled, but the connection dropped while downloading it.");
        }
        if (!data.image) throw new Error("No image returned");

        // A successful request means every tile finished, whatever the last poll caught.
        upscaleJobDone = true;
        BgTimer.clear(upscalePollTimeout);
        if (lastKnownTotal !== null && btn) btn.innerText = `Step ${lastKnownTotal} / ${lastKnownTotal}`;

        let finalB64 = base64ToDataUrl(data.image);
        window.ImageFormat?.checkResult(data.image);
        if (window.DataUsage) DataUsage.addImages('up', 1, finalB64);
        // Copy Metadata from Source.
        if (copyMetadata && chunks) {
            finalB64 = await embedPngTextChunks(finalB64, chunks);
        }
        // Shown first, saved behind it - see saveImageToDBInBackground(), utils.js.
        const upscaleInfo = { scale: upscaleScaleTag, seed: upscaleSourceSeed };
        const saved = saveImageToDBInBackground(finalB64, upscaleInfo, jobBadges);
        if (window.ViewerCompare?.enabled()) ViewerCompare.remember(finalB64, base64ToDataUrl(payload.image));
        if (window.BeforeStore?.on()) BeforeStore.keep(saved, finalB64, base64ToDataUrl(payload.image));

        const img = document.createElement('img');
        img.className = 'gen-result';
        setImageSizeFromPng(img, finalB64);
        // Wider than the strip shows it (in device pixels): shown from a screen-sized copy, the full image kept for the rest.
        const stripPx = Math.round((resultGal.clientWidth || document.documentElement.clientWidth) * (window.devicePixelRatio || 1));
        const copy = img.width > stripPx * 1.25 ? await screenSizedCopy(finalB64, stripPx) : null;
        if (copy) img.fullSrc = finalB64;
        img.src = copy || finalB64;
        img.loading = "lazy";
        img.dataset.upscaleScale = upscaleInfo.scale;
        if (jobBadges && jobBadges.length) img.dataset.badges = jobBadges.join(',');
        if (upscaleInfo.seed) img.dataset.upscaleSeed = upscaleInfo.seed;
        img.dataset.dbId = '';
        saved.then(newId => { img.dataset.dbId = newId != null ? String(newId) : ''; });
        img.onclick = async () => {
            await saved;
            // Gathers every image in this gallery for the fullscreen viewer.
            const allImgs = Array.from(resultGal.querySelectorAll('.gen-result'));
            const items = allImgs.map(el => ({
                id: el.dataset.dbId ? parseInt(el.dataset.dbId) : null,
                data: resultFullSrc(el),
                domElement: el,
                upscale: el.dataset.upscaleScale ? { scale: el.dataset.upscaleScale, seed: el.dataset.upscaleSeed || null } : null
            }));
            window.openFullscreen(items, allImgs.indexOf(img));
        };
        attachLongPress(img, sendResultToUpscaler);
        if (resultGal.firstChild) resultGal.insertBefore(img, resultGal.firstChild);
        else resultGal.appendChild(img);
        trimResultStrip(resultGal);

        const autoDl = document.getElementById('autoDlCheck');
        if (autoDl && autoDl.checked) saveToMobileGallery(finalB64, 'bojro', upscaleScaleTag, upscaleSourceSeed);
        // Sends a completion notification for Upscale jobs (only fires while backgrounded).
        dlog('upscale done');
        toastIfUnwatched('upscaleBtn', 'Upscale complete');
        await stopProgressService("upscale");
        await sendCompletionNotification("Upscaled image ready");
    } catch (e) {
        usageStatus = e.name === 'AbortError' ? 'aborted' : 'failed';
        connectionLost = !!e.connectionLost;
        if (e.name === 'AbortError') return;
        console.error("Upscale Error:", e);
        dlog('upscale failed: ' + e.message);
        await window.appAlert("Upscale failed: " + e.message, { title: 'Upscale Failed', danger: true });
    } finally {
        if (window.JobAbort) JobAbort.ended(connectionLost);
        if (usage) DataUsage.end(usage, usageStatus);
        activeJobs.delete(upAbort);
        upAbort.abort();
        upscaleJobDone = true;
        BgTimer.clear(upscalePollTimeout);
        BgTimer.clear(upscaleStartPoll);
        window.deactivateKeepAlive('upscale');
        stopProgressService("upscale");
        if (btn) { btn.disabled = false; btn.innerText = oldText; }
        isUpscaleRunning = false;
        refreshBusyButtons();
        if (spinner) spinner.style.display = 'none';
        setAbortButtonState('abortInpGenBtn', false);
    }
}

// -----------------------------------------------------------
// FULLSCREEN LIGHTBOX & ANALYSIS
// -----------------------------------------------------------

// The results strips (Generate tabs; Inpaint / img2img / Upscale) keep the newest results, as many as
// Recent Results Shown (1-100, default 20).
function resultStripLimit() {
    const n = parseInt(localStorage.getItem('bojroResultStripLimit'), 10);
    return n >= 1 && n <= 100 ? n : 20;
}
function trimResultStrip(gal) {
    const limit = resultStripLimit();
    gal.querySelectorAll('.gen-result').forEach((el, i) => { if (i >= limit) el.remove(); });
}
// Saved on leaving the box (not while typing, so "50" doesn't trim to 5 on the way), kept within 1-100. Both strips are trimmed to it.
window.saveResultStripLimit = function(el) {
    const typed = parseInt(el.value, 10);
    const n = isNaN(typed) ? 20 : Math.min(100, Math.max(1, typed));
    el.value = n;
    localStorage.setItem('bojroResultStripLimit', String(n));
    ['gallery', 'inpGallery'].forEach(id => { const g = document.getElementById(id); if (g) trimResultStrip(g); });
};
// A result's full image (the strip shows a smaller copy).
const resultFullSrc = img => img.fullSrc || img.src;
// Once shown, the strip swaps in a JPEG copy at its size: a full PNG takes a few hundred ms to decode each time the
// app is redrawn after the viewer. fullSrc keeps the full image for the viewer, seed, Upscaler and saving.
function stripCopyLater(img, full, gal) {
    if (img.fullSrc) return;
    const make = async () => {
        if (!img.isConnected || img.fullSrc || img.src !== full) return;
        const stripPx = Math.round((gal.clientWidth || document.documentElement.clientWidth) * (window.devicePixelRatio || 1));
        const w = Math.min(img.naturalWidth || stripPx, stripPx);
        const copy = w > 0 ? await screenSizedCopy(full, w) : null;
        if (!copy || !img.isConnected || img.src !== full) return;
        const pre = new Image();
        pre.src = copy;
        await (pre.decode ? pre.decode() : Promise.resolve()).catch(() => {});
        img.fullSrc = full;
        img.src = copy;
    };
    if (window.requestIdleCallback) requestIdleCallback(make, { timeout: 2000 });
    else setTimeout(make, 300);
}
// True for images that may be see-through (PNG with alpha or a palette, WEBP), which a JPEG copy would turn black.
async function imageMayHaveAlpha(src) {
    try {
        const b = new Uint8Array(await (await fetchImageBlob(src)).slice(0, 32).arrayBuffer());
        if (b[0] === 0x89 && b[1] === 0x50) return b[25] === 3 || b[25] === 4 || b[25] === 6;
        return !(b[0] === 0xFF && b[1] === 0xD8);
    } catch (e) {
        return true;
    }
}
// Shows `full` in `img`, then when idle swaps in a JPEG copy up to maxW x maxH (img.fullSrc keeps the full one).
// onCopy(copy) runs after a swap. Skipped for small or see-through images.
function showWithScreenCopy(img, full, maxW, maxH, onCopy) {
    img.fullSrc = full;
    img.src = full;
    const make = async () => {
        if (!img.isConnected || img.getAttribute('src') !== full) return;
        if (!img.naturalWidth && img.decode) await img.decode().catch(() => {});
        const w = img.naturalWidth, h = img.naturalHeight;
        const dpr = window.devicePixelRatio || 1;
        const scale = Math.min(maxW * dpr / w, maxH * dpr / h);
        if (!w || !h || scale > 0.8 || await imageMayHaveAlpha(full)) return;
        const copy = await screenSizedCopy(full, Math.max(1, Math.round(w * scale)));
        if (!copy || img.getAttribute('src') !== full) return;
        const pre = new Image();
        pre.src = copy;
        await (pre.decode ? pre.decode() : Promise.resolve()).catch(() => {});
        if (img.getAttribute('src') !== full) return;
        img.src = copy;
        if (onCopy) onCopy(copy);
    };
    if (window.requestIdleCallback) requestIdleCallback(make, { timeout: 2000 });
    else setTimeout(make, 300);
}

// A JPEG copy of an image at the given width, or null.
function screenSizedCopy(dataUrl, width) {
    return new Promise(resolve => {
        const src = new Image();
        src.onload = () => {
            try {
                const c = document.createElement('canvas');
                c.width = width;
                c.height = Math.max(1, Math.round(src.naturalHeight * width / src.naturalWidth));
                const ctx = c.getContext('2d');
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(src, 0, 0, c.width, c.height);
                c.toBlob(blob => {
                    if (!blob) return resolve(null);
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => resolve(null);
                    reader.readAsDataURL(blob);
                }, 'image/jpeg', 0.92);
            } catch (e) { resolve(null); }
        };
        src.onerror = () => resolve(null);
        src.src = dataUrl;
    });
}

// Width and height from a PNG data URL's header (IHDR), or a JPEG's frame header; nothing for other formats.
function setImageSizeFromPng(img, dataUrl) {
    const j = /^data:image\/jpeg;base64,/.exec(dataUrl || '');
    if (j) {
        try {
            const s = atob(dataUrl.substr(j[0].length, 65536));
            const size = jpegSizeFromBytes(Uint8Array.from(s, c => c.charCodeAt(0)));
            if (size && size.width && size.height) { img.width = size.width; img.height = size.height; }
        } catch (e) { }
        return;
    }
    const m = /^data:image\/png;base64,/.exec(dataUrl || '');
    if (!m) return;
    try {
        const b = atob(dataUrl.substr(m[0].length, 32));
        const n = i => ((b.charCodeAt(i) << 24) | (b.charCodeAt(i + 1) << 16) | (b.charCodeAt(i + 2) << 8) | b.charCodeAt(i + 3)) >>> 0;
        if (b.slice(12, 16) !== 'IHDR' || !n(16) || !n(20)) return;
        img.width = n(16);
        img.height = n(20);
    } catch (e) { }
}

// Converts the tapped thumbnail's page index to its absolute position in the full dataset, so navigation crosses pages.
window.openFullscreenFromGallery = function(index) {
    const item = allGalleryImagesData[(galleryPage - 1) * galleryPerPage() + index];
    if (item?.video) return ComfyVideo.historyAction(item.id);
    fullscreenOpenedFromGalleryGrid = true;
    currentGalleryImages = allGalleryImagesData.filter(entry => !entry.video);
    currentGalleryIndex = currentGalleryImages.indexOf(item);
    updateLightboxImage();
    document.getElementById('fullScreenModal').classList.remove('hidden');
}

// Accepts an array of {id, data, domElement} plus the index to open on.
window.openFullscreen = function(items, index) {
    // This is the inline results strip, not the paginated gallery, so the flag is false (see globals.js).
    fullscreenOpenedFromGalleryGrid = false;
    currentGalleryImages = items;
    currentGalleryIndex = index;
    updateLightboxImage();
    document.getElementById('fullScreenModal').classList.remove('hidden');
}

// While the viewer is open the app behind it is skipped (style.css), so a busy tab does not slow zoom and pan.
;(function () {
    const modal = document.getElementById('fullScreenModal');
    if (!modal) return;
    let wasOpen = false;
    new MutationObserver(() => {
        const open = !modal.classList.contains('hidden');
        if (open === wasOpen) return;
        wasOpen = open;
        // Closed: the app is drawn again behind the viewer before it goes (coverUntilAppDrawn()).
        document.body.classList.toggle('fs-viewer-open', open);
        if (!open && !viewerClosesDrawn) coverUntilAppDrawn(modal);
        viewerClosesDrawn = false;
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    // Pressing CLOSE draws the app behind (still covered), so its images decode while the finger is down.
    const closeBtn = modal.querySelector('.lightbox-controls button[onclick^="closeFsModal"]');
    let rearm = 0;
    closeBtn?.addEventListener('pointerdown', () => {
        clearTimeout(rearm);
        document.body.classList.remove('fs-viewer-open');
    });
    const restore = () => {
        clearTimeout(rearm);
        rearm = setTimeout(() => { if (!modal.classList.contains('hidden')) document.body.classList.add('fs-viewer-open'); }, 500);
    };
    closeBtn?.addEventListener('pointerup', restore);
    closeBtn?.addEventListener('pointercancel', restore);
})();

window.updateLightboxImage = function() {
    if (currentGalleryImages.length > 0 && currentGalleryImages[currentGalleryIndex]) {
        const img = document.getElementById('fsImage');
        img.src = currentGalleryImages[currentGalleryIndex].data;
        // Reset prev/next positioning too.
        if (typeof window.resetLightboxZoom === 'function') {
            window.resetLightboxZoom(false);
        } else {
            img.style.transition = 'none';
            img.style.transform = 'translateX(0)';
        }
        const prevImg = document.getElementById('fsImagePrev');
        const nextImg = document.getElementById('fsImageNext');
        const containerWidth = document.getElementById('lightboxContainer').offsetWidth || window.innerWidth;
        if (prevImg) { prevImg.style.transition = 'none'; prevImg.style.transform = `translateX(${-containerWidth - 16}px)`; }
        if (nextImg) { nextImg.style.transition = 'none'; nextImg.style.transform = `translateX(${containerWidth + 16}px)`; }
        // The images either side are loaded now, so a swipe shows them at once.
        const len = currentGalleryImages.length;
        const near = d => currentGalleryImages[((currentGalleryIndex + d) % len + len) % len].data;
        if (prevImg && len > 1 && prevImg.getAttribute('src') !== near(-1)) prevImg.src = near(-1);
        if (nextImg && len > 1 && nextImg.getAttribute('src') !== near(1)) nextImg.src = near(1);
        // Browser pictures: each hidden until its own picture has arrived, two more each way fetched.
        if (document.getElementById('fullScreenModal').classList.contains('fs-civ')) {
            [img, prevImg, nextImg].forEach(fsHoldUntilLoaded);
            if (len > 3) [2, -2].forEach(d => { const p = new Image(); p.src = near(d); });
        }
        // A set that can load more (browser images from users): near its end, the next ones are added.
        if (typeof window.fsMore === 'function' && !window.fsMoreBusy && len - currentGalleryIndex <= 3) {
            const list = currentGalleryImages, more = window.fsMore;
            window.fsMoreBusy = true;
            Promise.resolve().then(more).then(add => {
                if (!add || !add.length || list !== currentGalleryImages || window.fsMore !== more) return;
                list.push(...add);
                const n = document.getElementById('fsImageNext'), l = list.length;
                if (n && l > 1) n.src = list[(currentGalleryIndex + 1) % l].data;
            }).catch(() => {}).finally(() => { window.fsMoreBusy = false; });
        }
    }
    if (typeof updateFsControlNetButtons === 'function') updateFsControlNetButtons();
}

// An <img> keeps showing its old picture until the new one arrives: hidden (fs-wait) until then.
function fsHoldUntilLoaded(el) {
    if (!el || !el.getAttribute('src')) return;
    const want = el.getAttribute('src');
    if (el.complete && el.naturalWidth) { el.classList.remove('fs-wait'); return; }
    el.classList.add('fs-wait');
    const done = () => { if (el.getAttribute('src') === want) el.classList.remove('fs-wait'); };
    el.addEventListener('load', done, { once: true });
    el.addEventListener('error', done, { once: true });
}

window.slideImage = function(dir) {
    if (currentGalleryImages.length === 0) return;
    currentGalleryIndex += dir;
    if (currentGalleryIndex < 0) currentGalleryIndex = currentGalleryImages.length - 1;
    if (currentGalleryIndex >= currentGalleryImages.length) currentGalleryIndex = 0;
    updateLightboxImage();
}

// Swipe navigation for the fullscreen viewer: drag follows the finger, the neighbour peeks in, edge taps jump. Pinch-to-zoom (capped at 100% pixel size), double-tap toggles 100% / fit, and a single-finger drag pans when zoomed.
window.setupLightboxSwipe = function() {
    const GAP = 16; // px between images while dragging
    const EDGE_ZONE = 70; // px tap zone on each edge, room for a finger
    const TAP_MOVE_THRESHOLD = 10; // px - below this counts as a tap, not a drag
    const DOUBLE_TAP_MAX_DELAY = 300; // ms between taps to count as a double-tap
    const DOUBLE_TAP_MAX_DIST = 30; // px - taps further apart than this don't count
    let startX = 0;
    let currentX = 0;
    let isDragging = false;
    let containerWidth = 0;
    let containerLeft = 0;
    let isCompleting = false;
    // The slide to the next image (ms), and the swap at its end, which a new swipe does at once instead of waiting.
    const SLIDE_MS = 180;
    let completeTimer = 0, completeSwap = null;
    // A flick: at least this far and this fast (px/ms) counts as a swipe, however short.
    const FLICK_MIN_PX = 30, FLICK_SPEED = 0.4;
    let startTime = 0;

    // Zoom/pan state - scale 1 is the default fit-to-width view
    let scale = 1;
    let panX = 0;
    let panY = 0;
    let isPinching = false;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    // Image point kept under the pinch midpoint.
    let pinchAnchorX = 0;
    let pinchAnchorY = 0;
    let isPanning = false;
    let panStartX = 0;
    let panStartY = 0;
    // Tracks a pan that might turn out to be an edge tap.
    let panTapStartClientX = 0;
    let panTapStartClientY = 0;
    let panTapCurrentClientX = 0;
    let panTapCurrentClientY = 0;
    let panTapContainerLeft = 0;
    let panTapContainerWidth = 0;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    // A single tap away from the edges hides/shows the toolbar and status bar (after the double-tap window).
    let tapCandidate = null;
    let pendingToggle = null;

    // Cache once - avoids 3x getElementById() per touchmove
    const container = document.getElementById('lightboxContainer');
    const img = document.getElementById('fsImage');
    const prevImg = document.getElementById('fsImagePrev');
    const nextImg = document.getElementById('fsImageNext');
    if (!container || !img) return;

    // Re-clamps once the new image has loaded. No-op when not zoomed.
    img.addEventListener('load', () => {
        if (scale > 1) {
            clampPan();
            applyZoomTransform(false);
        }
    });

    function neighborIndex(offset) {
        const len = currentGalleryImages.length;
        return ((currentGalleryIndex + offset) % len + len) % len;
    }

    // 100% = the image's actual pixel resolution relative to the fit-to-width size (uses getRenderedImageSize()).
    function getMaxScale() {
        if (!img.naturalWidth) return 3;
        const rendered = getRenderedImageSize(container.getBoundingClientRect());
        if (!rendered.w) return 3;
        return Math.max(1, img.naturalWidth / rendered.w);
    }

    // Rendered content is letterboxed (object-fit:contain), so the container size overstates the bounds on one axis.
    function getRenderedImageSize(rect) {
        if (!img.naturalWidth || !img.naturalHeight) return { w: rect.width, h: rect.height };
        const containerAspect = rect.width / rect.height;
        const imageAspect = img.naturalWidth / img.naturalHeight;
        if (imageAspect > containerAspect) {
            // Width-constrained: letterboxed top/bottom.
            return { w: rect.width, h: rect.width / imageAspect };
        }
        // Height-constrained: letterboxed left/right.
        return { w: rect.height * imageAspect, h: rect.height };
    }

    function clampPan() {
        const rect = container.getBoundingClientRect();
        const rendered = getRenderedImageSize(rect);
        const maxPanX = (rendered.w * (scale - 1)) / 2;
        const maxPanY = (rendered.h * (scale - 1)) / 2;
        panX = Math.max(-maxPanX, Math.min(maxPanX, panX));
        panY = Math.max(-maxPanY, Math.min(maxPanY, panY));
    }

    function applyZoomTransform(animate) {
        img.style.transition = animate ? 'transform 0.25s ease' : 'none';
        img.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
    }

    // Tapping the image hides or shows the toolbar; Android's status bar stays hidden while the viewer is open (below).
    window.setLightboxImmersive = function(on) {
        const modal = document.getElementById('fullScreenModal');
        if (!modal || modal.classList.contains('fs-immersive') === on) return;
        modal.classList.toggle('fs-immersive', on);
        // The image area changes size, so a zoomed image is re-clamped.
        requestAnimationFrame(() => { if (scale > 1) { clampPan(); applyZoomTransform(false); } });
    };
    // The status bar is hidden while the viewer is open, so a tall image never sits under it (syncStatusBar()); leaving
    // the viewer by any route brings it back. A hidden toolbar comes back when the viewer next opens, not as it closes
    // (the closed viewer stays drawn for a moment, and the toolbar would show in it).
    let fsWasHidden = document.getElementById('fullScreenModal').classList.contains('hidden');
    new MutationObserver(() => {
        const modal = document.getElementById('fullScreenModal'), hidden = modal.classList.contains('hidden');
        if (fsWasHidden && !hidden) window.setLightboxImmersive(false);
        fsWasHidden = hidden;
        syncStatusBar();
    }).observe(document.getElementById('fullScreenModal'), { attributes: true, attributeFilter: ['class'] });

    window.resetLightboxZoom = function(animate) {
        scale = 1;
        panX = 0;
        panY = 0;
        applyZoomTransform(!!animate);
    };

    function touchDist(t1, t2) {
        const dx = t1.clientX - t2.clientX;
        const dy = t1.clientY - t2.clientY;
        return Math.sqrt(dx * dx + dy * dy);
    }

    // Pinch midpoint relative to the container centre.
    let pinchCentreX = 0, pinchCentreY = 0;
    function touchMid(t1, t2) {
        return { x: (t1.clientX + t2.clientX) / 2 - pinchCentreX, y: (t1.clientY + t2.clientY) / 2 - pinchCentreY };
    }

    function onStart(x) {
        if (currentGalleryImages.length <= 1) return; // nothing to swipe to
        // The last swipe's slide still running: finished now, so this swipe goes on from the next image.
        if (isCompleting && completeSwap) { clearTimeout(completeTimer); completeSwap(); }
        isDragging = true;
        startX = x;
        currentX = x;
        startTime = Date.now();

        const rect = container.getBoundingClientRect();
        containerWidth = rect.width || window.innerWidth;
        containerLeft = rect.left;

        [img, prevImg, nextImg].forEach(el => { if (el) el.style.transition = 'none'; });

        if (prevImg && prevImg.getAttribute('src') !== currentGalleryImages[neighborIndex(-1)].data) prevImg.src = currentGalleryImages[neighborIndex(-1)].data;
        if (nextImg && nextImg.getAttribute('src') !== currentGalleryImages[neighborIndex(1)].data) nextImg.src = currentGalleryImages[neighborIndex(1)].data;
    }

    function onMove(x) {
        if (!isDragging) return;
        currentX = x;
        const delta = currentX - startX;
        // Deadzone matching TAP_MOVE_THRESHOLD so finger jitter during a tap doesn't move the image.
        if (Math.abs(delta) < TAP_MOVE_THRESHOLD) return;
        img.style.transform = `translateX(${delta}px)`;
        if (prevImg) prevImg.style.transform = `translateX(${-containerWidth - GAP + delta}px)`;
        if (nextImg) nextImg.style.transform = `translateX(${containerWidth + GAP + delta}px)`;
    }

    function onEnd() {
        if (!isDragging) return;
        isDragging = false;
        const delta = currentX - startX;

        // Tap (not drag) on an edge zone - instant jump, no animation
        if (Math.abs(delta) < TAP_MOVE_THRESHOLD) {
            const tapX = startX - containerLeft;
            [img, prevImg, nextImg].forEach(el => { if (el) el.style.transition = 'none'; });
            if (tapX < EDGE_ZONE) {
                window.slideImage(-1);
            } else if (tapX > containerWidth - EDGE_ZONE) {
                window.slideImage(1);
            }
            return;
        }

        [img, prevImg, nextImg].forEach(el => { if (el) el.style.transition = `transform ${SLIDE_MS}ms ease`; });

        const threshold = containerWidth * 0.2;
        const flick = Math.abs(delta) >= FLICK_MIN_PX && Math.abs(delta) / Math.max(1, Date.now() - startTime) >= FLICK_SPEED;
        if (Math.abs(delta) > threshold || flick) {
            // Dragging left (negative delta) reveals the NEXT image.
            const dir = delta < 0 ? 1 : -1;
            const exitOffset = delta < 0 ? -(containerWidth + GAP) : (containerWidth + GAP);
            img.style.transform = `translateX(${exitOffset}px)`;
            if (dir === 1 && nextImg) nextImg.style.transform = 'translateX(0px)';
            if (dir === -1 && prevImg) prevImg.style.transform = 'translateX(0px)';
            isCompleting = true;
            completeSwap = () => {
                completeSwap = null;
                window.slideImage(dir);
                [img, prevImg, nextImg].forEach(el => { if (el) el.style.transition = 'none'; });
                img.style.transform = 'translateX(0)';
                if (prevImg) prevImg.style.transform = `translateX(${-containerWidth - GAP}px)`;
                if (nextImg) nextImg.style.transform = `translateX(${containerWidth + GAP}px)`;
                isCompleting = false;
            };
            completeTimer = setTimeout(completeSwap, SLIDE_MS);
        } else {
            img.style.transform = 'translateX(0)';
            if (prevImg) prevImg.style.transform = `translateX(${-containerWidth - GAP}px)`;
            if (nextImg) nextImg.style.transform = `translateX(${containerWidth + GAP}px)`;
        }
    }

    container.addEventListener('touchstart', (e) => {
        if (e.cancelable) e.preventDefault();
        // Any new touch (second tap, pinch) cancels a pending show/hide.
        clearTimeout(pendingToggle);
        if (e.touches.length === 2) {
            tapCandidate = null;
            isDragging = false; // cancel any in-progress swipe drag
            // Also cancels any in-progress pan so a stale edge tap can't fire after a pinch.
            isPanning = false;
            isPinching = true;
            pinchStartDist = touchDist(e.touches[0], e.touches[1]);
            pinchStartScale = scale;
            const cr = container.getBoundingClientRect();
            pinchCentreX = cr.left + cr.width / 2;
            pinchCentreY = cr.top + cr.height / 2;
            const mid = touchMid(e.touches[0], e.touches[1]);
            pinchAnchorX = (mid.x - panX) / scale;
            pinchAnchorY = (mid.y - panY) / scale;
            return;
        }
        if (e.touches.length !== 1) return;

        const t = e.touches[0];
        const now = Date.now();
        const dx = t.clientX - lastTapX, dy = t.clientY - lastTapY;
        // No double-tap zoom at the edges, where edge-tap navigation lives.
        const edgeRect = container.getBoundingClientRect();
        const tapXForEdgeCheck = t.clientX - edgeRect.left;
        const nearEdgeForDoubleTap = tapXForEdgeCheck < EDGE_ZONE || tapXForEdgeCheck > edgeRect.width - EDGE_ZONE;
        const isDoubleTap = !nearEdgeForDoubleTap && (now - lastTapTime < DOUBLE_TAP_MAX_DELAY) && Math.sqrt(dx * dx + dy * dy) < DOUBLE_TAP_MAX_DIST;
        lastTapTime = now;
        lastTapX = t.clientX;
        lastTapY = t.clientY;
        tapCandidate = isDoubleTap ? null : { x: t.clientX, y: t.clientY, time: now, edge: nearEdgeForDoubleTap };

        if (isDoubleTap) {
            lastTapTime = 0; // consumed - don't let a 3rd tap chain into another toggle
            if (scale > 1) {
                window.resetLightboxZoom(true);
            } else {
                const newScale = getMaxScale();
                // Anchors the zoom at the tapped point.
                const rect = container.getBoundingClientRect();
                const offsetX = t.clientX - (rect.left + rect.width / 2);
                const offsetY = t.clientY - (rect.top + rect.height / 2);
                scale = newScale;
                panX = offsetX * (1 - newScale);
                panY = offsetY * (1 - newScale);
                clampPan();
                applyZoomTransform(true);
            }
            return;
        }

        if (scale > 1) {
            isPanning = true;
            panStartX = t.clientX - panX;
            panStartY = t.clientY - panY;
            // Captures the raw start position and container bounds so edge taps still navigate while zoomed.
            panTapStartClientX = t.clientX;
            panTapStartClientY = t.clientY;
            panTapCurrentClientX = t.clientX;
            panTapCurrentClientY = t.clientY;
            const zoomRect = container.getBoundingClientRect();
            panTapContainerLeft = zoomRect.left;
            panTapContainerWidth = zoomRect.width;
        } else {
            onStart(t.clientX);
        }
    }, { passive: false });

    container.addEventListener('touchmove', (e) => {
        if (e.cancelable) e.preventDefault();
        // Moved: not a tap, so not the first of a double tap either (a quick second swipe isn't a zoom).
        if (tapCandidate && e.touches.length === 1 && Math.max(Math.abs(e.touches[0].clientX - tapCandidate.x), Math.abs(e.touches[0].clientY - tapCandidate.y)) >= TAP_MOVE_THRESHOLD) { tapCandidate = null; lastTapTime = 0; }
        if (isPinching && e.touches.length === 2) {
            const newDist = touchDist(e.touches[0], e.touches[1]);
            // Clamps the scale before recalculating pan.
            const rawScale = pinchStartScale * (newDist / pinchStartDist);
            scale = Math.max(1, Math.min(getMaxScale(), rawScale));
            // Zooms around the pinch point and pans with the fingers.
            const mid = touchMid(e.touches[0], e.touches[1]);
            panX = mid.x - scale * pinchAnchorX;
            panY = mid.y - scale * pinchAnchorY;
            clampPan();
            applyZoomTransform(false);
            return;
        }
        if (isPanning && e.touches.length === 1) {
            panTapCurrentClientX = e.touches[0].clientX;
            panTapCurrentClientY = e.touches[0].clientY;
            // Same deadzone as onMove().
            const totalMove = Math.max(
                Math.abs(e.touches[0].clientX - panTapStartClientX),
                Math.abs(e.touches[0].clientY - panTapStartClientY)
            );
            if (totalMove < TAP_MOVE_THRESHOLD) return;
            panX = e.touches[0].clientX - panStartX;
            panY = e.touches[0].clientY - panStartY;
            clampPan();
            applyZoomTransform(false);
            return;
        }
        if (isDragging) onMove(e.touches[0].clientX);
    }, { passive: false });

    container.addEventListener('touchend', (e) => {
        if (e.cancelable) e.preventDefault();
        if (tapCandidate && e.touches.length === 0) {
            if (!tapCandidate.edge && Date.now() - tapCandidate.time < 500) {
                clearTimeout(pendingToggle);
                pendingToggle = setTimeout(() => {
                    const modal = document.getElementById('fullScreenModal');
                    // Not if the viewer closed in the meantime.
                    if (!modal.classList.contains('hidden')) window.setLightboxImmersive(!modal.classList.contains('fs-immersive'));
                }, DOUBLE_TAP_MAX_DELAY);
            }
            tapCandidate = null;
        }
        if (isPinching) {
            isPinching = false;
            if (scale <= 1.02) window.resetLightboxZoom(true); // snap back if barely zoomed
            return;
        }
        if (isPanning) {
            isPanning = false;
            // A tap near an edge: navigate, preserving zoom/pan. Checks both axes.
            const totalMove = Math.max(
                Math.abs(panTapCurrentClientX - panTapStartClientX),
                Math.abs(panTapCurrentClientY - panTapStartClientY)
            );
            if (totalMove < TAP_MOVE_THRESHOLD && currentGalleryImages.length > 1) {
                const tapX = panTapStartClientX - panTapContainerLeft;
                const savedScale = scale, savedPanX = panX, savedPanY = panY;
                let dir = 0;
                if (tapX < EDGE_ZONE) dir = -1;
                else if (tapX > panTapContainerWidth - EDGE_ZONE) dir = 1;
                if (dir !== 0) {
                    // Restores the saved zoom/pan after slideImage() resets them.
                    window.slideImage(dir);
                    scale = savedScale;
                    panX = savedPanX;
                    panY = savedPanY;
                    clampPan();
                    applyZoomTransform(false);
                }
            }
            return;
        }
        onEnd();
    }, { passive: false });

    // Handles touchcancel by abandoning the gesture.
    container.addEventListener('touchcancel', () => {
        tapCandidate = null;
        isDragging = false;
        isPanning = false;
        isPinching = false;
    }, { passive: false });

    container.addEventListener('mousedown', (e) => { if (scale <= 1) onStart(e.clientX); });
    container.addEventListener('mousemove', (e) => { if (scale <= 1) onMove(e.clientX); });
    container.addEventListener('mouseup', onEnd);
    container.addEventListener('mouseleave', () => { if (isDragging) onEnd(); });
};

// Removes a deleted image from Generation Results too (called from both deletion paths). Not applied to CLEAR.
window.removeFromGenResultsById = function(id) {
    if (id == null) return;
    ['gallery', 'inpGallery'].forEach(containerId => {
        const container = document.getElementById(containerId);
        if (!container) return;
        const match = container.querySelector(`img[data-db-id="${id}"]`);
        if (match) match.remove();
    });
}

// The viewer's trash: a first tap shows "Tap again to delete" and rings the trash; a second within 1.5s
// deletes. One toast stays up through a run of deletes and goes 1.5s after the last tap. Favourites can't be deleted
// here).
const FS_DEL_TEXT = 'Tap again to delete';
let fsDelArmed = false, fsDelTimer = 0;
function fsDelDisarm(dismiss) {
    fsDelArmed = false;
    document.querySelector('#fullScreenModal .fs-delete')?.classList.remove('armed');
    if (dismiss) { clearTimeout(fsDelTimer); if (typeof Toast !== 'undefined') Toast.dismiss(FS_DEL_TEXT); }
}
function fsDelLater() { clearTimeout(fsDelTimer); fsDelTimer = setTimeout(() => fsDelDisarm(true), 1500); }
document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('fullScreenModal'), img = document.getElementById('fsImage');
    // Another image: the ring goes (the toast keeps its time); the viewer closed: both go.
    if (img) new MutationObserver(() => fsDelDisarm(false)).observe(img, { attributes: true, attributeFilter: ['src'] });
    if (modal) new MutationObserver(() => { if (modal.classList.contains('hidden')) fsDelDisarm(true); }).observe(modal, { attributes: true, attributeFilter: ['class'] });
});
window.deleteCurrentFsImage = async function() {
    const currentItem = currentGalleryImages[currentGalleryIndex];
    if (!currentItem) return;
    if (currentItem.id && window.GalleryFavs && GalleryFavs.ids().has(currentItem.id)) return;
    if (!fsDelArmed) {
        fsDelArmed = true;
        document.querySelector('#fullScreenModal .fs-delete')?.classList.add('armed');
        if (typeof Toast !== 'undefined' && !Toast.showing(FS_DEL_TEXT)) Toast.show({ text: FS_DEL_TEXT, duration: 'hold' });
        fsDelLater();
        return;
    }
    fsDelDisarm(false);
    fsDelLater();
    if (currentItem.id) {
        const originals = await originalsOf([currentItem.id]);
        const ok = await new Promise(resolve => {
            try {
                const tx = db.transaction(["images"], "readwrite");
                tx.objectStore("images").delete(currentItem.id);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (e) { resolve(false); }
        });
        if (!ok) { if (typeof Toast !== 'undefined') Toast.show({ text: "Couldn't delete the image", duration: 'short' }); return; }
        deleteOriginals(originals);
        window.removeFromGenResultsById(currentItem.id);
    }
    currentGalleryImages.splice(currentGalleryIndex, 1);
    const next = currentGalleryImages[Math.min(currentGalleryIndex, currentGalleryImages.length - 1)];
    if (!next) {
        // The last one: the viewer closes. The app behind is drawn now, so the viewer and dialog go in one frame.
        // Off the strip first, so the strip is drawn without it.
        if (currentItem.domElement) currentItem.domElement.remove();
        document.body.classList.remove('fs-viewer-open');
        await Promise.race([appImagesOnScreenDecoded(), new Promise(r => setTimeout(r, 400))]);
        await new Promise(r => requestAnimationFrame(r));
        viewerClosesDrawn = true;
    } else if (next.data) {
        const pre = new Image();
        pre.src = next.data;
        await Promise.race([(pre.decode ? pre.decode() : Promise.resolve()).catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
        document.getElementById('fsImage').decoding = 'sync';
    }
    requestAnimationFrame(() => finishDeleteAction(currentItem));
}

window.finishDeleteAction = function(item) {
    if (item.domElement) item.domElement.remove();
    if (currentGalleryImages.length === 0) {
        window.closeFsModal();
        loadGallery();
    } else {
        if (currentGalleryIndex >= currentGalleryImages.length) currentGalleryIndex--;
        updateLightboxImage();
        loadGallery();
    }
}

window.downloadCurrent = async function() {
    if (window.GalleryLite) await GalleryLite.settle();
    const src = document.getElementById('fsImage').src;
    // Upscale results keep their scale and seed in the name.
    const upscale = currentGalleryImages[currentGalleryIndex]?.upscale;
    saveToMobileGallery(src, 'bojro', upscale ? upscale.scale : '', upscale ? upscale.seed : null);
}

// Closing returns to the page the viewed image belongs to (only when opened from the paginated grid).
window.closeFsModal = () => {
    const modal = document.getElementById('fullScreenModal');
    if (fullscreenOpenedFromGalleryGrid && currentGalleryImages && currentGalleryImages.length > 0) {
        // Videos occupy grid cells but have their own player outside the photo swipe list.
        const gridIndex = allGalleryImagesData.findIndex(item => item.id === currentGalleryImages[currentGalleryIndex]?.id);
        const newPage = Math.floor((gridIndex < 0 ? currentGalleryIndex : gridIndex) / galleryPerPage()) + 1;
        if (newPage !== galleryPage && typeof loadGallery === 'function') {
            // The new page is put in the grid first, then the viewer goes.
            galleryPage = newPage;
            let done = false;
            const hide = () => { if (done) return; done = true; modal.classList.add('hidden'); };
            setTimeout(hide, 1500);
            loadGallery(hide);
            return;
        }
    }
    modal.classList.add('hidden');
};

window.analyzeCurrentFs = async () => {
    if (window.GalleryLite) await GalleryLite.settle();
    const src = document.getElementById('fsImage').src;
    // The viewer stays up until the image has loaded into the Analyzer preview, then the tab is switched and the viewer closed together.
    try {
        const blob = await fetch(src).then(res => res.blob());
        // Its wildcard picks (History), for Analyze to color what they gave.
        try { window.anaPicksNext = window.WcReroll && WcReroll.picksOfViewed ? await WcReroll.picksOfViewed() : null; } catch (e) { window.anaPicksNext = null; }
        await processImageForAnalysis(blob);
    } catch (e) {
        console.error('Analyze from viewer failed:', e);
    }
    window.switchTab('ana');
    window.closeFsModal();
    if (typeof refreshAnalyzerTextSizing === 'function') refreshAnalyzerTextSizing();
    // Scrolls to the top, again on the next frame once the tab has laid out.
    window.scrollTo({ top: 0, behavior: 'instant' });
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'instant' }));
}

// ControlNet counts as on when it's shown for any model (Show ControlNet > MANAGE, showfor.js). The viewer's send-to-ControlNet button and the Analyzer's Send-to-ControlNet button and sticky-bar panel (analyzer.js) all use this one rule.
function isControlNetEnabledAnywhere() {
    return !!(window.ShowFor && ShowFor.any('controlnet'));
}

window.updateFsControlNetButtons = function() {
    const enabled = isControlNetEnabledAnywhere();
    const sendBtn = document.getElementById('fsSendToCnBtn');
    if (sendBtn) sendBtn.classList.toggle('hidden', !enabled);
    // The Analyzer's own "Send image to ControlNet" button rides the same check
    if (typeof updateAnalyzerSendButtons === 'function') updateAnalyzerSendButtons();
}

// Resolves which mode's ControlNet units the viewer's send button targets (same fieldPrefix logic as buildJobFromUIRaw(); the sub-mode lives in currentInpaintTopMode).
function resolveControlNetModePrefix() {
    if (currentMode === 'inp') {
        return (typeof currentInpaintTopMode !== 'undefined' && currentInpaintTopMode === 'img2img') ? 'img2img' : 'inp';
    }
    return currentMode;
}

// Sends the fullscreen image to the first ControlNet unit of the current mode without an image, via applyControlNetImage() (network.js), then navigates to that unit.
// The work is in sendImageToControlNet() below, which the Analyzer's button also uses.
window.sendCurrentFsImageToControlNet = async function() {
    if (window.GalleryLite) await GalleryLite.settle();
    const src = document.getElementById('fsImage').src;
    if (!src) return;
    sendImageToControlNet(src, true);
};

// Shared body of the above, also used by the Analyzer's "Send image to" row (analyzer.js), which has no viewer to close.
function sendImageToControlNet(src, fromFullscreen) {
    const mode = resolveControlNetModePrefix();
    if (!controlNetImages[mode]) return;
    if (window.ShowFor && !ShowFor.on('controlnet', ShowFor.modelOf(mode))) {
        Toast.show({ text: 'ControlNet is hidden for this model. Enable it in Config › Extensions.' });
        return;
    }
    for (let unit = 0; unit < (window.cnUnitCount ? cnUnitCount() : 3); unit++) {
        if (!controlNetImages[mode][unit]) {
            applyControlNetImage(mode, unit, src);
            if (Toast) Toast.show({ text: `Sent to CONTROLNET ${unit + 1}` });
            navigateToControlNetUnit(mode, unit, fromFullscreen);
            return;
        }
    }
    // All units already have an image: say so rather than overwrite.
    if (Toast) Toast.show({ text: 'All ControlNet units already have an image' });
}

// Opens the unit's accordion group and toggle button without collapsing it if already open.
function ensureGenericSectionOpen(contentId, arrowId, storageKey) {
    const content = document.getElementById(contentId);
    if (content && content.classList.contains('hidden') && typeof toggleGeneric === 'function') {
        toggleGeneric(contentId, arrowId, storageKey);
    }
}

function navigateToControlNetUnit(mode, unit, fromFullscreen) {
    if (fromFullscreen) window.closeFsModal();
    if (mode === 'inp' || mode === 'img2img') {
        window.switchTab('inp');
        if (typeof window.setInpaintTopMode === 'function') window.setInpaintTopMode(mode === 'img2img' ? 'img2img' : 'inpaint');
    } else {
        window.switchTab('gen');
        if (typeof window.setMode === 'function') window.setMode(mode);
    }
    ensureGenericSectionOpen(`grp-${mode}-cn`, `arr-${mode}-cn`, `bojro_vis_${mode}_cn`);
    if (typeof window.selectControlNetUnit === 'function') window.selectControlNetUnit(mode, unit);
    const target = document.getElementById(`${mode}ControlnetGroup`);
    if (!target) return;
    // Instant scroll, regardless of any page-wide scroll-behavior.
    target.scrollIntoView({ behavior: 'instant', block: 'start' });
    requestAnimationFrame(() => target.scrollIntoView({ behavior: 'instant', block: 'start' }));
}

window.handleFileSelect = e => {
    const file = e.target.files[0];
    if (!file) { if (typeof PickerCover !== 'undefined') PickerCover.cancelled(); return; }
    // The picker's cover (editor.js) goes once Analyze shows the image.
    processImageForAnalysis(file).catch(() => {}).finally(() => { if (typeof PickerCover !== 'undefined') PickerCover.lift(); });
}

// Grows a textarea to fit its content.
// Bytes to a human-readable string.
function formatFileSize(bytes) {
    if (!bytes && bytes !== 0) return '--';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Identifies the Analyzer image being loaded, so callbacks from a superseded or cleared load do nothing.
let anaLoadToken = 0;
// The file's type from its first bytes (what it is, whatever its name or reported type says).
async function fileTypeOf(blob) {
    try {
        const b = new Uint8Array(await blob.slice(0, 16).arrayBuffer()), at = (i, t) => [...t].every((c, k) => b[i + k] === c.charCodeAt(0));
        if (b[0] === 0x89 && at(1, 'PNG')) return 'PNG';
        if (b[0] === 0xff && b[1] === 0xd8) return 'JPEG';
        if (at(0, 'RIFF') && at(8, 'WEBP')) return 'WEBP';
        if (at(0, 'GIF8')) return 'GIF';
        if (at(4, 'ftypavif') || at(4, 'ftypavis')) return 'AVIF';
        if (at(4, 'ftyphei') || at(4, 'ftypmif1')) return 'HEIC';
        if (at(0, 'BM')) return 'BMP';
    } catch (e) {}
    const t = String(blob.type || '').split('/')[1];
    return t ? t.toUpperCase().slice(0, 5) : '--';
}
// Analyze's Resolution / Ratio / Type / Size: the figures smaller (down to 11px) rather than clipped.
function fitAnaStats() {
    const row = document.getElementById('anaStats');
    if (!row || !row.offsetParent) return;
    const vals = [...row.querySelectorAll('.col > div')];
    vals.forEach(v => { v.style.fontSize = ''; });
    let size = parseFloat(getComputedStyle(vals[0]).fontSize) || 16;
    while (row.scrollWidth > row.clientWidth + 1 && size > 11) { size -= 0.5; vals.forEach(v => { v.style.fontSize = `${size}px`; }); }
}
// Fitted whenever the row's size changes (a resize, or the Analyze tab first showing it).
(() => { const row = document.getElementById('anaStats'); if (row && window.ResizeObserver) new ResizeObserver(() => fitAnaStats()).observe(row); else window.addEventListener('resize', () => fitAnaStats()); })();

// onShown runs as the image appears (or if it can't be shown).
async function processImageForAnalysis(blob, onShown) {
    let shownDone = false;
    const shown = () => { if (!shownDone && onShown) { shownDone = true; onShown(); } };
    const myLoadToken = ++anaLoadToken;
    // The picks of the image being analyzed (from the viewer only; none otherwise).
    window.anaPicks = window.anaPicksNext || null;
    window.anaPicksNext = null;
    // Shown immediately: these pieces stay hidden until an image is picked.
    const postUpload = document.getElementById('anaPostUploadSection');
    if (postUpload) postUpload.classList.remove('hidden');
    // The large centred box shows only before an upload (same pattern as the editor's img-input-container / canvasWrapper).
    const uploadContainer = document.getElementById('anaUploadContainer');
    if (uploadContainer) uploadContainer.classList.add('hidden');

    const url = URL.createObjectURL(blob);
    const img = new Image();
    // Resolves once the preview has loaded (or failed / been superseded), so callers can wait before showing it.
    let imageSettled;
    const imageLoaded = new Promise(resolve => { imageSettled = resolve; });
    img.onerror = () => { shown(); imageSettled(); };
    img.onload = async () => {
        if (myLoadToken !== anaLoadToken) { URL.revokeObjectURL(url); imageSettled(); return; }
        // Decoded before it's shown (and before the viewer switches to Analyze), so it appears with the page.
        const preview = document.getElementById('anaPreview');
        preview.decoding = 'sync';
        if (preview.fullSrc && preview.fullSrc !== url && preview.fullSrc.startsWith('blob:')) URL.revokeObjectURL(preview.fullSrc);
        preview.thumbSrc = null;
        const box = document.getElementById('anaGallery');
        const boxW = (box && box.clientWidth) || document.documentElement.clientWidth;
        showWithScreenCopy(preview, url, boxW, boxW * 4, () => {
            // The bar's 40px thumbnail from the copy.
            screenSizedCopy(preview.src, Math.max(1, Math.round(120 * Math.max(1, preview.naturalWidth / preview.naturalHeight)))).then(t => {
                if (t && preview.fullSrc === url) { preview.thumbSrc = t; if (typeof updateAnalyzerStickyBar === 'function') updateAnalyzerStickyBar(); }
            });
        });
        await Promise.race([(preview.decode ? preview.decode() : Promise.resolve()).catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
        if (myLoadToken !== anaLoadToken) { imageSettled(); return; }
        const w = img.width;
        const h = img.height;
        const d = gcd(w, h);
        document.getElementById('resOut').innerText = `${w} x ${h}`;
        document.getElementById('arOut').innerText = ratioLabel(w, h, d);
        document.getElementById('anaGallery').classList.remove('hidden');
        fitAnaStats();
        shown();
        // The "Send image to" row works for any loaded image, metadata or not.
        document.getElementById('anaSendBlock')?.classList.remove('hidden');
        if (typeof updateAnalyzerSendButtons === 'function') updateAnalyzerSendButtons();
        if (typeof updateAnalyzerStickyBar === 'function') updateAnalyzerStickyBar();
        // Remembered in the Analyzer's history (analyzerhistory.js): the original file. Fire-and-forget.
        if (typeof AnalyzerHistory !== 'undefined') AnalyzerHistory.save(blob);
        imageSettled();
    };
    img.src = url;
    // Shows the file size alongside Resolution/Ratio.
    const fileSizeEl = document.getElementById('fileSizeOut');
    if (fileSizeEl) fileSizeEl.innerText = formatFileSize(blob.size);
    const typeEl = document.getElementById('fileTypeOut');
    if (typeEl) { typeEl.innerText = '--'; fileTypeOf(blob).then(t => { if (myLoadToken === anaLoadToken) { typeEl.innerText = t; fitAnaStats(); } }); }
    const text = await readPngMetadata(blob);
    await imageLoaded;
    if (myLoadToken !== anaLoadToken) return;
    const emptyBox = document.getElementById('anaMetaEmpty');
    const sections = document.getElementById('anaMetaSections');
    const btnContainer = document.getElementById('anaCopyButtons');

    if (text) {
        currentAnalyzedPrompts = parseGenInfo(text);
        emptyBox.classList.add('hidden');
        sections.classList.remove('hidden');

        // Prompt/Negative/LoRA chips/Settings chips (analyzer.js). Display only.
        renderAnalyzerMeta(currentAnalyzedPrompts);

        if (btnContainer) {
            renderUseInButtons();
            btnContainer.classList.remove('hidden');
            document.getElementById('anaUseInBlock')?.classList.remove('hidden');
        }
        if (typeof updateAnalyzerStickyBar === 'function') updateAnalyzerStickyBar();
    } else {
        currentAnalyzedPrompts = null;
        emptyBox.classList.remove('hidden');
        emptyBox.innerText = "No parameters found.";
        sections.classList.add('hidden');
        if (btnContainer) btnContainer.classList.add('hidden');
        document.getElementById('anaUseInBlock')?.classList.add('hidden');
        if (typeof updateAnalyzerStickyBar === 'function') updateAnalyzerStickyBar();
    }
}

// The cross on the Analyzer's image resets the whole tab to its pre-upload state.
window.clearAnalyzedImage = function() {
    anaLoadToken++; // anything still loading must not repopulate what's cleared below

    const preview = document.getElementById('anaPreview');
    if (preview) {
        const full = preview.fullSrc || preview.src;
        if (full && full.startsWith('blob:')) URL.revokeObjectURL(full);
        preview.removeAttribute('src');
        preview.fullSrc = preview.thumbSrc = null;
    }
    document.getElementById('anaGallery')?.classList.add('hidden');
    document.getElementById('anaPostUploadSection')?.classList.add('hidden');
    document.getElementById('anaUploadContainer')?.classList.remove('hidden');

    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.innerText = text; };
    setText('resOut', '-- x --');
    setText('arOut', '--');
    setText('fileSizeOut', '--');
    setText('fileTypeOut', '--');

    currentAnalyzedPrompts = null;
    const emptyBox = document.getElementById('anaMetaEmpty');
    if (emptyBox) { emptyBox.classList.remove('hidden'); emptyBox.innerText = 'Load image...'; }
    ['anaMetaSections', 'anaCopyButtons', 'anaUseInBlock', 'anaSendBlock'].forEach(id => {
        document.getElementById(id)?.classList.add('hidden');
    });
    // The prompt/negative/LoRA/settings cards (analyzer.js)
    if (typeof resetAnalyzerMeta === 'function') resetAnalyzerMeta();
    if (typeof updateAnalyzerStickyBar === 'function') updateAnalyzerStickyBar();

    // Resets the file input so re-selecting the same file fires change.
    const fileInput = document.getElementById('imageUpload');
    if (fileInput) fileInput.value = '';
};

// Rebuilds the Analyzer's "Use In" buttons, showing only modes switched on in Config > Interface > Visible Tabs. With all 5, SDXL sits alone on a wide row below the other 4; with 1-4, they share one row.
// The modes "Use In" offers, in order, minus any hidden in Settings. Shared by the Use In row and the Analyzer's sticky header menu (analyzer.js).
const USE_IN_MODE_ORDER = [
    { key: 'xl', label: 'SDXL', fn: 'copyToSdxl' },
    { key: 'anima', label: 'ANIMA', fn: 'copyToAnima' },
    { key: 'qwen', label: 'QWEN', fn: 'copyToQwen' },
    { key: 'flux', label: 'FLUX', fn: 'copyToFlux' },
    { key: 'krea', label: 'KREA', fn: 'copyToKrea' }
];
function getUseInModes() {
    const saved = localStorage.getItem('bojro_model_visibility');
    let visibility = null;
    try { visibility = saved ? JSON.parse(saved) : null; } catch (e) {}
    if (!visibility || typeof visibility !== 'object') visibility = { xl: true, flux: true, qwen: true, anima: true, krea: true };
    return USE_IN_MODE_ORDER.filter(m => visibility[m.key] !== false);
}

function renderUseInButtons() {
    const btnContainer = document.getElementById('anaCopyButtons');
    if (!btnContainer) return;

    const modeOrder = USE_IN_MODE_ORDER;
    const enabled = getUseInModes();

    const outlineStyle = 'flex:1; min-width:70px; background: var(--bg-panel); border:1px solid var(--accent-primary); color:var(--accent-primary);';
    const wideStyle = 'flex:1; min-width:70px; background: var(--accent-gradient); color:white;';
    const makeBtn = (m, style) => `<button onclick="${m.fn}()" class="btn-small" style="${style}">${m.label}</button>`;

    if (enabled.length === 0) {
        btnContainer.innerHTML = '';
        return;
    }

    if (enabled.length === 5) {
        btnContainer.className = 'col';
        btnContainer.style.gap = '10px';
        const topRow = enabled.filter(m => m.key !== 'xl').map(m => makeBtn(m, outlineStyle)).join('');
        const sdxlRow = makeBtn(modeOrder[0], wideStyle);
        btnContainer.innerHTML =
            `<div class="row" style="gap: 10px; flex-wrap: wrap;">${topRow}</div>` +
            `<div class="row" style="gap: 10px; flex-wrap: wrap;">${sdxlRow}</div>`;
    } else {
        btnContainer.className = 'row';
        btnContainer.style.gap = '10px';
        btnContainer.style.flexWrap = 'wrap';
        btnContainer.innerHTML = enabled.map(m => makeBtn(m, m.key === 'xl' ? wideStyle : outlineStyle)).join('');
    }
}

// Applies steps/cfg/sampler/scheduler/width/height/seed to a mode's fields. Sampler/scheduler apply only if a matching option exists.
// Returns the sampler/scheduler that could not be applied; a mode with no such field isn't reported.
function findAnalyzedCheckpoint(select, { model, modelHash }) {
    if (!select) return null;
    const available = new Map((window.allCheckpointModels || []).map(checkpoint => [checkpoint.title, checkpoint]));
    const choices = Array.from(select.options).filter(option => available.has(option.value) && !option.disabled);
    const hash = /^[0-9a-f]{8,64}$/i.test(modelHash) ? modelHash.toLowerCase() : '';
    const hashesOf = option => {
        const checkpoint = available.get(option.value);
        return [checkpoint.sha256, checkpoint.hash, /\[([0-9a-f]+)\]\s*$/i.exec(option.value)?.[1]]
            .filter(value => /^[0-9a-f]{8,64}$/i.test(value));
    };
    const byHash = hash ? choices.filter(option => hashesOf(option).some(value => {
        const candidate = value.toLowerCase();
        return candidate.startsWith(hash) || hash.startsWith(candidate);
    })) : [];
    if (byHash.length === 1) return byHash[0];
    if (!model) return null;

    const name = stripCheckpointPathNoise(model).trim().toLowerCase();
    const byName = (byHash.length ? byHash : choices).filter(option =>
        stripCheckpointPathNoise(option.value).trim().toLowerCase() === name
    );
    if (byName.length !== 1) return null;
    const match = byName[0];
    return !hash || byHash.length || !hashesOf(match).length ? match : null;
}

function applyAnalyzedGenParams(mode) {
    const skipped = [];
    if (!currentAnalyzedPrompts) return skipped;
    const { model, modelHash } = currentAnalyzedPrompts;
    if (model || modelHash) {
        const select = document.getElementById(mode + '_modelSelect');
        const checkpoint = findAnalyzedCheckpoint(select, currentAnalyzedPrompts);
        if (!checkpoint) skipped.push('checkpoint "' + (model || modelHash) + '"');
        else if (select.value !== checkpoint.value) {
            const wasQuiet = checkpointSelectionQuiet;
            // The image's checkpoint first (its modules and defaults), so the image's own settings below win; no LoRA overrides.
            checkpointSelectionQuiet = true;
            checkpointSkipLoraOverrides = true;
            try {
                select.value = checkpoint.value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            } finally {
                checkpointSelectionQuiet = wasQuiet;
                checkpointSkipLoraOverrides = false;
            }
            if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(select.id);
        }
    }
    const setIfPresent = (field, value) => {
        if (!value) return;
        const el = document.getElementById(`${mode}_${field}`);
        if (el) el.value = value;
    };
    const setIfOptionExists = (field, value, label) => {
        if (!value) return;
        const el = document.getElementById(`${mode}_${field}`);
        if (!el) return;
        if (Array.from(el.options || []).some(o => o.value === value)) {
            el.value = value;
            if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText(el.id);
        } else skipped.push(`${label} "${value}"`);
    };
    setIfPresent('steps', currentAnalyzedPrompts.steps);
    setIfPresent('cfg', currentAnalyzedPrompts.cfg);
    setIfPresent('width', currentAnalyzedPrompts.width);
    setIfPresent('height', currentAnalyzedPrompts.height);
    setIfPresent('seed', currentAnalyzedPrompts.seed);
    setIfOptionExists('sampler', currentAnalyzedPrompts.sampler, 'sampler');
    setIfOptionExists('scheduler', currentAnalyzedPrompts.scheduler, 'scheduler');
    // Variation seed and the Refiner (More Settings, opened when set; a Refiner turns Hi-Res Fix off).
    if (window.MoreSettings && MoreSettings.fromAnalyzed) MoreSettings.fromAnalyzed(mode, currentAnalyzedPrompts, skipped);
    // Programmatic assignment fires no oninput, so refresh the negative prompt's dimming explicitly.
    if (typeof updateNegPromptDimming === 'function') updateNegPromptDimming(mode);
    if (typeof updateResSwitchHighlight === 'function') updateResSwitchHighlight(mode);
    if (typeof saveLiveGenParams === 'function') saveLiveGenParams(mode);
    return skipped;
}

// The "Copied to SDXL" confirmation; names anything applyAnalyzedGenParams() had to leave out.
function analyzerUseInToast(label, skipped) {
    if (typeof Toast === 'undefined' || !Toast) return;
    const extra = skipped.length ? ` (${skipped.join(', ')} not available)` : '';
    Toast.show({ text: `Copied to ${label}${extra}`, duration: skipped.length ? 'long' : 'short' });
}

window.copyToSdxl = function() {
    if (!currentAnalyzedPrompts) return;
    if (window.LoraManager && LoraManager.forgetInsertions) LoraManager.forgetInsertions('xl');
    document.getElementById('xl_prompt').value = window.ForgeCouple ? ForgeCouple.fromAnalyzed('xl', currentAnalyzedPrompts) : currentAnalyzedPrompts.pos;
    document.getElementById('xl_neg').value = currentAnalyzedPrompts.neg;
    if (typeof savePrompt === 'function') savePrompt('xl');
    if (typeof saveNegativePrompt === 'function') saveNegativePrompt('xl');
    const skippedParams = applyAnalyzedGenParams('xl');
    window.setMode('xl');
    window.switchTab('gen');
    analyzerUseInToast('SDXL', skippedParams);
}

window.copyToFlux = function() {
    if (!currentAnalyzedPrompts) return;
    if (window.LoraManager && LoraManager.forgetInsertions) LoraManager.forgetInsertions('flux');
    document.getElementById('flux_prompt').value = currentAnalyzedPrompts.pos;
    if (typeof savePrompt === 'function') savePrompt('flux');
    const skippedParams = applyAnalyzedGenParams('flux');
    window.setMode('flux');
    window.switchTab('gen');
    analyzerUseInToast('FLUX', skippedParams);
}

window.copyToQwen = function() {
    if (!currentAnalyzedPrompts) return;
    if (window.LoraManager && LoraManager.forgetInsertions) LoraManager.forgetInsertions('qwen');
    document.getElementById('qwen_prompt').value = currentAnalyzedPrompts.pos;
    document.getElementById('qwen_neg').value = currentAnalyzedPrompts.neg || "bad quality, blur, watermark";
    if (typeof savePrompt === 'function') savePrompt('qwen');
    if (typeof saveNegativePrompt === 'function') saveNegativePrompt('qwen');
    const skippedParams = applyAnalyzedGenParams('qwen');
    window.setMode('qwen');
    window.switchTab('gen');
    analyzerUseInToast('QWEN', skippedParams);
}

window.copyToAnima = function() {
    if (!currentAnalyzedPrompts) return;
    if (window.LoraManager && LoraManager.forgetInsertions) LoraManager.forgetInsertions('anima');
    document.getElementById('anima_prompt').value = window.ForgeCouple ? ForgeCouple.fromAnalyzed('anima', currentAnalyzedPrompts) : currentAnalyzedPrompts.pos;
    document.getElementById('anima_neg').value = currentAnalyzedPrompts.neg || "bad quality, blur, watermark";
    if (typeof savePrompt === 'function') savePrompt('anima');
    if (typeof saveNegativePrompt === 'function') saveNegativePrompt('anima');
    const skippedParams = applyAnalyzedGenParams('anima');
    window.setMode('anima');
    window.switchTab('gen');
    analyzerUseInToast('ANIMA', skippedParams);
}

window.copyToKrea = function() {
    if (!currentAnalyzedPrompts) return;
    if (window.LoraManager && LoraManager.forgetInsertions) LoraManager.forgetInsertions('krea');
    document.getElementById('krea_prompt').value = currentAnalyzedPrompts.pos;
    document.getElementById('krea_neg').value = currentAnalyzedPrompts.neg || "bad quality, blur, watermark";
    if (typeof savePrompt === 'function') savePrompt('krea');
    if (typeof saveNegativePrompt === 'function') saveNegativePrompt('krea');
    const skippedParams = applyAnalyzedGenParams('krea');
    window.setMode('krea');
    window.switchTab('gen');
    analyzerUseInToast('KREA', skippedParams);
}

// Generate / Upscale read SETTLING... from the click while the job is checked; the label returns if nothing starts.
;(function () {
    const IDS = ['genBtn', 'inpGenBtn', 'upscaleBtn'];
    const clear = () => IDS.forEach(id => {
        const b = document.getElementById(id);
        if (!b || !b.classList.contains('gen-pending')) return;
        b.classList.remove('gen-pending');
        // Nothing ran (the text is still ours): put the label back.
        if (!b.disabled && b.textContent === b.dataset.pendingText) b.textContent = b.dataset.pendingLabel;
    });
    document.addEventListener('click', e => {
        const b = e.target.closest && e.target.closest('#genBtn, #inpGenBtn, #upscaleBtn');
        if (forgeRun || !b || b.disabled || b.classList.contains('gen-pending')) return;
        b.classList.add('gen-pending');
        b.dataset.pendingLabel = b.textContent;
        // SETTING SCENE... is shown by scene.js once the model is really asked (not for colours the app picks).
        b.dataset.pendingText = 'SETTLING...';
        b.textContent = b.dataset.pendingText;
    }, true);
    ['generate', 'runUpscaleJob', 'processQueue'].forEach(name => {
        const fn = window[name];
        if (typeof fn !== 'function') return;
        window[name] = async function (...args) {
            if (forgeRun) return;
            forgeRun = { host: HOST };
            try {
                return await fn.apply(this, args);
            } finally {
                forgeRun = null;
                clear();
            }
        };
    });
})();

// The status bar's height, kept while the bar is hidden (Live Preview or the viewer full screen), when
// env(safe-area-inset-top) drops to 0 and the page would jump when it comes back.
function safeTopBarHidden() {
    return statusBarHidden;
}
function rememberSafeTop() {
    if (safeTopBarHidden()) return;
    let probe = document.getElementById('safeTopProbe');
    if (!probe) {
        probe = document.createElement('div');
        probe.id = 'safeTopProbe';
        document.body.appendChild(probe);
    }
    document.documentElement.style.setProperty('--safe-top', `${probe.offsetHeight}px`);
}
window.addEventListener('resize', rememberSafeTop);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rememberSafeTop);
else rememberSafeTop();

// Browser pictures in full screen (fs-civ): a loading circle while the shown picture hasn't arrived.
(function () {
    const modal = document.getElementById('fullScreenModal'), img = document.getElementById('fsImage'), spin = document.getElementById('fsLoading');
    if (!modal || !img || !spin) return;
    const paint = () => {
        const want = img.getAttribute('src');
        const wait = modal.classList.contains('fs-civ') && !modal.classList.contains('hidden') && !!want && !(img.complete && img.naturalWidth);
        spin.classList.toggle('hidden', !wait);
    };
    img.addEventListener('load', paint);
    img.addEventListener('error', () => spin.classList.add('hidden'));
    new MutationObserver(paint).observe(img, { attributes: true, attributeFilter: ['src', 'class'] });
    new MutationObserver(paint).observe(modal, { attributes: true, attributeFilter: ['class'] });
})();
