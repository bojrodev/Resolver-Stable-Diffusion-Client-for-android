// Convert the serialised editor graph into the same API graph Resolver edits and queues.
// Widgets are positional in legacy files. Never guess the order of unknown widgets.
const ComfyImport = (() => {
    const core = new Map(Object.entries({
        CheckpointLoaderSimple: 'ckpt_name', CheckpointLoader: 'config_name ckpt_name',
        CLIPTextEncode: 'text', CLIPTextEncodeSDXL: 'width height crop_w crop_h target_width target_height text_g text_l',
        EmptyLatentImage: 'width height batch_size', EmptySD3LatentImage: 'width height batch_size',
        KSampler: 'seed steps cfg sampler_name scheduler denoise',
        KSamplerAdvanced: 'add_noise noise_seed steps cfg sampler_name scheduler start_at_step end_at_step return_with_leftover_noise',
        VAEDecode: '', VAEEncode: '', PreviewImage: '', SaveImage: 'filename_prefix',
        LoadImage: 'image', LoadImageMask: 'image channel', VAELoader: 'vae_name',
        LoadVideo: 'file', SaveWEBM: 'filename_prefix codec fps crf', GetVideoComponents: '',
        LoraLoader: 'lora_name strength_model strength_clip', LoraLoaderModelOnly: 'lora_name strength_model',
        UNETLoader: 'unet_name weight_dtype', CLIPLoader: 'clip_name type device',
        DualCLIPLoader: 'clip_name1 clip_name2 type device', CLIPSetLastLayer: 'stop_at_clip_layer',
        ModelSamplingAuraFlow: 'shift', ModelSamplingSD3: 'shift',
        FluxGuidance: 'guidance', BasicGuider: '', BasicScheduler: 'scheduler steps denoise',
        KSamplerSelect: 'sampler_name', RandomNoise: 'noise_seed', SamplerCustomAdvanced: '',
        ConditioningZeroOut: '', ConditioningCombine: '', ImageScale: 'upscale_method width height crop',
        ImageScaleBy: 'upscale_method scale_by', UpscaleModelLoader: 'model_name', ImageUpscaleWithModel: '',
        PrimitiveString: 'value', PrimitiveStringMultiline: 'value', PrimitiveFloat: 'value', PrimitiveBoolean: 'value',
        GrowMask: 'expand tapered_corners', ImageToMask: 'channel', MaskToImage: '', InvertMask: '',
        ImageBlur: 'blur_radius sigma', ImageInvert: '', ImageBatch: '', SetLatentNoiseMask: '',
        VAEEncodeForInpaint: 'grow_mask_by', InpaintModelConditioning: 'noise_mask',
        ControlNetLoader: 'control_net_name', ControlNetApplyAdvanced: 'strength start_percent end_percent',
        LatentUpscale: 'upscale_method width height crop', LatentUpscaleBy: 'upscale_method scale_by',
        FluxKontextMultiReferenceLatentMethod: 'reference_latents_method'
    }));
    const record = v => v && typeof v === 'object' && !Array.isArray(v);
    const frontend = new Set(['Note', 'MarkdownNote', 'PrimitiveNode', 'Reroute']);
    const fail = message => { throw new Error(message + ' Try Export (API) in ComfyUI.'); };
    const control = new Set(['randomize','fixed','increment','decrement']);
    const key = v => {
        if ((typeof v !== 'string' && !Number.isSafeInteger(v)) || !String(v).trim() ||
            ['__proto__','prototype','constructor'].includes(v)) fail('Invalid graph identifier.');
        return String(v);
    };

    function api(graph) {
        if (!record(graph) || !Object.keys(graph).length || !Object.values(graph).every(n =>
            record(n) && typeof n.class_type === 'string' && n.class_type.trim() && record(n.inputs))) {
            throw new Error('Choose a ComfyUI workflow JSON or API JSON file.');
        }
        return graph;
    }

    function widgetFields(info, prefix = '') {
        const fields = [];
        for (const group of ['required', 'optional']) {
            const specs = info.input[group] || {};
            for (const name of info.input_order?.[group] || Object.keys(specs)) {
                const [type, opts] = specs[name] || [];
                if (!opts?.forceInput && (Array.isArray(type) || ['STRING','INT','FLOAT','BOOLEAN','COMBO','COMFY_DYNAMICCOMBO_V3'].includes(type))) {
                    fields.push({name:prefix+key(name), control:opts?.control_after_generate, type, optional:group === 'optional',
                        branches:type === 'COMFY_DYNAMICCOMBO_V3' ? opts?.options : null});
                }
            }
        }
        return fields;
    }

    async function fieldsFor(node, schema) {
        if (core.has(node.type)) return core.get(node.type).split(' ').filter(Boolean).map(name => ({name}));
        const info = await schema?.(node.type);
        if (info?.input) return widgetFields(info);
        // Older exports have a flat codec. Newer servers declare nested format.codec.
        if (node.type === 'SaveVideo') {
            const nested = node.widgets_values?.length === 4 || node.widgets_values?.['format.codec'] != null;
            return ['filename_prefix','format',...(nested ? ['format.codec'] : []),'codec'].map(name=>({name,optional:name==='codec'}));
        }
        if (node.type === 'CreateVideo') return ['fps','bit_depth','color_space','chroma_subsampling','codec'].map(name=>({name,optional:name!=='fps'}));
        fail('Cannot read ' + node.type + '. Connect to ComfyUI with this node installed.');
    }

    // A saved subgraph is a reusable definition. Give every instance its own
    // node/link namespace, and splice its public sockets into the parent graph.
    function expand(graph) {
        const defs = new Map((graph.definitions?.subgraphs || []).map(d => [d.id,d]));
        if (!defs.size) return;
        const tuple = l => Array.isArray(l) ? l : [l.id,l.origin_id,l.origin_slot,l.target_id,l.target_slot];
        graph.links = graph.links.map(tuple);
        let total = 0;
        for (;;) {
            const instance = graph.nodes.find(n => defs.has(n.type) && n.mode !== 2 && n.mode !== 4);
            if (!instance) return;
            const def = defs.get(instance.type);
            if (++total > 100 || graph.nodes.length + def.nodes.length > 4096) fail('Nested workflow is too large.');
            if (Object.keys(instance.widgets_values || {}).length || Object.keys(instance.widgets_values_named || {}).length)
                fail('This subgraph has instance-specific widget overrides.');
            const prefix = key(instance.id) + ':';
            const input = def.inputNode?.id ?? -10, output = def.outputNode?.id ?? -20;
            const links = new Map(graph.links.map(l => [key(l[0]),l]));
            const children = JSON.parse(JSON.stringify(def.nodes));
            const byId = new Map(children.map(n => [key(n.id),n]));
            const outward = new Map(), inside = [];
            for (const child of children) {
                child.id = prefix + key(child.id);
                for (const pin of child.inputs || []) if (pin.link != null) pin.link = prefix + key(pin.link);
            }
            for (const l of def.links.map(tuple)) {
                const [id,src,slot,dest,index] = l;
                let origin = [prefix + key(src),slot];
                if (src === input) {
                    const name = def.inputs?.[slot]?.name;
                    const ext = instance.inputs?.find(pin => pin.name === name);
                    if (ext?.link == null) {
                        const pin = byId.get(key(dest))?.inputs?.[index];
                        if (!pin?.widget || pin.link !== prefix + key(id)) fail('Unconnected subgraph input ' + name + '.');
                        pin.link = null;
                        continue;
                    }
                    const parent = links.get(key(ext.link));
                    if (!parent || key(parent[3]) !== key(instance.id)) fail('Missing subgraph input link.');
                    origin = parent.slice(1,3);
                }
                if (dest === output) outward.set(index,origin);
                else inside.push([prefix + key(id),...origin,prefix + key(dest),index]);
            }
            const outside = graph.links.filter(l => key(l[3]) !== key(instance.id));
            for (const l of outside) if (key(l[1]) === key(instance.id)) {
                const source = outward.get(l[2]);
                if (!source) fail('Missing subgraph output.');
                [l[1],l[2]] = source;
            }
            graph.nodes = graph.nodes.filter(n => n !== instance).concat(children);
            graph.links = outside.concat(inside);
        }
    }

    async function convert(text, schema) {
        const graph = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (!Array.isArray(graph?.nodes)) return api(graph?.prompt && !graph.prompt.class_type ? graph.prompt : graph);
        if (!Array.isArray(graph.links)) fail('Missing workflow links.');
        expand(graph);
        const nodes = new Map(), links = new Map(), result = Object.create(null);
        const subgraphs = new Set(graph.definitions?.subgraphs?.map(g => g.id));
        for (const n of graph.nodes) {
            if (!record(n) || typeof n.type !== 'string' || !n.type.trim() || nodes.has(key(n.id)) ||
                (n.inputs != null && !Array.isArray(n.inputs))) fail('Invalid or duplicate workflow node.');
            nodes.set(key(n.id), n);
        }
        for (const l of graph.links) {
            const [id, origin, slot, target, input] = Array.isArray(l) ? l : [l.id,l.origin_id,l.origin_slot,l.target_id,l.target_slot];
            if (links.has(key(id)) || !Number.isInteger(slot) || slot < 0 || !Number.isInteger(input) || input < 0)
                fail('Invalid or duplicate link.');
            links.set(key(id), {origin:key(origin),slot,target:key(target),input});
        }
        function resolve(n, index, seen = new Set()) {
            const pin = n.inputs[index], id = key(pin.link);
            const link = links.get(id), src = nodes.get(link?.origin);
            if (seen.has(id) || !src || link.target !== key(n.id) || link.input !== index ||
                (src.outputs?.length && !src.outputs[link.slot]) || seen.size > 128) fail('Broken link ' + id + '.');
            seen.add(id);
            if (src.mode === 2 || ['Note','MarkdownNote'].includes(src.type)) fail('Link to a muted or note node.');
            if (src.type === 'Reroute' || src.mode === 4) {
                const type = src.outputs?.[link.slot]?.type || pin.type;
                const choices = (src.inputs || []).map((p,i) => p.link != null && (src.type === 'Reroute' || p.type === type) ? i : -1).filter(i => i >= 0);
                if (choices.length !== 1) fail('Ambiguous bypass at node ' + src.id + '.');
                return resolve(src, choices[0], seen);
            }
            if (src.type === 'PrimitiveNode') {
                const value = src.widgets_values?.[0] ?? src.widgets_values?.value;
                if (value == null || typeof value === 'object') fail('Missing primitive value.');
                return value;
            }
            return [link.origin, link.slot];
        }

        for (const [id,n] of nodes) {
            if (frontend.has(n.type) || n.mode === 2 || n.mode === 4) continue;
            if (subgraphs.has(n.type) || n.type.startsWith('workflow/')) fail('Expand subgraphs before importing.');
            const inputs = Object.create(null);
            for (const [i,pin] of (n.inputs || []).entries()) {
                if (pin.link != null) inputs[key(pin.name)] = resolve(n, i);
            }
            const values = n.widgets_values ?? [];
            const named = record(n.widgets_values_named) ? n.widgets_values_named : record(values) ? values : null;
            if (!named && !Array.isArray(values)) fail('Invalid widgets on ' + n.type + '.');
            // rgthree stores the slots as ordered objects between UI-only
            // dividers. The backend accepts the same objects as lora_N.
            if (n.type === 'Power Lora Loader (rgthree)') {
                let slot = 0;
                for (const widget of Object.values(named || values)) {
                    if (widget == null || widget === '' || widget === false) continue;
                    if (!record(widget)) fail('Unknown Power LoRA widget on #' + id);
                    if (!Object.keys(widget).length || ('type' in widget && !('lora' in widget))) continue;
                    if (typeof widget.lora !== 'string' || !Number.isFinite(widget.strength) ||
                            typeof widget.on !== 'boolean') fail('Invalid Power LoRA slot on #' + id);
                    const field = 'lora_' + (++slot);
                    if (field in inputs) fail('Linked Power LoRA slot on #' + id);
                    inputs[field] = widget;
                }
                result[id] = {class_type:n.type, inputs, _meta:{title:n.title || n.type}};
                continue;
            }
            const fields = await fieldsFor(n, schema);
            let pos = 0;
            const compact = !named && fields.some(f => f.name in inputs) &&
                fields.filter(f => !(f.name in inputs)).length === values.length;
            for (let i=0; i<fields.length; i++) {
                const {name,type,optional,control:hasControl,branches} = fields[i];
                if ((compact || named) && name in inputs) continue;
                const v = named ? named[name] : values[pos++];
                if (!named && (name === 'seed' || name === 'noise_seed' || hasControl) && control.has(values[pos])) pos++;
                if (name in inputs) continue;
                if (v == null && (optional || name === 'device')) continue;
                if (v == null || typeof v === 'object' ||
                    ((['INT','FLOAT'].includes(type) || (core.has(n.type) && /^(noise_seed|seed|steps|cfg|denoise|width|height|batch_size|start_at_step|end_at_step)$/.test(name))) && !Number.isFinite(v)) ||
                    (type === 'BOOLEAN' && typeof v !== 'boolean') ||
                    (type === 'STRING' && typeof v !== 'string')) fail('Cannot map ' + n.type + ' #' + id + ' · ' + name + '.');
                inputs[name] = v;
                if (branches) {
                    const branch = branches.find(b=>b.key===v);
                    if (!branch) fail('Unknown option for ' + n.type + ' · ' + name + '.');
                    fields.splice(i+1,0,...widgetFields({input:branch.inputs},name+'.'));
                }
            }
            // VideoHelperSuite adds encoder widgets to the selected format at runtime.
            if (named && n.type === 'VHS_VideoCombine') {
                for (const [k,v] of Object.entries(named)) {
                    if (!(k in inputs) && k !== 'videopreview' && ['string','number','boolean'].includes(typeof v)) inputs[key(k)] = v;
                }
            }
            if (!named && pos < values.length && !['LoadImage','LoadImageMask','LoadVideo','PreviewImage'].includes(n.type)) fail('Extra widgets on ' + n.type + ' #' + id + '.');
            result[id] = {class_type:n.type,inputs,_meta:{title:typeof n.title === 'string' && n.title || n.type}};
        }
        for (const n of Object.values(result)) {
            const neg = n.inputs.negative;
            if (Array.isArray(neg) && result[neg[0]]?._meta.title === 'CLIPTextEncode') result[neg[0]]._meta.title = 'Negative prompt';
        }
        return api(result);
    }

    function starter(kind, checkpoint, sampler, scheduler) {
        const size = kind === 'xl' ? 1024 : 512;
        const edit = kind === 'edit';
        const node = (class_type, inputs, title = class_type) => ({class_type,inputs,_meta:{title}});
        return {
            1: node('CheckpointLoaderSimple',{ckpt_name:checkpoint}),
            2: node('CLIPTextEncode',{clip:['1',1],text:'A red sailboat on a quiet lake at sunrise, soft morning mist'},'Prompt'),
            3: node('CLIPTextEncode',{clip:['1',1],text:''},'Negative prompt'),
            4: edit ? node('VAEEncode',{pixels:['8',0],vae:['1',2]}) : node('EmptyLatentImage',{width:size,height:size,batch_size:1}),
            5: node('KSampler',{model:['1',0],positive:['2',0],negative:['3',0],latent_image:['4',0],
                seed:42,steps:24,cfg:7,sampler_name:sampler,scheduler,denoise:edit ? 0.55 : 1}),
            6: node('VAEDecode',{samples:['5',0],vae:['1',2]}),
            7: node('SaveImage',{images:['6',0],filename_prefix:'Resolver'}),
            ...(edit ? {8:node('LoadImage',{image:''})} : {})
        };
    }
    return {api,convert,starter};
})();
