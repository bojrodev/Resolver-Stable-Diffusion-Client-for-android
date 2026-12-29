// www/js/learnedwords.js
// Learned Words (Config > Prompts, under Wildcards): the words the scene model said
// are clothing (or not), and words set to a kind that isn't clothing (places, held items, time: the labels the library
// checks), saved as bojroWcWear and read by the engine (wcengine.js learnWear()). Each can be given
// another kind or removed; words can be added; CLEAR ALL after a question. The app's own clothing words can't be added
// (they're known already). Search, the Not clothing filter and A-Z / Recently added; your own kinds (+ NEW TYPE in the
// kind picker, a long press edits one), saved as bojroWcWearKinds.
window.LearnedWords = (function () {
    const KEY = 'bojroWcWear', KINDS_KEY = 'bojroWcWearKinds', SORT_KEY = 'bojroLcwSort', SEEN_KEY = 'bojroLcwSeen';
    // Words seen in the window (a dot on the others); none saved yet: all of today's count as seen.
    let seenSet = null;
    const seen = () => {
        if (seenSet) return seenSet;
        let v = null;
        try { v = JSON.parse(localStorage.getItem(SEEN_KEY)); } catch (e) { }
        seenSet = new Set(Array.isArray(v) ? v : Object.keys(words()));
        if (!Array.isArray(v)) markSeen();
        return seenSet;
    };
    function markSeen() {
        seenSet = new Set(Object.keys(words()));
        try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seenSet])); } catch (e) { }
    }
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const NAMES = { undress: 'Takes clothes off', none: 'Other', placein: 'Place (indoor)', placeout: 'Place (outdoor)', background: 'Background', held: 'Held item', time: 'Time of day', hat: 'Headwear', glasses: 'Eyewear', accessory: 'Accessory', facecover: 'Face covering', neckwear: 'Neckwear', outer: 'Outerwear', hoodie: 'Hoodie', top: 'Top', shirt: 'Shirt', wristwear: 'Wristwear', backwear: 'Back-wear',
        sportsbra: 'Sports bra', bra: 'Bra', bikinitop: 'Bikini top', skirt: 'Skirt', pants: 'Pants', panties: 'Underpants', bikinibottom: 'Bikini bottom',
        legwear: 'Legwear', leggings: 'Leggings', shoes: 'Shoes', gloves: 'Gloves', dress: 'Dress', robe: 'Robe / kimono', onepiece: 'One-piece',
        jumpsuit: 'Jumpsuit', bodysuit: 'Bodysuit', leotard: 'Leotard', bikini: 'Bikini', underwear: 'Underwear set', uniform: 'Uniform / outfit', armor: 'Armor', towel: 'Towel', waist: 'Waist' };
    const AREA_NAMES = { head: 'Head', eyes: 'Eyes', face: 'Face', neck: 'Neck', shoulders: 'Shoulders', back: 'Back', arms: 'Arms', wrists: 'Wrists', hands: 'Hands', top: 'Top', bra: 'Chest (underwear)', outer: 'Outer layer',
        waist: 'Waist', bottom: 'Bottom', panties: 'Crotch (underwear)', thighs: 'Thighs', legs: 'Legs', ankles: 'Ankles', feet: 'Feet' };
    const E = () => window.WcEngine;
    const custom = () => (E() && E().customKinds ? E().customKinds() : {});
    const nameOf = k => NAMES[k] || (custom()[k] && custom()[k].name) || k;
    // Not clothing (A-Z, Other last), then clothing A-Z (the app's kinds and yours alike); + NEW TYPE after a line.
    const OTHER = ['background', 'held', 'placein', 'placeout', 'time'];
    const otherKinds = () => OTHER.slice().sort((a, b) => nameOf(a).localeCompare(nameOf(b))).concat(['none']);
    const clothKinds = () => (E() ? E().WEAR_KINDS : Object.keys(NAMES).filter(k => k !== 'none' && !OTHER.includes(k))).concat(Object.keys(custom())).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const kinds = () => otherKinds().concat(clothKinds());
    // The filter chips' groups.
    const GROUPS = [['all', 'All'], ['clothing', 'Clothing'], ['places', 'Places'], ['held', 'Held items'], ['time', 'Time'], ['other', 'Other']];
    const groupOf = k => (k === 'none' ? 'other' : ['placein', 'placeout', 'background'].includes(k) ? 'places' : k === 'held' ? 'held' : k === 'time' ? 'time' : 'clothing');
    // panties and underwear are one label: shown as underwear.
    const labelsOf = (w, k) => [...new Set((E() && E().kindLabels ? E().kindLabels(w, k) : []).map(l => (l === 'panties' ? 'underwear' : l)))];
    // The kind pill's colour, by group.
    const PILL = { clothing: 'lcw-g-clothing', places: 'lcw-g-places', held: 'lcw-g-held', time: 'lcw-g-time', other: 'lcw-g-other' };
    const words = () => (E() ? E().learnedWear() : {});
    // The app's own words that take clothes off (Built-in words).
    const UNDRESS = { nude: 'All clothing • Labels: nude', naked: 'All clothing • Labels: nude', 'completely nude': 'All clothing • Labels: nude', topless: 'Tops, bras, outerwear', bottomless: 'Bottoms, underwear', barefoot: 'Footwear' };
    // The book button: the app's own words shown instead (read-only), until tapped again or the window closes.
    let builtin = false;
    const shown = () => (builtin ? Object.fromEntries(E() && E().builtinWear ? E().builtinWear() : []) : words());
    function toggleBuiltin(on) {
        builtin = on === undefined ? !builtin : !!on;
        $('lcwModal')?.classList.toggle('lcw-builtin', builtin);
        const b = $('lcwBuiltin');
        if (b) { b.classList.toggle('on', builtin); b.setAttribute('aria-pressed', String(builtin)); b.title = b.ariaLabel = builtin ? 'Your words' : 'Built-in words'; }
        if ($('lcwTitle')) $('lcwTitle').textContent = builtin ? 'Built-in Words' : 'Learned Words';
        if ($('lcwSort')) $('lcwSort').disabled = builtin;
        paint();
    }
    const say = t => { if (typeof Toast !== 'undefined') Toast.show({ text: t, duration: 'short' }); };
    function save() {
        try { localStorage.setItem(KEY, JSON.stringify(E().learnedWear())); } catch (e) { }
        paintCount();
    }
    function paintCount() {
        const el = $('cfgLearnedCount');
        if (el) el.textContent = `Learned words (${Object.keys(words()).length})`;
    }
    // Yours can be edited with a long press.
    const opt = (k, sel) => `<option value="${k}"${k === sel ? ' selected' : ''}${custom()[k] ? ' data-hold-fn="lcwEditType"' : ''}>${esc(nameOf(k))}</option>`;
    const options = (sel, withNew) => `<optgroup label="Not clothing">${otherKinds().map(k => opt(k, sel)).join('')}</optgroup><optgroup label="Clothing">${clothKinds().map(k => opt(k, sel)).join('')}</optgroup>`
        + (withNew ? '<option value="__new" data-sep-before="1">+ NEW TYPE</option>' : '');
    const order = () => kinds().concat(['__new']).join(',');
    const picker = (id, sel) => `<select id="${id}" style="display:none;">${options(sel, true)}</select><button type="button" class="model-picker-trigger lcw-kind lcw-pill ${PILL[groupOf(sel)]}" data-target="${id}" data-kind="wear" data-custom-order="${order()}" data-modal-title="Kind" onclick="openModelPicker(this)"><span class="model-picker-trigger-primary">${esc(nameOf(sel))}</span><span class="model-picker-trigger-subtitle hidden"></span></button>`;
    const group = () => { try { const g = localStorage.getItem('bojroLcwGroup'); return GROUPS.some(x => x[0] === g) ? g : 'all'; } catch (e) { return 'all'; } };
    function setGroup(g) { try { localStorage.setItem('bojroLcwGroup', g); } catch (e) { } paint(); }
    const recent = () => { try { return localStorage.getItem(SORT_KEY) === 'recent'; } catch (e) { return false; } };
    // Labels a word gives as its kind, or that it looks like clothing (set to Other).
    function infoOf(n, k) {
        if (k === 'none' && E().knowsWear && E().knowsWear(n)) return '<span class="lcw-flag">Looks like clothing</span>';
        const l = labelsOf(n, k);
        return l.length ? `Labels: ${esc(l.join(', '))}` : '';
    }
    function toggleSort() {
        const r = !recent();
        try { localStorage.setItem(SORT_KEY, r ? 'recent' : 'az'); } catch (e) { }
        say(r ? 'Recently added first' : 'A-Z');
        paint();
    }
    function clearSearch() { const s = $('lcwSearch'); if (s) s.value = ''; paint(); }
    function paint() {
        const list = $('lcwList');
        if (!list) return;
        let g = group(); const sb = $('lcwSort');
        if (sb) { sb.innerHTML = `<i data-lucide="${recent() ? 'clock' : 'arrow-down-a-z'}" width="18" height="18"></i>`; sb.title = sb.ariaLabel = recent() ? 'Sort: Recently added' : 'Sort: A-Z'; }
        const q = (($('lcwSearch') || {}).value || '').trim().toLowerCase();
        $('lcwSearchClear')?.classList.toggle('hidden', !q);
        // Learned in order (the engine keeps them so): Recently added is that order turned round.
        const w = shown(), all = Object.keys(w);
        // The kind chosen has no words now: All.
        if (g !== 'all' && !all.some(n => groupOf(w[n]) === g)) g = 'all';
        // The chips: each group's count (of the search's matches).
        const found = all.filter(n => !q || n.includes(q) || nameOf(w[n]).toLowerCase().includes(q));
        const chips = $('lcwChips');
        if (chips) {
            // Kinds with no words at all: no chip (All always).
            const has = id => id === 'all' || all.some(n => groupOf(w[n]) === id);
            chips.innerHTML = GROUPS.filter(([id]) => has(id)).map(([id, t]) => `<button type="button" class="civ-chip${id === g ? ' on' : ''}" data-g="${id}">${t} ${id === 'all' ? found.length : found.filter(n => groupOf(w[n]) === id).length}</button>`).join('');
            chips.querySelectorAll('[data-g]').forEach(b => { b.onclick = () => setGroup(b.dataset.g); });
        }
        let names = found.filter(n => g === 'all' || groupOf(w[n]) === g);
        names = recent() && !builtin ? names.reverse() : names.sort((a, b) => a.localeCompare(b));
        const old = seen();
        // The word on top (its whole row); its kind, the labels it gives and delete under it.
        // Built-in: the kind as a plain pill, its labels ("Never clothing" for the phrases it never reads as clothing).
        if (builtin) {
            list.innerHTML = names.length ? names.map(n => `<div class="lcw-row" data-w="${esc(n)}"><div class="lcw-top"><span class="lcw-word">${esc(n)}</span></div>
            <div class="lcw-bot"><button type="button" class="model-picker-trigger lcw-kind lcw-pill lcw-ro ${PILL[groupOf(w[n])]}" tabindex="-1" aria-disabled="true"><span class="model-picker-trigger-primary">${esc(w[n] === 'none' ? 'Other' : nameOf(w[n]))}</span></button><span class="lcw-info">${w[n] === 'undress' ? esc(UNDRESS[n] || '') : w[n] === 'none' ? 'Never clothing' : (l => (l.length ? `Labels: ${esc(l.join(', '))}` : ''))(labelsOf(n, w[n]))}</span></div></div>`).join('')
                : `<div class="lcw-empty">${q ? 'No words found.' : 'No words of this kind.'}</div>`;
            list.querySelectorAll('.lcw-row').forEach(row => row.addEventListener('click', () => row.classList.toggle('open')));
            if (window.lucide) lucide.createIcons();
            fit();
            return;
        }
        list.innerHTML = names.length ? names.map((n, i) => `<div class="lcw-row" data-w="${esc(n)}"><div class="lcw-top">${old.has(n) ? '' : '<i class="lcw-new" title="New"></i>'}<span class="lcw-word">${esc(n)}</span></div>
            <div class="lcw-bot">${picker('lcwKind' + i, w[n])}<span class="lcw-info">${infoOf(n, w[n])}</span><button type="button" class="lcw-del" aria-label="Remove ${esc(n)}"><i data-lucide="trash-2" width="17" height="17"></i></button></div></div>`).join('')
            : `<div class="lcw-empty">${q ? 'No words found.' : all.length ? 'No words of this kind.' : 'No words learned yet.'}</div>`;
        list.querySelectorAll('.lcw-row').forEach((row, i) => {
            const w0 = row.dataset.w;
            $('lcwKind' + i).addEventListener('change', e => {
                if (e.target.value === '__new') { e.target.value = w[w0]; openType(null, w0); return; }
                const k = e.target.value;
                E().learnWear({ [w0]: k }); save();
                const pill = row.querySelector('.lcw-pill');
                if (pill) { Object.values(PILL).forEach(c => pill.classList.remove(c)); pill.classList.add(PILL[groupOf(k)]); }
                row.querySelector('.lcw-info').innerHTML = infoOf(w0, k);
                // Moved out of the group shown: the list (and the counts) again.
                if (group() !== 'all' && groupOf(k) !== group()) paint();
                else { const c = $('lcwChips'); if (c) paintChipsOnly(); }
            });
            row.querySelector('.lcw-del').onclick = () => { E().forgetWear([w0]); save(); paint(); };
            // Tap: the whole word and its labels (the row grows); again: one line each.
            row.addEventListener('click', e => { if (e.target.closest('.lcw-pill, .lcw-del')) return; row.classList.toggle('open'); });
        });
        if (window.lucide) lucide.createIcons();
        fit();
    }
    // Whole rows only (as other lists): the list shrinks to the room the window leaves it (flex column), then is cut to
    // whole rows.
    function paintChipsOnly() {
        const w = shown(), q = (($('lcwSearch') || {}).value || '').trim().toLowerCase(), all = Object.keys(w);
        const found = all.filter(n => !q || n.includes(q) || nameOf(w[n]).toLowerCase().includes(q));
        $('lcwChips').querySelectorAll('[data-g]').forEach(b => { const id = b.dataset.g; b.textContent = `${GROUPS.find(x => x[0] === id)[1]} ${id === 'all' ? found.length : found.filter(n => groupOf(w[n]) === id).length}`; });
    }
    function fit() {
        const list = $('lcwList');
        if (!list) return;
        list.style.maxHeight = '';
        const row = list.querySelector('.lcw-row');
        if (!row || list.scrollHeight <= list.clientHeight) return;
        const h = row.offsetHeight + 8;
        list.style.maxHeight = `${Math.max(1, Math.floor((list.clientHeight + 8) / h)) * h - 8}px`;
    }
    function paintAddKind(sel) {
        const add$ = $('lcwAddKind');
        if (!add$) return;
        add$.innerHTML = options(sel || add$.value || 'top', true);
        add$.nextElementSibling && (add$.nextElementSibling.dataset.customOrder = order());
        if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText('lcwAddKind');
    }
    function add() {
        const inp = $('lcwWord'), raw = inp.value.trim();
        if (!raw) return;
        const w = E().plainTag(raw);
        if (!w || /[\d:]/.test(w)) return say('Type a word');
        const before = JSON.stringify(words());
        E().learnWear({ [w]: $('lcwAddKind').value });
        if (JSON.stringify(words()) === before && !(w in words())) return say('The app knows that word already');
        save();
        inp.value = '';
        paint();
    }
    async function clearAll() {
        const n = Object.keys(words()).length;
        if (!n) return;
        const ok = await window.appConfirm(`Remove all ${n} learned word${n === 1 ? '' : 's'}?`, { title: 'Clear All', okText: 'CLEAR', danger: true });
        if (!ok) return;
        E().forgetWear(Object.keys(words()));
        save();
        paint();
    }
    // ---- your own types ----
    const type = { id: null, word: null, areas: new Set() };
    function openType(id, word) {
        const k = id && custom()[id];
        Object.assign(type, { id: k ? id : null, word: word || null, areas: new Set(k ? k.slots : []) });
        $('lcwTypeTitle').textContent = k ? 'Edit Type' : 'New Type';
        $('lcwTypeName').value = k ? k.name : '';
        $('lcwTypeDel').classList.toggle('hidden', !k);
        paintAreas();
        $('lcwTypeModal').classList.remove('hidden');
    }
    function paintAreas() {
        $('lcwTypeAreas').innerHTML = (E().AREAS || Object.keys(AREA_NAMES)).slice().sort((a, b) => (AREA_NAMES[a] || a).localeCompare(AREA_NAMES[b] || b)).map(a => `<button type="button" class="civ-chip${type.areas.has(a) ? ' on' : ''}" data-a="${a}">${AREA_NAMES[a] || a}</button>`).join('');
        $('lcwTypeAreas').querySelectorAll('[data-a]').forEach(b => { b.onclick = () => { const a = b.dataset.a; if (type.areas.has(a)) type.areas.delete(a); else type.areas.add(a); paintAreas(); }; });
    }
    function closeType() { $('lcwTypeModal').classList.add('hidden'); }
    function storeKinds(map) {
        E().setCustomKinds(map);
        try { localStorage.setItem(KINDS_KEY, JSON.stringify(E().customKinds())); } catch (e) { }
        save();
    }
    function saveType() {
        const name = $('lcwTypeName').value.trim().replace(/\s+/g, ' ');
        if (!name) return say('Type a name');
        const map = custom(), taken = Object.keys(NAMES).concat(Object.keys(map).filter(k => k !== type.id)).some(k => nameOf(k).toLowerCase() === name.toLowerCase());
        if (taken) return say('There is a type with that name');
        let id = type.id;
        if (!id) {
            // Letters only (the scene model answers word=kind).
            const base = 'my' + (name.toLowerCase().replace(/[^a-z]/g, '') || 'type');
            id = base;
            for (let n = 0; map[id] || NAMES[id]; n++) id = base + String.fromCharCode(97 + (n % 26)).repeat(1 + Math.floor(n / 26));
        }
        map[id] = { name, slots: [...type.areas] };
        storeKinds(map);
        if (type.word) { E().learnWear({ [type.word]: id }); save(); }
        closeType();
        paintAddKind();
        paint();
    }
    async function deleteType() {
        const id = type.id, map = custom();
        if (!id || !map[id]) return;
        const n = Object.values(words()).filter(k => k === id).length;
        const ok = await window.appConfirm(n ? `Delete ${map[id].name}? Its ${n} word${n === 1 ? '' : 's'} become Other.` : `Delete ${map[id].name}?`, { title: 'Delete Type', okText: 'DELETE', danger: true });
        if (!ok) return;
        delete map[id];
        storeKinds(map);
        closeType();
        paintAddKind($('lcwAddKind') && $('lcwAddKind').value === id ? 'top' : null);
        paint();
    }
    window.lcwEditType = id => openType(id, null);
    function open() {
        const m = $('lcwModal');
        m.classList.remove('hidden');
        if (typeof lockBodyScroll === 'function') lockBodyScroll();
        paintAddKind();
        toggleBuiltin(false);
    }
    function close() {
        const m = $('lcwModal');
        if (m.classList.contains('hidden')) return;
        closeType();
        m.classList.add('hidden');
        markSeen();
        if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
        document.getElementById('thumbMenu')?.remove();
    }
    document.addEventListener('DOMContentLoaded', () => {
        paintCount();
        paintAddKind('top');
        const add$ = $('lcwAddKind');
        if (add$) add$.addEventListener('change', () => { if (add$.value === '__new') { add$.value = 'top'; if (typeof updateModelPickerTriggerText === 'function') updateModelPickerTriggerText('lcwAddKind'); openType(null, null); } });
        const w = $('lcwWord');
        if (w) w.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
        window.addEventListener('resize', () => { const m = $('lcwModal'); if (m && !m.classList.contains('hidden')) fit(); });
    });
    return { open, close, add, clearAll, paint, paintCount, setGroup, toggleBuiltin, toggleSort, clearSearch, openType, closeType, saveType, deleteType, NAMES };
})();
