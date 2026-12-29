// ADetailer's pass controls, built on first use. Each tab's eight passes are about 1,500 elements (7 tabs: half the page),
// so they wait as text (index.html, <script type="text/x-adetailer-passes" id="adtpl-<mode>">) until the section is
// opened or code asks for one of them.
//   - document.getElementById() for a pass element of a tab not built yet builds that tab first, so code reading or
//     writing a pass (payloads, presets, saves) finds it as before.
//   - AdLazy.quiet(fn): fn sees only built tabs (a missing pass is null, as code already allows). For sweeps over every
//     tab that only bring what exists up to date (filling menus, applying a setting); building runs them for the new tab.
//   - AdLazy.onBuilt(fn): fn(mode, root) after a tab is built (restoring its values, wiring its boxes and sliders).
(function () {
    const MODES = ['xl', 'flux', 'qwen', 'anima', 'krea', 'inp', 'img2img'];
    // Ids inside a tab's passes (the master switch and the section itself stay outside).
    const ID = /^(?:grp-|arr-)?(xl|flux|qwen|anima|krea|inp|img2img)[-_]adetailer[-_](?:\d|pass-chip-)/;
    const built = new Set(), hooks = [], log = [];
    let quietDepth = 0;
    const byId = Document.prototype.getElementById;
    const tplOf = mode => byId.call(document, 'adtpl-' + mode);
    // The tab's passes as elements (a fragment), from its text.
    const cache = {};
    function parsed(mode, src) {
        if (!cache[mode]) { const t = document.createElement('template'); t.innerHTML = src.textContent; cache[mode] = t.content; }
        return cache[mode];
    }

    function build(mode) {
        if (built.has(mode)) return false;
        const tpl = tplOf(mode);
        if (!tpl) return false;
        built.add(mode);
        log.push({ mode, at: Math.round(performance.now()), from: (new Error().stack || '').split('\n').slice(2, 6).map(l => l.trim()).join(' < ') });
        const root = tpl.parentNode;
        tpl.replaceWith(parsed(mode, tpl));
        delete cache[mode];
        for (let n = 1; n <= AD_PASSES; n++) ['more', 'cn', 'ovr'].forEach(part => {
            if (byId.call(document, `grp-${mode}-adetailer-${n}-${part}`) && typeof initGenericSectionClosed === 'function')
                initGenericSectionClosed(`grp-${mode}-adetailer-${n}-${part}`, `arr-${mode}-adetailer-${n}-${part}`, `bojro_vis_${mode}_adetailer_${n}_${part}`);
        });
        // ControlNet Weight / Guidance sliders before the values go in (as at start, boot.js).
        if (typeof upgradeControlNetSliders === 'function') upgradeControlNetSliders(root);
        hooks.forEach(fn => { try { fn(mode, root); } catch (e) { console.error('[adlazy]', e); } });
        if (typeof initModelPickers === 'function') initModelPickers();
        if (window.lucide && lucide.createIcons) lucide.createIcons({ root });
        return true;
    }

    document.getElementById = function (id) {
        const el = byId.call(this, id);
        if (el || quietDepth || this !== document || typeof id !== 'string') return el;
        const m = ID.exec(id);
        if (!m || built.has(m[1])) return el;
        build(m[1]);
        return byId.call(this, id);
    };

    // A section opened (by a tap or its saved open state): build before it shows.
    function watch() {
        MODES.forEach(mode => {
            const grp = byId.call(document, `grp-${mode}-adetailer`);
            if (!grp || !tplOf(mode)) return;
            const check = () => { if (!grp.classList.contains('hidden')) build(mode); };
            new MutationObserver(check).observe(grp, { attributes: true, attributeFilter: ['class'] });
            check();
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();

    window.AdLazy = {
        MODES,
        build,
        buildAll: () => MODES.forEach(build),
        isBuilt: mode => built.has(mode) || !tplOf(mode),
        built: () => MODES.filter(m => built.has(m) || !tplOf(m)),
        quiet(fn) { quietDepth++; try { return fn(); } finally { quietDepth--; } },
        isQuiet: () => quietDepth > 0,
        // A pass element as the page has it, else as the tab's template has it (without building the tab).
        peek(id) { const m = ID.exec(id), el = byId.call(document, id); if (el || !m) return el; const t = tplOf(m[1]); return t ? parsed(m[1], t).getElementById(id) : null; },
        onBuilt(fn) { hooks.push(fn); },
        log: () => log.slice(),
    };
})();
