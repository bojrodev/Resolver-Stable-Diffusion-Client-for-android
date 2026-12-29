// Wildcard engine: a library compiled once per change; texts resolved (__wildcards__, {a|b} choices, ${variables}, tags,
// filters, conditions and rules) with an optional trace of every pick and a list of problems. wildcards.js sits on top.
(function () {
    const TOKEN = /__([A-Za-z0-9(-](?:(?!__)[A-Za-z0-9_ ()-])*?)__/g;
    // __name(season=winter, mood=calm)__: the wildcard with those variables set while it is picked; __name[indoor & !wet]__:
    // only its options whose tags fit.
    const CALL = /__([A-Za-z0-9(-](?:(?!__)[A-Za-z0-9_ ()-])*?)(?:\(([^()]*=[^()]*)\))?(?:\[([^\[\]]*)\])?__/g;
    const MAX_DEPTH = 16;
    // An option line: "3::a" three times as likely, "?winter:: coat" only when that holds, "library ## indoor" tagged (never
    // sent). A line "## indoor" tags every option, "#! …" is a rule (below); other lines starting with # are notes.
    const WEIGHT = /^(\d+(?:\.\d+)?)\s*::\s*/;
    const COND = /^\?([^:]*(?::(?!:)[^:]*)*)::\s*/;
    const nameKey = name => String(name).trim().replace(/\s+/g, '_').toLowerCase();
    // A ${variable}'s name: spaces and "_" are the same (${beach sandals} = ${beach_sandals}).
    const varKey = name => String(name).trim().toLowerCase().replace(/[\s_]+/g, ' ');
    const tagList = t => String(t || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    function parseOption(l) {
        let t = String(l).trim(), weight = 1, cond = null, tags = [];
        const w = WEIGHT.exec(t);
        if (w) { weight = Number(w[1]); t = t.slice(w[0].length); }
        const c = COND.exec(t);
        if (c) { cond = c[1].trim(); t = t.slice(c[0].length); }
        const h = t.indexOf('##');
        if (h > 0 || (h === 0 && cond)) { tags = labelList(t.slice(h + 2)); t = t.slice(0, h).trim(); }
        return { text: t, weight, cond, tags };
    }
    const weighted = w => {
        const all = w.lines.map(l => String(l).trim()).filter(Boolean);
        const shared = all.filter(l => l.startsWith('##')).flatMap(l => tagList(l.slice(2)));
        // An option with a condition and labels but no text is an empty pick that gives its labels.
        return all.filter(l => !l.startsWith('#')).map(parseOption).filter(o => o.text || (o.cond && o.tags.length))
            .map(o => (shared.length ? { ...o, tags: [...new Set([...shared, ...o.tags])] } : o));
    };
    // The random numbers: Math.random, or a seeded one while withRandom() runs (Same seed, same picks).
    let rnd = Math.random;
    function withRandom(r, fn) {
        const was = rnd;
        rnd = r || Math.random;
        try { return fn(); } finally { rnd = was; }
    }
    // A repeatable sequence from a number (mulberry32).
    function seeded(n) {
        let a = (Number(n) >>> 0) ^ 0x9e3779b9;
        return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    }
    function weightedPick(opts) {
        const total = opts.reduce((s, o) => s + o.weight, 0);
        if (!(total > 0)) return opts[Math.floor(rnd() * opts.length)].text;
        let r = rnd() * total;
        for (const o of opts) { r -= o.weight; if (r < 0) return o.text; }
        return opts[opts.length - 1].text;
    }

    // ---- the library ----
    // { byKey: Map(key -> { w, opts }) }, built again only when the list changes.
    let lastList = null, lastLib = null;
    function compile(list) {
        if (list === lastList && lastLib) return lastLib;
        const byKey = new Map();
        list.forEach(w => { const k = nameKey(w.name); if (!byKey.has(k)) byKey.set(k, { w, opts: null }); });
        lastList = list;
        lastLib = { list, byKey };
        return lastLib;
    }
    // The 3.8 starter set renamed camera angles. Existing custom lists win.
    function entry(lib, name) {
        const key = nameKey(name);
        return lib.byKey.get(key) || (key === 'camera_angles' && lib.byKey.get('angles')) || null;
    }
    // __outfits*__ / __outfits/*__: the library's wildcards whose names fit (a "/" or "_" as a space, * as anything).
    const GLOB = /__((?:(?!__)[A-Za-z0-9_ ()\/*-])*\*(?:(?!__)[A-Za-z0-9_ ()\/*-])*)__/g;
    const globKey = t => String(t).toLowerCase().replace(/[\/_]+/g, ' ').replace(/\s+/g, ' ').trim();
    function globNames(lib, pat) {
        if (!lib.globs) lib.globs = new Map();
        const k = globKey(pat);
        if (!lib.globs.has(k)) {
            const re = new RegExp('^' + k.split(/\*+/).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
            lib.globs.set(k, lib.list.map(w => w.name).filter(n => re.test(globKey(n))));
        }
        return lib.globs.get(k);
    }
    const hasGlob = (t, lib) => typeof t === 'string' && t.indexOf('*') >= 0 && [...t.matchAll(GLOB)].some(m => globNames(lib, m[1]).length);
    const globs = (t, lib) => t.replace(GLOB, (m, pat) => { const n = globNames(lib, pat); return n.length ? `{${n.map(x => `__${x}__`).join('|')}}` : m; });
    // Every label the library's options have.
    function labelsOf(lib) {
        if (!lib.labels) { lib.labels = new Set(); lib.byKey.forEach(e => optsOf(e).forEach(o => o.tags.forEach(t => lib.labels.add(t)))); }
        return lib.labels;
    }
    const optsOf = e => e.opts || (e.opts = weighted(e.w));

    // ---- rules ----
    // "#! a excludes b" (either way round), "#! excludes b" (none at all), "#! a requires b", "#! one of: a, b, c"; tags may
    // be lists. They apply to the image once their wildcard is used (picked first: ordered()); rules alone give nothing.
    // "#! last": the wildcard is picked after the rest of the text (finishLate()).
    // Labels with a second name (the unisex one): read as the first everywhere.
    const LABEL_SAME = { underwear: 'panties' };
    const labelOf = t => LABEL_SAME[t] || t;
    const labelList = t => tagList(t).map(labelOf);
    function parseRule(line) {
        const t = line.slice(2).trim().toLowerCase();
        if (t === 'last') return { type: 'last', src: line };
        const one = /^one of\s*:?\s*(.+)$/.exec(t);
        if (one) return { type: 'one', tags: labelList(one[1]), src: line };
        const m = /^(?:(.+?)\s+)?(excludes|requires)\s+(.+)$/.exec(t);
        if (!m || !m[1] && m[2] === 'requires') return { type: 'bad', src: line };
        return { type: m[2], a: m[1] ? labelList(m[1]) : null, b: labelList(m[3]), src: line };
    }
    const rulesOf = e => e.rules || (e.rules = e.w.lines.map(l => String(l).trim()).filter(l => l.startsWith('#!')).map(parseRule));
    // Why an option with these tags breaks a rule given what is picked, or ''.
    function ruleBreak(tags, s) {
        if (!s.rules.length || !tags.length) return '';
        const picked = s.tags, has = t => picked.has(t);
        for (const r of s.rules) {
            if (r.type === 'excludes' && (!r.a ? tags.some(t => r.b.includes(t)) : tags.some(t => r.a.includes(t)) && r.b.some(has) || tags.some(t => r.b.includes(t)) && r.a.some(has))) return r.src;
            if (r.type === 'requires' && tags.some(t => r.a.includes(t)) && !r.b.every(has)) return r.src;
            if (r.type === 'one' && tags.some(t => r.tags.includes(t) && !has(t)) && r.tags.some(has)) return r.src;
        }
        return '';
    }

    // ---- resolving ----
    // s: memo keeps the nth use of a wildcard or choice the same across an image's texts; vars, tags and rules are the
    // image's (image()); index is its place in Batch Count (in-order picks); trace collects every pick.
    const image = () => ({ vars: new Map(), tags: new Set(), rules: [], ruled: new Set() });
    // Emphasize tags with a wildcard (wildcards.js sets it per job): a picked option's tags holding a wildcard and words
    // bracketed; not a lone wildcard, nor a tag with brackets, a choice, a LoRA, :: or a leading ? / #.
    let emphOn = false;
    const setEmph = on => { emphOn = !!on; };
    const CALL1 = /__[^_\s](?:(?!__).)*?__/;
    const emphasize = t => String(t).split('\n').map(line => line.split(',').map(part => {
        const x = part.trim();
        if (!x || !CALL1.test(x) || /^__[^_\s](?:(?!__).)*?__$/.test(x) || /[()\[\]{}<>|]|::|^[?#]/.test(x)) return part;
        return part.replace(x, `(${x})`);
    }).join(',')).join('\n');
    // ---- ~word~ typed in the prompt steers picks ----
    // Letters, numbers, spaces, ' _ and - (an underscore read as a space: ~blue_hair~ is ~blue hair~).
    const STEER = /^\s*(~?)\s*([\p{L}\p{N}][\p{L}\p{N}\s'_-]*?)\s*(~?)\s*$/u;
    // Brackets and a weight around one are read through ("(~red~:1.2)" and "~(red:1.2)" are ~red~ and ~red).
    const unbracket = t => {
        const s = String(t || '');
        if (!/[()\[\]]/.test(s)) return s;
        const m = /^\s*(~?)\s*([\s\S]*?)\s*(~?)\s*$/.exec(s);
        return m[1] + m[2].replace(/^[(\[]+\s*/, '').replace(/\s*(?::\s*-?[\d.]+)?\s*[)\]]+$/, '') + m[3];
    };
    // nat (a tab written in sentences): only ~word~ and ~word steer; "she says hi~" is text.
    const steerOf = (t, nat) => {
        const m = STEER.exec(unbracket(t));
        if (!m || !(m[1] || m[3]) || (nat && !m[1])) return null;
        return { w: m[2].toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim(), how: m[1] && m[3] ? 'in' : m[1] ? 'end' : 'start' };
    };
    // The prompt's steering words, and the prompt without them. Tag-style (not nat): a ~ left in a tag that isn't
    // steering (a lone ~, "red~~") is taken off; one in { } or a <...> tag, or an emoticon (":~"), is left.
    // A line's comma parts, not splitting inside { } or < > (a choice's options and a LoRA tag stay whole).
    function topParts(line) {
        const out = []; let d = 0, from = 0;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '{' || c === '<') d++;
            else if ((c === '}' || c === '>') && d > 0) d--;
            else if (c === ',' && d === 0) { out.push(line.slice(from, i)); from = i + 1; }
        }
        out.push(line.slice(from));
        return out;
    }
    // ~word~ inside a longer part ("a woman ~sitting~", what {~standing~|~sitting~} gives): steering too (9).
    const STEER_IN = /(^|\s)~([\p{L}\p{N}][\p{L}\p{N}\s'_-]*?)~(?=\s|$)/gu;
    function steerSplit(text, nat) {
        const terms = [];
        const out = String(text || '').split('\n').map(line => topParts(line).map(part => {
            // A { } choice or a <...> tag: as typed (a choice of ~ tags steers through steerChoices()).
            if (/[{}<>]/.test(part)) return part;
            const t = steerOf(part, nat); if (t) { terms.push(t); return null; }
            if (part.includes('~') && STEER_IN.test(part)) {
                STEER_IN.lastIndex = 0;
                part = part.replace(STEER_IN, (m, pre, w) => { terms.push({ w: w.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim(), how: 'in' }); return pre; }).replace(/\s{2,}/g, ' ').replace(/\s+$/, '');
                if (!part.trim()) return null;
            }
            STEER_IN.lastIndex = 0;
            // An emoticon tag (":~", no letters or numbers) is a real tag and stays.
            if (!nat && part.includes('~') && !/[{}|<>]/.test(part) && (/[\p{L}\p{N}]/u.test(part) || !part.replace(/[~\s]/g, ''))) { const p = part.replace(/~+/g, ''); return p.trim() ? p : null; }
            return part;
        }).filter(p => p !== null).join(',')).join('\n');
        return { terms, text: out.replace(/^[\s,]+/, '') };
    }
    let preferNow = [];
    const setPrefer = terms => { preferNow = Array.isArray(terms) ? terms : []; };
    // The text's top-level { } bodies, in order.
    function topBraces(t) {
        const out = []; let d = 0, from = -1;
        for (let i = 0; i < t.length; i++) {
            if (t[i] === '{') { if (d++ === 0) from = i + 1; }
            else if (t[i] === '}' && d > 0 && --d === 0) out.push(t.slice(from, i));
        }
        return out;
    }
    // { } choices with a ~ tag among their options ("{~red~|~blue~}"): chosen first (kept in the image's memo, so the
    // full text gets the same), and a ~ tag picked steers all of this text's picks. Returns the terms added.
    function steerChoices(text, lib, s, nat) {
        const t = String(text || '');
        if (!t.includes('~') || !t.includes('{')) return [];
        // Counted from where the text's own resolving will count from, so each choice keeps its pick.
        const terms = [], count = s.count;
        s.count = new Map(count);
        try {
            topBraces(t).forEach(body => {
                const v = parseVariant(body, false);
                // An option with a ~ tag among others ("~standing~, smile") counts too.
                if (!v || !v.opts.some(o => String(o.text).split(',').some(p => steerOf(p, nat)) || STEER_IN.test(String(o.text)))) { STEER_IN.lastIndex = 0; return; }
                STEER_IN.lastIndex = 0;
                const out = variant(v, lib, s, 0, null);
                String(out || '').split(',').forEach(p => { const x = steerOf(p, nat); if (x) terms.push(x); else for (const m of String(p).matchAll(STEER_IN)) terms.push({ w: m[2].toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim(), how: 'in' }); });
            });
        } finally { s.count = count; }
        if (terms.length) s.prefer = (s.prefer || preferNow).concat(terms);
        return terms;
    }
    // Every tag an option could give, its wildcards' options included (memo per library).
    const treeMemo = new WeakMap();
    function treeTags(text, lib, depth = 0, seen = new Set()) {
        const flat = String(text).replace(/[{}|]/g, ',').replace(/\$\$/g, ',');
        const out = new Set(tagList(flat.replace(new RegExp(CALL.source, 'g'), ',')).map(t => t.replace(/[()\[\]]|:\s*-?[\d.]+\s*$/g, '').trim()).filter(Boolean));
        if (depth > 6) return out;
        let memo = treeMemo.get(lib);
        if (!memo) { memo = new Map(); treeMemo.set(lib, memo); }
        for (const m of String(text).matchAll(new RegExp(CALL.source, 'g'))) {
            const k = nameKey(m[1]);
            if (seen.has(k)) continue;
            if (!memo.has(k)) {
                const e = entry(lib, m[1]), got = new Set();
                if (e) { seen.add(k); optsOf(e).forEach(o => treeTags(o.text, lib, depth + 1, seen).forEach(t => got.add(t))); seen.delete(k); }
                memo.set(k, got);
            }
            memo.get(k).forEach(t => out.add(t));
        }
        return out;
    }
    // How many of the steering words an option could give.
    const steerScore = (o, terms, lib) => { const tags = [...treeTags(o.text, lib)]; return terms.filter(p => tags.some(t => tildeHit(t, p))).length; };
    // 70 / 9: steering wins over ?conditions:: only when no allowed option has the steering words. Then the options a
    // condition left out that do have them are taken instead (filters, #! rules and the negative prompt still apply).
    function steerOverConds(all, opts, s, lib, filter, where) {
        const terms = s.prefer || preferNow;
        if (!terms.length || !all.some(o => o.cond)) return opts;
        if (opts.some(o => steerScore(o, terms, lib) > 0)) return opts;
        const alt = all.filter(o => o.cond && !opts.includes(o)
            && (!filter || check(filter, new Set(o.tags), s, where))
            && (!s.rules.length || !ruleBreak(o.tags, s))
            && !(s.avoid && s.avoid.tilde && s.avoid.tilde.length && tildeBanned(o, s, lib))
            && steerScore(o, terms, lib) > 0);
        return alt.length ? alt : opts;
    }
    // The options holding the most of the steering words (all of them when none holds any).
    function preferOpts(opts, s, lib) {
        const terms = s.prefer || preferNow;
        if (!terms.length || opts.length < 2) return opts;
        const score = o => steerScore(o, terms, lib);
        const sc = opts.map(score), best = Math.max(...sc);
        return best > 0 ? opts.filter((_, i) => sc[i] === best) : opts;
    }
    function state(o = {}) {
        const im = o.image || image();
        return { memo: o.memo || new Map(), count: o.count || new Map(), active: o.active || new Set(), index: o.index || 0, vars: im.vars, tags: im.tags, rules: im.rules, ruled: im.ruled, trace: o.trace || null, problems: o.problems || null, avoid: o.avoid || null, record: o.record || null, recIn: null, ban: o.ban || null, noRepeat: !!o.noRepeat, steer: o.steer || null, onPick: o.onPick || null, choose: o.choose || null };
    }

    // ---- conditions and filters ----
    // "indoor & !wet", "(a | b), c" (comma is and), "season=winter", "mood!=calm": a word is a tag (a filter's option's
    // own, a ?condition::'s picked for the image), name=value a variable.
    const exprCache = new Map();
    function parseExpr(src) {
        if (exprCache.has(src)) return exprCache.get(src);
        const toks = (src.match(/!=|[&|,!()]|[^&|,!()]+/g) || []).filter(t => t.trim());
        let i = 0;
        const peek = () => (toks[i] || '').trim(), next = () => toks[i++];
        function or() { let a = and(); while (peek() === '|') { next(); a = { op: '|', a, b: and() }; } return a; }
        function and() { let a = not(); while (peek() === '&' || peek() === ',') { next(); a = { op: '&', a, b: not() }; } return a; }
        function not() {
            if (peek() === '!') { next(); return { op: '!', a: not() }; }
            if (peek() === '(') { next(); const e = or(); if (peek() !== ')') throw new Error('bracket'); next(); return e; }
            let t = (next() || '').trim();
            if (!t) throw new Error('empty');
            if (peek() === '!=') { next(); return { op: '!=', name: varKey(t), value: (next() || '').trim().toLowerCase() }; }
            const eq = t.indexOf('=');
            return eq > 0 ? { op: '=', name: varKey(t.slice(0, eq)), value: t.slice(eq + 1).trim().toLowerCase() } : { op: 'tag', tag: labelOf(t.toLowerCase()) };
        }
        let ast;
        try {
            ast = or();
            if (i < toks.length) throw new Error('extra');
        } catch (e) { ast = { op: 'bad' }; }
        exprCache.set(src, ast);
        return ast;
    }
    function holds(ast, tags, s) {
        switch (ast.op) {
            case '|': return holds(ast.a, tags, s) || holds(ast.b, tags, s);
            case '&': return holds(ast.a, tags, s) && holds(ast.b, tags, s);
            case '!': return !holds(ast.a, tags, s);
            case 'tag': return tags.has(ast.tag) || wordHit(ast.tag, tags, s);
            case '=': case '!=': {
                const v = s.vars.get(ast.name), val = v && 'value' in v ? String(v.value).trim().toLowerCase() : '';
                return ast.op === '=' ? val === ast.value : val !== ast.value;
            }
            default: return false;
        }
    }
    // A condition word against the tags typed and picked: the tag itself, or its last word when the two aren't different
    // kinds of garment; ~ forms match as in the negative (labels too).
    const kindOfTag = t => { const w = parseWear(t); return w && w.act === 'add' ? w.kind : null; };
    function wordHit(word, tags, s) {
        const p = tildeOf(word), words = (s && s.tags && s.tags[WORDS]) || tags[WORDS];
        const same = (t, w) => { const a = kindOfTag(t), b = kindOfTag(w); return !a || !b || a === b; };
        if (p && [...tags].some(t => typeof t === 'string' && tildeHit(t, p))) return true;
        if (!words) return false;
        for (const t of words) {
            if (p ? tildeHit(t, p) && same(t, p.w) : t === word || (t.endsWith(' ' + word) && same(t, word))) return true;
        }
        return false;
    }
    function check(src, tags, s, where) {
        const ast = parseExpr(src);
        if (ast.op === 'bad') { problem(s, 'expr', `${where}: ${src}`); return false; }
        return holds(ast, tags, s);
    }
    // The options that may be picked now: their ?condition:: holds, with a filter their tags fit it, and they break no
    // rule (if the rules alone leave none, it is said so).
    function eligible(opts, s, filter, where, out = {}) {
        out.left = [];
        const fit = opts.filter(o => {
            if (o.cond && !check(o.cond, s.tags, s, where)) { out.left.push({ text: o.text, why: `?${o.cond}` }); return false; }
            if (filter && !check(filter, new Set(o.tags), s, where)) { out.left.push({ text: o.text, why: `[${filter}]` }); return false; }
            return true;
        });
        out.ruledOut = [];
        if (!s.rules.length) return fit;
        const ok = fit.filter(o => { const r = ruleBreak(o.tags, s); if (r) out.ruledOut.push({ text: o.text, rule: r }); return !r; });
        if (!ok.length && fit.length) problem(s, 'rules', where);
        return ok;
    }
    function problem(s, type, name) {
        if (s.problems && !s.problems.some(p => p.type === type && p.name === name)) s.problems.push({ type, name });
    }
    // A tag as compared: lower case, no weight or brackets, underscores as spaces.
    const plainTag = t => String(t).toLowerCase().replace(/_/g, ' ').replace(/[()\[\]{}]|:\s*-?[\d.]+/g, ' ').replace(/\s+/g, ' ').trim();
    // <...> (LoRA) tags go first: a LoRA file name can hold "__", which would pair with a wildcard's.
    const ownTags = text => text.replace(/<[^<>]*>/g, ',').replace(/__(?:(?!__)[\s\S])*?__/g, ',').replace(/\{[^{}]*\}/g, ',')
        .split(/[,\n]/).map(plainTag).filter(Boolean);
    // Clothing the prompt mentions, by kind: a tag holding one of these words gives the label (not "dress shirt" for
    // dress, nor a tag that says it's off: "jacket removed", "no hat"). Wildcards' own labels have the same names.
    const OUTFIT = [
        ['legs-covered', 'pants jeans trousers slacks shorts leggings pantyhose tights overalls jumpsuit hakama sweatpants joggers spats capris'],
        ['one-piece', 'leotard bodysuit catsuit unitard jumpsuit romper swimsuit plugsuit wetsuit monokini one-piece|sports bra|diving suit|playboy bunny'],
        ['leotard', 'leotard|playboy bunny'],
        ['skirt', 'skirt miniskirt'],
        ['dress', 'dress sundress gown qipao cheongsam'],
        ['top', 'shirt blouse t-shirt sweater hoodie jersey camisole cardigan tunic polo|tank top|crop top|tube top'],
        ['zip-front', 'zipper zip-up|track jacket'],
        ['button-front', 'buttons button-up button-down blazer cardigan|dress shirt|collared shirt'],
        ['cold', 'parka mittens earmuffs scarf|winter coat|down jacket|puffer jacket|snow boots|winter clothes'],
    ].map(([label, words]) => [label, words.split('|').flatMap((g, i) => (i === 0 ? g.split(' ') : [g])).filter(Boolean)]);
    const NOT_WORN = /\b(pull|pulled|down|aside|removed|lift|lifted|open|unzipped|unbuttoned|around|off)\b|^no /;
    const NOT_DRESS = /\bdress (shirt|shoes|socks)\b/;
    function outfitLabels(tags) {
        const out = new Set();
        tags.forEach(t => {
            if (t === 'nude' || t === 'naked' || t === 'completely nude') out.add('nude');
            if (NOT_WORN.test(t)) return;
            const w = ' ' + t + ' ';
            OUTFIT.forEach(([label, words]) => {
                if (label === 'dress' && NOT_DRESS.test(t)) return;
                if (words.some(x => w.indexOf(' ' + x + ' ') >= 0)) out.add(label);
            });
        });
        return out;
    }
    // The prompt's own text (not its wildcards, choices or LoRA tags) gives labels: clothing it mentions, and the words
    // of the optional "prompt labels" wildcard ("jumpsuit, overalls ## one-piece"). Only an image's first text is read.
    const FROM_TEXT = Symbol('labelled from text');
    // The tags typed and picked so far (conditions, wordHit()).
    const WORDS = Symbol('tags typed and picked');
    const addWords = (tags, text) => { if (typeof text !== 'string' || !text) return; const w = tags[WORDS] || (tags[WORDS] = new Set()); ownTags(text).forEach(t => w.add(t)); };
    // Worn kind (and the tag's words) -> the labels the library's conditions use ("?pants", "?shirt & button-front"...).
    const CROTCH = 'crotch-covered';
    const LIB_LABEL = {
        pants: t => /\b(shorts|hotpants|buruma|bloomers|cutoffs|jammers|trunks)\b/.test(t) ? ['shorts', CROTCH] : /\bspats\b/.test(t) ? ['leggings', CROTCH] : ['pants', CROTCH],
        leggings: ['leggings', CROTCH], panties: ['panties', CROTCH], bikinibottom: ['panties', CROTCH], underwear: ['panties', CROTCH, 'bra'],
        legwear: t => /\b(pantyhose|tights)\b/.test(t) ? ['legwear', 'pantyhose'] : ['legwear'],
        hat: ['hat'], glasses: ['glasses'], bra: ['bra'], shoes: ['shoes'], gloves: ['gloves'],
        top: t => /\bblouse\b/.test(t) || (/\bshirt\b/.test(t) && !/\b(polo shirt|t-shirt|tee shirt)\b/.test(t)) ? ['shirt'] : [],
        shirt: ['shirt'], wristwear: ['wristwear'], backwear: ['backwear'],
        bodysuit: ['bodysuit', CROTCH], leotard: ['leotard', CROTCH], jumpsuit: [CROTCH],
        onepiece: t => /\b(swimsuit|monokini|wetsuit|diving suit)\b/.test(t) ? ['swimsuit', CROTCH] : [CROTCH],
        bikini: ['bikini', CROTCH], bikinitop: ['bikini-top'],
        neckwear: t => /\b(necktie|neckties|tie|ties|bowtie|bow tie|neckerchief|ascot|cravat)\b/.test(t) ? ['neckwear', 'necktie'] : ['neckwear'],
        outer: ['outer'],
    };
    // Learned words that aren't clothing: the labels a typed tag ending in one gives (Learned Words' Other kinds).
    const TAG_KINDS = { placein: ['place', 'place-indoor'], placeout: ['place', 'place-outdoor'], background: ['place'], held: ['holding'], time: ['time'] };
    const tagKinds = new Map();
    // A typed tag's labels from those words (its last one to three words, as clothing is read).
    function tagKindLabels(t) {
        const ws = plainTag(t).split(' ').filter(Boolean);
        for (let n = Math.min(3, ws.length); n >= 1; n--) { const k = tagKinds.get(ws.slice(-n).join(' ')); if (k) return TAG_KINDS[k]; }
        return [];
    }
    // Every label typed clothing can give (CHECK: not "never picked").
    const TYPED_LABELS = ['place', 'place-indoor', 'place-outdoor', 'holding', 'time', 'nude', 'pants', 'shorts', 'leggings', 'crotch-covered', 'panties', 'pantyhose', 'shirt', 'bodysuit', 'leotard', 'neckwear',
        'bikini', 'bikini-top', 'swimsuit', 'outer', 'wristwear', 'backwear', 'underwear', 'hat', 'glasses', 'bra', 'shoes', 'gloves', 'legwear', 'necktie'];
    // Tags typed in the prompt that the library's state labels stand for (as its options give them).
    const STATE_TAGS = [
        [['posture', 'stand'], 'standing|standing on one leg|leaning forward|leaning back|walking|running'],
        [['posture', 'sit'], 'sitting|seiza|wariza|indian style|crossed legs|sitting on chair|sitting on bed|sitting on floor|sitting on stairs'],
        [['posture', 'lie'], 'lying|on back|on stomach|on side|reclining|lying on bed'],
        [['posture', 'kneel'], 'kneeling|on knees|all fours'],
        [['posture', 'crouch'], 'squatting|crouching|hugging own legs'],
        [['eye-state', 'eyes-closed'], 'closed eyes|eyes closed|sleeping'],
        [['eye-state'], 'half-closed eyes|narrowed eyes|wide-eyed|one eye closed|wink|crying|tears|teary eyes|rolling eyes|heart-shaped pupils|empty eyes'],
        [['mouth-state'], 'smile|light smile|grin|smirk|smug|open mouth|closed mouth|parted lips|frown|pout|tongue out|biting own lip|laughing|seductive smile|evil smile|clenched teeth|:d|:o|:p|;d|:3|naughty face|drooling|screaming|shouting'],
        [['gaze'], 'looking at viewer|looking away|looking to the side|looking back|looking down|looking up|looking at another|eye contact|looking afar|looking ahead|looking at self|looking at hand'],
        [['mouth-hidden'], 'surgical mask|face mask|mouth mask|mouth veil|respirator|covered mouth|hand over own mouth'],
        [['eyes-hidden'], 'blindfold|covered eyes|hand over eyes|eye mask'],
    ].flatMap(([labels, tags]) => tags.split('|').map(t => [t, labels]));
    const STATE_OF = new Map();
    STATE_TAGS.forEach(([t, labels]) => STATE_OF.set(t, (STATE_OF.get(t) || []).concat(labels)));
    const typedLabels = () => new Set(TYPED_LABELS.concat(OUTFIT.map(x => x[0]), ...Object.values(LABEL), ...STATE_OF.values()));
    const libLabels = (kind, tag) => { const f = LIB_LABEL[kind]; return !f ? [] : typeof f === 'function' ? f(tag) : f; };
    function textLabels(text, lib, s) {
        if (s.tags[FROM_TEXT]) return;
        s.tags[FROM_TEXT] = true;
        s.tags[WORN] = wearOfText(text);
        addWords(s.tags, text);
        wearLabels(s.tags[WORN].all).forEach(t => s.tags.add(t));
        const own = ownTags(text);
        if (!own.length) return;
        outfitLabels(own).forEach(t => s.tags.add(t));
        // The library's own garment labels, from what each typed tag wears (learned words by the kind picked for them).
        own.forEach(t => { const w = parseWear(t); if (w && w.act === 'add' && w.kind) libLabels(w.kind, t).forEach(l => s.tags.add(l)); });
        own.forEach(t => (STATE_OF.get(t) || []).forEach(l => s.tags.add(l)));
        own.forEach(t => tagKindLabels(t).forEach(l => s.tags.add(l)));
        const labels = labelsOf(lib);
        own.forEach(t => { const w = t.split(' ').pop(), lt = labelOf(t), lw = labelOf(w); if (labels.has(lt)) s.tags.add(lt); if (labels.has(lw)) s.tags.add(lw); });
        const e = entry(lib, 'prompt labels');
        if (!e) return;
        optsOf(e).forEach(o => {
            // A tag read as not worn ("no pants", "jacket removed") counts only if it is exactly the entry.
            const hit = tagList(o.text).some(w => own.some(t => t === w || ((' ' + t + ' ').indexOf(' ' + w + ' ') >= 0 && !NOT_WORN.test(t))));
            if (hit) o.tags.forEach(t => s.tags.add(t));
        });
    }
    // The prompt labels wildcard against the text an image has picked so far (before its "#! last" wildcards).
    function pickedLabels(text, lib, s) {
        const e = entry(lib, 'prompt labels');
        if (!e) return;
        const own = ownTags(String(text || '').replace(/\u0001\d+\u0001/g, ','));
        optsOf(e).forEach(o => {
            const hit = tagList(o.text).some(w => own.some(t => t === w || ((' ' + t + ' ').indexOf(' ' + w + ' ') >= 0 && !NOT_WORN.test(t))));
            if (hit) o.tags.forEach(t => s.tags.add(t));
        });
    }
    // The labels a prompt's own text gives, by where they come from (Wildcard picks' Labels view): typed clothing, typed
    // poses / faces (STATE_OF), the "prompt labels" wildcard (on typed and picked tags). from: label -> [{ t, via }], the
    // tag that gave it and 'typed' or the wildcard that picked it.
    // Which ## labels each tag goes with, learnt from the library: for every tag, how many options hold it and how many
    // of those carry each label. Built once per library (compile() keeps the same object while the list is the same).
    const labelStatsMemo = new WeakMap();
    function labelStats(lib) {
        if (!lib || !lib.byKey) return null;
        let st = labelStatsMemo.get(lib);
        if (st) return st;
        const n = new Map(), pair = new Map();
        lib.byKey.forEach(e => {
            let os = [];
            try { os = optsOf(e) || []; } catch (x) { return; }
            os.forEach(o => {
                if (!o || !Array.isArray(o.tags) || !o.tags.length) return;
                new Set(ownTags(String(o.text || ''))).forEach(t => {
                    n.set(t, (n.get(t) || 0) + 1);
                    o.tags.forEach(l => { const k = t + '\u0000' + l; pair.set(k, (pair.get(k) || 0) + 1); });
                });
            });
        });
        st = { n, pair };
        labelStatsMemo.set(lib, st);
        return st;
    }
    // Face tags whose label is known (label chips only; picking never reads this): a listed tag goes to its own label(s)
    // when the option has them, and to no other label.
    const CHIP_TAGS = (() => {
        const m = new Map(), add = (tags, ...labels) => tags.split(',').map(plainTag).filter(Boolean).forEach(t => m.set(t, (m.get(t) || []).concat(labels)));
        add("looking at viewer, looking away, looking down, looking to the side, looking up, looking back, sideways glance, averting eyes, glaring", 'gaze');
        add("open mouth, closed mouth, slightly open mouth, parted lips, smile, light smile, slight smile, gentle smile, seductive smile, nervous smile, forced smile, sad smile, grin, big grin, wide smile, smirk, laughing, frown, pout, puckered lips, clenched teeth, wavy mouth, biting own lip, grimace, snarling, shouting, screaming, gasp, sigh, yawn, drooling, tongue out, blowing kiss, sobbing, :o, :d, :p, ;p, :3, :<", 'mouth-state');
        add("half-closed eyes, narrowed eyes, wide-eyed, wink, one eye closed, jitome, glaring, empty eyes, downcast eyes, glistening eyes, sparkling eyes, constricted pupils, tears, tearing up, streaming tears, happy tears, crying, crying with eyes open, sobbing, @_@, >_<, ^_^, o_o", 'eye-state');
        return m;
    })();
    const CHIP_LISTED = new Set([...CHIP_TAGS.values()].flat());
    // A picked option's tags shared out among its own labels: a listed face tag (CHIP_TAGS) by the list; otherwise a tag goes to every label that nearly all options holding
    // it carry (looking at viewer: gaze; parted lips: mouth-state); one that no label claims goes to the option's label(s)
    // it's most often seen with (head tilt: stance). Tags the library never labels go nowhere.
    // A label with a list takes only its listed tags; tags already placed (taken: by the garment rule) go nowhere else.
    // Labels the prompt labels wildcard defines (defined) are its list: they get their tags from it (labelSources), not here.
    function labelSplit(tags, labels, st, taken, defined) {
        const out = new Map(labels.map(l => [l, []]));
        const open = labels.filter(l => !CHIP_LISTED.has(l) && !(defined && defined.has(l)));
        // Labels with a tag placed on real evidence (the list, or nearly every option with the tag carrying the label);
        // one with only best guesses is shown as the whole option.
        out.sure = new Set();
        tags.forEach(t => {
            const known = CHIP_TAGS.get(t);
            if (known) { known.forEach(l => { const a = out.get(l); if (a && !a.includes(t)) { a.push(t); out.sure.add(l); } }); return; }
            if (taken && taken.has(t)) return;
            const c = st ? st.n.get(t) || 0 : 0;
            if (!c || !open.length) return;
            const r = open.map(l => (st.pair.get(t + '\u0000' + l) || 0) / c);
            let take = c >= 3 ? open.filter((l, i) => r[i] >= 0.95) : [];
            take.forEach(l => out.sure.add(l));
            if (!take.length) { const m = Math.max(...r); if (m > 0) take = open.filter((l, i) => r[i] === m); }
            take.forEach(l => { const a = out.get(l); if (!a.includes(t)) a.push(t); });
        });
        return out;
    }
    function labelSources(text, lib, picks) {
        const own = ownTags(String(text || '')), from = {};
        // exact: the very tag (typed, or matched by prompt labels); it stands for the whole option it's in.
        // only: the label with no tag behind it (a reservation: blush on an expression that decided the face).
        const note = (l, t, via, exact, only) => {
            const a = from[l] || (from[l] = []);
            if (a.some(x => x.t === t && x.via === via)) return;
            // Already shown in a fuller entry from the same pick (stance: "standing, head tilt" holds "standing").
            const parts = x => String(x).split(', ');
            if (a.some(x => x.via === via && x.exact && parts(t).every(y => parts(x.t).includes(y)))) return;
            if (exact) { for (let i = a.length - 1; i >= 0; i--) if (a[i].via === via && !a[i].exact) a.splice(i, 1); a.push({ t, via, exact: true }); }
            else if (!a.some(x => x.via === via && x.exact)) a.push(only ? { t, via, only: true } : { t, via });
        };
        const clothing = new Set([...wearLabels(wearOfText(text).all), ...outfitLabels(own)]);
        own.forEach(t => {
            const w = parseWear(t), per = new Set([...wearLabels(wearOfText(t).all), ...outfitLabels([t])]);
            if (w && w.act === 'add' && w.kind) libLabels(w.kind, t).forEach(l => { clothing.add(l); per.add(l); });
            per.forEach(l => note(l, t, 'typed'));
        });
        const states = new Set();
        own.forEach(t => (STATE_OF.get(t) || []).concat(tagKindLabels(t)).forEach(l => { states.add(l); note(l, t, 'typed'); }));
        const promptLabels = new Set(), e = lib && entry(lib, 'prompt labels'), defined = new Set();
        if (e) optsOf(e).forEach(o => (o.tags || []).forEach(l => defined.add(l)));
        const fits = (w, t) => t === w || ((' ' + t + ' ').indexOf(' ' + w + ' ') >= 0 && !NOT_WORN.test(t));
        // The prompt labels lines a list of tags meets: [label, the tag].
        const hits = tags => {
            const out = [];
            if (e) optsOf(e).forEach(o => { const t = tags.find(x => tagList(o.text).some(w => fits(w, x))); if (t) o.tags.forEach(l => out.push([l, t])); });
            return out;
        };
        hits(own).forEach(([l, t]) => { promptLabels.add(l); note(l, t, 'typed', true); });
        // The labels one tag gives by its words (garment kinds, poses and faces).
        const labelsOfTag = t => {
            // Garment kinds (top, legs-covered...); other labels are shared out by labelSplit.
            const w = parseWear(t), out = new Set([...wearLabels(wearOfText(t).all), ...outfitLabels([t])]);
            if (w && w.act === 'add' && w.kind) libLabels(w.kind, t).forEach(l => out.add(l));
            return out;
        };
        (picks || []).forEach(p => {
            if (!p || p.random || !p.name || typeof p.pick !== 'string' || !p.pick.trim()) return;
            // A label from the option's ## list: the option's tags it's about. Garment kinds by the garment (top: the
            // blouse, legs-covered: the tights); the rest as the library pairs tags and labels (labelSplit: stance:
            // standing, head tilt; gaze: looking at viewer). The whole option when none fit. One from prompt labels: the tag.
            const tagsOfPick = ownTags(p.pick), labs = (p.tags || []).filter(Boolean);
            const split = labelSplit(tagsOfPick, labs, labelStats(lib), new Set(tagsOfPick.filter(t => labs.some(l => labelsOfTag(t).has(l)))), defined);
            labs.forEach(l => {
                const worn = tagsOfPick.filter(t => labelsOfTag(t).has(l)), about = worn.length ? worn : split.get(l) || [];
                // All the option's tags: the whole option (a prompt labels match, below, is sharper and wins).
                // Tags placed on evidence: just them. Best guesses only: them too, but softer (a prompt labels match wins).
                if (about.length && (worn.length || split.sure.has(l)) && about.length < new Set(tagsOfPick).size) note(l, about.join(', '), p.name, true);
                // A label whose tags are known (the face lists, prompt labels) with none of them here: label only.
                else if (!about.length && (CHIP_LISTED.has(l) || defined.has(l))) note(l, '', p.name, false, true);
                else note(l, about.length ? about.join(', ') : p.pick.trim().slice(0, 200), p.name);
            });
            hits(ownTags(p.pick)).forEach(([l, t]) => { promptLabels.add(l); note(l, t, p.name, true); });
        });
        return { clothing: [...clothing], states: [...states].filter(t => !clothing.has(t)), promptLabels: [...promptLabels].filter(t => !clothing.has(t) && !states.has(t)), from };
    }
    // Tags in the negative (s.avoid): left out of what a pick gives (wildcards.js), whichever option it is.
    // ~ tags in the negative (avoid.tilde): ~word any tag ending in that word, word~ starting with it, ~word~ holding it
    // anywhere; inside words too ("~skirt" takes "miniskirt", "hat~" takes "hatsune"). An option with such a tag, or
    // calling a wildcard whose options all have one, is never picked (tildeBanned()). tildeOf() reads one (null for an
    // ordinary tag).
    const tildeOf = t => { const m = /^(~?)\s*(.*?)\s*(~?)$/.exec(String(t || '')); return m && (m[1] || m[3]) && m[2] && !m[2].includes('~') ? { w: m[2], how: m[1] && m[3] ? 'in' : m[1] ? 'end' : 'start' } : null; };
    const tildeHit = (t, p) => (p.how === 'end' ? t.endsWith(p.w) : p.how === 'start' ? t.startsWith(p.w) : t.includes(p.w));
    const avoided = (avoid, t) => avoid.has(t) || !!avoid.tilde && avoid.tilde.some(p => tildeHit(t, p));
    // An option the negative's ~ tags rule out: one of its own tags matches, or a wildcard it calls has no option left.
    function tildeBanned(o, s, lib, seen = new Set()) {
        const ps = s.avoid && s.avoid.tilde;
        if (!ps || !ps.length) return false;
        const memo = s.banMemo || (s.banMemo = new Map()), text = String(o.text);
        if (memo.has(text)) return memo.get(text);
        let out = ownTags(text).some(t => ps.some(p => tildeHit(t, p)));
        if (!out) for (const n of callsIn(text)) {
            if (seen.has(n)) continue;
            const e = entry(lib, n), os = e ? optsOf(e) : [];
            seen.add(n);
            const none = os.length > 0 && os.every(x => tildeBanned(x, s, lib, seen));
            seen.delete(n);
            if (none) { out = true; break; }
        }
        memo.set(text, out);
        return out;
    }
    const callsBanned = (text, ban) => { let hit = false; String(text).replace(CALL, (w, n) => { if (ban.has(nameKey(n))) hit = true; return w; }); return hit; };
    // Wildcards written in a text (the negative prompt's, for ban).
    const callsIn = text => { const out = new Set(); String(text || '').replace(CALL, (w, n) => { out.add(nameKey(n)); return w; }); return out; };

    // ---- what the character wears ----
    // A clothing tag names its garment last ("black dress", "yoga top") once state words are off ("hat
    // removed", "open jacket"). Each kind fills body slots; words the scene model taught (learnWear()) count too.
    const WEAR = {
        hat: ['head', 'hat cap beret helmet beanie fedora bonnet hood headwear headdress bandana'],
        // Worn but never clashing (several at once); and one covering per face.
        accessory: ['', 'ring rings necklace earrings earring anklet anklets brooch pendant armband armlet bag handbag purse backpack apron corset garter garters suspenders harness sash headband hairband ribbon tiara crown headphones hairclip hairpin|thigh strap'],
        // On the wrists, several at once.
        wristwear: ['', 'bracelet bracelets bangle bangles wristband wristbands wristwatch cuffs|wrist cuffs|wrist scrunchie|wrist watch'],
        facecover: ['face', 'mask blindfold veil|face mask|surgical mask|gas mask|mouth mask'],
        glasses: ['eyes', 'glasses sunglasses goggles eyewear monocle'],
        neckwear: ['neck', 'scarf necktie tie bowtie neckerchief ascot cravat choker collar'],
        outer: ['outer', 'jacket coat blazer cardigan parka poncho windbreaker raincoat vest waistcoat haori bolero shawl labcoat overcoat peacoat anorak shrug tailcoat tabard breastplate'],
        // Over the back (with a jacket or not), one at a time.
        backwear: ['back', 'cape cloak capelet'],
        hoodie: ['top outer', 'hoodie'],
        top: ['top', 'sweater sweatshirt jersey camisole tunic top pullover tanktop bustier t-shirt tshirt polo|sweater vest|polo shirt|tee shirt'],
        shirt: ['top', 'shirt blouse'],
        sportsbra: ['bra top', '|sports bra'],
        bra: ['bra', 'bra brassiere bandeau sarashi pasties'],
        bikinitop: ['bra', '|bikini top'],
        skirt: ['bottom', 'skirt miniskirt microskirt kilt sarong tutu'],
        pants: ['bottom', 'pants trousers jeans shorts slacks joggers sweatpants hakama culottes capris buruma bloomers spats overalls dungarees hotpants'],
        panties: ['panties', 'panties panty thong g-string briefs boxers knickers fundoshi shimapan underpants loincloth'],
        bikinibottom: ['panties', '|bikini bottom|bikini bottoms'],
        legwear: ['legs', 'thighhighs thighhigh kneehighs kneehigh stockings stocking pantyhose tights socks sock fishnets legwear|thigh highs|knee highs|leg warmers'],
        leggings: ['legs bottom', 'leggings'],
        shoes: ['feet', 'shoes shoe boots boot sneakers trainers heels sandals loafers slippers flats pumps geta zouri okobo footwear clogs stilettos flip-flops|mary janes'],
        gloves: ['hands', 'gloves glove mittens gauntlets|arm warmers'],
        dress: ['top bottom', 'dress sundress gown qipao cheongsam nightgown chemise babydoll pinafore negligee'],
        robe: ['top bottom outer', 'kimono yukata robe bathrobe hanfu furisode'],
        onepiece: ['top bottom bra panties', 'swimsuit wetsuit monokini teddy one-piece|diving suit'],
        bodysuit: ['top bottom bra panties', 'bodysuit catsuit unitard plugsuit'],
        leotard: ['top bottom bra panties', 'leotard bunnysuit|playboy bunny|bunny suit'],
        jumpsuit: ['top bottom', 'jumpsuit romper boilersuit|flight suit|space suit'],
        bikini: ['bra panties', 'bikini tankini microkini|bikini armor|bikini armour'],
        underwear: ['bra panties', 'underwear lingerie'],
        uniform: ['top bottom', 'uniform serafuku gakuran outfit costume suit tracksuit maid pajamas pyjamas tuxedo kigurumi'],
        armor: ['top bottom outer bra panties', 'armor armour'],
        towel: ['top bottom', 'towel'],
        // One per waist.
        waist: ['', 'belt obi cummerbund|waist sash|garter belt|fanny pack|belt bag|multiple belts|double belt'],
    };
    // Danbooru's attire tag group (2026-12): its clothing tags the words above didn't cover, each as its kind.
    const ATTIRE = { hat: 'coif hijab wimple headscarf', facecover: 'balaclava', accessory: 'diadem circlet sweatband hachimaki muneate scapular underbust chaps spurs thighlet|garter straps|detached sleeves',
        top: 'stringer tangzhuang undershirt|rash guard', panties: 'jockstrap speedo', outer: 'sukajan surcoat stole happi chanchanko dotera hanten', robe: 'cassock thobe longpao uchikake hanbok',
        dress: 'dirndl', pants: 'cutoffs jammers bell-bottoms trunks|swim trunks', skirt: 'petticoat overskirt|pelvic curtain', legwear: 'tabi over-kneehighs', leggings: 'legskin',
        shoes: 'oxfords paduka waraji crocs uwabaki zori', bodysuit: 'bikesuit bodystocking g-suit', onepiece: 'springsuit', uniform: 'miko nun waitress cheerleader shosei' };
    Object.entries(ATTIRE).forEach(([k, w]) => { WEAR[k][1] += w.split('|').flatMap((g, i) => (i === 0 ? g.split(' ') : [g])).filter(Boolean).map(x => '|' + x).join(''); });
    // Only what is done with these counts ("towel wrapped around body"); a towel alone is a prop.
    const ACT_ONLY = new Set(['towel']);
    const SLOTS = {}, WORD = new Map();
    Object.entries(WEAR).forEach(([k, [slots, words]]) => {
        SLOTS[k] = slots.split(' ').filter(Boolean);
        words.split('|').forEach((g, i) => (i === 0 ? g.split(' ') : [g]).filter(Boolean).forEach(w => WORD.set(w, k)));
    });
    ['hair tie', 'hair scarf', 'spinning top', 'bottle cap', 'birthday suit', 'tree trunk', 'tree trunks', 'elephant trunk'].forEach(w => WORD.set(w, null));
    // An action on a garment ("skirt lift") also fits these worn kinds.
    const COMPAT = { top: ['hoodie', 'sportsbra', 'uniform', 'shirt'], shirt: ['top', 'hoodie', 'uniform'], hoodie: ['top', 'shirt', 'outer', 'uniform'], outer: ['hoodie', 'uniform', 'robe', 'backwear'], backwear: ['outer'],
        bra: ['sportsbra', 'bikini', 'bikinitop', 'underwear'], sportsbra: ['bra', 'top'], bikini: ['bikinitop', 'bikinibottom'],
        bikinitop: ['bikini', 'bra'], bikinibottom: ['bikini', 'panties'], panties: ['bikini', 'bikinibottom', 'underwear'],
        underwear: ['bra', 'panties', 'bikini'], skirt: ['dress', 'uniform'], pants: ['uniform', 'jumpsuit', 'leggings'],
        leggings: ['legwear', 'pants'], legwear: ['leggings'], dress: ['robe'], robe: ['dress'], uniform: ['top', 'shirt', 'skirt', 'pants', 'outer', 'dress'] };
    const BODY = ['top', 'bottom', 'bra', 'panties', 'outer'];
    const NONE_TAG = { nude: BODY, naked: BODY, 'completely nude': BODY, topless: ['top', 'bra', 'outer'], bottomless: ['bottom', 'panties'], barefoot: ['feet'] };
    const STATE = new Set(('lift lifted lifting pull pulled pulling aside down up open opened removed removing off slip tug tugging peek peeking ' +
        'hold holding grab grabbing visible undone unzipped unzipping unbuttoned unbuttoning untied lowered raised partially torn ' +
        'ripped wet see-through adjusting taking strap straps slipping sliding falling wrapped rolled bunched riding').split(' '));
    const IGNORE = /^(holding|carrying|hanging|folded|folding|unworn|clothes|clothing)\b|\bon top$/;
    const PREP = /^(.*?)\s(?:in|into|under|inside|through|beneath|between|over|on|around|from)\s(.+)$/;
    const learned = new Map();
    let learnV = 0;
    // undefined: a word it doesn't know; null: known not to be worn.
    // knownOnly: the app's own clothing words only, not the scene model's guesses (wearOfText(text, true)).
    let knownOnly = false;
    function lookup(words) {
        for (let n = Math.min(3, words.length); n >= 1; n--) {
            const ph = words.slice(-n).join(' ');
            if (WORD.has(ph)) return WORD.get(ph);
            if (!knownOnly && learned.has(ph)) return learned.get(ph);
            if (!knownOnly && tagKinds.has(ph)) return null;
        }
        const last = words[words.length - 1] || '';
        if (last.length > 3 && last.endsWith('s') && WORD.has(last.slice(0, -1))) return WORD.get(last.slice(0, -1));
        return undefined;
    }
    function headOf(text) {
        const words = text.split(' ').filter(Boolean);
        let act = false;
        while (words.length > 1 && STATE.has(words[words.length - 1])) { words.pop(); act = true; }
        while (words.length > 1 && STATE.has(words[0])) { words.shift(); act = true; }
        const k = words.length ? lookup(words) : null;
        if (k) return { kind: k, act };
        // "dress slipping off shoulder": a garment followed by what is happening to it.
        for (let i = words.length - 2; i >= 0; i--) {
            if (!STATE.has(words[i + 1])) continue;
            const g = lookup(words.slice(0, i + 1));
            if (g) return { kind: g, act: true };
        }
        return null;
    }
    // A tag's garment: { kind, slots, act: add / act (on a worn one) / none ("no hat", barefoot) / only, gone }, or null.
    const wearCache = new Map();
    function parseWear(tag) {
        const key = (knownOnly ? 'k' : learnV) + ':' + tag;
        if (wearCache.has(key)) return wearCache.get(key);
        let t = tag.replace(/\boff[- ]shoulder/g, 'offshoulder'), r = null, m, h;
        if (NONE_TAG[t]) r = { kind: null, slots: NONE_TAG[t], act: 'none' };
        else if (IGNORE.test(t)) r = null;
        else if ((m = /^no (.+)$/.exec(t))) r = (h = headOf(m[1])) && { kind: h.kind, slots: SLOTS[h.kind], act: 'none' };
        else if ((m = /^(?:naked|nude) (.+)$/.exec(t))) { h = headOf(m[1]); r = { kind: h && h.kind, slots: h ? SLOTS[h.kind] : [], act: 'only' }; }
        else if ((m = /^(.+) only$/.exec(t))) r = (h = headOf(m[1])) && { kind: h.kind, slots: SLOTS[h.kind], act: 'only' };
        else {
            const gone = /(^|\s)(removed|off|discarded)(\s|$)/.test(t), pre = PREP.exec(t);
            h = pre ? headOf(pre[2]) || headOf(pre[1]) : headOf(t);
            r = h && { kind: h.kind, slots: SLOTS[h.kind], act: pre || gone || h.act ? 'act' : 'add', gone };
            if (r && r.act === 'add' && ACT_ONLY.has(r.kind)) r = null;
        }
        if (wearCache.size > 4000) wearCache.clear();
        wearCache.set(key, r);
        return r;
    }
    // Slots the tags fill: slot -> { kinds, empty } (empty: said to be bare, "no hat", barefoot).
    function wearOf(tags) {
        const occ = new Map(), at = sl => { if (!occ.has(sl)) occ.set(sl, { kinds: new Set(), empty: false }); return occ.get(sl); };
        tags.forEach(t => {
            const w = parseWear(t);
            if (!w) return;
            if (w.act === 'none' || w.gone) w.slots.forEach(sl => { at(sl).empty = true; });
            else {
                if (w.kind) w.slots.forEach(sl => at(sl).kinds.add(w.kind));
                if (w.act === 'only') BODY.forEach(sl => { if (!w.slots.includes(sl)) at(sl).empty = true; });
            }
        });
        return occ;
    }
    // The prompt's own clothing; per line when two or more lines have some (Forge Couple: a character a line).
    // Tags holding a wildcard or choice ("__colour__ shirt") are left out: what they give is picked, not worn yet.
    // <...> (LoRA) tags go first, as in ownTags().
    const typedOnly = t => String(t || '').replace(/<[^<>]*>/g, ',').replace(/[^,\n]*(?:__[^,\n]*?__|\{[^{}\n]*\})[^,\n]*/g, '');
    function wearOfText(text, known = false) {
        text = typedOnly(text);
        const was = knownOnly;
        knownOnly = !!known;
        try {
            const all = wearOf(ownTags(text)), lines = text.split('\n').map(l => wearOf(ownTags(l)));
            return { all, lines: lines.filter(m => m.size).length >= 2 ? lines : null };
        } finally { knownOnly = was; }
    }
    // What made a tag clash: the worn kinds of the slots it needs.
    const clashWith = (tag, occ) => { const w = parseWear(tag); return w ? [...new Set(w.slots.flatMap(sl => (occ.get(sl) ? [...occ.get(sl).kinds] : [])))] : []; };
    const fits = (k, x) => x.kinds.has(k) || (COMPAT[k] || []).some(c => x.kinds.has(c));
    function clash(w, occ) {
        const worn = sl => occ.get(sl) && occ.get(sl).kinds.size;
        if (w.act === 'none') return w.slots.some(worn);
        if (w.act === 'only') return BODY.some(sl => !w.slots.includes(sl) && worn(sl)) || w.slots.some(sl => occ.has(sl) && !fits(w.kind, occ.get(sl)));
        if (w.act === 'act') { const x = occ.get(w.slots[0]); return !!x && (!x.kinds.size ? !ACT_ONLY.has(w.kind) : !fits(w.kind, x)); }
        return w.slots.some(sl => occ.has(sl));
    }
    const clashTag = (tag, occ) => { const w = parseWear(tag); return !!w && clash(w, occ); };
    // An option's own tags as worn, once per way its {choices} can go (the nth option of each; wildcards left out).
    function wearSets(text) {
        const base = String(text).replace(/<[^<>]*>/g, ',').replace(/__(?:(?!__)[\s\S])*?__/g, ' ').replace(/\$\{[^}]*\}/g, ' ');
        const alts = b => b.replace(/^[^|]*\$\$/, '').split('|').map(a => a.replace(/^\s*[\d.]+\s*::|^\s*\?[^:]*::/, ''));
        const most = Math.min(6, Math.max(1, ...(base.match(/\{[^{}]*\}/g) || []).map(c => alts(c.slice(1, -1)).length)));
        return Array.from({ length: most }, (_, k) => {
            let t = base;
            for (let i = 0; i < 4 && /\{[^{}]*\}/.test(t); i++) t = t.replace(/\{([^{}]*)\}/g, (x, b) => { const a = alts(b); return a[Math.min(k, a.length - 1)]; });
            return t.split(/[,\n]/).map(plainTag).filter(Boolean).map(parseWear).filter(Boolean);
        });
    }
    // Clashes however its choices go.
    const setsClash = (sets, occ) => sets.every(ws => ws.some(w => clash(w, occ)));
    const clashText = (text, occ) => !!occ && occ.size > 0 && setsClash(wearSets(text), occ);
    function optClash(o, occ) {
        if (o.wv !== learnV) { o.wear = wearSets(o.text); o.wv = learnV; }
        return setsClash(o.wear, occ);
    }
    const WORN = Symbol('worn');
    const occNow = s => { const w = s.tags[WORN]; const m = w && (w.lines ? w.lines[s.line || 0] : w.all); return m && m.size ? m : null; };
    // Labels the library's conditions read, from what is worn.
    const LABEL = { pants: ['legs-covered'], leggings: ['legs-covered'], jumpsuit: ['legs-covered', 'one-piece'], onepiece: ['one-piece'], bodysuit: ['one-piece'], leotard: ['one-piece'], skirt: ['skirt'], dress: ['dress'], robe: ['dress'], top: ['top'], shirt: ['top'], hoodie: ['top'], sportsbra: ['top', 'one-piece'] };
    const wearLabels = occ => { const out = new Set(); occ.forEach(x => x.kinds.forEach(k => (LABEL[k] || []).forEach(l => out.add(l)))); return out; };
    // Last words of the prompt's tags it doesn't know (for the scene model to say what they are).
    const STOP = new Set(('girl girls boy boys solo hair eyes eye smile quality masterpiece background breasts breast body skin face view shot focus ' +
        'lighting light pose viewer mouth lips teeth tongue ears ear tail wings horns blush expression art style detailed details detail score rating ' +
        'artist ass thighs legs arms hands hand fingers feet navel cleavage hips waist shoulders neck nose bangs ponytail twintails braid bun sidelocks ' +
        'ahoge eyelashes eyebrows pupils sky clouds day night room indoors outdoors scenery window wall floor bed water tree trees flowers flower grass ' +
        'city street absurdres highres illustration anime realistic photo photorealistic portrait cowboy standing sitting lying kneeling squatting ' +
        'walking running looking apron belt collar choker necklace earrings earring bracelet ribbon bow hairband headband hairclip hairpin headdress ' +
        'headpiece tiara crown mask veil jewelry jewellery piercing tattoo makeup lipstick nails sweat tears freckles muscular curvy petite tall ' +
        'short long open closed parted aesthetic best high low resolution newest masterpiece version source realism ' +
        'clothes clothing outfit outfits attire garment garments costume wear').split(' '));
    function unknownWear(text) {
        const out = new Set();
        ownTags(String(text || '')).forEach(t => {
            if (NONE_TAG[t] || IGNORE.test(t) || /[\d:]/.test(t)) return;
            const words = t.replace(/^(?:no|naked|nude) /, '').replace(/ only$/, '').split(' ').filter(Boolean);
            while (words.length > 1 && STATE.has(words[words.length - 1])) words.pop();
            const last = words[words.length - 1];
            if (!last || last.length < 3 || STOP.has(last) || /[^a-z-]/.test(last) || lookup(words) !== undefined) return;
            out.add(last);
        });
        return [...out].slice(0, 12);
    }
    // A LoRA's activation word: the last word of the tag right after a <lora:...> tag (same part or the next one).
    function activationWords(text) {
        const out = new Set(), s = String(text || '');
        for (const m of s.matchAll(/<(?:lora|lyco|lycoris):[^<>\n]*>\s*(,?)\s*([^,<>\n]*)/gi)) {
            const t = plainTag(m[2]);
            const w = t.split(' ').filter(Boolean).pop();
            if (w) out.add(w);
        }
        return out;
    }
    // Saved guesses for these words dropped; true when any was.
    function forgetWear(words) {
        let gone = false;
        (words || []).forEach(w => { if (learned.has(w)) { learned.delete(w); gone = true; } if (tagKinds.has(w)) { tagKinds.delete(w); gone = true; } });
        if (gone) learnV++;
        return gone;
    }
    // { word: kind or 'none' }: words taught (kept by wildcards.js / scene.js).
    function learnWear(map) {
        Object.entries(map || {}).forEach(([w, k]) => {
            w = plainTag(w);
            if (k === 'loincloth') k = 'panties';
            // Other kinds take any word but the app's clothing ones ("background", "night" too).
            if (!w || WORD.has(w) || NONE_TAG[w] || (STOP.has(w) && !TAG_KINDS[k]) || !(k === 'none' || SLOTS[k] || TAG_KINDS[k])) return;
            learned.delete(w); tagKinds.delete(w);
            if (TAG_KINDS[k]) tagKinds.set(w, k); else learned.set(w, k === 'none' ? null : k);
        });
        while (learned.size > 1000) learned.delete(learned.keys().next().value);
        while (tagKinds.size > 1000) tagKinds.delete(tagKinds.keys().next().value);
        learnV++;
    }
    // A word holding a clothing word the app knows (its last one to three words): Learned Words flags it when saved as none.
    const knowsWear = t => {
        const ws = plainTag(t).split(' ').filter(Boolean);
        for (let n = Math.min(3, ws.length); n >= 1; n--) if (WORD.get(ws.slice(-n).join(' '))) return true;
        const last = ws[ws.length - 1] || '';
        return last.length > 3 && last.endsWith('s') && !!WORD.get(last.slice(0, -1));
    };
    const learnedWear = () => Object.fromEntries([...learned].map(([w, k]) => [w, k || 'none']).concat([...tagKinds]));
    // The labels a learned word gives as its kind (Learned Words shows them).
    function kindLabels(word, kind) {
        if (TAG_KINDS[kind]) return TAG_KINDS[kind].slice();
        if (!kind || kind === 'none') return [];
        const t = plainTag(word), out = new Set(wearLabels([{ kinds: [kind] }]));
        libLabels(kind, t).forEach(l => out.add(l));
        return [...out];
    }
    // The user's own kinds (Learned Words): { id: { name, slots: [...] } }. A kind no longer there: its words not clothing.
    const AREAS = ['head', 'eyes', 'face', 'neck', 'shoulders', 'back', 'arms', 'wrists', 'hands', 'top', 'bra', 'outer', 'waist', 'bottom', 'panties', 'thighs', 'legs', 'ankles', 'feet'];
    let custom = {};
    function setCustomKinds(map) {
        Object.keys(custom).forEach(id => { if (!(map && map[id])) delete SLOTS[id]; });
        custom = {};
        Object.entries(map || {}).forEach(([id, k]) => {
            if (!/^[a-z]+$/.test(id) || WEAR[id] || !k) return;
            custom[id] = { name: String(k.name || id), slots: (Array.isArray(k.slots) ? k.slots : []).filter(a => AREAS.includes(a)) };
            SLOTS[id] = custom[id].slots;
        });
        learned.forEach((k, w) => { if (k && !SLOTS[k]) learned.set(w, null); });
        learnV++;
    }
    const customKinds = () => JSON.parse(JSON.stringify(custom));
    // Learned words the app knows itself now (a newer word list): dropped.
    function pruneLearned() {
        let n = 0;
        [...learned.keys()].forEach(w => { if (WORD.has(w) || STOP.has(w)) { learned.delete(w); n++; } });
        [...tagKinds.keys()].forEach(w => { if (WORD.has(w)) { tagKinds.delete(w); n++; } });
        if (n) learnV++;
        return n;
    }
    function resolve(text, lib, s, depth = 0, into = s.trace) {
        if (typeof text !== 'string') return text;
        if (text.indexOf('＿') >= 0) text = text.replace(/＿/g, '_');
        if (text.indexOf('*') >= 0 && text.indexOf('__') >= 0) text = globs(text, lib);
        if (text.indexOf('__') < 0 && text.indexOf('{') < 0) return text;
        if (depth === 0) { s.line = 0; textLabels(text, lib, s); }
        if (depth === 0 && !s.late) s.late = [];
        const parts = text.indexOf('{') >= 0 ? splitVariants(text) : [text];
        const open = t => (t.match(/__/g) || []).length % 2 === 1 && t.indexOf('\n', t.lastIndexOf('__')) < 0;
        let out = '';
        // A wildcard name still open (__${season} outfit__) waits for what is put in it: left to right.
        if (!parts.some(p => typeof p === 'string' && open(p))) out = ordered(parts, lib, s, depth, into).join('');
        else {
            let buf = '';
            for (const p of parts) {
                if (typeof p === 'string') buf += p;
                else {
                    const v = p.kind === 'var' ? variable(p, lib, s, depth, into) : variant(p, lib, s, depth, into);
                    if (open(buf)) { buf += v; continue; }
                    out += wildcards(buf, lib, s, depth, into) + v;
                    buf = '';
                    continue;
                }
                if (!open(buf)) { out += wildcards(buf, lib, s, depth, into); buf = ''; }
            }
            out += wildcards(buf, lib, s, depth, into);
        }
        if (depth === 0 && s.late) out = finishLate(out, lib, s, into);
        return depth === 0 ? unescape(out) : out;
    }
    // The "#! last" wildcards of a text, each after the others that give what it checks, put in their stand-ins (and in
    // the picks kept for the image's other texts).
    function finishLate(out, lib, s, into) {
        const late = s.late, done = new Map(), wait = late.map((x, i) => i);
        s.late = null;
        s.lateNow = true;
        pickedLabels(out, lib, s);
        late.forEach(x => { x.deps = depsOfCall(x.name, null, x.filter, lib, new Set()); });
        while (wait.length) {
            const gives = (i, j) => [...late[j].deps.reads].some(t => late[i].deps.makes.has(t));
            let k = wait.findIndex(j => !wait.some(i => i !== j && gives(i, j)));
            if (k < 0) k = 0;
            const i = wait.splice(k, 1)[0], x = late[i];
            s.line = x.line;
            s.solo = x.solo;
            s.at = x.at; s.tag = x.tag;
            // 17: its row under the pick it was written in (a wildcard of its own, "solo" in a pose's option).
            const was = s.recIn;
            s.recIn = x.recIn;
            try { done.set(i, pick(x.whole, x.name, lib, s, x.depth, into, x.filter)); }
            finally { s.recIn = was; }
        }
        s.lateNow = false;
        const put = t => (typeof t === 'string' && t.indexOf('\u0001') >= 0 ? t.replace(/\u0001(\d+)\u0001/g, (m, i) => (done.has(+i) ? done.get(+i) : '')) : t);
        s.memo.forEach((v, k) => { if (typeof v === 'string' && v.indexOf('\u0001') >= 0) s.memo.set(k, put(v)); });
        // 17: the picks shown (Wildcard picks) get the real picks too, not the stand-ins (seen as "0,").
        if (s.record) s.record.forEach(rec => { ['pick', 'choice'].forEach(f => { if (typeof rec[f] === 'string' && rec[f].indexOf('\u0001') >= 0) rec[f] = put(rec[f]); }); });
        return put(out);
    }

    // ---- the order of picking ----
    // A text's items (wildcards, choices, ${…}) picked: ones bringing rules, then others checking nothing, left to right;
    // then ones with ?conditions:: (or "requires"), each after what gives what it checks (two that need each other: the
    // one giving more first). Output keeps the written order.
    // A wildcard that is a tag of its own (", __expression__," or "(__expression__:1.2)"), not part of one ("__color__ shirt");
    // next to a choice ({red|blue} __clothing__) it is part of one. No repeats in an image is for tags of their own.
    function soloCall(p, at, len, prev, next) {
        const a = Math.max(p.lastIndexOf(',', at - 1), p.lastIndexOf('\n', at - 1)) + 1;
        const cut = p.slice(at + len).search(/[,\n]/), b = cut < 0 ? p.length : at + len + cut;
        if ((a === 0 && prev) || (b === p.length && next)) return false;
        const t = p.slice(a, at) + '\u0002' + p.slice(at + len, b);
        return /^\s*[(\[]*\s*\u0002\s*(?::\s*-?[\d.]+)?\s*[)\]]*\s*$/.test(t);
    }
    function ordered(parts, lib, s, depth, into) {
        const items = [];
        parts.forEach((p, pi) => {
            if (typeof p !== 'string') { items.push({ part: p }); return; }
            let last = 0;
            p.replace(CALL, (whole, name, args, filter, at) => {
                if (at > last) items.push({ lit: p.slice(last, at) });
                items.push({ call: { whole, name, args, filter, solo: soloCall(p, at, whole.length, pi > 0, pi < parts.length - 1) } });
                last = at + whole.length;
                return whole;
            });
            if (last < p.length) items.push({ lit: p.slice(last) });
        });
        const out = items.map(it => ('lit' in it ? it.lit : null));
        const rawOf = it => ('lit' in it ? it.lit : it.call ? it.call.whole : it.part && it.part.body != null ? `{${it.part.body}}` : '');
        items.forEach((it, i) => {
            if (!it.call) return;
            let l = '', r = '';
            for (let j = i - 1; j >= 0; j--) { const t = rawOf(items[j]); if ('lit' in items[j] && /[,\n]/.test(t)) { l = t.split(/[,\n]/).pop() + l; break; } l = t + l; }
            for (let j = i + 1; j < items.length; j++) { const t = rawOf(items[j]); if ('lit' in items[j] && /[,\n]/.test(t)) { r += t.split(/[,\n]/)[0]; break; } r += t; }
            it.tag = (l + it.call.whole + r).replace(/[\u0000-\u001f\uE000-\uF8FF]/g, '').trim();
        });
        // The prompt line each item is on (what is worn can be per line).
        if (depth === 0) { let ln = 0; items.forEach(it => { it.line = ln; ln += (('lit' in it ? it.lit : it.part ? it.part.body || '' : '').match(/\n/g) || []).length; }); }
        const run = i => {
            const it = items[i];
            if (depth === 0) s.line = it.line;
            // Its place in its text, for Reroll's rows (in the prompt's order, not the order picked).
            s.at = i;
            s.tag = it.tag || null;
            // Nothing under a tag that has brackets or a weight is emphasized again.
            const ne = s.noEmph;
            if (it.tag && /[()\[\]]/.test(it.tag)) s.noEmph = true;
            if (it.call) { const c = it.call; s.solo = c.solo; out[i] = c.args ? withParams(c.args, lib, s, depth, into, () => pick(c.whole, c.name, lib, s, depth, into, c.filter)) : pick(c.whole, c.name, lib, s, depth, into, c.filter); }
            else out[i] = it.part.kind === 'var' ? variable(it.part, lib, s, depth, into) : variant(it.part, lib, s, depth, into);
            s.noEmph = ne;
        };
        // "a requires b" (the text's rules and the image's): what gives a waits for what gives b.
        items.forEach(it => { if (!('lit' in it)) it.deps = depsOfItem(it, lib); });
        const req = new Set(s.rules.filter(r => r.type === 'requires'));
        items.forEach(it => it.deps && it.deps.requires.forEach(r => req.add(r)));
        const later = [], free = [];
        items.forEach((it, i) => {
            if (!it.deps) return;
            if (req.size) {
                const reads = new Set(it.deps.reads);
                req.forEach(r => { if (r.a.some(t => it.deps.makes.has(t))) r.b.forEach(t => reads.add(t)); });
                it.deps = { ...it.deps, reads };
            }
            if (it.deps.reads.size) later.push(i); else if (it.deps.rules) run(i); else free.push(i);
        });
        free.forEach(run);
        while (later.length) {
            const gives = (i, j) => [...items[j].deps.reads].some(t => items[i].deps.makes.has(t));
            let k = later.findIndex(j => !later.some(i => i !== j && gives(i, j)));
            // Each needs another: the one giving the others most of what they check, the leftmost of equals.
            if (k < 0) {
                const gift = i => later.reduce((t, j) => t + (j === i ? 0 : [...items[j].deps.reads].filter(x => items[i].deps.makes.has(x)).length), 0);
                k = later.reduce((best, i, at) => (gift(i) > gift(later[best]) ? at : best), 0);
            }
            run(later.splice(k, 1)[0]);
        }
        return out;
    }
    // What a wildcard's picks (any depth) can check (reads: labels, var:names), give (makes), the "requires" rules they
    // bring and whether any rules come (rules); kept per library.
    const deps0 = () => ({ reads: new Set(), makes: new Set(), requires: new Set(), rules: false });
    const NO_DEPS = deps0();
    let loops = 0;
    function exprNames(src, into) {
        const walk = a => {
            if (!a) return;
            if (a.op === 'tag') into.add(a.tag);
            else if (a.op === '=' || a.op === '!=') into.add('var:' + a.name);
            else { walk(a.a); walk(a.b); }
        };
        walk(parseExpr(src));
    }
    function merge(d, x) { x.reads.forEach(t => d.reads.add(t)); x.makes.forEach(t => d.makes.add(t)); x.requires.forEach(r => d.requires.add(r)); if (x.rules) d.rules = true; }
    function depsOf(e, lib, stack = new Set()) {
        if (e.deps) return e.deps;
        const key = nameKey(e.w.name);
        if (stack.has(key)) { loops++; return NO_DEPS; }
        stack.add(key);
        const seen = loops;
        const d = deps0();
        optsOf(e).forEach(o => {
            if (o.cond) exprNames(o.cond, d.reads);
            o.tags.forEach(t => d.makes.add(t));
            merge(d, depsOfText(o.text, lib, stack));
        });
        rulesOf(e).forEach(r => { if (r.type === 'last') return; d.rules = true; if (r.type === 'requires') d.requires.add(r); });
        stack.delete(key);
        // Kept unless a loop cut it short (then worked out again from the top).
        if (loops === seen || !stack.size) e.deps = d;
        return d;
    }
    function depsOfText(text, lib, stack) {
        const d = deps0();
        if (typeof text !== 'string' || (text.indexOf('__') < 0 && text.indexOf('{') < 0)) return d;
        const parts = text.indexOf('{') >= 0 ? splitVariants(text) : [text];
        parts.forEach(p => {
            if (typeof p === 'string') { p.replace(CALL, (whole, name, args, filter) => { merge(d, depsOfCall(name, args, filter, lib, stack)); return whole; }); return; }
            merge(d, depsOfPart(p, lib, stack));
        });
        return d;
    }
    function depsOfCall(name, args, filter, lib, stack) {
        const d = deps0();
        const e = entry(lib, name);
        if (e && stack.size && rulesOf(e).some(r => r.type === 'last')) depsOf(e, lib, stack).makes.forEach(t => d.makes.add(t));
        else if (e) merge(d, depsOf(e, lib, stack));
        (String(filter || '').match(/\$\{[A-Za-z0-9_. -]+/g) || []).forEach(v => d.reads.add('var:' + varKey(v.slice(2))));
        if (args) merge(d, depsOfText(args, lib, stack));
        return d;
    }
    function depsOfPart(p, lib, stack) {
        const d = deps0();
        if (p.kind === 'var') {
            // Setting gives the variable; using it waits for what sets it.
            if (p.set) { d.makes.add('var:' + p.name); merge(d, depsOfText(p.value, lib, stack)); }
            else { d.reads.add('var:' + p.name); if (p.fallback) merge(d, depsOfText(p.fallback, lib, stack)); }
            return d;
        }
        p.opts.forEach(o => {
            if (o.cond) exprNames(o.cond, d.reads);
            o.tags.forEach(t => d.makes.add(t));
            merge(d, depsOfText(o.text, lib, stack));
        });
        return d;
    }
    function depsOfItem(it, lib) {
        if (it.call) return depsOfCall(it.call.name, it.call.args, it.call.filter, lib, new Set());
        return depsOfPart(it.part, lib, new Set());
    }

    // ---- ${variables} (Dynamic Prompts syntax) ----
    // ${season=!{a|b}} picks now and keeps it, ${season=…} again at each use; ${season} puts it in, ${season:spring} with a
    // default. Shared by an image's texts; a ?season=winter:: waits for it.
    const VAR = /^([A-Za-z0-9_.-]+(?: +[A-Za-z0-9_.-]+)*)\s*(?:(=)\s*(!)?([\s\S]*)|:([\s\S]*))?$/;
    function parseVar(body) {
        const m = VAR.exec(body.trim());
        if (!m) return null;
        return { kind: 'var', name: varKey(m[1]), set: !!m[2], now: !!m[3], value: m[2] ? m[4].trim() : null, fallback: m[5] !== undefined ? m[5].trim() : null };
    }
    function variable(v, lib, s, depth, into) {
        if (v.set) {
            if (!v.now) { s.vars.set(v.name, { lazy: v.value }); return ''; }
            const n = (s.count.get('$' + v.name) || 0) + 1;
            s.count.set('$' + v.name, n);
            const slot = `$${v.name}#${n}`;
            const node = into ? { variable: v.name, children: [] } : null;
            if (node) into.push(node);
            const value = s.memo.has(slot) ? s.memo.get(slot) : resolve(v.value, lib, s, depth, node ? node.children : null);
            s.memo.set(slot, value);
            if (node) node.pick = value;
            s.vars.set(v.name, { value });
            return '';
        }
        const got = s.vars.get(v.name);
        if (!got) {
            if (v.fallback === null) problem(s, 'unset', v.name);
            return v.fallback === null ? '' : resolve(v.fallback, lib, s, depth, into);
        }
        return 'value' in got ? got.value : resolve(got.lazy, lib, s, depth, into);
    }
    // __name(a=x, b=y)__: a and b set (values picked first) while it is picked, then put back as they were.
    function withParams(args, lib, s, depth, into, fn) {
        const saved = new Map();
        topSplit(args, ',').forEach(a => {
            const i = a.indexOf('=');
            const k = i < 0 ? '' : varKey(a.slice(0, i));
            if (!k) return;
            if (!saved.has(k)) saved.set(k, s.vars.get(k));
            s.vars.set(k, { value: resolve(a.slice(i + 1).trim(), lib, s, depth, into) });
        });
        const out = fn();
        saved.forEach((v, k) => (v === undefined ? s.vars.delete(k) : s.vars.set(k, v)));
        return out;
    }

    // ---- {a|b} choices (Dynamic Prompts syntax) ----
    // {a|b} one of, {2::a|b} weighted, {2$$a|b|c} two, {1-3$$…} one to three (-3, 2- open), {2$$ and $$…} joined by " and ",
    // {|a} may be nothing, {2$$__w__} a wildcard's options. {prompt} (no | or $$) stays as typed; \{ \} \| are literal.
    const COUNT = /^\s*(\d*)\s*(?:(-)\s*(\d*))?\s*\$\$/;
    const unescape = t => t.replace(/\\([{}|])/g, '$1');
    // The top-level parts of a text: strings, and { body, opts, min, max, sep } for each choice.
    function splitVariants(text) {
        const parts = [];
        let lit = '', i = 0;
        while (i < text.length) {
            const c = text[i];
            if (c === '\\' && i + 1 < text.length) { lit += c + text[i + 1]; i += 2; continue; }
            if (c === '$' && text[i + 1] === '{') {
                const end = closing(text, i + 1);
                const v = end < 0 ? null : parseVar(text.slice(i + 2, end));
                if (v) {
                    if (lit) parts.push(lit);
                    lit = '';
                    parts.push(v);
                    i = end + 1;
                    continue;
                }
            }
            if (c !== '{') { lit += c; i++; continue; }
            const end = closing(text, i);
            const v = end < 0 ? null : parseVariant(text.slice(i + 1, end), i > 0 && /[^\s,{(|\[]/.test(text[i - 1]));
            if (!v) { lit += c; i++; continue; }
            if (lit) parts.push(lit);
            lit = '';
            parts.push(v);
            i = end + 1;
        }
        if (lit) parts.push(lit);
        return parts;
    }
    function closing(text, i) {
        for (let d = 0, j = i; j < text.length; j++) {
            if (text[j] === '\\') { j++; continue; }
            if (text[j] === '{') d++;
            else if (text[j] === '}' && --d === 0) return j;
        }
        return -1;
    }
    // Splits at top-level occurrences of sep (outside nested braces, not escaped).
    function topSplit(body, sep) {
        const out = [];
        let d = 0, start = 0;
        for (let j = 0; j < body.length; j++) {
            const c = body[j];
            if (c === '\\') { j++; continue; }
            if (c === '{') d++;
            else if (c === '}') d--;
            else if (d === 0 && body.startsWith(sep, j)) { out.push(body.slice(start, j)); start = j + sep.length; j += sep.length - 1; }
        }
        out.push(body.slice(start));
        return out;
    }
    function parseVariant(body, glued) {
        let min = 1, max = 1, sep = ', ', counted = false;
        const m = COUNT.exec(body);
        if (m && (m[1] || m[2])) {
            counted = true;
            min = m[1] === '' ? 1 : Number(m[1]);
            max = !m[2] ? min : m[3] === '' ? Infinity : Number(m[3]);
            body = body.slice(m[0].length);
            const rest = topSplit(body, '$$');
            if (rest.length > 1) { sep = rest[0]; body = rest.slice(1).join('$$'); }
        }
        const opts = topSplit(body, '|');
        if (!counted && opts.length < 2) return null;
        // Glued to a word ("red{ and blue|}"): an option's own leading space is part of it.
        const opt = raw => {
            const o = parseOption(raw), lead = /^\s*/.exec(raw)[0];
            if (glued && lead && o.text && raw.trimStart().startsWith(o.text)) o.text = lead + o.text;
            return o;
        };
        return { body, min, max: Math.max(min, max), sep, opts: opts.map(opt) };
    }
    function variant(v, lib, s, depth, into) {
        // The nth use of the same choice is the same across an image's texts (prompt and Hi-Res prompt).
        const n0 = (s.count.get('{' + v.body) || 0) + 1;
        s.count.set('{' + v.body, n0);
        const slot = `{${v.body}#${n0}`;
        const rec = s.record && !s.record.has(slot) ? { k: slot, variant: true, parent: s.recIn, line: s.line || 0, at: s.at } : null;
        if (rec) s.record.set(slot, rec);
        if (s.memo.has(slot) && s.memo.get('#raw:' + slot)) {
            s.memo.delete('#raw:' + slot);
            (s.memo.get('#tags:' + slot) || []).forEach(t => s.tags.add(t));
            const given = s.memo.get(slot);
            addWords(s.tags, given);
            s.memo.set(slot, typeof given === 'string' ? resolve(given, lib, s, depth + 1, into) : given);
        }
        // Left out (Reroll): nothing, and the commas around it tidied.
        if (s.memo.get(slot) === '') s.blank = true;
        if (s.memo.has(slot)) { if (rec) rec.pick = s.memo.get(slot); return s.memo.get(slot); }
        const was = s.recIn;
        if (rec) s.recIn = slot;
        const out = pickVariant(v, lib, s, depth, into, slot, rec);
        s.recIn = was;
        if (rec) rec.pick = out;
        s.memo.set(slot, out);
        return out;
    }
    function pickVariant(v, lib, s, depth, into, slot, rec) {
        let opts = v.opts, d = depth, from = null;
        // {2$$__w__}: the wildcard's own options.
        if (opts.length === 1 && (v.min !== 1 || v.max !== 1)) {
            const m = /^__([A-Za-z0-9(-](?:(?!__)[A-Za-z0-9_ ()-])*?)__$/.exec(opts[0].text);
            const e = m && entry(lib, m[1]);
            if (e) { opts = optsOf(e); d = depth + 1; from = e; }
        }
        const allOpts = opts;
        if (opts.some(o => o.cond) || s.rules.length) opts = eligible(opts, s, null, `{${v.body}}`);
        if (s.avoid && s.avoid.tilde && s.avoid.tilde.length) opts = opts.filter(o => !tildeBanned(o, s, lib));
        opts = steerOverConds(allOpts, opts, s, lib, null, `{${v.body}}`);
        const occ = occNow(s);
        if (occ && opts.length) {
            const fit = opts.filter(o => !optClash(o, occ));
            if (fit.length) opts = fit;
        }
        opts = preferOpts(opts, s, lib);
        // Reroll: how many it gave when some of its picks are kept (#n:), and each kept one ({slot}/k, {2$$__w__} only).
        const nGiven = slot && s.memo.get('#n:' + slot);
        const n = Math.min(opts.length, Number.isInteger(nGiven) ? nGiven : v.min + (v.max > v.min ? Math.floor(rnd() * (Math.min(v.max, opts.length) - v.min + 1)) : 0));
        // All combinations (combos()): which option this combination takes.
        const ci = s.choose && slot && v.min === 1 && v.max === 1 ? s.choose(slot, opts, true) : null;
        const pool = opts.slice(), picks = [];
        const givenAt = k => (from && slot ? s.memo.get(`${slot}/${k}`) : undefined);
        for (let k = 0; k < n && pool.length; k++) {
            const g = givenAt(k), kept = typeof g === 'string' && pool.some(o => o.text === g);
            const t = kept ? g : ci != null && k === 0 ? opts[ci].text : weightedPick(pool.filter(o => ![...Array(n).keys()].some(j => j > k && givenAt(j) === o.text)).length ? pool.filter(o => ![...Array(n).keys()].some(j => j > k && givenAt(j) === o.text)) : pool), i = pool.findIndex(o => o.text === t);
            pool[i].tags.forEach(x => s.tags.add(x));
            addWords(s.tags, pool[i].text);
            pool.splice(i, 1);
            picks.push(t);
        }
        const node = into ? { variant: v.body, options: opts.length, choice: picks.join(' | '), children: [] } : null;
        if (node) into.push(node);
        // Reroll: the options as chosen (kept with something inside redrawn: #raw:), and a {2$$__w__}'s picks as rows.
        if (rec) { rec.raw = picks.join(v.sep); if (from) rec.wc = true; }
        const out = picks.map((t, k) => {
            const sub = from && s.record && slot ? { k: `${slot}/${k}`, name: from.w.name, choice: t, tags: (opts.find(o => o.text === t) || { tags: [] }).tags, multi: optsOf(from).length > 1, parent: slot, line: s.line || 0, at: (rec && rec.at) || 0, of: k } : null;
            if (sub && !s.record.has(sub.k)) s.record.set(sub.k, sub);
            const was = s.recIn;
            if (sub) s.recIn = sub.k;
            const o = resolve(t, lib, s, d, node ? node.children : null);
            s.recIn = was;
            if (sub) sub.pick = o;
            return o;
        }).filter(t => t !== '').join(v.sep);
        if (out === '' && picks.some(t => !t.trim())) s.blank = true;
        if (node) node.pick = out;
        return out;
    }

    function wildcards(text, lib, s, depth, into) {
        if (text.indexOf('__') < 0) return text;
        return text.replace(CALL, (whole, name, args, filter) => (args ? withParams(args, lib, s, depth, into, () => pick(whole, name, lib, s, depth, into, filter)) : pick(whole, name, lib, s, depth, into, filter)));
    }
    function pick(whole, name, lib, s, depth, into, filter) {
        // A tag of its own (ordered(); other ways in: part of one), read before anything inside it is picked.
        const solo = s.solo === true;
        s.solo = undefined;
        const e = entry(lib, name);
        if (!e) { problem(s, 'missing', name); return whole; }
        const key = nameKey(e.w.name);
        // In the negative prompt: never picked here (wildcards.js).
        if (s.ban && s.ban.has(key)) { s.blank = true; return ''; }
        if (s.active.has(key)) { problem(s, 'loop', e.w.name); return ''; }
        if (depth >= MAX_DEPTH) { problem(s, 'depth', e.w.name); return ''; }
        // "#! last": a stand-in now, picked when the rest of the text is (finishLate()).
        if (s.late && !s.lateNow && rulesOf(e).some(r => r.type === 'last')) {
            s.late.push({ whole, name, filter, depth, line: s.line || 0, solo, at: s.at, tag: s.tag, recIn: s.recIn });
            return `\u0001${s.late.length - 1}\u0001`;
        }
        const n = (s.count.get(key) || 0) + 1;
        s.count.set(key, n);
        const slot = `${key}#${n}`;
        const rules = rulesOf(e);
        if (rules.length && !s.ruled.has(key)) {
            s.ruled.add(key);
            rules.forEach(r => (r.type === 'bad' ? problem(s, 'rule', r.src) : r.type !== 'last' && s.rules.push(r)));
        }
        // Given as itself (Scene optimization left it to the engine): picked here as usual.
        const self = s.memo.get(slot);
        if (typeof self === 'string' && /^__[^_].*__$/.test(self.trim()) && nameKey(self.trim().slice(2, -2)) === key) s.memo.delete(slot);
        if (s.memo.has(slot)) {
            // Given (Scene optimization, Reroll): its tags count for the image's rules, and wildcards left in it are picked here.
            const gtags = s.memo.get('#tags:' + slot) || [];
            // The rules its picks brought (Scene optimization): they hold for the rest of the image.
            (s.memo.get('#rules:' + slot) || []).forEach(src => {
                if (s.rules.some(r => r.src === src)) return;
                const r = parseRule(String(src));
                if (r.type !== 'bad' && r.type !== 'last') s.rules.push(r);
            });
            gtags.forEach(t => s.tags.add(t));
            let given = s.memo.get(slot);
            addWords(s.tags, given);
            const node = into ? { name: e.w.name, slot, given: true, children: [] } : null;
            if (node) into.push(node);
            const gall = optsOf(e);
            const rec = s.record && !s.record.has(slot) ? Object.assign({ k: slot, name: e.w.name, choice: given, tags: gtags, multi: gall.length > 1, parent: s.recIn, line: s.line || 0, at: s.at, tag: s.tag || null }, gall.length === 1 && gall[0].cond ? { lone: true } : {}) : null;
            if (given === '') s.blank = true;
            if (solo && typeof given === 'string' && given) s.memo.set('#used:' + key, (s.memo.get('#used:' + key) || []).concat(given));
            if (rec) s.record.set(slot, rec);
            if (typeof given === 'string' && (given.indexOf('__') >= 0 || given.indexOf('{') >= 0)) {
                s.active.add(key);
                const was = s.recIn;
                if (rec) s.recIn = slot;
                given = resolve(given, lib, s, depth + 1, node ? node.children : null);
                s.recIn = was;
                s.active.delete(key);
                s.memo.set(slot, given);
            }
            if (rec) rec.pick = given;
            if (node) node.pick = given;
            return given;
        }
        const all = optsOf(e);
        if (!all.length) {
            if (!rules.length) { problem(s, 'empty', e.w.name); return ''; }
            if (into) into.push({ name: e.w.name, slot, rulesOn: rules.filter(r => r.type !== 'bad').length, pick: '', children: [] });
            s.blank = true;
            return '';
        }
        const why = {};
        let opts = filter || s.rules.length || all.some(o => o.cond) ? eligible(all, s, filter && filter.trim(), e.w.name, why) : all;
        if (opts.length && s.avoid && s.avoid.tilde && s.avoid.tilde.length) opts = opts.filter(o => !tildeBanned(o, s, lib));
        opts = steerOverConds(all, opts, s, lib, filter && filter.trim(), e.w.name);
        if (!opts.length) {
            problem(s, 'none', filter ? `${e.w.name}[${filter}]` : e.w.name);
            // Wildcard picks: shown, greyed (21: it had no row, so it looked as if it wasn't in the prompt).
            if (s.record && !s.record.has(slot)) s.record.set(slot, { k: slot, name: e.w.name, choice: '', tags: [], multi: all.length > 1, lone: all.length === 1 && !!all[0].cond, parent: s.recIn, line: s.line || 0, at: s.at, tag: s.tag || null, dropped: 'no option fits the prompt' });
            return '';
        }
        // Options calling a wildcard that's in the negative prompt: passed over while others remain.
        if (s.ban && s.ban.size) { const keep = opts.filter(o => !callsBanned(o.text, s.ban)); if (keep.length && keep.length < opts.length) opts = keep; }
        // What the character wears: options adding to a filled slot or acting on a garment not worn are passed over;
        // if all do, one is still picked and only its clashing tags are left out (resolvePayload(), wildcards.js).
        const occ = !e.w.inOrder && occNow(s);
        if (occ) {
            const fit = opts.filter(o => !optClash(o, occ));
            if (fit.length && fit.length < opts.length) {
                why.left = (why.left || []).concat(opts.filter(o => !fit.includes(o)).map(o => ({ text: o.text, why: 'outfit' })));
                opts = fit;
            }
        }
        // No repeats in an image (Config): options this wildcard gave already are passed over while others are left.
        let used = s.noRepeat && solo && !e.w.inOrder ? (s.memo.get('#used:' + key) || []).slice() : null;
        // Later uses given already (Reroll, Scene optimization): earlier ones are in #used when they were tags of their own.
        if (used) s.memo.forEach((v, k) => { const j = k.startsWith(key + '#') ? Number(k.slice(key.length + 1)) : 0; if (j > n && typeof v === 'string' && v) used.push(v); });
        const many = opts.length > 1;
        if (used && used.length) { const fresh = opts.filter(o => !used.includes(o.text)); if (fresh.length) opts = fresh; }
        opts = preferOpts(opts, s, lib);
        s.active.add(key);
        // All combinations (combos()): which option this combination takes.
        const ci = s.choose ? s.choose(slot, opts, false) : null;
        const chosen = ci != null ? opts[ci] : e.w.inOrder ? opts[s.index % opts.length] : null;
        // steer (Scene optimization's options): which of these to take, or null for a weighted pick.
        const steered = !chosen && s.steer ? s.steer(key, opts) : null;
        const choice = chosen ? chosen.text : steered && opts.some(o => o.text === steered) ? steered : weightedPick(opts);
        const opt = chosen || opts.find(o => o.text === choice);
        if (s.onPick) s.onPick(e.w.name, opt);
        opt.tags.forEach(x => s.tags.add(x));
        addWords(s.tags, opt.text);
        // Reroll's record: the option chosen (its wildcards are picks of their own).
        if (solo) s.memo.set('#used:' + key, (s.memo.get('#used:' + key) || []).concat(choice));
        // lone: only one option fits here (or it has one, with a condition): a row with LEAVE OUT only (Wildcard picks).
        const lone = !many && (all.length > 1 || all.some(o => o.cond));
        const rec = s.record && !s.record.has(slot) ? Object.assign({ k: slot, name: e.w.name, choice, tags: opt.tags, multi: many, parent: s.recIn, line: s.line || 0, at: s.at, tag: s.tag || null }, lone ? { lone: true } : {}) : null;
        if (rec) s.record.set(slot, rec);
        const node = into ? { name: filter ? `${e.w.name}[${filter.trim()}]` : e.w.name, slot, options: all.length, eligible: opts.length, left: (why.left || []).concat((why.ruledOut || []).map(r => ({ text: r.text, why: r.rule }))), choice, children: [] } : null;
        if (node) into.push(node);
        const was = s.recIn;
        if (rec) s.recIn = slot;
        const out = resolve(emphOn && !s.noEmph ? emphasize(choice) : choice, lib, s, depth + 1, node ? node.children : null);
        s.recIn = was;
        if (rec) rec.pick = out;
        if (node) node.pick = out;
        s.active.delete(key);
        s.memo.set(slot, out);
        // Nothing to show on purpose (only ${…} set): the commas around it are tidied (tidyBlank()).
        if (out === '' && /\$\{[^}]*=/.test(choice)) s.blank = true;
        return out;
    }

    // A text after a wildcard gave nothing on purpose (rules, a context): no doubled or leading commas left.
    const tidyBlank = t => (typeof t !== 'string' ? t : t.split('\n').map(l => l.replace(/,(\s*,)+/g, ',').replace(/^[\s,]+/, '')).join('\n'));
    // A plain tag's repeats in a resolved text left out (first kept), within each line / BREAK part.
    const dedupeTags = t => (typeof t !== 'string' ? t : t.split('\n').map(line => line.split(/(\bBREAK\b)/).map(seg => {
        if (seg === 'BREAK') return seg;
        const seen = new Set();
        return seg.split(',').filter(part => {
            const x = part.trim();
            if (!x || /[(){}\[\]<>|:]|__/.test(x)) return true;
            const k = x.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        }).join(',');
    }).join('')).join('\n'));

    // Every combination of a text's choices and wildcards (combinatorial mode, wildcards.js): { total, list, more } with
    // list[i] the memo giving image i its options (at most cap, from combination start on; start can be a function of
    // the total). Each combination is the text resolved once with every choice point's option set (state.choose), so only
    // options the engine would take there count: conditions against the prompt's labels and the picks before, rules, no
    // repeats. Wildcards and {a|b} inside a chosen option are choice points too. Counting stops at COMBO_MOST combinations
    // or after opt.ms (COMBO_MS; more: true, total = those counted).
    // extra: more choices ([[memo key, value], ...] per option; random::group::), varying fastest.
    // opt.memo: picks given ([[memo key, value], ...]; locked, a reroll's kept), not choice points.
    const COMBO_MOST = 10000, COMBO_MS = 150;
    // The walk through a text's combinations, done a slice at a time: step(ms) goes on for up to ms and says whether
    // it's finished (every combination, COMBO_MOST, or a failed resolve: bad).
    function comboWalk(text, lib, keep, opt = {}) {
        const path = [], store = keep ? [] : null, w = { leaves: 0, points: false, done: false, bad: false, store };
        w.step = ms => {
            if (w.done) return true;
            const t0 = Date.now(), was = rnd;
            try {
                for (;;) {
                    let d = 0;
                    const got = [];
                    const memo = new Map((opt.memo || []).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
                    const s = state({ memo, noRepeat: !!opt.noRepeat, avoid: opt.avoid || null, ban: opt.ban || null, choose: (slot, opts, raw) => {
                        if (opts.length < 2) return null;
                        w.points = true;
                        if (d === path.length) path.push({ k: 0, n: opts.length });
                        const p = path[d++], k = p.k < opts.length ? p.k : 0;
                        got.push([slot, opts[k], raw]);
                        return k;
                    } });
                    // Picks that aren't choice points (counts, weights) the same every time, so each run takes the same path.
                    rnd = seeded(7);
                    try { resolve(text, lib, s); } catch (e) { w.bad = w.done = true; return true; }
                    path.length = d;
                    w.leaves++;
                    if (store) store.push(got);
                    while (path.length && path[path.length - 1].k + 1 >= path[path.length - 1].n) path.pop();
                    if (!path.length) { w.done = true; return true; }
                    path[path.length - 1].k++;
                    if (w.leaves >= COMBO_MOST) { w.done = true; w.capped = true; return true; }
                    if (Date.now() - t0 > ms) return false;
                }
            } finally { rnd = was; }
        };
        return w;
    }
    // A walk's result as combos() gives it.
    function comboResult(w, cap = 100, extra = [], start = 0) {
        if (w.bad) return { total: 0, list: [] };
        const ex = extra.filter(a => a.length > 1), exN = ex.reduce((t, a) => t * a.length, 1), store = w.store;
        if (!w.points && !ex.length) return { total: 0, list: [] };
        const total = w.leaves * exN, list = [], more = !w.done || !!w.capped;
        const from = typeof start === 'function' ? start(total) : start;
        for (let i = 0; i < Math.min(total, store ? cap : 0); i++) {
            const idx = (from + i) % total, m = new Map();
            store[Math.floor(idx / exN)].forEach(([slot, o, raw]) => { m.set(slot, o.text); m.set('#tags:' + slot, o.tags); if (raw) m.set('#raw:' + slot, true); });
            for (let j = ex.length - 1, k = idx % exN; j >= 0; j--) { ex[j][k % ex[j].length].forEach(([a, b]) => m.set(a, b)); k = Math.floor(k / ex[j].length); }
            list.push(m);
        }
        return { total, list, more, start: from };
    }
    function combos(text, lib, cap = 100, extra = [], start = 0, opt = {}) {
        if (typeof text !== 'string') return { total: 0, list: [] };
        const w = comboWalk(text, lib, cap > 0, opt);
        w.step(opt.ms || COMBO_MS);
        return comboResult(w, cap, extra, start);
    }
    // Whether a text holds a {a|b} choice or ${variable} (so a job is split per image even without wildcards).
    const hasVariant = t => typeof t === 'string' && t.indexOf('{') >= 0 && splitVariants(t).some(p => typeof p !== 'string');

    // What a wildcard's picks (any depth) check and give, and whether rules come with it (scene.js orders its slots by these).
    const depsFor = (lib, name) => { const e = entry(lib, name), d = e ? depsOf(e, lib) : NO_DEPS; return { reads: [...d.reads], makes: [...d.makes], rules: d.rules }; };
    // A ?condition:: on a set of tags; the labels a prompt's own words give (as resolving it would), put in s first.
    const condHolds = (src, tags) => { const ast = parseExpr(String(src)); return ast.op !== 'bad' && holds(ast, tags, { vars: new Map() }); };
    const seedLabels = (s, text, lib) => textLabels(String(text || ''), lib, s);

    window.WcEngine = {
        typedLabels, labelStats, combos, comboWalk, comboResult, plainTag, ownTags, tildeOf, tildeHit, steerChoices, callsIn, avoided, tildeBanned, hasGlob, globNames, GLOB, outfitLabels, wearOfText, clashTag, clashWith, clashText, setEmph, emphasize, labelSources, steerSplit, setPrefer, steerOf, unknownWear, activationWords, forgetWear, learnWear, learnedWear, knowsWear, kindLabels, builtinWear: () => [...WORD].map(([w, k]) => [w, k || 'none']).concat(Object.keys(NONE_TAG).map(w => [w, 'undress'])), TAG_KINDS: Object.keys(TAG_KINDS), WEAR_KINDS: Object.keys(WEAR), wearKinds: () => Object.keys(WEAR).concat(Object.keys(custom)), setCustomKinds, customKinds, pruneLearned, AREAS, depsFor, condHolds, seedLabels, TOKEN, CALL, MAX_DEPTH, WEIGHT, nameKey, tagList, parseOption, weighted, weightedPick, withRandom, seeded, rnd: () => rnd(), compile, entry, image, state, resolve, tidyBlank, dedupeTags, hasVariant, parseExpr, parseRule, ruleBreak };
})();
