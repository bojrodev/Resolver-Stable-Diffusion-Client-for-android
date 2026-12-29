// Tag check (Config > Extensions > Tag Autocomplete > "Check tags"): in SDXL / Anima boxes, words not in Tag
// Autocomplete's tag file are red, and a tag with a better-used alias amber; the tag bar offers the fix or swap.
// The tag being typed, LoRAs, wildcards, random:: / style::, ${...}, BREAK / AND and weights are left alone.
(function () {
    const KEY = 'bojroTagCheck';
    const on = () => localStorage.getItem(KEY) === 'true';
    // "Trust LoRA trigger tags": no amber for tags in the trigger words of a LoRA in the box.
    const TRIG_KEY = 'bojroTagCheckTrig';
    const trustTrig = () => localStorage.getItem(TRIG_KEY) !== 'false';
    // "Unknown words in red" and "Better tags in amber" (both on by default).
    const OPT = { unk: 'bojroTagCheckUnk', alt: 'bojroTagCheckAlt' };
    const opt = k => localStorage.getItem(OPT[k]) !== 'false';
    // "Suggest when": how many times the posts the better tag needs (1 = any more).
    const RATIO_KEY = 'bojroTagCheckRatio';
    const ratio = () => { const r = parseFloat(localStorage.getItem(RATIO_KEY)); return r > 1 ? r : 1; };
    const WARN_KEY = 'bojroTagCheckWarn';
    const warnOn = () => localStorage.getItem(WARN_KEY) === 'true';
    // "Autocorrect when leaving the box" (under Unknown words in red, off).
    const AUTO_KEY = 'bojroTagCheckAuto';
    const autoOn = () => localStorage.getItem(AUTO_KEY) === 'true';
    // Known words (added from the tag bar): never red, in any box.
    const KNOWN_KEY = 'bojroTagCheckKnown';
    let known = null;
    function knownSet() {
        if (!known) { try { known = new Set(JSON.parse(localStorage.getItem(KNOWN_KEY) || '[]')); } catch (e) { known = new Set(); } }
        return known;
    }
    const saveKnown = () => { try { localStorage.setItem(KNOWN_KEY, JSON.stringify([...knownSet()])); } catch (e) { } };
    // Tags a swap gave, per box: not offered another swap while still in that box (narrow waist -> small waist doesn't
    // go on to slim).
    const KEPT_KEY = 'bojroTagCheckKept';
    let kept = null, stampN = 0;
    function keptAll() {
        if (!kept) { try { const o = JSON.parse(localStorage.getItem(KEPT_KEY) || '{}'); kept = o && !Array.isArray(o) ? o : {}; } catch (e) { kept = {}; } }
        return kept;
    }
    const saveKept = () => { try { localStorage.setItem(KEPT_KEY, JSON.stringify(keptAll())); } catch (e) { } };
    const keptFor = id => new Set(keptAll()[id] || []);
    function keep(n, id) {
        if (!id) return;
        const all = keptAll(), l = all[id] || (all[id] = []);
        if (!l.includes(n)) { l.push(n); saveKept(); }
    }
    // Forget the box's kept tags no longer in its text.
    function prune(id, t) {
        const all = keptAll(), l = all[id];
        if (!l || !l.length) return;
        const have = new Set(segments(t).map(([a, b]) => norm(t.slice(a, b))));
        const left = l.filter(n => have.has(n));
        if (left.length !== l.length) { if (left.length) all[id] = left; else delete all[id]; saveKept(); }
    }
    // Embedding names (the app's list from boot, and Tag Autocomplete's; a late list redraws the boxes).
    function embeddings() {
        const out = new Set();
        try { if (typeof promptEmbeddingNames !== 'undefined' && promptEmbeddingNames) promptEmbeddingNames.forEach(e => out.add(String(e).toLowerCase())); } catch (e) { }
        if (!out.size) { try { JSON.parse(localStorage.getItem('bojroEmbeddingNames') || '[]').forEach(e => out.add(String(e).toLowerCase())); } catch (e) { } }
        const T = window.TagComplete;
        if (T && T.embeddingNames) T.embeddingNames().forEach(e => out.add(e.toLowerCase()));
        return out;
    }
    // The box's saved default (mode default prompt / negative, or the ADetailer box's own): its tags are never marked.
    function defaultText(ta) {
        const id = ta && ta.id || '', m = /^([a-z0-9]+)_/.exec(id);
        if (!m) return '';
        try {
            if (/_adetailer_\d+_/.test(id)) return localStorage.getItem(`bojro_adetailer_default_${id}`) || '';
            if (!/^[a-z0-9]+_(?:prompt|neg)$/.test(id)) return '';
            const mode = m[1], k = typeof defaultKeyMode === 'function' ? defaultKeyMode(mode) : mode;
            if (/_neg$/.test(id)) return localStorage.getItem(`bojro_custom_default_neg_${k}`) ?? (typeof DEFAULT_NEGATIVE_PROMPTS !== 'undefined' ? DEFAULT_NEGATIVE_PROMPTS[mode] : '') ?? '';
            return localStorage.getItem(`bojro_custom_default_${k}`) ?? (typeof DEFAULT_PROMPTS !== 'undefined' ? DEFAULT_PROMPTS[mode] : '') ?? '';
        } catch (e) { return ''; }
    }
    function defaults(ta) {
        const t = defaultText(ta);
        return new Set(t ? segments(t).map(([a, b]) => norm(t.slice(a, b))) : []);
    }
    const BOX = /^(?:(?:xl|anima|inp|img2img)_(?:fc\d+|(?:adetailer_\d+_)?(?:prompt|neg))|wcEditorText|styleEditPrompt|styleEditNeg|styleFcBg|styleFcR\d+|img2imgPresetEdPrompt|img2imgPresetEdNeg|cfgTrigger|cfgLoraAdditionalNegative|lvTrigger|lvNegative)$/;
    // A LoRA's trigger words box: never red; amber only with Trust LoRA trigger tags off.
    const TRIG_BOX = /^(?:cfgTrigger|lvTrigger)$/;
    const norm = s => String(s || '').replace(/^@/, '').replace(/\\(.)/g, '$1').replace(/_/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
    const wordKey = w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    // Words in other scripts (Japanese, say) aren't checked: the tag files are romanised.
    const LATIN = /^[\u0000-\u024f]+$/;

    // Index of the loaded tag file, built in slices so the app stays responsive: tag -> row, word -> most posts,
    // alias -> rows, words by length.
    let src = null, idx = null, building = null;
    function index(tags) {
        return new Promise(done => {
            const names = new Map(), words = new Map(), byAlias = new Map(), n = tags.names.length;
            const addWords = (s, c) => s.split(' ').forEach(w => { const k = wordKey(w); if (k && !(words.get(k) >= c)) words.set(k, c); });
            let i = 0;
            const step = () => {
                const end = Math.min(n, i + 8000);
                for (; i < end; i++) {
                    const nm = norm(tags.names[i]);
                    if (!nm) continue;
                    const c = tags.counts[i] || 0;
                    if (!names.has(nm) || c > tags.counts[names.get(nm)]) names.set(nm, i);
                    addWords(nm, c);
                    const al = tags.aliases[i];
                    if (al) al.split(',').forEach(a => {
                        const k = norm(a);
                        if (!k) return;
                        addWords(k, 0);
                        const l = byAlias.get(k);
                        if (l) l.push(i); else byAlias.set(k, [i]);
                    });
                }
                if (i < n) return setTimeout(step, 0);
                const byLen = [];
                words.forEach((c, w) => { (byLen[w.length] || (byLen[w.length] = [])).push(w); });
                done({ tags, names, words, byAlias, byLen });
            };
            step();
        });
    }
    // The index, or null while it loads or builds (the boxes redraw when it's ready).
    function ready() {
        const T = window.TagComplete;
        if (!T || !T.data) return null;
        const t = T.data(true);
        if (t && idx && idx.tags === t) return idx;
        if (!building) {
            building = Promise.resolve(t || T.data()).then(x => {
                if (!x || x === src) return;
                src = x;
                return index(x).then(I => { if (src === x) { idx = I; stampN++; if (window.PromptColors) PromptColors.refresh(); } });
            }).catch(() => { }).then(() => { building = null; });
        }
        return null;
    }

    // Category numbers as kinds: Danbooru's, and the e621 ones in merged files (7 general, 8 artist ...).
    const KIND = { 0: 'general', 1: 'artist', 3: 'copyright', 4: 'character', 5: 'meta', 7: 'general', 8: 'artist', 10: 'copyright', 11: 'character', 12: 'species', 13: 'invalid', 14: 'meta', 15: 'lore' };
    const kindOf = c => KIND[parseInt(c, 10)] || String(c);
    const DAN = { general: 0, artist: 1, copyright: 3, character: 4, meta: 5 };
    const danCat = c => (kindOf(c) in DAN ? DAN[kindOf(c)] : c);
    // A better-used linked tag for n (same kind, by the threshold; any, if n is only an alias): { name, count, cat }.
    function better(I, n, ks) {
        if (ks && ks.has(n)) return null;
        const T = I.tags, own = I.names.get(n), base = own === undefined ? -1 : T.counts[own], r = ratio();
        const cands = (I.byAlias.get(n) || []).slice();
        if (own !== undefined && T.aliases[own]) T.aliases[own].split(',').forEach(a => { const j = I.names.get(norm(a)); if (j !== undefined) cands.push(j); });
        let best = null;
        const ok = j => norm(T.names[j]) !== n && (own === undefined || (kindOf(T.cats[j]) === kindOf(T.cats[own]) && T.counts[j] > base && T.counts[j] >= base * r));
        cands.forEach(j => { if (ok(j) && (best === null || T.counts[j] > T.counts[best])) best = j; });
        return best === null ? null : { name: T.names[best], count: T.counts[best], cat: T.cats[best] };
    }

    // Words of the trigger words of the LoRAs in the text (out), and their whole tags (out.tags).
    function triggerWords(t) {
        const out = new Set(), LM = window.LoraManager;
        out.tags = new Set();
        [...String(t).matchAll(/<(?:lora|lyco):([^:>]+)/gi)].forEach(m => {
            const alias = m[1].toLowerCase(), l = LM && (LM.allLoras || []).find(x => String(LM.resolveTagIdentifier ? LM.resolveTagIdentifier(x) : x.alias).toLowerCase() === alias);
            const c = typeof loraConfigs !== 'undefined' && loraConfigs[l ? l.name : m[1]];
            if (c && c.trigger) {
                norm(c.trigger).split(/[ ,()\[\]{}|:]+/).forEach(w => { const k = wordKey(w); if (k) out.add(k); });
                String(c.trigger).split(/[,\n|{}()\[\]]+/).forEach(x => { const k = norm(x.replace(/:\s*-?\d*\.?\d+\s*$/, '')); if (k) out.tags.add(k); });
            }
        });
        return out;
    }

    // The tags of t as [start, end], after blanking what's left alone (comment lines, <...>, wildcards, tokens, weights).
    function segments(t) {
        const c = t.split('');
        const blank = (a, b) => { for (let i = a; i < b; i++) c[i] = '\u0001'; };
        const each = (re, f) => { let m; re.lastIndex = 0; while ((m = re.exec(t))) { (f || blank)(m.index, m.index + m[0].length, m); if (!m[0].length) re.lastIndex++; } };
        each(/^[ \t]*#.*$/gm);
        each(/<[^<>\n]*>/g);
        each(/__[^,\n]*?__/g);
        each(/\b(?:BREAK|AND)\b/g);
        each(/(?:(?:random|order)::(?:group::)?|style::)[^,\n<>{}|]*/gi);
        each(/\$\{[^}\n]*\}/g);
        each(/(?:^|[{|])\s*\d*(?:\.\d+)?\s*(?:::|-?\d*\$\$)/g, (a, b, m) => blank(a + (/^[{|]/.test(m[0]) ? 1 : 0), b));
        each(/:\s*-?\d*\.?\d+/g);
        const out = [];
        let a = -1;
        for (let i = 0; i <= c.length; i++) {
            // An escaped bracket is part of the tag: name \(series\).
            const d = i === c.length || (/[,\n|{}()\[\]<>:\u0001]/.test(c[i]) && !(/[()\[\]]/.test(c[i]) && t[i - 1] === '\\'));
            if (!d && a < 0) a = i;
            if (d && a >= 0) {
                let s = a, e = i;
                while (s < e && /\s/.test(t[s])) s++;
                while (e > s && /\s/.test(t[e - 1])) e--;
                if (e > s) out.push([s, e]);
                a = -1;
            }
        }
        return out;
    }

    // The { | } choice a position is in: "" outside any, else each group's start and choice number, outermost first.
    function choiceAt(t, pos) {
        const st = [];
        for (let i = 0; i < pos && i < t.length; i++) {
            const ch = t[i];
            if (t[i - 1] === '\\') continue;
            if (ch === '{') st.push([i, 0]);
            else if (ch === '}') st.pop();
            else if (ch === '|' && st.length) st[st.length - 1][1]++;
        }
        return st.map(g => g[0] + ':' + g[1]).join('/');
    }
    // The better tag is already in the box (any brackets or weight) where it goes in with the tag at a: outside any
    // { | }, or in the same choice (or one around it). Then the tag isn't amber: swapping would only repeat it.
    function inBox(t, segs, a, name) {
        const want = norm(name), ka = choiceAt(t, a);
        return segs.some(([s, e]) => {
            if (norm(t.slice(s, e).replace(/:\s*-?\d*\.?\d+\s*$/, '')) !== want) return false;
            const kb = choiceAt(t, s);
            return kb === '' || kb === ka || ka.startsWith(kb + '/');
        });
    }
    // Marks for t: [start, end, 'unk' | 'alt'], leaving out the tag at caret (null: none).
    function marks(t, caret, ta) {
        const I = ready();
        if (!I || !t) return [];
        const trig = triggerWords(t), out = [], emb = embeddings(), def = defaults(ta);
        if (ta && ta.id) prune(ta.id, t);
        const ks = ta && ta.id ? keptFor(ta.id) : null;
        const trigBox = !!(ta && TRIG_BOX.test(ta.id || '')), useUnk = opt('unk') && !trigBox, useAlt = opt('alt') && !(trigBox && trustTrig());
        const kn = knownSet(), anima = !!(ta && window.TagComplete && TagComplete.archOf && TagComplete.archOf(ta) === 'anima');
        const segs = segments(t);
        segs.forEach(([a, b]) => {
            if (caret != null && caret >= a && caret <= b) return;
            const raw = t.slice(a, b), n = norm(raw);
            // Anima: more than six words is a sentence, not a tag.
            if (anima && n.split(' ').length > 6) return;
            if (!n || /^[\d.\s-]+$/.test(n) || emb.has(raw.toLowerCase()) || emb.has(n) || emb.has(n.replace(/ /g, '_')) || def.has(n)) return;
            if (I.names.has(n) || I.byAlias.has(n)) { const bt = useAlt && !(trustTrig() && trig.tags.has(n)) && better(I, n, ks); if (bt && !inBox(t, segs, a, bt.name)) out.push([a, b, 'alt']); return; }
            // Word by word: only the words never seen are red.
            if (!useUnk) return;
            const re = /[^\s_]+/g;
            let m;
            while ((m = re.exec(raw))) {
                const k = wordKey(norm(m[0]));
                if (k && LATIN.test(k) && !I.words.has(k) && !trig.has(k) && !kn.has(k)) out.push([a + m.index, a + m.index + m[0].length, 'unk']);
            }
        });
        return out;
    }
    function swapAt(t, pos, ta) {
        const I = ready();
        if (!I || !opt('alt') || (ta && TRIG_BOX.test(ta.id || '') && trustTrig())) return null;
        const seg = segments(t).find(([a, b]) => pos >= a && pos <= b);
        if (!seg) return null;
        const n = norm(t.slice(seg[0], seg[1]));
        if (!(I.names.has(n) || I.byAlias.has(n)) || (trustTrig() && triggerWords(t).tags.has(n)) || defaults(ta).has(n)) return null;
        const bt = better(I, n, ta && ta.id ? keptFor(ta.id) : null);
        if (bt && inBox(t, segments(t), seg[0], bt.name)) return null;
        return bt ? Object.assign({ a: seg[0], b: seg[1], from: t.slice(seg[0], seg[1]) }, bt) : null;
    }
    // Spelling fix: the closest known word (1 edit up to 4 letters, else 2; swapped letters count as 1), most used on a tie.
    function dist(a, b, max) {
        const m = a.length, n = b.length;
        if (Math.abs(m - n) > max) return max + 1;
        let p2 = null, p = Array.from({ length: n + 1 }, (_, j) => j);
        for (let i = 1; i <= m; i++) {
            const c = [i];
            let low = i;
            for (let j = 1; j <= n; j++) {
                let v = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
                if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
                c[j] = v;
                if (v < low) low = v;
            }
            if (low > max) return max + 1;
            p2 = p; p = c;
        }
        return p[n];
    }
    // The closest words; among those, in order: one of your known words; the typed word with two neighbouring letters
    // swapped (the commonest slip: drak -> dark, gril -> girl) unless the most used has 10x its posts (graen -> green,
    // not the name garen); the most used. sure (autocorrect): only a clear one (with no single known word or swap, the
    // most used needs 10x the posts of the next) and a tag word with at least 1,000 posts (no rare names or aliases).
    const swapped = (w, x) => {
        if (w.length !== x.length) return false;
        let i = 0;
        while (i < w.length && w[i] === x[i]) i++;
        return i < w.length - 1 && w[i] === x[i + 1] && w[i + 1] === x[i] && w.slice(i + 2) === x.slice(i + 2);
    };
    // Answers kept until the tag file, the known words or the threshold change (stampN), as each costs a few ms.
    let fixMemo = new Map(), fixMemoAt = -1;
    function fixWord(I, w, sure) {
        if (fixMemoAt !== stampN || fixMemo.size > 2000) { if (fixMemoAt !== stampN) { nearMemo = new Map(); tagMemo.clear(); } fixMemo = new Map(); fixMemoAt = stampN; }
        if (!w) return null;
        const key = (sure ? '1' : '0') + w;
        if (!fixMemo.has(key)) fixMemo.set(key, fixWordRaw(I, w, sure));
        return fixMemo.get(key);
    }
    // Every word within reach (1 edit up to 4 letters, else 2), with its distance; known words marked k.
    let nearMemo = new Map();
    function near(I, w) {
        if (fixMemoAt !== stampN) fixWord(I, '', false);
        if (nearMemo.has(w)) return nearMemo.get(w);
        const out = [];
        if (w.length >= 3) {
            const max = w.length <= 4 ? 1 : 2, kn = knownSet();
            const look = (x, k) => {
                if (x === w || (x[0] !== w[0] && x[0] !== w[1] && max === 1)) return;
                const d = dist(w, x, max);
                if (d <= max) out.push({ x, k, d, c: k ? 0 : I.words.get(x) || 0 });
            };
            for (let L = w.length - max; L <= w.length + max; L++) (I.byLen[L] || []).forEach(x => { if (!kn.has(x)) look(x, false); });
            kn.forEach(x => { if (Math.abs(x.length - w.length) <= max) look(x, true); });
        }
        if (nearMemo.size > 2000) nearMemo = new Map();
        nearMemo.set(w, out);
        return out;
    }
    function fixWordRaw(I, w, sure) {
        const all = near(I, w);
        if (!all.length) return null;
        const bd = Math.min(...all.map(o => o.d)), cands = all.filter(o => o.d === bd);
        const common = o => !sure || o.c >= 1000;
        const pick = list => {
            const s = list.slice().sort((p, q) => q.c - p.c);
            if (s.length === 1) return common(s[0]) ? s[0].x : null;
            if (!sure) return s[0].x;
            return common(s[0]) && s[0].c >= 10 * s[1].c ? s[0].x : null;
        };
        const known = cands.filter(o => o.k);
        if (known.length) return known.length === 1 || !sure ? known[0].x : null;
        const top = Math.max(...cands.map(o => o.c)), sw = cands.filter(o => swapped(w, o.x) && o.c * 10 >= top);
        if (sw.length) return pick(sw);
        return pick(cands);
    }
    // Posts of a tag or alias, or -1 if it isn't one.
    function tagPosts(I, n) {
        const c = I.tags.counts;
        if (I.names.has(n)) return c[I.names.get(n)] || 0;
        const l = I.byAlias.get(n);
        return l ? Math.max(...l.map(i => c[i] || 0)) : -1;
    }
    // Fixes for the red words of one tag of two or more words, found together: the close matches that make the whole
    // tag a real tag (nearest first, then most posts; drak hair -> dark hair). sure: only one such tag, or 10x the posts
    // of the next with at least 100. reds: [[start, end]] in raw. Returns one fix per red word, or null.
    const tagMemo = new Map();
    function fixInTag(I, raw, reds, sure) {
        if (!reds.length || reds.length > 2 || !/[\s_]/.test(raw.trim())) return null;
        if (fixMemoAt !== stampN) fixWord(I, '', false);
        const key = (sure ? '1' : '0') + raw + '\u0001' + reds.map(r => r.join('-')).join(',');
        if (tagMemo.has(key)) return tagMemo.get(key);
        const cores = reds.map(([a, b]) => {
            const w = raw.slice(a, b), lead = w.match(/^[^\p{L}\p{N}]*/u)[0].length, tail = w.match(/[^\p{L}\p{N}]*$/u)[0].length;
            return [a + lead, b - tail, wordKey(norm(w))];
        });
        // Too many pairs to try: each word's full list with the other word's closest matches only, both ways.
        const size = ls => ls.reduce((p, l) => p * l.length, 1);
        const full = cores.map(c => near(I, c[2])), best = full.map(l => { const bd = Math.min(...l.map(o => o.d)); return l.filter(o => o.d === bd); });
        const sets = size(full) <= 2000 ? [full] : full.map((l, i) => best.map((x, j) => j === i ? l : x));
        const hits = [], seen = new Set();
        const walk = (lists, i, picks, d) => {
            if (i === lists.length) {
                const id = picks.join('\u0001');
                if (seen.has(id)) return;
                seen.add(id);
                let t = raw;
                for (let j = cores.length - 1; j >= 0; j--) t = t.slice(0, cores[j][0]) + picks[j] + t.slice(cores[j][1]);
                const c = tagPosts(I, norm(t));
                if (c >= 0) hits.push({ picks: picks.slice(), d, c });
                return;
            }
            lists[i].forEach(o => { picks.push(o.x); walk(lists, i + 1, picks, d + o.d); picks.pop(); });
        };
        if (full.every(l => l.length)) sets.forEach(ls => { if (size(ls) <= 4000) walk(ls, 0, [], 0); });
        let res = null;
        if (hits.length) {
            const bd = Math.min(...hits.map(h => h.d)), s = hits.filter(h => h.d === bd).sort((p, q) => q.c - p.c);
            if (!sure || s.length === 1 || (s[0].c >= 100 && s[0].c >= 10 * s[1].c)) res = s[0].picks;
        }
        if (tagMemo.size > 2000) tagMemo.clear();
        tagMemo.set(key, res);
        return res;
    }
    // Fixes for a box's red words: by tag where the whole tag can be made real, else word by word. [[start, end, fix]].
    function fixesFor(I, t, ms, sure) {
        const out = [];
        segments(t).forEach(([a, b]) => {
            const in_ = ms.filter(m => m[0] >= a && m[1] <= b);
            if (!in_.length) return;
            const byTag = fixInTag(I, t.slice(a, b), in_.map(m => [m[0] - a, m[1] - a]), sure);
            in_.forEach((m, j) => {
                const fx = byTag ? byTag[j] : fixWord(I, wordKey(norm(t.slice(m[0], m[1]))), sure);
                if (fx) out.push([m[0], m[1], fx]);
            });
        });
        return out;
    }
    // Autocorrect on leaving a box: each red word with one clear fix; the app's UNDO bar puts the box back.
    let snackTimer = 0;
    function autocorrect(ta) {
        const I = idx && ready();
        if (!I || !autoOn() || !opt('unk') || !forBox(ta) || TRIG_BOX.test(ta.id || '')) return;
        const was = ta.value, fixes = [];
        // At most 30 red words looked at per leave, so a long pasted text doesn't hold the app up.
        fixesFor(I, was, marks(was, null, ta).filter(m => m[2] === 'unk').slice(0, 30), true).forEach(([a, b, fx]) => {
            const word = was.slice(a, b), m = [a, b];
            // The word's own punctuation stays around the fix, written as the tag file has it (tags are lower case).
            const lead = word.match(/^[^\p{L}\p{N}]*/u)[0], tail = word.match(/[^\p{L}\p{N}]*$/u)[0];
            fixes.push([m[0], m[1], lead + fx + tail, word]);
        });
        if (!fixes.length) return;
        let t = was;
        fixes.slice().reverse().forEach(([a, b, s]) => { t = t.slice(0, a) + s + t.slice(b); });
        const put = v => { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); };
        put(t);
        const text = fixes.slice(0, 3).map(f => `${f[3]} → ${f[2]}`).join(', ') + (fixes.length > 3 ? ', …' : '');
        document.querySelectorAll('.wc-snack').forEach(e => e.remove());
        clearTimeout(snackTimer);
        const el = document.createElement('div');
        el.className = 'wc-snack';
        el.innerHTML = '<span></span><button type="button">UNDO</button>';
        el.querySelector('span').textContent = `Autocorrected ${text}`;
        el.querySelector('button').onclick = () => { el.remove(); if (ta.value === t) put(was); };
        document.body.appendChild(el);
        snackTimer = setTimeout(() => el.remove(), 6000);
    }
    document.addEventListener('focusout', e => { const ta = e.target; if (ta && ta.tagName === 'TEXTAREA') try { autocorrect(ta); } catch (x) { } }, true);
    // Tag bar chips for the cursor's tag: the swap, or for a red word "+ Add" and the fix (not while it's typed).
    function chipsAt(t, pos, ta) {
        const out = [], sw = swapAt(t, pos, ta);
        if (sw) out.push(Object.assign({ type: 'swap' }, sw));
        const I = idx && ready();
        if (!I || sw || (ta && ta._tcEdit) || !opt('unk') || (ta && TRIG_BOX.test(ta.id || ''))) return out;
        const seg = segments(t).find(([a, b]) => pos >= a && pos <= b);
        if (!seg) return out;
        const um = marks(t, null, ta).filter(m => m[2] === 'unk' && m[0] >= seg[0] && m[1] <= seg[1]);
        if (!um.length) return out;
        const m = um.find(x => pos >= x[0] && pos <= x[1]) || um[0], word = t.slice(m[0], m[1]), k = wordKey(norm(word));
        out.push({ type: 'known', word: k });
        const f = fixesFor(I, t, um, false).find(x => x[0] === m[0]), fx = f && f[2];
        if (fx) out.push({ type: 'fix', a: m[0], b: m[1], from: word, name: fx, count: 0 });
        return out;
    }
    function addKnown(w) {
        const k = wordKey(norm(w));
        if (!k) return;
        knownSet().add(k); saveKnown(); stampN++; paint();
        if (window.PromptColors) PromptColors.refresh();
    }
    function clearKnown() {
        knownSet().clear(); saveKnown(); stampN++; paint();
        if (window.PromptColors) PromptColors.refresh();
    }
    function removeKnown(w) {
        knownSet().delete(w); saveKnown(); stampN++; paint();
        if (window.PromptColors) PromptColors.refresh();
    }
    // Known Words window (Config > MANAGE): search, a bin per word, ADD and CLEAR ALL.
    const $ = id => document.getElementById(id);
    const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    function paintKnown() {
        const list = $('tkwList');
        if (!list) return;
        const q = norm(($('tkwSearch') || {}).value || ''), all = [...knownSet()].sort((a, b) => a.localeCompare(b));
        $('tkwSearchClear')?.classList.toggle('hidden', !q);
        const shown = q ? all.filter(w => w.includes(q)) : all;
        list.innerHTML = shown.length ? shown.map(w => `<div class="lcw-row tkw-row" data-w="${escH(w)}"><div class="lcw-top"><span class="lcw-word">${escH(w)}</span><button type="button" class="lcw-del" aria-label="Remove ${escH(w)}"><i data-lucide="trash-2" width="17" height="17"></i></button></div></div>`).join('')
            : `<div class="lcw-empty">${q ? 'No words found.' : 'No known words yet.'}</div>`;
        list.querySelectorAll('.tkw-row').forEach(r => { r.querySelector('.lcw-del').onclick = () => { removeKnown(r.dataset.w); paintKnown(); }; });
        if (window.lucide) lucide.createIcons();
        const t = $('tkwTitle'); if (t) t.textContent = `Known Words (${all.length})`;
    }
    function openKnown() {
        const m = $('tkwModal'); if (!m) return;
        m.classList.remove('hidden');
        if (typeof lockBodyScroll === 'function') lockBodyScroll();
        const s = $('tkwSearch'); if (s) s.value = '';
        paintKnown();
    }
    function closeKnown() {
        const m = $('tkwModal'); if (!m || m.classList.contains('hidden')) return;
        m.classList.add('hidden');
        if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
    }
    // ADD: each word of what's typed (words are checked one at a time, so "two words" is two known words).
    function addKnownTyped() {
        const i = $('tkwWord');
        if (!i) return;
        const ws = norm(i.value).split(/[\s,]+/).map(wordKey).filter(Boolean);
        if (!ws.length) return;
        ws.forEach(w => knownSet().add(w)); saveKnown(); stampN++; paint();
        if (window.PromptColors) PromptColors.refresh();
        i.value = ''; paintKnown();
    }
    async function clearKnownAsk() {
        if (!knownSet().size) return;
        if (!(await window.appConfirm('All your known words go, and they show in red again.', { title: 'Clear Known Words?', okText: 'CLEAR', danger: true }))) return;
        clearKnown(); paintKnown();
    }
    // "Warn before generating": a toast naming the unknown words in the prompt, Forge Couple regions and negative.
    function warn(mode) {
        if (!on() || !warnOn() || !opt('unk')) return;
        const words = [];
        const boxes = [document.getElementById(`${mode}_prompt`), document.getElementById(`${mode}_neg`)];
        if (window.ForgeCouple && ForgeCouple.isOn && ForgeCouple.isOn(mode)) {
            boxes.push(...document.querySelectorAll(`textarea[id^="${mode}_fc"]`));
        }
        boxes.forEach(ta => {
            if (!ta || !forBox(ta)) return;
            marks(ta.value, null, ta).forEach(m => { if (m[2] === 'unk') { const w = ta.value.slice(m[0], m[1]); if (!words.includes(w)) words.push(w); } });
        });
        if (!words.length || typeof Toast === 'undefined') return;
        const list = words.slice(0, 5).join(', ') + (words.length > 5 ? ', …' : '');
        Toast.show({ text: `${words.length} unknown word${words.length === 1 ? '' : 's'}: ${list}`, duration: 'long' });
    }
    const forBox = ta => !!ta && on() && BOX.test(ta.id || '') && !!(window.TagComplete && TagComplete.isOn && TagComplete.isOn()) && /^(?:xl|anima)$/.test(TagComplete.archOf(ta));
    function paint() {
        const sub = document.getElementById('tacCheckSubRows'), row = document.getElementById('tacCheckTrigRow');
        if (sub) sub.classList.toggle('hidden', !on());
        if (row) row.classList.toggle('hidden', !opt('alt'));
        const sw = (id, v) => { const e = document.getElementById(id); if (e) e.checked = v; };
        sw('cfgTagCheckTrigSwitch', trustTrig());
        sw('cfgTagCheckUnkSwitch', opt('unk'));
        sw('cfgTagCheckAltSwitch', opt('alt'));
        sw('cfgTagCheckWarnSwitch', warnOn());
        sw('cfgTagCheckAutoSwitch', autoOn());
        document.getElementById('tacCheckAutoRow')?.classList.toggle('hidden', !opt('unk'));
        const sel = document.getElementById('cfgTagCheckRatio');
        if (sel) { sel.value = String(ratio()); if (typeof updateModelPickerTriggerText === 'function') try { updateModelPickerTriggerText('cfgTagCheckRatio'); } catch (e) { } }
        const kr = document.getElementById('tacKnownRow'), kc = document.getElementById('tacKnownCount'), n = knownSet().size;
        if (kr) kr.classList.toggle('hidden', !opt('unk'));
        if (kc) kc.textContent = n ? `${n} known word${n === 1 ? '' : 's'}` : 'No known words';
    }
    function setOpt(k, v) {
        try { localStorage.setItem(OPT[k], v ? 'true' : 'false'); } catch (e) { }
        paint();
        stampN++;
        if (window.PromptColors) PromptColors.refresh();
    }
    function setRatio(v) {
        try { localStorage.setItem(RATIO_KEY, String(v)); } catch (e) { }
        stampN++;
        if (window.PromptColors) PromptColors.refresh();
    }
    function setWarn(v) { try { localStorage.setItem(WARN_KEY, v ? 'true' : 'false'); } catch (e) { } }
    function setAuto(v) { try { localStorage.setItem(AUTO_KEY, v ? 'true' : 'false'); } catch (e) { } }
    function setTrig(v) {
        try { localStorage.setItem(TRIG_KEY, v ? 'true' : 'false'); } catch (e) { }
        stampN++;
        if (window.PromptColors) PromptColors.refresh();
    }
    function set(v) {
        try { localStorage.setItem(KEY, v ? 'true' : 'false'); } catch (e) { }
        paint();
        if (v) ready();
        if (window.PromptColors) PromptColors.refresh();
    }
    // Built in the background a few seconds after start, so the first colors don't wait for it.
    function warm() { if (on() && window.TagComplete && TagComplete.isOn && TagComplete.isOn()) ready(); }
    const idle = f => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 3000 }) : setTimeout(f, 0));
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(() => idle(warm), 4000));
    else setTimeout(() => idle(warm), 4000);
    window.TagCheck = { danCat, on, set, setOpt, setRatio, setWarn, setAuto, autocorrect, addKnown, clearKnown, removeKnown, openKnown, closeKnown, paintKnown, addKnownTyped, clearKnownAsk, fixWord: (w, sure) => idx && fixWord(idx, w, sure), fixInTag: (raw, sure) => { const I = idx; if (!I) return null; const ms = marks(raw, null, null).filter(m => m[2] === 'unk'); const f = fixesFor(I, raw, ms, sure); let t = raw; f.slice().reverse().forEach(([a, b, x]) => { t = t.slice(0, a) + x + t.slice(b); }); return t; }, chipsAt, warn, warm, setTrig, defaultText, paint, forBox, keep: (n, id) => { keep(norm(n), id); stampN++; }, stamp: () => stampN, marks, swapAt, ready, _segments: segments };
})();
