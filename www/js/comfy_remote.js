// Keep ComfyUI separate from Forge, even when both sit under the same proxy.
const ComfyRemote = (() => {
    const byId = id => document.getElementById(id);
    const loginKey = 'bojroComfyLogin';
    const methods = { none: '', cloudflare: 'Client secret', basic: 'Password', key: 'API key', bearer: 'Bearer token' };
    let revision = 0;

    // getRandomValues also works in WebViews without secure-context randomUUID.
    function newId() {
        return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    }

    function normalize(value) {
        const text = String(value || '').trim();
        if (!text || /[?#\\\s]/.test(text)) return '';
        try {
            const u = new URL(text.includes('://') ? text : 'https://' + text);
            if (u.protocol !== 'https:' || u.username || u.password) return '';
            return u.origin + u.pathname.replace(/\/+$/, '');
        } catch { return ''; }
    }

    function fields(method) {
        byId('comfyLogin').classList.toggle('hidden', !['basic', 'cloudflare'].includes(method));
        byId('comfyCredential').classList.toggle('hidden', method === 'none');
        byId('comfyLoginLabel').textContent = method === 'cloudflare' ? 'Client ID' : 'Username';
        byId('comfySecretLabel').textContent = methods[method];
    }

    function login(url, method) {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(loginKey)); } catch {}
        return url && saved?.url === url && saved.method === method ? saved : {};
    }

    function load(config) {
        const url = normalize(config.extComfy);
        const method = Object.prototype.hasOwnProperty.call(methods, config.comfyAuth) ? config.comfyAuth : 'none';
        byId('extUrlComfy').value = url;
        byId('comfyAuth').value = method;
        const saved = login(url, method);
        byId('comfyUser').value = saved.user || '';
        byId('comfySecret').value = saved.secret || '';
        fields(method);
    }

    function save(config) {
        const url = normalize(byId('extUrlComfy').value);
        const method = byId('comfyAuth').value;
        if (url !== (config.extComfy || '') || method !== (config.comfyAuth || 'none')) {
            byId('comfyUser').value = byId('comfySecret').value = '';
            byId('comfyTestResult').textContent = '';
            fields(method);
        }
        config.extComfy = url;
        config.comfyAuth = method;
        const user = byId('comfyUser').value.trim();
        const secret = byId('comfySecret').value;
        const value = url && method !== 'none' && (user || secret) ? JSON.stringify({ url, method, user, secret }) : null;
        if (value !== localStorage.getItem(loginKey)) {
            if (value) localStorage.setItem(loginKey, value);
            else localStorage.removeItem(loginKey);
            revision++;
            byId('comfyTestResult').textContent = '';
        }
        if (!url) byId('comfyTestResult').textContent = byId('extUrlComfy').value.trim() ? 'Enter an HTTPS base URL with no login, query or fragment.' : '';
    }

    function headers(url) {
        if (!url || url !== normalize(url)) throw Error('Set the HTTPS ComfyUI URL in CFG → Connection → Remote.');
        const method = connectionConfig.comfyAuth || 'none';
        const result = {};
        if (/(^|\.)ngrok(-free)?\.(app|dev|io|com)$/i.test(new URL(url).hostname)) result['ngrok-skip-browser-warning'] = '1';
        if (method === 'none') return result;
        const { user, secret } = login(url, method);
        if (!secret || (['basic', 'cloudflare'].includes(method) && !user))
            throw Error('Enter the ComfyUI credentials in CFG → Connection → Remote.');
        if (method === 'basic') {
            if (user.includes(':')) throw Error('A Basic username cannot contain a colon.');
            const bytes = new TextEncoder().encode(user + ':' + secret);
            result.Authorization = 'Basic ' + btoa(String.fromCharCode(...bytes));
        } else if (method === 'cloudflare') {
            result['CF-Access-Client-Id'] = user;
            result['CF-Access-Client-Secret'] = secret.trim();
        } else if (method === 'key') result['X-API-Key'] = secret.trim();
        else if (method === 'bearer') result.Authorization = 'Bearer ' + secret.trim();
        else throw Error('Choose a ComfyUI authentication method.');
        if (Object.values(result).some(v => !v || /[^\x20-\x7e]/.test(v))) throw Error('Invalid ComfyUI credentials.');
        return result;
    }

    // Capacitor 6's Android HTTP plugin expects its own multipart representation.
    async function multipart(form, options) {
        const boundary = 'Resolver' + newId();
        options.headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary;
        options.dataType = 'formData';
        options.body = [];
        for (const [key, value] of form) {
            if (typeof value === 'string') options.body.push({ key, type: 'string', value });
            else options.body.push({
                key, type: 'base64File', value: (await comfyBlobDataUrl(value)).split(',')[1],
                fileName: value.name.replace(/[^\w. -]/g, '_'),
                contentType: /^(image|video)\/[\w.+-]+$/.test(value.type) ? value.type : 'application/octet-stream'
            });
        }
    }

    async function request(session, path, init = {}) {
        const url = session.baseUrl + path;
        if (!session.remote) return fetch(url, init);
        if (!path.startsWith('/') || !new URL(url).href.startsWith(session.baseUrl + '/')) throw Error('Invalid ComfyUI path.');
        const options = { ...init, headers: { ...init.headers, ...session.headers }, redirect: 'error',
            credentials: 'omit', cache: 'no-store', signal: session.abort.signal };
        const timeout = init.body instanceof FormData || init.responseType === 'blob' ? 120000 : 30000;
        let response;
        if (window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.CapacitorHttp) {
            if (init.body instanceof FormData) await multipart(init.body, options);
            response = await performNativeRequest(url, { ...options, comfy: true, connectTimeout: 12000, readTimeout: timeout });
        } else {
            const controller = new AbortController();
            const cancel = () => controller.abort();
            const timer = setTimeout(cancel, timeout);
            options.signal.addEventListener('abort', cancel, { once: true });
            try {
                response = await window.originalFetch(url, { ...options, signal: controller.signal });
                // Keep the timeout active through body delivery.
                const body = await response.blob();
                response = new Response(response.status === 204 ? null : body, response);
            } catch {
                throw Error('Cannot reach ComfyUI. Check the URL, tunnel, browser CORS and login redirects.');
            } finally {
                clearTimeout(timer);
                options.signal.removeEventListener('abort', cancel);
            }
        }
        if ([401, 403].includes(response.status)) throw Error('ComfyUI access denied (' + response.status + '). Check the login or Access service policy.');
        if ((response.status >= 300 && response.status < 400) || response.headers.get('content-type')?.includes('text/html'))
            throw Error('The server returned a login page or redirect. Use the direct ComfyUI API base and service credentials.');
        if (!response.ok) {
            const detail = (await response.json().catch(() => null))?.error?.message;
            throw Error('ComfyUI HTTP ' + response.status + (detail ? ' · ' + String(detail).slice(0, 180) : ''));
        }
        return response;
    }

    async function socket(session, url, onOpen, onMessage, onClose) {
        const plugin = window.Capacitor?.Plugins?.ComfySocket;
        if (!session.remote || !plugin) {
            // A browser socket would silently drop these credentials. Stay on HTTP instead.
            if (session.remote && Object.keys(session.headers).length) return false;
            const ws = new WebSocket(url);
            session.close = () => ws.close();
            ws.binaryType = 'arraybuffer';
            ws.onopen = onOpen;
            ws.onmessage = onMessage;
            ws.onclose = onClose;
            return;
        }
        const id = newId();
        const handle = await plugin.addListener('socket', event => {
            if (event.id !== id) return;
            if (event.type === 'open') onOpen();
            else if (event.type === 'close') { handle.remove(); onClose(); }
            else if (event.type === 'text') onMessage({ data: event.data });
            else if (event.type === 'preview') onMessage({ data: Uint8Array.from(atob(event.data), c => c.charCodeAt(0)).buffer });
        });
        if (session.abort.signal.aborted) return handle.remove();
        session.close = () => { handle.remove(); plugin.close({ id }); };
        try { await plugin.open({ id, url, headers: session.headers }); }
        catch (e) { handle.remove(); throw e; }
    }

    return { load, save, headers, request, socket, newId, get revision() { return revision; } };
})();
