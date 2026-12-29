// Forge's --api-auth (Config > Connection > Forge API username / password): sent as HTTP Basic with every request to
// Forge (and Resolver Bridge, whose routes follow the same setting), never to other hosts. Kept on this device only;
// in backups only with Keys and Logins ticked (backup.js). network.js adds the header in its fetch; pictures the bridge
// serves (ON THE PC previews) can't carry it in an <img src>, so with a login set they're fetched here and shown as blobs.
(function () {
    const USER = 'bojroApiUser', PASS = 'bojroApiPass';
    const $ = id => document.getElementById(id);
    const get = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
    const put = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {} };
    const user = () => get(USER), pass = () => get(PASS);
    const TOKEN = 'bojroBridgeToken', ORIGIN = 'bojroBridgeHost', LOGIN = 'bojroApiHost';
    const host = () => typeof HOST === 'string' ? HOST.replace(/\/+$/, '') : '';
    const token = () => host() && host() === get(ORIGIN) ? get(TOKEN) : '';
    let info = null, pairedHost = '';
    function ready() { return !!token() && pairedHost === host() && info?.tokenRequired === true && info.authOk === true; }
    function allowed(key) { return ready() && info.capabilities?.[key] === true; }
    function header() {
        if (!host() || get(LOGIN) !== host()) return '';
        const u = user(), p = pass();
        if (!u && !p) return '';
        try { return 'Basic ' + btoa(unescape(encodeURIComponent(`${u}:${p}`))); } catch (e) { return ''; }
    }
    // Match both the origin and the configured base path (including reverse proxies).
    function relative(url, base = host()) {
        try {
            const root = new URL(base), u = new URL(url);
            if (!/^https?:$/.test(root.protocol) || root.origin !== u.origin || u.username || u.password) return null;
            const path = root.pathname.replace(/\/+$/, '');
            if (u.pathname !== path && !u.pathname.startsWith(path + '/')) return null;
            return u.pathname.slice(path.length);
        } catch { return null; }
    }
    const isForge = url => relative(url) !== null;
    const isBridge = url => relative(url)?.startsWith('/resolver-bridge/');
    function addTo(url, init) {
        if (!isForge(url)) return init;
        const auth = header(), secret = isBridge(url) && token();
        if (!auth && !isBridge(url)) return init;
        const source = init?.headers || {};
        const headers = source instanceof Headers || Array.isArray(source)
            ? Object.fromEntries(new Headers(source)) : { ...source };
        if (auth && !Object.keys(headers).some(k => k.toLowerCase() === 'authorization')) headers.Authorization = auth;
        if (secret) headers['X-Resolver-Token'] = secret;
        return { ...init, headers, redirect: 'error', cache: 'no-store' };
    }
    function clearImages() {
        blobs.forEach(b => URL.revokeObjectURL(b));
        blobs.clear();
        pkey = null;
    }
    // Preview key (our Resolver Bridge 1.8): previews as plain <img src> links (preview route only, ten minutes), so they
    // load and cache like any picture. Fetched pictures (blobs) when there's none: remote tunnels (Cloudflare/ngrok need
    // request headers WebView <img> drops), the dev's bridge, or a failed ask.
    let pkey = null, pkeyAsk = null;
    const keyLeft = () => pkey && pkey.host === host() ? pkey.until - Date.now() : 0;
    const needsBlobPreview = () => typeof connectionConfig !== 'undefined' && !!connectionConfig.isRemote;
    async function askPreviewKey() {
        if (pkeyAsk || !ready() || !/\./.test(get('bojroBridgeVer'))) return;
        const target = host(), secret = token();
        pkeyAsk = (async () => {
            try {
                const r = await fetch(target + '/resolver-bridge/preview-key', addTo(target + '/resolver-bridge/preview-key', { signal: AbortSignal.timeout(8000) }));
                const d = r.ok ? await r.json() : null;
                if (d && typeof d.key === 'string' && /^[\w.]+$/.test(d.key) && host() === target && token() === secret) {
                    const ttlMs = Number(d.ttl) > 0
                        ? Number(d.ttl) * 1000
                        : Math.max(0, Math.min(600000, (Number(d.expires) || 0) * 1000 - Date.now()));
                    pkey = { key: d.key, until: Date.now() + ttlMs, host: target };
                }
            } catch (e) {}
        })();
        try { await pkeyAsk; } finally { pkeyAsk = null; }
    }
    // Asked again two minutes before it runs out, while paired.
    setInterval(() => { if (ready() && keyLeft() < 120000) askPreviewKey(); }, 30000);
    const isPreview = url => relative(String(url).replace(/&amp;/g, '&')) === '/resolver-bridge/preview';
    function status(message) {
        for (const el of document.querySelectorAll('.bridge-status')) el.textContent = message;
    }
    function update(next) {
        info = next;
        pairedHost = host();
        const active = ready();
        if (!active) { clearImages(); window.CivitaiTab?.clearPc(); }
        else if (keyLeft() < 120000) askPreviewKey();
        document.querySelectorAll('.bridge-entry').forEach(el => el.classList.toggle('hidden', active));
        $('bridgeForget')?.classList.toggle('hidden', !token());
        $('civPair')?.classList.toggle('hidden', active);
        const perm = $('cfgCivDelPermSwitch');
        if (perm) {
            perm.disabled = !allowed('permanentDelete');
            perm.checked = !perm.disabled && get('bojroCivDelPerm') === 'true';
        }
        status(active ? 'Paired with ' + host() : next?.tokenRequired
            ? next.pairingActive ? 'Scan the QR or enter the code from the PC.' : 'In Forge on the PC, open Resolver Bridge and choose Pair a phone.'
            : 'Browse without pairing. Install Resolver Bridge on the PC for downloads and file management.');
    }
    // What the PC allows, as the bridge says in each Forge & Extensions read (our 1.8): no reconnect needed after
    // ticking something in the Resolver Bridge tab.
    function setCaps(caps) {
        if (!ready() || !caps || typeof caps !== 'object') return;
        const now = info.capabilities || {};
        if (['system', 'restart', 'permanentDelete'].every(k => (now[k] === true) === (caps[k] === true))) return;
        update({ ...info, capabilities: { ...now, ...caps } });
    }
    function forget() {
        put(TOKEN, ''); put(ORIGIN, '');
        update(null);
        window.ForgeSys?.probe(true);
    }
    // Accept only our offline QR format. A scan cannot override a configured server.
    function parseQr(value) {
        const match = /^resolver:pair:1:(?:(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4}))?:([A-HJ-NP-Z2-9]{8})$/.exec(value || '');
        if (!match) return null;
        const [, ip, port, code] = match;
        if (!ip) return { code };
        const octets = ip.split('.').map(Number);
        const [a, b] = octets;
        if (octets.some(n => n > 255) || ip !== octets.join('.') || Number(port) > 65535 ||
            !(a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31))) return null;
        return { ip, port, code, target: 'http://' + ip + ':' + port };
    }
    const scanner = () => window.Capacitor?.Plugins?.ResolverDevice;
    async function scan(button) {
        const previous = host();
        button.disabled = true;
        try {
            const result = await scanner().scanBridge();
            if (!result.value && !result.invalid) return status('Scan cancelled. You can also enter the code.');
            const qr = parseQr(result.value);
            if (!qr) return status('Scan the QR code in the Resolver Bridge tab on your PC.');
            if (host() !== previous) return status('Forge address changed. Scan again.');
            if (qr.target && previous && previous !== qr.target)
                return status('This code is for ' + qr.target + '. Check your Forge address or choose “Use address configured on phone” on the PC.');
            if (!previous && !qr.target) return status('Set the Forge address first.');
            if (!previous && !confirm('Use ' + qr.target + ' as your local PC? This also sets the address for other local services.')) return;
            const row = button.parentElement;
            row.querySelector('input').value = qr.code;
            await pair(button, !previous ? qr : null);
        } catch (e) { status('Scanner unavailable. Allow camera access or enter the code manually.'); }
        finally { button.disabled = false; }
    }
    async function pair(button, first = null) {
        const input = button.parentElement.querySelector('input');
        const code = input.value.toUpperCase().replace(/[\s-]/g, '');
        const before = host(), target = first?.target || before;
        if (!target || (!first && !isForge(target))) return status('Connect to Forge first.');
        if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return status('Enter the eight characters shown on the PC.');
        button.disabled = true;
        try {
            let identity;
            try { identity = await scanner()?.pairingDevice(); } catch {}
            const device = identity?.name || 'Android phone';
            if (host() !== before) return status('Forge address changed. Try again.');
            const send = first ? window.originalFetch : window.fetch;
            const response = await send.call(window, target + '/resolver-bridge/pair', {
                method: 'POST', headers: { ...getHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ code, device, installId: identity?.installId }), redirect: 'error', credentials: 'omit',
                signal: AbortSignal.timeout(10000)
            });
            if (!response.ok) throw new Error(response.status === 401 ? 'Check the code and Forge API login, or request a new code on the PC.' : 'Check that Resolver Bridge is installed and running.');
            const data = await response.json();
            if (host() !== before || !/^[\w-]{43}$/.test(data.token)) throw new Error('Pairing failed. Check the PC address.');
            if (first) {
                Object.assign(connectionConfig, { baseIp: first.ip, portWebUI: first.port, isRemote: false, isConfigured: true });
                $('cfgBaseIp').value = first.ip;
                $('cfgPortWebUI').value = first.port;
                $('cfgModeSwitch').checked = false;
                toggleConnectionModeUI();
                saveConnectionConfig();
                put('bojroHostIp', target);
                paint();
            }
            put(TOKEN, data.token); put(ORIGIN, target);
            if (token() !== data.token) throw new Error('Unable to save pairing on this device.');
            document.querySelectorAll('.bridge-entry input').forEach(el => { el.value = ''; });
            clearImages();
            await ForgeSys.probe(true);
            if (ready()) CivitaiTab.afterConnect();
        } catch (e) { status(e.message || 'Could not pair with Forge.'); }
        finally { button.disabled = false; }
    }

    // ---- Config > Connection ----
    function save() {
        put(LOGIN, host());
        clearImages();
        put(USER, ($('cfgApiUser')?.value || '').trim());
        put(PASS, $('cfgApiPass')?.value || '');
    }
    function show() {
        const i = $('cfgApiPass'), b = $('cfgApiPassShow');
        if (!i) return;
        i.type = i.type === 'password' ? 'text' : 'password';
        if (b) b.textContent = i.type === 'password' ? 'SHOW' : 'HIDE';
    }
    function paint() {
        const u = $('cfgApiUser'), p = $('cfgApiPass');
        if (u && document.activeElement !== u) u.value = get(LOGIN) === host() ? user() : '';
        if (p && document.activeElement !== p) p.value = get(LOGIN) === host() ? pass() : '';
    }

    // ---- pictures from Forge with a login: <img data-auth-src>, fetched when near the screen ----
    const blobs = new Map(), MAX = 300;
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { io.unobserve(e.target); load(e.target); } }), { rootMargin: '300px' }) : null;
    async function load(img) {
        const url = img.dataset.authSrc;
        if (!url) return;
        try {
            let b = blobs.get(url);
            if (!b) {
                const secret = token();
                const blob = await fetchImageBlob(url, { headers: getHeaders() });
                if (!isForge(url) || secret !== token()) return;
                b = URL.createObjectURL(blob);
                blobs.set(url, b);
                if (blobs.size > MAX) { const [k, v] = blobs.entries().next().value; blobs.delete(k); URL.revokeObjectURL(v); }
            }
            blobs.delete(url); blobs.set(url, b);
            img.src = b;
        } catch (e) { img.dispatchEvent(new Event('error')); }
    }
    function watch(root) {
        (root.matches && root.matches('img[data-auth-src]') ? [root] : []).concat([...(root.querySelectorAll ? root.querySelectorAll('img[data-auth-src]') : [])])
            .forEach(img => { if (img.dataset.authOn) return; img.dataset.authOn = '1'; if (io) io.observe(img); else load(img); });
    }
    // The src attribute for a picture Forge serves: plain without a login.
    const imgSrc = url => {
        if (!needsBlobPreview() && isBridge(url) && isPreview(url) && keyLeft() > 30000) return `src="${url}${url.includes('?') ? '&amp;' : '?'}k=${pkey.key}"`;
        return header() || isBridge(url) ? `data-auth-src="${url}"` : `src="${url}"`;
    };
    function start() {
        paint(); update(null);
        if (typeof MutationObserver === 'function') new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1) watch(n); }))).observe(document.body, { childList: true, subtree: true });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

    window.ForgeAuth = { header, isForge, relative, addTo, save, show, paint, imgSrc, pair, scan, forget, update, setCaps, ready, allowed, previewKey: askPreviewKey, keys: { USER, PASS } };
})();
