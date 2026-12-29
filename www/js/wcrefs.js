// Wildcards used in LoRA settings (trigger words and negative, the LoRA's and its variants') and in styles (prompt,
// negative, Forge Couple regions): for CHECK, the delete warning and renames (wildcards.js, wcadvanced.js).
window.WcRefs = (() => {
    const E = () => window.WcEngine;
    const VKEY = 'bojroLoraVariants';
    const base = k => k.replace(/[(\[].*$/, '');
    const callsOf = t => new Set([...E().callsIn(t || '')].map(base));
    const loraOf = name => {
        const LM = window.LoraManager, l = LM && (LM.allLoras || []).find(x => x.name === name);
        return { lora: l || null, label: l && LM.getDisplayName ? LM.getDisplayName(l) : String(name).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') };
    };
    const readVariants = () => { try { return JSON.parse(localStorage.getItem(VKEY) || '{}') || {}; } catch (e) { return {}; } };
    // Every text that can hold a wildcard: { kind: 'lora' | 'style', name (its key: the LoRA's file or the style's
    // name), label, get(), set(text) } (set only changes the object; save() writes them).
    function texts() {
        const out = [];
        const cfgs = typeof loraConfigs !== 'undefined' ? loraConfigs : {};
        Object.keys(cfgs).forEach(n => {
            const c = cfgs[n]; if (!c) return;
            const label = loraOf(n).label;
            ['trigger', 'additionalNegative'].forEach(f => { if (c[f]) out.push({ kind: 'lora', store: 'cfg', name: n, label, get: () => c[f], set: v => { c[f] = v; } }); });
        });
        const vars = readVariants();
        Object.keys(vars).forEach(n => (vars[n] || []).forEach(v => {
            const label = `${loraOf(n).label} (${v.name || 'variant'})`;
            ['trigger', 'negative'].forEach(f => { if (v[f]) out.push({ kind: 'lora', store: 'var', vars, name: n, label, get: () => v[f], set: x => { v[f] = x; } }); });
        }));
        const SM = window.StyleManager;
        ((SM && SM.styles) || []).forEach(s => {
            const add = (get, set) => { if (get()) out.push({ kind: 'style', store: 'style', name: s.name, label: s.name, get, set }); };
            add(() => s.prompt, v => { s.prompt = v; });
            add(() => s.negative_prompt, v => { s.negative_prompt = v; });
            if (s.fc && Array.isArray(s.fc.regions)) s.fc.regions.forEach(r => add(() => r.t, v => { r.t = v; }));
        });
        return out;
    }
    // Which LoRAs and styles call these wildcards (name keys): { loras: [labels], styles: [names], byKey: Map }.
    function users(keys) {
        const want = new Set([...keys].map(k => E().nameKey(k))), loras = new Set(), styles = new Set(), byKey = new Map();
        texts().forEach(t => callsOf(t.get()).forEach(k => {
            if (!want.has(k)) return;
            (t.kind === 'lora' ? loras : styles).add(t.label);
            if (!byKey.has(k)) byKey.set(k, { loras: new Set(), styles: new Set() });
            byKey.get(k)[t.kind === 'lora' ? 'loras' : 'styles'].add(t.label);
        }));
        return { loras: [...loras], styles: [...styles], byKey };
    }
    // "2 LoRAs (A, B) and 1 style (C)": at most three names each, marked for the dialog's colours (utils.js).
    function phrase(u) {
        const part = (list, one) => {
            if (!list.length) return '';
            const mark = one === 'LoRA' ? n => `\u0003${n}\u0004` : n => `\u0005${n}\u0006`;
            const shown = list.slice(0, 3).map(mark).join(', ') + (list.length > 3 ? `, ${list.length - 3} more` : '');
            return `${list.length} ${one}${list.length === 1 ? '' : 's'} (${shown})`;
        };
        return [part(u.loras, 'LoRA'), part(u.styles, 'style')].filter(Boolean).join(' and ');
    }
    async function save(touched) {
        if (touched.has('cfg')) { try { localStorage.setItem('bojroLoraConfigs', JSON.stringify(loraConfigs)); } catch (e) { } }
        if (touched.has('var')) {
            try { localStorage.setItem(VKEY, JSON.stringify(touched.get('var'))); } catch (e) { }
            if (window.LoraVariants && LoraVariants._reload) LoraVariants._reload();
        }
        if (touched.has('style') && window.StyleManager) { await StyleManager.writeToDisk(); if (StyleManager.render) StyleManager.render(); }
    }
    // A call taken out with its comma: "a, __x__, b" -> "a, b".
    const tidy = t => t.replace(/\s*,\s*(,\s*)+/g, ', ').replace(/^\s*,\s*|\s*,\s*$/g, '').replace(/[ \t]{2,}/g, ' ').trim();
    async function edit(fn) {
        const touched = new Map();
        texts().forEach(t => {
            const was = t.get(), now = fn(was);
            if (now !== was) { t.set(now); touched.set(t.store, t.vars || true); }
        });
        if (touched.size) await save(touched);
        return touched.size > 0;
    }
    // Delete: the calls to these wildcards taken out.
    function remove(keys) {
        const gone = new Set([...keys].map(k => E().nameKey(k))), re = new RegExp(E().CALL.source, 'g');
        return edit(t => tidy(t.replace(re, (m, n) => (gone.has(base(E().nameKey(n))) ? '' : m))));
    }
    // Rename: __old__, __old(…)__ and __old[…]__ become the new name.
    function rename(from, to) {
        const k = E().nameKey(from), re = new RegExp(E().CALL.source, 'g');
        return edit(t => t.replace(re, (m, n) => (base(E().nameKey(n)) === k ? m.replace(n.replace(/[(\[].*$/, ''), to) : m)));
    }
    // CHECK: calls to wildcards that don't exist ({ kind, label, name, call }) and, per wildcard, its users.
    function missing(has) {
        const out = [], seen = new Set();
        const re = new RegExp(E().CALL.source, 'g');
        texts().forEach(t => String(t.get()).replace(re, (m, n) => {
            const raw = n.replace(/[(\[].*$/, '').trim(), k = base(E().nameKey(n));
            if (has(k) || /\$\{/.test(raw)) return m;
            const id = t.kind + '\u0000' + t.label + '\u0000' + k;
            if (!seen.has(id)) { seen.add(id); out.push({ kind: t.kind, label: t.label, name: t.name, call: raw }); }
            return m;
        }));
        return out;
    }
    function usedBy() {
        const m = new Map();
        texts().forEach(t => callsOf(t.get()).forEach(k => {
            if (!m.has(k)) m.set(k, { loras: new Map(), styles: new Map() });
            m.get(k)[t.kind === 'lora' ? 'loras' : 'styles'].set(t.label, t.name);
        }));
        return m;
    }
    // A LoRA's settings or a style's editor, from CHECK.
    function open(kind, name) {
        if (kind === 'style') { if (window.StyleManager && StyleManager.openEditor) StyleManager.openEditor(name); return; }
        const l = loraOf(name).lora;
        if (typeof window.openLoraSettings === 'function') window.openLoraSettings({ stopPropagation() { } }, name, l && l.path ? l.path.replace(/\\/g, '/') : '');
    }
    return { users, phrase, remove, rename, missing, usedBy, open, _texts: texts };
})();
