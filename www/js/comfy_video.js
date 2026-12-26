// Android keeps the video bytes on disk. History only needs a reference and a poster.
const ComfyVideo = (() => {
    const extension = /\.(mp4|webm|mov|mkv|m4v|avi|mpeg|mpg|3gp|ts|mts|wmv|flv|ogv|m2ts|mxf)$/i;
    const plugin = () => window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.ComfyVideo;
    const clips = new Set();
    let uploading = false, current, fullscreen, inline, previewSeq = 0;
    const byId = id => document.getElementById(id);

    function input(type,key,opts) {
        return opts?.video_upload || (type === 'LoadVideo' && key === 'file') ||
            (/^VHS_LoadVideo(FFmpeg)?$/.test(type) && key === 'video') ||
            (/load.*video|video.*load/i.test(type) && /^(file|video|video_file|filename)$/i.test(key) && !/path|url/i.test(type));
    }

    function addUpload(row,id,node,key) {
        if (row.querySelector('.cn-video-upload')) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-small cn-video-upload';
        button.textContent = 'Upload video';
        const picker = document.createElement('input');
        picker.type = 'file';
        picker.accept = 'video/*,.mkv,.mov,.webm,.mp4';
        picker.className = 'hidden';
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'btn-small cn-video-preview';
        preview.textContent = 'Preview';
        const actions = document.createElement('div');
        actions.className = 'cn-video-actions';
        actions.append(button,preview);
        row.append(actions,picker);
        preview.onclick = async () => {
            const session = comfyConnection, filename = node.inputs[key];
            if (!session?.ready) return comfyNote('Connect to ComfyUI first.');
            if (!filename || typeof filename !== 'string') return comfyNote('Choose a video first.');
            const seq = ++previewSeq;
            preview.disabled = true;
            preview.textContent = 'Loading…';
            try {
                const clip = await download(session,{filename},comfyImagePath(filename,'input','',true));
                if (seq !== previewSeq || session !== comfyConnection || comfyLoadedWorkflow?.[id] !== node ||
                    node.inputs[key] !== filename) return release(clip);
                expand(clip,true);
            } catch (err) {
                if (seq === previewSeq) await window.appAlert(err.message,{title:'Video preview',danger:true});
            } finally {
                preview.disabled = false;
                preview.textContent = 'Preview';
            }
        };
        button.onclick = () => {
            if (!comfyConnection?.ready) return comfyNote('Connect to ComfyUI first.');
            if (plugin()) upload();
            else picker.click();
        };
        picker.onchange = () => {
            if (picker.files[0]) upload(picker.files[0]);
            picker.value = '';
        };
        async function upload(file) {
            if (uploading || !comfyConnection?.ready || comfyLoadedWorkflow?.[id] !== node) return;
            const session = comfyConnection;
            const old = node.inputs[key];
            uploading = button.disabled = true;
            button.textContent = 'Uploading…';
            try {
                let name;
                if (file) {
                    if (!file.size || !extension.test(file.name)) throw Error('Select a non-empty video file.');
                    const form = new FormData();
                    form.append('image',file);
                    form.append('type','input');
                    name = await sendComfyImage(form);
                } else {
                    const result = await plugin().upload({url:session.baseUrl+'/upload/image',headers:session.headers || {}});
                    if (result.cancelled) return;
                    if (!result.name) throw Error('Missing video filename.');
                    name = result.subfolder ? result.subfolder+'/'+result.name : result.name;
                }
                if (session !== comfyConnection || comfyLoadedWorkflow?.[id] !== node || node.inputs[key] !== old)
                    throw Error('Server or input changed. The uploaded clip was not applied.');
                updateComfyValue(safeId(id),key,name);
                session.schemas?.delete(node.class_type);
                buildComfyUI(comfyLoadedWorkflow);
                comfyNote('Video uploaded');
            } catch (err) {
                await window.appAlert(err.message,{title:'Video upload',danger:true});
            } finally {
                uploading = button.disabled = false;
                button.textContent = 'Upload video';
            }
        }
    }

    function outputs(output) {
        const result = [];
        for (const [field,values] of Object.entries(output || {})) {
            for (const item of Array.isArray(values) ? values : [values]) {
                if (typeof item?.filename !== 'string' || !item.filename || item.type === 'input') continue;
                const video = extension.test(item.filename) || item.metadata?.kind === 'video' ||
                    (/^video\//i.test(item.format || item.mime_type) && !/\.(gif|webp|png|jpe?g)$/i.test(item.filename));
                if (!video && !['images','gifs'].includes(field)) continue;
                result.push({filename:item.filename,subfolder:item.subfolder||'',type:item.type||'output',video});
            }
        }
        return result;
    }

    async function download(session,item,path) {
        const name = item.filename.split(/[\\/]/).pop();
        const native = plugin();
        if (native) {
            const {file,uri} = await native.download({url:session.baseUrl+path,headers:session.headers || {},
                extension:extension.exec(name)?.[1].toLowerCase() || 'mp4'});
            return {name,file,url:window.Capacitor.convertFileSrc(uri)};
        }
        const response = await ComfyRemote.request(session,path,{responseType:'blob'});
        if (!response.ok) throw Error('Video download failed (HTTP '+response.status+').');
        const blob = await response.blob();
        if (!blob.size || /^(text|image)\/|json/i.test(blob.type)) throw Error('Expected a ComfyUI video.');
        return {name,blob,url:URL.createObjectURL(blob)};
    }

    async function save(clip) {
        if (clip.file) return plugin().save({file:clip.file,name:clip.name,history:!!clip.history});
        const a = document.createElement('a');
        a.href = clip.url;
        a.download = clip.name;
        a.click();
    }

    function clock(seconds) {
        const s = Math.floor(seconds || 0);
        return Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');
    }

    function makePlayer(panel,clip,start) {
        const find = selector => panel.querySelector(selector);
        const video = find('video'), seek = find('.rv-seek'), message = find('.rv-message');
        const toggle = find('.rv-toggle'), sound = find('.rv-sound'), loop = find('.rv-loop');
        const button = find('.fs-download'), time = find('.rv-clock');
        const active = () => panel.isConnected && !panel.hidden && !document.hidden &&
            (fullscreen ? fullscreen.panel === panel : !byId('view-comfy')?.classList.contains('hidden'));
        let pending = false;
        const play = () => {
            pending = !active();
            if (!pending) video.play().catch(() => {}); // A user gesture may be required for audio.
        };
        const refresh = () => {
            const length = Number.isFinite(video.duration) ? video.duration : 0;
            seek.disabled = !length;
            seek.max = length || 1;
            seek.value = video.currentTime;
            seek.style.setProperty('--pos', (length ? 100*video.currentTime/length : 0)+'%');
            time.textContent = clock(video.currentTime)+' / '+clock(length);
        };
        const buttons = () => {
            toggle.classList.toggle('active',!video.paused);
            toggle.setAttribute('aria-label',video.paused ? 'Play' : 'Pause');
            sound.classList.toggle('active',!video.muted);
            sound.setAttribute('aria-label',video.muted ? 'Unmute' : 'Mute');
            loop.setAttribute('aria-pressed',String(video.loop));
        };
        video.muted = start?.muted ?? true;
        video.loop = start?.loop ?? true;
        find('.rv-name').textContent = clip.name;
        message.textContent = 'Loading…';
        video.onloadedmetadata = () => {
            if (start?.position) video.currentTime = start.position;
            refresh();
        };
        video.onwaiting = () => { message.textContent = 'Loading…'; };
        video.oncanplay = video.onplaying = () => { message.textContent = ''; };
        video.onerror = () => { message.textContent = 'Cannot play this format. Save to open in another player.'; };
        video.ontimeupdate = video.ondurationchange = refresh;
        video.onplay = video.onpause = video.onvolumechange = buttons;
        seek.oninput = () => { video.currentTime = Number(seek.value); refresh(); };
        toggle.onclick = video.onclick = () => video.paused ? play() : video.pause();
        sound.onclick = () => { video.muted = !video.muted; buttons(); };
        loop.onclick = () => { video.loop = !video.loop; buttons(); };
        find('.rv-expand').onclick = () => expand(clip);
        find('.fs-close').onclick = close;
        button.disabled = false;
        button.onclick = async () => {
            button.disabled = true;
            try {
                const result = await save(clip);
                if (!result?.cancelled && typeof Toast !== 'undefined') Toast.show({text:'Video saved',duration:'short'});
            } catch (e) { await window.appAlert(e.message,{title:'Save video',danger:true}); }
            finally { button.disabled = false; }
        };
        video.src = clip.url;
        refresh();
        buttons();
        return {panel,video,clip,play,playPending() { if (pending) play(); },dispose() {
            video.pause();
            video.onerror = video.onloadedmetadata = null;
            video.removeAttribute('src');
            video.load();
        }};
    }

    // Use an app overlay so controls and Save remain available in Android WebView.
    function expand(clip,temporary = false) {
        if (fullscreen) close();
        ++previewSeq;
        const source = current === clip ? inline.video : null;
        const resume = !!inline && !inline.video.paused;
        inline?.video.pause();
        const panel = byId('comfyVideoPanel').cloneNode(true);
        panel.querySelector('video').removeAttribute('src');
        panel.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
        panel.id = 'rvFullscreen';
        panel.setAttribute('role','dialog');
        panel.setAttribute('aria-modal','true');
        panel.setAttribute('aria-label',clip.name);
        panel.hidden = false;
        document.body.appendChild(panel);
        fullscreen = {...makePlayer(panel,clip,source && {position:source.currentTime,muted:source.muted,loop:source.loop}),
            source,temporary,resume,focus:document.activeElement};
        panel.querySelector('.fs-close').focus({preventScroll:true});
        if (!source || resume) fullscreen.play();
    }

    function close() {
        if (!fullscreen) return false;
        const {panel,video,clip,source,temporary,resume,focus} = fullscreen;
        const same = source && current === clip;
        if (same) {
            if (video.readyState) source.currentTime = video.currentTime;
            source.muted = video.muted;
            source.loop = video.loop;
            source.onvolumechange();
        }
        const play = same ? !video.paused : resume;
        fullscreen.dispose();
        fullscreen = null;
        panel.remove();
        if (temporary) release(clip);
        if (play) inline?.play();
        else inline?.playPending();
        if (focus?.isConnected) focus.focus({preventScroll:true});
        return true;
    }

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && fullscreen && topmostOverlay() === fullscreen.panel && close()) e.preventDefault();
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) (fullscreen || inline)?.video.pause();
        else enter();
    });
    function enter() { (fullscreen || inline)?.playPending(); }
    function leave() {
        ++previewSeq;
        close();
        inline?.video.pause();
    }
    function hide() {
        if (!current) return;
        current = null;
        inline.dispose();
        inline = null;
        byId('comfyVideoPanel').hidden = true;
        byId('comfyLivePreview').hidden = false;
    }
    function show(clip,scroll = false) {
        const panel = byId('comfyVideoPanel');
        if (current !== clip) {
            hide();
            current = clip;
            byId('comfyLivePreview').hidden = true;
            panel.hidden = false;
            inline = makePlayer(panel,clip);
        }
        inline.play();
        if (scroll) panel.scrollIntoView({block:'center'});
    }

    function poster(clip) {
        return new Promise(resolve => {
            const video = document.createElement('video');
            const canvas = document.createElement('canvas');
            const timer = setTimeout(finish,3500);
            function finish() {
                clearTimeout(timer);
                video.onloadeddata = video.onerror = null;
                let thumbnail;
                try {
                    if (video.videoWidth && video.videoHeight) {
                        const scale = Math.min(1,360/Math.max(video.videoWidth,video.videoHeight));
                        canvas.width = Math.max(1,Math.round(video.videoWidth*scale));
                        canvas.height = Math.max(1,Math.round(video.videoHeight*scale));
                        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
                        thumbnail = canvas.toDataURL('image/jpeg',0.8);
                    }
                } catch {} // Unsupported codecs can still be downloaded from History.
                video.removeAttribute('src');
                video.load();
                resolve(thumbnail || "data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="100%" height="100%" fill="#181820"/></svg>'));
            }
            video.muted = video.playsInline = true;
            video.preload = 'auto';
            video.onloadeddata = video.onerror = finish;
            video.src = clip.url;
        });
    }

    async function storeVideo(clip) {
        const ts = Date.now();
        const rec = {ts,date:new Date(ts).toLocaleString(),video:{name:clip.name,file:clip.file}};
        if (clip.file) await plugin().retain({file:clip.file});
        else rec.videoBlob = clip.blob;
        try {
            rec.thumbnail = await poster(clip);
            if (clip.tilePlayer) {
                clip.tilePlayer.removeAttribute('src');
                clip.tilePlayer.load();
                clip.tilePlayer.poster = rec.thumbnail;
                clip.tilePlayer = null;
            }
            await new Promise((resolve,reject) => {
                const tx = db.transaction(['images'],'readwrite');
                const req = tx.objectStore('images').add(rec);
                tx.oncomplete = () => { rec.id = req.result; resolve(); };
                tx.onabort = () => reject(tx.error || Error('History write failed'));
            });
        } catch (err) {
            forget(rec.video);
            throw err;
        }
        window.GalleryLite?.add(rec).catch(console.warn);
        await pruneGalleryOverflow();
        return rec.id;
    }

    function remember(clip) {
        if (typeof db === 'undefined' || !db) return;
        clip.saving = queueHistorySave(() => storeVideo(clip));
        clip.saving.then(id => {
            if (!id) window.appAlert('Could not keep this video in History. Use Save before clearing outputs.',{title:'Video storage',danger:true});
        });
    }

    function forget(video) {
        if (video?.file) plugin()?.removeHistory({file:video.file}).catch(console.warn);
    }

    async function fromHistory(id) {
        const rec = await new Promise((resolve,reject) => {
            const req = db.transaction(['images'],'readonly').objectStore('images').get(id);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        if (!rec?.video) throw Error('Video no longer available.');
        const url = rec.video.file
            ? window.Capacitor.convertFileSrc((await plugin().openHistory({file:rec.video.file})).uri)
            : URL.createObjectURL(rec.videoBlob);
        return {...rec.video,url,history:true};
    }

    async function historyAction(id,downloadOnly = false) {
        const seq = ++previewSeq;
        try {
            const clip = await fromHistory(id);
            if (!downloadOnly && seq === previewSeq) return expand(clip,true);
            try { if (downloadOnly) return await save(clip); }
            finally { release(clip); }
        } catch (e) {
            await window.appAlert(e.message,{title:'History video',danger:true});
            return {cancelled:true};
        }
    }

    function tile(element,clip) {
        clips.add(clip);
        const thumbnail = document.createElement('video');
        clip.tilePlayer = thumbnail;
        thumbnail.muted = true;
        thumbnail.preload = 'metadata';
        thumbnail.playsInline = true;
        thumbnail.src = clip.url;
        const icon = document.createElement('span');
        icon.className = 'cn-video-play';
        icon.textContent = '▶';
        element.append(thumbnail,icon);
        element.setAttribute('aria-label','View '+clip.name);
        element.setAttribute('role','button');
        element.tabIndex = 0;
        element.onkeydown = e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); element.click(); }
        };
    }

    async function release(clip) {
        if (clip.saving) await clip.saving;
        if (clip.history && clip.file) return;
        if (clip.file) plugin()?.discard({file:clip.file}).catch(()=>{});
        else URL.revokeObjectURL(clip.url);
    }
    function clear() {
        if (clips.has(fullscreen?.clip)) close();
        hide();
        clips.forEach(release);
        clips.clear();
    }
    return {input,addUpload,outputs,download,show,hide,save,tile,release,clear,close,enter,leave,
        remember,forget,historyAction,get uploading(){return uploading;}};
})();
