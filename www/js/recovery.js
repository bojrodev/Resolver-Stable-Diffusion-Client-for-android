// Keep full pending jobs (including image data) outside localStorage's small quota.
// Queue commits are ordered by IndexedDB. Until the first successful commit the
// original v3.5 queue is still authoritative.
const Recovery = (() => {
    const $ = id => document.getElementById(id);
    const legacy = 'bojroQueueState', pendingKey = 'bojroComfyPending';
    let store, failed = false;
    async function read() {
        const previous = localStorage.getItem(legacy);
        try {
            store = await new Promise((resolve,reject) => {
                const req = indexedDB.open('ResolverQueue',1);
                req.onupgradeneeded = () => req.result.createObjectStore('jobs');
                req.onerror = () => reject(req.error);
                req.onsuccess = () => resolve(req.result);
            });
            const stored = await new Promise((resolve,reject) => {
                const req = store.transaction('jobs').objectStore('jobs').get('queue');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            if (stored) return stored;
        } catch {
            if (store || !previous) {
                failed = true;
                window.appAlert('Queue storage could not be read. Reopen Resolver before adding jobs.');
                return;
            }
        }
        if (previous) return JSON.parse(previous);
    }
    async function write() {
        if (failed) return false;
        try {
            if (!store) localStorage.setItem(legacy, JSON.stringify(queueState));
            else {
                await new Promise((resolve,reject) => {
                    const tx = store.transaction('jobs','readwrite');
                    tx.oncomplete = resolve;
                    tx.onabort = () => reject(tx.error);
                    tx.objectStore('jobs').put(queueState,'queue');
                });
                localStorage.removeItem(legacy);
            }
            return true;
        } catch (e) {
            window.appAlert('The queue could not be saved. Free storage and try again. ' + e.message);
            return false;
        }
    }
    function show() {
        const active = queueState.ongoing.length;
        $('queueReview').classList.toggle('hidden',!active || isQueueRunning);
        $('queueReviewText').textContent = 'Batch paused · ' + active + ' remaining. The first job may have reached Forge. Check History before retrying.';
        $('queueSkip').textContent = active > 1 ? 'Skip first, restore rest' : 'Remove interrupted job';
    }
    async function restore(skip) {
        const job = queueState.ongoing[0];
        if (!job || isQueueRunning || forgeRun) return;
        if (skip && !await window.appConfirm('Remove the first paused job from this batch?')) return;
        if (isQueueRunning || forgeRun || queueState.ongoing[0] !== job) return;
        queueState.next.unshift(...queueState.ongoing.slice(skip ? 1 : 0));
        queueState.ongoing = [];
        saveQueueState();
        renderQueueAll();
    }

    function pending() {
        try { return JSON.parse(localStorage.getItem(pendingKey)) || {}; } catch { return {}; }
    }
    function record(run, remove = false) {
        const saved = pending(), base = run.session.baseUrl;
        if (!run.promptId || !base) return;
        const ids = new Set(saved[base] || []);
        if (remove) ids.delete(run.promptId);
        else ids.add(run.promptId);
        if (ids.size) saved[base] = [...ids];
        else delete saved[base];
        try { localStorage.setItem(pendingKey, JSON.stringify(saved)); }
        catch { comfyNote('Could not save the recovery ID. Check this job on your server.'); }
    }
    function refresh() {
        const box = $('comfyResume'), session = comfyConnection;
        box.replaceChildren();
        const ids = session?.ready && !comfyActiveRun && pending()[session.baseUrl];
        box.classList.toggle('hidden',!ids?.length);
        if (!ids?.length) return;
        const message = document.createElement('p');
        message.textContent = 'Previous ComfyUI jobs · Check for results without submitting again.';
        box.append(message);
        for (const id of ids) {
            const row = document.createElement('div'), check = document.createElement('button'), forget = document.createElement('button');
            row.className = 'r36-actions';
            check.className = forget.className = 'btn-small';
            check.textContent = 'Check ' + id.slice(0,10);
            check.onclick = () => {
                if (comfyActiveRun || session !== comfyConnection || !session.ready) return;
                const run = comfyActiveRun = newComfyRun(session);
                run.promptId = id;
                startComfyTracking(run, 'Checking results');
                refresh();
                $('comfyQueueBtn').disabled = true;
                $('comfyQueueBtn').textContent = 'CHECKING…';
                scheduleComfyHistory(run,0);
            };
            forget.textContent = 'Dismiss';
            forget.onclick = () => { record({session,promptId:id},true); refresh(); };
            row.append(check,forget);
            box.append(row);
        }
    }
    return {read,write,show,restore,record,refresh};
})();
