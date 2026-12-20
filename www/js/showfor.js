// Extension availability follows the model family. Inpaint and img2img use their selected checkpoint.
window.ShowFor = (() => {
    const names = { xl: 'SDXL', anima: 'Anima', qwen: 'Qwen', flux: 'Flux', krea: 'Krea' };
    const models = Object.keys(names);
    const features = {
        adetailer: { title: 'Show ADetailer', legacy: 'bojroShowAdetailer', models },
        controlnet: { title: 'Show ControlNet', legacy: 'bojroShowControlnet', models },
        forgecouple: { title: 'Show Forge Couple', legacy: 'bojroForgeCouple', models: ['xl', 'anima'] }
    };
    const byId = id => document.getElementById(id);

    function modelOf(mode) {
        if (models.includes(mode)) return mode;
        const checkpoint = byId(mode + '_modelSelect')?.value;
        return window.LoraManager?.detectCheckpointArchitecture(checkpoint) || 'other';
    }

    function legacyValue(feature, model) {
        const key = features[feature].legacy;
        if (feature === 'forgecouple') return localStorage.getItem(key);
        const sdxlAnima = localStorage.getItem(key + 'SdxlAnima');
        const other = localStorage.getItem(key + 'Other');
        if (sdxlAnima === null && other === null) return localStorage.getItem(key);
        return ['xl', 'anima'].includes(model) ? sdxlAnima : other;
    }

    const keyFor = (feature, model) => 'bojroShow_' + feature + '_' + model;
    function on(feature, mode) {
        if (window.ForgeSys?.extOff(feature)) return false;
        const model = modelOf(mode);
        const supported = features[feature].models.includes(model);
        if (!supported && (feature === 'forgecouple' || !['inp', 'img2img'].includes(mode))) return false;
        return (localStorage.getItem(keyFor(feature, model)) ?? legacyValue(feature, model)) === 'true';
    }

    function count(feature) {
        return features[feature].models.filter(model => on(feature, model)).length;
    }

    function any(feature) {
        return count(feature) > 0 || (
            feature !== 'forgecouple' && ['inp', 'img2img'].some(mode => on(feature, mode))
        );
    }

    function paintMode(mode) {
        const adetailer = byId(mode + '_adetailer_master')?.closest('.adetailer-section');
        adetailer?.classList.toggle('feature-hidden', !on('adetailer', mode));
        byId(mode + 'ControlnetGroup')?.classList.toggle('feature-hidden', !on('controlnet', mode));
    }

    function paintAll() {
        [...models, 'inp', 'img2img'].forEach(paintMode);
        for (const [key, feature] of Object.entries(features)) {
            const summary = byId('showForCount_' + key);
            if (summary) {
                const off = !!window.ForgeSys?.extOff(key);
                summary.textContent = off ? 'OFF IN FORGE' : count(key) + ' of ' + feature.models.length;
                const button = summary.parentElement.querySelector('button');
                if (button) button.disabled = off;
            }
        }
        window.updateExtraAdetailerPassesToggleState?.();
        window.updateFsControlNetButtons?.();
        window.ForgeCouple?.repaint?.();
    }

    function open(feature) {
        const config = features[feature];
        if (!config || window.ForgeSys?.extOff(feature)) return;
        byId('showForTitle').textContent = config.title;
        byId('showForFoot').classList.toggle('hidden', feature === 'forgecouple');
        const rows = byId('showForRows');
        rows.replaceChildren(...config.models.map(model => {
            const row = document.createElement('div');
            row.className = 'row extension-mode-row';
            const label = document.createElement('label');
            label.className = 'cfg-opt';
            label.textContent = names[model];
            label.htmlFor = 'showFor_' + model;
            const toggle = document.createElement('input');
            toggle.id = label.htmlFor;
            toggle.type = 'checkbox';
            toggle.className = 'bojro-switch';
            toggle.checked = on(feature, model);
            toggle.onchange = async () => {
                if (toggle.checked && feature === 'adetailer' && !any(feature) && window.ForgeSys?.can()) {
                    const yes = await ForgeSys.askExt(feature, 'Show ADetailer? Requires ADetailer installed on your Forge Neo server.', { title: 'ADetailer', okText: 'SHOW' });
                    if (!yes) { toggle.checked = false; return; }
                }
                if (toggle.checked && feature === 'forgecouple' && !any(feature)) {
                    toggle.disabled = true;
                    try {
                        if (!(await window.ForgeCouple?.confirmShow?.())) {
                            toggle.checked = false;
                            return;
                        }
                    } finally {
                        toggle.disabled = false;
                    }
                }
                localStorage.setItem(keyFor(feature, model), String(toggle.checked));
                paintAll();
            };
            row.append(label, toggle);
            return row;
        }));
        byId('showForModal').classList.remove('hidden');
    }

    const close = () => byId('showForModal').classList.add('hidden');
    return { on, any, paintMode, paintAll, open, close };
})();
