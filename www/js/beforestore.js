// Keep before images (Config > History & Results): each History image's copy before ADetailer, or the image an Upscale,
// img2img or Inpaint result came from (IndexedDB 'bojroBefore'), for holding in the viewer after a restart. Saved as the
// result arrives (JPEG, else WEBP, at Forge's quality). None to be had: an empty entry, so the viewer never fetches by
// seed. Deleted with its image; not in backups.
(function () {
    const DB = 'bojroBefore', STORE = 'items', SWITCH = 'bojroKeepBefore';
    let bdb = null;
    function open() {
        if (bdb) return Promise.resolve(bdb);
        return new Promise(resolve => {
            try {
                const req = indexedDB.open(DB, 1);
                req.onupgradeneeded = () => { const s = req.result.createObjectStore(STORE, { keyPath: 'id' }); s.createIndex('key', 'key'); };
                req.onsuccess = () => { bdb = req.result; resolve(bdb); };
                req.onerror = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    }
    const asPromise = req => new Promise(resolve => { req.onsuccess = () => resolve(req.result); req.onerror = () => resolve(null); });
    const on = () => { try { return !!window.ViewerCompare?.enabled() && localStorage.getItem(SWITCH) === 'true'; } catch (e) { return false; } };

    // A data URL or blob as the set format (JPEG stays JPEG; PNG and WEBP as WEBP), at Forge's JPEG quality.
    async function convert(src) {
        const blob = src instanceof Blob ? src : await (await fetch(src)).blob();
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height;
        c.getContext('2d').drawImage(bmp, 0, 0);
        if (bmp.close) bmp.close();
        const f = window.ImageFormat && ImageFormat.get ? ImageFormat.get() : null;
        const mime = f === 'jpg' || f === 'jpeg' ? 'image/jpeg' : 'image/webp';
        const q = window.ImageFormat && ImageFormat.quality && ImageFormat.quality();
        // 99 at most: at 100 Chrome writes WEBP lossless (several times bigger than Forge's own image).
        const out = c.toDataURL(mime, Number.isFinite(q) && q > 0 ? Math.min(0.99, q / 100) : 0.9);
        c.width = c.height = 0;
        return out;
    }
    async function put(id, key, kind, data) {
        const d = await open();
        if (!d || id == null) return;
        const size = data ? Math.round((data.length - data.indexOf(',') - 1) * 3 / 4) : 0;
        await asPromise(d.transaction([STORE], 'readwrite').objectStore(STORE).put({ id, key, kind, data: data || null, size }));
    }
    // A result being saved to History (saved: its History id, from saveImageToDBInBackground()). source: the image it
    // was made from (Upscale, img2img, Inpaint); else its copy before ADetailer when it was made with ADetailer.
    // One at a time (a batch's full-size images aren't all decoded at once).
    let chain = Promise.resolve();
    function keep(saved, result, source) {
        if (!on() || !result || typeof imageDataKey !== 'function') return Promise.resolve();
        chain = chain.then(() => keepOne(saved, result, source)).catch(() => {});
        return chain;
    }
    async function keepOne(saved, result, source) {
        const key = imageDataKey(result);
        let kind = 'orig', data = null;
        try {
            if (source) data = await convert(source);
            else {
                kind = 'ad';
                const blob = await (await fetch(result)).blob();
                const meta = (typeof readPngMetadata === 'function' && await readPngMetadata(blob)) || '';
                const seed = (meta.match(/Seed:\s*(\d+)/) || [])[1];
                if (!on() || !window.ForgeAuth?.ready() || !seed || !/ADetailer model:/.test(meta)) return;
                // Not part of a running job's data (datausage.js).
                const r = await fetch(`${typeof HOST !== 'undefined' ? HOST : ''}/resolver-bridge/ad-before?seed=${seed}`, { headers: typeof getHeaders === 'function' ? getHeaders() : {}, noUsage: true });
                if (r.ok) data = await convert(await r.blob());
            }
        } catch (e) { data = null; }
        const id = await saved;
        if (id == null || !on()) return;
        await put(id, key, kind, data);
    }
    // The kept copy of a History image, by its image (imageDataKey): { kind: 'ad' | 'orig', data } (data null: none
    // could be had), or null when it has no entry (made before this, or while off).
    async function byKey(key) {
        if (!key) return null;
        const d = await open();
        if (!d) return null;
        return (await asPromise(d.transaction([STORE], 'readonly').objectStore(STORE).index('key').get(key))) || null;
    }
    // Entries whose History image is gone.
    async function drop(ids) {
        const d = await open();
        if (!d || !ids || !ids.length) return;
        const s = d.transaction([STORE], 'readwrite').objectStore(STORE);
        ids.forEach(id => s.delete(id));
    }
    async function sweep() {
        const d = await open();
        if (!d || typeof db === 'undefined' || !db) return;
        const [main, mine] = await Promise.all([asPromise(db.transaction(['images'], 'readonly').objectStore('images').getAllKeys()), asPromise(d.transaction([STORE], 'readonly').objectStore(STORE).getAllKeys())]);
        if (!main || !mine) return;
        const there = new Set(main);
        await drop(mine.filter(id => !there.has(id)));
    }
    // Copies kept and their size, after dropping those of deleted images.
    async function usage() {
        await sweep();
        const d = await open();
        if (!d) return { n: 0, bytes: 0 };
        return new Promise(resolve => {
            let n = 0, bytes = 0;
            const req = d.transaction([STORE], 'readonly').objectStore(STORE).openCursor();
            req.onsuccess = () => { const c = req.result; if (!c) return resolve({ n, bytes }); if (c.value.data) { n++; bytes += c.value.size || 0; } c.continue(); };
            req.onerror = () => resolve({ n, bytes });
        });
    }
    async function clear() { const d = await open(); if (d) await asPromise(d.transaction([STORE], 'readwrite').objectStore(STORE).clear()); }

    // ---- Config > History & Results ----
    const mb = b => b >= 1024 * 1024 * 1024 ? `${(b / 1024 / 1024 / 1024).toFixed(1)} GB` : `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    const count = n => `${n.toLocaleString('en-US')} image${n === 1 ? '' : 's'}`;
    async function paint() {
        const sw = document.getElementById('cfgKeepBeforeSwitch'), el = document.getElementById('cfgKeepBeforeUse'), btn = document.getElementById('cfgKeepBeforeClear');
        if (sw) { sw.checked = on(); sw.disabled = !window.ViewerCompare?.enabled(); }
        if (!el) return;
        const u = await usage();
        el.textContent = `${count(u.n)} · ${mb(u.bytes)}`;
        if (btn) btn.disabled = !u.n && !u.bytes;
    }
    function setOn(box) { try { localStorage.setItem(SWITCH, box.checked ? 'true' : 'false'); } catch (e) {} paint(); }
    async function clearAll() {
        await clear();
        // Shown ones the viewer has already read go too.
        if (window.ViewerCompare && ViewerCompare.forgetKept) ViewerCompare.forgetKept();
        paint();
    }
    setTimeout(() => { sweep(); }, 8000);
    window.BeforeStore = { on, keep, byKey, drop, sweep, usage, clear, clearAll, paint, setOn };
})();
