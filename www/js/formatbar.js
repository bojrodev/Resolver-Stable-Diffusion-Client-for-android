// Formatting bar (Config > Interface > Show formatting bar, off by default): a row under each prompt / negative box,
// above its LoRA sliders, that works on the selection, or on the tag the cursor is in: ( ) [ ] { } wrap or unwrap,
// | adds a choice separator, __ makes or unmakes a wildcard, ▼ / ▲ change the weight by 0.1 (LoRA tags too), the box
// between them shows the weight and resets it to 1, the bin deletes the tag (held: undoes the bar's last change). Forge Couple's region boxes get one
// too. The buttons for what the tag already has ((), [], {}, |, __) light up in the tab's colour. Inside { } they work on
// the option at the cursor; inside [cat|dog] the [ ] button adds | (| never splits a word). ~ is off on LoRA tags,
// wildcards and random:: tokens, ( ) [ ] on random:: tokens.
// Held: the arrows repeat; ( ) / [ ] take off the brackets around the cursor; ~ takes every ~ off the tag; __ lists the
// wildcards to insert. Also, each with its own switch: ADetailer passes (fewer buttons), the LoRA / variant / style
// editors, and the wildcard editor's text.
(function () {
    const MODES = ['xl', 'flux', 'qwen', 'anima', 'krea', 'inp'];
    const KEY = 'bojroFormatBar';
    const TRIG = 'bojroFormatBarTriggers'; // deleting a LoRA tag also removes its trigger words (on unless 'false')
    const on = () => { try { return localStorage.getItem(KEY) === 'true'; } catch (e) { return false; } };
    const ls = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const step = () => (ls('bojroFormatStep') === '0.05' ? 0.05 : 0.1);
    // Boxes outside the generation tabs: [switch, buttons] (null buttons: all of them).
    const SHORT = ['paren', 'square', 'down', 'reset', 'up', 'del'];
    const NEGS = ['paren', 'square', 'tilde', 'down', 'reset', 'up', 'del'];
    const PLACE = { ad: 'bojroFormatBarAd', ed: 'bojroFormatBarEditors', wc: 'bojroFormatBarWc' };
    function placeOf(id) {
        if (/_adetailer_\d+_(prompt|neg)$/.test(id)) return ['ad', SHORT];
        if (id === 'cfgTrigger' || id === 'lvTrigger' || id === 'styleEditPrompt' || id === 'styleEditNeg') return ['ed', null];
        if (id === 'cfgLoraAdditionalNegative' || id === 'lvNegative') return ['ed', NEGS];
        if (id === 'wcEditorText') return ['wc', null];
        return null;
    }
    const placeOn = p => (p === 'wc' ? ls(PLACE.wc) === 'true' : ls(PLACE[p]) !== 'false');
    const EXTRA = 'textarea[id*="_adetailer_"], #cfgTrigger, #lvTrigger, #cfgLoraAdditionalNegative, #lvNegative, #styleEditPrompt, #styleEditNeg, #wcEditorText';
    const undo = new WeakMap(); // box -> [{ items: [{ el, v }], s, e }]
    const num = w => String(Number(Number(w).toFixed(2)));

    // The tag the cursor is in: between commas outside brackets / <> / braces; a <lora:...> on its own.
    function tagAt(text, pos) {
        let depth = 0, start = 0;
        const opens = '([{<', closes = ')]}>';
        const cuts = [];
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (opens.includes(c)) depth++;
            else if (closes.includes(c)) depth = Math.max(0, depth - 1);
            else if ((c === ',' || c === '\n') && depth === 0) cuts.push(i);
        }
        let a = 0, b = text.length;
        for (const c of cuts) { if (c < pos) a = c + 1; else { b = c; break; } }
        // A <lora:...> is its own tag here, apart from text written next to it without a comma.
        const parts = [];
        let d = 0, from = a;
        for (let i = a; i < b; i++) {
            const c = text[i];
            if (c === '<' && d === 0) {
                const end = text.indexOf('>', i);
                if (end < 0 || end >= b) break;
                parts.push([from, i], [i, end + 1, true]);
                from = end + 1; i = end;
            } else if ('([{'.includes(c)) d++;
            else if (')]}'.includes(c)) d = Math.max(0, d - 1);
        }
        if (parts.length) {
            parts.push([from, b]);
            const p = parts.find(q => q[2] && pos > q[0] && pos < q[1])
                || parts.find(q => !q[2] && pos >= q[0] && pos <= q[1] && text.slice(q[0], q[1]).trim())
                || parts.find(q => q[2] && pos >= q[0] && pos <= q[1]);
            if (p) [a, b] = p;
        }
        while (a < b && /\s/.test(text[a])) a++;
        while (b > a && /\s/.test(text[b - 1])) b--;
        return [a, b];
    }
    function target(box) {
        let s = box.selectionStart, e = box.selectionEnd;
        const v = box.value;
        if (s === e) {
            const pos = s;
            [s, e] = tagAt(v, pos);
            // Inside { }: the option at the cursor, not the whole choice.
            const o = optionAt(v, s, e, pos); if (o) [s, e] = o;
        }
        else { while (s < e && /\s/.test(v[s])) s++; while (e > s && /\s/.test(v[e - 1])) e--; }
        return [s, e];
    }
    // Weight of a piece of text, and how to write it at another weight.
    function parse(t) {
        let m = t.match(/^<(lora|lyco):([^:>]+):(-?[\d.]+)([^>]*)>$/i);
        if (m) return { w: +m[3], put: w => `<${m[1]}:${m[2]}:${num(w)}${m[4]}>`, lora: true };
        m = t.match(/^\(([\s\S]+):(-?[\d.]+)\)$/);
        if (m && closesAtEnd(t)) return { w: +m[2], put: w => (+num(w) === 1 ? m[1] : `(${m[1]}:${num(w)})`) };
        m = t.match(/^\(((?:\\.|[^()])*)\)$/);
        if (m && closesAtEnd(t)) return { w: 1.1, put: w => (+num(w) === 1 ? m[1] : `(${m[1]}:${num(w)})`) };
        m = t.match(/^\[((?:\\.|[^[\]])*)\]$/);
        if (m && closesAtEnd(t)) return { w: 0.9, put: w => (+num(w) === 1 ? m[1] : `(${m[1]}:${num(w)})`) };
        return { w: 1, put: w => (+num(w) === 1 ? t : `(${t}:${num(w)})`) };
    }
    function remember(box, els) {
        const st = undo.get(box) || [];
        st.push({ items: (els || [box]).map(el => ({ el, v: el.value })), s: box.selectionStart, e: box.selectionEnd });
        if (st.length > 50) st.shift();
        undo.set(box, st);
    }
    function undoLast(box) {
        const st = undo.get(box); const u = st && st.pop(); if (!u) return;
        u.items.forEach(({ el, v }) => { if (el.isConnected && el.value !== v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } });
        box.setSelectionRange(u.s, u.e); paint(box);
    }
    function replace(box, s, e, text, selA, selB) {
        remember(box);
        box.value = box.value.slice(0, s) + text + box.value.slice(e);
        box.setSelectionRange(s + (selA ?? 0), s + (selB ?? text.length));
        box.dispatchEvent(new Event('input', { bubbles: true }));
        paint(box);
    }

    // ---- Delete ----
    // Top-level pieces of s split on ch (outside brackets / braces / <>), as [start, end] pairs.
    function pieces(s, ch) {
        const out = []; let d = 0, from = 0;
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if ('([{<'.includes(c)) d++;
            else if (')]}>'.includes(c)) d = Math.max(0, d - 1);
            else if (c === ch && d === 0) { out.push([from, i]); from = i + 1; }
        }
        out.push([from, s.length]);
        return out;
    }
    // Text with v[a, b) taken out, and where the cursor goes. A whole comma-separated tag takes one comma with it (the
    // one after, else the one before); a tag alone on its line takes the line. Text glued to it (a LoRA) is left as is.
    function cut(v, a, b, loose) {
        const L = v.slice(0, a), R = v.slice(b);
        const Lt = L.replace(/[ \t]+$/, ''), Rt = R.replace(/^[ \t]+/, '');
        const lOk = !Lt || /[,\n]$/.test(Lt), rOk = !Rt || /^[,\n]/.test(Rt);
        if (!lOk || !rOk) {
            // Glued text stays as it is; a selection's ends are tidied (no space before a comma, no doubled comma).
            if (!loose) return [L + R, a];
            let L2 = /^[ \t]*,/.test(R) ? L.replace(/[ \t]+$/, '') : L, R2 = R;
            if (/,[ \t]*$/.test(L2) && /^[ \t]*,/.test(R2)) R2 = R2.replace(/^[ \t]*,/, '');
            return [L2 + R2, L2.length];
        }
        if (Rt.startsWith(',')) {
            const R2 = Rt.slice(1).replace(/^[ \t]+/, '');
            const join = !Lt || Lt.endsWith('\n') || R2.startsWith('\n') ? '' : ' ';
            return [Lt + join + R2, Lt.length + join.length];
        }
        if (Lt.endsWith(',')) { const L2 = Lt.slice(0, -1).replace(/[ \t]+$/, ''); return [L2 + Rt, L2.length]; }
        // Alone on its line (or in the box).
        if (Rt.startsWith('\n')) return [Lt + Rt.slice(1), Lt.length];
        if (Lt.endsWith('\n')) return [Lt.slice(0, -1) + Rt, Lt.length - 1];
        return [Lt + Rt, Lt.length];
    }
    // The innermost { } around pos inside [a, b): [open, close] or null.
    // The bracket t starts with closes at t's last character.
    function closesAtEnd(t) {
        if (!t || !'([{'.includes(t[0])) return false;
        const pair = { '(': ')', '[': ']', '{': '}' }, stack = [];
        for (let i = 0; i < t.length; i++) {
            if (t[i] === '\\') { i++; continue; }
            const c = t[i];
            if (pair[c]) stack.push(pair[c]);
            else if (')]}'.includes(c)) {
                if (!stack.length || stack[stack.length - 1] !== c) return false;
                stack.pop();
                if (!stack.length) return i === t.length - 1;
            }
        }
        return false;
    }
    function braceAt(v, a, b, pos) {
        const stack = []; let best = null;
        for (let i = a; i < b; i++) {
            if (v[i] === '{') stack.push(i);
            else if (v[i] === '}' && stack.length) { const o = stack.pop(); if (pos > o && pos <= i && (!best || o > best[0])) best = [o, i]; }
        }
        return best;
    }
    // The { } option around pos inside [a, b) (spaces trimmed): [start, end] or null.
    function optionAt(v, a, b, pos) {
        const br = braceAt(v, a, b, pos); if (!br) return null;
        const off = br[0] + 1, p = pieces(v.slice(off, br[1]), '|').find(([x, y]) => pos >= off + x && pos <= off + y);
        if (!p) return null;
        let s = off + p[0], e = off + p[1];
        while (s < e && /\s/.test(v[s])) s++;
        while (e > s && /\s/.test(v[e - 1])) e--;
        return [s, e];
    }
    // The innermost [ ] around pos with a | at its top level (A1111 alternation, [cat|dog]): [open, close] or null.
    function altAt(v, pos) {
        const st = []; let best = null;
        for (let i = 0; i < v.length; i++) {
            if (v[i] === '[') st.push(i);
            else if (v[i] === ']' && st.length) { const o = st.pop(); if (pos > o && pos <= i && (!best || o > best[0])) best = [o, i]; }
        }
        return best && pieces(v.slice(best[0] + 1, best[1]), '|').length > 1 ? best : null;
    }
    // What the bin takes out at the cursor: [start, end, replacement]. One { } option; one tag of a weighted group
    // (the weight stays on the rest); else the whole tag.
    function delPlan(v, pos) {
        const [a, b] = tagAt(v, pos);
        if (a === b) return null;
        const br = braceAt(v, a, b, pos);
        if (br) {
            const inner = v.slice(br[0] + 1, br[1]);
            const opts = pieces(inner, '|');
            const k = opts.findIndex(([s, e]) => pos - br[0] - 1 >= s && pos - br[0] - 1 <= e);
            if (opts.length > 1 && k >= 0) {
                const left = opts.filter((_, i) => i !== k).map(([s, e]) => inner.slice(s, e));
                let rep = left.length === 1 ? left[0] : `{${left.join('|')}}`;
                let s = br[0], e = br[1] + 1;
                // The last option left was empty: a space beside it goes too.
                if (!rep) { if (v[e] === ' ') e++; else if (v[s - 1] === ' ') s--; }
                if (v.slice(a, s) + rep + v.slice(e, b) === '') return [a, b, null];
                return [s, e, rep];
            }
        }
        const t = v.slice(a, b);
        const m = t.match(/^\(([\s\S]*):(-?[\d.]+)\)$/) || t.match(/^\(([\s\S]*)\)$/) || t.match(/^\[([\s\S]*)\]$/);
        if (m && closesAtEnd(t)) {
            const open = t[0], close = t[t.length - 1], inner = m[1], w = m[2];
            const items = pieces(inner, ',');
            const k = items.findIndex(([s, e]) => pos - a - 1 >= s && pos - a - 1 <= e);
            if (items.length > 1 && k >= 0) {
                const left = items.filter((_, i) => i !== k).map(([s, e]) => inner.slice(s, e).trim()).filter(Boolean);
                return [a, b, open + left.join(', ') + (w !== undefined ? ':' + w : '') + close];
            }
        }
        return [a, b, null];
    }
    // Qwen and KREA boxes: no weights (Forge ignores them there) and sentences, not tags.
    const natural = box => /^(qwen|krea)_/.test(box.id);
    const isLora = t => /^<lora:[^>]*>$/i.test(t);
    // A ~ tag (brackets and a weight around it read through): never sent to Forge, so brackets and weights mean nothing on it.
    const bareOf = t => String(t).replace(/^[(\[]+\s*/, '').replace(/\s*(?::\s*-?[\d.]+)?\s*[)\]]+$/, '').trim();
    // A wildcard or a random:: / order:: token: replaced before sending, so a ~ on it steers nothing.
    const isToken = t => /^(?:__[^_\s][^_]*__|(?:random|order)::\S[\s\S]*)$/i.test(bareOf(t));
    const isRandom = t => /^(?:random|order)::/i.test(t);
    const isSteer = t => !isLora(t) && /^~|~$/.test(String(t).replace(/^[(\[]+\s*/, '').replace(/\s*(?::\s*-?[\d.]+)?\s*[)\]]+$/, '').trim());
    // The sentence around pos: from after the last . ! ? (followed by a space) or line break, to the next one with its
    // punctuation; <...> and { } count as one word. Trailing spaces go with it.
    function sentenceAt(v, pos) {
        const ends = [];
        let d = 0;
        for (let i = 0; i < v.length; i++) {
            const c = v[i];
            if ('<{('.includes(c)) d++;
            else if ('>})'.includes(c)) d = Math.max(0, d - 1);
            else if (d === 0 && (c === '\n' || ('.!?'.includes(c) && (i + 1 === v.length || /\s/.test(v[i + 1]))))) ends.push([i, c === '\n']);
        }
        let a = 0, b = v.length;
        for (const [i, nl] of ends) {
            if (i < pos) a = i + 1;
            else { b = nl ? i : i + 1; break; }
        }
        // The cursor just after a sentence's full stop: that sentence.
        if (a > 0 && a === pos && !/\n/.test(v[a - 1])) { const prev = ends.filter(([i]) => i < pos - 1).pop(); b = a; a = prev ? prev[0] + 1 : 0; }
        while (a < b && /\s/.test(v[a])) a++;
        let e = b;
        while (e < v.length && /[ \t]/.test(v[e])) e++;
        return [a, b, e];
    }
    function promptBox(box) { return /^(xl|flux|qwen|anima|krea|inp)_(prompt|fc\d+)$/.test(box.id); }
    function modeBoxes(mode) {
        return [document.getElementById(`${mode}_prompt`), document.getElementById(`${mode}_neg`), ...document.querySelectorAll(`textarea[id^="${mode}_fc"]`)].filter(Boolean);
    }
    const loraAliases = t => [...String(t).matchAll(/<lora:([^:>]+):[^>]*>/gi)].map(m => m[1]);
    const copiesOf = (text, alias) => (String(text).toLowerCase().split(`<lora:${alias.toLowerCase()}:`).length - 1);
    async function del(box) {
        const v = box.value;
        let s = box.selectionStart, e = box.selectionEnd, rep = null;
        if (s !== e) {
            // A LoRA tag partly selected goes whole.
            const lt = v.lastIndexOf('<', s - 1); if (lt >= 0 && v.indexOf('>', lt) >= s && v.lastIndexOf('>', s - 1) < lt) s = lt;
            const lt2 = v.lastIndexOf('<', e - 1); if (lt2 >= 0 && v.lastIndexOf('>', e - 1) < lt2) { const gt = v.indexOf('>', lt2); if (gt >= 0) e = gt + 1; }
        } else if (natural(box)) {
            // A LoRA tag or a { } option at the cursor as elsewhere; else the sentence.
            const [ta, tb] = tagAt(v, s), p = delPlan(v, s);
            if (p && (isLora(v.slice(ta, tb)) || p[2] !== null)) [s, e, rep] = p;
            else {
                const [a, b, after] = sentenceAt(v, s); if (a >= b) return;
                remember(box, [box]);
                // The space before it goes when nothing follows on its line.
                let L = v.slice(0, a), R = v.slice(after);
                if (!R || R.startsWith('\n')) L = L.replace(/[ \t]+$/, '');
                const gone = v.slice(a, b), mode = box.id.split('_')[0], LM = window.LoraManager;
                const hand = LM && promptBox(box) && localStorage.getItem(TRIG) !== 'false'
                    ? [...new Set(loraAliases(gone))].filter(al => copiesOf(modeBoxes(mode).filter(promptBox).map(x => x.value).join('\n'), al) === copiesOf(gone, al)) : [];
                if (hand.length) { s = a; e = b; }
                else { box.value = L + R; box.setSelectionRange(L.length, L.length); box.dispatchEvent(new Event('input', { bubbles: true })); return paint(box); }
            }
        } else {
            let at = s;
            if (!v.slice(s).trim() && /,\s*$/.test(v.slice(0, s))) at = v.slice(0, s).replace(/,\s*$/, '').length;
            const p = delPlan(v, at); if (!p) return;
            [s, e, rep] = p;
        }
        if (rep !== null) return replace(box, s, e, rep, rep.length, rep.length);
        const mode = box.id.split('_')[0];
        const gone = v.slice(s, e);
        // LoRA tags whose every copy is in what goes: handed to the LoRA manager, which takes their trigger words too.
        const LM = window.LoraManager;
        let hand = [];
        if (LM && promptBox(box) && localStorage.getItem(TRIG) !== 'false') {
            const all = modeBoxes(mode).filter(promptBox).map(b => b.value).join('\n');
            hand = [...new Set(loraAliases(gone))].filter(al => copiesOf(all, al) === copiesOf(gone, al));
        }
        remember(box, hand.length ? modeBoxes(mode) : [box]);
        let keep = hand.length ? [...gone.matchAll(/<lora:([^:>]+):[^>]*>/gi)].filter(m => hand.includes(m[1])).map(m => m[0]).join(' ') : '';
        let nv, at;
        if (keep) { nv = v.slice(0, s) + keep + v.slice(e); at = s; }
        else [nv, at] = cut(v, s, e, box.selectionStart !== box.selectionEnd);
        box.value = nv; box.setSelectionRange(at, at);
        box.dispatchEvent(new Event('input', { bubbles: true }));
        for (const alias of hand) {
            const prev = LM.targetMode;
            LM.targetMode = mode === 'inp' ? (prev === 'img2img' ? 'img2img' : 'inp') : mode;
            try {
                const ref = (LM.lorasInPrompt ? LM.lorasInPrompt(mode, box.value) : []).find(l => l.alias.toLowerCase() === alias.toLowerCase());
                await LM.toggle(ref ? ref.alias : alias, ref ? ref.name : null);
            } catch (err) { console.warn('format bar: LoRA removal', err); }
            LM.targetMode = prev;
        }
        if (hand.length) { const p = Math.min(at, box.value.length); box.setSelectionRange(p, p); }
        paint(box);
    }
    const PAIRS = { paren: ['(', ')'], square: ['[', ']'], brace: ['{', '}'], wild: ['__', '__'] };
    function act(box, k) {
        if (k === 'undo') return undoLast(box);
        if (k === 'del') return del(box);
        const v = box.value;
        // { } with the cursor inside braces: | there.
        // [ ] inside [cat|dog]: | there too.
        if (k === 'pipe' || (k === 'brace' && inBraces(box)) || (k === 'square' && inAlt(box))) {
            let s = box.selectionStart, e = box.selectionEnd;
            // Mid-word: after the word, not splitting it.
            if (s === e) { while (s > 0 && s < v.length && /[\p{L}\p{N}_]/u.test(v[s - 1]) && /[\p{L}\p{N}_]/u.test(v[s])) s++; e = s; }
            const sel = v.slice(s, e);
            return replace(box, s, e, sel + '|', sel.length + 1, sel.length + 1);
        }
        const [s, e] = target(box), t = v.slice(s, e);
        // ~: tag -> ~tag -> ~tag~ -> tag~ -> tag (the negative's and steering forms).
        if (k === 'tilde') {
            if (!t || isLora(t) || isToken(t) || inAlt(box)) return;
            // A bracketed or weighted tag: brackets and weight off first ((red:1.2) -> ~red).
            const bare = /^[(\[]/.test(t) && closesAtEnd(t) ? t.replace(/^[(\[]+\s*/, '').replace(/\s*(?::\s*-?[\d.]+)?\s*[)\]]+$/, '') : t;
            const m = /^(~?)([\s\S]*?)(~?)$/.exec(bare), w = m[2].trim();
            if (!w) return;
            const next = !m[1] && !m[3] ? `~${w}` : m[1] && !m[3] ? `~${w}~` : m[1] && m[3] ? `${w}~` : w;
            return replace(box, s, e, next, next.length, next.length);
        }
        // Qwen / KREA: no brackets or weights, except a LoRA tag's weight.
        if (natural(box) && (k === 'paren' || k === 'square' || ((k === 'up' || k === 'down' || k === 'reset') && !isLora(t)))) return;
        // A ~ tag: no brackets put on, no weight (taking brackets off still works).
        if (isSteer(t) && (k === 'up' || k === 'down' || ((k === 'paren' || k === 'square') && !t.startsWith(PAIRS[k][0])))) return;
        // A random:: token: no brackets put on (it's replaced before sending).
        if ((k === 'paren' || k === 'square') && isRandom(t)) return;
        if (PAIRS[k]) {
            const [o, c] = PAIRS[k];
            if (!t) return replace(box, s, e, o + c, o.length, o.length);
            const wrapped = o.length === 1 ? closesAtEnd(t) : !t.slice(o.length, t.length - c.length).includes(o);
            if (t.startsWith(o) && t.endsWith(c) && t.length >= o.length + c.length && wrapped) return replace(box, s, e, t.slice(o.length, t.length - c.length));
            return replace(box, s, e, o + t + c);
        }
        if (!t) return;
        const p = parse(t);
        if (k === 'up' || k === 'down') return replace(box, s, e, p.put(p.w + (k === 'up' ? step() : -step())));
        if (k === 'reset') return replace(box, s, e, p.put(1));
    }
    // Holding | (the brace button inside braces): the braces around the cursor come off, their contents stay.
    function unbrace(box) {
        const v = box.value, pos = box.selectionStart, br = braceAt(v, 0, v.length, pos);
        if (!br) return false;
        const [o, c] = br;
        const at = Math.max(0, pos - 1 - o);
        replace(box, o, c + 1, v.slice(o + 1, c), at, at);
        return true;
    }
    // Holding ( ) or [ ]: the tag's own brackets (a weight in them goes too), else the nearest pair around the cursor.
    function unwrap(box, o, c) {
        const v = box.value, pos = box.selectionStart, [s, e] = target(box), t = v.slice(s, e);
        let pr = null;
        if (t.startsWith(o) && t.endsWith(c) && closesAtEnd(t)) pr = [s, e - 1];
        else {
            const st = [];
            for (let i = 0; i < v.length; i++) {
                if (v[i] === '\\') { i++; continue; }
                if (v[i] === o) st.push(i);
                else if (v[i] === c && st.length) { const a = st.pop(); if (pos > a && pos <= i && (!pr || a > pr[0])) pr = [a, i]; }
            }
        }
        if (!pr) return;
        const [a, b] = pr;
        let inner = v.slice(a + 1, b);
        if (o === '(') inner = inner.replace(/:\s*-?[\d.]+\s*$/, '');
        const at = Math.min(inner.length, Math.max(0, pos - a - 1));
        replace(box, a, b + 1, inner, at, at);
    }
    // Holding ~: every ~ off the tag.
    function untilde(box) {
        const [s, e] = target(box), t = box.value.slice(s, e);
        if (!t.includes('~') || isLora(t)) return;
        const n = t.replace(/~/g, '').trim();
        replace(box, s, e, n, n.length, n.length);
    }
    // Holding __: the wildcards, searchable, under the bar; one tapped goes in at the cursor as __name__.
    let picker = null;
    function closePick() { if (picker) { picker.remove(); picker = null; } }
    function insertAt(box, s, e, text) {
        const v = box.value, L = v.slice(0, s), R = v.slice(e);
        const pre = L.trim() && !/[,\n([{|]\s*$/.test(L) ? ', ' : (/,$/.test(L) ? ' ' : '');
        const post = R.trim() && !/^\s*[,\n)\]}|]/.test(R) ? ', ' : '';
        box.focus();
        const k = (pre + text).length;
        replace(box, s, e, pre + text + post, k, k);
    }
    function pick(box, bar) {
        closePick();
        let names = [];
        try { names = (JSON.parse(ls('bojroWildcards') || '[]') || []).map(w => w && w.name).filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })); } catch (e) {}
        const s = box.selectionStart, e = box.selectionEnd;
        const p = document.createElement('div');
        p.className = 'fmt-pick';
        p.innerHTML = '<input type="text" class="fmt-pick-q" placeholder="Search wildcards" autocomplete="off" spellcheck="false" aria-label="Search wildcards"><div class="fmt-pick-list"></div>';
        bar.after(p); picker = p;
        const q = p.querySelector('input'), list = p.querySelector('.fmt-pick-list');
        const draw = () => {
            const f = q.value.trim().toLowerCase();
            const hit = names.filter(n => n.toLowerCase().includes(f)).slice(0, 80);
            list.textContent = '';
            if (!hit.length) { const d = document.createElement('div'); d.className = 'fmt-pick-none'; d.textContent = 'No wildcards'; list.appendChild(d); return; }
            hit.forEach(n => {
                const b = document.createElement('button');
                b.type = 'button'; b.className = 'fmt-pick-item'; b.textContent = `__${n}__`;
                b.onclick = () => { closePick(); insertAt(box, s, e, `__${n}__`); };
                list.appendChild(b);
            });
            if (typeof fitWholeRowsSoon === 'function') fitWholeRowsSoon(list);
        };
        q.oninput = draw; draw(); q.focus();
    }
    document.addEventListener('pointerdown', ev => { if (picker && !picker.contains(ev.target) && !ev.target.closest('.fmt-bar [data-k="wild"]')) closePick(); }, true);
    document.addEventListener('keydown', ev => { if (picker && ev.key === 'Escape') closePick(); });
    // The cursor inside { } (the brace button adds | there).
    function inBraces(box) {
        if (document.activeElement !== box || box.selectionStart !== box.selectionEnd) return false;
        const v = box.value, pos = box.selectionStart;
        return !!braceAt(v, 0, v.length, pos) && pos > 0 && v[pos - 1] !== '}';
    }
    // The cursor inside [cat|dog] (the [ ] button adds | there).
    function inAlt(box) {
        if (document.activeElement !== box || box.selectionStart !== box.selectionEnd) return false;
        return !!altAt(box.value, box.selectionStart);
    }
    function paint(box) {
        const bar = box._fmtBar; if (!bar) return;
        // Not being edited: nothing lit, weight 1.0.
        const [s, e] = document.activeElement === box ? target(box) : [0, 0], t = box.value.slice(s, e);
        const rs = bar.querySelector('[data-k="reset"]');
        if (rs) rs.textContent = t ? num(parse(t).w).replace(/^(-?\d+)$/, '$1.0') : '1.0';
        const inB = inBraces(box), br = bar.querySelector('[data-k="brace"]');
        if (br) {
            br.textContent = inB ? '|' : '{ }';
            br.setAttribute('aria-label', inB ? 'Choice separator (hold: remove the braces)' : 'Choice braces');
        }
        const inA = inAlt(box), sq = bar.querySelector('[data-k="square"]');
        if (sq) {
            sq.textContent = inA ? '|' : '[ ]';
            sq.setAttribute('aria-label', inA ? 'Alternation separator (hold: remove the brackets)' : 'Square brackets');
        }
        const has = {
            paren: t.startsWith('(') && t.endsWith(')') && closesAtEnd(t),
            square: inA || (t.startsWith('[') && t.endsWith(']') && closesAtEnd(t)),
            brace: inB || (t.startsWith('{') && t.endsWith('}') && closesAtEnd(t)),
            tilde: /^~|~$/.test(t), wild: /__[^_\s][^_]*__/.test(t)
        };
        Object.keys(has).forEach(k => { const x = bar.querySelector(`[data-k="${k}"]`); if (x) x.classList.toggle('on', has[k]); });
        const st = !!t && isSteer(t);
        bar.querySelectorAll('[data-k="up"],[data-k="down"]').forEach(x => x.classList.toggle('fmt-off', st));
        [['paren', '('], ['square', '[']].forEach(([k, o]) => { const x = bar.querySelector(`[data-k="${k}"]`); if (x) x.classList.toggle('fmt-off', (st || isRandom(t)) && !t.startsWith(o)); });
        const ti = bar.querySelector('[data-k="tilde"]');
        if (ti) ti.classList.toggle('fmt-off', !!t && (isLora(t) || isToken(t) || inA));
        // Qwen / KREA: ( ) [ ] hidden; the weights only inside a LoRA tag.
        const nat = natural(box), w = !nat || isLora(t);
        bar.querySelectorAll('[data-k="paren"],[data-k="square"]').forEach(x => { x.hidden = nat; });
        bar.querySelectorAll('[data-k="down"],[data-k="reset"],[data-k="up"]').forEach(x => { x.hidden = !w; });
        const sep = bar.querySelector('.fmt-sep'); if (sep && sep.nextElementSibling && sep.nextElementSibling.dataset.k === 'down') sep.hidden = !w;
    }
    function build(box) {
        if (box._fmtBar) return;
        const bar = document.createElement('div');
        bar.className = /_neg$|^styleEditNeg$|^cfgLoraAdditionalNegative$|^lvNegative$/.test(box.id) ? 'fmt-bar fmt-neg' : 'fmt-bar';
        const icon = n => `<i data-lucide="${n}" width="17" height="17"></i>`;
        bar.innerHTML = `<button type="button" data-k="paren" aria-label="Round brackets">( )</button><button type="button" data-k="square" aria-label="Square brackets">[ ]</button><button type="button" data-k="brace" aria-label="Choice braces">{ }</button><button type="button" data-k="tilde" aria-label="~ (tap again for the next form)">~</button><button type="button" data-k="wild" aria-label="Wildcard">__</button><span class="fmt-sep"></span><button type="button" data-k="down" aria-label="Weight down">${icon('chevron-down')}</button><button type="button" class="fmt-w" data-k="reset" aria-label="Reset weight">1.0</button><button type="button" data-k="up" aria-label="Weight up">${icon('chevron-up')}</button><span class="fmt-sep"></span><button type="button" data-k="del" aria-label="Delete tag (hold to undo)">${icon('trash-2')}</button>`;
        const pl = placeOf(box.id), keep = pl && pl[1];
        if (keep) {
            bar.querySelectorAll('[data-k]').forEach(b => { if (!keep.includes(b.dataset.k)) b.remove(); });
            // Separators only between groups that are there.
            bar.querySelectorAll('.fmt-sep').forEach(x => { if (!x.previousElementSibling || !x.nextElementSibling || x.nextElementSibling.classList.contains('fmt-sep')) x.remove(); });
        }
        // Tapping a button keeps the box focused (selection and keyboard stay).
        bar.addEventListener('pointerdown', ev => { if (ev.target.closest('button')) ev.preventDefault(); });
        bar.addEventListener('mousedown', ev => { if (ev.target.closest('button')) ev.preventDefault(); });
        let hold = 0, held = false;
        const binUp = () => { clearTimeout(hold); hold = 0; };
        bar.addEventListener('pointerdown', ev => {
            const b = ev.target.closest('button[data-k]'); if (!b) return;
            const k = b.dataset.k;
            held = false; binUp();
            // The arrows: one step on the tap, then on and on while held.
            if (k === 'up' || k === 'down') { const again = () => { held = true; act(box, k); hold = setTimeout(again, 110); }; hold = setTimeout(again, 450); return; }
            const fn = k === 'del' ? () => undoLast(box) : k === 'brace' && inBraces(box) ? () => unbrace(box)
                : k === 'paren' ? () => unwrap(box, '(', ')') : k === 'square' ? () => unwrap(box, '[', ']')
                : k === 'tilde' ? () => untilde(box) : k === 'wild' ? () => pick(box, bar) : null;
            if (!fn) return;
            hold = setTimeout(() => { hold = 0; held = true; fn(); if (navigator.vibrate) try { navigator.vibrate(15); } catch (e) {} }, 500);
        });
        ['pointerup', 'pointercancel', 'pointerleave'].forEach(n => bar.addEventListener(n, binUp));
        bar.addEventListener('contextmenu', ev => { if (ev.target.closest('button[data-k]')) ev.preventDefault(); });
        bar.addEventListener('click', ev => {
            const b = ev.target.closest('button'); if (!b) return;
            if (held) { held = false; return; }
            act(box, b.dataset.k);
        });
        let lead = box;
        if (lead.nextElementSibling && lead.nextElementSibling.classList.contains('fc-bgtag')) lead = lead.nextElementSibling;
        // A box held with SHOW ALL (cfg.js) sits in a wrapper with its tab: the bar goes under the wrapper.
        if (box.parentElement && box.parentElement.classList.contains('cap-wrap')) lead = box.parentElement;
        lead.after(bar);
        box._fmtBar = bar;
        if (!box._fmtListen) { box._fmtListen = true; ['select', 'keyup', 'click', 'input', 'focus', 'blur'].forEach(n => box.addEventListener(n, () => paint(box))); }
        paint(box);
        if (window.lucide) lucide.createIcons();
    }
    // Forge Couple's region boxes (forgecouple.js, made again when regions change).
    const regionBoxes = () => document.querySelectorAll('textarea[id$="_fc0"], textarea[id$="_fc1"], textarea[id$="_fc2"], textarea[id$="_fc3"], textarea[id$="_fc4"], textarea[id$="_fc5"]');
    // The other places' boxes: a bar while their switch is on, none while it's off.
    function syncExtras() {
        document.querySelectorAll(EXTRA).forEach(b => {
            const pl = placeOf(b.id); if (!pl) return;
            if (on() && placeOn(pl[0])) build(b);
            else if (b._fmtBar) { b._fmtBar.remove(); b._fmtBar = null; }
        });
    }
    function apply() {
        document.body.classList.toggle('fmt-bar-on', on());
        if (on()) {
            MODES.forEach(m => [`${m}_prompt`, `${m}_neg`].forEach(id => { const b = document.getElementById(id); if (b) build(b); }));
            regionBoxes().forEach(build);
        }
        syncExtras();
        const sw = document.getElementById('cfgShowFormatBarSwitch'); if (sw) sw.checked = on();
        const row = document.getElementById('cfgFormatBarTriggersRow'); if (row) row.classList.toggle('hidden', !on());
        const tw = document.getElementById('cfgFormatBarTriggersSwitch'); if (tw) tw.checked = localStorage.getItem(TRIG) !== 'false';
        [['cfgFormatStep', ls('bojroFormatStep') === '0.05'], ['cfgFormatBarAd', placeOn('ad')], ['cfgFormatBarEd', placeOn('ed')], ['cfgFormatBarWc', placeOn('wc')]].forEach(([id, v]) => {
            const r = document.getElementById(id + 'Row'); if (r) r.classList.toggle('hidden', !on());
            const s = document.getElementById(id + 'Switch'); if (s) s.checked = v;
        });
    }
    // The switches under Show formatting bar.
    window.toggleFormatBarOpt = function (id) {
        const s = document.getElementById(id + 'Switch'), v = !!(s && s.checked);
        const key = { cfgFormatStep: 'bojroFormatStep', cfgFormatBarAd: PLACE.ad, cfgFormatBarEd: PLACE.ed, cfgFormatBarWc: PLACE.wc }[id];
        try { localStorage.setItem(key, id === 'cfgFormatStep' ? (v ? '0.05' : '0.1') : (v ? 'true' : 'false')); } catch (e) {}
        apply();
    };
    window.toggleFormatBarTriggers = function () {
        const tw = document.getElementById('cfgFormatBarTriggersSwitch');
        try { localStorage.setItem(TRIG, tw && tw.checked ? 'true' : 'false'); } catch (e) {}
    };
    window.toggleFormatBar = function () {
        const sw = document.getElementById('cfgShowFormatBarSwitch');
        try { localStorage.setItem(KEY, sw && sw.checked ? 'true' : 'false'); } catch (e) {}
        apply();
    };
    // Forge Couple's region boxes made again (switched on or off, a region added or moved): their bars at once, in the
    // same frame, so the boxes below don't jump while the bars are missing (the watcher below waits a frame).
    const regionBars = () => { if (on()) regionBoxes().forEach(b => { if (!b._fmtBar || !b._fmtBar.isConnected) build(b); }); };
    window.FormatBar = { apply, regionBars, _unwrap: unwrap, _untilde: untilde, _pick: pick, _act: act, _tagAt: tagAt, _parse: parse, _cut: cut, _delPlan: delPlan, _undo: undoLast };
    // Selection moved with the handles (no select event on every phone).
    document.addEventListener('selectionchange', () => { const a = document.activeElement; if (a && a._fmtBar) paint(a); });
    let pending = 0;
    new MutationObserver(() => {
        if (!on() || pending) return;
        pending = requestAnimationFrame(() => { pending = 0; regionBoxes().forEach(b => { if (!b._fmtBar) build(b); }); syncExtras(); });
    }).observe(document.documentElement, { childList: true, subtree: true });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
})();
