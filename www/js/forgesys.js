// Forge itself, through Resolver Bridge 1.4.0 (rb_system.py): Config > System Settings RESTART FORGE and FORGE &
// EXTENSIONS (Forge Neo releases, Resolver Bridge, the extensions the app uses: versions read from the PC, WHAT'S NEW,
// UPDATE / UPDATE ALL / INSTALL, then a prompt to restart), INSTALL in the extension questions (ADetailer, Forge Couple,
// tag autocomplete) when the extension isn't on the PC, and RESTART FORGE when a delete is refused as "in use".
// System changes require local permission in the Resolver Bridge tab in Forge. The buttons show only when the bridge answers.
// Resolver Bridge's own row is like the extensions' from 1.5.4 (a git copy updates from GitHub); older: version only.
// From bridge 1.5.7 an extension can be turned on / off and uninstalled here, and another copy of the bridge removed.
(function () {
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const toast = (t, long) => { if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: t, duration: long ? 'long' : 'short' }); };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const host = () => (typeof HOST !== 'undefined' ? HOST : '');
    const get = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const put = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
    const atLeast = (v, w) => { const x = (String(v || '').match(/\d+/g) || []).map(Number), y = w.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== y[i]) return (x[i] || 0) > y[i]; } return true; };
    const day = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };

    async function call(p, body, ms) {
        if (p !== 'info' && !ForgeAuth.ready()) throw new Error('Pair with the PC in Config > Connection first.');
        const target = host();
        const ctl = ms && typeof AbortController === 'function' ? new AbortController() : null, t = ctl ? setTimeout(() => ctl.abort(), ms) : 0;
        const h = typeof getHeaders === 'function' ? getHeaders() : {};
        let r;
        try { r = await fetch(`${host()}/resolver-bridge/${p}`, Object.assign(body ? { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { headers: h }, ctl ? { signal: ctl.signal } : {})); }
        finally { clearTimeout(t); }
        let data = null;
        try { data = await r.json(); } catch (e) {}
        if (target !== host()) throw new Error('Forge address changed.');
        if (r.status === 401) ForgeAuth.update(null);
        if (!r.ok) { const e = new Error((data && (data.error || data.detail)) || `the bridge answered ${r.status}`); e.status = r.status; throw e; }
        return data;
    }

    // ---- what the bridge says (null: not read yet, or no bridge 1.4.0) ----
    let sys = null, checkedAt = 0, checking = false, busy = '';
    const err = {};
    let loadedAt = 0, missAt = 0;
    // Why there's nothing to show yet: 'loading', 'absent' (no bridge 1.4.0: 404) or 'offline' (Forge not answering).
    let why = 'loading';
    async function load(check, ms) {
        let s;
        try { s = await call('system' + (check ? '?check=1' : ''), null, check ? 300000 : ms || 8000); }
        catch (e) { missAt = Date.now(); why = e.status === 404 ? 'absent' : 'offline'; throw e; }
        sys = s; loadedAt = Date.now(); why = '';
        if (!s.allowed) s.restartable = false;
        noteOff(s);
        if (check) { checkedAt = Date.now(); put(CHECKED, String(checkedAt)); }
        put(UPD, updSig(s));
        if (open()) put(SEEN_UPD, get(UPD) || '');
        paintCfg();
        return s;
    }
    // ---- 28: extensions Resolver uses, installed but not loaded (turned off in Forge, restarted): their options hidden
    // (showfor.js, tagcomplete.js, engine.js), the user's own settings kept for when they're back. Kept between starts.
    const OFF_KEY = 'bojroExtOff';
    let offNow = new Set();
    function noteOff(s) {
        const xs = (s && s.extensions) || [];
        if (!xs.some(e => 'loaded' in e)) return;  // an older bridge: not known
        const next = new Set(xs.filter(e => e.installed && e.loaded === false).map(e => e.key));
        if ([...next].sort().join() === [...offNow].sort().join()) return;
        offNow = next;
        put(OFF_KEY, JSON.stringify([...next]));
        paintOff();
    }
    function paintOff() {
        if (window.ShowFor && ShowFor.paintAll) ShowFor.paintAll();
        if (window.TagComplete && TagComplete.paintConfig) TagComplete.paintConfig();
    }
    const extOff = key => offNow.has(key) && ForgeAuth.ready();
    // Only the current PC's confirmation unlocks controls.
    const UPD = 'bojroFxUpd', SEEN_UPD = 'bojroFxUpdSeen', CHECKED = 'bojroFxChecked';
    let present = false, probing = 0, oldVer = '', ver = '';
    // Advanced Control (advcontrol.js): FORGE & EXTENSIONS shown without the bridge too, with how to install it.
    const advanced = () => document.body.classList.contains('adv-control');
    let probeId = 0;
    async function probe(force = false) {
        if (!host()) { why = 'absent'; return paintCfg(); }
        if (!force && Date.now() - probing < 15000) return paintCfg();
        probing = Date.now();
        const target = host();
        const seq = ++probeId;
        let i = null;
        try { i = await call('info', null, 5000); }
        catch (e) { why = e.status === 404 ? 'absent' : 'offline'; }
        if (target !== host() || seq !== probeId) return;
        ForgeAuth.update(i);
        present = ForgeAuth.ready();
        ver = String(i?.apiVersion || i?.version || '');
        oldVer = i && !i.tokenRequired ? ver : '';
        if (!present) {
            sys = null;
            offNow.clear();
            if (i) why = i.tokenRequired ? 'pair' : 'absent';
            paintOff();
        }
        paintCfg();
        if (present && !checking) {
            try { await load(false); } catch (e) { sys = null; }
            paintCfg();
        }
    }
    // What has an update (Forge's newest release, extensions with new changes); the dot shows until the window is opened.
    const updSig = s => { const f = s && s.forge, x = []; if (f && f.newer && f.newer.length) x.push('forge:' + f.newer[0].tag); ((s && s.extensions) || []).concat(s && s.bridge && s.bridge.key ? [s.bridge] : []).forEach(e => { if (e.installed && e.count > 0) x.push(`${e.key}:${e.count}`); }); return x.join(','); };
    function paintCfg() {
        $('cfgForgeSys')?.classList.toggle('hidden', !present && !advanced());
        document.querySelector('#cfgForgeSys .fx-cfg-restart')?.classList.toggle('hidden', !ForgeAuth.allowed('restart') || !sys?.restartable);
        const u = get(UPD) || '';
        document.querySelector('#cfgForgeSys .fx-cfg-ext')?.classList.toggle('fx-dot', !!u && u !== (get(SEEN_UPD) || ''));
    }
    // Asked again each time the app connects (also after a restart), and paused downloads picked up (civitai.js).
    const connect0 = window.connect;
    if (typeof connect0 === 'function') window.connect = async function () {
        const r = await connect0.apply(this, arguments);
        probing = 0;
        // Then which extensions Forge started without (bridge 1.5.7); after the quick check, never holding it up.
        probe(true).then(() => { if (ForgeAuth.ready()) window.CivitaiTab?.afterConnect(); });
        return r;
    };
    function watchCfg() {
        const v = $('view-cfg');
        if (!v) return;
        new MutationObserver(() => { if (!v.classList.contains('hidden')) probe(); }).observe(v, { attributes: true, attributeFilter: ['class'] });
    }

    // ---- restart: the bridge answers, Forge goes, the app waits until it's back and connects again ----
    const HOLD = 'Restarting Forge...';
    let restarting = false;
    async function restart(asked) {
        if (!ForgeAuth.allowed('restart')) return toast('Enable system actions in the Resolver Bridge tab in Forge on the PC.', true);
        if (restarting) return;  // a second tap while it restarts does nothing
        if (!asked && !(await window.appConfirm(`Cancels any current generations.${await dlNote()} May take a minute or two.`, { title: 'Restart Forge?', okText: 'RESTART' }))) return;
        if (restarting) return;
        restarting = true;
        try { await call('restart', {}); }
        catch (e) { restarting = false; toast(`Couldn't restart Forge: ${e.message}`, true); return; }
        if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: HOLD, duration: 'hold' });
        await sleep(RESTART_WAIT);
        const t0 = Date.now();
        let back = false;
        while (Date.now() - t0 < RESTART_MAX) {
            try { await call('info', null, 4000); back = true; break; } catch (e) {}
            await sleep(RESTART_POLL);
        }
        if (typeof Toast !== 'undefined' && Toast) Toast.dismiss(HOLD);
        restarting = false;
        if (!back) { toast("Forge isn't back yet. Check it on the PC.", true); return false; }
        toast('Forge is back');
        // A fresh Forge has nothing waiting for a restart; the window drops that line at once, then reads the rest
        // (a first read after starting can be slow, so a longer wait and a second try).
        if (sys) sys.pending = [];
        if (open()) paint();
        for (let i = 0; i < 2; i++) { try { await load(false, 30000); break; } catch (e) {} }
        if (typeof window.connect === 'function') { try { await window.connect(true); } catch (e) {} }
        if (open()) paint();
        return true;
    }
    // Downloads running on the PC pause over a restart and carry on after it (Resolver Bridge 1.4.4).
    async function dlNote() {
        try {
            const n = ((await call('downloads', null, 3000)).downloads || []).filter(d => d.state === 'queued' || d.state === 'running').length;
            return n ? ` ${n} download${n === 1 ? ' pauses and carries' : 's pause and carry'} on after it.` : '';
        } catch (e) { return ''; }
    }
    // Tests shorten these.
    let RESTART_WAIT = 5000, RESTART_POLL = 3000, RESTART_MAX = 180000;

    // The window keeps what it showed (UPDATING... included) until the restart question is answered, then is redrawn.
    let hold = false;
    async function promptRestart() {
        hold = true;
        // Downloads asked for alongside Forge's list (not after it).
        const note = dlNote();
        try { await load(false); } catch (e) {}
        const p = (sys && sys.pending) || [];
        const done = () => { hold = false; busy = ''; if (open()) paint(); };
        if (!p.length) return done();
        const list = p.length === 1 ? p[0] : `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}`;
        if (!sys.restartable) { done(); toast(`${list} ${p.length === 1 ? 'takes' : 'take'} effect after Forge restarts on the PC.`, true); return; }
        let yes = false;
        try {
            yes = await window.appConfirm(`${list} ${p.length === 1 ? 'takes' : 'take'} effect after a restart. Cancels any current generations.${await note}`,
                { title: 'Restart Forge Neo?', okText: 'RESTART NOW', cancelText: 'LATER' });
        } finally { done(); }
        if (yes) restart(true);
    }

    // ---- the Forge & Extensions window ----
    const open = () => $('fxModal') && !$('fxModal').classList.contains('hidden');
    const shown = new Set();
    async function show() {
        const m = $('fxModal');
        if (!m) return;
        document.body.appendChild(m);
        if (m.classList.contains('hidden') && typeof lockBodyScroll === 'function') lockBodyScroll();
        m.classList.remove('hidden');
        shown.clear();
        put(SEEN_UPD, get(UPD) || ''); paintCfg();
        await probe(true);
        if (!present) { paint(); return; }
        paint();
        try { await load(false); } catch (e) { sys = null; }
        paint();
        // GitHub asked again only when nothing (this window, the background look, the bridge for any device) has in the last hour.
        const last = Math.max(checkedAt, Number(get(CHECKED)) || 0, sys && sys.checked ? sys.checked * 1000 : 0);
        if (sys?.allowed && Date.now() - last > CHECK_EVERY) check();
        // While it's open, read the PC again now and then, so a restart or update made elsewhere (the tray, the PC)
        // shows without CHECK AGAIN. Quietly: a failed read (Forge restarting) keeps what's shown.
        clearInterval(watch);
        watch = setInterval(async () => {
            if (!open()) { clearInterval(watch); return; }
            if (busy || checking || restarting) return;
            try { await load(false); paint(); } catch (e) {}
        }, WATCH_MS);
    }
    let watch = 0, WATCH_MS = 20000;
    const CHECK_EVERY = 3600000;
    function close() {
        clearInterval(watch);
        const m = $('fxModal');
        if (!m || m.classList.contains('hidden')) return;
        m.classList.add('hidden');
        if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
    }
    async function copyZipLink() {
        try { await navigator.clipboard.writeText(BRIDGE_ZIP_URL); } catch (e) {
            const t = document.createElement('textarea'); t.value = BRIDGE_ZIP_URL; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
        }
        if (!(window.androidShowsOwnClipboardToast && androidShowsOwnClipboardToast())) toast('Copied');
    }
    async function check() {
        if (checking) return;
        // No bridge yet: asked again (installed meanwhile?) by the quick look first.
        if (!sys && why === 'absent') { probing = 0; await probe(); if (!present) { paint(); return; } }
        checking = true; paint();
        try { await load(true); Object.keys(err).forEach(k => delete err[k]); }
        catch (e) { toast(`Couldn't check: ${e.message}`, true); }
        checking = false; paint();
    }

    // Release notes and change lists: plain lines and "- " bullets; ** ` # and links reduced to their text; --- rules left out.
    function notes(md) {
        return String(md || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^([-*_]\s*){3,}$/.test(l)).slice(0, 40).map(l => {
            const bullet = /^[-*+]\s+/.test(l);
            l = l.replace(/^[-*+]\s+/, '').replace(/^#+\s*/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '');
            return `<div class="fx-note">${bullet ? '• ' : ''}${esc(l)}</div>`;
        }).join('');
    }
    const head = t => `<div class="fx-nh">${esc(t)}</div>`;

    // Every item: { id, name, use, status, cls, notes (HTML), act: [label, fn] | null, upd: true when it has an update }
    function items() {
        const out = [];
        if (!sys) return out;
        const f = sys.forge || {}, allowed = sys.allowed;
        const fn = (f.newer || []);
        out.push({ id: 'forge', group: 'FORGE', name: 'Forge Neo', use: 'Releases only',
            status: f.error && !fn.length ? f.error : fn.length ? `${f.version} · ${f.latest} AVAILABLE` : `${f.version || '?'} · UP TO DATE`,
            cls: f.error && !fn.length ? 'fx-err' : fn.length ? 'fx-upd' : 'fx-ok',
            notes: fn.map(n => head(`${n.tag}${day(n.date) ? ' · ' + day(n.date) : ''}`) + notes(n.notes)).join(''),
            upd: fn.length > 0, act: fn.length && allowed ? ['UPDATE', () => doForge(fn[0].tag)] : null,
            back: f.previous && allowed ? f.previous : null });
        // Resolver Bridge first among the extensions the app uses; 1.5.4 and later report it as an extension.
        const b = sys.bridge || {};
        const exts = (b.key ? [b] : []).concat(sys.extensions || []);
        if (!b.key) out.push({ id: 'bridge', group: 'EXTENSIONS THE APP USES', name: 'Resolver Bridge', use: 'Browser, restarts and updates', status: b.version, cls: 'fx-ok', notes: '', upd: false, act: null });
        const manage = allowed && atLeast(ver || b.version, '1.5.7');
        exts.forEach((e, k) => {
            const it = { id: e.key, name: e.name, use: e.use };
            extOf[e.key] = e;
            if (manage && e.installed && e.key !== 'bridge') it.ctl = { on: e.enabled !== false };
            if (k === 0 && b.key) it.group = 'EXTENSIONS THE APP USES';
            // The bridge (1.5.6 and later) also says which version its new changes bring.
            const ver = e.version ? `${e.version}${e.latest && e.count ? ` → ${e.latest}` : ''} · ` : '';
            if (e.key === 'bridge' && e.manualUpdate) {
                Object.assign(it, { status: ver + 'MANUAL ZIP UPDATES', cls: 'fx-off', upd: false, act: null });
            } else if (!e.installed) Object.assign(it, { status: 'NOT INSTALLED', cls: 'fx-new', act: allowed ? ['INSTALL', () => doInstall(e)] : null });
            else {
                const n = e.count || 0, off = e.enabled === false && e.loaded === undefined ? ' · TURNED OFF IN FORGE' : '';
                const nc = n ? `${n} NEW CHANGE${n === 1 ? '' : 'S'}` : '';
                // 1.5.7 says what Forge started with (loaded) as well as its list now (enabled): a change waits for a restart.
                const sw = e.loaded === undefined ? null : e.enabled === false ? (e.loaded ? ['OFF AFTER A RESTART', 'fx-upd'] : [`OFF IN FORGE${n ? ' · ' + nc : ''}`, n ? 'fx-upd' : 'fx-off'])
                    : !e.loaded ? ['ON AFTER A RESTART', 'fx-upd'] : null;
                Object.assign(it, {
                    status: sw ? sw[0] : e.error && !n ? `${ver}${e.error}` : n ? `${ver}${nc}${off}` : `${ver}UP TO DATE${e.date ? ' · ' + day(e.date).toUpperCase() : ''}${off}`,
                    cls: sw ? sw[1] : e.error && !n ? 'fx-err' : n ? 'fx-upd' : 'fx-ok', upd: n > 0,
                    act: n && allowed ? ['UPDATE', () => doExt(e)] : null,
                    // Only what's newer than your copy (an up-to-date one has nothing new to show).
                    notes: !n ? '' : (e.releases || []).map(r => head(`${r.tag} · ${day(r.date)}`) + notes(r.notes)).join('')
                        + Object.entries((e.new || []).reduce((g, c) => { (g[day(c.date)] = g[day(c.date)] || []).push(c.msg); return g; }, {}))
                            .map(([d, ms]) => head(d) + ms.map(x => `<div class="fx-note">• ${esc(x)}</div>`).join('')).join('')
                });
            }
            out.push(it);
        });
        return out;
    }
    let acts = {};
    function paint() {
        if (hold) return;  // while the restart question is up (promptRestart)
        const box = $('fxList');
        if (!box) return;
        const list = items();
        acts = {};
        const ban = [];
        if (!sys && why === 'pair') ban.push('<div class="fx-ban">Pair with the PC in Config &gt; Connection to manage Forge.</div>');
        else if (!sys && why === 'offline') ban.push(`<div class="fx-ban fx-ban-warn">Forge isn't answering.</div>`);
        else if (sys) {
            if (!sys.allowed) ban.push('<div class="fx-ban">Read only. Open the Resolver Bridge tab in Forge on the PC to enable updates and restarts.</div>');
            const cp = sys.bridge && sys.bridge.copies;
            if (cp && cp.length) {
                if (sys.allowed && atLeast(ver || sys.bridge.version, '1.5.7')) cp.forEach(f => ban.push(`<div class="fx-ban fx-ban-warn fx-pend"><span>Another copy of Resolver Bridge is in Forge's extensions folder (${esc(f)}).</span><button type="button" class="btn-small fx-rm" data-fx="rmcopy" data-id="${esc(f)}"${busy ? ' disabled' : ''}>${busy === 'copy:' + f ? 'REMOVING...' : 'REMOVE'}</button></div>`));
                else ban.push(`<div class="fx-ban fx-ban-warn">Another copy of Resolver Bridge is in Forge's extensions folder (${esc(cp.join(', '))}). Delete it on the PC and restart Forge, so only one is loaded.</div>`);
            }
            if (sys.allowed && !sys.restartable) ban.push(`<div class="fx-ban">Forge wasn't started from webui.bat, so restart it on the PC.</div>`);
            if (sys.pending && sys.pending.length) ban.push(`<div class="fx-ban fx-ban-warn fx-pend"><span>Restart Forge Neo to finish: ${esc(sys.pending.join(', '))}</span>${sys.restartable ? `<button type="button" class="btn-small" data-fx="restart"${busy ? ' disabled' : ''}>RESTART</button>` : ''}</div>`);
        }
        $('fxBan').innerHTML = ban.join('');
        const nUpd = list.filter(x => x.upd && x.act).length;
        const all = $('fxAll');
        all.classList.toggle('hidden', nUpd < 2);
        all.textContent = busy === 'all' ? 'UPDATING...' : `UPDATE ALL (${nUpd})`;
        all.disabled = !!busy;
        if (!sys && why === 'loading') { box.innerHTML = '<div class="empty-note">Reading Forge...</div>'; }
        // No bridge (or one older than 1.4.0): how to install it.
        else if (!sys && why === 'absent') box.innerHTML = `<div class="fx-group">EXTENSIONS THE APP USES</div><div class="fx-row fx-install"><div class="fx-name">Resolver Bridge</div>
            <div class="fx-use fx-hint">Browser, restarts and updates</div><div class="fx-st fx-new">${oldVer ? `${esc(oldVer)} · TOO OLD` : 'NOT INSTALLED'}</div>
            <div class="fx-notes"><div class="fx-note">1. On the PC, stop Forge and move old copies of Resolver Bridge or Progress Bridge out of <b>extensions</b>.</div>
            <div class="fx-note">2. Extract the Bridge ZIP into <b>extensions</b> and restart Forge.</div>
            <div class="fx-note">3. On the PC, open <b>Resolver Bridge &gt; Pair a phone</b>. In Resolver, enable Advanced Control and go to <b>Config &gt; Connection &gt; Scan QR</b>.</div></div>
            <div class="row fx-btns"><button type="button" class="btn-small" data-fx="copyzip">COPY ZIP LINK</button><button type="button" class="btn-small" data-fx="github">SETUP GUIDE</button></div></div>`;
        else box.innerHTML = list.map(x => {
            const st = err[x.id] ? [err[x.id], 'fx-err'] : [x.status, x.cls];
            if (x.act) acts[x.id] = x.act[1];
            const isOpen = shown.has(x.id) && x.notes;
            const btns = (x.notes ? `<button type="button" class="btn-small fx-b-news" data-fx="news" data-id="${x.id}"${busy ? ' disabled' : ''}>${isOpen ? 'HIDE' : "WHAT'S NEW"}</button>` : '')
                + (x.act ? `<button type="button" class="btn-small fx-b-${x.act[0] === 'INSTALL' ? 'inst' : 'upd'}" data-fx="act" data-id="${x.id}"${busy ? ' disabled' : ''}>${busy === x.id ? (x.act[0] === 'INSTALL' ? 'INSTALLING...' : 'UPDATING...') : x.act[0]}</button>` : '');
            const back = x.back ? `<div class="row fx-btns"><button type="button" class="btn-small fx-b-news" data-fx="back" data-id="${x.id}"${busy ? ' disabled' : ''}>${busy === 'forge-back' ? 'GOING BACK...' : `BACK TO ${esc(x.back)}`}</button></div>` : '';
            const ctl = x.ctl ? `<div class="fx-ctl"><input type="checkbox" class="bojro-switch" data-fx="onoff" data-id="${x.id}" aria-label="On in Forge"${x.ctl.on ? ' checked' : ''}${busy ? ' disabled' : ''}>`
                + `<button type="button" class="btn-small fx-bin" data-fx="bin" data-id="${x.id}" aria-label="Uninstall"${busy ? ' disabled' : ''}>${BIN}</button></div>` : '';
            return `${x.group ? `<div class="fx-group">${x.group}</div>` : ''}<div class="fx-row${ctl ? ' fx-has-ctl' : ''}" data-row="${x.id}">${ctl}
                <div class="fx-name">${esc(x.name)}</div><div class="fx-use fx-hint">${esc(x.use)}</div>
                <div class="fx-st ${st[1]}">${esc(st[0])}</div>${btns ? `<div class="row fx-btns">${btns}</div>` : ''}${back}
                ${isOpen ? `<div class="fx-notes">${x.notes}</div>` : ''}</div>`;
        }).join('');
        const ck = $('fxCheck');
        ck.textContent = checking ? 'CHECKING...' : 'CHECK AGAIN';
        ck.disabled = checking || !!busy || !sys && why !== 'absent';
    }
    function onTap(e) {
        const b = e.target.closest('[data-fx]');
        if (!b || b.disabled) return;
        const w = b.dataset.fx, id = b.dataset.id;
        if (w === 'news') { shown.has(id) ? shown.delete(id) : shown.add(id); paint(); }
        else if (w === 'act' && acts[id]) acts[id]();
        else if (w === 'restart') restart(true);
        else if (w === 'copyzip') copyZipLink();
        else if (w === 'github' && window.openExternalLink) openExternalLink(BRIDGE_SETUP_URL);
        else if (w === 'back') goBack();
        else if (w === 'onoff' && extOf[id]) setOn(extOf[id], b.checked);
        else if (w === 'bin' && extOf[id]) uninstall(extOf[id]);
        else if (w === 'rmcopy') removeCopy(id);
    }

    // ---- updating: one, or all (extensions, then Forge), then the restart prompt ----
    async function run(id, fn) {
        busy = id; paint();
        let ok = true;
        try { await fn(); delete err[id]; }
        catch (e) { ok = false; err[id] = e.message; }
        if (!ok) { busy = ''; paint(); }  // done: still UPDATING... until the restart question (promptRestart)
        return ok;
    }
    const forgeUp = tag => () => call('system/forge', { tag });
    const extUp = e => () => call('system/extension', { key: e.key });
    async function one(id, fn) { if (await run(id, fn)) await promptRestart(); else { try { await load(false); } catch (e) {} paint(); } }
    const doForge = tag => one('forge', forgeUp(tag));
    const doExt = e => one(e.key, extUp(e));
    // BACK TO: the release Forge was on before its last update from here; then the restart question.
    async function goBack() {
        const prev = sys && sys.forge && sys.forge.previous;
        if (!prev || busy) return;
        if (!(await window.appConfirm('Takes effect after a restart.', { title: `Go back to ${prev}?`, okText: 'GO BACK' }))) return;
        busy = 'forge-back'; paint();
        try { await call('system/forge', { tag: prev, back: true }); delete err.forge; }
        catch (e) { err.forge = e.message; busy = ''; paint(); return; }
        await promptRestart();
    }
    const doInstall = e => one(e.key, () => call('system/install', { key: e.key }));
    // ---- on / off, uninstall, another copy of the bridge (bridge 1.5.7) ----
    const extOf = {};
    const BIN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>';
    // Resolver's own settings for each extension ("Also clear its settings in Resolver"); what shows it is left alone.
    const APP_KEYS = {
        adetailer: ['bojroAdChipNames', 'bojroAdChipW', 'bojroAdModelSets', 'bojroAdetailerControlNet', 'bojroCustomAdetailerLabels', 'bojroShowExtraAdetailerPasses', 'bojroAdHidden'],
        forgecouple: ['bojroCoupleState', 'bojroFcAllSliders'],
        tagcomplete: ['bojroTacExtraFile', 'bojroTacFiles', 'bojroTacOpts', 'bojroTacTagFile', 'bojroTacInstalled'] };
    function clearApp(key) {
        (APP_KEYS[key] || []).forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
        if (key === 'tagcomplete') { try { indexedDB.deleteDatabase('bojroTagComplete'); } catch (e) {} }
    }
    // A switch: Forge's list changes at once, the extension after a restart (turned back before then: nothing to do).
    const setOn = (e, on) => { const was = e.enabled; e.enabled = on; return one(e.key, () => call('system/enable', { key: e.key, on }).catch(x => { e.enabled = was; throw x; })); };
    async function uninstall(e) {
        if (busy) return;
        const perm = ForgeAuth.allowed('permanentDelete') && get('bojroCivDelPerm') === 'true';
        const yes = await window.appConfirm(`${perm ? "Deletes its folder for good. This can't be undone." : "Moves its folder to the PC's Recycle Bin."} Takes effect after a restart. Its settings in Forge stay, for if you install it again.`,
            { title: `Uninstall ${e.name}?`, okText: 'UNINSTALL', danger: true, checkbox: 'Also clear its settings in Resolver' });
        if (!yes) return;
        const wipe = typeof window.appConfirmChecked === 'function' && window.appConfirmChecked();
        await one(e.key, async () => { await call('system/uninstall', { key: e.key, permanent: perm }); if (wipe) clearApp(e.key); });
    }
    async function removeCopy(f) {
        if (busy) return;
        const perm = ForgeAuth.allowed('permanentDelete') && get('bojroCivDelPerm') === 'true';
        if (!(await window.appConfirm(`${perm ? `Deletes the folder ${f} for good. This can't be undone.` : `Moves the folder ${f} to the PC's Recycle Bin.`} Takes effect after a restart.`,
            { title: 'Remove the old copy?', okText: 'REMOVE', danger: true }))) return;
        busy = 'copy:' + f; paint();
        try { await call('system/uninstall', { copy: f, permanent: perm }); }
        catch (x) { busy = ''; toast(`Couldn't remove ${f}: ${x.message}`, true); try { await load(false); } catch (e) {} paint(); return; }
        await promptRestart();
    }
    async function updateAll() {
        if (busy || !sys) return;
        // Extensions, then Resolver Bridge, then Forge.
        const exts = (sys.extensions || []).concat(sys.bridge && sys.bridge.key ? [sys.bridge] : []).filter(e => e.installed && e.count > 0);
        const fn = sys.forge && sys.forge.newer && sys.forge.newer[0];
        const steps = exts.map(e => [e.key, extUp(e)]).concat(fn ? [['forge', forgeUp(fn.tag)]] : []);
        busy = 'all'; paint();
        const bad = [];
        for (const [id, f] of steps) {
            busy = 'all';
            try { await f(); delete err[id]; } catch (e) { err[id] = e.message; bad.push(id); }
        }
        if (bad.length) toast(`${bad.length} of ${steps.length} couldn't be updated. See the list.`, true);
        await promptRestart();
        paint();
    }

    // ---- the extension questions: INSTALL when the bridge can, else the question as it was ----
    async function askExt(key, text, opts) {
        // What the bridge said in the last minute is used as it is, so the question isn't held up.
        let s = Date.now() - loadedAt < 60000 ? sys : null;
        if (!s && Date.now() - missAt > 60000) { try { s = await load(false); } catch (e) {} }
        const e = s && (s.extensions || []).find(x => x.key === key);
        if (!e || e.installed || !s.allowed) return window.appConfirm(text, opts);
        const yes = await window.appConfirm(text.replace(/ installed on your Forge Neo server\.$/, ", which isn't on your Forge Neo server yet."), Object.assign({}, opts, { okText: 'INSTALL' }));
        if (!yes) return false;
        const HOLD_I = `Installing ${e.name}...`;
        if (typeof Toast !== 'undefined' && Toast) Toast.show({ text: HOLD_I, duration: 'hold' });
        try { await call('system/install', { key }); }
        catch (x) { if (typeof Toast !== 'undefined' && Toast) Toast.dismiss(HOLD_I); toast(`Couldn't install ${e.name}: ${x.message}`, true); return false; }
        if (typeof Toast !== 'undefined' && Toast) Toast.dismiss(HOLD_I);
        promptRestart();
        return true;
    }

    // ---- a delete refused as "in use" (civitai.js): RESTART FORGE when the bridge can ----
    async function inUse(msg) {
        let s = null;
        try { s = await call('system', null, 5000); } catch (e) {}
        if (!s || !s.allowed || !s.restartable) { toast(msg, true); return; }
        if (await window.appConfirm(msg, { title: "Couldn't delete it", okText: 'RESTART FORGE', cancelText: 'CLOSE' })) restart(true);
    }

    function init() {
        $('fxList')?.addEventListener('click', onTap);
        $('fxBan')?.addEventListener('click', onTap);
        watchCfg();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

    // Resolver Bridge can restart Forge (27, engine.js).
    const can = () => ForgeAuth.allowed('restart') && !!sys?.restartable;
    // Bridge features by version (1.6.0: styles upload, deleting originals).
    const has = v => ForgeAuth.ready() && atLeast(ver, v);
    window.ForgeSys = { probe, restart, can, has, call, extOff, show, close, check, updateAll, askExt, inUse, goBack, paintCfg, _reloadAt: () => { loadedAt = 0; }, _forget: () => { sys = null; probing = 0; present = false; offNow.clear(); paintCfg(); paintOff(); }, _setOff: keys => { offNow = new Set(keys); put(OFF_KEY, JSON.stringify(keys)); paintOff(); }, _setVer: v => { ver = v; },
        _state: () => ({ sys, busy, checking, err }), _timing: (w, p, m, wm) => { RESTART_WAIT = w; RESTART_POLL = p; RESTART_MAX = m; if (wm) WATCH_MS = wm; }, _reset: () => { probing = 0; checkedAt = 0; present = ForgeAuth.ready(); } };
})();
