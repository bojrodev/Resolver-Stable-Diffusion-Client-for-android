// Keep server metadata scoped to its connection, including in-flight lookups.
async function comfySchema(session, type) {
    if (!session?.ready || !session.baseUrl || !type || type === '.' || type === '..') return;
    const cache = session.schemas ??= new Map();
    if (!cache.has(type)) {
        const request = async () => {
            const res = await ComfyRemote.request(session, '/object_info/' + encodeURIComponent(type));
            if (!res.ok) return;
            const data = await res.json();
            if (Object.prototype.hasOwnProperty.call(data, type)) return data[type];
        };
        cache.set(type, request().catch(error => { cache.delete(type); throw error; }));
    }
    return cache.get(type);
}

function isPowerSlot(field, value) {
    return /^lora_\d+$/.test(field) && typeof value?.lora === 'string' && typeof value.strength === 'number';
}

const ComfyNodes = (() => {
    const groups = ['Prompts','Video inputs','Images & masks','Models & LoRAs','Sampling','Size & latents','Conditioning','Processing','Outputs','Other nodes'];
    const lists = new Map(Object.entries({
        ckpt_name:'checkpoints', lora_name:'loras', vae_name:'vaes', unet_name:'unets',
        sampler_name:'samplers', scheduler:'schedulers'
    }));
    const ranges = new Map(Object.entries({
        steps:[1,100,1], cfg:[0,20,0.1], denoise:[0,1,0.01], guidance:[0,20,0.1],
        width:[64,2048,8], height:[64,2048,8], red:[0,255,1], green:[0,255,1], blue:[0,255,1]
    }));
    const scalar = value => ['boolean','number','string'].includes(typeof value);
    const isText = (type,field) => /(?:^|_)(?:prompt|text|caption|positive|negative)(?:_|$)/i.test(field) ||
        (field === 'value' && /string|text/i.test(type));
    const linked = (graph,v) => Array.isArray(v) && v.length === 2 && Number.isInteger(v[1]) &&
        ['string','number'].includes(typeof v[0]) && Object.prototype.hasOwnProperty.call(graph,v[0]);
    function group({class_type:type,inputs}) {
        if (/^(save|preview)|output|comparer|maskpreview|VideoCombine/i.test(type)) return 'Outputs';
        if (Object.keys(inputs).some(k=>typeof inputs[k]==='string' && ComfyVideo.input(type,k))) return 'Video inputs';
        if (/textencode|primitivestring|prompt/i.test(type) ||
            Object.keys(inputs).some(k => isText(type,k) && typeof inputs[k] === 'string')) return 'Prompts';
        if (/loadimage|image.*color|^mask|mask$|blur|inpaint|^imagecrop/i.test(type)) return 'Images & masks';
        if (/loader|lora|modelpatch|checkpoint/i.test(type)) return 'Models & LoRAs';
        if (/sampl|seed|scheduler|noise|sigmas|guider/i.test(type) || 'steps' in inputs) return 'Sampling';
        if (/upscale|resize|scale|aspect|resolution|empty.*latent/i.test(type) || 'width' in inputs) return 'Size & latents';
        if (/condition|controlnet|guidance|reference|ipadapter|clip/i.test(type)) return 'Conditioning';
        if (/image|latent|encode|decode|patch|vae|video|audio/i.test(type)) return 'Processing';
        return 'Other nodes';
    }

    // Follow conditioning and prompt wires, including text supplied by a primitive.
    // Shared sources can belong to both branches. Avoid mislabelling these.
    function promptRoles(graph) {
        const roles = new Map(), pending = [];
        for (const {inputs} of Object.values(graph)) {
            for (const [key,v] of Object.entries(inputs)) {
                if (linked(graph,v) && /^(positive|negative)(?:_prompt)?$/i.test(key))
                    pending.push([String(v[0]), /^negative/i.test(key) ? 2 : 1]);
            }
        }
        while (pending.length) {
            const [id, role] = pending.pop();
            if (roles.get(id) & role) continue;
            roles.set(id,(roles.get(id) || 0) | role);
            for (const [key,v] of Object.entries(graph[id].inputs)) {
                if (linked(graph,v) && (/^(conditioning|text|prompt|string|value|input)(_|$)/i.test(key) ||
                        (/switch/i.test(graph[id].class_type) && /^any_\d+$/i.test(key))))
                    pending.push([String(v[0]),role]);
            }
        }
        return roles;
    }

    // Newer SaveVideo versions nest codec and encoder settings under the format.
    // Follow the server's selected branch, retaining the flat keys on older servers.
    function specFor(info,inputs,key) {
        let group = info?.input, prefix = '', spec;
        for (const name of key.split('.')) {
            spec = group?.required?.[name] ?? group?.optional?.[name];
            prefix = prefix ? prefix+'.'+name : name;
            group = spec?.[0] === 'COMFY_DYNAMICCOMBO_V3'
                ? spec[1]?.options?.find(o=>o.key===inputs[prefix])?.inputs : null;
        }
        return spec;
    }

    function dynamicField(row,id,node,key,options) {
        const inputs = node.inputs;
        const select = document.createElement('select');
        select.id = 'in_'+safeId(id)+'_'+safeId(key);
        const keys = options.map(o=>o.key);
        if (!keys.includes(inputs[key])) keys.unshift(inputs[key]);
        keys.forEach(k=>select.add(new Option(k,k,false,k===inputs[key])));
        const title = row.querySelector('label');
        title.textContent = key.replaceAll('.', ' / ');
        row.replaceChildren(title,select);
        select.onchange = () => {
            // Drop obsolete encoder fields when switching containers.
            for (const k of Object.keys(inputs)) if (k.startsWith(key+'.')) delete inputs[k];
            function defaults(path,branch) {
                for (const [field,[kind,opts]] of Object.entries(branch?.inputs?.required || {})) {
                    const name = path+'.'+field;
                    if (kind === 'COMFY_DYNAMICCOMBO_V3' && opts?.options?.length) {
                        inputs[name] = opts.options[0].key;
                        defaults(name,opts.options[0]);
                    } else if (opts?.default != null) inputs[name] = opts.default;
                }
            }
            defaults(key,options.find(o=>o.key===select.value));
            updateComfyValue(safeId(id),key,select.value);
            buildComfyUI(comfyLoadedWorkflow);
        };
    }

    function fieldControl(parent, id, node, key, onSchema) {
        const type = node.class_type, value = node.inputs[key], sid = safeId(id);
        const uid = `in_${sid}_${safeId(key)}`;
        const label = key.replaceAll('_',' ').replace(/\b(cfg|vae|clip|unet|rgb|lora)\b/gi,s => s.toUpperCase());
        if (/^(seed|noise_seed)$/.test(key) && typeof value === 'number')
            return addComfySeed(parent,id,key,value);
        const list = comfyServerLists[/^clip_name\d*$/.test(key) ? 'clips' : lists.get(key)];
        if (typeof value === 'string' && list?.length && /^(CheckpointLoader(Simple)?|LoraLoader(ModelOnly)?|VAELoader|((Dual|Triple|Quadruple)?CLIP|UNET)Loader|KSampler(Advanced|Select)?|BasicScheduler)$/.test(type))
            return addComfyDropdown(parent,id,key,label,list,value);
        const row = document.createElement('div');
        row.className = 'cn-field';
        const title = document.createElement('label');
        title.textContent = label;
        title.htmlFor = uid;
        row.append(title);
        parent.append(row);
        const multiline = typeof value === 'string' && (isText(type,key) || value.includes('\n'));
        let control = document.createElement(multiline ? 'textarea' : 'input');
        control.id = uid;
        comfyInputMap[uid] = {nodeId:id,field:key};
        if (multiline) control.rows = 4;
        else if (typeof value === 'boolean') {
            control.type = 'checkbox';
            control.className = 'bojro-switch';
            control.checked = value;
            control.onchange = () => updateComfyValue(sid,key,control.checked);
            row.classList.add('cn-toggle');
            row.append(control);
            return;
        } else if (typeof value === 'number') {
            control.type = 'number';
            control.step = 'any';
        } else control.type = 'text';
        control.value = value;
        row.append(control);
        if (typeof value==='string' && ComfyVideo.input(type,key)) ComfyVideo.addUpload(row,id,node,key);
        let slider;
        if (typeof value === 'number' && ranges.has(key)) {
            const [min,max,step] = ranges.get(key);
            slider = document.createElement('input');
            Object.assign(slider, {type:'range',className:'orange-slider',min:Math.min(min,value),max:Math.max(max,value),step,value});
            slider.setAttribute('aria-label',label);
            slider.oninput = () => {
                control.value = slider.value;
                updateComfyValue(sid,key,slider.value);
            };
            row.classList.add('cn-range');
            row.append(slider);
        }
        function commit() {
            if (!control.validity.valid || (control.type === 'number' && !control.value)) return;
            if (slider) {
                slider.min = Math.min(+slider.min,+control.value);
                slider.max = Math.max(+slider.max,+control.value);
                slider.value = control.value;
            }
            updateComfyValue(sid,key,control.value);
        }
        control.oninput = commit;
        control.onchange = commit;
        control.onblur = () => {
            if (control.type === 'number') control.value = node.inputs[key];
        };

        // Enhance only this field when metadata arrives. Never replace an active
        // edit, a different workflow or a value with the server's default.
        onSchema(info => {
            const spec = info?.input?.required?.[key] ?? info?.input?.optional?.[key] ?? specFor(info,node.inputs,key);
            if (!Array.isArray(spec) || !row.isConnected || document.activeElement === control || node.inputs[key] !== value) return;
            const [kind, opts] = spec;
            if (kind === 'COMFY_DYNAMICCOMBO_V3' && Array.isArray(opts?.options)) {
                if (opts.hidden && key==='codec' && 'format.codec' in node.inputs) return row.remove();
                return dynamicField(row,id,node,key,opts.options);
            }
            const video = typeof value==='string' && ComfyVideo.input(type,key,opts);
            if (video) ComfyVideo.addUpload(row,id,node,key);
            const choices = kind === 'COMBO' ? opts?.options : kind;
            if (Array.isArray(choices) && choices.length && choices.every(x => typeof x === typeof value)) {
                row.replaceChildren();
                addComfyDropdown(row,id,key,label,choices,value);
                if (video) ComfyVideo.addUpload(row,id,node,key);
            } else if (typeof value === 'number') {
                if (kind === 'INT') control.step = 1;
                if (Number.isFinite(opts?.min)) control.min = Math.min(value,opts.min);
                if (Number.isFinite(opts?.max)) control.max = Math.max(value,opts.max);
                if (slider) {
                    slider.min = Math.max(+slider.min,control.min === '' ? -Infinity : +control.min);
                    slider.max = Math.min(+slider.max,control.max === '' ? Infinity : +control.max);
                    if (opts?.step > 0) slider.step = opts.step;
                    slider.value = value;
                }
            } else if (typeof value === 'string' && opts?.multiline && !multiline) {
                const area = document.createElement('textarea');
                Object.assign(area,{rows:4,id:uid,value,oninput:commit,onchange:commit});
                control.replaceWith(area);
                control = area;
            }
        });
    }

    function cardControls(body,graph,id,jump,onSchema) {
        const node = graph[id], {class_type:type,inputs} = node;
        const handled = new Set();
        if (type === 'Power Lora Loader (rgthree)') {
            createPowerLora(body,id,inputs);
            handled.add('PowerLoraLoaderHeaderWidget');
            handled.add('➕ Add Lora');
            for (const [k,v] of Object.entries(inputs)) if (isPowerSlot(k,v)) handled.add(k);
        } else if (/^(LoadImage|LoadImageMask)$/.test(type) && typeof inputs.image === 'string') {
            createComfyImageUpload(body,id,inputs);
            handled.add('image');
        } else if (/^LoraLoader(ModelOnly)?$/.test(type) && typeof inputs.lora_name === 'string' &&
                typeof inputs.strength_model === 'number' && (inputs.strength_clip == null || inputs.strength_clip === inputs.strength_model)) {
            addComfyLora(body,id,type,inputs);
            ['lora_name','strength_model','strength_clip'].forEach(k=>handled.add(k));
        }
        const links = document.createElement('div');
        links.className = 'cn-links';
        for (const [key,v] of Object.entries(inputs)) {
            if (handled.has(key)) continue;
            if (linked(graph,v)) {
                const link = document.createElement('button');
                link.textContent = `${key} ↗ #${v[0]}`;
                link.onclick = () => jump(String(v[0]));
                links.append(link);
            } else if (scalar(v)) fieldControl(body,id,node,key,onSchema);
            else {
                const read = document.createElement('details'), summary = document.createElement('summary'), value = document.createElement('code');
                summary.textContent = key + ' · read only';
                value.textContent = JSON.stringify(v);
                read.append(summary,value);
                body.append(read);
            }
        }
        if (links.childElementCount) body.append(links);
        if (!body.childElementCount) body.textContent = 'No inputs';
    }

    function build(graph) {
        const root = document.getElementById('comfy-dynamic-controls');
        const session = comfyConnection, roles = promptRoles(graph);
        const cards = new Map(), sections = new Map(), needsSchema = new Map();
        const search = document.createElement('input'), empty = document.createElement('small');
        search.type = 'search';
        search.placeholder = 'Find node, #ID or input';
        search.setAttribute('aria-label','Find workflow nodes');
        empty.textContent = 'No matching nodes';
        empty.hidden = true;
        root.replaceChildren(search,empty);
        const entries = Object.entries(graph).sort(([a],[b]) => a.localeCompare(b,undefined,{numeric:true}));
        const buckets = new Map(groups.map(name=>[name,[]]));
        for (const [id,node] of entries) buckets.get(group(node)).push(id);

        function jump(id) {
            search.value = '';
            filter();
            const {card,section} = cards.get(id);
            section.open = card.open = true;
            card.querySelector('summary').focus({preventScroll:true});
            card.scrollIntoView({block:'center'});
        }
        function remember(el, key, fallback) {
            const pref = 'bojro_collapse_' + key;
            const value = localStorage.getItem(pref);
            el.open = value == null ? fallback : value !== 'true';
            el.querySelector('summary').addEventListener('click', () => {
                if (!search.value.trim()) localStorage.setItem(pref, String(el.open));
            });
        }
        for (const [name,ids] of buckets) {
            if (!ids.length) continue;
            const section = document.createElement('details');
            section.className = 'glass-box cn-section';
            const header = document.createElement('summary'), count = document.createElement('span');
            count.textContent = ids.length;
            header.append(name,count);
            section.append(header);
            remember(section, name === 'Models & LoRAs' ? 'resources' : 'group_' + name,
                ['Prompts','Sampling','Video inputs','Images & masks','Models & LoRAs'].includes(name));
            sections.set(section,{ids,count});
            root.append(section);
            for (const id of ids) {
                const node = graph[id], type = node.class_type;
                const title = typeof node._meta?.title === 'string' && node._meta.title.trim() || type;
                const card = document.createElement('details'), head = document.createElement('summary');
                card.className = 'cn-card';
                card.dataset.node = id;
                const role = roles.get(id);
                const negative = role === 2 || (!role && /\bneg(ative)?\b/i.test(title));
                const caption = document.createElement('span'), badge = document.createElement('small');
                if (name === 'Prompts' && (negative || role === 1)) {
                    const tag = document.createElement('b');
                    tag.textContent = negative ? 'Negative' : 'Positive';
                    tag.className = negative ? 'cn-negative' : 'cn-positive';
                    caption.append(tag);
                }
                caption.append(title);
                badge.textContent = '#' + id;
                head.append(caption,badge);
                const body = document.createElement('div');
                body.className = 'cn-body';
                if (title.replace(/\s/g,'').toLowerCase() !== type.toLowerCase()) {
                    const subtitle = document.createElement('small');
                    subtitle.textContent = type;
                    body.append(subtitle);
                }
                card.append(head,body);
                section.append(card);
                const key = 'node_' + safeId(id);
                remember(card,key,(Object.values(node.inputs).some(scalar) || type === 'Power Lora Loader (rgthree)') && ids.length <= 6);
                const keywords = [name,caption.textContent,type,'#'+id,...Object.keys(node.inputs)].join(' ').toLowerCase();
                cards.set(id,{card,section,keywords});
                cardControls(body,graph,id,jump,fn => {
                    if (!needsSchema.has(type)) needsSchema.set(type,[]);
                    needsSchema.get(type).push(fn);
                });
            }
        }

        const saved = new Map();
        function filter() {
            const query = search.value.trim().toLowerCase();
            let matches = 0;
            if (!query) {
                for (const [el,open] of saved) el.open = open;
                saved.clear();
            }
            for (const [section,{ids,count}] of sections) {
                let visible = 0;
                if (query && !saved.has(section)) saved.set(section,section.open);
                for (const id of ids) {
                    const {card,keywords} = cards.get(id);
                    card.hidden = query.startsWith('#') ? id.toLowerCase() !== query.slice(1) : !keywords.replaceAll('_',' ').includes(query.replaceAll('_',' '));
                    if (query && !saved.has(card)) saved.set(card,card.open);
                    if (card.hidden) continue;
                    visible++;
                    if (query) card.open = true;
                }
                count.textContent = visible;
                section.hidden = !visible;
                if (query) section.open = !!visible;
                matches += visible;
            }
            empty.hidden = !!matches;
        }
        search.oninput = filter;
        window.lucide?.createIcons();
        if (typeof initModelPickers === 'function') initModelPickers();
        if (!session?.ready) return;
        const pending = needsSchema.entries();
        async function load() {
            for (const [type,renderers] of pending) {
                if (!search.isConnected || session !== comfyConnection) return;
                try {
                    const info = await comfySchema(session,type);
                    if (!search.isConnected || session !== comfyConnection) return;
                    if (info) for (const render of renderers) render(info);
                } catch { /* Offline controls stay usable on missing metadata. */ }
            }
        }
        Promise.all(Array.from({length:4},load)).then(() => {
            if (search.isConnected && typeof initModelPickers === 'function') initModelPickers();
        });
    }
    return {build};
})();

function buildComfyUI(workflow) {
    comfyInputMap = {};
    comfyNodeIds = new Map(Object.keys(workflow).map(id => [safeId(id),id]));
    ComfyNodes.build(workflow);
}
