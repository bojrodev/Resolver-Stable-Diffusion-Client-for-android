// Color-coded prompts (item 77, Config > Interface): the text of every prompt and negative box drawn in colors on a
// clear layer over the box (taps go through), whose own text is made clear; its caret and selection still show.
// Brackets take a color per level of nesting and white on red when they have no partner; weights, LoRA tags, wildcards
// and {a|b} choices, BREAK / AND (a highlight) and commas have colors of their own; [tag:0.5] (read by Forge as "add
// after 50%", not a weight) is underlined. Nothing in the box changes.
(function () {
    const KEY = 'bojroPromptColors';
    const on = () => localStorage.getItem(KEY) !== 'false';
    // Prompt and negative boxes: the tabs', ADetailer's, Hi-Res', Forge Couple's, the style, LoRA and wildcard editors'.
    const MODE = '(?:xl|flux|qwen|anima|krea|inp|img2img)';
    const BOX = new RegExp(`^(?:${MODE}_(?:prompt|neg|adetailer_\\d+_(?:prompt|neg)|more_hr_(?:prompt|negative)|fc\\d+)|styleEditPrompt|styleEditNeg|img2imgPresetEdPrompt|img2imgPresetEdNeg|styleFcBg|styleFcR\\d+|cfgTrigger|cfgLoraAdditionalNegative|lvTrigger|lvNegative|wcEditorText|wcTryText|wxText)$`);
    // Wildcard text: each line its own option (brackets don't run across lines) and # lines are notes.
    const WC_TEXT = new Set(['wcEditorText', 'wcTryText', 'wxText']);
    const esc = c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c);

    // The classes of each character, then runs of the same classes as spans.
    function paint(t, perLine, extra) {
        const { cls, warnAt } = classes(t, perLine, extra), n = t.length;
        let h = '', cur = '', buf = '';
        const flush = () => { if (buf) h += cur ? `<span class="${cur}">${buf}</span>` : buf; buf = ''; };
        for (let i = 0; i <= n; i++) {
            if (warnAt[i] & 2) { flush(); h += '</span>'; }
            if (warnAt[i] & 1) { flush(); h += '<span class="pc-warn">'; }
            if (i === n) break;
            if (cls[i] !== cur) { flush(); cur = cls[i]; }
            buf += esc(t[i]);
        }
        flush();
        return h + '\n';
    }
    // Each character's classes (cls[i], space-separated) and where [tag:0.5]'s wavy line starts (warnAt[i] & 1) and
    // ends (& 2).
    // extra: the tag check's marks [start, end, 'unk' | 'alt'] (tagcheck.js), added over the rest.
    function classes(t, perLine, extra) {
        const n = t.length, cls = new Array(n).fill(''), taken = new Uint8Array(n);
        const mark = (a, b, c) => { for (let i = a; i < b; i++) { cls[i] = c; taken[i] = 1; } };
        let m;
        if (perLine) {
            // A wildcard's own lines: "# comment", "#! rule", "## labels"; and on an option line "3::", "?cond::", "## labels".
            const re = /^[ \t]*(#!|##|#)?.*$/gm;
            while ((m = re.exec(t))) {
                const a = m.index, line = m[0];
                if (!line) { re.lastIndex++; continue; }
                const lead = line.length - line.trimStart().length;
                if (m[1] === '#') { mark(a, a + line.length, 'pc-cm'); continue; }
                if (m[1] === '##') { mark(a + lead, a + lead + 2, 'pc-kw'); mark(a + lead + 2, a + line.length, 'pc-lab'); continue; }
                if (m[1] === '#!') {
                    mark(a + lead, a + lead + 2, 'pc-kw');
                    // "last" is a rule only on its own.
                    const k = /^\s*last\s*$/i.test(line.slice(lead + 2)) ? /last/gi : /\b(excludes|requires|one of)\b/gi;
                    let km; while ((km = k.exec(line))) mark(a + km.index, a + km.index + km[0].length, 'pc-kw');
                    for (let i = a + lead + 2; i < a + line.length; i++) if (!taken[i]) mark(i, i + 1, 'pc-rule');
                    continue;
                }
                let i = lead;
                const w = /^(\d+(?:\.\d+)?)\s*::\s*/.exec(line.slice(i));
                if (w) { mark(a + i, a + i + w[0].length, 'pc-wt'); i += w[0].length; }
                const c = /^\?([^:]*(?::(?!:)[^:]*)*)::/.exec(line.slice(i));
                if (c) {
                    for (let j = 0; j < c[0].length; j++) { const ch = line[i + j]; mark(a + i + j, a + i + j + 1, /[?:&,|!=()]/.test(ch) ? 'pc-kw' : 'pc-cond'); }
                    i += c[0].length;
                }
                const h = line.indexOf('##', i);
                if (h > i) { mark(a + h, a + h + 2, 'pc-kw'); mark(a + h + 2, a + line.length, 'pc-lab'); }
            }
        }
        let re = /<(?:lora|lyco|lycoris|hypernet|embedding):[^<>\n]*>/gi;
        while ((m = re.exec(t))) if (!taken[m.index]) mark(m.index, m.index + m[0].length, 'pc-lo');
        // __name__ (no commas inside, so o__o, ^__^ don't pair up with each other).
        re = /__(?=[^\s_,])[^,\n]*?[^\s,]__|__[^\s_,]__/g;
        while ((m = re.exec(t))) if (!taken[m.index]) mark(m.index, m.index + m[0].length, 'pc-wc');
        re = /\b(?:BREAK|AND)\b/g;
        while ((m = re.exec(t))) if (!taken[m.index]) mark(m.index, m.index + m[0].length, 'pc-brk');
        // random:: / order:: / style:: tokens (a "(word)" or " - part" in them included).
        re = /(?:^|(?<=[\s,(\[{|]))(?:(?:random|order)::(?:group::)?|style::)[^,\n<>{}|]*/gi;
        while ((m = re.exec(t))) { const e = m.index + m[0].replace(/\s+$/, '').length; if (!taken[m.index]) mark(m.index, e, 'pc-kw'); }
        // ${name}, ${name=value}, ${name=!value}: $ { } in the variable color, the name dimmed, = / =! a keyword; the
        // value is colored as any other text.
        for (let i = t.indexOf('${'); i >= 0; i = t.indexOf('${', i + 2)) {
            if (taken[i]) continue;
            let d = 0, e = -1;
            for (let j = i + 1; j < n; j++) {
                const c = t[j];
                if (c === '\n') break;
                if (c === '{') d++;
                else if (c === '}' && --d === 0) { e = j; break; }
            }
            if (e < 0) continue;
            const nm = /^[^{}=\s|$]+(?: +[^{}=\s|$]+)*/.exec(t.slice(i + 2, e));
            if (!nm) continue;
            const ne = i + 2 + nm[0].length;
            if (ne !== e && t[ne] !== '=') continue;
            mark(i, i + 2, 'pc-var'); mark(i + 2, ne, 'pc-varn'); mark(e, e + 1, 'pc-var');
            if (t[ne] === '=') mark(ne, ne + (t[ne + 1] === '!' ? 2 : 1), 'pc-kw');
        }
        // Brackets: one stack for all three kinds; \( \) are text.
        const pair = { ')': '(', ']': '[', '}': '{' }, stack = [], pairs = [], inChoice = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
            if (taken[i]) continue;
            const c = t[i];
            if (c === '\n' && perLine) { stack.forEach(([, j]) => mark(j, j + 1, 'pc-bad')); stack.length = 0; continue; }
            if (c !== '(' && c !== ')' && c !== '[' && c !== ']' && c !== '{' && c !== '}') continue;
            if (i > 0 && t[i - 1] === '\\') continue;
            if (c === '(' || c === '[' || c === '{') { stack.push([c, i]); continue; }
            if (stack.length && stack[stack.length - 1][0] === pair[c]) {
                const [, j] = stack.pop();
                pairs.push([j, i, stack.length]);
            } else mark(i, i + 1, 'pc-bad');
        }
        stack.forEach(([, j]) => mark(j, j + 1, 'pc-bad'));
        const ownPipe = (a, b) => {
            let d = 0;
            for (let i = a + 1; i < b; i++) {
                const c = t[i];
                if (t[i - 1] === '\\') continue;
                if (c === '(' || c === '[' || c === '{') d++;
                else if (c === ')' || c === ']' || c === '}') d--;
                else if (c === '|' && d === 0 && !taken[i]) return true;
            }
            return false;
        };
        pairs.forEach(([a, b, d]) => {
            // {a|b}: a choice (a | of its own, not only inside a nested group): its braces and | in the choice color,
            // the options as written.
            if (t[a] === '{' && ownPipe(a, b)) { mark(a, a + 1, 'pc-wcb'); mark(b, b + 1, 'pc-wcb'); inChoice.fill(1, a + 1, b); return; }
            const c = 'pc-d' + (d % 3);
            mark(a, a + 1, c); mark(b, b + 1, c);
        });
        // A weight: :1.2 just before a closing bracket.
        re = /:\s*-?\d*\.?\d+(?=\s*[)\]])/g;
        while ((m = re.exec(t))) if (!taken[m.index]) mark(m.index, m.index + m[0].length, 'pc-wt');
        // [A:B:0.5] and [A::0.5] (prompt editing): the colon between A and B in the same color, at the brackets' own
        // level (not one inside a nested group).
        pairs.forEach(([a, b]) => {
            if (t[a] !== '[' || !/\bpc-wt\b/.test(cls[b - 1] || '')) return;
            let d = 0, last = -1;
            for (let i = a + 1; i < b; i++) {
                const c = t[i];
                if (t[i - 1] === '\\') continue;
                if (c === '(' || c === '[' || c === '{') d++;
                else if (c === ')' || c === ']' || c === '}') d--;
                else if (c === ':' && d === 0 && !taken[i]) last = i;
            }
            if (last > a) mark(last, last + 1, 'pc-wt');
        });
        re = /\|/g;
        // A pipe inside a choice takes the choice's colour (inChoice, set above).
        while ((m = re.exec(t))) if (!taken[m.index]) mark(m.index, m.index + 1, inChoice[m.index] ? 'pc-wcb' : 'pc-pipe');
        re = /,/g;
        while ((m = re.exec(t))) if (!taken[m.index]) mark(m.index, m.index + 1, 'pc-cm');
        // [tag:0.5]: one tag and a number in square brackets. Its wavy line goes on one span around the colored parts, so
        // it doesn't break where they meet.
        re = /\[[^\[\]:|\n]+:\s*\d*\.?\d+\s*\]/g;
        const warnAt = new Uint8Array(n + 1);
        while ((m = re.exec(t))) { warnAt[m.index] |= 1; warnAt[m.index + m[0].length] |= 2; }
        if (extra) extra.forEach(([a, b, k]) => { for (let i = a; i < b && i < n; i++) cls[i] = (cls[i] ? cls[i] + ' ' : '') + 'pc-' + k; });
        return { cls, warnAt };
    }

    // The prompt boxes' layer as one run of text colored by ::highlight() (Chrome 105+): a run of spans can wrap a
    // fraction of a pixel differently from the box's own text, putting what's shown a line away from the caret. The
    // colors are style.css's .pc-* rules (kept in step by hand): a class's color and background, the last matching rule
    // winning as there, .pc-wc.pc-wcin over both.
    const HL = !!(window.CSS && CSS.highlights && typeof window.Highlight === 'function');
    const HL_RULES = [
        ['pc-d0', 'var(--pc-d0)'], ['pc-d1', 'var(--pc-d1)'], ['pc-d2', 'var(--pc-d2)'], ['pc-bad', 'var(--pc-badfg)', 'var(--pc-bad)'],
        ['pc-wt', 'var(--pc-wt)'], ['pc-lo', 'var(--pc-lo)'], ['pc-wc', 'var(--pc-wc)'], ['pc-pipe', 'var(--pc-wc)'],
        ['pc-wcb', 'var(--pc-ch)'], ['pc-wcin', 'var(--pc-ch)'], ['pc-var', 'var(--pc-var)'], ['pc-varn', 'var(--pc-varn)'], ['pc-kw', 'var(--pc-kw)'], ['pc-cm', 'var(--text-muted)'],
        ['pc-lab', 'var(--pc-lab)'], ['pc-cond', 'var(--text-main)'], ['pc-rule', 'var(--text-main)'], ['pc-brk', 'var(--text-main)', 'var(--pc-brk)']];
    const hlStyle = new Map(), hlByKey = new Map();
    let hlSheet = null;
    function hlStyleOf(c) {
        if (hlStyle.has(c)) return hlStyle.get(c);
        const has = new Set(c.split(' ').filter(Boolean));
        let color = '', bg = '';
        HL_RULES.forEach(([k, fg, b]) => { if (has.has(k)) { color = fg; if (b) bg = b; } });
        if (has.has('pc-wc') && has.has('pc-wcin')) color = 'var(--pc-wc)';
        // The tag check's colors win, the same inside {a|b} as anywhere.
        if (has.has('pc-alt')) color = 'var(--pc-alt)';
        if (has.has('pc-unk')) color = 'var(--pc-unk)';
        const st = { color, bg };
        hlStyle.set(c, st);
        return st;
    }
    // The Highlight for one look (color, background, wave), made and given its ::highlight() rule the first time.
    function hlFor(color, bg) {
        const key = color + '|' + bg;
        let h = hlByKey.get(key);
        if (h) return h;
        h = new Highlight();
        const name = 'pc-hl' + hlByKey.size;
        hlByKey.set(key, h);
        CSS.highlights.set(name, h);
        if (!hlSheet) { hlSheet = document.createElement('style'); hlSheet.id = 'pcHighlightStyles'; document.head.appendChild(hlSheet); }
        hlSheet.textContent += `::highlight(${name}) { ${color ? `color: ${color}; ` : ''}${bg ? `background-color: ${bg}; ` : ''}}\n`;
        return h;
    }
    function hlClear(ta) {
        (ta._pcRanges || []).forEach(([h, r]) => h.delete(r));
        ta._pcRanges = [];
        (ta._pcLineR || []).forEach(l => l && l.forEach(([h, r]) => h.delete(r)));
        ta._pcLineR = null;
        ta._pcText = null;
        ta._pcLines = null;
        if (ta._pcIO) { ta._pcIO.disconnect(); ta._pcIO = null; }
    }
    // Long wildcard text (TEXT view of a wildcard with hundreds of options): coloured line by line. The layer is one
    // block per line, so a key lays out only the line it changed; a line's runs [start, end, color, bg] are worked
    // out once per text and its ranges are its own. No [tag:0.5] waves in this mode.
    const BIG = 4000, lineCache = new Map();
    function lineLooks(line, ta) {
        const tc = ta && tcOn(ta);
        const key = tc ? `${ta._pcTc || ''}\u0001${line}` : line;
        let r = lineCache.get(key);
        if (r) return r;
        const { cls } = classes(line, true, tc ? TagCheck.marks(line, null, ta) : null);
        r = [];
        let start = 0, cur = null;
        for (let i = 0; i <= line.length; i++) {
            const st = i < line.length ? hlStyleOf(cls[i]) : null;
            if (!cur || !st || st.color !== cur.color || st.bg !== cur.bg) {
                if (cur && i > start && (cur.color || cur.bg)) r.push([start, i, cur.color, cur.bg]);
                start = i; cur = st;
            }
        }
        if (lineCache.size > 20000) lineCache.clear();
        lineCache.set(key, r);
        return r;
    }
    function lineRanges(node, off, line, ta) {
        if (!node) return [];
        return lineLooks(line, ta).map(([a, b, color, bg]) => {
            const r = new Range(), h = hlFor(color, bg);
            r.setStart(node, off + a);
            r.setEnd(node, off + b);
            h.add(r);
            return [h, r];
        });
    }
    const linesBefore = (x, i) => { let n = 0; for (let k = x.indexOf('\n'); k !== -1 && k < i; k = x.indexOf('\n', k + 1)) n++; return n; };
    // One line's block (an empty line keeps a line's height, CSS .pc-ln:empty).
    function lineDiv(line) {
        const d = document.createElement('div');
        d.className = 'pc-ln';
        if (line) d.appendChild(document.createTextNode(line));
        return d;
    }
    // Only the lines on or near the screen hold colour ranges (the browser re-checks every range on each key; with
    // hundreds of lines that was most of the time a key took). A line coming near the screen is coloured as it does,
    // one leaving it lets its ranges go (watched against what clips them, clipOf(), with 600px either side). Ranges are made once a block is in the layer (inserting a node collapses ranges
    // already in it).
    function lineOn(ta, d) {
        const L = Array.prototype.indexOf.call(d.parentElement.children, d);
        if (L < 0 || ta._pcLineR[L]) return;
        ta._pcLineR[L] = lineRanges(d.firstChild, 0, d.firstChild ? d.firstChild.data : '', ta);
    }
    function lineOff(ta, d) {
        const L = Array.prototype.indexOf.call(d.parentElement.children, d);
        if (L < 0 || !ta._pcLineR[L]) return;
        ta._pcLineR[L].forEach(([h, r]) => h.delete(r));
        ta._pcLineR[L] = null;
    }
    // What clips the lines: the layer when the box scrolls its own text, else the window or box that scrolls it (a
    // grown box in a scrolling window), else the screen.
    function clipOf(ta) {
        if (ta.scrollHeight > ta.clientHeight + 1) return ta._pcView;
        for (let e = ta.parentElement; e && e !== document.body; e = e.parentElement) {
            const oy = getComputedStyle(e).overflowY;
            if ((oy === 'auto' || oy === 'scroll' || oy === 'hidden') && e.scrollHeight > e.clientHeight + 1) return e;
        }
        return null;
    }
    function lineWatch(ta) {
        if (!ta._pcIO) ta._pcIO = new IntersectionObserver(es => es.forEach(e => {
            const d = e.target;
            if (!d.parentElement || !ta._pcLineR) return;
            d._near = e.isIntersecting;
            if (e.isIntersecting) lineOn(ta, d); else lineOff(ta, d);
        }), { root: clipOf(ta), rootMargin: '600px 0px' });
        return ta._pcIO;
    }
    function hlLines(ta, v, t, tkChanged) {
        const o = ta._pcText;
        if (tkChanged || o == null || !ta._pcLineR || ta._pcLines !== v || v.childElementCount !== ta._pcLineR.length) {
            hlClear(ta);
            v.textContent = '';
            ta._pcWaves = [];
            ta._pcWaveKey = null;
            const f = document.createDocumentFragment(), ls = t.split('\n');
            ls.forEach(l => f.appendChild(lineDiv(l)));
            v.appendChild(f);
            ta._pcLineR = ls.map(() => null);
            const io = lineWatch(ta);
            [...v.children].forEach(d => io.observe(d));
            ta._pcLines = v;
            ta._pcText = t;
            ta._pcNear = false;   // colored on screen at once (nearNow, from draw)
            return;
        }
        const max = Math.min(o.length, t.length);
        let p = 0, s = 0;
        while (p < max && o.charCodeAt(p) === t.charCodeAt(p)) p++;
        while (s < max - p && o.charCodeAt(o.length - 1 - s) === t.charCodeAt(t.length - 1 - s)) s++;
        const oa = linesBefore(o, p), ob = linesBefore(o, o.length - s), nb = linesBefore(t, t.length - s);
        for (let L = oa; L <= ob; L++) (ta._pcLineR[L] || []).forEach(([h, r]) => h.delete(r));
        // The lines oa..nb of the new text in place of oa..ob of the old: the same line count (a key in a line) changes
        // the blocks' text; otherwise those blocks are replaced. The lines typed in are near the screen: coloured now.
        let off = t.lastIndexOf('\n', p - 1) + 1;
        const fresh = [], kids = v.children, same = nb - oa === ob - oa, io = lineWatch(ta);
        for (let L = oa; L <= nb; L++) {
            let e = t.indexOf('\n', off);
            if (e < 0) e = t.length;
            const line = t.slice(off, e);
            if (same) {
                const d = kids[L];
                if (d.firstChild) d.firstChild.data = line; else if (line) d.appendChild(document.createTextNode(line));
                if (!line && d.firstChild) d.firstChild.remove();
                fresh.push(d._near === false ? null : lineRanges(d.firstChild, 0, line, ta));
            } else fresh.push([lineDiv(line), line]);
            off = e + 1;
        }
        if (!same) {
            const at = kids[ob + 1] || null;
            for (let L = ob; L >= oa; L--) { io.unobserve(kids[L]); kids[L].remove(); }
            const f = document.createDocumentFragment();
            fresh.forEach(([d]) => f.appendChild(d));
            v.insertBefore(f, at);
            fresh.forEach(([d, line], i) => { fresh[i] = lineRanges(d.firstChild, 0, line, ta); io.observe(d); });
        }
        ta._pcLineR.splice(oa, ob - oa + 1, ...fresh);
        ta._pcText = t;
    }
    // The layer's text, and its colors as ranges of it (none while it's faded).
    // The [tag:0.5] waves as stretches of the text (drawn by hlWaves() once the layer is placed).
    function hlLay(ta, v, t, muted, tkChanged) {
        if (!muted && t.length > BIG && WC_TEXT.has(ta.id)) return hlLines(ta, v, t, tkChanged);
        hlClear(ta);
        v.textContent = t + '\n';
        ta._pcWaves = [];
        ta._pcWaveKey = null;
        if (muted || !t) return;
        const { cls, warnAt } = classes(t, WC_TEXT.has(ta.id), tcMarks(ta, t)), node = v.firstChild, n = t.length;
        let start = 0, cur = null, waveAt = -1;
        const close = i => {
            if (cur && i > start && (cur.color || cur.bg)) {
                const r = new Range();
                r.setStart(node, start);
                r.setEnd(node, i);
                const h = hlFor(cur.color, cur.bg);
                h.add(r);
                ta._pcRanges.push([h, r]);
            }
        };
        for (let i = 0; i <= n; i++) {
            if ((warnAt[i] & 2) && waveAt >= 0) { ta._pcWaves.push([waveAt, i]); waveAt = -1; }
            if ((warnAt[i] & 1) && i < n) waveAt = i;
            const st = i < n ? hlStyleOf(cls[i]) : null;
            const look = st && { color: st.color, bg: st.bg };
            if (!cur || !look || look.color !== cur.color || look.bg !== cur.bg) { close(i); start = i; cur = look; }
        }
    }
    // A wavy underline under each [tag:0.5], one piece per line it runs over. (A ::highlight() wavy underline is
    // restarted by Chrome on every piece of text it paints, so a long tag's wave came out broken.) Drawn again when the
    // text, the layer's width or its font size changes.
    function hlWaves(ta, v) {
        const waves = ta._pcWaves || [];
        const key = v.style.width + '|' + v.style.fontSize + '|' + waves.length;
        if (ta._pcWaveKey === key) return;
        v.querySelectorAll('.pc-wv').forEach(d => d.remove());
        ta._pcWaveKey = key;
        const node = v.firstChild;
        if (!waves.length || !node || node.nodeType !== 3) return;
        const box = v.getBoundingClientRect();
        if (!box.width) { ta._pcWaveKey = null; return; }
        const x0 = box.left + v.clientLeft - v.scrollLeft, y0 = box.top + v.clientTop - v.scrollTop;
        waves.forEach(([a, b]) => {
            const r = new Range();
            r.setStart(node, a);
            r.setEnd(node, Math.min(b, node.length));
            // One per line: rects on the same line joined.
            const lines = [];
            Array.from(r.getClientRects()).forEach(c => {
                if (!c.width) return;
                const l = lines.find(x => Math.abs(x.bottom - c.bottom) < 2);
                if (l) { l.left = Math.min(l.left, c.left); l.right = Math.max(l.right, c.right); } else lines.push({ left: c.left, right: c.right, bottom: c.bottom });
            });
            lines.forEach(l => {
                const d = document.createElement('div');
                d.className = 'pc-wv';
                d.style.left = (l.left - x0) + 'px';
                d.style.top = (l.bottom - y0 - 3) + 'px';
                d.style.width = (l.right - l.left) + 'px';
                v.appendChild(d);
            });
        });
    }

    // paint() as HTML for one line or text shown elsewhere (the LIST view, Analyze, the Prompt Guide), without the layer's last newline.
    const html = (t, perLine) => paint(String(t || ''), !!perLine).replace(/\n$/, '');
    const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textTransform', 'tabSize',
        'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
        'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius', 'boxSizing', 'textAlign', 'wordBreak', 'overflowWrap'];
    const boxes = new Set();
    const valueDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    let ro = null, mo = null;
    // Text put in by the app (a style, a wildcard, a restore) sets .value without an input event.
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', { ...valueDesc, set(x) { valueDesc.set.call(this, x); if (this._pcView) soon(this); } });
    // The layer's font size, checked against how wide the box itself draws text. The same font and size can still draw
    // wider in the layer than in the box: Android's WebView can enlarge page text (the phone's font size, text
    // autosizing) but never a text box. The caret then falls behind the colored text as a line grows, and the colored
    // text wraps lower than the box's own (taps below the box's last line find no text). Measured once per font: the
    // growth of one line, so the box's fixed caret room doesn't count; within 0.4% it's left as it is.
    const fitted = new Map();
    const UNIT = 'masterpiece, best quality, 1girl, (looking at viewer:1.2), ';
    function fittedSize(ta, v, cs) {
        const key = [cs.fontFamily, cs.fontSize, cs.fontWeight, cs.fontStyle, cs.letterSpacing, cs.wordSpacing, window.innerWidth].join('|');
        if (fitted.has(key)) return fitted.get(key);
        const base = parseFloat(cs.fontSize);
        let size = cs.fontSize;
        try {
            const box = ta.cloneNode(false);
            box.removeAttribute('id');
            box.setAttribute('wrap', 'off');
            box.setAttribute('aria-hidden', 'true');
            box.tabIndex = -1;
            Object.assign(box.style, { position: 'absolute', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'pre', width: '40px', height: '30px', overflow: 'scroll' });
            ta.parentElement.appendChild(box);
            const boxWidth = s => { valueDesc.set.call(box, s); return box.scrollWidth; };
            const boxGrowth = boxWidth(UNIT.repeat(6)) - boxWidth(UNIT);
            box.remove();
            // Measured on a hidden copy of the layer (the layer itself left alone: changing it drew it again, blank for a frame).
            const m = v.cloneNode(false);
            m.removeAttribute('id');
            m.setAttribute('aria-hidden', 'true');
            // From the box's own size every time (the layer's fitted size would measure as right and give the box's size back).
            Object.assign(m.style, { visibility: 'hidden', pointerEvents: 'none', display: 'block', left: '0', top: '0', fontSize: cs.fontSize });
            v.parentElement.appendChild(m);
            const span = document.createElement('span');
            span.style.whiteSpace = 'pre';
            m.appendChild(span);
            const layerGrowth = () => { span.textContent = UNIT.repeat(6); const a = span.getBoundingClientRect().width; span.textContent = UNIT; return a - span.getBoundingClientRect().width; };
            let ratio = boxGrowth > 0 ? layerGrowth() / boxGrowth : 1;
            const first = ratio;
            // Corrected, then measured again (an enlargement isn't always in proportion to the size asked for).
            for (let i = 0; i < 3 && boxGrowth > 0 && Math.abs(ratio - 1) > 0.004; i++) {
                const now = parseFloat(m.style.fontSize || cs.fontSize);
                m.style.fontSize = (now / ratio).toFixed(3) + 'px';
                ratio = layerGrowth() / boxGrowth;
            }
            const got = m.style.fontSize;
            m.remove();
            if (Math.abs(first - 1) > 0.004) {
                size = got;
                if (window.dbg) window.dbg(`prompt colors: the layer drew text x${first.toFixed(3)} the box's width (${cs.fontSize} ${cs.fontFamily.split(',')[0]}); set to ${size}, now x${ratio.toFixed(3)}`);
            }
        } catch (e) {
            size = base + 'px';
        }
        fitted.set(key, size);
        return size;
    }
    // Measured again when anything could change it: the window's size, the web fonts arriving after start-up, and a box
    // being focused to type in (cheap: two measurements).
    window.addEventListener('resize', () => fitted.clear());
    if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => { fitted.clear(); boxes.forEach(soon); });

    // Lines the layer up with its box (size, place, scroll) and copies how the box draws text.
    function place(ta) {
        const v = ta._pcView;
        if (!v) return;
        // Hidden with its parent (a tab or window not shown), the layer is hidden too and kept as it is, ready when the
        // parent is shown again (hiding it would leave the box empty until the next frames redraw it).
        if (!ta.offsetParent) { if (ta.parentElement && ta.parentElement.getClientRects().length) v.style.display = 'none'; return; }
        // The box moved into another parent (a SHOW ALL wrap, cfg.js capPill()): the layer goes with it.
        const parent = ta.parentElement;
        if (parent && v.parentElement !== parent) {
            if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
            parent.appendChild(v);
            if (ro) ro.observe(parent);
            // Moving the layer collapses the Ranges in it: coloured again.
            if (HL && ta._pcLast != null) { hlClear(ta); hlLay(ta, v, ta._pcLast, ta._pcMuted); }
        }
        v.style.display = '';
        const cs = getComputedStyle(ta);
        COPY.forEach(k => { v.style[k] = cs[k]; });
        const fs = fittedSize(ta, v, cs);
        if (v.style.fontSize !== fs) v.style.fontSize = fs;
        v.style.left = ta.offsetLeft + 'px';
        v.style.top = ta.offsetTop + 'px';
        // The box's exact size (offsetWidth rounds it, and a fifth of a pixel less room wraps a line sooner than the box
        // does); from its layout, not its rect, so a window's opening scale doesn't come into it. The style gives three
        // decimals and layout rounds down to 1/64px, so 0.005px more lands on the box's own size.
        const edges = k => parseFloat(cs[k + 'Left'] || 0) + parseFloat(cs[k + 'Right'] || 0);
        const edgesV = k => parseFloat(cs[k + 'Top'] || 0) + parseFloat(cs[k + 'Bottom'] || 0);
        const border = cs.boxSizing === 'border-box';
        v.style.width = ((border ? parseFloat(cs.width) : parseFloat(cs.width) + edges('padding') + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)) + 0.005) + 'px';
        v.style.height = ((border ? parseFloat(cs.height) : parseFloat(cs.height) + edgesV('padding') + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)) + 0.005) + 'px';
        // A scroll bar takes room from the box's text; the layer gives up the same.
        const bar = ta.offsetWidth - ta.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
        if (bar > 0) v.style.paddingRight = (parseFloat(cs.paddingRight) + bar) + 'px';
        // A box shown faded (the negative at CFG 1) fades its colors too.
        v.style.opacity = cs.opacity;
        v.classList.toggle('pc-muted', ta.classList.contains('neg-prompt-inert') || ta.disabled);
        v.scrollTop = ta.scrollTop;
        if (HL) hlWaves(ta, v);
    }
    // The lines on (or near) the screen colored as soon as the layer is laid out, not when the observer first reports
    // them (a frame or two later: a big wildcard opened with white text, then colored). Once per new layer; a hidden
    // one waits for the draw that shows it (the resize observer's, before that frame is drawn).
    function nearNow(ta, v) {
        if (ta._pcNear !== false || !ta._pcLineR || !v.offsetParent) return;
        ta._pcNear = true;
        const c = clipOf(ta), R = c ? c.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        for (const d of v.children) {
            const r = d.getBoundingClientRect();
            if (r.bottom < R.top - 600) continue;
            if (r.top > R.bottom + 600) break;
            d._near = true; lineOn(ta, d);
        }
    }
    // Tag check (tagcheck.js): marks leave out only the tag being typed (typed into since the cursor moved to it); the
    // key changes when that tag, the settings, the tag file or the box's saved default change.
    const tcOn = ta => !!(window.TagCheck && TagCheck.forBox(ta));
    function tcSeg(ta) {
        if (document.activeElement !== ta) return 'x';
        const c = ta.selectionStart, seg = TagCheck._segments(valueDesc.get.call(ta)).find(([a, b]) => c >= a && c <= b);
        return seg ? seg[0] : 'o';
    }
    const tcCaret = ta => (ta._tcEdit && document.activeElement === ta ? ta.selectionStart : null);
    function tcMarks(ta, t) { return tcOn(ta) ? TagCheck.marks(t, tcCaret(ta), ta) : null; }
    function tcKey(ta, t) {
        if (!tcOn(ta)) return '';
        return (TagCheck.ready() ? 'r' : 'n') + TagCheck.stamp() + (tcCaret(ta) == null ? 'x' : tcSeg(ta)) + '\u0000' + TagCheck.defaultText(ta);
    }
    function draw(ta) {
        const v = ta._pcView;
        if (!v) return;
        if (!ta.isConnected) { if (HL) hlClear(ta); boxes.delete(ta); return; }
        const t = valueDesc.get.call(ta);
        const muted = ta.classList.contains('neg-prompt-inert') || ta.disabled;
        const tk = tcKey(ta, t);
        const tkChanged = tk !== ta._pcTc;
        if (t !== ta._pcLast || tkChanged || (HL && muted !== ta._pcMuted)) {
            ta._pcLast = t;
            ta._pcTc = tk;
            ta._pcMuted = muted;
            if (HL) hlLay(ta, v, t, muted, tkChanged);
            else v.innerHTML = paint(t, WC_TEXT.has(ta.id), tcMarks(ta, t));
        }
        place(ta);
        if (HL) nearNow(ta, v);
    }
    const queue = new Set();
    let raf = 0;
    function soon(ta) { queue.add(ta); if (!raf) raf = requestAnimationFrame(() => { raf = 0; const q = [...queue]; queue.clear(); q.forEach(draw); }); }
    function attach(ta) {
        if (ta._pcView || !ta.id || !BOX.test(ta.id)) return;
        const parent = ta.parentElement;
        if (!parent) return;
        if (getComputedStyle(parent).position === 'static') { parent.style.position = 'relative'; ta._pcParentPos = true; }
        const v = document.createElement('div');
        v.className = 'pc-view';
        v.setAttribute('aria-hidden', 'true');
        // At the end of the box's parent, out of the way of what the app keeps just after the box (the BACKGROUND tag,
        // LoRA sliders); placed over the box by position.
        parent.appendChild(v);
        ta._pcView = v;
        ta.classList.add('pc-on');
        // A box with its own .value (LoRA sliders, scene.js): that one wrapped too, as the prototype's is (below).
        const own = Object.getOwnPropertyDescriptor(ta, 'value');
        if (own && own.set && !ta._pcOwn) {
            ta._pcOwn = own;
            Object.defineProperty(ta, 'value', { configurable: true, enumerable: own.enumerable, get: own.get, set(x) { own.set.call(this, x); if (this._pcView) soon(this); } });
        }
        // Typing redraws the colored text at once, in the same frame as the caret moves; on the next frame it would
        // trail the caret on every key. (The box is already fitted by then: auto-grow's listener runs first, cfg.js.)
        ta._pcIn = () => { if (tcOn(ta)) { ta._tcEdit = true; ta._tcSeg = tcSeg(ta); } queue.delete(ta); draw(ta); };
        ta._pcFocus = () => { fitted.clear(); queue.delete(ta); draw(ta); };
        ta._pcScroll = () => { v.scrollTop = ta.scrollTop; };
        ta.addEventListener('input', ta._pcIn);
        ta.addEventListener('scroll', ta._pcScroll, { passive: true });
        ta.addEventListener('focus', ta._pcFocus);
        // The tag check marks the tag just left once the cursor moves on or the box loses focus.
        ta._pcBlur = () => { ta._tcEdit = false; if (tcOn(ta)) soon(ta); };
        ta.addEventListener('blur', ta._pcBlur);
        if (ro) { ro.observe(ta); ro.observe(parent); }
        if (mo) mo.observe(ta, { attributes: true, attributeFilter: ['class', 'disabled', 'style'] });
        boxes.add(ta);
        draw(ta);
    }
    function detach(ta) {
        if (!ta._pcView) return;
        ta._pcView.remove();
        delete ta._pcView;
        ta.classList.remove('pc-on');
        ta.removeEventListener('input', ta._pcIn);
        ta.removeEventListener('scroll', ta._pcScroll);
        ta.removeEventListener('focus', ta._pcFocus);
        ta.removeEventListener('blur', ta._pcBlur);
        if (ta._pcParentPos) { if (ta.parentElement) ta.parentElement.style.position = ''; delete ta._pcParentPos; }
        if (HL) hlClear(ta);
        delete ta._pcLast;
        delete ta._pcMuted;
        boxes.delete(ta);
    }
    function scan(root) {
        if (!on()) return;
        (root && root.querySelectorAll ? root : document).querySelectorAll('textarea[id]').forEach(attach);
        if (root && root.tagName === 'TEXTAREA') attach(root);
    }
    function apply() {
        if (on()) { scan(document); boxes.forEach(soon); } else [...boxes].forEach(detach);
        // The Wildcards editor's LIST view draws its options with these colors too.
        if (window.WcList && document.getElementById('wcListRows')) try { WcList.paint(); } catch (e) { }
    }
    window.togglePromptColors = function (v) {
        localStorage.setItem(KEY, v ? 'true' : 'false');
        apply();
    };
    window.openPromptColorsHelp = function (e) {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        const m = document.getElementById('promptColorsHelpModal');
        if (m) m.classList.remove('hidden');
    };
    window.closePromptColorsHelp = function () { document.getElementById('promptColorsHelpModal')?.classList.add('hidden'); };
    // The Prompt Guide: its examples colored as the prompt boxes are (whether or not the setting is on).
    window.openPromptGuide = function (e) {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        const m = document.getElementById('promptGuideModal');
        if (!m) return;
        m.querySelectorAll('.pg-ex').forEach(x => { if (!x.dataset.done) { x.innerHTML = html(x.dataset.ex, false); x.classList.add('pc-text'); x.dataset.done = '1'; } });
        if (m.classList.contains('hidden') && typeof lockBodyScroll === 'function') lockBodyScroll();
        m.classList.remove('hidden');
        const g = m.querySelector('.wc-guide');
        if (g) g.scrollTop = 0;
    };
    window.closePromptGuide = function () {
        const m = document.getElementById('promptGuideModal');
        if (!m || m.classList.contains('hidden')) return;
        m.classList.add('hidden');
        if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
    };
    // The tag check: the cursor moving to another tag in a box redraws it (draw() skips when nothing changed).
    document.addEventListener('selectionchange', () => {
        const a = document.activeElement;
        if (!a || !a._pcView || !tcOn(a)) return;
        const s = tcSeg(a);
        if (s !== a._tcSeg) { a._tcSeg = s; a._tcEdit = false; }
        soon(a);
    });
    window.PromptColors = { paint, html, on, apply, refresh: () => boxes.forEach(soon) };
    function start() {
        const sw = document.getElementById('cfgPromptColorsSwitch');
        if (sw) sw.checked = on();
        // A box's class or style changing (faded, shown) without a resize.
        mo = new MutationObserver(ms => ms.forEach(mu => { if (mu.target._pcView) soon(mu.target); }));
        // Placed in the same frame: a resize observer runs after layout and before the frame is drawn, so waiting for the
        // next frame showed one frame with the layer where it was.
        if (window.ResizeObserver) ro = new ResizeObserver(entries => entries.forEach(en => { const t = en.target; if (t.tagName === 'TEXTAREA') draw(t); else t.querySelectorAll(':scope > textarea.pc-on').forEach(draw); }));
        // A tab or a generation mode shown: its boxes placed before the frame is drawn (they're only placed while shown).
        const placeShown = () => boxes.forEach(ta => { if (ta.offsetParent) draw(ta); });
        const hook = fn => { const f = window[fn]; if (typeof f !== 'function' || f._pcHook) return; const g = function () { const r = f.apply(this, arguments); placeShown(); return r; }; g._pcHook = true; window[fn] = g; };
        ['setMode', 'switchTab', 'setInpaintTopMode'].forEach(hook);
        window.addEventListener('load', () => ['setMode', 'switchTab', 'setInpaintTopMode'].forEach(hook));
        apply();
        // Boxes made later (LoRA and style editors, Forge Couple regions, More Settings).
        new MutationObserver(ms => { if (!on()) return; ms.forEach(mu => mu.addedNodes.forEach(nd => { if (nd.nodeType === 1) scan(nd); })); }).observe(document.body, { childList: true, subtree: true });
        // Sections opening and closing move boxes without resizing them.
        document.addEventListener('click', () => { if (boxes.size) setTimeout(() => boxes.forEach(soon), 0); }, true);
        window.addEventListener('resize', () => boxes.forEach(soon));
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { boxes.forEach(ta => { delete ta._pcLast; soon(ta); }); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
