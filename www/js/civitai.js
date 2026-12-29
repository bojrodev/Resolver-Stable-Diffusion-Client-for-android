// The Civitai tab: search Civitai for LoRAs, checkpoints, ADetailer models, embeddings, VAEs, ControlNet models and
// upscalers, see one (its pictures, versions, trigger words), download it onto the PC through resolver-bridge (the Forge
// extension: /resolver-bridge/...), and follow the downloads. ON THE PC: every file of a kind on the PC (source, update),
// each opening a window to MOVE / RENAME / ARCHIVE / DELETE it (also FILE ON THE PC in LoRA / Checkpoint settings; the
// app's data and saved choices follow; ARCHIVED lists archived files, each downloaded again by its button); files added by hand looked up on Civitai by their checksum, their info written beside them
// and, when found, moved to their folder. Updates: the newest newer version of the same base model and line (v-pred
// apart; a pack's other outfits aren't updates), unless marked NOT AN UPDATE; after an update, KEEP BOTH / BIN the old
// one. DELETE and BIN: the Recycle Bin, or for good (Config > Interface > Delete permanently); a file Forge still has
// open: VRAM cleared and tried again, then RESTART FORGE offered (forgesys.js). Downloads paused by a restart of Forge are
// resumed; the sheet says the free space; the dock icon gets a dot for new updates. Searching talks to Civitai straight
// from the app (WcImport.civGet: the API key when Civitai asks for a login, civitai.red for mature content); only the
// bridge touches the PC's files. Shown by Config > Interface > Show browser (bojroShowCivitai, off by default).
// Where a download goes: Lora/<base model>/<Type>, Stable-diffusion/<base model>; the other kinds' folders are flat. By
// Config > Connection > Model folders (bojroCivFolders).
// Hugging Face too (BROWSE's CIVITAI / HUGGING FACE switch, st.src): its repos as the same model shape (a "version" per
// model file in the repo), README as the description, files checked by their LFS SHA256; downloads through the bridge with
// Config > Connection > Hugging Face token (bojroHfToken) for gated models.
(function () {
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const toast = (t, long) => { if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: t, duration: long ? 'long' : 'short' }); };
    const dlog = t => { if (window.dbg) dbg(`Civitai tab: ${t}`); };
    const short = n => { n = Number(n) || 0; return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(n); };
    const mb = kb => { kb = Number(kb) || 0; return kb >= 1024 * 1024 ? `${(kb / 1048576).toFixed(2)} GB` : kb >= 1024 ? `${Math.round(kb / 1024)} MB` : `${Math.max(1, Math.round(kb))} KB`; };
    const bytes = b => { b = Number(b) || 0; return b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : b >= 1048576 ? `${Math.round(b / 1048576)} MB` : `${Math.max(b ? 1 : 0, Math.round(b / 1024))} KB`; };
    const day = d => { const t = d ? new Date(d) : null; return t && !isNaN(t) ? t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''; };
    const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } };

    // ---- what is searched ----
    // Civitai's model types per kind; the kind is resolver-bridge's too. Text encoders: ON THE PC only (none on Civitai).
    const KINDS = {
        lora: { label: 'LORA', types: ['LORA', 'LoCon', 'DoRA'], root: 'Lora', one: 'LoRA' },
        checkpoint: { label: 'CHECKPOINT', types: ['Checkpoint'], root: 'Stable-diffusion', one: 'checkpoint' },
        adetailer: { label: 'ADETAILER', types: ['Detection', 'Other'], root: 'adetailer', one: 'ADetailer model' },
        embedding: { label: 'EMBEDDING', types: ['TextualInversion'], root: 'embeddings', one: 'embedding' },
        vae: { label: 'VAE', types: ['VAE'], root: 'VAE', one: 'VAE' },
        controlnet: { label: 'CONTROLNET', types: ['Controlnet'], root: 'ControlNet', one: 'ControlNet model' },
        upscaler: { label: 'UPSCALER', types: ['Upscaler'], root: 'ESRGAN', one: 'upscaler' },
        text_encoder: { label: 'TEXT ENCODER', types: null, root: 'text_encoder', one: 'text encoder' }
    };
    const BROWSE_KINDS = Object.keys(KINDS).filter(k => KINDS[k].types);
    // TYPE: ALL (every kind the app installs). Each model downloads as its own kind: Civitai's type, or the Hugging
    // Face kind it was found under (m._k). ALL leaves out Civitai's Other (ADETAILER's own search sorts detectors from it).
    const ALL = 'all';
    const CIV_KIND = { LORA: 'lora', LoCon: 'lora', DoRA: 'lora', Checkpoint: 'checkpoint', Detection: 'adetailer', Other: 'adetailer', TextualInversion: 'embedding', VAE: 'vae', Controlnet: 'controlnet', Upscaler: 'upscaler' };
    const kindOf = m => (m && (m._k || CIV_KIND[m.type])) || (st.kind !== ALL ? st.kind : 'lora');
    const oneOf = k => (k === ALL ? 'model' : KINDS[k].one);
    // ADETAILER: Detection, and Other models that are detectors (a detector file, and a name or tag saying so).
    const DET_FILE = /\.(pt|pth|onnx|tflite|task|safetensors|zip)$/i, DET_WORD = /adetailer|yolo|detect|segm|\bseg\b|bbox|mediapipe/i;
    const isDetector = m => m.type === 'Detection' || (DET_WORD.test(`${m.name || ''} ${(m.tags || []).join(' ')}`) && ((m.modelVersions || [])[0] || { files: [] }).files.some(f => DET_FILE.test(f.name || '')));
    const TYPE_LABEL = { Checkpoint: 'CHECKPOINT', Detection: 'ADETAILER', TextualInversion: 'EMBEDDING', Controlnet: 'CONTROLNET', Upscaler: 'UPSCALER' };
    const SORTS = ['Best Match', 'Highest Rated', 'Most Downloaded', 'Most Liked', 'Most Discussed', 'Most Collected', 'Most Images', 'Newest', 'Oldest'];
    const PERIODS = { AllTime: 'ALL TIME', Year: 'YEAR', Month: 'MONTH', Week: 'WEEK', Day: 'DAY' };
    // The filter boxes' values: the SORT box's short name for each order, the TYPE box's name for each kind.
    const SORT_SHORT = { 'Best Match': 'Best match', 'Highest Rated': 'Top rated', 'Most Downloaded': 'Downloads', 'Most Liked': 'Likes', 'Most Discussed': 'Discussed', 'Most Collected': 'Collected', 'Most Images': 'Images', 'Newest': 'Newest', 'Oldest': 'Oldest' };
    const KIND_NAME = { all: 'All', lora: 'LoRA', checkpoint: 'Checkpoint', adetailer: 'ADetailer', embedding: 'Embedding', vae: 'VAE', controlnet: 'ControlNet', upscaler: 'Upscaler', text_encoder: 'Text encoder' };
    const PERIOD_NAME = { AllTime: 'All time', Year: 'Year', Month: 'Month', Week: 'Week', Day: 'Day' };
    // Until Civitai's own list arrives (GET /api/v1/enums).
    const BASES0 = ['Illustrious', 'NoobAI', 'Pony', 'SDXL 1.0', 'Anima', 'Flux.1 D', 'Flux.1 S', 'Flux.1 Krea', 'Qwen', 'SD 1.5', 'Other'];
    const ST = 'bojroCivTab';
    const st = Object.assign({ kind: 'lora', pcKind: 'lora', sort: 'Most Downloaded', period: 'AllTime', bases: [], nsfw: false, hideInstalled: false, updates: false, src: 'civitai', hfSort: 'downloads', anyOrder: true }, store(ST) || {});
    if (!BROWSE_KINDS.includes(st.kind) && st.kind !== ALL) st.kind = 'lora';
    if (!KINDS[st.pcKind] && st.pcKind !== ALL) st.pcKind = 'lora';
    const save = () => store(ST, { kind: st.kind, pcKind: st.pcKind, sort: st.sort, period: st.period, bases: st.bases, nsfw: st.nsfw, hideInstalled: st.hideInstalled, updates: st.updates, src: st.src, hfSort: st.hfSort });
    const run = { q: '', items: [], next: null, loading: false, n: 0, bases: BASES0.slice(), enums: false, pane: 'browse', active: 0, by: null };

    // ---- folders: Civitai's base model and the LoRA Type to a folder name ----
    const FOLDERS = 'bojroCivFolders';
    const BASE_DEFAULT = { 'Illustrious': 'Illustrious', 'NoobAI': 'Illustrious', 'Pony': 'SDXL', 'SDXL 1.0': 'SDXL', 'Anima': 'Anima', 'Flux.1 D': 'FLUX', 'Flux.1 S': 'FLUX', 'Flux.1 Krea': 'Krea', 'Qwen': 'Qwen' };
    const TYPE_DEFAULT = { character: 'Character', characterpack: 'Character', clothing: 'Clothing', artstyle: 'Style', slider: 'Slider', tool: 'Tool', concept: 'Concept', pose: 'Pose', background: 'Background', other: 'Other', '': 'Other' };
    const TYPES = [['character', 'Character'], ['characterpack', 'Character pack'], ['clothing', 'Clothing'], ['pose', 'Pose'], ['artstyle', 'Artstyle'], ['background', 'Background'], ['concept', 'Concept'], ['tool', 'Tool'], ['slider', 'Slider'], ['other', 'Other'], ['', 'None']];
    const folders = () => { const f = store(FOLDERS) || {}; return { base: Object.assign({}, BASE_DEFAULT, f.base || {}), other: f.other || 'Other', type: Object.assign({}, TYPE_DEFAULT, f.type || {}) }; };
    const safe = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
    const baseFolder = b => { const f = folders(); return safe(f.base[b] || f.other) || 'Other'; };
    const folderFor = (kind, base, type) => kind === 'lora' ? `${baseFolder(base)}/${safe(folders().type[type || ''] || 'Other') || 'Other'}` : kind === 'checkpoint' ? baseFolder(base) : '';
    // A LoRA's Type from Civitai's tags (the first that says one).
    const TAG_TYPE = [[/\b(character|characters|oc|waifu)\b/, 'character'], [/\b(clothing|outfit|costume|clothes|uniform|dress)\b/, 'clothing'], [/\b(pose|poses)\b/, 'pose'], [/\b(style|artstyle|art style|artist)\b/, 'artstyle'], [/\b(background|scenery|landscape)\b/, 'background'], [/\b(slider)\b/, 'slider'], [/\b(concept)\b/, 'concept'], [/\b(tool|utility|detail|enhancer)\b/, 'tool']];
    function typeFromTags(tags) {
        const t = (tags || []).map(x => String(x).toLowerCase());
        for (const [re, type] of TAG_TYPE) { const hit = t.find(x => re.test(x)); if (hit) return { type, why: hit }; }
        return { type: 'other', why: '' };
    }

    // ---- the bridge ----
    const bridgeUrl = p => `${typeof HOST !== 'undefined' ? HOST : ''}/resolver-bridge/${p}`;
    const headers = () => (typeof getHeaders === 'function' ? getHeaders() : {});
    // A bridge picture: src, or fetched with Forge's API login when one is set (forgeauth.js).
    const authSrc = url => (window.ForgeAuth ? ForgeAuth.imgSrc(url) : `src="${url}"`);
    // Thumbnails kept until the app closes (the most recent 300): an Image holding each one keeps it in the page's list of
    // loaded pictures, so a card or row drawn again shows it at once instead of loading it again (the flashing between
    // BROWSE, ON THE PC and DOWNLOADS). Only small copies (cards 320px, rows 120px), so a few MB.
    const KEEP_MAX = 300, kept = new Map();
    function keepPic(src) {
        if (!src || /^(blob|data):/.test(src)) return;
        // Kept by its address without the preview key (forgeauth.js), which changes every ten minutes.
        const u = src.replace(/[?&]k=[\w.]+$/, '');
        const k = kept.get(u);
        if (k) { kept.delete(u); kept.set(u, k); return; }
        const im = new Image(); im.decoding = 'async'; im.src = src; kept.set(u, im);
        if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value);
    }
    // A kept picture drawn at once (no lazy wait, no decode left for later).
    const picAttrs = u => (kept.has(u) ? 'decoding="sync"' : 'loading="lazy" decoding="async"');
    async function bridge(p, body, extra, ms) {
        if (!ForgeAuth.ready()) throw new Error('Pair with the PC for model management.');
        const target = bridgeUrl(p);
        const ctl = ms && typeof AbortController === 'function' ? new AbortController() : null, t = ctl ? setTimeout(() => ctl.abort(), ms) : 0;
        let r;
        try { r = await fetch(bridgeUrl(p), Object.assign(body ? { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json', ...(extra || {}) }, body: JSON.stringify(body) } : { headers: headers() }, ctl ? { signal: ctl.signal } : {})); }
        finally { clearTimeout(t); }
        let data = null;
        try { data = await r.json(); } catch (e) {}
        if (!ForgeAuth.ready() || bridgeUrl(p) !== target) throw new Error('Forge address changed.');
        if (r.status === 401) ForgeAuth.update(null);
        if (!r.ok && window.ForgeSys?.refused?.(r.status, data && (data.error || data.detail))) setTimeout(() => ForgeSys.probe(true), 0);
        // FastAPI's own 404 (no such route): Forge is still running an older Resolver Bridge.
        if (r.status === 404 && data && data.detail === 'Not Found' && !data.error) throw new Error(`Resolver Bridge on the PC doesn't have /${p.split('?')[0]} yet. Restart Forge after updating it.`);
        if (!r.ok) throw new Error((data && (data.error || data.detail)) || `the bridge answered ${r.status}`);
        return data;
    }
    // What's on the PC, every kind: checksums, Civitai version and model ids, Hugging Face files, base models per kind.
    // A model of any TYPE (or opened from a link) knows if it's installed.
    const have = { ok: null, sha: new Set(), ver: new Set(), model: new Map(), modelKind: new Map(), modelBase: new Map(), paths: {}, hf: new Map(), hfKind: new Map(), path: new Map(), hfPath: new Map(), basesBy: {}, at: 0, busy: null, failed: [], warning: '' };
    // The browser, file dialog and PC tab often open during the same scan.
    // Share in-flight requests only within the current pairing.
    const scans = new Map();
    let scanEpoch = 0;
    function scanKind(kind) {
        if (!ForgeAuth.ready()) return Promise.reject(new Error('Pair with the PC to see installed models.'));
        if (scans.has(kind)) return scans.get(kind);
        const job = bridge(`models?kind=${kind}`, null, null, 300000).then(data => {
            if (!Array.isArray(data?.models)) throw new Error('Invalid model list.');
            return data;
        }).finally(() => { if (scans.get(kind) === job) scans.delete(kind); });
        scans.set(kind, job);
        return job;
    }
    async function scanKinds(kinds, onProgress) {
        const ready = new Map();
        const pending = new Set(kinds);
        const timer = onProgress && setTimeout(() => {
            const waiting = [...pending].map(k => KIND_NAME[k]).join(', ');
            const rows = kinds.filter(k => ready.has(k)).map(k => [k, ready.get(k)]);
            onProgress(rows, kinds.filter(k => !ready.has(k)), 'Still reading ' + waiting + ' on the PC…');
        }, 1500);
        const results = await Promise.allSettled(kinds.map(async k => {
            try {
                const data = await scanKind(k);
                ready.set(k, data);
                return data;
            } finally { pending.delete(k); }
        }));
        clearTimeout(timer);
        const rows = [], failed = [];
        results.forEach((r, i) => {
            if (r.status === 'fulfilled') rows.push([kinds[i], r.value]);
            else {
                failed.push(kinds[i]);
                dlog(`Could not read ${kinds[i]} (${r.reason?.message})`);
            }
        });
        const names = failed.map(k => KIND_NAME[k]).join(', ');
        const warning = !ForgeAuth.ready() ? 'Pair with the PC to see installed models.'
            : failed.length ? `Could not read ${names} on the PC. Pull down to retry.` : '';
        return { rows, failed, warning };
    }
    function refreshOpenModel() {
        if (cur.m && $('civModelModal')?.classList.contains('hidden') === false) paintModel();
    }
    function indexModels(all, failed, warning) {
        have.failed = failed;
        have.warning = warning;
        have.sha = new Set(); have.ver = new Set(); have.verKinds = new Map(); have.model = new Map(); have.modelKind = new Map(); have.hf = new Map(); have.hfKind = new Map(); have.path = new Map(); have.hfPath = new Map(); have.basesBy = {}; have.modelBase = new Map(); have.paths = {};
        all.forEach(([k, d]) => (d.models || []).forEach(m => {
            const b = m.info && typeof m.info.baseModel === 'string' ? m.info.baseModel.trim() : '';
            const bs = have.basesBy[k] = have.basesBy[k] || new Map();
            if (b) bs.set(b, (bs.get(b) || 0) + 1);
            if (m.sha256) have.sha.add(String(m.sha256).toUpperCase());
            // From Hugging Face: its repo and file ("repo::file" -> the checksum it had).
            if (m.info && m.info.hfRepo && m.info.hfFile) { const hk = `${m.info.hfRepo}::${m.info.hfFile}`; have.hf.set(hk, m.sha256 ? String(m.sha256).toUpperCase() : ''); have.hfPath.set(hk, m.path); have.hfKind.set(hk, k); }
            const v = Number(m.info && m.info.modelVersionId), id = Number(m.info && m.info.modelId);
            if (v) { have.ver.add(v); if (!have.path.has(v)) have.path.set(v, m.path); have.verKinds.set(v, (have.verKinds.get(v) || new Set()).add(k)); }
            if (id) { have.model.set(id, (have.model.get(id) || []).concat(v || 0)); have.modelKind.set(id, k); if (b) have.modelBase.set(id, (have.modelBase.get(id) || []).concat(b)); }
            (have.paths[k] = have.paths[k] || new Set()).add(m.path);
        }));
        // Files without info, per kind (dots in ON THE PC's TYPE).
        have.noInfo = {};
        all.forEach(([k, d]) => {
            have.noInfo[k] = noInfoIn(d.models, k);
            files.list[k] = d.models; files.folders[k] = d.folders || []; files.when[k] = Date.now();
        });
        have.ok = all.length > 0;
        if (have.ok) pruneArch();
    }
    function loadInstalled(force) {
        if (!ForgeAuth.ready()) { have.ok = false; return Promise.resolve(false); }
        if (!force && have.at && Date.now() - have.at < 60000) return Promise.resolve(have.ok);
        if (have.busy) return have.busy;
        have.busy = (async () => {
            try {
                const epoch = scanEpoch;
                const current = () => epoch === scanEpoch && ForgeAuth.ready();
                const { rows, failed, warning } = await scanKinds(Object.keys(KINDS), (partial, missing, message) => {
                    if (!current()) return;
                    if (!have.ok && partial.length) indexModels(partial, missing, message);
                    have.warning = message;
                    paintBridge();
                    paintGrid();
                    refreshOpenModel();
                });
                if (!current()) {
                    if (epoch === scanEpoch) have.busy = null;
                    return false;
                }
                // Ignored files: tidied from the kinds read (never from a kind that couldn't be read).
                try { ignTidy(rows.filter(([k]) => !failed.includes(k))); } catch (e) { dlog(`ignored: ${e.message || e}`); }
                indexModels(rows, failed, warning);
                // Gone from the PC (NO LONGER ON THE PC): only from a complete list, never with a type that couldn't be read.
                if (!failed.length) { try { goneCheck(rows); } catch (e) { dlog(`gone check: ${e.message || e}`); } }
            } catch (e) {
                have.ok = false;
                have.warning = 'Could not process the PC model list. Pull down to retry.';
                dlog(`Model list error (${e.message})`);
            }
            have.at = have.warning ? 0 : Date.now(); have.busy = null;
            paintBridge();
            paintPcBar();
            refreshOpenModel();
            return have.ok;
        })();
        return have.busy;
    }
    const shaOf = v => { const f = ((v && v.files) || [])[0]; return f && f.hashes && f.hashes.SHA256 ? String(f.hashes.SHA256).toUpperCase() : ''; };
    // Hugging Face: a file downloaded from this repo is installed while its checksum is the one the repo has now (or isn't
    // known yet: the list has no checksums).
    // A Civitai version: one of its model files on the PC (by checksum), or a file saved from it (its version id). A VAE,
    // config or training data file of the version doesn't make the model installed (a checkpoint whose VAE alone was
    // downloaded showed "v1 installed" and UPDATE), nor does a VAE or text encoder file saved from it, unless the
    // version's own file is a VAE.
    const AUX_FILE = /^(vae|config|training data|archive)$/i, AUX_KIND = k => k === 'vae' || k === 'text_encoder';
    const verInstalled = v => {
        if (v._hf) {
            if ((v.files || []).some(f => f.hashes && f.hashes.SHA256 && have.sha.has(String(f.hashes.SHA256).toUpperCase()))) return true;
            const k = have.hf.get(v.id); return k !== undefined && (!shaOf(v) || !k || k === shaOf(v));
        }
        const main = fileOf(v), auxModel = !!(main && /^vae$/i.test(main.type || ''));
        if ((v.files || []).some(f => (auxModel || !AUX_FILE.test(f.type || '')) && f.hashes && f.hashes.SHA256 && have.sha.has(String(f.hashes.SHA256).toUpperCase()))) return true;
        const kinds = have.verKinds && have.verKinds.get(Number(v.id));
        if (!kinds) return have.ver.has(Number(v.id)) && !have.verKinds;
        return [...kinds].some(k => auxModel || !AUX_KIND(k));
    };
    // INSTALLED / UPDATE on a card: 'update' only when, for a base model you have a version of, Civitai lists a newer
    // version of that same base model and kind (v-pred apart; versions come newest first; see updatesOf / newerOf); a
    // version for another base model isn't one. Several bases: each checked on its own.
    // A file of the model whose version Civitai no longer lists: 'installed'.
    // The updates: per base model you have, the newest version of it newer than your newest of it, with that one of yours
    // ([{ v, mine }], newest first).
    function updatesOf(m) {
        const vs = m.modelVersions || [], out = [];
        if (!have.ok) return out;
        // Hugging Face has no versions: a file you downloaded that has changed in the repo since (unless NOT AN UPDATE).
        if (m._hf) return vs.filter(v => have.hf.has(v.id) && shaOf(v) && have.hf.get(v.id) && have.hf.get(v.id) !== shaOf(v) && !have.sha.has(shaOf(v)) && !notUpd(v.id, shaOf(v))).map(v => ({ v, mine: { name: 'your copy', baseModel: v.baseModel, id: v.id } }));
        // Per base model and kind (v-pred / not) you have, the newest of yours: its update, if any.
        const newest = new Map();
        vs.forEach((v, i) => { if (verInstalled(v)) { const b = `${v.baseModel || ''}|${famOf(v)}`; if (!newest.has(b)) newest.set(b, i); } });
        for (const [, i] of newest) { const u = newerOf(vs, i); if (u) out.push({ v: u, mine: vs[i] }); }
        return out.sort((a, b) => vs.indexOf(a.v) - vs.indexOf(b.v));
    }
    // V-pred and eps models are trained for different checkpoints, though Civitai gives them one base model: a version
    // named v-pred only follows a v-pred one, any other only a non-v-pred one.
    const famOf = v => (/v[-_ ]?pred|v-prediction/i.test(`${(v && v.name) || ''} ${((v && v.files) || []).map(f => f.name).join(' ')}`) ? 'v' : '');
    // A version's name without version numbers and base model words: "v2" and "v3" (or "Illustrious v1" and
    // "Illustrious v2") are one line, so the newer is an update; "Christmas Attire" and "Summer Uniform" (a pack of
    // outfits), or "v2.9" and "Upgrader" / "V4-29B" (for other models) aren't.
    const BASE_WORDS = /\b(illustrious|ilxl|il|noobai|noob|pony|sdxl|xl|sd ?1\.?5|sd ?2|flux(\.1)?( ?[ds])?|anima|qwen|krea|base|epsilon|eps)\b/g;
    const lineOf = v => String((v && v.name) || '').toLowerCase()
        .replace(/\bv(er(sion)?)?[ ._-]?\d+([._]\d+)*[a-z]?\b/g, ' ').replace(/\b\d+([._]\d+)*\b/g, ' ')
        .replace(BASE_WORDS, ' ').replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, ' ').trim();
    // NOT AN UPDATE ({ your version id: [version ids] }; Hugging Face: { "hf:repo::file": [checksums] }). In settings
    // backups. One you mark also stops the older ones counting; a newer one later still does.
    const NOTUPD = 'bojroCivNotUpd';
    const notUpd = (mine, id) => { const l = (store(NOTUPD) || {})[String(mine)]; return Array.isArray(l) && l.includes(String(id)); };
    function setNotUpd(mine, id, on) {
        const all = store(NOTUPD) || {}, k = String(mine), l = (all[k] || []).filter(x => x !== String(id));
        if (on) l.push(String(id));
        if (l.length) all[k] = l; else delete all[k];
        store(NOTUPD, all);
    }
    // vs: newest first; i: yours. The newest newer version of the same base model and kind, unless marked NOT AN UPDATE
    // (that one and older ones don't count).
    function newerOf(vs, i) {
        const mine = vs[i], c = vs.slice(0, i).filter(v => (v.baseModel || '') === (mine.baseModel || '') && famOf(v) === famOf(mine) && lineOf(v) === lineOf(mine));
        const k = c.findIndex(v => notUpd(mine.id, v.id));
        const left = k < 0 ? c : c.slice(0, k);
        return left[0] || null;
    }
    // The versions for the base models searched (BASE MODEL; none picked or none of them: all).
    function baseVs(m) {
        const vs = m.modelVersions || [];
        if (!st.bases.length || m._hf) return vs;
        const b = vs.filter(v => st.bases.includes(v.baseModel));
        return b.length ? b : vs;
    }
    // 'installed' / 'update' for the base models searched; 'other' when only another base's version is on the PC
    // (the card says "<BASE> ON THE PC"); a model on the PC by its id alone only when its version is gone from Civitai.
    function stateOf(m) {
        const vs = m.modelVersions || [];
        if (!vs.length || !have.ok) return '';
        if (m._hf) return updatesOf(m).length ? 'update' : vs.some(verInstalled) ? 'installed' : '';
        const bv = baseVs(m);
        if (bv.some(verInstalled)) return updatesOf(m).some(u => bv.includes(u.mine)) ? 'update' : 'installed';
        if (vs.some(verInstalled)) return 'other';
        // Searched with BASE MODEL: Civitai sends that base's versions only, so a copy of another base shows here.
        const pcB = have.modelBase.get(Number(m.id)) || [];
        if (st.bases.length && pcB.length && !pcB.some(b => st.bases.includes(b))) return 'other';
        return (have.model.get(Number(m.id)) || []).some(id => !id || !vs.some(v => Number(v.id) === id)) ? 'installed' : '';
    }
    const otherBase = m => ((m.modelVersions || []).find(verInstalled) || {}).baseModel || (have.modelBase.get(Number(m.id)) || [])[0] || '';
    function paintBridge() {
        const n = $('civBridgeNote');
        if (!n) return;
        n.textContent = have.warning;
        n.classList.toggle('hidden', !ForgeAuth.ready() || !have.warning);
    }

    // ---- searching ----
    const adult = m => m.nsfw === true || (Number(m.nsfwLevel) || 0) >= 4;
    const pageOf = m => (m._hf ? `${HF}/${m.id}` : `${adult(m) ? 'https://civitai.red' : 'https://civitai.com'}/models/${m.id}`);
    const img = (u, w) => { const t = String(u || ''); if (!/^https:\/\/image\.civitai\.com\//i.test(t)) return t; const o = /\/((?:[a-z]+=[^/,]*,?)+)\/(?=[^/]*$)/i; return o.test(t) ? t.replace(o, `/anim=false,width=${w}/`) : t.replace(/\/([^/]+)$/, `/anim=false,width=${w}/$1`); };
    const firstImg = m => { for (const v of m.modelVersions || []) for (const i of v.images || []) if (i.url && i.type !== 'video' && (st.nsfw || (Number(i.nsfwLevel) || 1) < 4)) return i.url; return ''; };
    // Civitai's base models and types. The last list is kept on the phone and used at once (a search needn't wait for
    // one more Civitai answer each time the app opens); it's read again behind the search. The first time, it's waited for.
    const ENUMS = 'bojroCivEnums';
    function applyEnums(j) {
        const b = j && (j.BaseModel || j.baseModels || j.ActiveBaseModel);
        if (Array.isArray(b) && b.length) run.bases = b.map(String);
        const t = j && (j.ModelType || j.modelTypes);
        if (Array.isArray(t) && !t.includes('Detection')) KINDS.adetailer.types = t.includes('Other') ? ['Other'] : KINDS.adetailer.types;
        detOk = !Array.isArray(t) || t.includes('Detection');
    }
    async function loadEnums() {
        if (run.enums || !window.WcImport || !WcImport.civGet) return;
        run.enums = true;
        const kept = store(ENUMS);
        if (kept && kept.j) applyEnums(kept.j);
        const fresh = (async () => {
            try {
                const r = await WcImport.civGet('https://civitai.com/api/v1/enums', 'text', 'header');
                const j = JSON.parse(r.data), keep = {};
                ['BaseModel', 'baseModels', 'ActiveBaseModel', 'ModelType', 'modelTypes'].forEach(k => { if (Array.isArray(j && j[k])) keep[k] = j[k]; });
                applyEnums(keep);
                store(ENUMS, { j: keep, at: Date.now() });
            } catch (e) { if (!kept) run.enums = false; dlog(`enums: ${e.message || e}`); }
        })();
        if (!kept || !kept.j) await fresh;
    }
    let detOk = true;
    const best = () => st.sort === 'Best Match';
    // Any word order: a search of 2+ words also as its words reversed.
    const orders = q => { const w = String(q || '').trim().split(/\s+/).filter(Boolean); return st.anyOrder && w.length > 1 ? [w.join(' '), w.slice().reverse().join(' ')] : [String(q || '')]; };
    // Two searches' results together in the sort's order (Civitai's own order kept where it has no number for it).
    const SORT_BY = { 'Most Downloaded': m => (m.stats || {}).downloadCount, 'Highest Rated': m => (m.stats || {}).thumbsUpCount, 'Most Liked': m => (m.stats || {}).thumbsUpCount,
        'Most Discussed': m => (m.stats || {}).commentCount, 'Most Collected': m => (m.stats || {}).collectedCount, 'Most Images': m => (m.stats || {}).imageCount,
        Newest: m => Date.parse(((m.modelVersions || [])[0] || {}).publishedAt || m.createdAt || '') || undefined, Oldest: m => -(Date.parse(((m.modelVersions || [])[0] || {}).publishedAt || m.createdAt || '') || 0) || undefined };
    function sortMerged(items) {
        const f = SORT_BY[st.sort];
        if (!f || !items.every(m => typeof f(m) === 'number')) return items;
        return items.map((m, i) => [m, f(m), i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(x => x[0]);
    }
    function query(cursor, q = run.q) {
        const p = new URLSearchParams();
        p.set('limit', best() && q ? '100' : '24');
        (st.kind === ALL ? BROWSE_KINDS.flatMap(k => (k === 'adetailer' ? (detOk ? ['Detection'] : []) : KINDS[k].types)) : KINDS[st.kind].types).forEach(t => p.append('types', t));
        if (q) p.set('query', q);
        if (run.by) p.set('username', run.by);
        // BEST MATCH: by downloads from Civitai, then ranked here (rank()).
        if (best()) p.set('sort', 'Most Downloaded');
        else if (!run.q || st.sort !== 'Highest Rated') p.set('sort', st.sort);
        p.set('period', st.period);
        st.bases.forEach(b => p.append('baseModels', b));
        p.set('nsfw', st.nsfw ? 'true' : 'false');
        if (st.kind === 'adetailer' && !run.q) p.set('query', 'adetailer');
        if (cursor) p.set('cursor', cursor);
        return `https://civitai.com/api/v1/models?${p}`;
    }
    // BEST MATCH: a page ranked by how well the model's name holds the search words (all of them, as a phrase, at the
    // start, the whole name), then its tags and maker, then downloads.
    function rank(items, q) {
        const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, ' ').trim();
        const qq = norm(q), words = qq.split(' ').filter(Boolean);
        if (!words.length) return items;
        const score = m => {
            const n = norm(m.name), tags = norm((m.tags || []).join(' ')), who = norm(m.creator && m.creator.username);
            let s = n === qq ? 1000 : n.startsWith(qq) ? 600 : ` ${n} `.includes(` ${qq} `) ? 400 : n.includes(qq) ? 300 : 0;
            s += 200 * words.filter(w => n.includes(w)).length / words.length;
            s += 30 * words.filter(w => tags.includes(w)).length + (words.some(w => who === w) ? 50 : 0);
            return s + 10 * Math.log10(1 + ((m.stats && m.stats.downloadCount) || 0));
        };
        return items.map((m, i) => [m, score(m), i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(x => x[0]);
    }
    // The last search's first page, shown the moment the tab opens while Civitai (or Hugging Face) answers; only for the
    // same source, TYPE, sort, base models, NSFW setting, search and creator. MORE waits for the fresh results.
    const LAST = 'bojroCivLast';
    const lastSig = () => JSON.stringify([st.src, st.kind, st.src === 'hf' ? st.hfSort : st.sort, st.period, st.bases, !!st.nsfw, run.q, run.by || '']);
    const slim = m => {
        const o = { ...m };
        delete o.description;
        if (o._raw) o._raw = Object.fromEntries(['downloads', 'likes', 'lastModified', 'createdAt', 'trendingScore', st.hfSort].filter(k => k && o._raw[k] != null).map(k => [k, o._raw[k]]));
        o.modelVersions = (m.modelVersions || []).slice(0, 3).map(v => { const x = { ...v, images: (v.images || []).slice(0, 2) }; delete x.description; return x; });
        return o;
    };
    function saveLast() {
        try { localStorage.setItem(LAST, JSON.stringify({ sig: lastSig(), items: run.items.slice(0, 24).map(slim), at: Date.now() })); } catch (e) { try { localStorage.removeItem(LAST); } catch (x) {} }
    }
    function lastItems() { const c = store(LAST); return c && c.sig === lastSig() && Array.isArray(c.items) && c.items.length ? c.items : null; }
    // Fresh results while the old ones are shown: swapped in when still near the top; scrolled down, NEW RESULTS offers them.
    const awayFromTop = () => { const g = $('civGrid'); return !!g && g.getBoundingClientRect().top < -window.innerHeight * 0.5; };
    function newChip(on) {
        let c = $('civNewRes');
        if (!on) { if (c) c.remove(); return; }
        if (!c) {
            c = Object.assign(document.createElement('button'), { type: 'button', id: 'civNewRes', className: 'btn-small btn-save civ-new-res', textContent: 'NEW RESULTS' });
            c.onclick = () => { const f = run.fresh; run.fresh = null; newChip(false); if (!f) return; run.items = f.items; run.next = f.next; run.curs = f.curs; paintGrid(); paintMore(); const g = $('civGrid'); if (g) window.scrollTo({ top: Math.max(0, window.scrollY + g.getBoundingClientRect().top - 140), behavior: 'smooth' }); };
            document.body.appendChild(c);
        }
    }
    // One request at a time per address (a pull to refresh while a search waits joins it, not a second request).
    const inflight = new Map();
    const civPage = url => { if (!inflight.has(url)) inflight.set(url, WcImport.civGet(url, 'text', 'header').finally(() => inflight.delete(url))); return inflight.get(url); };
    // A slow answer says so on the LOADING button (seconds counted from 10).
    let slowTimer = 0;
    function slowTick() { clearInterval(slowTimer); slowTimer = setInterval(() => { if (!run.loading) { clearInterval(slowTimer); return; } paintMore(); }, 1000); }
    const SEARCH_CAP = 20000;
    async function search(more) {
        if (run.loading && more) return;
        if (more && run.stale) return;
        const n = ++run.n;
        run.loading = true; run.t0 = Date.now(); slowTick();
        if (!more) {
            run.items = []; run.next = null; run.curs = null; run.stale = false; run.fresh = null; newChip(false);
            const kept = !st.updates && lastItems();
            if (kept) { run.items = kept; run.stale = true; }
            paintGrid();
        }
        paintMore();
        // Fresh first-page results over shown old ones: false when held for NEW RESULTS.
        const land = (items, next, curs) => {
            if (more || !run.stale) return true;
            run.stale = false;
            if (awayFromTop()) { run.fresh = { items, next, curs }; newChip(true); return false; }
            run.items = [];
            return true;
        };
        try {
            const installed = loadInstalled();
            if (st.updates) await installed;
            else installed.then(() => { if (n === run.n) paintGrid(); });
            await loadEnums();
            if (st.updates) {
                const q = run.q.toLowerCase(), list = await loadUpdates();
                if (n !== run.n) return;
                const has = m => { const nm = String(m.name).toLowerCase(); return st.anyOrder ? q.split(/\s+/).every(w => nm.includes(w)) : nm.includes(q); };
                run.items = list.filter(m => (!q || has(m)) && (!run.by || (m.creator && m.creator.username) === run.by) && (!st.bases.length || st.bases.includes(((m.modelVersions || [])[0] || {}).baseModel)));
                run.next = null;
                $('civEmpty').textContent = run.items.length ? '' : have.warning || (!ForgeAuth.ready() ? 'Pair with the PC to check for updates.' : '') || `No updates for your ${oneOf(st.kind)}s.`;
                return;
            }
            if (st.src === 'hf') {
                const got = await hfSearch(more ? run.next : null);
                if (n !== run.n) return;
                if (!land(got.items, got.next, null)) return;
                run.items = run.items.concat(got.items);
                run.next = got.next;
                if (!more) saveLast();
                $('civEmpty').textContent = run.items.length ? '' : 'Nothing found.';
                return;
            }
            // Hidden here: NSFW ones (Civitai's nsfw=false still sends some) and, for ADETAILER, what isn't a detector:
            // pages read until 12 are left (at most 5).
            const want = best() && run.q ? 0 : 12;
            // Each word order its own search (its own cursor for MORE).
            const qs = run.q ? orders(run.q) : [''], from = more ? (run.curs || [run.next]) : qs.map(() => null);
            const one = async (q, cursor) => {
                let items = [], pages = 0, total = null;
                do {
                    const r = await civPage(query(cursor, q));
                    if (n !== run.n) return null;
                    if (r.status !== 200) throw new Error(`Civitai answered ${r.status}`);
                    const j = JSON.parse(r.data);
                    let got = Array.isArray(j.items) ? j.items : [];
                    if (!st.nsfw) got = got.filter(m => !adult(m));
                    if (st.kind === 'adetailer') got = got.filter(isDetector);
                    items = items.concat(got);
                    cursor = j.metadata && j.metadata.nextCursor || null;
                    if (j.metadata && typeof j.metadata.totalItems === 'number') total = j.metadata.totalItems;
                    pages++;
                    // At most about 20 seconds in all once there's something to show (a slow Civitai, NSFW hidden).
                } while (cursor && items.length < want && pages < 5 && !(items.length && Date.now() - run.t0 > SEARCH_CAP));
                return { items, cursor, total };
            };
            const res = await Promise.all(qs.map((q, i) => (more && !from[i] ? Promise.resolve({ items: [], cursor: null }) : one(q, from[i]))));
            if (n !== run.n || res.some(x => !x)) return;
            const ids = new Set();
            let items = res.flatMap(x => x.items).filter(m => !ids.has(m.id) && ids.add(m.id));
            const curs = res.map(x => x.cursor), cursor = curs.find(Boolean) || null;
            if (best() && run.q) items = rank(items, run.q);
            else if (qs.length > 1) items = sortMerged(items);
            if (!land(items, cursor, curs)) return;
            run.curs = curs;
            const seen = new Set(run.items.map(m => m.id));
            run.items = run.items.concat(items.filter(m => !seen.has(m.id)));
            run.next = cursor;
            if (!more) saveLast();
            run.byN = run.by && res.length === 1 && res[0].total != null ? res[0].total : null;
            paintBy();
            $('civEmpty').textContent = run.items.length ? '' : 'Nothing found.';
        } catch (e) {
            if (n !== run.n) return;
            const who = st.src === 'hf' ? 'Hugging Face' : 'Civitai';
            $('civEmpty').textContent = /timed out|timeout|abort/i.test(String((e && (e.message || e.name)) || e)) ? `${who} didn't answer. Pull down to try again.` : `Couldn't search ${who}: ${(e && e.message) || e}`;
            dlog(`search: ${(e && e.message) || e}`);
        } finally {
            if (n === run.n) { run.loading = false; paintGrid(); paintMore(); }
        }
    }
    // UPDATES: the models on the PC (by their Civitai model id) that stateOf() calls 'update', from Civitai 100 at a
    // time (?ids=); for the TYPE shown, A-Z. Counted when the tab opens, on a TYPE change and after downloads.
    const upd = { kind: null, src: null, items: [], at: 0 };
    async function loadUpdates(force) {
        if (!force && upd.kind === st.kind && upd.src === st.src && upd.at && Date.now() - upd.at < 600000) return upd.items;
        const kind = st.kind, src = st.src;
        await loadInstalled(force);
        if (!have.ok) return [];
        let items = [];
        if (st.src === 'hf') {
            const repos = [...new Set([...have.hf.keys()].filter(k => st.kind === ALL || have.hfKind.get(k) === st.kind).map(k => k.split('::')[0]))];
            for (const r of repos) { try { const hk = [...have.hf.keys()].find(k => k.startsWith(`${r}::`)), m = await hfDetail(r, null, hk ? have.hfKind.get(hk) : null); if (m) items.push(m); } catch (e) { dlog(`HF ${r}: ${e.message || e}`); } }
        }
        const ids = st.src === 'hf' ? [] : [...have.model.keys()].filter(id => id && (st.kind === ALL || have.modelKind.get(id) === st.kind));
        for (let i = 0; i < ids.length; i += 100) {
            const j = await civJson(`https://civitai.com/api/v1/models?ids=${ids.slice(i, i + 100).join(',')}&limit=100&nsfw=true`);
            items = items.concat((j && j.items) || []);
        }
        if (kind !== st.kind || src !== st.src) return upd.items;
        upd.items = items.filter(m => stateOf(m) === 'update').sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
        upd.kind = kind; upd.src = src; upd.at = Date.now();
        try { localStorage.setItem(UPD_SIG, upd.items.map(m => m.id).join(',')); localStorage.setItem(UPD_AT, String(Date.now())); } catch (e) {}
        if (tabOpen()) markSeen(); else paintDock();
        paintBar();
        return upd.items;
    }
    const countUpdates = () => loadUpdates(true).catch(e => dlog(`updates: ${(e && e.message) || e}`));
    // The dot on the dock's Civitai icon: models with updates (the TYPE last browsed) found since the tab was last open;
    // looked for quietly at most every 12 hours after the app connects.
    const UPD_SIG = 'bojroCivUpdSig', UPD_SEEN = 'bojroCivUpdSeen', UPD_AT = 'bojroCivUpdAt';
    const lsGet = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
    const tabOpen = () => { const v = $('view-civ'); return !!v && !v.classList.contains('hidden'); };
    function markSeen() { try { localStorage.setItem(UPD_SEEN, lsGet(UPD_SIG)); } catch (e) {} paintDock(); }
    function paintDock() { const sig = lsGet(UPD_SIG); $('dock-civ')?.classList.toggle('civ-dot', shown() && !!sig && sig !== lsGet(UPD_SEEN) && !tabOpen()); }
    function paintMore() {
        const b = $('civMore');
        const secs = run.loading && run.t0 ? Math.round((Date.now() - run.t0) / 1000) : 0;
        const slow = secs >= 10 ? `${st.src === 'hf' ? 'HUGGING FACE' : 'CIVITAI'} IS SLOW TO ANSWER · ${secs}S` : 'LOADING...';
        if (b) { b.classList.toggle('hidden', !run.next && !run.loading); b.disabled = run.loading || !!run.stale; b.textContent = run.loading ? slow : 'MORE'; }
    }
    // The grid: a card is kept while its look is the same (MORE adds the new page's cards only; a changed badge makes
    // that one card again), so pictures aren't fetched and decoded again. Pictures more than two screens away are let
    // go and come back when scrolled near (not while the tab is away), so memory stays flat however many pages.
    const picWatch = 'IntersectionObserver' in window ? new IntersectionObserver(es => {
        if (!tabOpen()) return;
        es.forEach(e => {
            const im = e.target.querySelector('.civ-thumb img');
            if (!im) return;
            if (e.isIntersecting) { if (!im.getAttribute('src') && im.dataset.src) { if (kept.has(im.dataset.src)) im.decoding = 'sync'; im.src = im.dataset.src; } }
            // Let go only when scrolled far away with the grid in view: a hidden part (ON THE PC, DOWNLOADS open) keeps them.
            else if (im.getAttribute('src') && e.target.offsetParent) im.removeAttribute('src');
        });
    }, { rootMargin: '200% 0px' }) : null;
    function paintGrid() {
        const g = $('civGrid');
        if (!g) return;
        const shown = run.items.filter(m => !(st.hideInstalled && stateOf(m) === 'installed'));
        const old = new Map([...g.querySelectorAll(':scope > .civ-card')].map(c => [c.dataset.id, c]));
        const out = document.createDocumentFragment(), tpl = document.createElement('template');
        let made = 0;
        shown.forEach(m => {
            const html = cardHtml(m), id = String(m.id);
            let c = old.get(id);
            if (c && c._html === html) old.delete(id);
            else {
                tpl.innerHTML = html;
                c = tpl.content.firstElementChild;
                c._html = html;
                c.onclick = () => openModel(run.items.find(x => String(x.id) === c.dataset.id));
                if (picWatch) picWatch.observe(c);
                made++;
            }
            out.appendChild(c);
        });
        if (picWatch) old.forEach(c => picWatch.unobserve(c));
        g.replaceChildren(out);
        if (made && window.lucide) lucide.createIcons();
    }
    function cardHtml(m) {
        const v = baseVs(m)[0] || {}, s = stateOf(m), u = firstImg(m);
        return `<button type="button" class="civ-card" data-id="${m.id}">
            <div class="civ-thumb">${u ? `<img loading="lazy" decoding="async" src="${esc(img(u, 320))}" data-src="${esc(img(u, 320))}" alt="" onload="CivitaiTab.keepPic(this.dataset.src)">` : '<i data-lucide="image-off" width="28" height="28"></i>'}</div>
            <div class="civ-badges"><span class="civ-b">${esc(String(v.baseModel || '').toUpperCase())}</span>${s === 'other' ? `<span class="civ-b civ-b-other">${esc(String(otherBase(m)).toUpperCase())} ON THE PC</span>` : s ? `<span class="civ-b ${s === 'installed' ? 'inst' : 'upd'}">${s === 'installed' ? 'INSTALLED' : 'UPDATE'}</span>` : ''}</div>
            <div class="civ-info"><div class="civ-name">${esc(m.name)}</div><div class="civ-meta"><span>${m.creator && m.creator.username ? `by ${esc(m.creator.username)}` : esc(TYPE_LABEL[m.type] || m.type)}</span></div>
            <div class="civ-meta"><span>⬇ ${short(m.stats && m.stats.downloadCount)}</span><span>♥ ${short(m.stats && (m.stats.thumbsUpCount || m.stats.favoriteCount))}</span></div></div></button>`;
    }

    // ---- the bar ----
    // The filters: TYPE / BASE MODEL / SORT boxes and HIDE INSTALLED / UPDATES / NSFW buttons; with Config > Interface >
    // Filters in a panel (bojroCivPanel), TYPE / SORT and a filter button whose panel holds the rest (badge: how many on).
    const panelOn = () => true;
    const baseText = () => (st.bases.length ? (st.bases.length > 1 ? `${st.bases[0]} +${st.bases.length - 1}` : st.bases[0]) : 'Any');
    const filtersOn = () => (st.bases.length ? 1 : 0) + (st.hideInstalled ? 1 : 0) + (st.updates ? 1 : 0) + (st.nsfw ? 1 : 0) + (st.period !== 'AllTime' && st.src !== 'hf' ? 1 : 0);
    function paintBar() {
        const panel = panelOn();
        $('civFilters').classList.toggle('civ-panel', panel);
        $('civKindChip').querySelector('b').textContent = KIND_NAME[st.kind] || (KINDS[st.kind] || {}).label || st.kind;
        const base = $('civBaseChip');
        base.classList.toggle('on', st.bases.length > 0);
        base.querySelector('b').textContent = baseText();
        $('civSortChip').querySelector('b').textContent = st.src === 'hf' ? (HF_SORTS.find(x => x[0] === st.hfSort) || HF_SORTS[0])[2] : `${SORT_SHORT[st.sort] || st.sort}${st.period !== 'AllTime' && !panel ? ` · ${PERIOD_NAME[st.period]}` : ''}`;
        const n = filtersOn(), fb = $('civFiltBtn');
        fb.classList.toggle('on', n > 0);
        $('civFiltN').textContent = n;
        $('civFiltN').classList.toggle('hidden', !n);
        $('civHideChip').classList.toggle('on', st.hideInstalled);
        $('civUpdChip').classList.toggle('on', st.updates);
        $('civUpdChip').textContent = upd.kind === st.kind && upd.src === st.src && upd.at ? `UPDATES (${upd.items.length})` : 'UPDATES';
        // The source: CIVITAI / HUGGING FACE; Hugging Face's own sorts, no period.
        document.querySelectorAll('#civSrcSeg [data-s]').forEach(b => b.classList.toggle('active', b.dataset.s === st.src));
        $('civQ').placeholder = run.by ? `Search ${run.by}'s models` : 'Search or paste a link';
        paintBy();
        $('civFilters').classList.toggle('civ-src-hf', st.src === 'hf');
        $('civNsfwChip').classList.toggle('on', st.nsfw);
        if (!$('civFiltModal').classList.contains('hidden')) paintFilt();
        $('civQClear').classList.toggle('hidden', !$('civQ').value);
    }
    // The uploader's name chip above the search (the model count when Civitai gives one).
    function paintBy() {
        $('civByRow').classList.toggle('hidden', !run.by);
        $('civByName').textContent = run.by || '';
        $('civByN').textContent = run.by && run.byN != null ? `${run.byN} model${run.byN === 1 ? '' : 's'}` : '';
    }
    function setKind(k) { if ((!BROWSE_KINDS.includes(k) && k !== ALL) || k === st.kind) return; st.kind = k; save(); paintBar(); search().then(() => { if (!st.updates) countUpdates(); }); }
    function toggle(what) { st[what] = !st[what]; save(); paintBar(); if (what === 'hideInstalled') paintGrid(); else search(); }
    // A link pasted (or typed and searched) opens that model; the box goes back to the search it held.
    let linkT = 0;
    function onQuery(e) {
        $('civQClear').classList.toggle('hidden', !$('civQ').value);
        if (e && e.key === 'Enter') { e.preventDefault(); go(); return; }
        clearTimeout(linkT);
        if (!e && linkOf($('civQ').value)) linkT = setTimeout(() => { if (linkOf($('civQ').value)) go(); }, 250);
    }
    function go() {
        const t = $('civQ').value.trim();
        // The link stays in the box until its window shows (or it fails); then the box goes back to the search.
        if (linkOf(t)) { $('civQ').blur(); openUrl(t).finally(() => { if ($('civQ').value.trim() === t) { $('civQ').value = run.q; paintBar(); } }); return; }
        run.q = t; $('civQ').blur(); search();
    }
    // A Civitai model page (any of its domains; ?modelVersionId=), a Civitai download link (a version), or a Hugging Face
    // repo (/blob/ or /resolve/ names its file).
    function linkOf(t) {
        t = String(t || '').trim();
        if (!/^https?:\/\//i.test(t) && !/^(www\.)?(civitai\.[a-z]+|huggingface\.co)\//i.test(t)) return null;
        const id = (t.match(/civitai\.[a-z]+\/models\/(\d+)/i) || [])[1], ver = (t.match(/modelVersionId=(\d+)/i) || [])[1], dl = (t.match(/civitai\.[a-z]+\/api\/download\/models\/(\d+)/i) || [])[1];
        if (id) return { civ: Number(id), ver: Number(ver) || null, red: /civitai\.red/i.test(t) };
        if (dl) return { civVer: Number(dl), red: /civitai\.red/i.test(t) };
        const hf = (t.match(/huggingface\.co\/([\w.-]+\/[\w.-]+)/i) || [])[1];
        if (hf && !/^(api|datasets|spaces|docs|models|blog|papers|collections)\//i.test(hf)) return { hf: hf.replace(/\.git$/, ''), file: ((t.match(/\/(?:blob|resolve)\/[^/]+\/([^?#]+)/) || [])[1] || null) };
        return null;
    }
    async function openUrl(t, keep) {
        const l = linkOf(t);
        if (!l) return;
        const o = keep ? { keep: true } : null;
        try {
            await loadInstalled();
            if (l.hf) {
                // The repo's files as the kind they are (the TYPE's first, then the others).
                const { data } = await hfGet(`${HF}/api/models/${l.hf.split('/').map(encodeURIComponent).join('/')}`);
                if (!data) { toast('Hugging Face has no model at that link.'); return; }
                const ks = [st.kind].concat(BROWSE_KINDS).filter((k, i, a) => k !== ALL && a.indexOf(k) === i), k = ks.find(x => hfModel(data, x));
                if (!k) { toast('No file in that repo the app can install.'); return; }
                const m = await hfDetail(l.hf, null, k);
                if (!m) { toast('No file in that repo the app can install.'); return; }
                const file = l.file ? decodeURIComponent(l.file) : null;
                openModel(m, (file && (m.modelVersions.find(x => x.files[0].path === file) || {}).id) || null, o);
                return;
            }
            let id = l.civ, ver = l.ver;
            if (l.civVer) { const v = await civJson(`https://civitai.com/api/v1/model-versions/${l.civVer}`); if (!v || !v.modelId) { toast('Civitai has no model at that link.'); return; } id = v.modelId; ver = l.civVer; }
            const m = await civJson(`https://${l.red ? 'civitai.red' : 'civitai.com'}/api/v1/models/${id}`);
            if (!m) { toast('Civitai has no model at that link.'); return; }
            openModel(m, ver, o);
        } catch (e) { toast(`Couldn't open the link: ${(e && e.message) || e}`); dlog(`link ${t}: ${(e && e.message) || e}`); }
    }
    function clearQ() { $('civQ').value = ''; run.q = ''; paintBar(); search(); }
    // The uploader's name in the model window: BROWSE on that site with only their models (any open settings windows
    // close, as UPDATE does). × on the name chip goes back to everyone's.
    function byCreator() {
        const m = cur.m, who = m && m.creator && m.creator.username;
        if (!who) return;
        nav = []; hide('civModelModal');
        if (!$('civFileModal').classList.contains('hidden')) hide('civFileModal');
        if (!$('loraConfigModal').classList.contains('hidden') && typeof closeConfigModal === 'function') closeConfigModal();
        if (!$('checkpointConfigModal').classList.contains('hidden') && typeof closeCheckpointConfig === 'function') closeCheckpointConfig();
        if (typeof switchTab === 'function') switchTab('civ');
        const src = m._hf ? 'hf' : 'civitai';
        if (st.src !== src) { st.src = src; save(); }
        if (st.updates) { st.updates = false; save(); }
        setPane('browse');
        run.by = who; run.byN = null; run.q = ''; $('civQ').value = '';
        paintBar(); search();
        window.scrollTo({ top: 0, behavior: 'instant' });
    }
    function clearBy() { if (!run.by) return; run.by = null; run.byN = null; paintBar(); search(); }
    // A small menu under a button (as the sort menus): one choice.
    function menu(btn, title, opts, cur, pick, extra) {
        document.getElementById('thumbMenu')?.remove();
        const m = document.createElement('div');
        m.id = 'thumbMenu';
        m.className = 'modal wxp-menu sort-menu';
        m.innerHTML = `<div class="thumb-menu-box"><div class="sort-menu-h">${esc(title)}</div>` + opts.map(([k, l]) => `<button type="button" class="btn-small${k === cur ? ' on' : ''}" data-k="${esc(k)}">${esc(l)}${k === cur ? '<i class="sort-ck" data-lucide="check" width="16" height="16"></i>' : ''}</button>`).join('') + '</div>';
        m.onclick = e => { if (e.target === m) m.remove(); };
        m.querySelectorAll('button[data-k]').forEach(b => { b.onclick = () => { m.remove(); pick(b.dataset.k); }; });
        if (extra) extra(m.firstChild, () => m.remove());
        document.body.appendChild(m);
        if (window.lucide) lucide.createIcons();
        const r = btn.getBoundingClientRect(), box = m.firstChild;
        box.style.left = `${Math.max(8, Math.min(r.right - box.offsetWidth, window.innerWidth - box.offsetWidth - 8))}px`;
        box.style.top = `${Math.min(r.bottom + 6, window.innerHeight - box.offsetHeight - 8)}px`;
    }
    // SORT BY, with the period the counts are over (OVER: ALL TIME ... DAY) under it; with the filter panel, the panel has it.
    const sortMenu = btn => st.src === 'hf' ? menu(btn, 'SORT BY', HF_SORTS.map(x => [x[0], x[1]]), st.hfSort, k => { st.hfSort = k; save(); paintBar(); search(); }) : menu(btn, 'SORT BY', SORTS.map(s => [s, s.toUpperCase()]), st.sort, k => { st.sort = k; save(); paintBar(); search(); }, panelOn() ? null : (box, close) => {
        box.insertAdjacentHTML('beforeend', `<div class="sort-menu-h civ-over-h">OVER</div><div class="civ-over">${Object.entries(PERIODS).map(([k, l]) => `<button type="button" class="civ-chip${k === st.period ? ' on' : ''}" data-p="${k}">${l}</button>`).join('')}</div>`);
        box.querySelectorAll('[data-p]').forEach(b => { b.onclick = () => { close(); if (st.period !== b.dataset.p) { st.period = b.dataset.p; save(); paintBar(); search(); } }; });
    });
    // ALL, a line, then the kinds A-Z.
    const byLabel = ks => ks.slice().sort((a, b) => KINDS[a].label.localeCompare(KINDS[b].label));
    const kindMenu = btn => menu(btn, 'TYPE', [[ALL, 'ALL']].concat(byLabel(BROWSE_KINDS).map(k => [k, KINDS[k].label])), st.kind, setKind, sepAfterAll);
    function sepAfterAll(box) { const a = box.querySelector('[data-k="all"]'); if (a) a.insertAdjacentHTML('afterend', '<div class="civ-menu-sep"></div>'); }

    // ---- windows ----
    function show(id) { const m = $(id); if (m.classList.contains('hidden') && typeof lockBodyScroll === 'function') lockBodyScroll(); m.classList.remove('hidden'); }
    function hide(id) { const m = $(id); if (!m || m.classList.contains('hidden')) return; m.classList.add('hidden'); if (typeof unlockBodyScroll === 'function') unlockBodyScroll(); }
    // The filter panel (Filters in a panel): base models (those of the TYPE's files on the PC, most first, else the usual
    // ones; ALL opens the Base Model window over it), HIDE INSTALLED / UPDATES / NSFW, OVER. Changes are kept as a draft
    // and searched when it closes, any way (DONE, ×, back, a tap outside).
    let fd = null;
    function openFilters() {
        fd = { bases: st.bases.slice(), hideInstalled: st.hideInstalled, updates: st.updates, nsfw: st.nsfw, period: st.period, anyOrder: st.anyOrder };
        paintFilt();
        show('civFiltModal');
        loadInstalled().then(() => { if (fd) paintFilt(); });
    }
    function myBases() {
        const m = new Map();
        Object.entries(have.basesBy || {}).forEach(([k, bs]) => { if (st.kind === ALL || k === st.kind) bs.forEach((n, b) => m.set(b, (m.get(b) || 0) + n)); });
        return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => x[0]);
    }
    function paintFilt() {
        if (!fd) return;
        const mine = myBases(), common = mine.length ? mine : BASES0.filter(b => b !== 'Other').slice(0, 7), shown = [...new Set(fd.bases.concat(common))];
        $('civFiltBases').innerHTML = shown.map(b => `<button type="button" class="civ-chip${fd.bases.includes(b) ? ' on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('') + `<button type="button" class="civ-chip civ-filt-all">ALL ${run.bases.length}...</button>`;
        $('civFiltBases').querySelectorAll('[data-b]').forEach(x => { x.onclick = () => { const b = x.dataset.b; fd.bases = fd.bases.includes(b) ? fd.bases.filter(y => y !== b) : fd.bases.concat(b); paintFilt(); }; });
        $('civFiltBases').querySelector('.civ-filt-all').onclick = () => openBase(true);
        $('civFiltHide').classList.toggle('on', fd.hideInstalled);
        $('civFiltUpd').classList.toggle('on', fd.updates);
        $('civFiltUpd').textContent = $('civUpdChip').textContent;
        $('civFiltNsfw').classList.toggle('on', fd.nsfw);
        if ($('civFiltOrder')) { $('civFiltOrder').checked = !!fd.anyOrder; $('civFiltOrderRow').classList.toggle('hidden', st.src === 'hf'); }
        $('civFiltOverH').classList.toggle('hidden', st.src === 'hf');
        $('civFiltOver').classList.toggle('hidden', st.src === 'hf');
        $('civFiltOver').innerHTML = Object.entries(PERIODS).map(([k, l]) => `<button type="button" class="civ-chip${k === fd.period ? ' on' : ''}" data-p="${k}">${l}</button>`).join('');
        $('civFiltOver').querySelectorAll('[data-p]').forEach(x => { x.onclick = () => { fd.period = x.dataset.p; paintFilt(); }; });
    }
    function filtToggle(what) { if (fd) { fd[what] = !fd[what]; paintFilt(); } }
    function filtOrder(on) { if (fd) fd.anyOrder = !!on; }
    function filtDone(clear) {
        if (clear && fd) fd = { bases: [], hideInstalled: false, updates: false, nsfw: false, period: 'AllTime', anyOrder: fd.anyOrder };
        hide('civFiltModal');
    }
    function filtClosed() {
        if (!fd) return;
        const d = fd; fd = null;
        const words = String(run.q || '').trim().split(/\s+/).filter(Boolean).length;
        const same = d.bases.length === st.bases.length && d.bases.every(b => st.bases.includes(b)) && ['hideInstalled', 'updates', 'nsfw', 'period'].every(k => d[k] === st[k]) && (d.anyOrder === st.anyOrder || words < 2);
        if (same) return;
        const onlyHide = d.hideInstalled !== st.hideInstalled && d.bases.length === st.bases.length && d.bases.every(b => st.bases.includes(b)) && ['updates', 'nsfw', 'period'].every(k => d[k] === st[k]) && (d.anyOrder === st.anyOrder || words < 2);
        Object.assign(st, { bases: d.bases, hideInstalled: d.hideInstalled, updates: d.updates, nsfw: d.nsfw, period: d.period, anyOrder: d.anyOrder });
        save(); paintBar();
        if (onlyHide) paintGrid(); else search();
    }
    function setPanel(on) {
        try { localStorage.setItem('bojroCivPanel', on ? 'true' : 'false'); } catch (e) {}
        paintBar();
    }
    // Base model: several at once. Closed any way (DONE, ×, back, a tap outside): the picks are kept (a MutationObserver
    // sees it hidden). From the Filters window: over it, the picks go into its draft and it's back on top (no search yet).
    let baseSel = [], baseOpen = false, baseFromFilt = false;
    function openBase(fromFilt) {
        baseFromFilt = !!(fromFilt === true && fd);
        baseSel = (baseFromFilt ? fd.bases : st.bases).slice();
        paintBase();
        baseOpen = true;
        if (baseFromFilt) document.body.appendChild($('civBaseModal'));
        show('civBaseModal');
        $('civBaseList').scrollTop = 0;
    }
    function baseClosed() {
        if (!baseOpen) return;
        baseOpen = false;
        if (baseFromFilt) { baseFromFilt = false; if (fd) { fd.bases = baseSel.slice(); paintFilt(); } return; }
        const same = baseSel.length === st.bases.length && baseSel.every(b => st.bases.includes(b));
        st.bases = baseSel.slice(); save(); paintBar();
        if (!same) search();
    }
    function paintBase() {
        const list = run.bases.concat(baseSel.filter(b => !run.bases.includes(b)));
        $('civBaseList').innerHTML = list.map(b => `<button type="button" class="civ-chip${baseSel.includes(b) ? ' on' : ''}" data-b="${esc(b)}">${esc(b)}</button>`).join('');
        $('civBaseList').querySelectorAll('[data-b]').forEach(c => { c.onclick = () => { const b = c.dataset.b; baseSel = baseSel.includes(b) ? baseSel.filter(x => x !== b) : baseSel.concat(b); paintBase(); }; });
    }
    function baseDone(clear) { if (clear) baseSel = []; hide('civBaseModal'); baseClosed(); }

    // The model: a cover picture, Description (folded), versions, trigger words, the file, then Example images and Images
    // from users (folded, 18 at a time); DOWNLOAD.
    const cur = { m: null, v: null, desc: false, ex: false, exN: 18, users: false };
    // Models opened from links in the window, to go back to: [{ m, v, top }].
    let nav = [];
    // opts.keep: a link followed (the one before goes on nav); opts.nav: a way back to keep (from Analyze).
    function openModel(m, verId, opts) {
        if (!m) return;
        opts = opts || {};
        if (opts.keep && cur.m && !$('civModelModal').classList.contains('hidden')) nav.push({ m: cur.m, v: cur.v, top: $('civModelBody').scrollTop });
        else nav = opts.nav ? opts.nav.slice() : [];
        cur.exN = 18; cur.users = false; usr.reset();
        // Opened on the version asked for (a link's), else its update, else the newest for the base model searched.
        const up = updatesOf(m)[0], asked = verId != null ? (m.modelVersions || []).find(x => String(x.id) === String(verId)) : null;
        cur.m = m; cur.v = asked || (up ? up.v : baseVs(m)[0] || (m.modelVersions || [])[0] || null); cur.desc = false; cur.ex = false;
        // Hugging Face: the files' sizes and checksums and the README come with the repo's own page.
        if (m._hf && !m._detail) {
            const was = cur.v && cur.v.id;
            hfDetail(m.id, m).then(() => {
                if (cur.m !== m) return;
                // The repo's own page gives new file entries (with checksums): its update, else the one that was picked.
                const u = updatesOf(m)[0];
                cur.v = u ? u.v : m.modelVersions.find(x => x.id === (cur.v && cur.v.id) || x.id === was) || m.modelVersions[0] || null;
                paintModel();
            }).catch(e => dlog(`HF ${m.id}: ${e.message || e}`));
        }
        paintModel();
        loadActive().then(() => { if (cur.m === m) paintModel(); });
        // Last in the page: above LoRA / Checkpoint settings when opened from their file section.
        document.body.appendChild($('civModelModal'));
        show('civModelModal');
        $('civModelBody').scrollTop = opts.top || 0;
    }
    // Back and CLOSE: the model a link was followed from, where it was; else closed.
    function back() {
        const p = nav.pop();
        if (!p) { hide('civModelModal'); return; }
        const keep = nav.slice();
        openModel(p.m, p.v && p.v.id, { nav: keep, top: p.top });
        requestAnimationFrame(() => { $('civModelBody').scrollTop = p.top || 0; });
    }
    function closeModel() { if (nav.length) { back(); return; } hide('civModelModal'); }
    // A link to a model (Civitai's or Hugging Face's) opened in the model window; false for any other link.
    function modelLink(u) {
        if (!linkOf(u)) return false;
        openUrl(u, true);
        return true;
    }
    const fileOf = v => { const fs = (v && v.files) || []; return fs.find(f => f.primary && f.type === 'Model') || fs.find(f => f.type === 'Model') || fs.find(f => f.primary) || fs[0] || null; };
    // A generic name from Civitai's API ("LoRA.safetensors"): the download gives the real one (bridge 1.6.4); until then,
    // and with an older bridge, the model's name.
    const GENERIC_FILE = /^(lora|lycoris|locon|loha|lokr|dora|model|checkpoint|ckpt|embedding|textual[ _-]?inversion|vae|controlnet|upscaler|weights?|pytorch_lora_weights|adapter_model|file|download)$/i;
    const genericFile = (m, f) => !!(f && !(m && m._hf) && !/\.zip$/i.test(f.name) && GENERIC_FILE.test(String(f.name).replace(/\.[^.]+$/, '')));
    const queuedName = (m, f) => (genericFile(m, f) ? `${safe(m.name).slice(0, 120) || 'model'}${(String(f.name).match(/\.[^.]+$/) || [''])[0]}` : f.name);
    function paintModel() {
        const m = cur.m, v = cur.v || {};
        $('civModelTitle').textContent = m.name; $('civModelTitle').classList.remove('full');
        // One cover picture (a 450px copy); the others only when Example images is opened (200px copies).
        const imgs = (v.images || []).filter(i => i.url && i.type !== 'video' && (st.nsfw || (Number(i.nsfwLevel) || 1) < 4));
        const badge = i => (i.meta && i.meta.prompt ? '<span class="civ-shot-p">PROMPT</span>' : '');
        $('civCover').innerHTML = imgs.length ? `<button type="button" class="civ-cover-b"><img decoding="async" src="${esc(img(imgs[0].url, 450))}" alt="">${badge(imgs[0])}</button>` : '<div class="civ-noimg">No pictures</div>';
        const cb = $('civCover').querySelector('button');
        if (cb) cb.onclick = () => openPic('ex', 0);
        const ex = imgs.slice(1);
        $('civExWrap').classList.toggle('hidden', !ex.length);
        $('civExTitle').textContent = `Example images (${ex.length})`;
        $('civExHead').classList.toggle('open', cur.ex);
        $('civExBody').classList.toggle('hidden', !cur.ex);
        // 18 at a time (LOAD MORE), as Images from users.
        $('civEx').innerHTML = cur.ex ? ex.slice(0, cur.exN).map((i, k) => `<button type="button" data-k="${k}"><img decoding="async" src="${esc(img(i.url, 200))}" data-full="${esc(i.url)}" onerror="civRetryPic(this)" alt="">${badge(i)}</button>`).join('') : '';
        $('civEx').querySelectorAll('button').forEach(b => { b.onclick = () => openPic('ex', 1 + +b.dataset.k); });
        $('civExMore').classList.toggle('hidden', !cur.ex || ex.length <= cur.exN);
        paintUsers();
        if (window.lucide) lucide.createIcons();
        const desc = clean(m.description) + (clean(v.description) ? `<p class="civ-about">About ${esc(v.name || 'this version')}</p>${clean(v.description)}` : '');
        $('civDescWrap').classList.toggle('hidden', !desc);
        $('civDesc').innerHTML = desc;
        $('civDesc').classList.toggle('short', !cur.desc);
        $('civDescHead').classList.toggle('open', cur.desc);
        $('civDesc').querySelectorAll('a[data-url]').forEach(a => { a.onclick = e => { e.preventDefault(); if (!modelLink(a.dataset.url) && window.openExternalLink) openExternalLink(a.dataset.url); }; });
        requestAnimationFrame(() => { const d = $('civDesc'); $('civDescMore').classList.toggle('hidden', cur.desc || d.scrollHeight <= d.clientHeight + 2); });
        // The model's page (reviews, its whole gallery, other files, licence) from the maker line.
        $('civModelMeta').innerHTML = `${m.creator && m.creator.username ? `<button type="button" class="civ-meta-by" onclick="CivitaiTab.byCreator()"><i data-lucide="user" width="13" height="13"></i>by ${esc(m.creator.username)}<i data-lucide="chevron-right" width="13" height="13"></i></button>` : '<span></span>'}<span>⬇ ${short(m.stats && m.stats.downloadCount)}</span><span>♥ ${short(m.stats && (m.stats.thumbsUpCount || m.stats.favoriteCount))}</span><button type="button" class="civ-meta-page" onclick="CivitaiTab.openPage()"><i data-lucide="external-link" width="13" height="13"></i><span id="civPageBtnT"></span></button>`;
        if (window.lucide) lucide.createIcons();
        // Yours: ✓ INSTALLED; the newer one for a base model you have: ● UPDATE.
        const ups = updatesOf(m), upOf = x => ups.find(u => u.v === x), mineOf = x => ups.find(u => u.mine === x);
        $('civVersH').textContent = m._hf ? 'File' : 'Version';
        $('civFileWrap').classList.toggle('hidden', !!m._hf);
        $('civPageBtnT').textContent = m._hf ? 'HUGGING FACE' : 'CIVITAI';
        $('civVers').innerHTML = (m.modelVersions || []).map(x => `<button type="button" class="civ-chip${x === cur.v ? ' on' : ''}" data-v="${esc(x.id)}"><span class="civ-v-name">${esc(x.name)}${m._hf ? (fileOf(x) && fileOf(x).sizeKB ? ` · ${mb(fileOf(x).sizeKB)}` : '') : ` · ${esc(x.baseModel || '')}`}</span>${verInstalled(x) ? '<span class="civ-v-inst">✓ INSTALLED</span>' : upOf(x) ? '<span class="civ-v-upd">● UPDATE</span>' : ''}</button>`).join('')
            + (m._hf ? `<div class="civ-meta civ-hf-base"><span>${esc(m._base ? `${m._base} · from the repo's base_model tag` : 'No base_model tag on the repo')}</span></div>` : '');
        $('civVers').querySelectorAll('[data-v]').forEach(b => { b.onclick = () => { cur.v = m.modelVersions.find(x => String(x.id) === b.dataset.v); cur.exN = 18; paintModel(); }; });
        const words = (v.trainedWords || []).filter(Boolean);
        $('civTrigWrap').classList.toggle('hidden', !words.length);
        // Each trigger word copies its text when tapped (a brief accent outline, "Copied").
        $('civTrig').innerHTML = words.map((w, i) => `<button type="button" data-w="${i}">${esc(w)}</button>`).join('');
        $('civTrig').querySelectorAll('[data-w]').forEach(b => { b.onclick = () => {
            const w = words[+b.dataset.w];
            if (window.copyAnalyzerText) copyAnalyzerText(w); else if (navigator.clipboard) navigator.clipboard.writeText(w).catch(() => {});
            b.classList.add('copied'); setTimeout(() => b.classList.remove('copied'), 600);
        }; });
        const f = fileOf(v);
        // The version's date (Civitai's publish date; this line isn't shown for Hugging Face, which has none per file).
        $('civFile').textContent = f ? [f.name, mb(f.sizeKB), day(v.publishedAt || v.createdAt)].filter(Boolean).join(' · ') : 'No file';
        const inst = verInstalled(v), q = !inst && have.ok !== false && run.active > 0, up = upOf(v), newer = mineOf(v);
        const dl = $('civModelGo');
        const unchecked = !ForgeAuth.ready() || !have.ok || have.failed.includes(kindOf(m));
        dl.textContent = inst ? 'INSTALLED' : q ? 'ADD TO QUEUE' : up ? 'UPDATE' : 'DOWNLOAD';
        dl.disabled = inst || !f || unchecked;
        dl.classList.toggle('civ-go-off', inst);
        const note = $('civModelNote');
        const base = x => x.baseModel || 'its base model';

        const gated = m._hf && m.gated && !hfToken() ? 'Gated: accept its terms on Hugging Face and set a token in Config > Connection.' : '';
        // An update: NOT AN UPDATE beside it. One marked so: UNDO.
        const marked = !up && have.ok !== false ? markedFor(m, v) : null;
        const text = unchecked ? (have.warning || (ForgeAuth.ready() ? 'Checking installed models on the PC…' : 'Pair with the PC for downloads.'))
            : [m._hf && up ? 'Changed on Hugging Face since you downloaded it. Your copy stays.' : up ? `Newer than your version "${up.mine.name}". Yours stays on the PC.` : marked ? `Not an update of ${m._hf ? 'your copy' : `your version "${marked.name}"`}.` : newer && !m._hf ? `"${newer.v.name}" is newer: tap it to update.` : '', gated, q ? queueLine() : ''].filter(Boolean).join(' ');
        note.classList.toggle('civ-note-q', have.ok !== false && (q || !!up || !!newer || !!marked));
        note.innerHTML = up || marked ? `<div class="civ-nu-row"><span>${esc(text)}</span>${up ? '<button type="button" class="civ-nu">NOT AN UPDATE</button>' : '<button type="button" class="civ-nu-undo">UNDO</button>'}</div>` : esc(text);
        const nb = note.querySelector('button');
        if (nb) nb.onclick = () => { if (up) setNotUpd(up.mine.id, m._hf ? shaOf(up.v) : up.v.id, true); else setNotUpd(marked.id, m._hf ? shaOf(v) : v.id, false); upd.at = 0; paintModel(); paintGrid(); countUpdates().then(() => { if (st.updates) search(); }); };
        if (m._hf && !m._detail) dl.disabled = true;
    }
    // The version of yours that v was marked NOT AN UPDATE for (shown with UNDO), if any.
    function markedFor(m, v) {
        if (m._hf) return have.hf.has(v.id) && shaOf(v) && notUpd(v.id, shaOf(v)) ? { id: v.id, name: 'your copy' } : null;
        return (m.modelVersions || []).find(x => verInstalled(x) && notUpd(x.id, v.id)) || null;
    }
    // ADD TO QUEUE: what's already downloading or waiting on the PC.
    const queueLine = () => run.active === 1 ? '1 download running: this one starts after it.' : `${run.active} downloads queued: this one starts after them.`;
    async function loadActive() {
        try { run.active = ((await bridge('downloads')).downloads || []).filter(d => d.state === 'queued' || d.state === 'running').length; } catch (e) { run.active = 0; }
    }
    function fold(what) {
        if (what === 'desc') cur.desc = !cur.desc; else if (what === 'users') cur.users = !cur.users; else cur.ex = !cur.ex;
        paintModel();
    }
    function exMore() { cur.exN += 18; paintModel(); }
    // Images from users: Civitai's images of the version (most reactions first), 18 at a time, small copies (200px);
    // read when the section is opened. Not for Hugging Face. NSFW off: only images Civitai rates safe.
    const NSFW_LEVEL = { None: 1, Soft: 2, Mature: 4, X: 8 };
    // A small copy that didn't load: tried once more, then the full picture.
    window.civRetryPic = el => {
        const n = +(el.dataset.tries || 0);
        if (n >= 2) { el.onerror = null; return; }
        el.dataset.tries = n + 1;
        const src = el.getAttribute('src') || '';
        setTimeout(() => { el.src = n === 0 ? src + (src.includes('?') ? '&' : '?') + 'r=1' : el.dataset.full; }, 400);
    };
    const usr = { vid: null, items: [], next: null, loading: false, done: false, err: '', n: 0, reset() { Object.assign(this, { vid: null, items: [], next: null, loading: false, done: false, err: '' }); this.n++; } };
    async function loadUsers(more) {
        const v = cur.v;
        if (!v || cur.m._hf || usr.loading) return;
        if (usr.vid !== v.id) { usr.reset(); usr.vid = v.id; }
        if (more ? !usr.next : usr.done) return;
        const n = usr.n;
        usr.loading = true; paintUsers();
        try {
            const p = new URLSearchParams({ modelVersionId: v.id, limit: '18', sort: 'Most Reactions', nsfw: st.nsfw ? 'X' : 'None' });
            if (more) p.set('cursor', usr.next);
            const j = await civJson(`https://civitai.com/api/v1/images?${p}`);
            if (n !== usr.n) return;
            const got = ((j && j.items) || []).filter(i => i && i.url && (!i.type || i.type === 'image')).map(i => Object.assign({}, i, { nsfwLevel: typeof i.nsfwLevel === 'number' ? i.nsfwLevel : (NSFW_LEVEL[i.nsfwLevel] || (i.nsfw ? 4 : 1)) }))
                .filter(i => st.nsfw || i.nsfwLevel < 4);
            usr.items = usr.items.concat(got);
            usr.next = (j && j.metadata && j.metadata.nextCursor) || null;
            usr.done = true; usr.err = '';
        } catch (e) { if (n !== usr.n) return; usr.err = `Couldn't load them: ${(e && e.message) || e}`; dlog(`images from users: ${usr.err}`); }
        if (n !== usr.n) return;
        usr.loading = false;
        paintUsers();
    }
    function paintUsers() {
        const m = cur.m, v = cur.v;
        const wrap = $('civUserWrap');
        if (!wrap) return;
        wrap.classList.toggle('hidden', !m || !!m._hf || !v);
        if (!m || m._hf || !v) return;
        $('civUserHead').classList.toggle('open', cur.users);
        $('civUserBody').classList.toggle('hidden', !cur.users);
        if (!cur.users) return;
        if (usr.vid !== v.id || (!usr.done && !usr.loading && !usr.err)) { if (!usr.loading) setTimeout(() => loadUsers(false), 0); }
        const items = usr.vid === v.id ? usr.items : [];
        const badge = i => (i.meta && i.meta.prompt ? '<span class="civ-shot-p">PROMPT</span>' : '');
        $('civUser').innerHTML = items.map((i, k) => `<button type="button" data-u="${k}"><img decoding="async" src="${esc(img(i.url, 200))}" data-full="${esc(i.url)}" onerror="civRetryPic(this)" alt="">${badge(i)}</button>`).join('');
        $('civUser').querySelectorAll('[data-u]').forEach(b => { b.onclick = () => openPic('users', +b.dataset.u); });
        $('civUserNote').textContent = usr.err || (usr.done && !items.length && !usr.loading ? 'No images from users yet.' : usr.loading && !items.length ? 'Loading...' : '');
        const more = $('civUserMore');
        more.classList.toggle('hidden', !usr.next && !(usr.loading && items.length));
        more.disabled = usr.loading; more.textContent = usr.loading ? 'LOADING...' : 'LOAD MORE';
    }
    const usersMore = () => loadUsers(true);
    // Civitai's description (HTML) as text with its formatting: paragraphs, bold, italics, lists, headings (as bold), links
    // (opened outside the app). Pictures, videos, scripts and everything else dropped; the inert document loads nothing.
    const KEEP = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'hr']);
    const DROP = new Set(['script', 'style', 'img', 'video', 'audio', 'iframe', 'object', 'embed', 'picture', 'source', 'svg', 'canvas', 'form', 'input', 'button', 'select', 'textarea', 'noscript', 'template', 'link', 'meta']);
    function clean(html) {
        if (!html) return '';
        const doc = new DOMParser().parseFromString(String(html), 'text/html'), out = document.createElement('div');
        const walk = (src, dst) => {
            for (const n of src.childNodes) {
                if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.textContent)); continue; }
                if (n.nodeType !== 1) continue;
                const t = n.tagName.toLowerCase();
                if (DROP.has(t)) continue;
                let el = null, inner = null;
                if (KEEP.has(t)) el = inner = document.createElement(t);
                else if (/^h[1-6]$/.test(t)) { el = document.createElement('p'); inner = el.appendChild(document.createElement('b')); }
                else if (t === 'a' && /^https:\/\//i.test(n.getAttribute('href') || '')) { el = inner = document.createElement('a'); el.href = '#'; el.dataset.url = n.getAttribute('href'); }
                if (el) { walk(n, inner); dst.appendChild(el); } else walk(n, dst);
            }
        };
        walk(doc.body, out);
        return out.textContent.trim() ? out.innerHTML.trim() : '';
    }
    // A picture into Analyze: the picture itself, and Civitai's record of its prompt and settings when the file has none.
    // The window stays (the tapped picture shows it's loading) until Analyze has the picture, then Analyze opens; closed
    // meanwhile: nothing more. A picture that can't be fetched: a toast, the window stays.
    let anaBusy = false;
    async function analyze(i, el) {
        if (!i || !i.url || anaBusy) return;
        anaBusy = true;
        if (el) { el.classList.add('civ-ana-busy'); el.insertAdjacentHTML('beforeend', '<span class="civ-ana-load"><span class="civ-ptr-spin"></span></span>'); }
        const done = () => { anaBusy = false; if (el) { el.classList.remove('civ-ana-busy'); el.querySelector('.civ-ana-load')?.remove(); } };
        const full = fullOf(i);
        const text = metaText(i);
        let blob;
        try { blob = await fetch(full).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }); }
        catch (e) { dlog(`picture for Analyze: ${e.message || e}`); done(); toast(`Couldn't load the picture: ${e.message || e}`); return; }
        if ($('civModelModal').classList.contains('hidden')) { done(); return; }
        try { if (typeof processImageForAnalysis === 'function') await processImageForAnalysis(blob); } catch (e) { dlog(`picture for Analyze: ${e.message || e}`); }
        done();
        leaveModel();
        if (text && (typeof currentAnalyzedPrompts === 'undefined' || !currentAnalyzedPrompts || !currentAnalyzedPrompts.pos) && typeof parseGenInfo === 'function') {
            currentAnalyzedPrompts = parseGenInfo(text);
            $('anaMetaEmpty')?.classList.add('hidden');
            $('anaMetaSections')?.classList.remove('hidden');
            if (window.renderAnalyzerMeta) renderAnalyzerMeta(currentAnalyzedPrompts);
            if (typeof renderUseInButtons === 'function') { renderUseInButtons(); $('anaCopyButtons')?.classList.remove('hidden'); $('anaUseInBlock')?.classList.remove('hidden'); }
        }
        window.switchTab('ana');
        window.scrollTo({ top: 0, behavior: 'instant' });
    }
    // Back on Analyze (or the dock's Civitai icon) reopens this window where it was.
    function leaveModel() {
        anaRet = { m: cur.m, v: cur.v, top: $('civModelBody').scrollTop, nav: nav.slice(), users: cur.users, ex: cur.ex, exN: cur.exN, desc: cur.desc };
        nav = [];
        hide('civModelModal');
        closeBehind();
    }
    // A picture's own size (Civitai's original) and Civitai's generation info for it as Forge writes it ('' without a prompt).
    const fullOf = i => String(i.url).replace(/\/(?:[a-z]+=[^/,]*,?)+\/(?=[^/]*$)/i, '/original=true/');
    function metaText(i) {
        const mt = i.meta || null;
        return mt && mt.prompt ? `${mt.prompt}\n${mt.negativePrompt ? `Negative prompt: ${mt.negativePrompt}\n` : ''}` + [mt.steps ? `Steps: ${mt.steps}` : '', mt.sampler ? `Sampler: ${mt.sampler}` : '', mt.cfgScale ? `CFG scale: ${mt.cfgScale}` : '', mt.seed ? `Seed: ${mt.seed}` : '', mt.Size ? `Size: ${mt.Size}` : (i.width && i.height ? `Size: ${i.width}x${i.height}` : ''), mt.Model ? `Model: ${mt.Model}` : ''].filter(Boolean).join(', ') : '';
    }

    // ---- 31: pictures in the full-screen viewer ----
    // The model's pictures (cover first, then the example images) or the images from users, swiped through; users'
    // images load more near the end (window.fsMore, engine.js), then the set loops. CLOSE / back: the model window.
    const SAVE_KEY = 'bojroCivSaveAs';
    const saveAs = () => { try { const v = localStorage.getItem(SAVE_KEY); return v === 'webp' || v === 'original' ? v : 'jpeg'; } catch (e) { return 'jpeg'; } };
    function setSaveAs(v) { try { localStorage.setItem(SAVE_KEY, v === 'webp' || v === 'original' ? v : 'jpeg'); } catch (e) {} }
    const picsOf = v => ((v && v.images) || []).filter(i => i.url && i.type !== 'video' && (st.nsfw || (Number(i.nsfwLevel) || 1) < 4));
    const picItem = i => ({ id: `civ:${i.id || i.url}`, data: img(i.url, 1200), civ: i });
    let fsWatch = false, fsBusy = false;
    function openPic(set, k) {
        const v = cur.v, list = set === 'users' ? (usr.vid === (v && v.id) ? usr.items : []) : picsOf(v);
        if (!list[k] || typeof window.openFullscreen !== 'function') return;
        const modal = $('fullScreenModal');
        if (!fsWatch && modal) {
            fsWatch = true;
            // Closed any way: back to a plain viewer.
            // Closed any way, and gone from the screen (closing-cover keeps it up while the app is drawn behind): a plain
            // viewer again, its pictures emptied.
            new MutationObserver(() => {
                if (!modal.classList.contains('hidden') || modal.classList.contains('closing-cover') || !modal.classList.contains('fs-civ')) return;
                modal.classList.remove('fs-civ');
                window.fsMore = null;
                ['fsImage', 'fsImagePrev', 'fsImageNext'].forEach(id => { const el = $(id); if (el) { el.removeAttribute('src'); el.classList.remove('fs-wait'); } });
            }).observe(modal, { attributes: true, attributeFilter: ['class'] });
        }
        window.fsMore = set === 'users' ? async () => {
            if (!usr.next || usr.loading || usr.vid !== (cur.v && cur.v.id)) return null;
            const before = usr.items.length;
            await loadUsers(true);
            return usr.items.slice(before).map(picItem);
        } : null;
        ['fsImage', 'fsImagePrev', 'fsImageNext'].forEach(id => { const el = $(id); if (el) el.removeAttribute('src'); });
        modal.classList.add('fs-civ');
        $('fsCivCn')?.classList.toggle('hidden', !(typeof isControlNetEnabledAnywhere === 'function' && isControlNetEnabledAnywhere()));
        window.openFullscreen(list.map(picItem), k);
    }
    const blobUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
    async function fetchFull(i) {
        const r = await fetch(fullOf(i));
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.blob();
    }
    const picKind = async blob => { const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer()); return b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xFF && b[1] === 0xD8 ? 'image/jpeg' : String.fromCharCode(...b.subarray(8, 12)) === 'WEBP' ? 'image/webp' : blob.type || ''; };
    // The picture as it's saved: Save pictures as, with its generation info (the file's own, else Civitai's) inside.
    async function savedOf(blob, i) {
        const own = typeof readPngMetadata === 'function' ? await readPngMetadata(blob).catch(() => null) : null;
        const text = own || metaText(i), fmt = saveAs(), kind = await picKind(blob);
        let url;
        if (fmt === 'original' || `image/${fmt}` === kind) {
            url = await blobUrl(blob);
            if (own) return url;
        } else {
            const bmp = await createImageBitmap(blob), c = document.createElement('canvas');
            c.width = bmp.width; c.height = bmp.height;
            const g = c.getContext('2d');
            if (fmt === 'jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
            g.drawImage(bmp, 0, 0);
            if (bmp.close) bmp.close();
            url = c.toDataURL(`image/${fmt}`, 0.92);
        }
        if (!text) return url;
        const m = typeof imageMimeFromBase64 === 'function' ? imageMimeFromBase64(url) : '';
        if (m === 'image/png') return embedPngTextChunks(url, [parametersITXtChunk(text)]);
        if (m === 'image/jpeg') return embedJpegParameters(url, text);
        if (m === 'image/webp') return embedWebpParameters(url, text);
        return url;
    }
    async function fsAct(what, btn) {
        const it = typeof currentGalleryImages !== 'undefined' && currentGalleryImages[currentGalleryIndex], i = it && it.civ;
        if (!i || fsBusy) return;
        fsBusy = true;
        if (btn) btn.classList.add('fs-busy');
        try {
            if (what === 'ana') {
                await analyze(i, null);
                if (!$('civModelModal').classList.contains('hidden')) return;
                window.closeFsModal();
                return;
            }
            if (what === 'cn' && typeof resolveControlNetModePrefix === 'function' && typeof controlNetImages !== 'undefined') {
                const m = resolveControlNetModePrefix();
                if (controlNetImages[m] && controlNetImages[m].every(Boolean)) { toast('All ControlNet units already have an image'); return; }
            }
            let blob;
            try { blob = await fetchFull(i); } catch (e) { dlog(`picture from the browser: ${e.message || e}`); toast(`Couldn't load the picture: ${e.message || e}`); return; }
            if (what === 'dl') {
                const url = await savedOf(blob, i);
                if (typeof saveToMobileGallery === 'function' && !(await saveToMobileGallery(url, 'civitai'))) toast("Couldn't save the picture");
                return;
            }
            // ControlNet / Inpaint: with Civitai's generation info when the file has none (Inpaint reads it).
            const own = typeof readPngMetadata === 'function' ? await readPngMetadata(blob).catch(() => null) : null;
            let url = await blobUrl(blob);
            if (!own && metaText(i) && typeof imageMimeFromBase64 === 'function') {
                const m = imageMimeFromBase64(url);
                url = m === 'image/png' ? await embedPngTextChunks(url, [parametersITXtChunk(metaText(i))]) : m === 'image/jpeg' ? await embedJpegParameters(url, metaText(i)) : m === 'image/webp' ? await embedWebpParameters(url, metaText(i)) : url;
            }
            leaveModel();
            if (what === 'cn') sendImageToControlNet(url, true);
            else {
                startEditorMetadataCapture(url);
                editorPendingBadges = null;
                showEditorWithImage(url, () => { window.closeFsModal(); window.switchTab('inp'); });
            }
        } catch (e) {
            dlog(`viewer ${what}: ${e.message || e}`);
            toast(`Couldn't do that: ${e.message || e}`);
        } finally {
            fsBusy = false;
            if (btn) btn.classList.remove('fs-busy');
        }
    }
    // The windows a model window can be opened over (a LoRA's / checkpoint's FILE ON THE PC, a file window), closed
    // when a picture goes to Analyze so Analyze is what shows.
    function closeBehind() {
        hide('civFileModal');
        [['loraConfigModal', 'closeConfigModal'], ['loraModal', 'closeLoraModal'], ['checkpointConfigModal', 'closeCheckpointConfig'], ['checkpointManagerModal', 'closeCheckpointManager']].forEach(([id, fn]) => {
            const m = $(id);
            if (m && !m.classList.contains('hidden') && typeof window[fn] === 'function') { try { window[fn](); } catch (e) { dlog(`closing ${id}: ${e.message || e}`); } }
        });
    }
    const openPage = () => { if (cur.m && window.openExternalLink) openExternalLink(pageOf(cur.m)); };
    let anaRet = null, fromAna = false;
    const anaShown = () => { const v = $('view-ana'); return !!v && !v.classList.contains('hidden'); };
    // Back pressed on Analyze with nothing open there: to the Civitai tab (which reopens the window).
    function backFromAna() {
        if (!anaRet || !anaShown() || [...document.querySelectorAll('.modal:not(.hidden)')].some(m => m.getClientRects().length)) return false;
        if (typeof window.switchTab === 'function') window.switchTab('civ');
        return true;
    }
    function reopenFromAna() {
        const r = anaRet;
        anaRet = null;
        if (!r || !r.m) return;
        openModel(r.m, r.v && r.v.id, { nav: r.nav, top: r.top });
        Object.assign(cur, { users: r.users, ex: r.ex, exN: r.exN, desc: r.desc });
        paintModel();
        requestAnimationFrame(() => { $('civModelBody').scrollTop = r.top || 0; });
    }
    // ---- each part's scroll (BROWSE, ON THE PC, DOWNLOADS), kept while the tab is away ----
    const scrolls = {};
    function restoreScroll() {
        const y = scrolls[run.pane];
        if (y == null) return;
        window.scrollTo({ top: y, behavior: 'instant' });
        requestAnimationFrame(() => { if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: y, behavior: 'instant' }); });
    }
    // switchTab (boot.js) says when the tab changes: the scroll kept; ANALYZE's way back kept only while on Analyze.
    function tabChange(leaving, view) {
        if (leaving === 'civ') { scrolls[run.pane] = window.scrollY; newChip(false); }
        fromAna = leaving === 'ana' && view === 'civ';
        if (view !== 'civ' && view !== 'ana') anaRet = null;
    }
    // Civitai > Hugging Face > ON THE PC > DOWNLOADS (step +1 / -1); null at either end (editor.js's swipe leaves
    // open windows alone).
    function swipeTarget(step) {
        const order = ['civitai', 'hf', 'pc', 'downloads'], at = order.indexOf(run.pane === 'browse' ? st.src : run.pane), to = order[at + step];
        if (!to) return null;
        return () => { if (to === 'civitai' || to === 'hf') { if (run.pane !== 'browse') setPane('browse'); setSrc(to); } else setPane(to); };
    }

    // DOWNLOAD: the LoRA's Type (from Civitai's tags), where it goes; trigger words and the preview with it.
    const sheet = { type: 'other', kind: 'lora' };
    // A LoRA whose Civitai trigger words are sets (2+ entries holding several tags): a variant per set, its trigger words
    // the tags every set shares, then its own; named by its first own tag (Title Case, 20 characters; "Set N" with none).
    // key: the set's tags in any order or case, so a renamed or edited variant is still known (LoraVariants.addMade).
    function setsOf(words) {
        const raw = (words || []).map(w => String(w).split(',').map(t => t.trim()).filter(Boolean)).filter(a => a.length);
        if (raw.length < 2 || raw.filter(a => a.length >= 2).length < 2) return null;
        const low = t => t.toLowerCase().replace(/\s+/g, ' ');
        const shared = raw[0].filter(t => raw.every(a => a.some(x => low(x) === low(t))));
        const sh = new Set(shared.map(low)), seen = new Set(), names = new Set(), out = [];
        raw.forEach(a => {
            const key = [...new Set(a.map(low))].sort().join(',');
            if (seen.has(key)) return;
            seen.add(key);
            const own = a.filter(t => !sh.has(low(t)));
            let nm = own[0] ? own[0].replace(/[()[\]{}]/g, '').replace(/:[\d.]+$/, '').replace(/\b\w/g, c => c.toUpperCase()).slice(0, 20).trim() : '';
            if (!nm || names.has(nm.toLowerCase())) nm = `Set ${out.length + 1}`;
            names.add(nm.toLowerCase());
            out.push({ key, name: nm, trigger: shared.concat(own).join(', ') });
        });
        return out.length >= 2 ? out : null;
    }
    const MAKE_VARS = 'bojroCivMakeVars';
    const makeVarsOn = () => { try { return localStorage.getItem(MAKE_VARS) !== 'false'; } catch (e) { return true; } };
    function setMakeVars(on) { try { localStorage.setItem(MAKE_VARS, on ? 'true' : 'false'); } catch (e) {} }
    function openSheet() {
        const m = cur.m, v = cur.v, f = fileOf(v);
        if (!m || !v || !f) return;
        const sug = typeFromTags(m.tags), old = replacedBy(m, v), oldType = old && typeof loraConfigs !== 'undefined' && loraConfigs[stemOf(old.path)] ? loraConfigs[stemOf(old.path)].type : undefined;
        sheet.type = oldType != null ? oldType : sug.type;
        $('civDlWhat').textContent = m._hf ? `${m.id} · ${mb(f.sizeKB)}` : `${m.name} · ${v.name} · ${mb(f.sizeKB)}`;
        sheet.kind = kindOf(m);
        $('civDlTypeWrap').classList.toggle('hidden', sheet.kind !== 'lora');
        sheet.sets = sheet.kind === 'lora' && !m._hf ? setsOf(v.trainedWords) : null;
        $('civDlVarWrap').classList.toggle('hidden', !sheet.sets);
        if (sheet.sets) {
            $('civDlVarLabel').textContent = `Make a variant for each set (${sheet.sets.length})`;
            $('civDlVarNames').textContent = sheet.sets.map(x => x.name).join(' · ');
            $('civDlVar').checked = makeVarsOn();
        }
        $('civDlWhy').textContent = oldType != null ? (old.label ? `Same as your version "${old.label}".` : 'Same as your copy.') : sug.why ? `Suggested by ${m._hf ? "the repo's" : "Civitai's"} tags (${sug.why}).` : 'No Type in its tags: pick one.';
        const q = run.active > 0;
        $('civDlGo').textContent = q ? 'ADD TO QUEUE' : updatesOf(m).some(u => u.v === v) ? 'UPDATE' : 'DOWNLOAD';
        $('civDlQ').textContent = q ? queueLine() : '';
        paintSheet();
        document.body.appendChild($('civDlModal'));  // over the model window (itself moved last)
        show('civDlModal');
        spaceLine(f);
    }
    // Free space on the drive it goes to (Resolver Bridge 1.4.4), counting what's still to come of downloads waiting or
    // running on that drive; not enough: said in red, DOWNLOAD off.
    let spaceN = 0;
    async function spaceLine(f) {
        const el = $('civDlSpace'), go = $('civDlGo'), n = ++spaceN, kind = sheet.kind;
        el.textContent = ''; el.classList.remove('bad'); go.disabled = false;
        const need0 = Math.round((Number(f.sizeKB) || 0) * 1024);
        if (!need0) return;
        try {
            const [info, dl] = await Promise.all([bridge('info', null, null, 5000), bridge('downloads', null, null, 5000)]);
            const fr = info && info.free && info.free[kind];
            if (n !== spaceN || !fr) return;
            const need = need0 + ((dl && dl.downloads) || []).filter(d => /^(queued|running|paused)$/.test(d.state) && info.free[d.kind] && info.free[d.kind].drive === fr.drive)
                .reduce((t, d) => t + Math.max(0, (Number(d.total) || 0) - (Number(d.bytes) || 0)), 0);
            const bad = need > fr.bytes, also = need > need0 ? ' (with downloads waiting)' : '';
            el.textContent = bad ? `Not enough space: needs ${bytes(need)}${also}, ${bytes(fr.bytes)} free.` : `Needs ${bytes(need)}${also} · ${bytes(fr.bytes)} free`;
            el.classList.toggle('bad', bad);
            go.disabled = bad;
        } catch (e) {}
    }
    // Civitai's link for a version's file (an adult model's on civitai.red).
    const dlUrl = (m, v, f) => (f.downloadUrl || v.downloadUrl || `https://civitai.com/api/download/models/${v.id}`).replace(/^https:\/\/(www\.)?civitai\.com\//i, adult(m) ? 'https://civitai.red/' : 'https://civitai.com/');
    // A generic file name: the name it will get, asked of Civitai by the bridge without downloading (bridge 1.6.5), kept
    // a minute per version and folder. Until it answers, and when it can't, the name comes when it downloads.
    const looked = new Map();
    function lookName(m, v, f, kind, folder) {
        const k = `${v.id}|${kind}|${folder}`, hit = looked.get(k);
        sheet.look = k;
        if (hit && Date.now() - hit.at < 60000) return hit.name || "(Civitai's own name, given when it downloads)";
        if (!hit || !hit.busy) {
            const key = window.WcImport && WcImport.civKey ? WcImport.civKey() : '';
            looked.set(k, { busy: true, at: 0 });
            bridge('download/name', { kind, folder, url: dlUrl(m, v, f) }, key ? { 'X-Civitai-Key': key } : null, 15000)
                .then(d => (d && typeof d.name === 'string' && d.name) || null, () => null)
                .then(name => { looked.set(k, { name, at: Date.now() }); if (sheet.look === k && cur.v === v && !$('civDlModal').classList.contains('hidden')) paintSheet(); });
        }
        return '(looking up the name…)';
    }
    function paintSheet() {
        const v = cur.v, f = fileOf(v);
        // A-Z (None among them), on three rows at 320px and wider (style.css #civDlTypes).
        $('civDlTypes').innerHTML = TYPES.slice().sort((x, y) => x[1].localeCompare(y[1])).map(([k, l]) => `<button type="button" class="civ-chip${k === sheet.type ? ' on' : ''}" data-t="${k}">${l}</button>`).join('');
        $('civDlTypes').querySelectorAll('[data-t]').forEach(b => { b.onclick = () => { sheet.type = b.dataset.t; paintSheet(); }; });
        const root = KINDS[sheet.kind].root, zip = /\.zip$/i.test(f.name);
        const folder = folderFor(sheet.kind, v.baseModel, sheet.type), dir = `models\\${root}\\${folder ? folder.replace(/\//g, '\\') + '\\' : ''}`;
        // Breaks only after a backslash (<wbr>), not inside a name.
        $('civDlPath').innerHTML = (zip ? `${dir} (unzips ${f.name} here)` : genericFile(cur.m, f) ? `${dir}${lookName(cur.m, v, f, sheet.kind, folder)}` : `${dir}${f.name}`).split('\\').map(esc).join('\\<wbr>');
        $('civDlZip').textContent = zip ? `A zip: only the ${KINDS[sheet.kind].one}s inside are kept, then the zip is deleted.` : '';
    }
    async function startDownload() {
        const m = cur.m, v = cur.v, f = fileOf(v);
        if (m && m._hf) return hfDownload(m, v, f);
        const kind = sheet.kind, folder = folderFor(kind, v.baseModel, sheet.type);
        const words = (v.trainedWords || []).filter(Boolean).join(', ');
        const prev = $('civDlPreview').checked ? (((v.images || []).find(i => i.url && i.type !== 'video' && (Number(i.nsfwLevel) || 1) < 4) || (v.images || []).find(i => i.url && i.type !== 'video') || {}).url || null) : null;
        const info = { 'activation text': $('civDlTrig').checked ? words : '', 'sd version': v.baseModel || '', baseModel: v.baseModel || '', modelId: m.id, modelVersionId: v.id,
            modelPageURL: `${pageOf(m)}?modelVersionId=${v.id}`, modelTags: m.tags || [] };
        const url = dlUrl(m, v, f);
        const key = window.WcImport && WcImport.civKey ? WcImport.civKey() : '';
        try {
            const old = replacedBy(m, v), gen = genericFile(m, f), fname = queuedName(m, f);
            const job = await bridge('download', { kind, folder, filename: fname, alt_filename: old || gen ? altName(fname, v.name) : null, name_from_download: gen, name: `${m.name} · ${v.name}`, url, sha256: f.hashes && f.hashes.SHA256 || null, size: Math.round((Number(f.sizeKB) || 0) * 1024) || null,
                preview_url: prev ? img(prev, 450) : null, info, api_info: v,
                passwords: /\.zip$/i.test(f.name) && window.WcImport && WcImport.pwHints ? WcImport.pwHints(m.description, v.description) : [] }, key ? { 'X-Civitai-Key': key } : null);
            noteSha(job.id, f.hashes && f.hashes.SHA256);
            pending.set(job.id, { kind, type: kind === 'lora' ? sheet.type : null, name: fname.replace(/\.[^.]+$/, ''), trig: info['activation text'], page: pageOf(m), replaces: old ? Object.assign({ kind }, old) : null, sets: sheet.sets && $('civDlVar').checked ? sheet.sets : null, at: Date.now() }); savePending();
            hide('civDlModal'); hide('civModelModal');
            toast(run.active > 0 ? 'Added to the queue' : 'Downloading on the PC');
            run.active++;
            toDownloads();
        } catch (e) { toast(`Couldn't start the download: ${e.message}`, true); }
    }

    // ---- downloads ----
    // What the app does when one it started finishes (the LoRA's Type, trigger words, KEEP BOTH / BIN), kept on the
    // device so a download that finishes while the app is closed is still seen to; dropped after 30 days.
    const PENDING = 'bojroCivPending';
    const pending = new Map((() => { const a = store(PENDING); return Array.isArray(a) ? a.filter(e => Array.isArray(e) && e[1] && Date.now() - (e[1].at || 0) < 30 * 864e5) : []; })());
    const savePending = () => store(PENDING, [...pending]);
    // Each download's checksum (Civitai's), so a finished one moved or renamed on the PC is still found (last 300).
    const DLSHA = 'bojroCivDlSha';
    const noteSha = (id, sha) => { if (!id || !sha) return; const all = store(DLSHA) || {}; all[id] = String(sha).toUpperCase(); const ks = Object.keys(all); ks.slice(0, Math.max(0, ks.length - 300)).forEach(k => delete all[k]); store(DLSHA, all); };
    // Paused by a restart of Forge (Resolver Bridge 1.4.4 keeps them): resumed by the app with the key it holds (the
    // bridge never keeps keys), once by itself after each connect, then by RESUME.
    const resumed = { tried: new Set(), now: new Set() };
    async function resumeOne(id, auto) {
        resumed.tried.add(id); resumed.now.add(id);
        if (run.pane === 'downloads' && tabOpen()) paintDownloads();
        const key = window.WcImport && WcImport.civKey ? WcImport.civKey() : '', hf = hfToken(), h = {};
        if (key) h['X-Civitai-Key'] = key;
        if (hf) h['X-HF-Token'] = hf;
        try { await bridge(`downloads/${id}/resume`, {}, h); run.active++; }
        catch (e) { if (!auto) toast(`Couldn't resume it: ${e.message}`, true); dlog(`resume ${id}: ${e.message || e}`); }
        resumed.now.delete(id);
        if (run.pane === 'downloads' && tabOpen()) paintDownloads();
    }
    // After the app connects (also after a restart, forgesys.js): paused downloads picked up, updates looked for.
    let told = false;
    async function afterConnect() {
        if (!shown()) return;
        have.at = 0;
        if (tabOpen()) {
            loadInstalled(true).then(paintGrid);
            if (run.pane === 'pc') loadPc();
        }
        resumed.tried.clear();
        let list = null;
        try { list = (await bridge('downloads', null, null, 6000)).downloads || []; list.filter(d => d.state === 'paused').forEach(d => resumeOne(d.id, true)); } catch (e) {}
        paintDock();
        if (list) {
            // Finished while the app was closed: seen to now.
            if (pending.size && !tabOpen()) paintDownloads();
            // Once when the app opens: downloads still going on the PC (closing the app doesn't stop them).
            if (!told) {
                told = true;
                const going = list.filter(d => d.state === 'queued' || d.state === 'running').length, paused = list.filter(d => d.state === 'paused').length;
                if ((going || paused) && !(tabOpen() && run.pane === 'downloads')) {
                    const msg = going ? `${going} download${going === 1 ? ' is' : 's are'} still going on the PC.` : `${paused} paused download${paused === 1 ? '' : 's'} will carry on.`;
                    window.appConfirm(msg, { title: 'Downloads', okText: 'SHOW', cancelText: 'CLOSE' }).then(yes => {
                        if (!yes) return;
                        if (typeof switchTab === 'function') switchTab('civ');
                        setPane('downloads');
                    });
                }
            }
        }
        // In the background: what it read of the PC isn't kept, so the tab reads it fresh when it's opened.
        if (Date.now() - (Number(lsGet(UPD_AT)) || 0) > 12 * 3600000) countUpdates().then(() => { if (!tabOpen()) have.at = 0; });
    }
    let poll = null, dlHtml = null;
    // A failed download's reason in a few words (the full message behind DETAILS); null: the message is short already.
    const errOpen = new Set();
    function errShort(err) {
        const e = String(err || ''), host = (/host='([^']+)'/.exec(e) || /https?:\/\/([^/\s'"]+)/.exec(e) || [])[1] || 'the site';
        if (/NameResolution|getaddrinfo|Name or service not known|nodename nor servname/i.test(e)) return `Couldn't reach ${host}: the PC couldn't look up the address (no internet, or DNS).`;
        if (/timed? ?out|Timeout/i.test(e)) return `Couldn't reach ${host}: it took too long to answer.`;
        if (/Connection(Refused|Reset|Error|Aborted)|refused|reset by peer|Max retries/i.test(e)) return `Couldn't reach ${host}.`;
        if (/\b(401|403)\b/.test(e)) return `${host} refused the download (an API key or sign-in may be needed).`;
        if (/\b404\b/.test(e)) return `${host} has no file at that link now.`;
        if (/\b429\b/.test(e)) return `${host} asked to wait (too many downloads). Try again later.`;
        if (/\b5\d\d\b/.test(e)) return `${host} had a server error. Try again later.`;
        if (/No space left|Errno 28|disk full/i.test(e)) return "The PC's drive is full.";
        return e.length > 110 ? e.split(/(?<=[.:])\s/)[0].slice(0, 110) + '…' : null;
    }
    // After a button's action: drawn again even if the list reads the same (a failed one's button usable again).
    const redrawDownloads = () => { dlHtml = null; return paintDownloads(); };
    // Back in the app on DOWNLOADS: drawn at once.
    document.addEventListener('visibilitychange', () => { if (!document.hidden && tabOpen() && run.pane === 'downloads') paintDownloads(); });
    // A finished download no longer on the PC: 'archived' / 'deleted' (null while the PC's list isn't read, or it's there:
    // its path, else its checksum, so moved or renamed ones count).
    // Finished after the PC's list was read: not marked until it's read again.
    const readFor = new Set();
    let readAgain = false;
    function goneNow(d) {
        if (have.ok !== true || have.failed.includes(d.kind) || !KINDS[d.kind]) return null;
        if (d.finished && !readFor.has(d.id) && (!have.at || d.finished * 1000 > have.at - 5000)) { readFor.add(d.id); readAgain = true; return null; }
        const ps = jobFiles(d);
        if (!ps.length) return null;
        const here = have.paths[d.kind] || new Set();
        if (ps.some(p => here.has(p))) return null;
        const sha = (store(DLSHA) || {})[d.id];
        if (sha && have.sha.has(sha)) return null;
        const p0 = ps[0];
        if (d.kind === 'lora' && archive()[stemOf(p0)]) return 'archived';
        if (marchive()[`${d.kind}|${p0}`]) return 'archived';
        return 'deleted';
    }
    async function paintDownloads() {
        let list = [];
        try { list = (await bridge('downloads')).downloads || []; } catch (e) { dlHtml = null; $('civDlList').innerHTML = `<div class="empty-note">${esc(e.message)}</div>`; return; }
        // Off the DOWNLOADS view or in the background: followed (the % on archived rows, finished ones seen to), not drawn.
        const quiet = !tabOpen() || document.hidden || run.pane !== 'downloads';
        // On show: the PC's list read again when over a minute old (finished ones checked against it).
        if (!quiet && !have.busy && Date.now() - (have.at || 0) > 60000 && list.some(d => d.state === 'done')) loadInstalled().then(() => { if (run.pane === 'downloads' && tabOpen()) redrawDownloads(); }).catch(() => {});
        const active = list.filter(d => d.state === 'queued' || d.state === 'running'), locked = list.filter(d => d.state === 'locked');
        const paused = list.filter(d => d.state === 'paused');
        const done = list.filter(d => !active.includes(d) && !locked.includes(d) && !paused.includes(d)).reverse();
        paused.filter(d => !resumed.tried.has(d.id)).forEach(d => resumeOne(d.id, true));
        run.active = active.length;
        // Each download's % on the archived rows showing it (LoRA list, Checkpoint Manager, ON THE PC).
        list.forEach(d => { if (d.state === 'running' || d.state === 'queued') dlPcts.set(d.id, d.total ? Math.min(100, Math.round(d.bytes * 100 / d.total)) : 0); else dlPcts.delete(d.id); });
        document.querySelectorAll('.arch-pct[data-dl]').forEach(s => { s.textContent = dlPct(s.dataset.dl); });
        $('civDlCount').textContent = active.length ? `(${active.length})` : '';
        // Finished ones this app started, before the rows are drawn: the LoRA's Type into its settings, what an update
        // replaced (KEEP BOTH / BIN in its row); Forge's lists and the app's refreshed below.
        const kinds = new Set();
        list.forEach(d => {
            const p = pending.get(d.id);
            // A failed one keeps its follow-up: RETRY may still finish it. Said once per failure (finished time).
            if (p && d.state === 'failed' && p.failed !== d.finished) { p.failed = d.finished; savePending(); toast(`Download failed: ${d.name}`, true); }
            if (!p || (d.state !== 'done' && d.state !== 'cancelled')) return;
            pending.delete(d.id); savePending();
            if (d.state !== 'done') return;
            // Saved under a second name when its own was taken (an update named as the version on the PC).
            const name = d.path && !/\.zip$/i.test(d.path) ? stemOf(d.path) : p.name;
            kinds.add(p.kind);
            if (p.type != null && typeof loraConfigs !== 'undefined') {
                // The trigger words saved with it (an entry here stops the app reading them from its .json).
                loraConfigs[name] = Object.assign({ weight: 1.0, trigger: p.trig || '' }, loraConfigs[name] || {}, { type: p.type });
                try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {}
            }
            toast(`Downloaded ${d.name}`);
            // Variants for its trigger word sets: after an update's carry over, so only sets new to it are added.
            const vars = () => { if (p.sets && p.kind === 'lora' && window.LoraVariants && LoraVariants.addMade) { const n = LoraVariants.addMade(name, p.sets); if (n) dlog(`${name}: ${n} variant${n === 1 ? '' : 's'} made from its trigger word sets`); } };
            if (p.replaces && p.replaces.path !== d.path) {
                const all = replaced(); all[d.id] = Object.assign({}, p.replaces, { now: d.path }); store(REPLACED, all);
                carryOver(p.replaces, d.path, p.trig || '').then(() => { vars(); paintDownloads(); }).catch(e => { dlog(`carry over: ${e.message || e}`); vars(); });
            } else vars();
        });
        const when = t => { if (!t) return ''; const d = new Date(t * 1000); return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`; };
        const row = d => {
            const pc = d.total ? Math.min(100, Math.round(d.bytes * 100 / d.total)) : 0;
            const size = d.total ? `${bytes(d.bytes)} of ${bytes(d.total)}` : bytes(d.bytes);
            if (d.state === 'paused') {
                const on = resumed.now.has(d.id);
                return `<div class="civ-dl"><div class="row" style="justify-content:space-between; gap:8px;"><b>${esc(d.name)}</b><span class="civ-st ${on ? 'civ-st-queued' : 'civ-st-failed'}">${on ? 'RESUMING' : 'PAUSED'}</span></div>
                <div class="civ-meta"><span>${esc(d.path.split('/').slice(0, -1).join('\\') || d.kind)}</span><span>${on ? '' : 'Forge restarted · '}${size}</span></div>${on ? `<div class="civ-bar"><i style="width:${pc}%"></i></div>` : `
                <div class="row" style="gap: 8px; margin-top: 8px;"><button type="button" class="btn-small" style="flex: 1; height: 36px;" data-x="${d.id}">CANCEL</button><button type="button" class="btn-small btn-save" style="flex: 1; height: 36px;" data-rs="${d.id}">RESUME</button></div>`}</div>`;
            }
            if (d.state === 'locked') return `<div class="civ-dl civ-dl-lock"><div class="row" style="justify-content:space-between; gap:8px;"><b>${esc(d.name)}</b><span class="civ-st civ-st-lock">PASSWORD NEEDED</span></div>
                <div class="civ-meta"><span>${esc(d.path.split('/').pop())} is locked.${/model page/.test(d.error || '') ? " The model page's password didn't work." : ''}</span></div>
                <div class="row" style="gap: 8px; margin-top: 8px;"><button type="button" class="btn-small" style="flex: 1; height: 36px;" data-x="${d.id}">CANCEL</button><button type="button" class="btn-small btn-save" style="flex: 1; height: 36px;" data-pw="${d.id}">PASSWORD</button></div></div>`;
            // Status top right, a thin button under it (RETRY, DELETE); the name up to two lines.
            const del = d.state === 'done' && dlDeleted()[d.id], files = jobFiles(d);
            const away = d.state === 'done' && !del && goneNow(d);
            const stat = d.state === 'running' ? [`${pc}%`, 'civ-st-run'] : d.state === 'queued' ? ['WAITING', 'civ-st-cancelled'] : del || away === 'deleted' ? ['DELETED', 'civ-st-cancelled'] : away === 'archived' ? ['ARCHIVED', 'civ-st-cancelled'] : [{ done: 'INSTALLED', failed: 'FAILED', cancelled: 'CANCELLED' }[d.state], `civ-st-${d.state}`];
            const thin = d.state === 'running' || d.state === 'queued' ? `<button type="button" class="civ-thin" data-x="${d.id}">CANCEL</button>`
                : d.state === 'failed' ? `<button type="button" class="civ-thin civ-thin-go" data-retry="${d.id}">RETRY</button>`
                : d.state === 'done' && !del && !away && files.length ? `<button type="button" class="civ-thin civ-thin-del" data-del="${d.id}">DELETE</button>` : '';
            const right = `<div class="civ-dl-r"><span class="civ-st ${stat[1]}">${stat[0]}</span>${thin}</div>`;
            const short = d.state === 'failed' ? errShort(d.error) : null;
            const sub = d.state === 'failed' ? esc(short || d.error || '') : d.state === 'running' ? `${size}${d.speed ? ` · ${bytes(d.speed)}/s` : ''}` : d.state === 'queued' ? (d.total ? bytes(d.total) : '') : [when(d.finished), d.total ? bytes(d.total) : ''].filter(Boolean).join(' · ');
            const rp = d.state === 'done' && replaced()[d.id], stem = rp && rp.path.split('/').pop().replace(/\.[^.]+$/, '');
            const was = rp ? `<div class="civ-meta civ-dl-was"><span>${rp.label ? `Your version "${esc(rp.label)}" (${esc(stem)})` : `Your earlier copy (${esc(stem)})`} is still on the PC.${rp.carried ? ' Settings copied.' : ''}</span></div>${binRefs(d.id, rp)}
                <div class="row civ-file-btns" style="margin-top: 8px;"><button type="button" class="btn-small" data-keep="${d.id}">KEEP BOTH</button><button type="button" class="btn-small civ-del" data-bin="${d.id}">${esc(binLabel(rp.label))}</button></div>` : '';
            const dir = d.path && KINDS[d.kind] ? winDir(d.kind, d.path.split('/').slice(0, -1).join('/')) : (d.path || '').split('/').slice(0, -1).join('\\') || d.kind;
            return `<div class="civ-dl"><div class="civ-dl-top">${right}<div class="civ-dl-t"><b>${esc(d.name)}</b><div class="civ-meta"><span>${esc(dir)}</span></div>${sub ? `<div class="civ-meta${d.state === 'failed' ? ' civ-dl-err' : ''}"><span>${sub}</span></div>` : ''}${short ? `<button type="button" class="civ-dl-more" data-err="${esc(d.id)}">${errOpen.has(d.id) ? 'HIDE DETAILS' : 'DETAILS'}<i data-lucide="${errOpen.has(d.id) ? 'chevron-up' : 'chevron-down'}" width="14" height="14"></i></button>${errOpen.has(d.id) ? `<div class="civ-meta civ-dl-err civ-dl-full"><span>${esc(d.error || '')}</span></div>` : ''}` : ''}</div></div>${d.state === 'running' ? `<div class="civ-bar"><i style="width:${pc}%"></i></div>` : ''}${was}</div>`;
        };
        // DOWNLOADING (N) over the ones going; none: a taller empty window, the words in its middle.
        const going = paused.concat(active, locked);
        const dlNow = (going.length ? `<div class="civ-sec">Downloading (${going.length})</div>` + going.map(row).join('') : '<div class="empty-note civ-dl-empty">Nothing downloading.</div>') + (done.length ? `<div class="civ-sec">Done<button type="button" class="civ-clear" onclick="CivitaiTab.clearDone()">CLEAR</button></div>` + done.map(row).join('') : '');
        const drawn = !quiet && dlNow !== dlHtml;
        if (drawn) {
            dlHtml = dlNow;
            $('civDlList').innerHTML = dlNow;
            $('civDlList').querySelectorAll('[data-err]').forEach(b => { b.onclick = () => { if (errOpen.has(b.dataset.err)) errOpen.delete(b.dataset.err); else errOpen.add(b.dataset.err); redrawDownloads(); }; });
            if (window.lucide) lucide.createIcons();
            $('civDlList').querySelectorAll('[data-retry]').forEach(b => { b.onclick = () => { b.disabled = true; retryOne(b.dataset.retry); }; });
            $('civDlList').querySelectorAll('[data-del]').forEach(b => { b.onclick = () => dlDelete(list.find(d => d.id === b.dataset.del), b); });
            $('civDlList').querySelectorAll('[data-x]').forEach(b => { b.onclick = () => bridge(`downloads/${b.dataset.x}/cancel`, {}).then(paintDownloads).catch(e => toast(e.message)); });
            $('civDlList').querySelectorAll('[data-pw]').forEach(b => { b.onclick = () => unlock(list.find(d => d.id === b.dataset.pw)); });
            $('civDlList').querySelectorAll('[data-rs]').forEach(b => { b.onclick = () => resumeOne(b.dataset.rs, false); });
            $('civDlList').querySelectorAll('[data-keep]').forEach(b => { b.onclick = () => { forgetReplaced(b.dataset.keep); paintDownloads(); }; });
            $('civDlList').querySelectorAll('[data-bin]').forEach(b => { b.onclick = () => binReplaced(b.dataset.bin, b); });
            $('civDlList').querySelectorAll('[data-rpsw]').forEach(i => { i.onchange = () => rpSw.set(i.dataset.rpsw, i.checked); });
        }
        // Gone from the list (CLEAR): its KEEP BOTH / BIN too, and its DELETED mark.
        const all = replaced(), ids = new Set(list.map(d => d.id));
        if (Object.keys(all).some(id => !ids.has(id))) { Object.keys(all).filter(id => !ids.has(id)).forEach(id => delete all[id]); store(REPLACED, all); }
        const dd = dlDeleted();
        if (Object.keys(dd).some(id => !ids.has(id))) { Object.keys(dd).filter(id => !ids.has(id)).forEach(id => delete dd[id]); store(DLDEL, dd); }
        // One the bridge no longer has (CLEAR, or over a week old); not one just started (a list read before it began).
        const lost = [...pending].filter(([id, v]) => !ids.has(id) && Date.now() - (v.at || 0) > 600000).map(e => e[0]);
        if (lost.length) { lost.forEach(id => pending.delete(id)); savePending(); }
        if (kinds.size) { have.at = 0; refreshLists([...kinds]).then(repaintArch); }
        // One just finished, or newer than the list read: read again now, the rows redrawn with it.
        if ((kinds.size || readAgain) && !have.busy) { readAgain = false; loadInstalled(true).then(() => { if (run.pane === 'downloads' && tabOpen()) redrawDownloads(); }).catch(() => {}); }
        // Every 5 s only when nothing on screen shows a download's % (the app in the background, or no row showing one).
        const slow = document.hidden || (quiet && ![...document.querySelectorAll('.arch-pct[data-dl]')].some(x => x.offsetParent));
        clearTimeout(poll);
        if (active.length && !$('view-civ').classList.contains('hidden') || pending.size) poll = setTimeout(paintDownloads, slow ? 5000 : active.length ? 1000 : 3000);
    }
    // DELETE on a finished download: its file (or what its zip gave) off the PC, as the file window's DELETE.
    // Marked DELETED ({ job id: true }, bojroCivDlDeleted) while the bridge lists it.
    const DLDEL = 'bojroCivDlDeleted';
    const dlDeleted = () => store(DLDEL) || {};
    const jobFiles = d => (Array.isArray(d.files) && d.files.length ? d.files : d.path && !/\.zip$/i.test(d.path) ? [d.path] : []).filter(Boolean);
    async function dlDelete(d, btn) {
        const fs = d ? jobFiles(d) : [];
        if (!fs.length) return;
        const file = fs.length === 1 ? fs[0].split('/').pop() : `${fs.length} files`, grp = d.kind === 'lora' && groupsOf(fs).length ? (fs.length === 1 ? ' It leaves its group.' : ' They leave their groups.') : '';
        const yes = await window.appConfirm(permOn() ? `${file} ${fs.length === 1 ? 'is' : 'are'} deleted for good, with ${fs.length === 1 ? 'its' : 'their'} info and preview. This can't be undone.${grp}`
            : `${file} ${fs.length === 1 ? 'goes' : 'go'} to the PC's Recycle Bin, with ${fs.length === 1 ? 'its' : 'their'} info and preview. ${fs.length === 1 ? 'Its' : 'Their'} settings in the app are kept until you use CLEAN UP MODEL DATA in Config > System Settings.${grp}`,
            { title: `Delete ${d.kind === 'lora' ? 'LoRA' : d.kind === 'checkpoint' ? 'Checkpoint' : KIND_NAME[d.kind] || 'Model'}?`, okText: 'DELETE', danger: true });
        if (!yes) return;
        if (btn) btn.disabled = true;
        try {
            let perm = false;
            const del = [];
            try { for (const p of fs) { perm = await delFile(d.kind, p); del.push(p); } }
            finally { if (d.kind === 'lora' && del.length) await leaveGroups(del); }
            const dd = dlDeleted(); dd[d.id] = true; store(DLDEL, dd);
            files.when = {}; have.at = 0;
            toast(fs.length === 1 ? goneText(file, perm) : perm ? `${bare(file)} deleted` : `${bare(file)} in the Recycle Bin`);
            refreshLists([d.kind], true).catch(() => {});
        } catch (e) { gone(e); }
        redrawDownloads();
    }
    // RETRY: a failed download queued again on the PC (Resolver Bridge 1.5.2), with the keys sent again.
    async function retryOne(id) {
        const key = window.WcImport && WcImport.civKey ? WcImport.civKey() : '', hf = hfToken(), h = {};
        if (key) h['X-Civitai-Key'] = key;
        if (hf) h['X-HF-Token'] = hf;
        try { await bridge(`downloads/${id}/resume`, {}, h); run.active++; }
        catch (e) { toast(/isn't paused$/.test(e.message) ? 'RETRY needs Resolver Bridge 1.5.2 on the PC.' : `Couldn't try again: ${e.message}`, true); dlog(`retry ${id}: ${e.message || e}`); }
        redrawDownloads();
    }
    // After an update: the version it replaced, still on the PC, until KEEP BOTH or BIN ({ job id: { kind, path, label } }).
    const REPLACED = 'bojroCivReplaced';
    const replaced = () => store(REPLACED) || {};
    // With Delete permanently on it says DELETE, since it isn't the Recycle Bin.
    // The version's name when it fits the half-width button, else OLD.
    const binLabel = l => { const w = permOn() ? 'DELETE' : 'BIN'; return l && String(l).length <= (permOn() ? 6 : 8) ? `${w} ${String(l).toUpperCase()}` : `${w} OLD`; };
    const stemOf = p => String(p).split('/').pop().replace(/\.[^.]+$/, '');
    // Deleted LoRA files: their names out of their groups, unless a LoRA of that name is still on the PC.
    const groupsOf = paths => (window.LoraGroups && LoraGroups.groupOf ? paths.map(stemOf).filter(n => LoraGroups.groupOf(n)) : []);
    async function leaveGroups(paths) {
        const names = groupsOf(paths);
        if (!names.length || !LoraGroups.clearFor) return;
        try { await loadInstalled(); } catch (e) {}
        if (!have.ok || have.failed.includes('lora')) return;
        const left = new Set([...(have.paths.lora || [])].filter(p => !paths.includes(p)).map(stemOf));
        LoraGroups.clearFor(n => names.includes(n) && !left.has(n));
    }
    // The file on the PC this download updates: { path, label (its version name; none for Hugging Face) }.
    function replacedBy(m, v) {
        const up = updatesOf(m).find(u => u.v === v);
        if (!up) return null;
        const path = m._hf ? have.hfPath.get(v.id) : have.path.get(Number(up.mine.id));
        return path ? { path, label: m._hf ? '' : up.mine.name } : null;
    }
    // Used by the bridge when the file's own name is taken: "name (v3).safetensors".
    const altName = (file, tag) => { const ext = (file.match(/\.[^.]+$/) || [''])[0]; return `${file.slice(0, file.length - ext.length)} (${safe(tag).slice(0, 40) || 'new'})${ext}`; };
    // The BIN switch: styles, presets and wildcards naming the old one (state kept across repaints, on by default).
    const rpSw = new Map();
    function binRefs(id, rp) {
        if (rp.kind !== 'lora' && rp.kind !== 'checkpoint') return '';
        const o = rp.kind === 'lora' ? refs('lora', stemOf(rp.path)) : refs('checkpoint', ckptKeyForRel(rp.path)), t = refText(o), n = o.styles + o.presets + o.wildcards;
        if (!t) return '';
        const on = rpSw.has(id) ? rpSw.get(id) : true;
        return `<div class="row civ-fsec-ref"><div><label for="civRpSw-${id}" class="opt-name">Update ${t} that use${n === 1 ? 's' : ''} it</label><small>${esc(rp.kind === 'lora' ? `<lora:${stemOf(rp.path)}> becomes <lora:${stemOf(rp.now || '')}>` : 'They\'ll use the new name')}</small></div><input type="checkbox" id="civRpSw-${id}" data-rpsw="${id}" class="bojro-switch"${on ? ' checked' : ''}></div>`;
    }
    function forgetReplaced(id) { const all = replaced(); delete all[id]; store(REPLACED, all); }
    // Config > Interface > Delete permanently (off by default): for good, not the Recycle Bin (Resolver Bridge 1.3.3).
    const DELPERM = 'bojroCivDelPerm';
    const permOn = () => { try { return ForgeAuth.allowed('permanentDelete') && localStorage.getItem(DELPERM) === 'true'; } catch (e) { return false; } };
    function setDelPerm(on) { try { localStorage.setItem(DELPERM, on ? 'true' : 'false'); } catch (e) {} }
    // Windows refuses a file Forge still has open: clear VRAM (as the Clear VRAM button does), then once more.
    // Answers true when it's gone for good, false when it's in the Recycle Bin (a bridge before 1.3.3 always uses the bin).
    async function delFile(kind, path) {
        have.at = 0;
        const body = { kind, path, permanent: permOn() };
        let d;
        try { d = await bridge('delete', body); }
        catch (e) {
            if (!/in use/i.test(e.message) || typeof window.unloadModel !== 'function') throw e;
            await window.unloadModel(true);
            try { d = await bridge('delete', body); }
            catch (e2) {
                if (!/in use/i.test(e2.message)) throw e2;
                const x = new Error('Forge still has it open, even after clearing VRAM. Restart Forge, then delete it again.');
                x.inUse = true;  // forgesys.js offers RESTART FORGE
                throw x;
            }
        }
        if (kind === 'adetailer') adFileGone(path, '');
        seenDrop(kind, path);
        return !!(d && d.permanent === true);
    }
    const gone = e => { if (e.inUse && window.ForgeSys) ForgeSys.inUse(e.message); else toast(`Couldn't delete it: ${e.message}`, true); };
    // Short enough for Android's two-line toast: no extension.
    const bare = f => String(f || '').replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|zip|json)$/i, '');
    const goneText = (file, perm) => perm ? `${bare(file)} deleted` : `${bare(file)} in the Recycle Bin`;
    async function binReplaced(id, btn) {
        const rp = replaced()[id];
        if (!rp) return;
        if (btn) btn.disabled = true;
        try {
            const perm = await delFile(rp.kind, rp.path);
            forgetReplaced(id);
            const note = await finishReplace(rp, rpSw.has(id) ? rpSw.get(id) : true);
            files.when = {};
            toast(`${goneText(rp.path.split('/').pop(), perm)}${note ? `. ${note} updated` : ''}`, !!note);
            if (rp.kind !== 'checkpoint') refreshLists([rp.kind]);
        } catch (e) { gone(e); }
        redrawDownloads();
    }
    // A locked zip: the Password Needed window (wildcards'), until it opens or is cancelled. The password is never kept.
    async function unlock(d) {
        if (!d || !window.WcImport || !WcImport.askPassword) return;
        const p = pending.get(d.id), file = d.path.split('/').pop();
        let err = '';
        try {
            for (;;) {
                const pw = await WcImport.askPassword(file, p && p.page, err, `${file} (${d.name}) is locked with a password. The model page should say what it is.`);
                if (pw == null) return;
                try { await bridge(`downloads/${d.id}/password`, { password: pw }); break; }
                catch (e) { if (/wrong password/i.test(e.message)) { err = 'Wrong password'; continue; } toast(`Couldn't unzip it: ${e.message}`, true); return; }
            }
        } finally { const i = $('wiPwText'); if (i) i.value = ''; }
        toast(`Unzipped ${file}`);
        paintDownloads();
    }
    // Forge looks at the folders again (its API, or resolver-bridge where its API can't), then the app's lists reload.
    async function refreshLists(kinds, keepPc) {
        const post = p => fetch(`${HOST}${p}`, { method: 'POST', headers: headers() }).catch(() => {});
        const tell = k => bridge('refresh', { kind: k }).catch(e => { dlog(`refresh ${k}: ${e.message}`); return null; });
        const call = async fn => { try { if (typeof fn === 'function') await fn(); } catch (e) { dlog(`list reload: ${e.message || e}`); } };
        const each = {
            lora: async () => {
                await post('/sdapi/v1/refresh-loras');
                if (window.LoraManager) {
                    const open = LoraManager.targetMode && !$('loraModal')?.classList.contains('hidden');
                    if (open && LoraManager.refresh) await keepLoraScroll(() => call(() => LoraManager.refresh()));
                    else LoraManager.allLoras = [];
                }
                if (window.TagComplete && TagComplete.forget) TagComplete.forget();
            },
            checkpoint: async () => { await post('/sdapi/v1/refresh-checkpoints'); await call(typeof fetchModels === 'function' && fetchModels); },
            embedding: async () => { await post('/sdapi/v1/refresh-embeddings'); await call(typeof fetchEmbeddingNames === 'function' && fetchEmbeddingNames); if (window.TagComplete && TagComplete.forget) TagComplete.forget(); },
            vae: async () => { await tell('vae'); await call(typeof fetchVaes === 'function' && fetchVaes); },
            controlnet: async () => { await tell('controlnet'); await call(typeof fetchControlNetOptions === 'function' && fetchControlNetOptions); },
            upscaler: async () => { await tell('upscaler'); await call(typeof fetchUpscalers === 'function' && fetchUpscalers); },
            adetailer: async () => { const r = await tell('adetailer'); await call(typeof fetchAdetailerModels === 'function' && fetchAdetailerModels); addAdetailer(r && r.names, r && r.exact); }
        };
        each.text_encoder = each.vae;
        const seen = new Set();
        for (const k of kinds) { const fn = each[k]; if (fn && !seen.has(fn)) { seen.add(fn); await fn(); } }
        files.when = {};
        loadInstalled(true).then(paintGrid).then(countUpdates).then(() => { if (st.updates) search(); });
        if (run.pane === 'pc' && !keepPc && !pc.busy) loadPc();
    }
    // ADetailer's list in the app comes from Forge's page, which keeps its list from Forge's start: the bridge's list
    // instead (exact from 1.6.3: gone files out; before, added to, less the names renamed, moved or deleted here).
    const adGone = new Set();
    function addAdetailer(names, exact) {
        if (!Array.isArray(names) || !names.length) return;
        names = names.filter(n => n && n !== 'None');
        window.adAddedModels = [...new Set((window.adAddedModels || []).concat(names))].filter(n => !adGone.has(n));
        const list = exact ? names : [...new Set((window.adInstalledModels || []).concat(names))].filter(n => !adGone.has(n));
        window.adInstalledModels = list;
        if (typeof fillAdetailerModelMenus === 'function') fillAdetailerModelMenus();
    }
    // A file name gone from ADetailer's folder (renamed, moved, deleted); a name in use again is back.
    function adFileGone(a, b) {
        const ea = String(a || '').split('/').pop(), eb = String(b || '').split('/').pop();
        if (ea) adGone.add(ea);
        if (eb) adGone.delete(eb);
        if (eb && ea && eb !== ea && typeof window.moveAdModelData === 'function') window.moveAdModelData(ea, eb);
    }
    const clearDone = () => bridge('downloads/clear', {}).then(paintDownloads).catch(e => toast(e.message));
    function setPane(p) {
        if (p !== 'browse') newChip(false);
        const showing = tabOpen();
        if (p !== run.pane && showing) scrolls[run.pane] = window.scrollY;
        run.pane = p;
        document.querySelectorAll('#civPaneSeg .toggle-opt').forEach(b => b.classList.toggle('active', b.dataset.p === p));
        $('civBrowse').classList.toggle('hidden', p !== 'browse');
        $('civPc').classList.toggle('hidden', p !== 'pc');
        $('civDownloads').classList.toggle('hidden', p !== 'downloads');
        if (p === 'downloads') paintDownloads();
        if (p === 'pc' && !pc.busy) loadPc();
        // Its own place; not while another tab shows (a download started from LoRA settings).
        if (!showing) return;
        window.scrollTo({ top: scrolls[p] || 0, behavior: 'instant' });
        requestAnimationFrame(() => { if (scrolls[p] && Math.abs(window.scrollY - scrolls[p]) > 1) window.scrollTo({ top: scrolls[p], behavior: 'instant' }); });
    }

    // ---- Hugging Face ----
    // Its model API (no key for searching); a repo becomes a model with one "version" per model file of the TYPE. Types by
    // the repo's tags (and a search word for VAE / upscalers, which have none), files by name; Diffusers folders left out.
    const HF = 'https://huggingface.co';
    const HF_KIND = {
        lora: { filter: ['lora'], file: /\.safetensors$/i },
        checkpoint: { filter: ['text-to-image'], not: ['lora'], file: /^[^/]+\.(safetensors|ckpt)$/i },
        adetailer: { filter: ['ultralytics'], file: /\.pt$/i },
        embedding: { filter: ['textual_inversion'], file: /\.(safetensors|pt)$/i },
        vae: { search: 'vae', file: /vae[^/]*\.safetensors$/i },
        controlnet: { filter: ['controlnet'], file: /\.(safetensors|pth)$/i },
        upscaler: { search: 'esrgan', file: /\.(pth|safetensors)$/i }
    };
    const HF_SKIP = /(^|\/)(unet|text_encoder(_\d)?|tokenizer(_\d)?|transformer|scheduler|vae_decoder|vae_encoder)\/|diffusion_pytorch_model|model\.safetensors\.index/i;
    const HF_SORTS = [['downloads', 'DOWNLOADS', 'Downloads'], ['likes', 'LIKES', 'Likes'], ['trendingScore', 'TRENDING', 'Trending'], ['lastModified', 'RECENTLY UPDATED', 'Updated'], ['createdAt', 'NEWEST', 'Newest']];
    // A repo's base_model tag as Civitai names base models.
    const HF_BASES = [[/illustrious/i, 'Illustrious'], [/noob/i, 'NoobAI'], [/pony/i, 'Pony'], [/anima/i, 'Anima'], [/flux\.?1[-_.]?krea/i, 'Flux.1 Krea'], [/flux\.?1[-_.]?kontext/i, 'Flux.1 Kontext'], [/flux\.?1[-_.]?schnell/i, 'Flux.1 S'], [/flux\.?1[-_.]?dev|flux\.?1$/i, 'Flux.1 D'],
        [/qwen[-_]?image/i, 'Qwen'], [/stable-diffusion-xl|sdxl/i, 'SDXL 1.0'], [/stable-diffusion-3\.5/i, 'SD 3.5'], [/stable-diffusion-v1-5|sd-?1\.?5/i, 'SD 1.5'], [/stable-diffusion-2/i, 'SD 2.1']];
    function hfBase(tags) {
        const t = (tags || []).filter(x => /^base_model:/.test(x)).map(x => x.replace(/^base_model:(adapter:|finetune:|merge:|quantized:)?/, '')).pop();
        if (!t) return '';
        for (const [re, name] of HF_BASES) if (re.test(t)) return name;
        return t.split('/').pop();
    }
    const hfToken = () => { try { return localStorage.getItem('bojroHfToken') || ''; } catch (e) { return ''; } };
    const hfUrl = (repo, path) => `${HF}/${repo}/resolve/main/${String(path).split('/').map(encodeURIComponent).join('/')}`;
    const hfAbs = (repo, u) => (/^https?:\/\//i.test(u) ? u : hfUrl(repo, String(u).replace(/^\.?\//, '')));
    async function hfGet(url, as) {
        const t0 = Date.now();
        const r = await fetch(url, { headers: { Accept: as === 'text' ? 'text/plain' : 'application/json' }, signal: AbortSignal.timeout(45000) });
        if (window.dbg) { let w = url; try { const x = new URL(url); w = x.host + x.pathname; } catch (e) {} dbg(`Hugging Face ${w}: HTTP ${r.status} in ${Date.now() - t0} ms`); }
        if (r.status === 404) return { status: 404, data: null, r };
        if (!r.ok) throw new Error(`Hugging Face answered ${r.status}`);
        return { status: r.status, data: as === 'text' ? await r.text() : await r.json(), r };
    }
    // Checksums from repos' own pages ("repo::file" -> SHA256), so a list's card can say UPDATE once one has been read
    // (UPDATES reads every repo you have files from).
    const hfSha = new Map();
    // A repo (from the list or its own page) as a model.
    function hfModel(raw, kind) {
        const spec = HF_KIND[kind] || HF_KIND.lora, tags = raw.tags || [], card = raw.cardData || {};
        if (spec.not && spec.not.some(t => tags.includes(t))) return null;
        const sib = raw.siblings || [];
        const files = sib.filter(f => f.rfilename && spec.file.test(f.rfilename) && !HF_SKIP.test(f.rfilename));
        if (!files.length) return null;
        const base = hfBase(tags), nsfw = tags.includes('not-for-all-audiences');
        const words = [].concat(card.instance_prompt || []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
        const images = (Array.isArray(card.widget) ? card.widget : []).map(w => (w && w.output && w.output.url ? { url: hfAbs(raw.id, w.output.url), type: 'image', nsfwLevel: nsfw ? 4 : 1, meta: w.text ? { prompt: w.text } : null } : null)).filter(Boolean);
        return {
            _hf: true, _k: kind, _raw: raw, _base: base, id: raw.id, name: raw.id.split('/').pop(), type: (KINDS[kind] || KINDS.lora).label, nsfw, gated: !!raw.gated,
            tags: tags.filter(t => !/[:]/.test(t)), creator: { username: raw.author || raw.id.split('/')[0] }, stats: { downloadCount: raw.downloads || 0, thumbsUpCount: raw.likes || 0 },
            description: '', modelVersions: files.sort((a, b) => a.rfilename.localeCompare(b.rfilename)).map(f => ({
                _hf: true, id: `${raw.id}::${f.rfilename}`, name: f.rfilename.split('/').pop(), baseModel: base, trainedWords: words, images,
                files: [{ name: f.rfilename.split('/').pop(), path: f.rfilename, type: 'Model', primary: true, sizeKB: f.size ? f.size / 1024 : (f.lfs && f.lfs.size ? f.lfs.size / 1024 : null), hashes: f.lfs && (f.lfs.sha256 || f.lfs.oid) ? { SHA256: String(f.lfs.sha256 || f.lfs.oid).toUpperCase() } : hfSha.has(`${raw.id}::${f.rfilename}`) ? { SHA256: hfSha.get(`${raw.id}::${f.rfilename}`) } : {} }]
            }))
        };
    }
    // ALL: each kind's search (next: { kind: its next page }), merged by the sort's own value, each repo once.
    async function hfSearch(next) {
        if (st.kind !== ALL) return hfSearchKind(st.kind, next);
        const ks = BROWSE_KINDS.filter(k => !next || next[k]);
        const got = await Promise.all(ks.map(k => hfSearchKind(k, next ? next[k] : null).catch(e => { dlog(`HF ${k}: ${e.message || e}`); return { items: [], next: null }; })));
        const seen = new Set(run.items.map(m => m.id)), items = [], nx = {};
        got.forEach((g, i) => { if (g.next) nx[ks[i]] = g.next; g.items.forEach(m => { if (!seen.has(m.id)) { seen.add(m.id); items.push(m); } }); });
        const val = m => { const x = m._raw && m._raw[st.hfSort]; return typeof x === 'number' ? x : Date.parse(x || '') || 0; };
        items.sort((a, b) => val(b) - val(a));
        return { items, next: Object.keys(nx).length ? nx : null };
    }
    async function hfSearchKind(kind, next) {
        const spec = HF_KIND[kind] || HF_KIND.lora;
        let url = next;
        if (!url) {
            const p = new URLSearchParams();
            const q = run.q || spec.search || '';
            if (q) p.set('search', q);
            if (run.by) p.set('author', run.by);
            (spec.filter || []).forEach(f => p.append('filter', f));
            p.set('sort', st.hfSort); p.set('direction', '-1'); p.set('limit', '30');
            ['author', 'downloads', 'likes', 'trendingScore', 'tags', 'siblings', 'cardData', 'gated', 'lastModified', 'createdAt'].forEach(x => p.append('expand[]', x));
            url = `${HF}/api/models?${p}`;
        }
        const { data, r } = await hfGet(url);
        const link = (r && r.headers && r.headers.get('Link')) || '';
        let items = (Array.isArray(data) ? data : []).map(x => hfModel(x, kind)).filter(Boolean);
        if (!st.nsfw) items = items.filter(m => !m.nsfw);
        if (st.bases.length) items = items.filter(m => st.bases.includes(m._base));
        return { items, next: (link.match(/<([^>]+)>;\s*rel="next"/) || [])[1] || null };
    }
    // A repo's own page: file sizes and checksums (blobs), and its README as the description (pictures in it as examples).
    async function hfDetail(repo, m, kind) {
        const { data } = await hfGet(`${HF}/api/models/${repo.split('/').map(encodeURIComponent).join('/')}?blobs=true`);
        if (!data) return null;
        (data.siblings || []).forEach(f => { if (f.lfs && (f.lfs.sha256 || f.lfs.oid)) hfSha.set(`${data.id}::${f.rfilename}`, String(f.lfs.sha256 || f.lfs.oid).toUpperCase()); });
        const fresh = hfModel(data, kind || (m && m._k) || (st.kind !== ALL ? st.kind : 'lora'));
        if (!fresh) return m ? Object.assign(m, { _detail: true }) : null;
        const tgt = m || fresh;
        if (m) {
            m.modelVersions = fresh.modelVersions; m._raw = data; m._base = fresh._base; m.gated = fresh.gated;
        }
        try {
            const md = await hfGet(`${HF}/${repo}/raw/main/README.md`, 'text');
            if (md.data) {
                const pics = [];
                tgt.description = hfMarkdown(md.data, repo, pics);
                tgt.modelVersions.forEach(v => { const seen = new Set(v.images.map(i => i.url)); pics.forEach(u => { if (!seen.has(u)) { seen.add(u); v.images.push({ url: u, type: 'image', nsfwLevel: tgt.nsfw ? 4 : 1 }); } }); });
            }
        } catch (e) { dlog(`HF README ${repo}: ${e.message || e}`); }
        tgt._detail = true;
        return tgt;
    }
    // README markdown as simple HTML (clean() then keeps only text formatting); its pictures collected, not shown inline.
    function hfMarkdown(md, repo, pics) {
        let t = String(md).replace(/^---\n[\s\S]*?\n---\n?/, '');
        t = t.replace(/<img[^>]*src=["']([^"']+)["'][^>]*>/gi, (w, u) => { pics.push(hfAbs(repo, u)); return ''; });
        t = t.replace(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g, (w, u) => { pics.push(hfAbs(repo, u)); return ''; });
        const inline = x => x.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
            .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)[^)]*\)/g, '<a href="$2">$1</a>');
        const out = [];
        let list = null, code = null, para = [];
        const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } if (list) { out.push(`<${list.t}>${list.items.map(x => `<li>${inline(x)}</li>`).join('')}</${list.t}>`); list = null; } };
        t.split('\n').forEach(line => {
            if (code !== null) { if (/^```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; } else code.push(line); return; }
            if (/^```/.test(line)) { flush(); code = []; return; }
            const h = line.match(/^#{1,6}\s+(.*)/), li = line.match(/^\s*(?:[-*+]|(\d+)\.)\s+(.*)/);
            if (h) { flush(); out.push(`<h3>${inline(h[1])}</h3>`); }
            else if (li) { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } const tp = li[1] ? 'ol' : 'ul'; if (!list || list.t !== tp) { if (list) flush(); list = { t: tp, items: [] }; } list.items.push(li[2]); }
            else if (!line.trim()) flush();
            else { if (list) flush(); para.push(line.trim()); }
        });
        if (code !== null) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
        flush();
        return out.join('');
    }
    async function hfDownload(m, v, f) {
        if (!m._detail) { try { await hfDetail(m.id, m); } catch (e) { toast(`Couldn't read the repo: ${e.message || e}`, true); return; } }
        v = m.modelVersions.find(x => x.id === v.id) || v; f = fileOf(v);
        const kind = sheet.kind, folder = folderFor(kind, v.baseModel, sheet.type);
        const words = (v.trainedWords || []).filter(Boolean).join(', ');
        const prev = $('civDlPreview').checked ? (((v.images || []).find(i => i.url && (Number(i.nsfwLevel) || 1) < 4) || (v.images || [])[0] || {}).url || null) : null;
        const info = { 'activation text': $('civDlTrig').checked ? words : '', 'sd version': v.baseModel || '', baseModel: v.baseModel || '', hfRepo: m.id, hfFile: f.path, modelPageURL: pageOf(m), modelTags: m.tags || [] };
        const tok = hfToken();
        try {
            const old = replacedBy(m, v);
            const job = await bridge('download', { kind, folder, filename: f.name, alt_filename: old ? altName(f.name, 'updated') : null, name: `${m.id} · ${f.name}`, url: hfUrl(m.id, f.path), sha256: f.hashes && f.hashes.SHA256 || null,
                size: f.sizeKB ? Math.round(f.sizeKB * 1024) : null, preview_url: prev, info, api_info: m._raw || null }, tok ? { 'X-HF-Token': tok } : null);
            pending.set(job.id, { kind, type: kind === 'lora' ? sheet.type : null, name: f.name.replace(/\.[^.]+$/, ''), trig: info['activation text'], page: pageOf(m), replaces: old ? Object.assign({ kind }, old) : null, at: Date.now() }); savePending();
            hide('civDlModal'); hide('civModelModal');
            toast(run.active > 0 ? 'Added to the queue' : 'Downloading on the PC');
            run.active++;
            toDownloads();
        } catch (e) { toast(`Couldn't start the download: ${e.message}`, true); }
    }
    function setSrc(s) {
        if (s === st.src || !['civitai', 'hf'].includes(s)) return;
        st.src = s; save(); run.by = null; run.byN = null; paintBar();
        search().then(() => { if (!st.updates) countUpdates(); });
    }
    // Config > Connection > Hugging Face token: kept on this phone only (backups: only when ticked).
    function saveHfToken(v) { try { const t = String(v || '').trim(); if (t) localStorage.setItem('bojroHfToken', t); else localStorage.removeItem('bojroHfToken'); } catch (e) {} }
    function showHfToken() { const i = $('cfgHfToken'), b = $('cfgHfTokenShow'); if (!i) return; const show = i.type === 'password'; i.type = show ? 'text' : 'password'; if (b) b.textContent = show ? 'HIDE' : 'SHOW'; }
    function paintHfToken() { const i = $('cfgHfToken'); if (i && document.activeElement !== i) i.value = hfToken(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintHfToken); else setTimeout(paintHfToken, 0);

    // ---- ON THE PC: every file of a kind (list, file windows); those without Civitai's info (added by hand) looked up
    // by their checksum ----
    const pc = { kind: null, models: [], rows: [], busy: false, done: false, err: '', at: 0, n: 0, q: '', show: 'all', open: new Set(), info: new Map() };
    // Files Forge Neo or ADetailer-Neo download themselves: never on Civitai or Hugging Face, so never "without info",
    // and not moved, renamed or deleted from here. By checksum: ESRGAN.pth, Forge's built-in ESRGAN upscaler
    // (modules/esrgan_model.py). By name at the top of the ADetailer folder (ADetailer-Neo fetches MediaPipe's
    // "latest", so the checksum changes): its MediaPipe face models (lib_adetailer/detection/common.py).
    const BUILT_IN = { '65fece06e1ccb48853242aa972bdf00ad07a7dd8938d2dcbdf4221b59f6372ce': 'forge' };
    // ADetailer-Neo downloads these itself when they're missing (a renamed copy comes back at the next start).
    const BUILT_IN_NAMES = { adetailer: Object.fromEntries(['mediapipe_face_short.tflite', 'mediapipe_face_full.tflite', 'face_landmarker.task', 'face_yolov8n.pt', 'face_yolov8s.pt',
        'hand_yolov8n.pt', 'hand_yolov8s.pt', 'person_yolov8n-seg.pt', 'person_yolov8s-seg.pt', 'yolov8x-worldv2.pt'].map(n => [n, 'adetailer'])) };
    // 'forge', 'adetailer' or '' (the file's TYPE: ON THE PC's, or the file window's).
    const builtIn = (m, kind) => !m ? '' : (m.sha256 && BUILT_IN[String(m.sha256).toLowerCase()]) || ((BUILT_IN_NAMES[kind || pc.kind] || {})[m.path] || '');
    const BUILT_BY = { forge: ['Built into Forge', 'Built into Forge Neo', 'Forge'], adetailer: ['Comes with ADetailer', 'Comes with ADetailer-Neo', 'ADetailer'] };
    // A file's kind: its own under ALL (m._k), else the TYPE's.
    const kOf = m => (m && m._k) || pc.kind;
    // A file without info (added by hand), ignored or not.
    const infoLess = (m, k) => !m.readOnly && !builtIn(m, k) && !(m.info && (Number(m.info.modelVersionId) || m.info.hfRepo));
    // IGNORE (Ollie 2026-12-26): files without info the user keeps as they are (made by hand, on no site): no NO INFO notice,
    // FIND ON CIVITAI skips them, TYPE > Ignored lists them. Kept by kind and checksum (by path while the PC is still
    // reading the file), so a move or rename on the PC keeps it; dropped once the file has info, or when a complete read of
    // the PC no longer has it. On this phone, in backups.
    const IGN = 'bojroCivIgnored';
    let ignRaw = null, ignObj = {};
    const ignAll = () => { let raw = null; try { raw = localStorage.getItem(IGN); } catch (e) {} if (raw !== ignRaw) { ignRaw = raw; try { ignObj = JSON.parse(raw) || {}; } catch (e) { ignObj = {}; } } return ignObj; };
    const ignSave = all => { store(IGN, all); ignRaw = null; };
    const shaId = (k, sha) => `${k}|sha:${String(sha).toUpperCase()}`, pathId = (k, p) => `${k}|p:${p}`;
    const isIgnored = (m, k) => { const all = ignAll(); return !!((m.sha256 && all[shaId(k, m.sha256)]) || all[pathId(k, m.path)]); };
    const noInfo = m => infoLess(m, kOf(m)) && !isIgnored(m, kOf(m));
    // How many of a kind's files (the bridge's list) have no info and aren't ignored.
    const noInfoIn = (list, k) => (list || []).filter(m => infoLess(m, k) && !isIgnored(m, k)).length;
    function setIgnored(m, k, on) {
        const all = { ...ignAll() };
        Object.keys(all).forEach(id => { const e = all[id]; if (e && e.k === k && (e.path === m.path || (m.sha256 && e.sha && String(e.sha).toUpperCase() === String(m.sha256).toUpperCase()))) delete all[id]; });
        if (on) all[m.sha256 ? shaId(k, m.sha256) : pathId(k, m.path)] = { k, path: m.path, sha: m.sha256 ? String(m.sha256).toUpperCase() : null, at: Date.now() };
        ignSave(all);
        if (files.list[k]) (have.noInfo = have.noInfo || {})[k] = noInfoIn(files.list[k], k);
        paintPcBar();
    }
    // A move or rename here: a file still known by its path keeps being ignored.
    function ignoreMoved(k, from, to) {
        const all = { ...ignAll() }, e = all[pathId(k, from)];
        Object.values(all).forEach(x => { if (x && x.k === k && x.path === from) x.path = to; });
        if (e) { delete all[pathId(k, from)]; all[pathId(k, to)] = e; }
        ignSave(all);
    }
    // After a complete read of the PC (only kinds read in it): gone files and files that now have info leave the list; a
    // file known by its path gets its checksum once the PC has read it; a moved file's path is noted.
    function ignTidy(rows) {
        const all = { ...ignAll() };
        let changed = false;
        rows.forEach(([k, d]) => {
            const list = (d && d.models) || [];
            Object.keys(all).forEach(id => {
                const e = all[id];
                if (!e || e.k !== k) return;
                const f = (e.sha && list.find(m => m.sha256 && String(m.sha256).toUpperCase() === e.sha)) || list.find(m => m.path === e.path);
                if (!f || !infoLess(f, k)) { delete all[id]; changed = true; return; }
                if (!e.sha && f.sha256) { delete all[id]; all[shaId(k, f.sha256)] = { ...e, sha: String(f.sha256).toUpperCase(), path: f.path }; changed = true; }
                else if (e.path !== f.path) { e.path = f.path; changed = true; }
            });
        });
        if (changed) ignSave(all);
    }
    // TYPE > Ignored: the ignored files on the PC now, each with its kind.
    const ignList = () => Object.keys(KINDS).flatMap(k => (files.list[k] || []).filter(m => infoLess(m, k) && isIgnored(m, k)).map(m => ({ m: { ...m, _k: k } })));
    const dirOf = p => p.split('/').slice(0, -1).join('/');
    const winPath = (kind, p) => `${KINDS[kind].root}\\${p.replace(/\//g, '\\')}`;
    // A folder as Windows writes it, ending in "\" (the root: "Lora\").
    const winDir = (kind, d) => `${KINDS[kind].root}\\${d ? d.replace(/\//g, '\\') + '\\' : ''}`;
    async function loadPc() {
        if (pc.arch) { ++pc.n; pc.err = ''; pc.done = false; pc.rows = []; paintPcBar(); paintArch(); loadInstalled().then(() => { if (pc.arch) paintArch(); }); return; }
        if (pc.ign) { ++pc.n; pc.err = ''; pc.done = false; pc.rows = []; paintPcBar(); paintIgn(); loadInstalled().then(() => { if (pc.ign) paintIgn(); }); return; }
        findUpKinds();
        const kind = st.pcKind, n = ++pc.n;
        pc.kind = kind; pc.err = ''; pc.warning = ''; pc.done = false; pc.rows = [];
        paintPcBar();
        // The last listing of the TYPE at once, read again behind it (repainted only if it changed).
        const kinds = kind === ALL ? Object.keys(KINDS) : [kind];
        const tag = (k, l) => (kind === ALL ? l.map(m => Object.assign({ _k: k }, m)) : l);
        let paintAfterScan = false;
        const last = kinds.every(k => files.list[k]) ? [].concat(...kinds.map(k => tag(k, files.list[k]))) : null;
        if (last) { pc.models = last; pc.rows = last.filter(noInfo).map(m => ({ m, state: m.sha256 ? 'wait' : 'hashing' })); paintPc(); }
        else $('civPcBody').innerHTML = '<div class="empty-note">Reading the PC...</div>';
        try {
            const { rows: got, warning } = await scanKinds(kinds, (partial, missing, message) => {
                if (n !== pc.n || !ForgeAuth.ready()) return;
                if (!last) {
                    pc.models = partial.flatMap(([k, d]) => tag(k, d.models));
                    pc.rows = pc.models.filter(noInfo).map(m => ({ m, state: m.sha256 ? 'wait' : 'hashing' }));
                }
                pc.warning = message;
                paintPc();
            });
            if (n !== pc.n) return;
            if (pc.warning) paintAfterScan = true;
            pc.warning = warning;
            if (!got.length) throw new Error(warning);
            got.forEach(([k, d]) => { files.list[k] = d.models || []; files.folders[k] = d.folders || []; files.when[k] = Date.now(); });
            pc.models = [].concat(...got.map(([k, d]) => tag(k, d.models || [])));
            got.forEach(([k, d]) => { (have.noInfo = have.noInfo || {})[k] = noInfoIn(d.models, k); });
            paintPcBar();
        } catch (e) {
            if (n !== pc.n) return;
            pc.models = []; pc.err = e.message;
        }
        const same = last && !paintAfterScan && !pc.err && !pc.warning && JSON.stringify(last) === JSON.stringify(pc.models);
        pc.rows = pc.models.filter(noInfo).map(m => ({ m, state: m.sha256 ? 'wait' : 'hashing' }));
        if (!same) paintPc();
        if (!pc.err) pcInfo(kind, n);
    }
    // Each file's Civitai model (100 at a time, ids=): its name and version for the list, and its update.
    async function pcInfo(kind, n) {
        const ids = [...new Set(pc.models.map(m => Number(m.info && m.info.modelId)).filter(Boolean))].filter(id => { const c = civModels.get(id); return !(c && Date.now() - c.at < 600000); });
        try {
            for (let i = 0; i < ids.length; i += 100) {
                const j = await civJson(`https://civitai.com/api/v1/models?ids=${ids.slice(i, i + 100).join(',')}&limit=100&nsfw=true`);
                ((j && j.items) || []).forEach(m => civModels.set(Number(m.id), { at: Date.now(), m }));
                if (n !== pc.n) return;
            }
        } catch (e) { dlog(`ON THE PC info: ${e.message || e}`); }
        if (n !== pc.n) return;
        pc.info = new Map();
        pc.models.forEach(f => {
            const id = Number(f.info && f.info.modelId), m = id && civModels.get(id) && civModels.get(id).m;
            if (!m) return;
            const v = (m.modelVersions || []).find(x => Number(x.id) === Number(f.info.modelVersionId));
            pc.info.set(pkey(f), { name: m.name, v: v ? v.name : '', up: fileUpdate(m, f, kOf(f)) });
        });
        if (!pc.busy && !pc.done) paintPc();
    }
    // A file's key in the list (a path may be in two kinds under ALL).
    const pkey = f => `${kOf(f)}|${f.path}`;
    // The list: every file of the TYPE, by folder (search and UPDATES / NO INFO show them all at once); a file opens
    // its window (where it is, where it's from, its update; MOVE / RENAME / DELETE).
    function paintList() {
        const b = $('civPcBody'), kind = pc.kind, K = KINDS[kind], all = pc.models;
        const ups = all.filter(f => (pc.info.get(pkey(f)) || {}).up && shown()), none = all.filter(noInfo), hashing = pc.rows.filter(r => r.state === 'hashing').length;
        const links = all.filter(f => f.readOnly).length;
        const size = all.reduce((t, f) => t + (Number(f.size) || 0), 0);
        const summary = links ? `${links} linked · read only` : bytes(size);
        // Beside TYPE: FIND ON CIVITAI (N WITHOUT INFO) when files have no info, else the count and size.
        const count = `${all.length} ${all.length === 1 ? 'file' : 'files'}${K ? ` in ${esc(K.root)}` : ''}`, side = $('civPcSide');
        if (side) side.innerHTML = none.length ? `<button type="button" class="btn-small btn-save civ-pc-find" onclick="CivitaiTab.findPc()"${hashing === none.length ? ' disabled' : ''}><span>FIND ON CIVITAI</span><small>${none.length} WITHOUT INFO</small></button>`
            : all.length ? `<div class="civ-pc-sum"><b>${count}</b><span>${summary}</span></div>` : '';
        let h = none.length || !all.length ? `<div class="civ-meta civ-pc-count"><span>${count}${all.length ? ` · ${summary}` : ''}</span></div>` : '';
        if (pc.warning) h = `<div class="civ-note">${esc(pc.warning)}</div>` + h;
        if (none.length) h += `<div class="civ-pc-why civ-hint">${none.length} added by hand, so no ${missing(kind)} yet.</div>`;
        if (hashing) h += `<div class="civ-pc-why">${hashing} still being read on the PC.</div>`;
        if (!all.length) { b.innerHTML = pc.warning ? h : h + '<div class="empty-note">Nothing here yet.</div>'; return; }
        h += `<div class="civ-pc-q"><input type="text" id="civPcQ" placeholder="Search ${all.length} ${esc(oneOf(kind))}s" value="${esc(pc.q)}" spellcheck="false" autocomplete="off" oninput="CivitaiTab.pcSearch(this.value)"><button type="button" class="civ-q-x${pc.q ? '' : ' hidden'}" id="civPcQX" onclick="CivitaiTab.pcSearch('', true)" aria-label="Clear search"><i data-lucide="x" width="16" height="16"></i></button></div>
            <div class="civ-pc-show"><button type="button" class="civ-tg${pc.show === 'all' ? ' on' : ''}" data-show="all">ALL</button>${shown() ? `<button type="button" class="civ-tg${pc.show === 'upd' ? ' on' : ''}" data-show="upd">UPDATES (${ups.length})</button>` : ''}${none.length || pc.show === 'none' ? `<button type="button" class="civ-tg${pc.show === 'none' ? ' on' : ''}" data-show="none">NO INFO (${none.length})</button>` : ''}</div>`;
        h += '<div id="civPcList"></div>';
        b.innerHTML = h;
        b.querySelectorAll('[data-show]').forEach(x => { x.onclick = () => { pc.show = x.dataset.show; paintPc(); }; });
        paintPcList();
    }
    // ON THE PC's shown pictures (the img elements themselves), reused whenever the list is drawn again (400 kept).
    const pcPics = new Map();
    function paintPcList() {
        const box = $('civPcList');
        if (!box) return;
        const kind = pc.kind, q = pc.q.trim().toLowerCase();
        const pick = f => (!q || f.path.toLowerCase().includes(q) || ((pc.info.get(pkey(f)) || {}).name || '').toLowerCase().includes(q))
            && (pc.show === 'all' || (pc.show === 'upd' ? !!(pc.info.get(pkey(f)) || {}).up : noInfo(f)));
        const list = pc.models.filter(pick).sort((a, b) => winPath(kOf(a), a.path).localeCompare(winPath(kOf(b), b.path), undefined, { sensitivity: 'base' }));
        const row = f => {
            const i = pc.info.get(pkey(f)) || {}, name = f.path.split('/').pop().replace(/\.[^.]+$/, ''), bi = builtIn(f, kOf(f));
            const src = i.name ? `Civitai · ${i.v || i.name}` : f.info && f.info.hfRepo ? 'Hugging Face' : bi ? BUILT_BY[bi][0] : '';
            const badge = f.readOnly ? '<span class="civ-pc-b">LINKED · READ ONLY</span>' : i.up && shown() ? '<span class="civ-pc-b upd">UPDATE</span>' : noInfo(f) ? '<span class="civ-pc-b">NO INFO</span>' : infoLess(f, kOf(f)) && isIgnored(f, kOf(f)) ? '<span class="civ-pc-b">IGNORED</span>' : '';
            const pv = f.preview ? bridgeUrl(`preview?kind=${kOf(f)}&path=${encodeURIComponent(f.path)}&w=120`) : '';
            const img = f.preview ? `<img data-pv="${esc(pv)}" ${picAttrs(pv)} ${authSrc(esc(pv))} alt="" onload="if (!this.dataset.authSrc) CivitaiTab.keepPic(this.getAttribute('src'))" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'civ-pc-noimg'}))">` : '<span class="civ-pc-noimg"></span>';
            // The name breaks at _ - ., up to two lines; NO INFO / UPDATE under it.
            return `<button type="button" class="civ-pc-row" data-path="${esc(f.path)}" data-k="${esc(kOf(f))}">${img}<div class="civ-pc-t"><b>${esc(name).replace(/([_\-.])/g, '$1<wbr>')}</b><small>${[f.readOnly ? 'Forge checkpoint' : bytes(f.size), src].filter(Boolean).map(esc).join(' · ')}</small>${badge ? `<div class="civ-pc-bs">${badge}</div>` : ''}</div><i data-lucide="chevron-right" width="16" height="16"></i></button>`;
        };
        let h = '';
        if (!list.length) h = `<div class="empty-note">${q ? 'Nothing found.' : pc.show === 'upd' ? 'No updates.' : 'All have Civitai info.'}</div>`;
        else if (q || pc.show !== 'all') h = list.map(row).join('');
        else {
            const groups = new Map();
            // By folder, as Windows writes it (under ALL, each kind's model folder first).
            list.forEach(f => { const d = winDir(kOf(f), dirOf(f.path)); if (!groups.has(d)) groups.set(d, []); groups.get(d).push(f); });
            const one = groups.size === 1;
            [...groups.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })).forEach(d => {
                const open = one || pc.open.has(d);
                h += `<button type="button" class="civ-pc-fold${open ? ' open' : ''}" data-fold="${esc(d)}"><span>${esc(d.toUpperCase())} · ${groups.get(d).length}</span><i data-lucide="chevron-down" width="14" height="14"></i></button>` + (open ? groups.get(d).map(row).join('') : '');
            });
        }
        // Pictures already shown are kept and put back into the new rows (no reload, no flash while typing a search).
        const shownPics = new Map();
        box.querySelectorAll('img[data-pv]').forEach(im => { if (im.complete && im.naturalWidth) shownPics.set(im.dataset.pv, im); });
        pcPics.forEach((im, k) => { if (!shownPics.has(k)) shownPics.set(k, im); });
        box.innerHTML = h;
        box.querySelectorAll('img[data-pv]').forEach(im => { const old = shownPics.get(im.dataset.pv); if (old && old !== im) im.replaceWith(old); });
        shownPics.forEach((im, k) => { pcPics.set(k, im); });
        while (pcPics.size > 400) pcPics.delete(pcPics.keys().next().value);
        // One folder open at a time (as Config's sections); the tapped header stays where it was on the screen.
        box.querySelectorAll('[data-fold]').forEach(x => { x.onclick = () => {
            const d = x.dataset.fold, top = x.getBoundingClientRect().top;
            if (pc.open.has(d)) pc.open.delete(d); else pc.open = new Set([d]);
            paintPcList();
            const n = [...box.querySelectorAll('[data-fold]')].find(y => y.dataset.fold === d);
            if (!n) return;
            const now = n.getBoundingClientRect().top;
            if (Math.abs(now - top) > 1) window.scrollTo({ top: window.scrollY + now - top, behavior: 'instant' });
        }; });
        box.querySelectorAll('[data-path]').forEach(x => { x.onclick = () => openFile(x.dataset.k || kind, x.dataset.path); });
        if (window.lucide) lucide.createIcons();
    }
    function pcSearch(v, clear) {
        pc.q = v;
        const x = $('civPcQX');
        if (x) x.classList.toggle('hidden', !v);
        if (clear) { const i = $('civPcQ'); if (i) i.value = ''; }
        paintPcList();
    }
    // A file's window: the FILE ON THE PC section (its own preview, and LORA / CHECKPOINT SETTINGS for those).
    function openFile(kind, path) {
        const f = pc.models.find(x => x.path === path && kOf(x) === kind);
        if (!f) return;
        $('civFileTitle').textContent = path.split('/').pop().replace(/\.[^.]+$/, ''); $('civFileTitle').classList.remove('full');
        document.body.appendChild($('civFileModal'));
        show('civFileModal');
        fileSection(kind, kind === 'checkpoint' ? ckptKeyForRel(path) : path, stemOf(path), 'civFileBox');
    }
    // LORA SETTINGS / CHECKPOINT SETTINGS from the file window (Forge's path or title for it).
    // The file window stays up until the settings window has appeared (no glimpse of ON THE PC between them).
    let settingsOpening = false;
    async function fileSettings() {
        const f = fsec.f, kind = fsec.kind;
        if (!f || settingsOpening) return;
        settingsOpening = true;
        let modal = null;
        try {
            if (kind === 'lora') {
                let l = window.LoraManager && (LoraManager.allLoras || []).find(x => x.name === stemOf(f.path));
                if (!l) { try { const r = await fetch(`${HOST}/sdapi/v1/loras`, { headers: headers() }); l = ((await r.json()) || []).find(x => x.name === stemOf(f.path)); } catch (e) {} }
                if (typeof window.openLoraSettings === 'function') { window.openLoraSettings({ stopPropagation() {} }, stemOf(f.path), String((l && l.path) || f.path).replace(/\\/g, '/')); modal = $('loraConfigModal'); }
            } else if (typeof window.openCheckpointConfig === 'function') {
                const key = ckptKeyForRel(f.path), t = (window.allCheckpointModels || []).find(d => checkpointConfigKey(d.title) === key);
                window.openCheckpointConfig(t ? t.title : key);
                modal = $('ckptCfgTitle') && $('ckptCfgTitle').closest('.modal');
            }
            // Shown and filled in (the LoRA window stays invisible until then), at most 3 s.
            const up = () => modal && !modal.classList.contains('hidden') && modal.style.visibility !== 'hidden';
            for (let t = 0; t < 60 && !up(); t++) await new Promise(r => setTimeout(r, 50));
        } finally {
            settingsOpening = false;
            hide('civFileModal');
        }
    }
    // A dot on the TYPE box when another kind has files without info or an update (the one shown says so itself).
    const missingIn = k => (k === ALL ? Object.values(have.noInfo || {}).some(n => n > 0) || upKinds.size > 0 : ((have.noInfo || {})[k] || 0) > 0 || upKinds.has(k));
    // The kinds with an update (Civitai's models of every file on the PC, 100 at a time, kept 10 minutes): the TYPE dot.
    let upKinds = new Set(), upBusy = false;
    async function findUpKinds() {
        if (upBusy || !have.ok || !shown()) return;
        upBusy = true;
        try {
            const all = [...have.model.keys()].filter(Boolean), ids = all.filter(id => { const c = civModels.get(id); return !(c && Date.now() - c.at < 600000); });
            for (let i = 0; i < ids.length; i += 100) {
                const j = await civJson(`https://civitai.com/api/v1/models?ids=${ids.slice(i, i + 100).join(',')}&limit=100&nsfw=true`);
                ((j && j.items) || []).forEach(m => civModels.set(Number(m.id), { at: Date.now(), m }));
            }
            upKinds = new Set(all.filter(id => { const c = civModels.get(id); return c && updatesOf(c.m).length; }).map(id => have.modelKind.get(id)).filter(Boolean));
            paintPcBar();
        } catch (e) { dlog(`TYPE updates: ${e.message || e}`); }
        upBusy = false;
    }
    function paintPcBar() {
        const chip = $('civPcKindChip');
        if (!chip) return;
        chip.querySelector('b').textContent = pc.arch ? 'Archived' : pc.ign ? 'Ignored' : KIND_NAME[st.pcKind] || KINDS[st.pcKind].label;
        const away = pc.arch || pc.ign;
        const other = (away || st.pcKind !== ALL) && Object.keys(KINDS).some(k => (away || k !== st.pcKind) && missingIn(k));
        let dot = chip.querySelector('.civ-dot');
        if (other && !dot) chip.insertAdjacentHTML('beforeend', '<span class="civ-dot" aria-label="Another type has files without info or an update"></span>');
        else if (!other && dot) dot.remove();
    }
    // ALL, a line, then the kinds A-Z (as BROWSE's), each with how many files it has; ARCHIVED and IGNORED after a line,
    // with their counts.
    const pcKindMenu = btn => menu(btn, 'TYPE', [[ALL, 'ALL']].concat(byLabel(Object.keys(KINDS)).map(k => [k, KINDS[k].label]), [['archived', 'ARCHIVED'], ['ignored', 'IGNORED']]), pc.arch ? 'archived' : pc.ign ? 'ignored' : st.pcKind, k => {
        if (pc.busy) return;
        pc.arch = k === 'archived';
        pc.ign = k === 'ignored';
        if (!pc.arch && !pc.ign) { st.pcKind = k; save(); }
        paintPcBar(); loadPc();
    }, box => {
        sepAfterAll(box);
        box.classList.add('civ-kind-menu');
        const nOf = k => (have.paths[k] ? have.paths[k].size : 0);
        const extra = k => k === 'archived' || k === 'ignored';
        box.querySelectorAll('button[data-k]').forEach(b => { const k = b.dataset.k; if (!extra(k)) b.insertAdjacentHTML('beforeend', `<span class="civ-menu-n">${k === ALL ? Object.keys(KINDS).reduce((t, x) => t + nOf(x), 0) : nOf(k)}</span>`); });
        // Each kind with files without info or an update (and ALL) gets a dot (before its count).
        box.querySelectorAll('button[data-k]').forEach(b => { if (!extra(b.dataset.k) && missingIn(b.dataset.k)) b.querySelector('.civ-menu-n').insertAdjacentHTML('beforebegin', '<span class="civ-dot"></span>'); });
        const ar = box.querySelector('[data-k="archived"]');
        if (ar) { ar.insertAdjacentHTML('beforebegin', '<div class="civ-menu-sep"></div>'); ar.insertAdjacentHTML('beforeend', `<span class="civ-menu-n">${allArchived().length}</span>`); }
        const ig = box.querySelector('[data-k="ignored"]');
        if (ig) ig.insertAdjacentHTML('beforeend', `<span class="civ-menu-n">${ignList().length}</span>`);
    });
    // What a file added by hand lacks, for the TYPE.
    const missing = kind => (kind === 'lora' ? 'trigger words, thumbnail or Type' : kind === 'embedding' ? 'thumbnail or trigger words' : 'thumbnail or Civitai link');
    // The list, or (FIND ON CIVITAI running or done) what was found.
    function paintPc() {
        const b = $('civPcBody'), kind = pc.kind, K = KINDS[kind] || null;
        if (pc.err || pc.busy || pc.done) { const sd = $('civPcSide'); if (sd) sd.innerHTML = ''; }  // the find view has its own button
        if (pc.err) { b.innerHTML = `<div class="civ-note">${esc(pc.err)}</div>`; return; }
        if (!pc.busy && !pc.done) return paintList();
        const total = pc.models.length, rows = pc.rows, hashing = rows.filter(r => r.state === 'hashing').length;
        const look = rows.filter(r => r.state !== 'hashing');
        let h = `<div class="civ-meta civ-pc-count"><span>${total} ${total === 1 ? 'file' : 'files'}${K ? ` in ${esc(K.root)}` : ''}</span></div>`;
        if (!rows.length) {
            b.innerHTML = h + `<div class="empty-note">${total ? `Every ${esc(oneOf(kind))} here has its Civitai info.` : 'Nothing here yet.'}</div>`;
            return;
        }
        if (!pc.done) {
            const at = rows.filter(r => r.state === 'found' || r.state === 'none' || r.state === 'error').length;
            h += `<div class="civ-dl civ-pc-banner"><b>${rows.length} ${rows.length === 1 ? 'file' : 'files'} without Civitai info</b>
                <div class="civ-meta civ-hint"><span>Added by hand, so no ${missing(kind)} yet.</span></div>
                ${hashing ? `<div class="civ-meta"><span>${hashing} still being read on the PC.</span></div>` : ''}
                <div class="row" style="gap: 8px; margin-top: 8px;"><button type="button" id="civPcFind" class="btn-small btn-save" style="flex: 1; height: 40px;" onclick="CivitaiTab.findPc()"${pc.busy || !look.length ? ' disabled' : ''}>${pc.busy ? `LOOKING UP ${Math.min(at + 1, look.length)} OF ${look.length}...` : 'FIND ON CIVITAI'}</button>${hashing && !pc.busy ? '<button type="button" class="btn-small" style="height: 40px;" onclick="CivitaiTab.loadPc()">LOOK AGAIN</button>' : ''}</div></div>`;
        }
        const row = r => {
            const m = r.m, name = m.path.split('/').pop();
            const k = kOf(m), ign = (r.state === 'none' || r.state === 'error') && isIgnored(m, k);
            const tag = ign ? ['IGNORED', 'cancelled'] : { wait: ['NO INFO', 'cancelled'], hashing: ['READING', 'cancelled'], looking: ['LOOKING...', 'cancelled'], found: [r.moved ? 'MOVED' : 'FOUND', 'done'], none: ['NOT ON CIVITAI', 'cancelled'], error: ['FAILED', 'failed'], extra: ['ONLY AN EXTRA', 'lock'] }[r.state];
            let sub = `<div class="civ-meta"><span>${esc(winDir(k, dirOf(m.path)))}${r.state === 'none' ? ' · stays where it is' : ''}</span></div>`;
            if (r.state === 'found') {
                const to = r.to != null && !r.moved ? ` → ${esc(winDir(k, r.to))}` : '';
                sub = `<div class="civ-meta"><span>${esc(winDir(k, dirOf(r.moved || m.path)))}${to}</span></div><div class="civ-meta"><span>${esc(r.what)}</span></div>`;
            }
            if (r.state === 'extra') {
                sub += `<div class="civ-pc-why">Civitai has it only as an extra file in ${esc(r.extra.model.name || 'another model')}'s download, so that's probably not its page.</div>`;
                if (!pc.busy) sub += `<div class="row civ-file-btns" style="margin-top: 8px;"><button type="button" class="btn-small" data-leave="${esc(pkey(m))}">LEAVE</button><button type="button" class="btn-small" data-anyway="${esc(pkey(m))}">LINK ANYWAY</button></div>`;
            }
            if (r.state === 'error') sub += `<div class="civ-meta"><span>${esc(r.error || '')}</span></div>`;
            if ((r.state === 'none' || r.state === 'error') && !pc.busy) sub += `<div class="row civ-file-btns" style="margin-top: 8px;">${ign ? `<button type="button" class="btn-small" data-unign="${esc(pkey(m))}"><i data-lucide="eye" width="14" height="14"></i>UN-IGNORE</button>` : `<button type="button" class="btn-small" data-ign="${esc(pkey(m))}"><i data-lucide="eye-off" width="14" height="14"></i>IGNORE</button>`}<button type="button" class="btn-small civ-link-b" data-link="${esc(pkey(m))}"><i data-lucide="link" width="14" height="14"></i>LINK</button></div>`;
            return `<div class="civ-dl"><div class="row" style="justify-content: space-between; align-items: center; gap: 8px;"><b>${esc(name)}</b><span class="civ-st civ-st-${tag[1]}">${tag[0]}</span></div>${sub}</div>`;
        };
        const found = rows.filter(r => r.state === 'found'), rest = rows.filter(r => r.state !== 'found');
        if (pc.done) h += (found.length ? '<div class="civ-sec">Found on Civitai</div>' + found.map(row).join('') : '') + (rest.length ? `<div class="civ-sec">${found.length ? 'The rest' : rest.some(r => r.state === 'extra') ? 'Not linked' : 'Not found'}</div>` + rest.map(row).join('') : '');
        else h += '<div class="civ-sec">Without Civitai info</div>' + rows.map(row).join('');
        const movable = found.filter(r => r.to != null && !r.moved);
        if (pc.done && movable.length) h += `<div class="row" style="gap: 10px; margin-top: 12px;"><button type="button" class="btn-small btn-cancel" style="flex: 1; height: 44px;" onclick="CivitaiTab.leavePc()">LEAVE</button><button type="button" class="btn-small btn-save" style="flex: 1; height: 44px;" onclick="CivitaiTab.movePc()">MOVE ${movable.length}</button></div>`;
        else if (pc.done) h += `<div class="row" style="margin-top: 12px;"><button type="button" class="btn-small" style="flex: 1; height: 44px;" onclick="CivitaiTab.loadPc()">DONE</button></div>`;
        b.innerHTML = h;
        const rowOf = key => pc.rows.find(r => pkey(r.m) === key);
        b.querySelectorAll('[data-link]').forEach(x => { x.onclick = () => openLink(rowOf(x.dataset.link)); });
        b.querySelectorAll('[data-ign], [data-unign]').forEach(x => { x.onclick = () => { const r = rowOf(x.dataset.ign || x.dataset.unign); if (r) { setIgnored(r.m, kOf(r.m), !!x.dataset.ign); paintPc(); } }; });
        b.querySelectorAll('[data-leave]').forEach(x => { x.onclick = () => { const r = rowOf(x.dataset.leave); if (r) { r.state = 'none'; paintPc(); } }; });
        b.querySelectorAll('[data-anyway]').forEach(x => { x.onclick = async () => {
            const r = rowOf(x.dataset.anyway);
            if (!r || !r.extra) return;
            x.disabled = true;
            try { await describeAs(r, kOf(r.m), r.extra.v, r.extra.model); refreshLists([kOf(r.m)], true).catch(() => {}); } catch (e) { r.state = 'error'; r.error = (e && e.message) || String(e); }
            paintPc();
        }; });
        if (window.lucide) lucide.createIcons();
    }
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    // null when Civitai has no such thing (civGet says so as an error: 404).
    async function civJson(url) {
        let r;
        try { r = await WcImport.civGet(url, 'text', 'header'); }
        catch (e) { if (/no such model/i.test((e && e.message) || '')) return null; throw e; }
        if (r.status === 404) return null;
        if (r.status !== 200) throw new Error(`Civitai answered ${r.status}`);
        return JSON.parse(r.data);
    }
    // One file: Civitai's version by its SHA256, the model (its tags, for a LoRA's Type), its info written beside it.
    async function lookUp(r, kind) {
        const m = r.m;
        const v = await civJson(`https://civitai.com/api/v1/model-versions/by-hash/${encodeURIComponent(m.sha256)}`);
        if (!v || !v.modelId) { r.state = 'none'; return; }
        let model = { id: v.modelId, name: (v.model && v.model.name) || '', nsfw: !!(v.model && v.model.nsfw), tags: [] };
        // The checksum matched a file of the version that isn't its own (an extra in someone's download): asked.
        if (extraOf(v, m.sha256)) { r.state = 'extra'; r.extra = { v, model }; return; }
        if (kind === 'lora') {
            try { const full = await civJson(`https://civitai.com/api/v1/models/${v.modelId}`); if (full) model = Object.assign(model, { name: full.name || model.name, nsfw: !!full.nsfw, nsfwLevel: full.nsfwLevel, tags: full.tags || [] }); } catch (e) { dlog(`model ${v.modelId}: ${e.message || e}`); }
        }
        await describeAs(r, kind, v, model);
    }
    // The version's file with this checksum when it's only an extra in the download (not its primary file, and not its
    // only one), else null.
    function extraOf(v, sha) {
        const fs = (v && v.files) || [], s = String(sha || '').toUpperCase();
        const f = s && fs.find(x => x.hashes && String(x.hashes.SHA256 || '').toUpperCase() === s);
        return f && !f.primary && fs.length > 1 ? f : null;
    }
    // Civitai's version v (of model) written beside the file as its info; the row then FOUND, with its folder.
    async function describeAs(r, kind, v, model) {
        const m = r.m;
        const words = (v.trainedWords || []).filter(Boolean).join(', ');
        const imgs = (v.images || []).filter(i => i.url && i.type !== 'video');
        const prev = (imgs.find(i => (Number(i.nsfwLevel) || 1) < 4) || imgs[0] || {}).url || null;
        const type = kind === 'lora' ? typeFromTags(model.tags).type : null;
        const info = model._hf ? { 'activation text': words, 'sd version': v.baseModel || '', baseModel: v.baseModel || '', hfRepo: model.id, hfFile: v.files[0].path, modelPageURL: pageOf(model), modelTags: model.tags, sha256: m.sha256 }
            : { 'activation text': words, 'sd version': v.baseModel || '', baseModel: v.baseModel || '', modelId: model.id, modelVersionId: v.id,
                modelPageURL: `${pageOf(model)}?modelVersionId=${v.id}`, modelTags: model.tags, sha256: m.sha256 };
        const w = await bridge('describe', { kind, path: m.path, info, api_info: model._hf ? (model._raw || null) : v, preview_url: prev ? img(prev, 450) : null });
        const wrote = (w && w.wrote) || [];
        r.state = 'found';
        r.what = `${model._hf ? model.id : model.name || 'Civitai'} · ${v.name || ''} · ${wrote.length ? ['info', wrote.some(x => /\.preview\./.test(x)) ? 'preview' : '', words ? 'trigger words' : ''].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1') + ' added' : 'info already there'}`;
        r.type = type;
        const want = folderFor(kind, v.baseModel, type);
        r.to = want && want.toLowerCase() !== dirOf(m.path).toLowerCase() ? want : null;
        if (type != null && typeof loraConfigs !== 'undefined') {
            const name = m.path.split('/').pop().replace(/\.[^.]+$/, '');
            loraConfigs[name] = Object.assign({ weight: 1.0, trigger: '' }, loraConfigs[name] || {}, { type });
            try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {}
        }
    }
    async function findPc() {
        if (pc.busy) return;
        const kind = pc.kind, todo = pc.rows.filter(r => r.state === 'wait' || r.state === 'error'), kinds = new Set();
        if (!todo.length) return;
        pc.busy = true;
        paintPc();
        for (const r of todo) {
            if (pc.kind !== kind) break;
            r.state = 'looking';
            paintPc();
            try { await lookUp(r, kOf(r.m)); if (r.state === 'found') kinds.add(kOf(r.m)); } catch (e) { r.state = 'error'; r.error = (e && e.message) || String(e); dlog(`look up ${r.m.path}: ${r.error}`); }
            paintPc();
            await sleep(250);
        }
        pc.busy = false; pc.done = true;
        paintPc();
        const n = pc.rows.filter(r => r.state === 'found').length;
        toast(n ? `Found ${n} on Civitai` : 'None of them are on Civitai');
        if (n) refreshLists([...kinds], true).catch(() => {});
    }
    // LINK: a file Civitai can't find by its checksum (unzipped, renamed, edited) given a model page by hand: Civitai's, or a
    // Hugging Face repo (its file picked).
    const lk = { r: null, model: null, v: null, n: 0, t: 0, same: null };
    // The version / file with the same file name as the one on the PC (else the link's own, else the first).
    function sameName(m) {
        const mine = String(lk.r && lk.r.m && lk.r.m.path || '').split('/').pop().toLowerCase();
        return (m.modelVersions || []).find(x => { const f = fileOf(x); return f && String(f.name || f.path || '').split('/').pop().toLowerCase() === mine; }) || null;
    }
    function openLink(r) {
        if (!r) return;
        Object.assign(lk, { r, model: null, v: null, same: null });
        $('civLinkFile').textContent = winPath(kOf(r.m), r.m.path);
        document.body.appendChild($('civLinkModal'));
        $('civLinkUrl').value = '';
        paintLink('');
        show('civLinkModal');
        setTimeout(() => $('civLinkUrl').focus(), 60);
    }
    function paintLink(note) {
        const m = lk.model;
        $('civLinkVerWrap').classList.toggle('hidden', !m);
        $('civLinkVerH').textContent = m && m._hf ? 'File' : 'Version';
        $('civLinkVers').innerHTML = m ? (m.modelVersions || []).map(x => { const f = fileOf(x); return `<button type="button" class="civ-chip${x === lk.v ? ' on' : ''}" data-v="${esc(x.id)}">${esc(x.name)}${f && !m._hf ? ` · ${esc(f.name)}` : ''}</button>`; }).join('') : '';
        $('civLinkVers').querySelectorAll('[data-v]').forEach(b => { b.onclick = () => { lk.v = m.modelVersions.find(x => String(x.id) === b.dataset.v); paintLink(''); }; });
        // The picked one in the middle of the list (only the list scrolls, not the window).
        const lv = $('civLinkVers'), on = lv.querySelector('.civ-chip.on');
        if (on && m && !note) requestAnimationFrame(() => { lv.scrollTop = Math.max(0, on.offsetTop - lv.offsetTop - (lv.clientHeight - on.offsetHeight) / 2); });
        $('civLinkNote').textContent = note || (m ? `${lk.same && lk.v === lk.same ? 'Picked: the same name as your file. ' : ''}${m.name}${m.creator && m.creator.username ? ` by ${m.creator.username}` : ''}. Its info, preview and trigger words are written beside the file. ${m._hf ? "Hugging Face" : "Civitai"} can't confirm it's the same file.` : "Paste the model's page: Civitai (civitai.com or civitai.red) or Hugging Face.");
        $('civLinkGo').disabled = !lk.v;
    }
    function linkInput() {
        clearTimeout(lk.t);
        lk.t = setTimeout(async () => {
            const u = $('civLinkUrl').value.trim(), id = (u.match(/civitai\.[a-z]+\/models\/(\d+)/i) || [])[1], ver = Number((u.match(/modelVersionId=(\d+)/i) || [])[1]);
            const hf = (u.match(/huggingface\.co\/([\w.-]+\/[\w.-]+)/i) || [])[1];
            lk.model = null; lk.v = null;
            if (hf && !/^(api|datasets|spaces|docs|models)\//i.test(hf)) {
                const n = ++lk.n;
                paintLink('Looking it up...');
                try {
                    const m = await hfDetail(hf.replace(/\.git$/, ''), null, kOf(lk.r.m));
                    if (n !== lk.n) return;
                    if (!m || !(m.modelVersions || []).length) { paintLink(m ? `No ${KINDS[kOf(lk.r.m)].one} file in that repo.` : 'Hugging Face has no model at that link.'); return; }
                    const file = (u.match(/\/(?:blob|resolve)\/[^/]+\/(.+)$/) || [])[1];
                    lk.same = sameName(m);
                    lk.model = m; lk.v = (file && m.modelVersions.find(x => x.files[0].path === decodeURIComponent(file))) || lk.same || m.modelVersions[0];
                    paintLink('');
                } catch (e) { if (n === lk.n) paintLink(`Couldn't look it up: ${e.message || e}`); }
                return;
            }
            if (!id) { paintLink(u ? "That isn't a Civitai or Hugging Face model link." : ''); return; }
            const n = ++lk.n;
            paintLink('Looking it up...');
            try {
                const m = await civJson(`https://${/civitai\.red/i.test(u) ? 'civitai.red' : 'civitai.com'}/api/v1/models/${id}`);
                if (n !== lk.n) return;
                if (!m) { paintLink('Civitai has no model at that link.'); return; }
                lk.same = sameName(m);
                lk.model = m; lk.v = (m.modelVersions || []).find(x => x.id === ver) || lk.same || (m.modelVersions || [])[0] || null;
                paintLink('');
            } catch (e) { if (n === lk.n) paintLink(`Couldn't look it up: ${e.message || e}`); }
        }, 450);
    }
    async function linkGo() {
        const r = lk.r, m = lk.model, v = lk.v;
        if (!r || !m || !v) return;
        $('civLinkGo').disabled = true;
        let step = 'write its info';
        try {
            const k = kOf(r.m);
            if (r.relink) { step = 'take off the old link'; await bridge('unlink', { kind: k, path: r.m.path }); step = 'write its info'; }
            await describeAs(r, k, v, m._hf ? m : { id: m.id, name: m.name, nsfw: !!m.nsfw, nsfwLevel: m.nsfwLevel, tags: m.tags || [] });
            r.linked = true;
            if (isIgnored(r.m, k)) setIgnored(r.m, k, false);
            hide('civLinkModal');
            if (r.after) r.after(); else paintPc();
            toast(`Linked to ${m.name}`);
            refreshLists([k], true).catch(() => {});
        } catch (e) {
            dlog(`link ${r.m.path} (${kOf(r.m)}) to ${m.id} / ${v.id}: couldn't ${step}: ${e.message || e}`);
            paintLink(`Couldn't ${step}: ${e.message || e}`); $('civLinkGo').disabled = false;
        }
    }
    function leavePc() { pc.rows.forEach(r => { r.to = null; }); paintPc(); }
    async function movePc() {
        const todo = pc.rows.filter(r => r.state === 'found' && r.to != null && !r.moved), kinds = new Set();
        let moved = 0;
        for (const r of todo) {
            try { r.moved = (await bridge('move', { kind: kOf(r.m), path: r.m.path, folder: r.to })).path; moved++; kinds.add(kOf(r.m)); }
            catch (e) { r.state = 'error'; r.error = `Not moved: ${e.message}`; }
        }
        paintPc();
        if (moved) { toast(`Moved ${moved} to ${moved === 1 ? 'its folder' : 'their folders'}`); refreshLists([...kinds], true).catch(() => {}); }
    }

    // ---- FILE ON THE PC (LoRA and Checkpoint settings): where it is, where it's from, an update; MOVE / RENAME / DELETE ----
    // The bridge's list per kind, kept a minute (when: emptied after a download, a move, a rename or a delete).
    const files = { list: {}, folders: {}, when: {} };
    async function filesOf(kind, force) {
        if (!force && files.when[kind] && Date.now() - files.when[kind] < 60000) return files.list[kind];
        const epoch = scanEpoch;
        const d = await scanKind(kind);
        if (epoch !== scanEpoch || !ForgeAuth.ready()) throw new Error('Pairing changed.');
        files.list[kind] = d.models || []; files.folders[kind] = d.folders || []; files.when[kind] = Date.now();
        return files.list[kind];
    }
    // A LoRA by Forge's absolute path (the longest of the bridge's paths it ends with); a checkpoint by its title without
    // the [hash], which is its path in the checkpoint folder.
    function fileFor(kind, key) {
        const L = files.list[kind] || [], k = String(key || '').replace(/\\/g, '/').toLowerCase(), noExt = p => p.replace(/\.[^./]+$/, '');
        if (kind === 'checkpoint') return L.find(m => m.path.toLowerCase() === k) || null;
        let best = null;
        L.forEach(m => { const p = m.path.toLowerCase(); if ((k === p || k === noExt(p) || k.endsWith('/' + p) || k.endsWith('/' + noExt(p))) && (!best || p.length > best.path.length)) best = m; });
        return best;
    }
    const civModels = new Map();
    async function civModelById(id) {
        const c = civModels.get(id);
        if (c && Date.now() - c.at < 600000) return c.m;
        const m = await civJson(`https://civitai.com/api/v1/models/${id}`);
        civModels.set(id, { at: Date.now(), m });
        return m;
    }
    // This file's update: as updatesOf (same base model and kind, NOT AN UPDATE), unless that one is on the PC too.
    function fileUpdate(m, f, kind) {
        const vs = (m && m.modelVersions) || [], info = f.info || {};
        const i = vs.findIndex(v => Number(v.id) === Number(info.modelVersionId) || (f.sha256 && shaOf(v) === String(f.sha256).toUpperCase()));
        if (i < 0) return null;
        const u = newerOf(vs, i);
        const mine = new Set((files.list[kind] || []).map(x => Number(x.info && x.info.modelVersionId)).filter(Boolean)), shas = new Set((files.list[kind] || []).map(x => x.sha256).filter(Boolean));
        return u && !mine.has(Number(u.id)) && !shas.has(shaOf(u)) ? { v: u, mine: vs[i] } : null;
    }
    const fsec = { n: 0, kind: null, key: '', name: '', f: null, src: null, up: null, err: '', box: null };
    // In LoRA / Checkpoint settings, or (box) ON THE PC's file window.
    const fileBox = kind => $(fsec.box || (kind === 'lora' ? 'cfgLoraFile' : 'ckptCfgFile'));
    const fileOpen = () => { try { return localStorage.getItem('bojro_vis_file_pc') !== 'closed'; } catch (e) { return true; } };
    // kind 'lora' (key: Forge's path, name: its name) or 'checkpoint' (key: its title without the [hash]). Hidden without
    // Resolver Bridge, or when the bridge doesn't list the file.
    async function fileSection(kind, key, name, boxId) {
        fsec.box = boxId || null;
        const box = fileBox(kind);
        if (!box) return;
        const n = ++fsec.n;
        Object.assign(fsec, { kind, key, name: name || '', f: null, src: null, up: null, err: '', reveal: 0, extra: null });
        box.classList.add('hidden'); box.innerHTML = '';
        try { await filesOf(kind); } catch (e) { dlog(`file section: ${e.message}`); return; }
        if (n !== fsec.n) return;
        const f = fileFor(kind, key);
        if (!f) return;
        fsec.f = f;
        paintFile();
        const info = f.info || {};
        try {
            if (Number(info.modelId)) {
                const m = await civModelById(Number(info.modelId));
                if (n !== fsec.n) return;
                if (m) fsec.src = { m, v: (m.modelVersions || []).find(v => Number(v.id) === Number(info.modelVersionId)) || null };
                else fsec.err = 'gone';
                // Linked to a version whose own file this isn't.
                if (m && fsec.src.v && f.sha256 && extraOf(fsec.src.v, f.sha256)) fsec.extra = { name: m.name };
                fsec.up = m ? fileUpdate(m, f, kind) : null;
            } else if (info.hfRepo) {
                const m = await hfDetail(info.hfRepo, null, kind);
                if (n !== fsec.n) return;
                const v = m && m.modelVersions.find(x => x.id === `${info.hfRepo}::${info.hfFile}`);
                fsec.src = m ? { m, v } : null;
                fsec.up = v && shaOf(v) && f.sha256 && shaOf(v) !== String(f.sha256).toUpperCase() && !notUpd(v.id, shaOf(v)) ? { v, mine: { name: 'your copy', id: v.id } } : null;
            }
        } catch (e) { dlog(`file section source: ${e.message || e}`); }
        if (n === fsec.n) paintFile();
    }
    function paintFile() {
        const box = fileBox(fsec.kind), f = fsec.f;
        if (!box || !f) return;
        const info = f.info || {}, s = fsec.src, open = fileOpen();
        const link = (t, u) => `<a href="#" data-u="${esc(u)}">${esc(t)}</a>`;
        const src = f.readOnly ? 'Linked checkpoint · Read only. Manage the original file on the PC.' : Number(info.modelId)
            ? `Civitai${s ? `: ${link(`${s.m.name}${s.v ? ` · ${s.v.name}` : ''}`, s.v ? `${pageOf(s.m)}?modelVersionId=${s.v.id}` : pageOf(s.m))}` : fsec.err === 'gone' ? ' (no longer there)' : `: ${link('model page', `https://civitai.com/models/${Number(info.modelId)}`)}`}`
            : info.hfRepo ? `Hugging Face: ${link(info.hfRepo, `${HF}/${info.hfRepo}`)}`
            : builtIn(f, fsec.kind) ? (builtIn(f, fsec.kind) === 'adetailer' && window.adetailerKind && adetailerKind() === 'ultimate' ? 'Comes with ADetailer Ultimate' : BUILT_BY[builtIn(f, fsec.kind)][1])
            : shown() ? 'No Civitai info<span class="civ-hint"> yet. ON THE PC can find it.</span>' : 'No Civitai info';
        const own = builtIn(f, fsec.kind), u = shown() ? fsec.up : null, win = !!fsec.box, used = win && !own ? usedText(fsec.kind, f) : '';
        // A card: the file's name, its folder under it, then size · where it's from.
        const wp = winPath(fsec.kind, f.path), cut = wp.lastIndexOf('\\');
        const wrong = fsec.extra && !own ? `<div class="civ-fsec-upd civ-fsec-wrong"><div><b>Probably the wrong page</b><span>Civitai has this file only as an extra in ${esc(fsec.extra.name)}'s download.</span></div>
                <div class="row civ-file-btns"><button type="button" class="btn-small" onclick="CivitaiTab.changeLink()"><i data-lucide="link" width="15" height="15"></i>CHANGE LINK</button><button type="button" class="btn-small" onclick="CivitaiTab.removeLink()"><i data-lucide="unlink" width="15" height="15"></i>REMOVE LINK</button></div></div>` : '';
        const pathSrc = `<div class="civ-fcard"><div class="civ-fcard-name">${esc(wp.slice(cut + 1))}</div><div class="civ-fcard-dir">${wp.slice(0, cut + 1).split('\\').map(esc).join('\\<wbr>')}</div>
                <div class="civ-fcard-meta">${f.readOnly ? '' : bytes(f.size) + ' · '}${src}</div></div>`;
        box.innerHTML = `${win ? '' : `<button type="button" class="civ-fsec-h${open ? ' open' : ''}" onclick="CivitaiTab.fileFold()"><span>FILE ON THE PC</span><i data-lucide="chevron-down" width="16" height="16"></i></button>`}
            <div class="civ-fsec-b${open || win ? '' : ' hidden'}">
                ${win ? `<div class="civ-fw-top">${f.preview ? `<img ${authSrc(esc(bridgeUrl(`preview?kind=${fsec.kind}&path=${encodeURIComponent(f.path)}&w=200`)))} alt="" onerror="this.remove()">` : ''}<div style="flex: 1; min-width: 0;">${pathSrc}</div></div>${wrong}` : pathSrc + wrong}
                ${u ? `<div class="civ-fsec-upd"><div><b>Update available</b><span>${esc(u.mine.name === 'your copy' ? 'Changed on Hugging Face since you downloaded it' : `"${u.v.name}" · you have "${u.mine.name}"`)}</span></div><button type="button" class="btn-small btn-save" onclick="CivitaiTab.fileUpdateGo()">UPDATE</button></div>` : ''}
                ${win && (fsec.kind === 'lora' || fsec.kind === 'checkpoint') ? `<div class="row" style="margin-top: 10px;"><button type="button" class="btn-small civ-fw-set" onclick="CivitaiTab.fileSettings()"><i data-lucide="settings-2" width="15" height="15"></i>${fsec.kind === 'lora' ? 'LORA SETTINGS' : 'CHECKPOINT SETTINGS'}</button></div>` : ''}
                ${used ? `<div class="civ-fsec-src" style="margin-top: 10px;">${esc(used)}</div>` : ''}
                ${f.readOnly ? '' : own ? `<div class="civ-fsec-src" style="margin-top: 10px;">${BUILT_BY[own][2]} downloaded this itself. It isn't on Civitai or Hugging Face.</div>` : `<div class="civ-file-grid"><button type="button" class="btn-small" onclick="CivitaiTab.openMove()"><i data-lucide="folder-input" width="15" height="15"></i>MOVE</button><button type="button" class="btn-small" onclick="CivitaiTab.openRename()"><i data-lucide="pencil" width="15" height="15"></i>RENAME</button><button type="button" class="btn-small" onclick="CivitaiTab.fileArchive()"><i data-lucide="archive" width="15" height="15"></i>ARCHIVE</button><button type="button" class="btn-small civ-del" onclick="CivitaiTab.fileDelete()"><i data-lucide="trash-2" width="15" height="15"></i>DELETE</button></div>`}
            </div>`;
        box.querySelectorAll('a[data-u]').forEach(a => { a.onclick = e => { e.preventDefault(); if (!modelLink(a.dataset.u) && window.openExternalLink) openExternalLink(a.dataset.u); }; });
        box.classList.remove('hidden');
        if (window.lucide) lucide.createIcons();
        if (!fsec.box && fsec.reveal > Date.now()) revealFile(box);
    }
    // Opened: the window scrolls to its bottom so all of it shows (again for a moment, as its source and update arrive).
    function fileFold() {
        const opening = !fileOpen();
        try { localStorage.setItem('bojro_vis_file_pc', opening ? 'open' : 'closed'); } catch (e) {}
        fsec.reveal = opening ? Date.now() + 3000 : 0;
        paintFile();
    }
    function revealFile(box) {
        const c = box && box.closest('.modal-content');
        if (c) requestAnimationFrame(() => c.scrollTo({ top: c.scrollHeight, behavior: 'instant' }));
    }
    // CHANGE LINK: the Link window for this file; its old link is taken off before the new one is written.
    function changeLink() {
        const f = fsec.f;
        if (!f) return;
        const args = [fsec.kind, fsec.key, fsec.name, fsec.box];
        openLink({ m: Object.assign({ _k: fsec.kind }, f), relink: true, after: () => { files.when[args[0]] = 0; fileSection(...args); } });
    }
    // REMOVE LINK: its info, preview and trigger words from that page taken off (Resolver Bridge 1.5.1); the file stays.
    async function removeLink() {
        const f = fsec.f, kind = fsec.kind, args = [fsec.kind, fsec.key, fsec.name, fsec.box];
        if (!f || !fsec.extra) return;
        const yes = await window.appConfirm(`Remove the link to ${fsec.extra.name}? Its info, preview and trigger words are taken off. The file stays.`, { title: 'Remove Link', okText: 'REMOVE', cancelText: 'CANCEL' });
        if (!yes) return;
        try { await bridge('unlink', { kind, path: f.path }); }
        catch (e) { toast(/not found|404/i.test(e.message) ? 'REMOVE LINK needs Resolver Bridge 1.5.1 on the PC.' : `Couldn't remove it: ${e.message}`, true); return; }
        toast('Link removed');
        files.when[kind] = 0; have.at = 0;
        refreshLists([kind], true).catch(() => {});
        fileSection(...args);
    }
    const closeSettings = kind => { if (fsec.box) { hide('civFileModal'); return; } if (kind === 'lora') { if (typeof closeConfigModal === 'function') closeConfigModal(); } else if (typeof closeCheckpointConfig === 'function') closeCheckpointConfig(); };
    // UPDATE: the settings window closes and the Civitai tab opens the model's window on the update.
    async function fileUpdateGo() {
        const u = fsec.up, s = fsec.src, kind = fsec.kind;
        if (!u || !s) return;
        closeSettings(kind);
        if (typeof switchTab === 'function') switchTab('civ');
        const src = s.m._hf ? 'hf' : 'civitai';
        if (st.src !== src || (st.kind !== kind && st.kind !== ALL)) { st.src = src; if (st.kind !== ALL) st.kind = kind; save(); paintBar(); search(); }
        setPane('browse');
        await loadInstalled(true);
        openModel(s.m);
        if (cur.m === s.m && !s.m._hf) { cur.v = u.v; paintModel(); }
    }

    // What follows a file's new name or folder in the app. A LoRA's data is by its name (a move keeps it); a checkpoint's by
    // its title, its path in the checkpoint folder (a move changes it too).
    const sepOf = key => (String(key).includes('/') ? '/' : '\\');
    const ckptKeyOf = (oldKey, rel) => rel.split('/').join(sepOf(oldKey));
    async function moveLoraData(a, b) {
        if (a === b) return;
        const LM = window.LoraManager, has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);
        if (typeof loraConfigs !== 'undefined' && has(loraConfigs, a)) { loraConfigs[b] = loraConfigs[a]; delete loraConfigs[a]; try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {} }
        if (LM) {
            [['userRenames', 'bojroLoraUserRenames'], ['loraLinkDisabled', 'bojroLoraLinkDisabled']].forEach(([p, k]) => { const o = LM[p]; if (has(o, a)) { o[b] = o[a]; delete o[a]; try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} } });
            if (has(LM.nameCache, a)) { delete LM.nameCache[a]; if (LM.saveNameCache) LM.saveNameCache(); }
            if (has(LM.metaCache, a)) { delete LM.metaCache[a]; if (LM.thumbnailMemCache) delete LM.thumbnailMemCache[a]; if (LM.saveMetaCache) LM.saveMetaCache(); }
        }
        const favKeys = [];
        for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('bojroLoraFavs')) favKeys.push(k); }
        favKeys.forEach(k => { const l = store(k); if (Array.isArray(l) && l.includes(a)) store(k, l.map(n => (n === a ? b : n))); });
        if (LM && LM.loadLoraFavorites) LM.loadLoraFavorites();
        if (window.LoraVariants && LoraVariants.renameFor) await LoraVariants.renameFor(a, b);
        if (window.LoraGroups && LoraGroups.renameFor) LoraGroups.renameFor(a, b);
    }
    function moveCkptData(a, b) {
        if (a === b || typeof readModulePairs !== 'function') return;
        const pairs = readModulePairs();
        if (pairs[a]) { pairs[b] = pairs[a]; delete pairs[a]; saveModulePairsToStorage(pairs); }
        const lb = 'bojro_low_bits_model_', la = lb + a.toLowerCase().trim(), v = localStorage.getItem(la);
        if (v !== null) { localStorage.setItem(lb + b.toLowerCase().trim(), v); localStorage.removeItem(la); }
        if (typeof loraConfigs !== 'undefined') {
            let ch = false;
            Object.keys(loraConfigs).forEach(n => { if (loraConfigs[n] && loraConfigs[n].overrideCheckpoint === a) { loraConfigs[n].overrideCheckpoint = b; ch = true; } });
            if (ch) try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {}
        }
        const LM = window.LoraManager, t = 'ckpt_' + a;
        if (LM && LM.metaCache && t in LM.metaCache) { delete LM.metaCache[t]; if (LM.thumbnailMemCache) delete LM.thumbnailMemCache[t]; if (LM.saveMetaCache) LM.saveMetaCache(); }
    }
    // ---- An update under a new file name: the version it replaces lends it its app data ----
    // A checkpoint's key (its title without the [hash]) for a path in the checkpoint folder, with Forge's separator.
    function ckptKeyForRel(rel) {
        const norm = s => String(s).replace(/\\/g, '/').toLowerCase(), all = window.allCheckpointModels || [];
        const t = all.find(d => norm(checkpointConfigKey(d.title)) === norm(rel));
        if (t) return checkpointConfigKey(t.title);
        const any = all.find(d => /[\\/]/.test(d.title));
        return rel.split('/').join(any && any.title.includes('/') ? '/' : '\\');
    }
    // Copied when the download finishes (both files on the PC): settings, ADetailer link, favorite, variants, group; not
    // a custom name or a chosen thumbnail. Its own Type (the download sheet's) stays. Trigger words: yours when you changed
    // the old one's, else the new version's.
    async function copyLoraData(a, b, theirs, oldWords) {
        if (a === b) return;
        const LM = window.LoraManager, has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k), norm = t => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (typeof loraConfigs !== 'undefined' && has(loraConfigs, a)) {
            const src = loraConfigs[a], cur = loraConfigs[b] || {}, mine = !!src.userEdited && norm(src.trigger) !== norm(oldWords);
            loraConfigs[b] = Object.assign(JSON.parse(JSON.stringify(src)), { trigger: mine ? src.trigger : theirs }, has(cur, 'type') ? { type: cur.type } : {});
            try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {}
        }
        if (LM && has(LM.loraLinkDisabled, a) && !has(LM.loraLinkDisabled, b)) { LM.loraLinkDisabled[b] = LM.loraLinkDisabled[a]; try { localStorage.setItem('bojroLoraLinkDisabled', JSON.stringify(LM.loraLinkDisabled)); } catch (e) {} }
        const favKeys = [];
        for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('bojroLoraFavs')) favKeys.push(k); }
        favKeys.forEach(k => { const l = store(k); if (Array.isArray(l) && l.includes(a) && !l.includes(b)) store(k, l.concat(b)); });
        if (LM && LM.loadLoraFavorites) LM.loadLoraFavorites();
        if (window.LoraVariants && LoraVariants.copyFor) await LoraVariants.copyFor(a, b);
        if (window.LoraGroups && LoraGroups.addBeside) LoraGroups.addBeside(a, b);
    }
    async function carryOver(rp, now, theirs) {
        if (rp.kind === 'lora') {
            let oldWords = '';
            try { const f = ((await filesOf('lora', true)) || []).find(x => x.path === rp.path); oldWords = (f && f.info && f.info['activation text']) || ''; } catch (e) {}
            await copyLoraData(stemOf(rp.path), stemOf(now), theirs, oldWords);
        } else if (rp.kind === 'checkpoint' && typeof readModulePairs === 'function') {
            const a = ckptKeyForRel(rp.path), b = ckptKeyForRel(now), pairs = readModulePairs();
            if (pairs[a] && !pairs[b]) { pairs[b] = JSON.parse(JSON.stringify(pairs[a])); saveModulePairsToStorage(pairs); }
            const lb = 'bojro_low_bits_model_', v = localStorage.getItem(lb + a.toLowerCase().trim());
            if (v !== null && localStorage.getItem(lb + b.toLowerCase().trim()) === null) localStorage.setItem(lb + b.toLowerCase().trim(), v);
        } else return;
        const all = replaced();
        Object.keys(all).forEach(id => { if (all[id].path === rp.path && all[id].now === now) all[id].carried = true; });
        store(REPLACED, all);
    }
    // BIN: the old file gone, the new one takes its place: custom name and thumbnail move over, the old one's data goes,
    // and (switch on) styles, presets and wildcards naming the old one name the new one.
    async function finishReplace(rp, doRefs) {
        if (!rp.now) return '';
        if (rp.kind === 'lora') {
            const a = stemOf(rp.path), b = stemOf(rp.now), LM = window.LoraManager, has = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k);
            if (a === b) return '';
            if (!rp.carried) await copyLoraData(a, b, (loraConfigs[b] || {}).trigger || '', '');
            if (LM && has(LM.userRenames, a)) { if (!has(LM.userRenames, b)) LM.userRenames[b] = LM.userRenames[a]; delete LM.userRenames[a]; try { localStorage.setItem('bojroLoraUserRenames', JSON.stringify(LM.userRenames)); } catch (e) {} }
            if (window.LoraVariants && LoraVariants.parentThumbLoaded) {
                const t = await LoraVariants.parentThumbLoaded(a);
                if (t && !(await LoraVariants.parentThumbLoaded(b))) await LoraVariants.setParentThumb(b, t);
            }
            const gone = n => n === a;
            if (typeof loraConfigs !== 'undefined' && has(loraConfigs, a)) { delete loraConfigs[a]; try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {} }
            if (LM && has(LM.loraLinkDisabled, a)) { delete LM.loraLinkDisabled[a]; try { localStorage.setItem('bojroLoraLinkDisabled', JSON.stringify(LM.loraLinkDisabled)); } catch (e) {} }
            if (LM && has(LM.nameCache, a)) { delete LM.nameCache[a]; if (LM.saveNameCache) LM.saveNameCache(); }
            const favKeys = [];
            for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('bojroLoraFavs')) favKeys.push(k); }
            favKeys.forEach(k => { const l = store(k); if (Array.isArray(l) && l.includes(a)) store(k, l.filter(n => n !== a)); });
            if (LM && LM.loadLoraFavorites) LM.loadLoraFavorites();
            if (window.LoraVariants) LoraVariants.clearFor(gone);
            if (window.LoraGroups) LoraGroups.clearFor(gone);
            return doRefs ? refText(refs('lora', a, b, true)) : '';
        }
        if (rp.kind === 'checkpoint') {
            const a = ckptKeyForRel(rp.path), b = ckptKeyForRel(rp.now);
            moveCkptData(a, b);
            const note = doRefs ? refText(refs('checkpoint', a, b, true)) : '';
            await refreshLists(['checkpoint']);
            keepCkptSelected(a, b);
            return note;
        }
        return '';
    }

    // After Forge's list is read again: each tab that had it selected keeps it (by its new title).
    function keepCkptSelected(a, b) {
        const all = window.allCheckpointModels || [], t = all.find(d => checkpointConfigKey(d.title) === b);
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('bojroModel_')) keys.push(k); }
        let ch = false;
        keys.forEach(k => { const s = localStorage.getItem(k); if (s && checkpointConfigKey(s) === a) { localStorage.setItem(k, t ? t.title : b); ch = true; } });
        if (ch && t && typeof populateCheckpointSelects === 'function') populateCheckpointSelects(all);
        if (typeof renderCheckpointManagerList === 'function' && !$('checkpointManagerModal')?.classList.contains('hidden')) renderCheckpointManagerList();
    }
    // The other kinds: the app keeps them by name in its saved choices (ADetailer passes and chip names, Checkpoint
    // settings' VAE / text encoder, ControlNet units, Hi-Res upscaler, presets...): a name as Forge gives it, the file name
    // (ADetailer, VAE, text encoder) or without its extension (upscaler, ControlNet), maybe with " [hash]" after it. Only
    // the form that kind uses (a short name without its extension could match an unrelated setting).
    const NAMED = ['adetailer', 'vae', 'text_encoder', 'controlnet', 'upscaler'];
    function nameSwap(kind, a, b) {
        const ea = a.split('/').pop(), eb = b.split('/').pop(), sa = ea.replace(/\.[^.]+$/, ''), sb = eb.replace(/\.[^.]+$/, '');
        const forms = kind === 'upscaler' || kind === 'controlnet' ? [[ea, eb], [sa, sb]] : [[ea, eb]];
        return t => {
            for (const [x, y] of forms) {
                if (t === x) return y;
                if (t.startsWith(x + ' [') && /\]$/.test(t)) return y + t.slice(x.length);
            }
            return t;
        };
    }
    // localStorage values that are the name (or JSON holding it): [key, new value] when b is given, else just the keys.
    function namedKeys(fn) {
        const out = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k || !/^(bojro|resolver_)/.test(k) || /^(bojroWildcards|bojroLoraVariants|bojroGal|bojroDataUsage|bojroQueueState)/.test(k)) continue;
            const v = localStorage.getItem(k);
            if (v == null || v.length > 2000000) continue;
            const t = fn(v);
            if (t !== v) { out.push([k, t]); continue; }
            if (!/^[[{]/.test(v)) continue;
            try { const [y, c] = swapIn(JSON.parse(v), fn); if (c) out.push([k, JSON.stringify(y)]); } catch (e) {}
        }
        return out;
    }
    function usedText(kind, f) {
        if (!NAMED.includes(kind)) return '';
        const n = namedKeys(nameSwap(kind, f.path, '\u0000')).length;
        return n ? `Used in ${n} place${n === 1 ? '' : 's'} in the app. ${n === 1 ? 'It follows' : 'They follow'} a rename or move.` : '';
    }
    function moveNamed(kind, a, b) {
        const fn = nameSwap(kind, a, b), keys = namedKeys(fn);
        keys.forEach(([k, v]) => { try { localStorage.setItem(k, v); } catch (e) {} });
        // What's on screen now (a list reload keeps what's chosen when its new name is there).
        document.querySelectorAll('select').forEach(sel => { const nv = fn(sel.value); if (nv !== sel.value) { if (![...sel.options].some(o => o.value === nv)) sel.appendChild(new Option(nv, nv)); sel.value = nv; } });
        return keys.length;
    }
    // Styles, img2img presets and wildcards that name it: <lora:name...> for a LoRA, the title for a checkpoint (presets),
    // the word for an embedding.
    const reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    function refSwap(kind, a, b) {
        if (kind === 'lora') { const re = new RegExp(`(<lora:)${reEsc(a)}(?=[:>])`, 'gi'); return t => t.replace(re, `$1${b}`); }
        if (kind === 'embedding') { const re = new RegExp(`(^|[\\s,(\\[{:|])(embedding:)?${reEsc(a)}(?=$|[\\s,)\\]}:|])`, 'gi'); return t => t.replace(re, `$1$2${b}`); }
        return t => (checkpointConfigKey(t) === a ? b + t.slice(checkpointConfigKey(t).length) : t);
    }
    function swapIn(o, fn) {
        if (typeof o === 'string') { const t = fn(o); return [t, t !== o]; }
        if (Array.isArray(o)) { let ch = false; const r = o.map(x => { const [y, c] = swapIn(x, fn); ch = ch || c; return y; }); return [r, ch]; }
        if (o && typeof o === 'object') { let ch = false; const r = {}; Object.keys(o).forEach(k => { const [y, c] = swapIn(o[k], fn); r[k] = y; ch = ch || c; }); return [r, ch]; }
        return [o, false];
    }
    function refs(kind, a, b, apply) {
        const fn = refSwap(kind, a, b === undefined ? '\u0000' : b), out = { styles: 0, presets: 0, wildcards: 0 }, SM = window.StyleManager;
        const words = kind === 'lora' || kind === 'embedding';
        if (words && SM && Array.isArray(SM.styles)) SM.styles.forEach(s => {
            const [p, c1] = swapIn(s.prompt || '', fn), [q, c2] = swapIn(s.negative_prompt || '', fn), [r, c3] = swapIn(s.fc || null, fn);
            if (!(c1 || c2 || c3)) return;
            out.styles++;
            if (apply) { if (c1) s.prompt = p; if (c2) s.negative_prompt = q; if (c3) s.fc = r; }
        });
        if (typeof loadImg2imgPresets === 'function') {
            const ps = loadImg2imgPresets() || {};
            Object.keys(ps).forEach(k => { const [y, c] = swapIn(ps[k], fn); if (c) { out.presets++; ps[k] = y; } });
            if (apply && out.presets) saveImg2imgPresetsToStorage(ps);
        }
        if (words && window.Wildcards && Wildcards._lib) {
            const list = Wildcards._lib.read() || [];
            list.forEach(w => { const [y, c] = swapIn(w.lines, fn); if (c) { out.wildcards++; w.lines = y; } });
            if (apply && out.wildcards && Wildcards._lib.write(list) === false) out.wildcards = 0;
        }
        if (apply && out.styles && SM) { Promise.resolve(SM.writeToDisk && SM.writeToDisk()).catch(() => {}); if (SM.render) try { SM.render(); } catch (e) {} }
        return out;
    }
    const refText = o => { const p = [o.styles && `${o.styles} style${o.styles === 1 ? '' : 's'}`, o.presets && `${o.presets} preset${o.presets === 1 ? '' : 's'}`, o.wildcards && `${o.wildcards} wildcard${o.wildcards === 1 ? '' : 's'}`].filter(Boolean); return p.length > 1 ? `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}` : p[0] || ''; };
    const refRow = (kind, a, id) => {
        const o = refs(kind, a), t = refText(o);
        return t ? `<div class="row civ-fsec-ref"><div><label for="${id}" class="opt-name">Update ${t} that use${o.styles + o.presets + o.wildcards === 1 ? 's' : ''} it</label><small>${esc(kind === 'lora' ? `<lora:${a}> becomes the new name` : kind === 'embedding' ? `${a} becomes the new name` : 'They\'ll use the new name')}</small></div><input type="checkbox" id="${id}" class="bojro-switch" checked></div>` : '';
    };
    // A move or a rename done: the app's data follows, then Forge's lists and the open settings window.
    async function afterChange(kind, oldKey, oldName, rel, doRefs) {
        files.when = {};
        if (fsec.box && $('civFileTitle')) $('civFileTitle').textContent = stemOf(rel); $('civFileTitle').classList.remove('full');
        let note = '';
        if (kind === 'lora') {
            const nb = rel.split('/').pop().replace(/\.[^.]+$/, '');
            await moveLoraData(oldName, nb);
            if (doRefs && nb !== oldName) note = refText(refs('lora', oldName, nb, true));
            const p = String(window.currentConfigLoraPath || ''), at = p.toLowerCase().lastIndexOf('/' + fsec.f.path.toLowerCase());
            if (window.currentConfigLoraName === oldName) {
                window.currentConfigLoraName = nb;
                window.currentConfigLoraPath = at >= 0 ? p.slice(0, at + 1) + rel : rel;
                const t = $('cfgLoraTitle');
                if (t && window.LoraManager) t.innerText = LoraManager.getDisplayName({ name: nb });
            }
            fileSection('lora', fsec.box ? rel : window.currentConfigLoraPath || rel, nb, fsec.box);
            await refreshLists(['lora'], true);
        } else if (kind !== 'checkpoint') {
            if (kind === 'adetailer') adFileGone(fsec.f.path, rel);
            const n = NAMED.includes(kind) ? moveNamed(kind, fsec.f.path, rel) : 0;
            if (kind === 'embedding' && doRefs) note = refText(refs('embedding', stemOf(fsec.f.path), stemOf(rel), true));
            else if (n) note = `${n} saved choice${n === 1 ? '' : 's'}`;
            fileSection(kind, rel, stemOf(rel), fsec.box);
            await refreshLists([kind], true);
        } else {
            const nk = ckptKeyOf(oldKey, rel);
            moveCkptData(oldKey, nk);
            if (doRefs) note = refText(refs('checkpoint', oldKey, nk, true));
            if (typeof window.checkpointConfigRetitle === 'function') window.checkpointConfigRetitle(oldKey, nk);
            fileSection('checkpoint', fsec.box ? rel : nk, '', fsec.box);
            await refreshLists(['checkpoint'], true);
            keepCkptSelected(oldKey, nk);
        }
        return note;
    }

    // MOVE: its folder now, the folder its base model and Type give, the others beside it, or any folder (or a new one).
    const mv = { sel: '', all: false };
    const cleanDir = s => String(s || '').split(/[\\/]+/).map(safe).filter(Boolean).join('/');
    function openMove() {
        const f = fsec.f;
        if (!f) return;
        mv.sel = dirOf(f.path); mv.all = false; mv.typed = '';
        $('civMvTitle').textContent = `Move ${f.path.split('/').pop().replace(/\.[^.]+$/, '')}`; $('civMvTitle').classList.remove('full');
        $('civMvNote').textContent = fsec.kind === 'lora' ? 'Its info, preview and settings go with it.' : fsec.kind === 'checkpoint' ? 'Its info and preview go with it, and the app keeps its settings.' : 'Its info and preview go with it.';
        $('civMvRefs').innerHTML = fsec.kind === 'checkpoint' ? refRow('checkpoint', ckptKeyForRel(f.path), 'civMvRefSw') : '';
        paintMove();
        document.body.appendChild($('civMvModal'));
        show('civMvModal');
    }
    function moveOpts() {
        const f = fsec.f, kind = fsec.kind, now = dirOf(f.path), info = f.info || {}, base = info.baseModel || '';
        const out = [{ d: now, sub: 'Its folder now' }];
        if (base) {
            const type = kind === 'lora' && typeof loraConfigs !== 'undefined' && loraConfigs[fsec.name] ? loraConfigs[fsec.name].type : undefined;
            const d = folderFor(kind, base, type), tl = (TYPES.find(t => t[0] === (type || '')) || [])[1];
            if (d && d !== now) out.push({ d, sub: kind === 'lora' && type ? `Type: ${tl} (from its settings)` : `Base model: ${base}` });
        }
        const top = now.split('/')[0], shownD = new Set(out.map(o => o.d)), all = (files.folders[kind] || []).filter(d => !shownD.has(d));
        all.filter(d => now && d.split('/')[0] === top && d.includes('/')).slice(0, 6).forEach(d => { out.push({ d, sub: '' }); shownD.add(d); });
        return { out, rest: [''].concat(all).filter(d => !shownD.has(d)) };
    }
    function paintMove() {
        const kind = fsec.kind, { out, rest } = moveOpts(), row = (d, sub) => `<button type="button" class="civ-mv-opt${!mv.typed && d === mv.sel ? ' on' : ''}" data-d="${esc(d)}"><i data-lucide="folder" width="16" height="16"></i><div>${winDir(kind, d).split('\\').map(esc).join('\\<wbr>')}${sub ? `<small>${esc(sub)}</small>` : ''}</div></button>`;
        $('civMvList').innerHTML = out.map(o => row(o.d, o.sub)).join('')
            + (mv.all ? rest.map(d => row(d, '')).join('') + `<div class="civ-sec">New folder</div><input type="text" id="civMvNew" placeholder="e.g. Pony\\Clothing" value="${esc(mv.typed)}" spellcheck="false" autocomplete="off" oninput="CivitaiTab.moveTyped(this.value)">`
                : `<button type="button" class="civ-mv-opt" data-more="1"><i data-lucide="folder-search" width="16" height="16"></i><div>Other folder...<small>Every folder under ${esc(KINDS[kind].root)}, or a new one</small></div></button>`);
        $('civMvList').querySelectorAll('[data-d]').forEach(b => { b.onclick = () => { mv.sel = b.dataset.d; mv.typed = ''; paintMove(); }; });
        const more = $('civMvList').querySelector('[data-more]');
        if (more) more.onclick = () => { mv.all = true; paintMove(); };
        paintMoveGo();
        if (window.lucide) lucide.createIcons();
    }
    function moveTyped(v) { mv.typed = cleanDir(v); $('civMvList').querySelectorAll('.civ-mv-opt.on').forEach(b => b.classList.remove('on')); if (!mv.typed) paintMove(); else paintMoveGo(); }
    function paintMoveGo() { const to = mv.typed || mv.sel; $('civMvGo').disabled = !fsec.f || to === dirOf(fsec.f.path); }
    async function moveGo() {
        const f = fsec.f, kind = fsec.kind, to = mv.typed || mv.sel, refsOn = !!($('civMvRefSw') && $('civMvRefSw').checked);
        if (!f || to === dirOf(f.path)) return;
        $('civMvGo').disabled = true;
        try {
            const rel = (await bridge('move', { kind, path: f.path, folder: to })).path;
            ignoreMoved(kind, f.path, rel);
            have.at = 0;
            hide('civMvModal');
            const note = await afterChange(kind, kind === 'checkpoint' ? ckptKeyForRel(f.path) : fsec.key, fsec.name || stemOf(f.path), rel, refsOn);
            if (fsec.box && run.pane === 'pc' && !pc.busy) loadPc();
            toast(`Moved to ${winDir(kind, dirOf(rel))}${note ? `. ${note} updated` : ''}`, !!note);
        } catch (e) { toast(`Couldn't move it: ${e.message}`, true); paintMoveGo(); }
    }

    // RENAME: the file and the files beside it (the extension stays).
    function openRename() {
        const f = fsec.f;
        if (!f) return;
        const file = f.path.split('/').pop(), ext = (file.match(/\.[^.]+$/) || [''])[0], stem = file.slice(0, file.length - ext.length);
        $('civRnName').value = stem;
        $('civRnExt').textContent = ext;
        $('civRnErr').textContent = '';
        $('civRnNote').textContent = fsec.kind === 'lora' ? 'Its info and preview are renamed too, and the app keeps its settings, thumbnail, group and favorite.' : fsec.kind === 'checkpoint' ? 'Its info and preview are renamed too, and the app keeps its settings.' : NAMED.includes(fsec.kind) ? 'Its info and preview are renamed too, and what the app has chosen it for follows.' : 'Its info and preview are renamed too.';
        $('civRnRefs').innerHTML = refRow(fsec.kind, fsec.kind === 'lora' || fsec.kind === 'embedding' ? stemOf(f.path) : fsec.kind === 'checkpoint' ? ckptKeyForRel(f.path) : '', 'civRnRefSw');
        renameInput();
        document.body.appendChild($('civRnModal'));
        show('civRnModal');
    }
    function renameInput() {
        const f = fsec.f, v = $('civRnName').value.trim(), ext = $('civRnExt').textContent, stem = f ? f.path.split('/').pop().slice(0, -ext.length || undefined) : '';
        const bad = /[<>:"/\\|?*\x00-\x1f]/.test(v);
        $('civRnErr').textContent = bad ? 'A name can\'t have < > : " / \\ | ? or *.' : '';
        $('civRnGo').disabled = !f || !v || bad || v === stem || /\.$/.test(v);
    }
    async function renameGo() {
        const f = fsec.f, kind = fsec.kind, refsOn = !!($('civRnRefSw') && $('civRnRefSw').checked);
        let v = $('civRnName').value.trim();
        const ext = $('civRnExt').textContent;
        if (!f || !v) return;
        if (ext && v.toLowerCase().endsWith(ext.toLowerCase())) v = v.slice(0, -ext.length);
        $('civRnGo').disabled = true;
        try {
            const rel = (await bridge('rename', { kind, path: f.path, name: v })).path;
            ignoreMoved(kind, f.path, rel);
            have.at = 0;
            hide('civRnModal');
            const note = await afterChange(kind, kind === 'checkpoint' ? ckptKeyForRel(f.path) : fsec.key, fsec.name || stemOf(f.path), rel, refsOn);
            if (fsec.box && run.pane === 'pc' && !pc.busy) loadPc();
            toast(`Renamed to ${rel.split('/').pop()}${note ? `. ${note} updated` : ''}`, !!note);
        } catch (e) { $('civRnErr').textContent = /already there/i.test(e.message) ? 'There\'s already a file with that name.' : `Couldn't rename it: ${e.message}`; renameInput(); }
    }

    // DELETE: to the PC's Recycle Bin, or for good with Delete permanently on; the app keeps its data until
    // Config > System Settings > CLEAN UP MODEL DATA.
    async function fileDelete() {
        const f = fsec.f, kind = fsec.kind;
        if (!f) return;
        const file = f.path.split('/').pop(), grp = kind === 'lora' && groupsOf([f.path]).length ? ' It leaves its group.' : '';
        const yes = await window.appConfirm(permOn() ? `${file} is deleted for good, with its info and preview. This can't be undone.${grp}`
            : `${file} goes to the PC's Recycle Bin, with its info and preview. Its settings in the app are kept until you use CLEAN UP MODEL DATA in Config > System Settings.${grp}`,
            { title: `Delete ${kind === 'lora' ? 'LoRA' : kind === 'checkpoint' ? 'Checkpoint' : KIND_NAME[kind] || 'Model'}?`, okText: 'DELETE', danger: true });
        if (!yes) return;
        try {
            const perm = await delFile(kind, f.path);
            if (kind === 'lora') await leaveGroups([f.path]);
            files.when = {};
            closeSettings(kind);
            toast(goneText(file, perm));
            await refreshLists([kind], true);
            if (run.pane === 'pc' && !pc.busy) loadPc();
        } catch (e) { gone(e); }
    }

    // ---- ARCHIVE: a LoRA's file off the PC, its data in the app and the way to download it again kept ----
    // bojroLoraArchive { LoRA name: { name, alias, fpath (Forge's path, for its model type), folder, filename, size,
    // sha256, info (its .json: Civitai / Hugging Face ids, trigger words, base model), url, title, at } }.
    const ARCH = 'bojroLoraArchive';
    const archive = () => store(ARCH) || {};
    function urlOf(info) {
        if (Number(info.modelVersionId)) return `https://civitai.com/api/download/models/${Number(info.modelVersionId)}`;
        if (info.hfRepo && info.hfFile) return hfUrl(info.hfRepo, info.hfFile);
        return '';
    }
    async function fileArchive() {
        const f = fsec.f;
        if (!f) return;
        if (fsec.kind !== 'lora') return archiveOther(f, fsec.kind);
        const name = fsec.box ? stemOf(f.path) : (fsec.name || stemOf(f.path)), info = f.info || {}, url = urlOf(info);
        const file = f.path.split('/').pop();
        const where = permOn() ? 'The file is deleted from the PC for good.' : "The file goes to the PC's Recycle Bin.";
        const yes = await window.appConfirm(url ? `Archive ${name}? ${where} Its settings stay, and REDOWNLOAD gets it back.`
            : `Archive ${name}? ${where} Its settings stay, but it has no download link, so it can't be downloaded again.`,
            { title: 'Archive LoRA', okText: 'ARCHIVE', danger: !url });
        if (!yes) return;
        const L = window.LoraManager, lora = L && (L.allLoras || []).find(l => l.name === name);
        const s = fsec.src;
        const rec = { name, alias: lora ? lora.alias : name, fpath: lora ? lora.path : f.path, folder: f.path.split('/').slice(0, -1).join('/'), filename: file,
            size: f.size || 0, sha256: f.sha256 || '', info, url, title: s && s.m ? `${s.m.name}${s.v ? ` · ${s.v.name}` : ''}` : name, at: Date.now(),
            thumb: await smallThumb(L && L.thumbFor ? L.thumbFor(name) : null) };
        try {
            const perm = await delFile('lora', f.path);
            const all = archive(); all[name] = rec; store(ARCH, all);
            // Its data stays: an entry marked as the user's survives REFRESH.
            if (typeof loraConfigs !== 'undefined') {
                loraConfigs[name] = Object.assign({ weight: 1, trigger: info['activation text'] || '' }, loraConfigs[name] || {}, { userEdited: true });
                try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {}
            }
            files.when = {};
            closeSettings('lora');
            toast(`${bare(name)} archived${perm ? '' : ' (file in the Recycle Bin)'}`);
            dlog(`archived ${name}: ${f.path}${url ? '' : ' (no download link)'}`);
            await refreshLists(['lora'], true);
            if (run.pane === 'pc' && !pc.busy) loadPc();
        } catch (e) { gone(e); }
    }
    // Any other kind: bojroModelArchive { "kind|path": { kind, name, folder, filename, size, sha256, info, url, title, at,
    // thumb, dl } }; a file of the same path back on the PC is no longer archived (pruneArch).
    async function archiveOther(f, kind) {
        const name = stemOf(f.path), info = f.info || {}, url = urlOf(info), what = KIND_NAME[kind] || 'Model';
        const where = permOn() ? 'The file is deleted from the PC for good.' : "The file goes to the PC's Recycle Bin.";
        const yes = await window.appConfirm(url ? `Archive ${name}? ${where} Its settings stay, and the download button gets it back.`
            : `Archive ${name}? ${where} Its settings stay, but it has no download link, so it can't be downloaded again.`,
            { title: `Archive ${what}`, okText: 'ARCHIVE', danger: !url });
        if (!yes) return;
        let thumb = null;
        if (f.preview) {
            try {
                const r = await fetch(bridgeUrl(`preview?kind=${kind}&path=${encodeURIComponent(f.path)}&w=120`), { headers: headers() });
                if (r.ok) { const u = URL.createObjectURL(await r.blob()); thumb = await smallThumb(u); URL.revokeObjectURL(u); }
            } catch (e) {}
        }
        const s = fsec.src;
        const rec = { kind, name, folder: dirOf(f.path), filename: f.path.split('/').pop(), size: f.size || 0, sha256: f.sha256 || '', info, url,
            title: s && s.m ? `${s.m.name}${s.v ? ` · ${s.v.name}` : ''}` : name, at: Date.now(), thumb };
        try {
            const perm = await delFile(kind, f.path);
            const all = marchive(); all[`${kind}|${f.path}`] = rec; store(MARCH, all);
            files.when = {};
            closeSettings(kind);
            toast(`${bare(name)} archived${perm ? '' : ' (file in the Recycle Bin)'}`);
            dlog(`archived ${kind} ${name}: ${f.path}${url ? '' : ' (no download link)'}`);
            await refreshLists([kind], true);
            if (run.pane === 'pc' && !pc.busy) loadPc();
            repaintArch();
        } catch (e) { gone(e); }
    }
    const MARCH = 'bojroModelArchive';
    const marchive = () => store(MARCH) || {};
    // The bin on an archived model: asks, then its archive record and its data in the app go (settings, thumbnail,
    // download link); its file is already off the PC.
    async function removeArchived(key, kind) {
        const isL = !kind || kind === 'lora', skey = isL ? ARCH : MARCH, all = store(skey) || {}, rec = all[key];
        if (!rec) return;
        const name = isL ? rec.alias || rec.name : rec.name;
        const yes = await window.appConfirm(`${name} is no longer on the PC. Its settings, thumbnail and download link go from the app too. This can't be undone.`,
            { title: `Remove ${name}?`, okText: 'REMOVE', danger: true });
        if (!yes) return;
        delete all[key]; store(skey, all);
        try {
            if (isL && window.__loraCleanup) window.__loraCleanup.clearData([rec.name, rec.alias].filter(Boolean).map(n => String(n).toLowerCase()));
            if (kind === 'checkpoint' && window.__ckptCleanup) {
                const stem = String(rec.filename || '').replace(/\.[^.]+$/, '').toLowerCase();
                const mine = window.__ckptCleanup.findStale(new Set([...window.__ckptCleanup.collectCustomData().keys()].filter(k => !(stem && String(k).toLowerCase().includes(stem)))));
                window.__ckptCleanup.clearData(mine);
            }
        } catch (e) { dlog(`remove ${name}: ${e.message || e}`); }
        dlog(`removed archived ${isL ? 'lora' : kind} ${name}`);
        toast(`${bare(name)} removed`);
        repaintArch();
    }
    const archPath = r => `${r.folder ? `${r.folder}/` : ''}${r.filename}`;
    // Archived ones of a kind (all kinds: none given), not back on the PC: { kind, key, name, rec }.
    function archived(kind) {
        const on = (k, r) => !(have.paths[k] && have.paths[k].has(archPath(r)));
        const l = (!kind || kind === 'lora' ? Object.values(archive()).filter(r => r && r.name && on('lora', r)).map(r => ({ kind: 'lora', key: r.name, name: r.alias || r.name, rec: r })) : [])
            .concat(Object.entries(marchive()).filter(([, r]) => r && (!kind || r.kind === kind) && on(r.kind, r)).map(([k, r]) => ({ kind: r.kind, key: k, name: r.name, rec: r })));
        return l.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }
    const allArchived = () => archived(null);
    // Back on the PC (downloaded again, or put back by hand): no longer archived. LoRAs: the LoRA list's own pruning.
    function pruneArch() {
        const all = marchive(), back = Object.keys(all).filter(k => all[k] && have.paths[all[k].kind] && have.paths[all[k].kind].has(archPath(all[k])));
        if (!back.length) return;
        back.forEach(k => delete all[k]);
        store(MARCH, all);
        dlog(`no longer archived (on the PC again): ${back.join(', ')}`);
        repaintArch();
    }
    // The LoRA list redrawn where it was (a redraw starts it at the top): archiving, REDOWNLOAD and its end.
    async function keepLoraScroll(fn) {
        const l = $('loraVerticalList'), top = l ? l.scrollTop : 0;
        await fn();
        if (!l) return;
        l.scrollTop = top;
        requestAnimationFrame(() => { l.scrollTop = top; });
    }
    // Everything showing archived ones: the LoRA list, the Checkpoint Manager, ON THE PC's Archived.
    // ---- Deleted on the PC (not through the app): offered to archive, keep or clear ----
    // bojroPcSeen { "kind|path": { kind, path, size, sha256, info (ids and trigger words only) } }: the LoRAs and
    // checkpoints the last full listing had. Asked about once per session.
    const SEEN_PC = 'bojroPcSeen', GONE_KINDS = ['lora', 'checkpoint'];
    const goneAsked = new Set(), goneWarned = new Set();
    let goneOpen = false, goneLater = null;
    const seenHost = () => (typeof HOST === 'string' ? HOST.replace(/\/+$/, '') : '');
    function seenRead() {
        const raw = store(SEEN_PC), h = seenHost();
        if (!raw || typeof raw !== 'object' || !h) return null;
        if (raw._byHost && raw.hosts && typeof raw.hosts === 'object') return raw.hosts[h] || null;
        return localStorage.getItem('bojroBridgeHost') === h ? raw : null;
    }
    function seenWrite(map) {
        const h = seenHost();
        if (!h) return;
        const raw = store(SEEN_PC);
        const hosts = raw && raw._byHost && raw.hosts && typeof raw.hosts === 'object' ? { ...raw.hosts } : {};
        hosts[h] = map;
        store(SEEN_PC, { _byHost: true, hosts });
    }
    function seenDrop(kind, path) { const s = seenRead(); if (s && s[`${kind}|${path}`]) { delete s[`${kind}|${path}`]; seenWrite(s); } }
    const slimInfo = i => { const o = {}; ['modelId', 'modelVersionId', 'hfRepo', 'hfFile', 'baseModel', 'activation text'].forEach(k => { if (i && i[k] != null && i[k] !== '') o[k] = i[k]; }); return o; };
    function goneCheck(all) {
        const old = seenRead(), now = {};
        all.forEach(([k, d]) => { if (GONE_KINDS.includes(k)) (d.models || []).forEach(m => { now[`${k}|${m.path}`] = { kind: k, path: m.path, size: m.size || 0, sha256: m.sha256 || '', info: slimInfo(m.info) }; }); });
        if (!old) { seenWrite(now); return; }
        const arch = archive(), march = marchive(), byKind = {};
        const shas = new Set(Object.values(now).map(r => String(r.sha256 || '').toUpperCase()).filter(Boolean));
        const nameSize = new Set(Object.values(now).map(r => `${r.path.split('/').pop()}|${r.size}`));
        const missing = Object.entries(old).filter(([key, r]) => !now[key] && r && GONE_KINDS.includes(r.kind)
            // Moved or renamed: the same file is elsewhere.
            && !(r.sha256 && shas.has(String(r.sha256).toUpperCase())) && !nameSize.has(`${r.path.split('/').pop()}|${r.size}`)
            // Archived in the app.
            && !(r.kind === 'lora' ? arch[stemOf(r.path)] : march[key]));
        Object.values(old).forEach(r => { if (r && r.kind) byKind[r.kind] = (byKind[r.kind] || 0) + 1; });
        // Many of a kind gone at once: a drive or folder away, not deleted. Said once; the list isn't changed.
        const tooMany = new Set(GONE_KINDS.filter(k => { const n = missing.filter(([, r]) => r.kind === k).length; return n >= 3 && n > (byKind[k] || 0) / 3; }));
        tooMany.forEach(k => { if (!goneWarned.has(k)) { goneWarned.add(k); toast(`${missing.filter(([, r]) => r.kind === k).length} ${k === 'lora' ? 'LoRAs' : 'checkpoints'} aren't on the PC any more. Check its models folder.`, true); } });
        // What's listed now replaces the old, but the missing ones stay until answered (and a too-many kind stays as it was).
        const next = {};
        Object.entries(old).forEach(([key, r]) => { if (r && tooMany.has(r.kind)) next[key] = r; });
        Object.entries(now).forEach(([key, r]) => { if (!tooMany.has(r.kind)) next[key] = r; });
        missing.forEach(([key, r]) => { if (!tooMany.has(r.kind)) next[key] = r; });
        seenWrite(next);
        const ask = missing.filter(([key, r]) => !tooMany.has(r.kind) && !goneAsked.has(key));
        if (ask.length) offerGone(ask);
    }
    const busyNow = () => { const b = document.getElementById('genBtn'); return !!(b && (b.disabled || b.classList.contains('gen-pending'))) || document.body.classList.contains('lp-fs-open'); };
    async function offerGone(list, startHost = seenHost()) {
        if (goneOpen || !startHost || seenHost() !== startHost) return;
        // Not while a job runs or another window is up: once things are quiet.
        if (busyNow() || !document.getElementById('appConfirmModal')?.classList.contains('hidden')) { clearTimeout(goneLater); goneLater = setTimeout(() => offerGone(list.filter(([k]) => !goneAsked.has(k)), startHost), 20000); return; }
        list.forEach(([k]) => goneAsked.add(k));
        goneOpen = true;
        const L = window.LoraManager, choice = new Map(), box = document.createElement('div');
        box.className = 'gone-list';
        list.forEach(([key, r]) => {
            const name = stemOf(r.path), url = urlOf(r.info || {}), isL = r.kind === 'lora';
            const cfg = isL && typeof loraConfigs !== 'undefined' ? loraConfigs[name] : null;
            const grp = isL && window.LoraGroups && LoraGroups.list ? (LoraGroups.list() || []).filter(g => (g.members || []).includes(name)).length : 0;
            const bits = [isL ? 'LoRA' : 'Checkpoint'];
            if (cfg && cfg.userEdited) bits.push('your settings');
            if (grp) bits.push(grp === 1 ? 'in a group' : `in ${grp} groups`);
            bits.push(url ? 'download link known' : 'no download link');
            const opts = (url ? ['archive'] : []).concat(['keep', 'clear']);
            choice.set(key, 'clear');
            const row = document.createElement('div');
            row.className = 'gone-row';
            row.innerHTML = `<div class="gone-txt"><b></b><small></small></div><div class="gone-seg">${opts.map(o => `<button type="button" data-o="${o}">${o.toUpperCase()}</button>`).join('')}</div>`;
            row.querySelector('b').textContent = name.replace(/_/g, ' ');
            row.querySelector('small').textContent = bits.join(' · ');
            const paint = () => row.querySelectorAll('.gone-seg button').forEach(b => b.classList.toggle('on', b.dataset.o === choice.get(key)));
            row.querySelectorAll('.gone-seg button').forEach(b => { b.onclick = () => { choice.set(key, b.dataset.o); paint(); }; });
            paint();
            box.appendChild(row);
        });
        const note = document.createElement('p');
        note.className = 'gone-note';
        note.textContent = 'ARCHIVE: under ARCHIVED with its settings, downloaded again by its button. KEEP: nothing changes, not asked again. CLEAR: its settings and groups go.';
        // The list (four whole rows, the app's scroll bar beside it), then the key under it, not scrolling with it.
        const outer = document.createElement('div'), wrap = document.createElement('div');
        wrap.className = 'scroll-indicator-wrap gone-wrap';
        box.classList.add('has-scroll-indicator');
        wrap.innerHTML = '<div class="scroll-indicator"><div class="scroll-indicator-thumb"></div></div>';
        wrap.prepend(box);
        outer.append(wrap, note);
        setTimeout(() => {
            const rows = box.querySelectorAll('.gone-row');
            if (rows.length > 4) box.style.maxHeight = `${Math.round(rows[4].getBoundingClientRect().top - rows[0].getBoundingClientRect().top - 6)}px`;
            if (typeof window.attachScrollIndicator === 'function') window.attachScrollIndicator(box);
        }, 60);
        const n = list.length;
        const yes = await window.appConfirm(`${n === 1 ? "A model Forge listed before isn't" : `${n} models Forge listed before aren't`} on the PC now (deleted or moved outside the app). Choose what happens to what the app keeps for ${n === 1 ? 'it' : 'each'}.`,
            { title: 'No longer on the PC', okText: 'DONE', cancelText: 'LATER', extra: outer, stay: true });
        goneOpen = false;
        if (!yes || seenHost() !== startHost) { list.forEach(([k]) => goneAsked.add(k)); return; }
        const seen = seenRead() || {};
        for (const [key, r] of list) {
            const c = choice.get(key), name = stemOf(r.path), isL = r.kind === 'lora';
            delete seen[key];
            try {
                if (c === 'archive') {
                    const info = r.info || {}, url = urlOf(info), file = r.path.split('/').pop(), rec = { name, folder: dirOf(r.path), filename: file, size: r.size || 0, sha256: r.sha256 || '', info, url, title: name, at: Date.now() };
                    if (isL) {
                        const lora = L && (L.allLoras || []).find(l => l.name === name);
                        Object.assign(rec, { alias: lora ? lora.alias : name, fpath: lora ? lora.path : r.path, thumb: await smallThumb(L && L.thumbFor ? L.thumbFor(name) : null) });
                        const a = archive(); a[name] = rec; store(ARCH, a);
                        if (typeof loraConfigs !== 'undefined') {
                            loraConfigs[name] = Object.assign({ weight: 1, trigger: info['activation text'] || '' }, loraConfigs[name] || {}, { userEdited: true });
                            try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) {}
                        }
                    } else { rec.kind = r.kind; rec.thumb = null; const a = marchive(); a[key] = rec; store(MARCH, a); }
                    dlog(`archived (gone from the PC) ${r.kind} ${name}${url ? '' : ' (no download link)'}`);
                } else if (c === 'clear') {
                    if (isL) {
                        if (window.__loraCleanup) window.__loraCleanup.clearData([name.toLowerCase()]);
                        if (window.LoraGroups && LoraGroups.clearFor) LoraGroups.clearFor(n2 => n2 === name);
                    } else if (window.__ckptCleanup) {
                        const stem = name.toLowerCase(), C = window.__ckptCleanup;
                        C.clearData(C.findStale(new Set([...C.collectCustomData().keys()].filter(k => !String(k).toLowerCase().includes(stem)))));
                    }
                    dlog(`cleared (gone from the PC) ${r.kind} ${name}`);
                }
            } catch (e) { dlog(`gone ${name}: ${e.message || e}`); }
        }
        seenWrite(seen);
        const done = [...choice.values()];
        const a = done.filter(x => x === 'archive').length, cl = done.filter(x => x === 'clear').length;
        if (a || cl) toast([a ? `${a} archived` : '', cl ? `${cl} cleared` : ''].filter(Boolean).join(', '));
        if (a) repaintArch();
    }
    function repaintArch() {
        const open = id => { const m = $(id); return !!m && !m.classList.contains('hidden'); };
        if (open('loraModal') && window.LoraManager && LoraManager.filterAndRender) keepLoraScroll(() => LoraManager.filterAndRender(LoraManager.currentFolder));
        if (open('checkpointManagerModal') && typeof window.renderCheckpointManagerList === 'function') window.renderCheckpointManagerList();
        if (pc.arch && run.pane === 'pc') paintArch();
        if (pc.ign && run.pane === 'pc') paintIgn();
    }
    // ON THE PC > Archived: rows as the LoRA list's archived ones (ARCHIVED, or DOWNLOADING n% >; the download button).
    // TYPE > Ignored: each ignored file with UN-IGNORE and LINK (no FIND: these are the ones left out of it).
    function paintIgn() {
        const b = $('civPcBody'), side = $('civPcSide');
        if (side) side.innerHTML = '';
        if (!b) return;
        const list = ignList().sort((x, y) => winPath(kOf(x.m), x.m.path).localeCompare(winPath(kOf(y.m), y.m.path), undefined, { sensitivity: 'base' }));
        if (!list.length) { b.innerHTML = '<div class="empty-note">Nothing ignored.</div>'; return; }
        b.innerHTML = `<div class="civ-meta civ-pc-count"><span>${list.length} ignored<span class="civ-hint"> · no NO INFO notice for these</span></span></div>` + list.map((r, i) => {
            const m = r.m, k = kOf(m);
            return `<div class="civ-dl"><div class="row" style="justify-content: space-between; align-items: center; gap: 8px;"><b>${esc(m.path.split('/').pop())}</b><span class="civ-st civ-st-cancelled">IGNORED</span></div>
                <div class="civ-meta"><span>${esc(winDir(k, dirOf(m.path)))}</span></div>
                <div class="row civ-file-btns" style="margin-top: 8px;"><button type="button" class="btn-small" data-unign="${i}"><i data-lucide="eye" width="14" height="14"></i>UN-IGNORE</button><button type="button" class="btn-small civ-link-b" data-link="${i}"><i data-lucide="link" width="14" height="14"></i>LINK</button></div></div>`;
        }).join('');
        b.querySelectorAll('[data-unign]').forEach(x => { x.onclick = () => { const r = list[+x.dataset.unign]; setIgnored(r.m, kOf(r.m), false); paintIgn(); }; });
        b.querySelectorAll('[data-link]').forEach(x => { x.onclick = () => { const r = list[+x.dataset.link]; openLink({ m: r.m, after: () => { if (pc.ign) paintIgn(); } }); }; });
        if (window.lucide) lucide.createIcons();
    }
    function paintArch() {
        const b = $('civPcBody'), side = $('civPcSide');
        if (side) side.innerHTML = '';
        if (!b) return;
        const list = allArchived();
        if (!list.length) { b.innerHTML = '<div class="empty-note">Nothing archived.</div>'; return; }
        b.innerHTML = `<div class="civ-meta civ-pc-count"><span>${list.length} archived<span class="civ-hint"> · settings kept, files off the PC</span></span></div>` + list.map(a => {
            const r = a.rec, dl = downloading(r.dl);
            return `<div class="civ-arch" data-k="${esc(a.kind)}" data-n="${esc(a.key)}"><span class="civ-arch-th">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : ''}</span>
                <div class="civ-arch-t"><b>${esc(a.name)}</b><div class="civ-meta"><span>${esc(KIND_NAME[a.kind] || a.kind)}${r.size ? ` · ${bytes(r.size)}` : ''}</span></div><div class="civ-meta"><span>${esc(KINDS[a.kind] ? winDir(a.kind, r.folder || '') : r.folder || '')}</span></div>
                <div class="civ-arch-tag">${dl ? `<button type="button" class="lora-arch-tag lora-arch-going lora-arch-see">DOWNLOADING <span class="arch-pct" data-dl="${esc(r.dl)}">${dlPct(r.dl)}</span><i data-lucide="chevron-right" width="13" height="13"></i></button>` : '<span class="lora-arch-tag">ARCHIVED</span>'}</div></div>
                <div class="row civ-arch-btns"><button type="button" class="civ-arch-bin" aria-label="Remove it"${dl ? ' disabled' : ''}><i data-lucide="trash-2" width="18" height="18"></i></button><button type="button" class="civ-arch-dl"${dl || !r.url ? ' disabled' : ''} aria-label="Download it again"><i data-lucide="download" width="18" height="18"></i></button></div></div>`;
        }).join('');
        b.querySelectorAll('.civ-arch').forEach(row => {
            const k = row.dataset.k, n = row.dataset.n;
            row.onclick = () => toast(downloading((archived(k).find(a => a.key === n) || { rec: {} }).rec.dl) ? 'Downloading on the PC.' : 'Archived. The download button gets it back.');
            const see = row.querySelector('.lora-arch-see');
            if (see) see.onclick = e => { e.stopPropagation(); setPane('downloads'); };
            row.querySelector('.civ-arch-dl').onclick = e => { e.stopPropagation(); redownload(n, k); };
            row.querySelector('.civ-arch-bin').onclick = e => { e.stopPropagation(); removeArchived(n, k); };
        });
        if (window.lucide) lucide.createIcons();
    }
    // The list's thumbnail, small (120px JPEG), to show while archived; none when it can't be drawn.
    function smallThumb(src) {
        return new Promise(res => {
            if (!src || !/^(data|blob):/.test(src)) return res(null);
            const im = new Image();
            im.onload = () => {
                try {
                    const k = Math.min(1, 120 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
                    c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
                    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
                    res(c.toDataURL('image/jpeg', 0.8));
                } catch (e) { res(null); }
            };
            im.onerror = () => res(null);
            im.src = src;
        });
    }
    // A REDOWNLOAD job still going (its row says DOWNLOADING n%).
    const downloading = id => !!(id && pending.has(id));
    const dlPcts = new Map();
    const dlPct = id => (dlPcts.has(id) ? `${dlPcts.get(id)}%` : '');
    function toDownloads() {
        const open = id => { const m = document.getElementById(id); return !!m && !m.classList.contains('hidden'); };
        if (open('loraConfigModal') && typeof closeConfigModal === 'function') closeConfigModal();
        if (open('loraModal') && typeof closeLoraModal === 'function') closeLoraModal();
        if (open('checkpointManagerModal') && typeof closeCheckpointManager === 'function') closeCheckpointManager();
        showDownloads();
    }
    function showDownloads() {
        if (typeof switchTab === 'function') switchTab('civ');
        setPane('downloads');
    }
    // REDOWNLOAD: to the same folder under the same name, with its info and (Civitai) preview.
    async function redownload(name, kind) {
        const isL = !kind || kind === 'lora', skey = isL ? ARCH : MARCH;
        kind = isL ? 'lora' : kind;
        const rec = (store(skey) || {})[name];
        if (!rec) return;
        if (!rec.url) { toast('No download link was kept for it.', true); return; }
        const info = rec.info || {}, h = {};
        const key = window.WcImport && WcImport.civKey ? WcImport.civKey() : '', hf = hfToken();
        let url = rec.url, apiInfo = null, prev = null;
        if (Number(info.modelId)) {
            if (key) h['X-Civitai-Key'] = key;
            try {
                const m = await civModelById(Number(info.modelId)), v = m && (m.modelVersions || []).find(x => Number(x.id) === Number(info.modelVersionId));
                if (v) {
                    apiInfo = v;
                    const pic = (v.images || []).find(i => i.url && i.type !== 'video' && (Number(i.nsfwLevel) || 1) < 4) || (v.images || []).find(i => i.url && i.type !== 'video');
                    prev = pic ? img(pic.url, 450) : null;
                    if (adult(m)) url = url.replace(/^https:\/\/(www\.)?civitai\.com\//i, 'https://civitai.red/');
                }
            } catch (e) { dlog(`redownload ${name}: ${e.message || e}`); }
        } else if (hf) h['X-HF-Token'] = hf;
        try {
            const job = await bridge('download', { kind, folder: rec.folder, filename: rec.filename, name: rec.title, url, sha256: rec.sha256 || null, size: rec.size || null,
                preview_url: prev, info, api_info: apiInfo, passwords: [] }, Object.keys(h).length ? h : null);
            noteSha(job.id, rec.sha256);
            pending.set(job.id, { kind, type: null, name: stemOf(rec.filename), trig: '', page: '', replaces: null, at: Date.now() }); savePending();
            const all = store(skey) || {}; if (all[name]) { all[name].dl = job.id; store(skey, all); }
            dlPcts.set(job.id, 0);
            repaintArch();
            run.active++;
            paintDownloads();  // followed from now on, whichever tab is open: the row's %, the toast and the lists when done
            toast('Downloading on the PC');
            dlog(`redownload ${name}: ${url}`);
        } catch (e) { toast(`Couldn't start the download: ${e.message}`, true); }
    }

    // ---- pull to refresh: BROWSE (the PC and the search), ON THE PC, DOWNLOADS; only from the top of the list ----
    // BUSY_H: the ring (30px + its border), the gap and the line under it, nothing cut off at the top.
    const PULL = 64, BUSY_H = 62;
    const ptr = {
        on: false, armed: false, drag: false, busy: false, y0: 0, x0: 0, d: 0,
        el() {
            let e = $('civPtr');
            if (!e && $('civPaneSeg')) {
                $('civPaneSeg').insertAdjacentHTML('afterend', '<div id="civPtr" class="civ-ptr"><div class="civ-ptr-ring"><i data-lucide="arrow-down" width="16" height="16"></i><span class="civ-ptr-spin"></span></div><span class="civ-ptr-t">PULL TO REFRESH</span></div>');
                e = $('civPtr');
                if (window.lucide) lucide.createIcons();
            }
            return e;
        },
        top(t) {
            const sc = document.scrollingElement || document.documentElement;
            if (sc.scrollTop > 0) return false;
            for (let n = t; n && n.id !== 'view-civ'; n = n.parentElement) if (n.scrollTop > 0) return false;
            return true;
        },
        paint(h, text, mode) {
            const e = ptr.el();
            if (!e) return;
            e.style.height = `${h}px`;
            e.classList.toggle('ready', mode === 'ready');
            e.classList.toggle('busy', mode === 'busy');
            e.querySelector('.civ-ptr-t').textContent = text;
        },
        init() {
            const v = $('view-civ');
            if (ptr.on || !v) return;
            ptr.on = true;
            v.addEventListener('touchstart', e => {
                ptr.armed = !ptr.busy && e.touches.length === 1 && ptr.top(e.target);
                ptr.drag = false; ptr.d = 0;
                if (ptr.armed) { ptr.y0 = e.touches[0].clientY; ptr.x0 = e.touches[0].clientX; }
            }, { passive: true });
            v.addEventListener('touchmove', e => {
                if (!ptr.armed) return;
                const dy = e.touches[0].clientY - ptr.y0, dx = e.touches[0].clientX - ptr.x0;
                if (!ptr.drag) {
                    if (dy < -4 || Math.abs(dx) > 12 && Math.abs(dx) > dy) { ptr.armed = false; return; }
                    if (dy < 10) return;
                    ptr.drag = true;
                    ptr.el()?.classList.add('drag');
                }
                if (e.cancelable) e.preventDefault();
                ptr.d = Math.min(110, (dy - 10) * 0.55);
                ptr.paint(ptr.d, ptr.d >= PULL ? 'RELEASE TO REFRESH' : 'PULL TO REFRESH', ptr.d >= PULL ? 'ready' : '');
            }, { passive: false });
            const end = () => {
                if (!ptr.armed) return;
                ptr.armed = false;
                ptr.el()?.classList.remove('drag');
                if (ptr.drag && ptr.d >= PULL) ptr.run(); else ptr.paint(0, 'PULL TO REFRESH', '');
                ptr.drag = false;
            };
            v.addEventListener('touchend', end);
            v.addEventListener('touchcancel', end);
        },
        async run() {
            ptr.busy = true;
            const p = run.pane;
            ptr.paint(BUSY_H, p === 'browse' ? `CHECKING THE PC AND ${st.src === 'hf' ? 'HUGGING FACE' : 'CIVITAI'}...` : p === 'pc' ? 'CHECKING THE PC...' : 'CHECKING THE DOWNLOADS...', 'busy');
            const t0 = Date.now();
            try {
                if (p === 'browse') { have.at = 0; upd.at = 0; await search(); if (!st.updates) await countUpdates(); }
                else if (p === 'pc') { if (!pc.busy) await loadPc(); }
                else await paintDownloads();
            } catch (e) { dlog(`pull to refresh: ${e.message || e}`); }
            await sleep(Math.max(0, 500 - (Date.now() - t0)));
            ptr.paint(0, 'PULL TO REFRESH', '');
            ptr.busy = false;
        }
    };

    // ---- Config > Connection > Model folders ----
    function openFolders() {
        const f = folders();
        const bases = Object.keys(f.base);
        $('civFoldBase').innerHTML = bases.map(b => `<span>${esc(b)}</span><span>→</span><input type="text" data-b="${esc(b)}" value="${esc(f.base[b])}" maxlength="60">`).join('') + `<span>Anything else</span><span>→</span><input type="text" data-o="1" value="${esc(f.other)}" maxlength="60">`;
        $('civFoldType').innerHTML = TYPES.map(([k, l]) => `<span>${l}</span><span>→</span><input type="text" data-t="${k}" value="${esc(f.type[k])}" maxlength="60">`).join('');
        show('civFoldersModal');
    }
    function saveFolders() {
        const base = {}, type = {};
        let other = 'Other';
        $('civFoldBase').querySelectorAll('input').forEach(i => { const v = safe(i.value); if (i.dataset.o) other = v || 'Other'; else base[i.dataset.b] = v || BASE_DEFAULT[i.dataset.b] || 'Other'; });
        $('civFoldType').querySelectorAll('input').forEach(i => { type[i.dataset.t] = safe(i.value) || TYPE_DEFAULT[i.dataset.t]; });
        store(FOLDERS, { base, other, type });
        hide('civFoldersModal');
        toast('Model folders saved');
    }

    // ---- Config > Interface > Show browser (off by default); turning it on asks for Resolver Bridge unless it answers ----
    const SHOWN = 'bojroShowCivitai';
    const shown = () => { try { return localStorage.getItem(SHOWN) === 'true'; } catch (e) { return false; } };
    function paintShown() {
        const on = shown();
        $('dock-civ')?.classList.toggle('hidden', !on);
        const sw = $('cfgShowCivitaiSwitch');
        if (sw) sw.checked = on;
        $('cfgCivDelPermRow')?.classList.toggle('hidden', !on);
        const dp = $('cfgCivDelPermSwitch');
        if (dp) dp.checked = permOn();
        ['cfgCivSaveRow', 'cfgCivSaveHint'].forEach(id => $(id)?.classList.toggle('hidden', !on));
        const sa = $('cfgCivSaveAs');
        if (sa) { sa.value = saveAs(); if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText('cfgCivSaveAs'); }
    }
    async function toggleShown(sw) {
        if (!sw.checked) { try { localStorage.setItem(SHOWN, 'false'); } catch (e) {} paintShown(); return; }
        window.ForgeSys?.probe(true);
        try { localStorage.setItem(SHOWN, 'true'); } catch (e) {}
        paintShown();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintShown); else paintShown();

    // ---- One-off repair: LoRAs downloaded here by some earlier builds got an app entry with empty trigger
    // words, which stopped the app reading the words saved in their .json. Only entries the download made (weight 1, no
    // other settings) with empty words are filled, from the bridge's listing; done once the bridge has answered.
    const TRIGFIX = 'bojroTrigFix1';
    async function trigFix() {
        try { if (localStorage.getItem(TRIGFIX) || typeof loraConfigs === 'undefined') return; } catch (e) { return; }
        const ours = Object.keys(loraConfigs).filter(n => { const c = loraConfigs[n]; return c && !String(c.trigger || '').trim() && Number(c.weight) === 1 && Object.keys(c).every(k => ['weight', 'trigger', 'type', 'userEdited'].includes(k)); });
        let list;
        try { list = ours.length ? await filesOf('lora', true) : []; } catch (e) { return; }
        const words = new Map((list || []).map(f => [stemOf(f.path), String((f.info && f.info['activation text']) || '').trim()]));
        const fixed = ours.filter(n => words.get(n));
        fixed.forEach(n => { loraConfigs[n].trigger = words.get(n); });
        try { if (fixed.length) localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); localStorage.setItem(TRIGFIX, '1'); } catch (e) {}
        if (fixed.length) { dlog(`trigger words filled in for ${fixed.length} downloaded LoRAs: ${fixed.join(', ')}`); toast(`Trigger words filled in for ${fixed.length} LoRA${fixed.length === 1 ? '' : 's'} downloaded from the browser`, true); }
    }
    setTimeout(() => { if (shown()) trigFix(); }, 8000);

    // ---- the tab ----
    let started = false;
    // From Analyze (a LoRA / checkpoint not installed, browser on): BROWSE on Civitai with its TYPE, searched for its name
    // (no weight, underscores as spaces); with the image's hash for it, that exact model and version opened too.
    async function findFor(o) {
        o = o || {};
        if (typeof switchTab === 'function') switchTab('civ');
        setPane('browse');
        if (st.src !== 'civitai') st.src = 'civitai';
        if (BROWSE_KINDS.includes(o.kind)) st.kind = o.kind;
        save();
        const q = String(o.name || '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
        $('civQ').value = q; run.q = q;
        paintBar();
        $('civQClear').classList.toggle('hidden', !q);
        search().then(() => { if (!st.updates) countUpdates(); });
        const hash = String(o.hash || '').trim();
        if (!/^[0-9a-f]{8,64}$/i.test(hash)) return;
        try {
            const v = await civJson(`https://civitai.com/api/v1/model-versions/by-hash/${encodeURIComponent(hash)}`);
            if (!v || !v.modelId) { dlog(`Analyze: ${hash} not on Civitai, searched "${q}"`); return; }
            const m = await civJson(`https://civitai.com/api/v1/models/${v.modelId}`);
            if (!m || run.pane !== 'browse') return;
            openModel(m);
            const exact = (m.modelVersions || []).find(x => x.id === v.id);
            if (exact && cur.m === m) { cur.v = exact; paintModel(); }
        } catch (e) { dlog(`Analyze: ${hash}: ${e.message || e}`); }
    }
    // Names as window titles (model, file, Move): up to two lines, then "..."; a tap shows the whole name (style.css).
    function titleTaps() {
        ['civModelTitle', 'civFileTitle', 'civMvTitle'].forEach(id => { const h = $(id); if (h && !h.dataset.tap) { h.dataset.tap = '1'; h.onclick = () => h.classList.toggle('full'); } });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', titleTaps); else setTimeout(titleTaps, 0);
    function opened() {
        window.ForgeSys?.probe();
        markSeen();
        if (!started) {
            started = true; paintBar();
            search().then(() => { if (!st.updates) countUpdates(); });
            const bm = $('civBaseModal'), fm = $('civFiltModal');
            if (bm && window.MutationObserver) new MutationObserver(() => { if (bm.classList.contains('hidden')) baseClosed(); }).observe(bm, { attributes: true, attributeFilter: ['class'] });
            if (fm && window.MutationObserver) new MutationObserver(() => { if (fm.classList.contains('hidden')) filtClosed(); }).observe(fm, { attributes: true, attributeFilter: ['class'] });
        }
        else {
            if (st.updates && Date.now() - upd.at > 15000) { upd.at = 0; have.at = 0; search(); }
            else loadInstalled().then(() => { paintGrid(); if (run.pane === 'browse') restoreScroll(); });
            if (run.pane === 'downloads') paintDownloads();
            if (run.pane === 'pc' && !pc.busy) loadPc();
            restoreScroll();
        }
        if (fromAna && anaRet) reopenFromAna();
        fromAna = false;
        ptr.init();
    }
    function clearPc() {
        ++pc.n;
        clearTimeout(goneLater); goneAsked.clear(); goneWarned.clear();
        pc.models = []; pc.rows = []; pc.info.clear(); pcPics.clear();
        files.list = {}; files.folders = {}; files.when = {};
        ++scanEpoch; scans.clear();
        have.busy = null; have.failed = []; have.warning = '';
        have.at = 0; have.ok = false;
        paintBridge();
        for (const item of Object.values(have)) if (item instanceof Map || item instanceof Set) item.clear();
        have.paths = {}; have.basesBy = {}; have.noInfo = {};
        for (const id of ['civPcBody', 'civPcSide', 'civDlList', 'cfgLoraFile', 'ckptCfgFile']) $(id)?.replaceChildren();
    }
    window.CivitaiTab = { clearPc, checkGone: () => loadInstalled(true), removeArchived, keepPic, archived, dlPct, changeLink, removeLink, back, closeModel, exMore, usersMore, backFromAna, tabChange, swipeTarget, openUrl, fileArchive, redownload, downloading, showDownloads, opened, findFor, setMakeVars, _setsOf: setsOf, go, clearQ, onQuery, setKind, kindMenu, pcKindMenu, loadPc, findPc, leavePc, movePc, toggleShown, refreshLists, fold, linkInput, linkGo, openFilters, filtToggle, filtDone, setPanel, setDelPerm, setSrc, saveHfToken, showHfToken, toggle, sortMenu, openBase, baseDone, more: () => search(true), openModel, openPage, openSheet, startDownload, setPane, clearDone, byCreator, clearBy,
        close: id => hide(id), filtOrder, fsAct, setSaveAs, _openPic: openPic, _savedOf: savedOf, afterConnect, openFolders, saveFolders, fileSection, fileFold, fileUpdateGo, openMove, moveTyped, moveGo, openRename, renameInput, renameGo, fileDelete, _ptr: ptr, _trigFix: trigFix, pcSearch, openFile, fileSettings, _folderFor: folderFor, _typeFromTags: typeFromTags, _state: () => ({ st, run, have, cur }), _stateOf: stateOf, _index: indexModels };
})();
