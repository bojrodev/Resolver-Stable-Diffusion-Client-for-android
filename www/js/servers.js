// Profiles use the normal Config save path. Discovery never sends login details.
const Servers = (() => {
    const $ = id => document.getElementById(id);
    const profilesKey = 'bojroServerProfiles';
    const local = {baseIp:'cfgBaseIp',portWebUI:'cfgPortWebUI',portComfy:'cfgPortComfy',portLlm:'cfgPortLlm',portWake:'cfgPortWake'};
    const remote = {extComfy:'extUrlComfy',extForge:'extUrlForge',extWake:'extUrlWake',comfyAuth:'comfyAuth'};
    const paths = {forge:'/sdapi/v1/sd-models',comfy:'/prompt',lm:'/v1/models',ollama:'/api/tags'};
    let revision = 0;
    let lanSearch;
    function address(raw) {
        const host = String(raw || '').trim().replace(/^http:\/\//i,'').replace(/\/$/,'');
        if (!/^[a-z0-9.-]+$/i.test(host) || new URL('http://' + host).hostname !== host.toLowerCase())
            throw Error('Enter a local IP or hostname. Use the separate port field.');
        return host.toLowerCase();
    }
    function port(value) {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 65535) throw Error('Use a port from 1 to 65535.');
        return n;
    }
    function busy() {
        return !!(forgeRun || isQueueRunning || isSingleJobRunning || isUpscaleRunning || activeJobs.size || comfyActiveRun);
    }
    function apply(values, isRemote) {
        if (busy()) { window.appAlert('Wait for generation to finish before switching PCs.'); return false; }
        if (isRemote && (values.extForge !== connectionConfig.extForge || values.extWake !== connectionConfig.extWake)) {
            $('cfgCloudflareSwitch').checked = false;
            $('cfgCfClientId').value = $('cfgCfClientSecret').value = '';
            toggleCloudflareUI();
        }
        for (const [key,id] of Object.entries(isRemote ? remote : local)) {
            if (values[key] != null) $(id).value = values[key];
        }
        $('cfgModeSwitch').checked = isRemote;
        saveConfiguration();
        toggleConnectionModeUI();
        clear();
        return true;
    }
    async function probe(kind, base, configured = false) {
        const controller = new AbortController();
        const limit = configured && connectionConfig.isRemote ? 9000 : 4000;
        const timer = setTimeout(() => controller.abort(),limit);
        try {
            if (!base) throw Error('No address configured.');
            const url = base + paths[kind];
            const options = {redirect:'error',credentials:'omit',cache:'no-store',signal:controller.signal,
                connectTimeout:limit, readTimeout:limit, comfy:true, headers:{}};
            if (configured && connectionConfig.isRemote && kind === 'comfy') options.headers = ComfyRemote.headers(base);
            if (configured && kind === 'forge') {
                options.comfy = false;
                const header = window.ForgeAuth?.header();
                if (header) options.headers.Authorization = header;
            }
            const res = await performNativeRequest(url,options);
            if (res.status === 401 || res.status === 403) return 'login';
            if (!res.ok) return false;
            const data = await res.json();
            if (kind === 'comfy') return typeof data?.exec_info?.queue_remaining === 'number';
            if (kind === 'forge') return Array.isArray(data) && data.every(m => typeof m?.title === 'string');
            return Array.isArray(kind === 'lm' ? data?.data : data?.models);
        } catch { return false; }
        finally { clearTimeout(timer); }
    }

    function clear() {
        ++revision;
        $('foundHosts').replaceChildren();
        $('diagnosticReport').textContent = '';
        $('findPc').disabled = $('runDiagnostics').disabled = false;
    }
    function start(message) {
        clear();
        $('diagnosticReport').textContent = message;
        $('findPc').disabled = $('runDiagnostics').disabled = true;
        return revision;
    }
    function done(id, message) {
        if (revision !== id) return;
        $('diagnosticReport').textContent = message;
        $('findPc').disabled = $('runDiagnostics').disabled = false;
    }
    async function diagnose() {
        const id = start('Checking…');
        const checks = [['forge',buildWebUIUrl()],['comfy',buildComfyUrl()]];
        if (!connectionConfig.isRemote) checks.push([Number(connectionConfig.portLlm) === 11434 ? 'ollama' : 'lm',buildLlmUrl()]);
        const results = await Promise.all(checks.map(([kind,url]) => probe(kind,url,true)));
        const linked = (results[0] === true && isEngineConnected && HOST === checks[0][1]) ||
            (results[1] === true && comfyConnection?.ready && comfyConnection.baseUrl === checks[1][1]);
        done(id, linked ? 'Connected' : results.includes(true) ? 'Server found' :
            results.includes('login') ? 'Sign-in required' : 'No server found');
    }

    // Search only on request. Check the current and saved PCs even if they
    // don't advertise. Never replace the selected address until a tap.
    async function find() {
        if (connectionConfig.isRemote) return;
        const id = start('Finding PCs…');
        const found = new Map(), known = new Map();
        function offer(ip, values, wake) {
            if (revision !== id) return;
            let entry = found.get(ip);
            if (!entry) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn-small';
                button.textContent = ip;
                entry = {baseIp:ip};
                found.set(ip, entry);
                button.onclick = () => {
                    if (revision === id && apply(entry,false)) $('diagnosticReport').textContent = 'PC selected';
                };
                $('foundHosts').append(button);
                $('diagnosticReport').textContent = 'Select PC';
            }
            if (values) {
                const wakePort = entry.portWake;
                Object.assign(entry, values);
                if (wakePort) entry.portWake = wakePort;
            }
            if (wake) entry.portWake = wake;
        }
        for (const values of [connectionConfig,...profiles().filter(p=>!p.isRemote).map(p=>p.values)]) {
            try {
                const ip = address(values.baseIp);
                if (!known.has(ip)) known.set(ip, values);
            } catch { /* Empty or incomplete address. */ }
        }
        const lookup = async () => {
            try {
                // A config edit can reset the button while the native lookup is in flight.
                if (!lanSearch) lanSearch = window.Capacitor.Plugins.ResolverDevice.discoverLan()
                    .finally(() => { lanSearch = null; });
                const {hosts} = await lanSearch;
                if (revision !== id) return;
                const candidates = new Set();
                for (const host of hosts) {
                    if (host.type === 'forge' && host.port === 7860) {
                        if (!found.has(host.ip) || !known.has(host.ip)) offer(host.ip, {portWebUI:7860});
                    } else if (host.type?.includes('_resolver')) offer(host.ip, null, host.port);
                    else if (!known.has(host.ip) && (host.type?.includes('_smb') || host.type?.includes('_workstation') ||
                        [7860,8188].includes(host.port))) candidates.add(host.ip);
                }
                if (revision !== id) return;
                await Promise.all([...candidates].filter(ip=>!found.has(ip)).slice(0,6).map(ip=>check([ip,connectionConfig])));
            } catch { /* Web and older APKs still check known PCs. */ }
        };
        const check = async ([ip,values]) => {
            const ports = {baseIp:ip};
            for (const key of Object.keys(local)) if (key !== 'baseIp' && values[key]) ports[key] = values[key];
            const base = 'http://' + ip + ':';
            const checks = [['forge',ports.portWebUI || 7860],['comfy',ports.portComfy || 8188],
                [Number(ports.portLlm) === 11434 ? 'ollama' : 'lm',ports.portLlm || 1234]];
            await Promise.all(checks.map(async ([kind,p]) => {
                const result = await probe(kind,base+p);
                if (result === true) offer(ip, values === connectionConfig ? null : ports);
            }));
        };
        await Promise.all([lookup(), ...Array.from(known,check)]);
        done(id,found.size ? 'Select PC' : 'No PC found. Check Wi-Fi or enter the IP.');
    }

    function profiles() {
        try {
            const list = JSON.parse(localStorage.getItem(profilesKey));
            if (Array.isArray(list)) return list.filter(p => typeof p?.name === 'string' && p.values);
        } catch {}
        return [];
    }
    function write(list) {
        localStorage.setItem(profilesKey,JSON.stringify(list));
        draw();
    }
    async function save() {
        const name = $('profileName').value.trim();
        if (!name) return window.appAlert('Enter a profile name.');
        const isRemote = !!connectionConfig.isRemote, values = {};
        for (const [field, id] of Object.entries(isRemote ? remote : local)) values[field] = $(id).value.trim();
        try {
            if (isRemote) {
                if (!values.extComfy && !values.extForge && !values.extWake) throw Error('Enter an HTTPS address.');
                for (const k of ['extComfy','extForge','extWake']) if (values[k]) {
                    const u = new URL(values[k]);
                    if (u.protocol !== 'https:' || u.search || u.hash || u.username || u.password) throw Error('Use HTTPS URLs without login, query or fragment.');
                }
            } else {
                values.baseIp = address(values.baseIp);
                for (const key of Object.keys(values)) if (key !== 'baseIp') port(values[key]);
            }
        } catch (e) { return window.appAlert(e.message); }
        const list = profiles(), index = list.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
        if (index >= 0 && !await window.appConfirm('Replace ' + name + '?')) return;
        list[index < 0 ? list.length : index] = {name,isRemote,values};
        write(list);
        $('profileName').value = '';
    }
    function draw() {
        const container = $('profileList');
        container.replaceChildren();
        for (const p of profiles()) {
            const row = document.createElement('div'), use = document.createElement('button'), remove = document.createElement('button');
            row.className = 'r36-actions';
            use.className = remove.className = 'btn-small';
            use.textContent = p.name + ' · ' + (p.isRemote ? 'Remote' : p.values.baseIp);
            use.onclick = () => {
                if (apply(p.values,!!p.isRemote) === true) $('diagnosticReport').textContent = 'Profile selected';
            };
            remove.textContent = 'Delete';
            remove.onclick = async () => {
                if (await window.appConfirm('Delete ' + p.name + '?')) write(profiles().filter(item => item.name !== p.name));
            };
            row.append(use,remove);
            container.append(row);
        }
    }
    draw();
    return {find,save,diagnose,clear};
})();
