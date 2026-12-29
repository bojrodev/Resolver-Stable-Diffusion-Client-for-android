// Show ADetailer / ControlNet / Forge Couple per model (Config > Extensions, MANAGE): a switch for each type of model
// the tabs are for. Inpaint and img2img follow their checkpoint's type. Keys bojroShow_<feature>_<model>; the old
// two-switch keys (SDXL/Anima and other) and bojroForgeCouple are read once to start from.
(function () {
    const NAMES = { xl: 'SDXL', anima: 'ANIMA', qwen: 'QWEN', flux: 'FLUX', krea: 'KREA' };
    const FEATURES = {
        adetailer: { title: 'Show ADetailer', models: ['xl', 'anima', 'qwen', 'flux', 'krea'],
            ask: { text: 'Show ADetailer? Requires ADetailer-Neo or ADetailer Ultimate installed on your Forge Neo server.', title: 'ADetailer', link: { text: 'ADetailer-Neo', url: 'https://github.com/Haoming02/ADetailer-Neo' } } },
        controlnet: { title: 'Show ControlNet', models: ['xl', 'anima', 'qwen', 'flux', 'krea'], note: 'ControlNet may not work with Qwen, Flux and Krea.' },
        // sd-forge-couple supports SD1, SDXL and Anima only (its README); only the SDXL and Anima tabs have it.
        forgecouple: { title: 'Show Forge Couple', models: ['xl', 'anima'], tabsOnly: true }
    };
    const key = (f, m) => `bojroShow_${f}_${m}`;
    const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const put = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { } };

    // From the old switches, the first time.
    function migrate() {
        Object.keys(FEATURES).forEach(f => {
            if (FEATURES[f].models.some(m => get(key(f, m)) !== null)) return;
            let from;
            if (f === 'forgecouple') from = () => get('bojroForgeCouple') === 'true';
            else {
                const cap = f === 'adetailer' ? 'Adetailer' : 'Controlnet';
                const old = get(`bojroShow${cap}`) === 'true';
                const pair = get(`bojroShow${cap}SdxlAnima`), other = get(`bojroShow${cap}Other`);
                from = m => (['xl', 'anima'].includes(m) ? (pair === null ? old : pair === 'true') : (other === null ? old : other === 'true'));
            }
            FEATURES[f].models.forEach(m => put(key(f, m), from(m) ? 'true' : 'false'));
        });
    }
    migrate();

    // An extension turned off in Forge shows nowhere (the switches kept for when it's back).
    const extOff = f => !!(window.ForgeSys && ForgeSys.extOff && ForgeSys.extOff(f));
    const on = (f, m) => !extOff(f) && FEATURES[f].models.includes(m) && get(key(f, m)) === 'true';
    const any = f => FEATURES[f].models.some(m => on(f, m));
    const count = f => FEATURES[f].models.filter(m => on(f, m)).length;
    // The type of model a tab is for; Inpaint and img2img: their checkpoint's (SDXL when it can't be told).
    function modelOf(mode) {
        if (NAMES[mode]) return mode;
        const sel = document.getElementById(`${mode}_modelSelect`);
        const a = sel && window.LoraManager ? LoraManager.detectCheckpointArchitecture(sel.value) : '';
        return NAMES[a] ? a : 'xl';
    }
    const TABS = ['xl', 'anima', 'qwen', 'flux', 'krea', 'inp', 'img2img'];
    const section = (f, mode) => f === 'adetailer'
        ? document.getElementById(`${mode}_adetailer_master`)?.closest('.adetailer-section')
        : document.getElementById(`${mode}ControlnetGroup`);
    // A tab's ADetailer and ControlNet shown or hidden (.feature-hidden, style.css) as its model's switches say; its
    // ADetailer passes' ControlNet areas only where ControlNet is shown (.cn-off; not sent then, engine.js).
    function paintMode(mode) {
        ['adetailer', 'controlnet'].forEach(f => {
            const el = section(f, mode);
            if (el) el.classList.toggle('feature-hidden', !on(f, modelOf(mode)));
        });
        const ad = section('adetailer', mode);
        if (ad) ad.querySelectorAll('.adetailer-cn-section').forEach(el => el.classList.toggle('cn-off', !on('controlnet', modelOf(mode))));
    }
    function paintAll() {
        TABS.forEach(paintMode);
        Object.keys(FEATURES).forEach(f => {
            const c = document.getElementById(`showForCount_${f}`);
            if (c) {
                c.textContent = extOff(f) ? 'OFF' : `${count(f)} of ${FEATURES[f].models.length}`;
                c.classList.toggle('ext-off', extOff(f));
                const b = c.parentElement && c.parentElement.querySelector('button');
                if (b) b.disabled = extOff(f);
            }
        });
        if (typeof updateExtraAdetailerPassesToggleState === 'function') updateExtraAdetailerPassesToggleState();
        if (typeof updateFsControlNetButtons === 'function') updateFsControlNetButtons();
        if (window.ForgeCouple && ForgeCouple.repaint) ForgeCouple.repaint();
    }
    // Switched off for a model: the feature turned off on its tabs (and Inpaint / img2img while on such a checkpoint),
    // so nothing hidden is still sent.
    function offFor(f, m) {
        TABS.filter(t => modelOf(t) === m).forEach(t => {
            const master = document.getElementById(f === 'adetailer' ? `${t}_adetailer_master` : `${t}_cn_master`);
            if (!master || !master.checked) return;
            if (f === 'adetailer' && typeof toggleAdetailerMaster === 'function') toggleAdetailerMaster(t, false);
            if (f === 'controlnet' && typeof toggleControlNetMaster === 'function') toggleControlNetMaster(t, false);
            master.checked = false;
        });
    }
    async function set(f, m, v, sw) {
        // The first switch turned on for a feature needing an extension on the server: asked first (Forge Couple's
        // question is forgecouple.js's).
        const ask = !v || any(f) ? null
            : f === 'forgecouple' ? (window.ForgeCouple && ForgeCouple.confirmShow ? () => ForgeCouple.confirmShow() : null)
            : FEATURES[f].ask ? () => (window.ForgeSys ? ForgeSys.askExt : (k, t, o) => window.appConfirm(t, o))(f, FEATURES[f].ask.text, { title: FEATURES[f].ask.title, okText: 'SHOW', link: FEATURES[f].ask.link }) : null;
        if (ask && !(await ask())) {
            if (sw) sw.checked = false;
            return;
        }
        put(key(f, m), v ? 'true' : 'false');
        if (!v && f !== 'forgecouple') offFor(f, m);
        paintAll();
    }

    function modal() {
        let el = document.getElementById('showForModal');
        if (el) return el;
        document.body.insertAdjacentHTML('beforeend', `<div id="showForModal" class="modal hidden" onclick="if (event.target === this) ShowFor.close()">
            <div class="modal-content">
                <div class="modal-header"><h3 id="showForTitle"></h3><button onclick="ShowFor.close()" class="close-btn" aria-label="Close">×</button></div>
                <p id="showForNote" class="show-for-note"></p>
                <div id="showForRows" class="col show-for-rows"></div>
                <p id="showForFoot" class="ui-hint show-for-foot">Inpaint and img2img follow their checkpoint's type.</p>
            </div></div>`);
        return document.getElementById('showForModal');
    }
    function open(f) {
        const F = FEATURES[f], el = modal();
        document.getElementById('showForTitle').textContent = F.title;
        const note = document.getElementById('showForNote');
        note.textContent = F.note || '';
        note.classList.toggle('hidden', !F.note);
        document.getElementById('showForFoot').classList.toggle('hidden', !!F.tabsOnly);
        const rows = document.getElementById('showForRows');
        rows.innerHTML = F.models.map(m => `<div class="row show-for-row"><label class="cfg-opt" for="showFor_${m}">${NAMES[m]}</label><input type="checkbox" id="showFor_${m}" class="bojro-switch"${on(f, m) ? ' checked' : ''}></div>`).join('');
        F.models.forEach(m => { const sw = document.getElementById(`showFor_${m}`); sw.onchange = () => set(f, m, sw.checked, sw); });
        el.classList.remove('hidden');
    }
    const close = () => document.getElementById('showForModal')?.classList.add('hidden');

    window.ShowFor = { FEATURES, KEYS: () => Object.keys(FEATURES).flatMap(f => FEATURES[f].models.map(m => key(f, m))), on, any, count, modelOf, paintMode, paintAll, set, open, close };
})();
