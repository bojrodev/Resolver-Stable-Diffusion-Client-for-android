// Only a static mount point goes through Gradio. Codes stay in the requesting tab.
(() => {
    let panel, timer;
    function mount() {
        const root = (window.gradioApp?.() || document).querySelector('#resolver-desktop');
        if (!root || root === panel) return;
        clearInterval(timer);
        panel = root;
        if (window.top !== window || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
            root.textContent = 'Open Forge directly at 127.0.0.1 on the PC to pair a phone or manage permissions.';
            return;
        }
        root.innerHTML = `
          <header><div><h2>Resolver Bridge <small id="rb-version"></small></h2>
          <div>Original Resolver Bridge by <strong>Bungles</strong></div>
          <span id="rb-health" role="status">Connecting…</span></div>
          <button id="rb-check">Test connection</button></header>
          <div id="rb-error" role="alert" hidden></div>
          <main hidden>
            <section>
              <h3>Phone pairing</h3>
              <div id="rb-devices"></div>
              <label for="rb-address">PC address on your network</label>
              <select id="rb-address"></select>
              <p id="rb-lan"></p>
              <div id="rb-pair" hidden>
                <canvas aria-label="Scan with Resolver on Android"></canvas>
                <strong id="rb-code"></strong><div id="rb-countdown"></div>
                <p>In Resolver, open Config → Connection. Tap Scan QR or enter the code.</p>
              </div>
              <div class="rb-actions"><button class="rb-primary" id="rb-issue">Pair a phone</button>
              <button id="rb-dismiss" hidden>Cancel code</button></div>
              <p id="rb-replace"></p>
            </section>
            <section>
              <h3>Phone permissions</h3>
              <label><input type="checkbox" id="rb-system">Manage extensions, update and restart Forge</label>
              <p>Extensions can run code on this PC. Only allow a trusted phone.</p>
              <label><input type="checkbox" id="rb-public">Also allow system actions over share or ngrok links</label>
              <label><input type="checkbox" id="rb-permanent">Allow permanent model and extension deletion</label>
              <div class="rb-actions"><button id="rb-save" disabled>Save permissions</button><span id="rb-saved" role="status"></span></div>
            </section>
            <section><h3>Downloads</h3><div id="rb-jobs"></div></section>
            <section><h3>Model scans</h3><div id="rb-scans"></div></section>
          </main>`;
        const el = id => root.querySelector('#rb-' + id);
        const keys = ['system', 'public', 'permanent'];
        let dirty = false, busy = false, generation, expiry = 0, previous = '', lastCheck = 0, tested = '';
        const text = (id, value) => { if (el(id).textContent !== value) el(id).textContent = value; };
        const show = (id, value) => { el(id).hidden = !value; };
        const time = ts => new Date(ts * 1000).toLocaleString();
        function clearCode() {
            show('pair', false);
            text('code', '');
            root.querySelector('canvas').width = 0;
            expiry = 0;
        }
        function countdown() {
            const left = Math.ceil((expiry - Date.now()) / 1000);
            if (left <= 0) { clearCode(); show('dismiss', false); return; }
            text('countdown', 'Expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'));
        }
        function draw(code, grid) {
            const canvas = root.querySelector('canvas'), n = grid.length;
            canvas.width = canvas.height = (n + 8) * 8;
            const pen = canvas.getContext('2d');
            pen.fillStyle = 'white';
            pen.fillRect(0, 0, canvas.width, canvas.height);
            pen.fillStyle = 'black';
            grid.forEach((row, y) => [...row].forEach((bit, x) => {
                if (bit === '1') pen.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
            }));
            text('code', code);
            show('pair', true);
        }
        function row(target, title, note) {
            const item = document.createElement('div');
            item.className = 'rb-item';
            const label = document.createElement('span'), status = document.createElement('span');
            label.textContent = title;
            status.textContent = note;
            item.append(label, status);
            target.append(item);
            return item;
        }
        function render(data) {
            root.querySelector('main').hidden = false;
            text('version', 'v' + data.version);
            text('health', 'Bridge online · Forge API ' + (data.api ? 'ready' : 'disabled') + tested);
            // Each paired phone, newest last, with its own Disconnect.
            const devices = data.devices || (data.device ? [data.device] : []), list = el('devices');
            list.replaceChildren();
            if (!devices.length) list.textContent = 'No phone paired';
            for (const d of devices) {
                // The name, when it was last seen under it, Disconnect on the right.
                const item = document.createElement('div'), label = document.createElement('span'), when = document.createElement('small');
                item.className = 'rb-item';
                label.textContent = d.name;
                when.className = 'rb-when';
                when.textContent = d.lastSeen ? 'Last connected ' + time(d.lastSeen)
                    : d.pairedAt ? 'Paired ' + time(d.pairedAt) : 'Waiting for the phone to reconnect';
                label.append(when);
                item.append(label);
                list.append(item);
                if (!d.id) continue;
                const off = document.createElement('button');
                off.textContent = 'Disconnect';
                off.onclick = () => { if (confirm('Disconnect ' + d.name + '? It will need pairing again.')) request('revoke', {id: d.id}); };
                item.append(off);
            }
            const address = el('address');
            if (previous !== JSON.stringify(data.addresses)) {
                previous = JSON.stringify(data.addresses);
                const selected = address.value;
                address.replaceChildren(...data.addresses.map(a => new Option(a, a)));
                address.add(new Option('Use address configured on phone', ''));
                if (data.addresses.includes(selected)) address.value = selected;
                clearCode();
            }
            text('lan', !data.listen ? 'Forge is running without --listen. Check that your phone can reach it.' :
                'Choose the address reachable from your phone. Use a trusted network.');
            if (!data.remaining || generation !== data.generation) clearCode();
            generation = data.generation;
            if (data.code) draw(data.code, data.qr);
            expiry = data.remaining ? Date.now() + data.remaining * 1000 : 0;
            if (expiry) countdown();
            show('dismiss', !!data.remaining);
            text('issue', data.remaining ? 'Generate new code' : devices.length ? 'Pair another phone' : 'Pair a phone');
            text('replace', !devices.length ? '' : 'Up to ' + (data.maxDevices || 5) + ' phones; pairing one more disconnects the oldest. '
                + 'Pairing the same Resolver 3.8 installation again replaces its old pairing.');
            if (!dirty) keys.forEach(k => { el(k).checked = data.permissions[k]; });
            const scans = el('scans'), jobs = el('jobs');
            scans.replaceChildren();
            jobs.replaceChildren();
            if (!Object.keys(data.scans).length) scans.textContent = 'Open On the PC in Resolver to scan your models.';
            for (const [kind, scan] of Object.entries(data.scans)) {
                row(scans, kind === 'lora' ? 'LoRA' : kind.replace('_', ' '), scan.state === 'done'
                    ? scan.count + ' files · ' + scan.seconds + ' s' : scan.state === 'reading' ? 'Reading…' : 'Failed · check Forge console');
            }
            if (!data.downloads.length) jobs.textContent = 'No active downloads.';
            for (const job of data.downloads) {
                const percent = job.total > 0 ? ' · ' + Math.floor(100 * job.bytes / job.total) + '%' : '';
                const item = row(jobs, job.name || job.kind, job.state + percent);
                if (job.state === 'failed') continue;
                const stop = document.createElement('button');
                stop.textContent = 'Cancel';
                stop.onclick = () => { if (confirm('Cancel this download and discard partial files?')) request('cancel', {id: job.id}); };
                item.append(stop);
            }
        }
        async function request(action, extra = {}, test = false) {
            if (busy) {
                if (action !== 'status' || test) {
                    text('error', 'Another request is still running. Please try again.');
                    show('error', true);
                }
                return;
            }
            busy = true;
            lastCheck = Date.now();
            const ctrl = new AbortController(), timeout = setTimeout(() => ctrl.abort(), 8000);
            try {
                const response = await fetch('/resolver-bridge/desktop', {
                    // Its own referrer policy, so the browser sends the real Origin even when Forge's page says no-referrer.
                    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'same-origin',
                    headers: {'Content-Type': 'application/json', 'X-Resolver-Desktop': '1'},
                    body: JSON.stringify({action, ...extra}), signal: ctrl.signal
                });
                if (!response.ok) throw new Error(response.status === 403 ? 'Open Forge directly at 127.0.0.1 on this PC.'
                    : response.status === 401 ? 'Sign in with the Forge API login.' : 'Bridge request failed (' + response.status + ').');
                const data = await response.json();
                if (action === 'permissions') {
                    dirty = false;
                    el('save').disabled = true;
                    text('saved', 'Saved. Resolver picks this up the next time it checks Forge.');
                }
                if (test) tested = ' · Local test ' + (Date.now() - lastCheck) + ' ms at ' + new Date().toLocaleTimeString();
                show('error', false);
                render(data);
            } catch (err) {
                clearCode();
                text('health', 'Could not confirm bridge status');
                text('error', err.message + ' Check that Forge is running and try again.');
                show('error', true);
            } finally {
                clearTimeout(timeout);
                busy = false;
            }
        }
        el('check').onclick = () => request('status', {}, true);
        el('address').onchange = () => { if (expiry) { clearCode(); request('dismiss'); } };
        el('issue').onclick = () => request('issue', {address: el('address').value});
        el('dismiss').onclick = () => request('dismiss');
        keys.forEach(k => { el(k).onchange = () => { dirty = true; el('save').disabled = false; text('saved', ''); }; });
        el('save').onclick = () => request('permissions', {permissions: Object.fromEntries(keys.map(k => [k, el(k).checked]))});
        function tick() {
            if (!root.isConnected || document.hidden || !root.getClientRects().length) return;
            if (expiry) countdown();
            if (Date.now() - lastCheck >= 3000) request('status');
        }
        timer = setInterval(tick, 500);
        tick();
    }
    if (window.onUiLoaded && window.onUiTabChange) {
        onUiLoaded(mount);
        onUiTabChange(mount);
    } else {
        const wait = setInterval(() => { mount(); if (panel) clearInterval(wait); }, 500);
    }
})();
