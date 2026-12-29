// Each comparison is a group of ordinary Forge queue entries. The grid uses
// the queue's small thumbnails and History IDs, never extra full-size images.
window.Experiments = (() => {
    const $ = id => document.getElementById(id);
    const axes = {cfg_scale:'CFG',steps:'Steps',sampler_name:'Sampler',model:'Checkpoint',prompt:'Prompt suffix',seed:'Seed'};
    const samples = {cfg_scale:'4, 6, 8',steps:'15, 25, 35',seed:'1, 2, 3',prompt:'golden hour\nblue hour'};
    const enabled = () => localStorage.getItem('bojroShowCompare') === 'true';
    function paint() {
        const on = enabled();
        $('cfgCompareSettingsSwitch').checked = on;
        $('compareSettings').classList.toggle('hidden', !on);
        $('experimentResults').classList.toggle('hidden', !on);
    }
    function setOn(box) {
        localStorage.setItem('bojroShowCompare', String(box.checked));
        paint();
        if (enabled()) render();
    }
    let mode;
    function field(axis) {
        const kind = $(axis+'Kind').value, box = $(axis+'Data');
        box.replaceChildren();
        if (!kind) return;
        const source = kind === 'model' ? 'modelSelect' : kind === 'sampler_name' ? 'sampler' : null;
        if (source) {
            const list = $(mode+'_'+source);
            const choices = new Map(Array.from(list?.options || []).filter(o => !o.disabled && o.value && !/link first/i.test(o.value)).map(o => [o.value,o.text]));
            if (!choices.size) box.textContent = 'Initialize Forge to load choices.';
            // The wildcard lists' rows (Import, Uninstall): the round tick on the left, the name in normal weight; unticked
            // ones muted. The box itself is hidden, still what's read.
            const TICK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
            for (const [value,text] of choices) {
                const label = document.createElement('label'), input = document.createElement('input');
                input.type = 'checkbox';
                input.className = 'exp-pick-in';
                input.value = value;
                input.checked = value === list.value;
                const tick = document.createElement('span'), name = document.createElement('span');
                name.className = 'wi-row-name';
                name.textContent = text;
                const paint = () => { label.className = 'inset-card wi-row exp-pick ' + (input.checked ? 'on' : 'keep'); tick.className = 'lg-check' + (input.checked ? ' on' : ''); tick.innerHTML = input.checked ? TICK : ''; };
                input.onchange = paint;
                label.append(input,tick,name);
                paint();
                box.append(label);
            }
        } else {
            const input = document.createElement('textarea');
            input.rows = kind === 'prompt' ? 3 : 1;
            input.setAttribute('aria-label',axes[kind]+' values');
            input.placeholder = kind === 'prompt' ? 'One suffix per line' : 'Comma-separated values';
            input.value = samples[kind];
            box.append(input);
        }
    }
    // Also vary lists every setting except the one picked in Vary across; if that one was picked there too, it goes back
    // to None.
    function fillY() {
        const x = $('gridXKind').value, select = $('gridYKind'), keep = select.value;
        select.replaceChildren(new Option('None',''));
        for (const [key,label] of Object.entries(axes)) if (key !== x) select.add(new Option(label,key));
        select.value = keep !== x ? keep : '';
        if (select.value !== keep) field('gridY');
        window.AppPickers?.refresh();
    }
    function open() {
        if (!enabled()) return;
        mode = currentMode;
        const xs = $('gridXKind'), ys = $('gridYKind');
        xs.replaceChildren();
        for (const [key,label] of Object.entries(axes)) xs.add(new Option(label,key));
        xs.onchange = () => { field('gridX'); fillY(); };
        ys.replaceChildren();
        ys.onchange = () => field('gridY');
        fillY();
        field('gridX');
        field('gridY');
        $('gridError').textContent = '';
        $('experimentModal').classList.remove('hidden');
        lockBodyScroll();
    }
    function close() {
        $('experimentModal').classList.add('hidden');
        unlockBodyScroll();
    }
    function values(axis) {
        const kind = $(axis+'Kind').value;
        if (!kind) return [{kind:'',label:''}];
        const box = $(axis+'Data'), area = box.querySelector('textarea');
        const options = area ? area.value.split(kind === 'prompt' ? /\n/ : /[,\n]/).map(s=>s.trim()).filter(Boolean) :
            Array.from(box.querySelectorAll('input:checked'),input=>input.value);
        if (!options.length) throw Error('Choose values for ' + axes[kind] + '.');
        return [...new Set(options)].map(raw => {
            const range = {seed:[0,4294967295],steps:[1,150],cfg_scale:[0,30]}[kind];
            const value = range ? Number(raw) : raw;
            if (range && (!Number.isFinite(value) || value < range[0] || value > range[1] || (kind !== 'cfg_scale' && !Number.isInteger(value))))
                throw Error(axes[kind] + ' must be ' + range.join('–') + (kind !== 'cfg_scale' ? ' in whole numbers.' : '.'));
            return {kind,value,label:axes[kind] + ' ' + value};
        });
    }
    function vary(job,{kind,value}) {
        if (!kind) return;
        if (kind === 'model') {
            job.modelTitle = value;
            const ov = job.payload.override_settings ||= {};
            if ('sd_model_checkpoint' in ov) ov.sd_model_checkpoint = value;
            ov.forge_unet_storage_dtype = getLowBitsForMode(mode,value);
            delete ov.CLIP_stop_at_last_layers;
            window.applyCheckpointClipSkip?.(job);
        } else if (kind === 'prompt') {
            job.typedPrompt = job.payload.prompt = [job.payload.prompt,value].filter(Boolean).join(', ');
        } else job.payload[kind] = value;
    }
    function queue() {
        if (!enabled()) return;
        try {
            const xs = values('gridX'), ys = values('gridY'), count = xs.length * ys.length;
            if (xs[0].kind === ys[0].kind) throw Error('Choose two different settings.');
            if (count < 2 || count > 12) throw Error('Choose between 2 and 12 combinations.');
            if (currentMode !== mode || currentTask !== 'txt') throw Error('Open Compare from a generation tab again.');
            const base = buildJobFromUI();
            if (!base) throw Error('Select a checkpoint and check your inputs.');
            if (base.combos) throw Error('Turn off wildcard combinations for this comparison.');
            const group = ComfyRemote.newId(), jobs = [];
            const seed = base.payload.seed >= 0 ? base.payload.seed : crypto.getRandomValues(new Uint32Array(1))[0];
            const json = JSON.stringify(base);
            for (const y of ys) for (const x of xs) {
                const job = JSON.parse(json);
                Object.assign(job.payload,{seed,batch_size:1,n_iter:1});
                job.gridMaxEdge = 0;
                job.id = group + '-' + jobs.length;
                job.timestamp = new Date().toLocaleString();
                job.experiment = {group,index:jobs.length,columns:xs.length,label:[x.label,y.label].filter(Boolean).join(' · ')};
                vary(job,x);
                vary(job,y);
                job.desc = job.experiment.label;
                jobs.push(job);
            }
            queueState.next.push(...jobs);
            saveQueueState();
            close();
            switchTab('que');
            renderQueueAll();
        } catch (e) { $('gridError').textContent = e.message; }
    }
    function render() {
        if (!enabled()) return;
        const container = $('experimentResults');
        if (!container || $('view-que').classList.contains('hidden')) return;
        const groups = new Map();
        for (const job of [...queueState.completed,...queueState.ongoing,...queueState.next]) {
            const group = job.experiment?.group;
            if (!group) continue;
            if (!groups.has(group)) groups.set(group,[]);
            groups.get(group).push(job);
        }
        const open = new Set(Array.from(container.querySelectorAll('details[open]'),el=>el.dataset.group));
        const newView = !container.children.length;
        container.replaceChildren();
        for (const [id,jobs] of [...groups].reverse()) {
            const details = document.createElement('details'), title = document.createElement('summary'), grid = document.createElement('div');
            details.dataset.group = id;
            details.className = 'r36-starters';
            details.open = open.has(id) || (newView && !container.children.length);
            title.textContent = 'Comparison · ' + jobs.length + ' images · ' + jobs[0].timestamp;
            grid.className = 'r36-grid';
            const cols = jobs[0].experiment.columns;
            if (cols > 1 && cols <= 3) grid.style.gridTemplateColumns = 'repeat('+cols+',minmax(0,1fr))';
            for (const job of jobs.sort((a,b)=>a.experiment.index-b.experiment.index)) {
                const cell = document.createElement('button');
                if (job.thumb) {
                    const img = document.createElement('img');
                    img.src = job.thumb;
                    img.alt = '';
                    img.loading = 'lazy';
                    cell.append(img);
                }
                cell.append(document.createTextNode(job.experiment.label));
                cell.disabled = !queueState.completed.includes(job);
                cell.onclick = () => QueueUI.images('completed',queueState.completed.indexOf(job));
                grid.append(cell);
            }
            details.append(title,grid);
            container.append(details);
        }
    }
    paint();
    return {open,close,queue,render,paint,setOn};
})();
