// Reroll (the viewer's Send menu): an image's wildcard picks, each kept or redrawn. REROLL puts its prompt in Generate
// with a strip under it; that tab's next images keep the kept picks (Wildcards.parts() gives them) until the strip's ×.
(function () {
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const MODES = ['xl', 'flux', 'qwen', 'anima', 'krea'];
    let cur = null, redraw = new Set(), leave = new Set(), armed = null, opened = new Set(), labelsOpen = false, labelPop = null;

    // The viewed image's picks (saved with it since this version), or null.
    async function picksOfViewed() {
        const item = typeof currentGalleryImages !== 'undefined' ? currentGalleryImages[currentGalleryIndex] : null;
        if (!item) return null;
        const id = item.id != null ? item.id : item.domElement && item.domElement.dataset.dbId ? Number(item.domElement.dataset.dbId) : null;
        if (id == null || typeof db === 'undefined' || !db) return null;
        return new Promise(res => {
            try {
                const r = db.transaction(['images'], 'readonly').objectStore('images').get(id);
                r.onsuccess = () => res((r.result && r.result.wc) || null);
                r.onerror = () => res(null);
            } catch (e) { res(null); }
        });
    }
    // The picks in list order: a scene slot that is its whole wildcard is left out (the wildcard's own row is it), other
    // scene slots go straight under their wildcard (they were saved after every other pick).
    function tidyPicks(wc) {
        // A variant row saved by an older build ("variant", its name as the pick): titled by its name, its words looked up.
        wc = Object.assign({}, wc, { picks: wc.picks.map(p => {
            if (!p.vrow || p.name !== 'variant') return p;
            const par = wc.picks.find(x => x.k === p.parent), who = par && par.who, lv = window.LoraVariants;
            let words = '';
            try { const v = who && lv && lv.list ? lv.list(who.lora).find(x => (who.variant && x.id === who.variant.id) || x.name === p.pick) : null; words = (v && v.trigger) || ''; } catch (e) { }
            return Object.assign({}, p, { name: p.pick, pick: words });
        }) });
        const map = byKey(wc);
        const lone = p => p.sceneSlot && map.get(p.parent) && Array.isArray(map.get(p.parent).bits) && map.get(p.parent).bits.length === 1;
        // A lone slot's inner rows go under its wildcard's row instead.
        const gone = new Map(wc.picks.filter(lone).map(p => [p.k, p.parent]));
        const list = wc.picks.filter(p => !lone(p)).map(p => (p.inner && (gone.has(p.parent) || gone.has(p.via)) ? Object.assign({}, p, gone.has(p.parent) ? { parent: gone.get(p.parent) } : {}, { via: gone.get(p.via) }) : p));
        // Each pick straight after its parent (and what's under it), otherwise in the order picked.
        const has = new Set(list.map(p => p.k)), kids = new Map(), out = [];
        list.forEach(p => { if (p.parent && has.has(p.parent)) { if (!kids.has(p.parent)) kids.set(p.parent, []); kids.get(p.parent).push(p); } });
        // Siblings in the prompt's order: line, then place in their text (random:: picks and older images: as picked).
        const pos = new Map(list.map((p, i) => [p.k, i]));
        const order = a => a.slice().sort((x, y) => (x.line || 0) - (y.line || 0) || (x.at != null && y.at != null ? x.at - y.at || (x.of || 0) - (y.of || 0) : 0) || pos.get(x.k) - pos.get(y.k));
        const walk = p => { out.push(p); order(kids.get(p.k) || []).forEach(walk); };
        order(list.filter(p => !p.parent || !has.has(p.parent))).forEach(walk);
        return Object.assign({}, wc, { picks: out });
    }
    // Rows: wildcards with more than one option, random:: / order:: picks, and a one-option wildcard with such a row
    // inside it (that row goes under it).
    const own = p => p.random || (!p.variant && (p.multi || p.lone) && p.name);
    function shown(wc) {
        const kids = new Map();
        wc.picks.forEach(p => { if (p.parent) { if (!kids.has(p.parent)) kids.set(p.parent, []); kids.get(p.parent).push(p); } });
        const holds = (p, seen = new Set()) => !seen.has(p.k) && (seen.add(p.k), (kids.get(p.k) || []).some(x => own(x) || holds(x, seen)));
        return wc.picks.filter(p => own(p) || (!p.variant && p.name && holds(p)));
    }
    // A tag as read: no brackets, weights or escapes.
    const plainTag = t => String(t).replace(/:\s*-?\d*\.?\d+(?=\s*[)\]]|\s*$)/g, '').replace(/(^|[^\\])[()\[\]]+/g, '$1').replace(/\\([()\[\]])/g, '$1').replace(/\s+/g, ' ').trim();
    // Its name as HTML: a wildcard's in the wildcard colour, random:: / order:: in theirs; "variant" plain.
    const nameHtml = (p, l = label(p)) => (p.random ? `<i class="wc-pick-kw">${esc(l)}</i>` : p.vrow ? esc(l) : `<i class="wc-pick-wc">${esc(l)}</i>`);
    const label = p => (p.random ? p.k.replace(/^(random|order):/, '$1::').replace(/#\d+$/, '') : p.name);
    // A wildcard listed more than once: "color", "color (2nd)"...
    const nth = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    // As HTML: a repeat is titled by the tag it's written in, its wildcards in the wildcard colour ("color shirt");
    // the same tag twice, or none: "color (2nd)".
    function labels(view) {
        const by = new Map(), out = new Map();
        const fcOn = cur && cur.fc && Array.isArray(cur.fc.names);
        view.forEach(p => { if (p.hd) return; const l = label(p), g = fcOn ? `${l}\u0000${lineOf(cur, p)}` : l; if (!by.has(g)) by.set(g, []); by.get(g).push(p); });
        // The tag as read: no brackets, weights or escapes ("(__color__ raft:1.2)" -> "__color__ raft").
        const plain = t => String(t).replace(/:\s*-?\d*\.?\d+(?=\s*[)\]]|\s*$)/g, '').replace(/(^|[^\\])[()\[\]]+/g, '$1').replace(/\\([()\[\]])/g, '$1').replace(/\s+/g, ' ').trim();
        const tagOf = p => { const t = p.tag && !p.random ? plain(p.tag) : ''; return t && t.replace(/__[^_](?:(?!__).)*__/g, '').trim() ? t : null; };
        const html = t => esc(t).replace(/__([^_](?:(?!__).)*?)__/g, (w, n) => `<i class="wc-pick-wc">${n.replace(/\(.*\)$|\[.*\]$/, '')}</i>`);
        const calls = t => (String(t || '').match(/__[^_\s](?:(?!__).)*?__/g) || []).length;
        // A header: its tag; a wildcard under one: its own name.
        view.forEach(p => { if (p.hd) out.set(p.k, html(plain(p.tag))); else if (p.inHd) out.set(p.k, nameHtml(p)); });
        by.forEach((list, g) => {
            const l = g.split('\u0000')[0];
            list = list.filter(p => !p.hd && !p.inHd);
            if (!list.length) return;
            if (list.length < 2) { const t = tagOf(list[0]); out.set(list[0].k, t && calls(t) === 1 ? html(t) : nameHtml(list[0], l)); return; }
            const count = new Map(list.map(p => [tagOf(p), 0]));
            list.forEach(p => count.set(tagOf(p), count.get(tagOf(p)) + 1));
            let n = 0;
            list.forEach(p => {
                n++;
                const t = tagOf(p);
                out.set(p.k, t && count.get(t) === 1 ? html(t) : n > 1 ? `${nameHtml(p, l)} (${nth(n)})` : nameHtml(p, l));
            });
        });
        return out;
    }
    // Tapped itself (not just inside one tapped), and not left out: what REROLL counts.
    // A row made here (one-wildcard chains) stands for the pick it's under; a Scene optimization slot's inner pick is
    // its own.
    const proxy = p => !!p.via && !p.inner;
    const tapped = (p, map) => !proxy(p) && !p.dropped && redraw.has(p.k) && !leftOut(p, map) && !(p.parent && map.get(p.parent) && redrawn(map.get(p.parent), map));
    const byKey = wc => new Map(wc.picks.map(p => [p.k, p]));
    // Left out: its ban button tapped, or inside one that is.
    function leftOut(p, map) {
        for (let x = p; x; x = x.parent ? map.get(x.parent) : null) if (leave.has(x.k)) return true;
        return false;
    }
    // Forge Couple: the prompt line a pick is on (random:: picks: their token's line in the prompt).
    function lineOf(wc, p) {
        if (!p.random) return p.line != null ? p.line : p.parent && byKey(wc).get(p.parent) ? lineOf(wc, byKey(wc).get(p.parent)) : 0;
        const m = /^(random|order):([a-z]+)/.exec(p.k), n = parseInt((/#(\d+)$/.exec(p.k) || [])[1], 10) || 1;
        if (!m) return 0;
        const at = [...String(wc.prompt || '').matchAll(new RegExp(`${m[1]}::${m[2]}`, 'gi'))][n - 1];
        return at ? (String(wc.prompt).slice(0, at.index).match(/\n/g) || []).length : 0;
    }
    // Redrawn: tapped, or inside one that is.
    function redrawn(p, map) {
        for (let x = p; x; x = x.parent ? map.get(x.parent) : null) if (redraw.has(x.k)) return true;
        return false;
    }
    async function check() {
        const btn = $('fsWcBtn');
        if (!btn) return;
        const wc = await picksOfViewed();
        btn.classList.toggle('hidden', !(wc && shown(wc).length));
    }
    async function open() {
        const wc = await picksOfViewed();
        if (!wc) return;
        cur = tidyPicks(wc);
        labelPop = null;
        redraw = new Set();
        leave = new Set();
        opened = new Set();
        paint();
        const m = $('wcRerollModal');
        if (m.classList.contains('hidden') && typeof lockBodyScroll === 'function') lockBodyScroll();
        m.classList.remove('hidden');
        $('wcRerollList').scrollTop = 0;
        shape();
    }
    function close() {
        const m = $('wcRerollModal');
        if (!m.classList.contains('hidden') && typeof unlockBodyScroll === 'function') unlockBodyScroll();
        m.classList.add('hidden');
    }
    // A pick that is one wildcard (its option as written, "__standing poses__"; Scene optimization's: the wildcards its
    // option went through): shown so, with that wildcard under it and the tags there (its own row, or one made here,
    // which keeps, redraws and leaves out with the pick it's under: via).
    const ONE_CALL = /^\s*__([^_\s](?:(?!__)[^\n])*?)__\s*$/;
    // Rows made here, by key: their wildcard's name (redrawn: the parent given back as it).
    const chainName = new Map();
    function expand(rows, map) {
        const out = [], vmap = new Map(map), said = new Map();
        const key = n => (window.WcEngine && WcEngine.nameKey ? WcEngine.nameKey(n) : String(n).toLowerCase());
        const chain = (p, names, last) => {
            let par = p;
            names.forEach((n, i) => { const v = { k: `${p.k}>${i}`, via: p.k, name: n, pick: i < names.length - 1 ? `__${names[i + 1]}__` : last, parent: par.k, multi: true }; vmap.set(v.k, v); chainName.set(v.k, n); out.push(v); par = v; });
        };
        rows.forEach(p => {
            out.push(p);
            // random:: / order::: the LoRA's name, or the ratio's size (the token itself leaves no text).
            if (p.random) { if (p.size) said.set(p.k, `${p.size.w} × ${p.size.h}`); else if (p.who) said.set(p.k, p.who.name); return; }
            if (p.vrow) return;
            const path = Array.isArray(p.path) && p.path.length ? p.path : Array.isArray(p.bits) && p.bits.length === 1 && Array.isArray(p.bits[0].path) && p.bits[0].path.length ? p.bits[0].path : null;
            if (path) { said.set(p.k, `__${path[0]}__`); chain(p, path, p.pick); return; }
            const m = ONE_CALL.exec(String(p.choice || ''));
            if (!m) return;
            said.set(p.k, String(p.choice).trim());
            const kid = (cur.picks || []).find(x => x.parent === p.k && key(x.name || '') === key(m[1]));
            if (!kid || !rows.includes(kid)) chain(p, [m[1]], p.pick);
        });
        return { view: out, vmap, said };
    }
    function paint() {
        const list0 = $('wcRerollList'), top0 = list0 ? list0.scrollTop : 0;
        paint0();
        // Where it was (a tap redraws the rows).
        if (list0) { list0.scrollTop = top0; requestAnimationFrame(() => { list0.scrollTop = top0; }); }
    }
    function paint0() {
        const map = byKey(cur), fc = cur.fc && Array.isArray(cur.fc.names) ? cur.fc : null;
        // Forge Couple: in the prompt's line order, each region under its name (a pick stays with the ones inside it).
        let rows = shown(cur);
        if (fc) rows = rows.map((p, i) => ({ p, i, l: lineOf(cur, p) })).sort((a, b) => a.l - b.l || a.i - b.i).map(x => x.p);
        const { view: view0, vmap, said } = expand(rows, map);
        // A tag with two or more wildcards: a header row over them (consecutive rows of that tag, same parent and line).
        const view = [], nCalls = t => (String(t || '').match(/__[^_\s](?:(?!__).)*?__/g) || []).length;
        for (let i = 0; i < view0.length; i++) {
            const p = view0[i], n = !p.random && !p.via && !p.vrow && p.tag ? nCalls(p.tag) : 0;
            view0[i].inHd = false;
            if (n >= 2) {
                const grp = [p];
                for (let j = i + 1; j < view0.length && grp.length < n; j++) { const q = view0[j]; if (q.tag === p.tag && q.parent === p.parent && (q.line || 0) === (p.line || 0) && !q.via && !q.random) grp.push(q); else break; }
                if (grp.length >= 2) {
                    let c = 0;
                    const pick = plainTag(p.tag).replace(/__[^_\s](?:(?!__).)*?__/g, () => String((grp[c++] || {}).pick || '').trim()).replace(/\s+/g, ' ').trim();
                    view.push({ k: `hd:${p.k}`, hd: true, kids: grp, tag: p.tag, parent: p.parent, line: p.line, pick });
                    grp.forEach(q => { q.inHd = true; view.push(q); });
                    i += grp.length - 1;
                    continue;
                }
            }
            view.push(p);
        }
        const inView = new Set(view.map(p => p.k)), names = labels(view);
        // A one-option wildcard with every row under it selected: selected too (redrawing it is the same).
        const selC = new Map(), kidsOf = k => view.filter(x => !x.hd && x.parent === k);
        const isSel = p => {
            if (selC.has(p.k)) return selC.get(p.k);
            selC.set(p.k, false);
            const ks = kidsOf(p.k), on = redraw.has(p.k) || (!proxy(p) && !p.multi && !p.lone && !p.random && !p.variant && !p.vrow && ks.length > 0 && ks.every(isSel));
            selC.set(p.k, on);
            return on;
        };
        const auto = p => !p.hd && !redraw.has(p.k) && !leave.has(p.k) && isSel(p);
        const depth = p => { let d = p.inHd ? 1 : 0; for (let x = p.parent && vmap.get(p.parent); x; x = x.parent && vmap.get(x.parent)) if (inView.has(x.k)) d++; return d; };
        let lastLine = -1;
        $('wcRerollList').innerHTML = view.map((p, i) => {
            if (p.hd) {
                const ks = p.kids, all = s => ks.every(q => s.has(q.k)), o = all(leave), r = !o && all(redraw);
                return `<div class="wc-pick wc-pick-hd${r ? ' redraw' : ''}${o ? ' out' : ''}${opened.has(p.k) ? ' open' : ''}" data-i="${i}" style="margin-left:${Math.min(3, depth(p)) * 14}px">
                <div class="wc-pick-text"><i class="wc-pick-room"></i><b>${names.get(p.k)}</b><span>${esc(p.pick || '(nothing)')}</span></div>
                <button type="button" class="wc-pick-btn wc-pick-out" aria-label="${o ? 'Put back' : 'Leave out'}" aria-pressed="${o}"><i data-lucide="ban" width="20" height="20"></i></button>
                <button type="button" class="wc-pick-btn wc-pick-keep" aria-label="${r ? 'Redraw' : 'Keep'}"><i data-lucide="${r ? 'dices' : 'lock'}" width="20" height="20"></i></button></div>`;
            }
            // A row made here follows the pick it's under.
            const b = proxy(p) ? map.get(p.via) : p;
            const out = !proxy(p) && leave.has(b.k), outUnder = !out && leftOut(b, map) && (proxy(p) || !leave.has(b.k));
            const chainUp = v => { for (let x = vmap.get(v.parent); x && proxy(x); x = vmap.get(x.parent)) if (redraw.has(x.k)) return true; return false; };
            const own = !out && !outUnder && (proxy(p) ? redraw.has(p.k) : redraw.has(b.k) || auto(p)), under = !out && !outUnder && !own && (redrawn(b, map) || proxy(p) && chainUp(p));
            const l = fc ? lineOf(cur, b) : 0;
            const head = fc && l !== lastLine ? `<div class="wc-reroll-head">${esc(fc.names[l] || `Line ${l + 1}`)}</div>` : '';
            lastLine = l;
            // Left out after picking (clashed with the prompt or the negative): shown so, nothing to keep or redraw.
            const gone = b.dropped && !out && !outUnder ? ' dropped' : '', noOut = (p.vrow || (b.random && b.size) ? ' no-out' : '') + (p.lone && !p.multi ? ' no-keep' : '');
            const lk = lockOf(b, map), lkd = !!lk && !own && !under && !out && !outUnder;
            return head + `<div class="wc-pick${lkd ? ` locked${lk !== b ? ' under-lock' : ''}` : ''}${own ? ' redraw' : ''}${under ? ' under' : ''}${out ? ' out' : ''}${outUnder ? ' out under' : ''}${gone}${noOut}${opened.has(p.k) ? ' open' : ''}" data-i="${i}" style="margin-left:${Math.min(3, depth(p)) * 14}px">
                <div class="wc-pick-text"><i class="wc-pick-room"></i><b>${names.get(p.k) || nameHtml(p)}</b><span>${gone ? (String(p.pick || '').trim() ? `left out: ${esc(b.dropped)} (${esc(String(p.pick || '').trim())})` : esc(b.dropped)) : esc(String(said.has(p.k) ? said.get(p.k) : p.pick || '').trim() || '(nothing)')}</span></div>
                <button type="button" class="wc-pick-btn wc-pick-out" aria-label="${out || outUnder ? 'Put back' : 'Leave out'}" aria-pressed="${out || outUnder}"><i data-lucide="ban" width="20" height="20"></i></button>
                <button type="button" class="wc-pick-btn wc-pick-keep" aria-label="${own || under ? 'Redraw' : lkd ? 'Locked' : 'Keep'}"><i data-lucide="${own || under ? 'dices' : lkd ? 'lock' : 'check'}" width="20" height="20"></i></button></div>`;
        }).join('');
        // The labels the image had, by source (closed until tapped).
        const L = cur.labels;
        if (L) {
            const groups = [['Typed clothing', L.clothing], ['Typed poses and faces', L.states], ['Prompt labels wildcard', L.promptLabels], ['Picked options', L.picked]].filter(g => g[1] && g[1].length);
            const out = Array.isArray(L.removed) ? L.removed : [], neg = Array.isArray(L.negAdded) ? L.negAdded : [];
            const n = groups.reduce((t, g) => t + g[1].length, 0) + out.length + neg.length;
            if (n) {
                const sec = document.createElement('div');
                sec.className = `wc-labels fit-any${labelsOpen ? ' open' : ''}`;
                // A tapped chip: where it came from (a label) or why it was left out, in a box under its group.
                const from = L.from || {};
                const pop = key => {
                    if (labelPop !== key) return '';
                    const [kind, v] = key.split('\u0000');
                    // The tapped chip is lit, so the box gives only the source(s) / reason.
                    const src = from[v] || [], lines = kind === 'l' ? src.filter(x => x.exact || !src.some(y => y.via === x.via && y !== x && (y.exact || !/…$/.test(y.t)) && x.t.endsWith('…'))).map(x => x.only ? `<div>Label only <i>(${esc(x.via)})</i></div>` : `<div>${esc(x.t)} <i>(${esc(x.via)})</i></div>`) : (out.filter(x => x.t === v).map(x => `<div>${esc(x.why)}</div>`));
                    return `<div class="lr-pop">${lines.join('') || '<div><i>Not recorded</i></div>'}</div>`;
                };
                const chips = (kind, ls, cls) => ls.map(l => `<span class="${cls || ''}${labelPop === kind + '\u0000' + l ? ' lr-on' : ''}" data-pop="${kind}" data-v="${esc(l)}">${esc(l)}</span>`).join('');
                const popIn = (kind, ls) => ls.map(l => pop(kind + '\u0000' + l)).join('');
                sec.innerHTML = `<button type="button" class="wc-labels-head"><span>Labels and removals (${n})</span><i data-lucide="${labelsOpen ? 'chevron-up' : 'chevron-down'}" width="18" height="18"></i></button>`
                    + `<div class="wc-labels-body${labelsOpen ? '' : ' hidden'}">`
                    + (groups.length ? '<div class="lr-sub">Labels</div>' + groups.map(([t, ls]) => `<div class="wc-labels-g"><div>${esc(t)}</div>${chips('l', ls)}${popIn('l', ls)}</div>`).join('') : '')
                    + (out.length ? `<div class="lr-sub">Left out</div><div class="wc-labels-g">${chips('o', [...new Set(out.map(x => x.t))], 'lr-out')}${popIn('o', [...new Set(out.map(x => x.t))])}</div>` : '')
                    + (neg.length ? `<div class="lr-sub">Added to the negative</div><div class="wc-labels-g">${neg.map(t => `<span>${esc(t)}</span>`).join('')}<div class="lr-why">By Scene optimization</div></div>` : '')
                    + '</div>';
                sec.querySelector('.wc-labels-head').onclick = () => { labelsOpen = !labelsOpen; paint(); if (labelsOpen) requestAnimationFrame(() => sec.isConnected && $('wcRerollList').lastElementChild.scrollIntoView({ block: 'nearest' })); };
                // A box opened low down is scrolled into view, as the section is when it opens.
                sec.querySelectorAll('[data-pop]').forEach(c => { c.onclick = () => { const key = c.dataset.pop + '\u0000' + c.dataset.v; labelPop = labelPop === key ? null : key; paint(); if (labelPop) requestAnimationFrame(() => { const b = $('wcRerollList').querySelector('.lr-pop'); if (b) b.scrollIntoView({ block: 'nearest' }); }); }; });
                $('wcRerollList').appendChild(sec);
            }
        }
        $('wcRerollList').querySelectorAll('.wc-pick').forEach(el => {
            const v = view[+el.dataset.i], p = proxy(v) ? map.get(v.via) : v;
            // A header: all of its wildcards at once.
            if (v.hd) {
                const ks = v.kids.map(q => q.k), all = s => ks.every(k => s.has(k));
                const set = (s, other) => { if (all(s)) ks.forEach(k => s.delete(k)); else ks.forEach(k => { s.add(k); other.delete(k); }); paint(); };
                const hText = el.querySelector('.wc-pick-text span'), hName = el.querySelector('.wc-pick-text b');
                el.onclick = () => {
                    if (opened.has(v.k) || [hName, hText].some(x => x.scrollHeight > x.clientHeight + 1)) { if (opened.has(v.k)) opened.delete(v.k); else opened.add(v.k); el.classList.toggle('open', opened.has(v.k)); shape(true); return; }
                    set(redraw, leave);
                };
                el.querySelector('.wc-pick-keep').onclick = e => { e.stopPropagation(); set(redraw, leave); };
                el.querySelector('.wc-pick-out').onclick = e => { e.stopPropagation(); set(leave, redraw); };
                return;
            }
            // The lock/dice: keep or redraw; a left-out one is put back first. A row made here: its pick's.
            const toggle = () => {
                // Locked (itself or the wildcard it's under): a tap unlocks.
                if (el.classList.contains('locked')) { const lk = lockOf(p, map); if (lk) unlock(lk); return; }
                if (el.classList.contains('under') || el.classList.contains('dropped')) return;
                // Nothing to redraw (one option): a tap only puts a left-out one back.
                if (el.classList.contains('no-keep')) { if (leave.has(p.k)) { leave.delete(p.k); paint(); } return; }
                // A row made here: itself (the pick it's under stays kept).
                const t = proxy(v) ? v : p;
                const below = k => { if (chainName.has(k)) { const up = k.slice(0, k.lastIndexOf('>')); return up === t.k || below(up); } for (let x = map.get(k); x && x.parent; x = map.get(x.parent)) if (x.parent === t.k) return true; return false; };
                if (leave.has(p.k)) leave.delete(p.k); else if (redraw.has(t.k)) redraw.delete(t.k);
                // Selected through its rows (one option): off, with everything under it.
                else if (!proxy(v) && auto(p)) [...redraw].forEach(k => { if (below(k)) redraw.delete(k); });
                else {
                    redraw.add(t.k);
                    // A wildcard redrawn takes everything under it: rows under it tapped before go with it (shown so).
                    if (!proxy(v)) [...redraw].forEach(k => { if (k !== t.k && below(k)) redraw.delete(k); });
                }
                paint();
            };
            // The row: a pick cut off opens (or closes) to its full text; otherwise as the lock/dice.
            const text = el.querySelector('.wc-pick-text span'), name = el.querySelector('.wc-pick-text b');
            const cut = () => [name, text].some(x => x.scrollHeight > x.clientHeight + 1);
            // A long press: locked for every image (until a tap unlocks it).
            // The rows are drawn again when it locks: the click that ends the press (on the new row) is let go (heldAt).
            let hold = 0, held = false, sx = 0, sy = 0;
            el.onpointerdown = e => { held = false; sx = e.clientX; sy = e.clientY; clearTimeout(hold); hold = setTimeout(() => { held = true; heldAt = Date.now(); if (!el.classList.contains('dropped') && !el.classList.contains('out') && !el.classList.contains('no-keep')) { lock(p); if (navigator.vibrate) try { navigator.vibrate(15); } catch (x) {} } }, 450); };
            el.onpointermove = e => { if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) clearTimeout(hold); };
            el.onpointerup = el.onpointercancel = el.onpointerleave = () => clearTimeout(hold);
            el.oncontextmenu = e => e.preventDefault();
            el.onclick = () => {
                if (held || Date.now() - heldAt < 800) { held = false; return; }
                if (opened.has(v.k) || cut()) {
                    if (opened.has(v.k)) opened.delete(v.k); else opened.add(v.k);
                    el.classList.toggle('open', opened.has(v.k));
                    shape(true);
                    // The bottom row opened: kept in view.
                    const rowsNow = [...$('wcRerollList').querySelectorAll('.wc-pick')].filter(x => x.offsetHeight);
                    if (opened.has(v.k) && rowsNow[rowsNow.length - 1] === el) requestAnimationFrame(() => requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest' })));
                    return;
                }
                toggle();
            };
            el.querySelector('.wc-pick-keep').onclick = e => { e.stopPropagation(); if (held || Date.now() - heldAt < 800) { held = false; return; } toggle(); };
            el.querySelector('.wc-pick-out').onclick = e => {
                e.stopPropagation();
                if (el.classList.contains('under') && !proxy(v) || el.classList.contains('dropped') || el.classList.contains('no-out')) return;
                if (leave.has(p.k)) leave.delete(p.k); else { leave.add(p.k); redraw.delete(p.k); }
                paint();
            };
        });
        let n = rows.filter(p => tapped(p, map)).length + view.filter(v => proxy(v) && redraw.has(v.k) && !(map.get(v.via) && redrawn(map.get(v.via), map))).length, m = rows.filter(p => leave.has(p.k)).length;
        // A header's wildcards all tapped count once.
        view.filter(h => h.hd).forEach(h => {
            const t = h.kids.filter(q => tapped(q, map)).length, o = h.kids.filter(q => leave.has(q.k)).length;
            if (t === h.kids.length) n -= t - 1;
            if (o === h.kids.length) m -= o - 1;
        });
        // A wildcard selected through its rows counts once (the topmost such).
        const under = (x, p) => { for (let y = x.parent && vmap.get(x.parent); y; y = y.parent && vmap.get(y.parent)) if (y.k === p.k) return true; return false; };
        view.filter(p => !p.hd && auto(p) && !view.some(q => q !== p && !q.hd && auto(q) && under(p, q))).forEach(p => {
            const c = view.filter(x => !x.hd && under(x, p) && (proxy(x) ? redraw.has(x.k) : tapped(x, map))).length;
            if (c) n -= c - 1;
        });
        const la = $('wcLockAll'), tops = cur.picks.filter(p => !p.parent && !p.inner && !p.sceneSlot);
        if (la) la.textContent = tops.length && tops.every(p => lockOf(p, map) === p) ? 'UNLOCK ALL' : 'LOCK ALL';
        const go = $('wcRerollGo');
        // Only locks: to Generate with the image's prompt (the locks keep the picks).
        const locked = !n && !m && cur.picks.some(p => lockOf(p, map));
        go.disabled = !n && !m && !locked;
        go.textContent = n && m ? `REROLL ${n}, LEAVE OUT ${m}` : n ? `REROLL ${n} IN GENERATE` : m ? `LEAVE OUT ${m} IN GENERATE` : locked ? 'GO TO GENERATE' : 'TAP ONE TO REDRAW IT';
        if (window.lucide) lucide.createIcons();
        shape();
    }
    // A name on two lines leaves the pick one; the list shows whole chips only.
    // toggled: a row opened or closed; a list already cut to its height keeps it (the window doesn't change size).
    function shape(toggled) {
        const list = $('wcRerollList');
        if (!list.offsetParent) return;
        list.querySelectorAll('.wc-pick').forEach(el => { el.classList.remove('name2'); if (!el.classList.contains('open')) el.classList.toggle('name2', el.querySelector('.wc-pick-text b').offsetHeight > 27); });
        if (toggled && list.style.maxHeight) return;
        fitWholeRowsSoon(list);
    }
    // The picks to give again: kept wildcards as their chosen option (their own wildcards then picked again unless kept
    // too), {choices} only with nothing redrawn inside, random:: as picked.
    // A kept top-level wildcard with parts inside redrawn (or left out): what it gave with each such part back as its
    // wildcard ("school uniform, __school uniform scenes__"), for Scene optimization to fill (scene.js); null if one can't be
    // found in it (or nothing inside is redrawn).
    function skeleton(p, wc, map) {
        if (p.parent || p.random || p.variant || typeof p.pick !== 'string') return null;
        if (p.bits) {
            const any = p.bits.some((b, j) => b.slot && redraw.has(`${p.k}/${j}`));
            return any ? p.bits.map((b, j) => (b.slot && leave.has(`${p.k}/${j}`) ? '' : b.slot && redraw.has(`${p.k}/${j}`) ? `__${b.name}__` : b.text)).join('') : null;
        }
        // The topmost redrawn / left-out picks inside it, in the order picked (the order their text appears in).
        const under = x => { for (let y = x.parent ? map.get(x.parent) : null; y; y = y.parent ? map.get(y.parent) : null) if (y === p) return true; return false; };
        const top = x => !(x.parent && map.get(x.parent) && map.get(x.parent) !== p && (redrawn(map.get(x.parent), map) || leftOut(map.get(x.parent), map)));
        const parts = wc.picks.filter(x => under(x) && !x.inner && !x.sceneSlot && (redraw.has(x.k) || leave.has(x.k)) && top(x));
        if (!parts.length) return null;
        let out = '', rest = p.pick;
        for (const x of parts) {
            const t = String(x.pick || ''), i = t ? rest.indexOf(t) : -1;
            if (i < 0) return null;
            const name = x.variant ? null : x.name;
            if (redraw.has(x.k) && !name) return null;
            out += rest.slice(0, i) + (leave.has(x.k) ? '' : `__${name}__`);
            rest = rest.slice(i + t.length);
        }
        return out + rest;
    }
    function kept(wc, only) {
        const map = byKey(wc), memo = [];
        const below = p => wc.picks.some(x => { for (let y = x; y; y = y.parent ? map.get(y.parent) : null) if (y.parent === p.k && redrawn(x, map)) return true; return false; });
        wc.picks.forEach(p => {
            if (p.sceneSlot || p.inner) return;
            // Locks: only these, each as kept.
            if (only && !only.has(p.k)) return;
            // Left out: nothing (what's inside it goes with it).
            if (!only && leftOut(p, map)) { if (leave.has(p.k)) { memo.push([p.k, '']); if (!p.random && !p.variant) memo.push(['#tags:' + p.k, []]); } return; }
            if (redrawn(p, map)) return;
            // A row made under it redrawn: given back as that wildcard (the first such down the chain), picked from there.
            const made = [...redraw].filter(k => chainName.has(k) && k.slice(0, k.lastIndexOf('>')) === p.k).sort((a, b) => +a.slice(p.k.length + 1) - +b.slice(p.k.length + 1));
            if (made.length) { memo.push([p.k, `__${chainName.get(made[0])}__`]); return; }
            const sk = skeleton(p, wc, map);
            if (sk && sk.indexOf('__') >= 0) memo.push(['#scene:' + p.k, sk]);
            if (p.vrow) return;
            if (p.random) {
                // Its variant redrawn: the LoRA kept, a variant of it picked again.
                if (p.who && redraw.has(`${p.k}/var`)) memo.push([`${p.k}:lora`, p.who.lora]);
                else {
                    memo.push([p.k, p.pick]);
                    if (p.neg) memo.push([`${p.k}:neg`, p.neg]);
                    if (p.size) memo.push([`${p.k}:size`, p.size]);
                    if (p.who) memo.push([`${p.k}:pick`, p.who]);
                }
            }
            // Scene optimization's text: its redrawn slots as their wildcard again.
            else if (p.bits) {
                // A kept slot with picks inside it redrawn or left out: its text with each as its wildcard again
                // (or taken out); null when one can't be found in it (the slot is redrawn then).
                const innerOf = j => wc.picks.filter(x => x.inner && x.k.startsWith(`${p.k}/${j}>`));
                const inside = (b, j) => {
                    const ins = innerOf(j), mine = new Set(ins.map(x => x.k));
                    const hit = x => redraw.has(x.k) || leave.has(x.k);
                    const top = ins.filter(x => hit(x) && !(() => { for (let y = x.parent && mine.has(x.parent) ? map.get(x.parent) : null; y; y = y.parent && mine.has(y.parent) ? map.get(y.parent) : null) if (hit(y)) return true; return false; })());
                    if (!top.length) return { text: b.text, inner: b.inner };
                    const text = String(b.text || '');
                    top.sort((x, y) => text.indexOf(String(x.pick || '')) - text.indexOf(String(y.pick || '')));
                    let out = '', rest = text;
                    for (const x of top) {
                        const t = String(x.pick || ''), i = t ? rest.indexOf(t) : -1;
                        if (i < 0) return null;
                        out += rest.slice(0, i) + (leave.has(x.k) ? '' : `__${x.name}__`);
                        rest = rest.slice(i + t.length);
                    }
                    const gone = k => top.some(x => k === x.k.slice(`${p.k}/${j}>`.length) || k.startsWith(x.k.slice(`${p.k}/${j}>`.length) + '>'));
                    return { text: out + rest, inner: (b.inner || []).filter(r => !gone(r.k)) };
                };
                const slotOut = j => leave.has(`${p.k}/${j}`), slotNew = (b, j) => redraw.has(`${p.k}/${j}`) || (b.slot && !slotOut(j) && !inside(b, j));
                memo.push([p.k, p.bits.map((b, j) => (b.slot && slotOut(j) ? '' : b.slot && slotNew(b, j) ? `__${b.name}__` : b.slot ? inside(b, j).text : b.text)).join('')]);
                memo.push(['#tags:' + p.k, p.tags || []]);
                // Its kept slots stay rows of their own in the new image's Reroll (redrawn ones are picks of their own).
                memo.push(['#bits:' + p.k, p.bits.map((b, j) => (b.slot && (slotOut(j) || slotNew(b, j)) ? { ...b, slot: false, text: slotOut(j) ? '' : b.text } : b.slot ? { ...b, inner: inside(b, j).inner } : b))]);
            }
            // A choice with something inside redrawn: its options as chosen, picked through again ({2$$__w__}: as many,
            // its kept picks as they were).
            else if (p.variant) {
                if (!below(p)) memo.push([p.k, p.pick]);
                else if (p.wc) memo.push(['#n:' + p.k, wc.picks.filter(x => x.parent === p.k).length]);
                else if (typeof p.raw === 'string') { memo.push([p.k, p.raw]); memo.push(['#raw:' + p.k, true]); }
            }
            else {
                memo.push([p.k, p.choice]); memo.push(['#tags:' + p.k, p.tags || []]);
                // As picked, for Scene optimization's view of the kept picks (scene.js).
                if (!p.parent && typeof p.pick === 'string') memo.push(['#shown:' + p.k, p.pick]);
            }
        });
        return memo;
    }
    function reroll() {
        const wc = cur, map = byKey(wc);
        const names = shown(wc).filter(p => tapped(p, map)).map(label).concat([...redraw].filter(k => chainName.has(k) && !redrawn(map.get(k.slice(0, k.lastIndexOf('>'))) || {}, map)).map(k => chainName.get(k))), out = shown(wc).filter(p => leave.has(p.k)).map(label);
        const mode = MODES.includes(wc.mode) ? wc.mode : (MODES.includes(typeof currentMode !== 'undefined' ? currentMode : '') ? currentMode : 'xl');
        // Nothing redrawn or left out (only locks): no reroll strip, just the prompt in Generate.
        armed = !names.length && !out.length ? null : { mode, memo: kept(wc), keep: shown(wc).filter(p => !proxy(p) && !redrawn(p, map) && !leftOut(p, map) && !lockOf(p, map)).length, names, out };
        saveArmed();
        close();
        if (typeof closeFsModal === 'function') closeFsModal();
        if (typeof switchTab === 'function') switchTab('gen');
        if (typeof setMode === 'function' && typeof currentMode !== 'undefined' && currentMode !== mode) setMode(mode);
        const box = $(`${mode}_prompt`);
        // Forge Couple: the background in the prompt box and each region's text in its own box (made without it: off).
        const text = wc.fc && Array.isArray(wc.fc.regions) ? wc.fc.bg || '' : wc.prompt;
        if ('fc' in wc && window.ForgeCouple && ForgeCouple.restore) ForgeCouple.restore(mode, wc.fc ? wc.fc.regions : null);
        if (box && text != null && box.value !== text) { box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); }
        strip();
    }
    // ---- Locks: picks kept for every image of a tab mode, until unlocked ----
    // bojroWcLocks { mode: { pick key: { name, choice, memo: [[key, value]...] } } }: the pick (with what's under it) as
    // given back; it counts only when that wildcard is in the prompt again.
    const LOCKS = 'bojroWcLocks';
    // Pending rerolls are optional. Explicit locks always survive restarts.
    const ARMED = 'bojroWcArmed', keepOn = () => { try { return localStorage.getItem('bojroKeepGen') === 'true'; } catch (e) { return false; } };
    function saveArmed() { try { if (armed && keepOn()) localStorage.setItem(ARMED, JSON.stringify(armed)); else localStorage.removeItem(ARMED); } catch (e) { } }
    try {
        if (!keepOn()) { localStorage.removeItem(ARMED); }
        else {
            const a = JSON.parse(localStorage.getItem(ARMED) || 'null');
            if (a && MODES.includes(a.mode) && Array.isArray(a.memo) && Array.isArray(a.names)) armed = { mode: a.mode, memo: a.memo, keep: +a.keep || 0, names: a.names, out: Array.isArray(a.out) ? a.out : [] };
        }
    } catch (e) { }
    let heldAt = 0;
    // 23: a wildcard in a mode's prompt box (written there, or called by one written there, a few levels down): the
    // notices under the prompt name only those, so removing a wildcard from the prompt takes it out of them.
    function inPrompt(mode, name) {
        const E = window.WcEngine, P = window.Wildcards && Wildcards._parts, box = $(`${mode}_prompt`);
        if (!E || !P || !box || !name) return true;
        const want = E.nameKey(String(name)), lib = P.lib(), list = (lib && lib.list) || lib || [], seen = new Set();
        // With Forge Couple on, its region boxes count too.
        const FC = window.ForgeCouple, text = FC && FC.promptFor ? FC.promptFor(mode, box.value) : box.value;
        let front = [...E.callsIn(text)];
        for (let d = 0; d < 6 && front.length; d++) {
            if (front.includes(want)) return true;
            const next = [];
            front.forEach(k => { if (seen.has(k)) return; seen.add(k); const w = P.byName(list, k); (w && Array.isArray(w.lines) ? w.lines : []).forEach(l => E.callsIn(l).forEach(c => next.push(c))); });
            front = next;
        }
        return false;
    }
    // The wildcard a lock is for (its pick key's name).
    const lockName = (id, e) => String((e && e.scene) || id || '').split(/[#>\/]/)[0];
    function locksAll() {
        try {
            const saved = JSON.parse(localStorage.getItem(LOCKS) || '{}');
            const locks = {};
            for (const mode of MODES) {
                const group = saved?.[mode];
                if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
                // v3.7 grouped pins by prompt. Convert on read so backups work too.
                if (Array.isArray(group.picks)) {
                    locks[mode] = Object.fromEntries(group.picks
                        .filter(p => typeof p?.key === 'string' && Array.isArray(p.memo))
                        .map(p => [p.key, { name: p.name, choice: p.choice, memo: p.memo }]));
                } else locks[mode] = group;
            }
            return locks;
        } catch { return {}; }
    }
    const locksSave = v => { try { localStorage.setItem(LOCKS, JSON.stringify(v)); } catch (e) {} };
    const modeOf = wc => (MODES.includes(wc && wc.mode) ? wc.mode : (MODES.includes(typeof currentMode !== 'undefined' ? currentMode : '') ? currentMode : 'xl'));
    // The lock a pick is under (itself or a wildcard above it), when it's this same pick.
    // Scene optimization's slot or a pick inside one: the engine key it's locked by on its own.
    const sceneKey = p => (p.sceneSlot ? `${WcEngine.nameKey(p.name)}#1` : p.inner && p.via ? p.k.slice(p.via.length + 1) : null);
    function lockOf(p, map) {
        const L = locksAll()[modeOf(cur)] || {}, sc = Object.values(L).filter(e => e && e.scene);
        for (let x = p; x; x = x.parent ? map.get(x.parent) : null) {
            const e = L[x.k];
            if (e && !e.scene) {
                if (e.choice !== undefined && x.choice !== undefined) {
                    if (e.choice === x.choice) return x;
                } else {
                    const savedPick = e.pick !== undefined ? e.pick : (Array.isArray(e.memo) ? (e.memo.find(([mk]) => mk === x.k) || [])[1] : undefined);
                    if (savedPick !== undefined && x.pick !== undefined && String(savedPick) === String(x.pick)) return x;
                }
            }
            const k = sc.length && sceneKey(x);
            if (k && sc.some(se => se.scene === k && se.text === String(x.pick || ''))) return x;
        }
        return null;
    }
    // A Scene slot or a pick inside one, locked on its own (planned around); locks under it go.
    function lockScene(p, map) {
        const all = locksAll(), m = modeOf(cur), L = all[m] || (all[m] = {});
        const isUnder = x => { for (let y = x; y; y = y.parent ? map.get(y.parent) : null) if (y.parent === p.k) return true; return false; };
        const gone = new Set([sceneKey(p)]);
        cur.picks.forEach(x => { if (isUnder(x)) { redraw.delete(x.k); leave.delete(x.k); const k = sceneKey(x); if (k) gone.add(k); } });
        Object.keys(L).forEach(id => { if (L[id] && gone.has(L[id].scene)) delete L[id]; });
        const k = sceneKey(p), text = String(p.pick || ''), tags = Array.isArray(p.tags) ? p.tags.slice() : [];
        redraw.delete(p.k); leave.delete(p.k);
        L[p.k] = { name: label(p), scene: k, text, tags, memo: [[k, text], ['#tags:' + k, tags]] };
        locksSave(all);
        paint();
        strip();
    }
    // The locked nested picks of a mode, for Scene optimization: [engine key, { text, tags }].
    function sceneLocks(mode) {
        return Object.values(locksAll()[mode] || {}).filter(e => e && e.scene).map(e => [e.scene, { text: String(e.text || ''), tags: Array.isArray(e.tags) ? e.tags : [] }]);
    }
    // What holds a pick's memo: Scene optimization's inner picks and slots go with the pick they're in.
    function holder(p, map) { let x = p; while (x && (x.inner || x.sceneSlot) && x.parent && map.get(x.parent)) x = map.get(x.parent); return x; }
    function lock(p) {
        const map = byKey(cur);
        if ((p.inner || p.sceneSlot) && sceneKey(p) && String(p.pick || '').trim()) return lockScene(p, map);
        const t = holder(p, map);
        if (!t) return;
        const under = new Set([t.k]);
        let grew = true;
        while (grew) { grew = false; cur.picks.forEach(x => { if (x.parent && under.has(x.parent) && !under.has(x.k)) { under.add(x.k); grew = true; } }); }
        const r = redraw, l = leave;
        redraw = new Set(); leave = new Set();
        let memo = [];
        try { memo = kept(cur, under); } finally { redraw = r; leave = l; }
        under.forEach(k => { redraw.delete(k); leave.delete(k); });
        const all = locksAll(), m = modeOf(cur), L = all[m] || (all[m] = {});
        under.forEach(k => { if (k !== t.k) delete L[k]; });
        L[t.k] = { name: label(t), choice: t.choice, ...(t.pick !== undefined ? { pick: t.pick } : {}), memo };
        locksSave(all);
        paint();
        strip();
    }
    function unlock(p) {
        const all = locksAll(), m = modeOf(cur);
        if (all[m]) { delete all[m][p.k]; const k = sceneKey(p); if (k) Object.keys(all[m]).forEach(id => { if (all[m][id] && all[m][id].scene === k) delete all[m][id]; }); if (!Object.keys(all[m]).length) delete all[m]; }
        locksSave(all);
        paint();
        strip();
    }
    // LOCK ALL (every pick of the image) / UNLOCK ALL (every lock of this mode).
    function lockAll() {
        if (!cur) return;
        const map = byKey(cur), tops = cur.picks.filter(p => !p.parent && !p.inner && !p.sceneSlot);
        if (tops.length && tops.every(p => lockOf(p, map) === p)) { const all = locksAll(); delete all[modeOf(cur)]; locksSave(all); paint(); strip(); return; }
        tops.forEach(p => { if (lockOf(p, map) !== p) lock(p); });
    }
    // A generation's locked picks (wildcards.js): their memo, over everything else.
    function lockMemo(mode) {
        const L = locksAll()[mode] || {};
        return Object.values(L).flatMap(x => (x && Array.isArray(x.memo) ? x.memo : []));
    }
    // The strip under the prompt box while armed; the locks' strip (each mode with locks) above it.
    function strip() {
        document.querySelectorAll('.wc-reroll-strip').forEach(e => e.remove());
        // All combinations' count leaves out locked and kept picks.
        if (window.MoreSettings && MoreSettings.paintAllSoon) MoreSettings.paintAllSoon();
        const all = locksAll();
        Object.keys(all).forEach(m => {
            const names = [...new Set(Object.entries(all[m] || {}).filter(([id, x]) => x && inPrompt(m, lockName(id, x))).map(([, x]) => x.name).filter(Boolean))];
            const box = $(`${m}_prompt`), at = box && (box.closest('.wc-box') || box);
            if (!names.length || !at) return;
            const el = document.createElement('div');
            el.className = 'wc-reroll-strip wc-lock-strip';
            el.innerHTML = `<i data-lucide="lock" width="16" height="16"></i><span>Locked: ${esc(names.join(', '))}</span><button type="button" aria-label="Unlock all"><i data-lucide="x" width="18" height="18"></i></button>`;
            el.querySelector('button').onclick = () => { const a = locksAll(); delete a[m]; locksSave(a); strip(); if (cur && !$('wcRerollModal').classList.contains('hidden')) paint(); };
            at.after(el);
        });
        if (window.lucide) lucide.createIcons();
        if (!armed) return;
        const box = $(`${armed.mode}_prompt`), at = box && (box.closest('.wc-box') || box);
        if (!at) return;
        const el = document.createElement('div');
        el.className = 'wc-reroll-strip';
        // Locked picks aren't counted (the lock strip lists them); the first part capitalized.
        const still = n => inPrompt(armed.mode, n), redrawing = armed.names.filter(still), excluding = (armed.out || []).filter(still);
        const parts = (armed.keep ? [`Keeping ${armed.keep} pick${armed.keep === 1 ? '' : 's'}`] : []).concat(redrawing.length ? [`redrawing ${esc(redrawing.join(', '))}`] : [])
            .concat(excluding.length ? [`<b class="wc-out">excluding ${esc(excluding.join(', '))}</b>`] : []);
        if (parts.length) parts[0] = parts[0].replace(/^(<b class="wc-out">)?([a-z])/, (m, b, c) => (b || '') + c.toUpperCase());
        el.innerHTML = `<i data-lucide="lock" width="16" height="16"></i><span>${parts.join(' • ')}</span><button type="button" aria-label="Stop keeping picks"><i data-lucide="x" width="18" height="18"></i></button>`;
        el.querySelector('button').onclick = () => { armed = null; saveArmed(); strip(); };
        const lk = at.nextElementSibling && at.nextElementSibling.classList.contains('wc-lock-strip') ? at.nextElementSibling : null;
        (lk || at).after(el);
        if (window.lucide) lucide.createIcons();
    }
    // A job built while armed (buildJobFromUI(), engine.js): its images keep the picks; with Scene optimization on, the
    // model picks the redrawn ones around them (scene.js).
    function mark(job) {
        if (!armed || !job || job.mode !== armed.mode) return;
        job.reroll = armed.memo;
    }
    // The prompt box emptied (by hand or the trash button) or reset to the default prompt: picks no longer kept.
    function disarm(mode) {
        if (!armed || (mode && armed.mode !== mode)) return;
        armed = null;
        saveArmed();
        strip();
    }
    document.addEventListener('input', e => {
        if (!armed || !e.target || e.target.id !== `${armed.mode}_prompt`) return;
        if (!e.target.value.trim()) disarm(armed.mode);
    }, true);
    // 23: the notices follow the prompt as it's edited.
    let stripSoon = 0;
    document.addEventListener('input', e => {
        if (!e.target || !/^[a-z0-9]+_(prompt|fc\d+)$/.test(e.target.id || '')) return;
        if (!armed && !Object.keys(locksAll()).length) return;
        clearTimeout(stripSoon);
        stripSoon = setTimeout(strip, 300);
    }, true);
    // Every pick kept, as a reroll would give them back (Same seed, same picks, wildcards.js).
    function keepAll(wc) {
        const r = redraw, l = leave;
        redraw = new Set(); leave = new Set();
        try { return kept(tidyPicks(wc)); } catch (e) { return null; } finally { redraw = r; leave = l; }
    }
    window.WcReroll = { saveArmed, disarm, check, open, close, reroll, mark, armed: () => armed, keepAll, _tidy: tidyPicks, picksOfViewed, lockAll, lockMemo, sceneLocks, locks: locksAll, strip };
    // The locks' strip from the start.
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', strip); else setTimeout(strip, 0);
})();
