/* =========================================
   RESOLVER COMFY ENGINE (SPA INTEGRATED)
   ========================================= */

// Renamed globals to avoid conflict with main app
let comfyBaseUrl = "http://127.0.0.1:8188";
let comfySocket = null;
let comfyClientId = crypto.randomUUID();
let comfyLoadedWorkflow = null; 
let comfyInputMap = {};
let comfyNodeIds = new Map();
// Find this line at the top
let comfyServerLists = { checkpoints: [], loras: [], vaes: [], clips: [], unets: [], samplers: [], schedulers: [] };

// Sanitises workflow node ids/fields (untrusted JSON) into deterministic DOM-safe ids.
function safeId(s) {
    return String(s).replace(/[^a-zA-Z0-9]/g, char => `-${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function comfyNodeForControl(controlId) {
    const nodeId = comfyNodeIds.get(controlId);
    return nodeId === undefined ? null : comfyLoadedWorkflow?.[nodeId];
}

// Unique ids for dynamically built switches so each label's for= points at its own switch.
let comfySwitchSeq = 0;
function nextComfySwitchId() { return 'comfy_sw_' + (++comfySwitchSeq); }

let comfyActiveRun = null;
let isComfySelectionMode = false; // Tracks if we are selecting images
let selectedComfyImages = new Map(); // Stores DOM Element -> URL

let selectedTemplates = new Set();
let isTmplSelectionMode = false;

let originalInpHtml = null;

let comfyReconnectAttempts = 0;
let comfyReconnectTimer = null;
const MAX_RECONNECT_DELAY = 30000; // Cap delay at 30 seconds

// --- COMFY EDITOR STATE ---
var isComfyMaskingMode = false;
var comfyMaskTargetNodeId = null;



// --- 1. CONNECTION & SETUP ---

function connectToComfy() {
    const configured = typeof buildComfyUrl === 'function' ? buildComfyUrl() : '';
    const manual = document.getElementById('comfyHostInput')?.value;
    const address = (configured || manual || localStorage.getItem('comfyHost') || '127.0.0.1:8188').trim();

    try {
        const url = new URL(/^https?:\/\//i.test(address) ? address : `http://${address}`);
        const baseUrl = url.origin + url.pathname.replace(/\/+$/, '');
        if (baseUrl === comfyBaseUrl && comfySocket &&
            (comfySocket.readyState === WebSocket.CONNECTING || comfySocket.readyState === WebSocket.OPEN)) return;

        clearTimeout(comfyReconnectTimer);
        if (comfySocket) {
            comfySocket.onclose = null;
            comfySocket.onmessage = null;
            comfySocket.close();
        }
        updateComfyStatus('connecting');
        if (comfyActiveRun) finishComfyRun(comfyActiveRun, 'DISCONNECTED');

        const socket = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/ws?clientId=${comfyClientId}`);
        comfyBaseUrl = baseUrl;
        comfySocket = socket;
        socket.binaryType = 'arraybuffer';

        socket.onopen = async () => {
            if (socket !== comfySocket) return;
            updateComfyStatus('connected');
            comfyReconnectAttempts = 0;
            await Promise.all([
                fetchComfyList('CheckpointLoaderSimple', 'ckpt_name', 'checkpoints', socket),
                fetchComfyList('LoraLoader', 'lora_name', 'loras', socket),
                fetchComfyList('VAELoader', 'vae_name', 'vaes', socket),
                fetchComfyList('CLIPLoader', 'clip_name', 'clips', socket),
                fetchComfyList('UNETLoader', 'unet_name', 'unets', socket),
                fetchComfyList('KSampler', 'sampler_name', 'samplers', socket),
                fetchComfyList('KSampler', 'scheduler', 'schedulers', socket)
            ]);
            if (socket === comfySocket && comfyLoadedWorkflow) buildComfyUI(comfyLoadedWorkflow);
        };

        socket.onclose = () => {
            if (socket !== comfySocket) return;
            comfySocket = null;
            updateComfyStatus('disconnected');
            if (comfyActiveRun?.socket === socket) finishComfyRun(comfyActiveRun, 'DISCONNECTED');
            const delay = Math.min(1000 * Math.pow(2, comfyReconnectAttempts), MAX_RECONNECT_DELAY);
            comfyReconnectTimer = setTimeout(() => {
                comfyReconnectAttempts++;
                connectToComfy();
            }, delay);
        };

        socket.onmessage = event => {
            if (socket === comfySocket) handleComfyMessage(event);
        };
    } catch (error) {
        console.warn('[ComfyUI] Could not connect:', error);
        updateComfyStatus('disconnected');
    }
}

function comfyImageUrl(filename, type, subfolder = '', bustCache = false, baseUrl = comfyBaseUrl) {
    const query = new URLSearchParams({ filename, type, subfolder });
    if (bustCache) query.set('t', Date.now());
    return `${baseUrl}/view?${query}`;
}

function updateComfyStatus(status) {
    const btn = document.getElementById('comfyConnectBtn');
    if(!btn) return;

    // Reset classes
    btn.classList.remove('connecting', 'active');

    if (status === 'connected') {
        // Connected: Purple Neon Glow
        btn.classList.add('active');
        btn.innerHTML = `<i data-lucide="zap"></i> CONNECTED`;
        if (comfyLoadedWorkflow && !comfyActiveRun) {
            document.getElementById('comfyQueueBtn').disabled = false;
        }
    } else if (status === 'connecting') {
        // Connecting: Green Pulse
        btn.classList.add('connecting');
        btn.innerHTML = `<i data-lucide="loader-2" class="spin"></i> CONNECTING...`;
    } else {
        // Disconnected: Standard Grey
        btn.innerHTML = `<i data-lucide="plug"></i> CONNECT`;
        if(document.getElementById('comfyQueueBtn')) document.getElementById('comfyQueueBtn').disabled = true;
    }
    
    if(window.lucide) lucide.createIcons();
}

async function fetchComfyList(nodeType, inputName, targetList, socket) {
    try {
        const res = await fetch(`${comfyBaseUrl}/object_info/${nodeType}`);
        if (!res.ok) return;
        const data = await res.json();
        if (socket !== comfySocket) return;
        const inputs = data[nodeType].input.required;
        
        if (inputs[inputName] && Array.isArray(inputs[inputName][0])) {
            comfyServerLists[targetList] = inputs[inputName][0];
        }
    } catch (e) {
        // console.warn(`Skipping ${nodeType} fetch`);
    }
}

// --- 2. WORKFLOW PARSER & PERSISTENCE ---

function loadWorkflowFile(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const jsonStr = e.target.result;
            comfyLoadedWorkflow = JSON.parse(jsonStr);
            const fileName = file.name.toUpperCase();
            
            // Update UI
            document.getElementById('comfyLoadedFileName').innerText = fileName;
            buildComfyUI(comfyLoadedWorkflow);
            
            // 1. Save Base Template
            saveComfySession(fileName, jsonStr);
            saveTemplateToDB(fileName, jsonStr);
            
            // 2. FORCE SAVE SNAPSHOT (Fixes the issue)
            // This ensures restoreComfySession() finds this exact state immediately
            localStorage.setItem('bojro_comfy_snapshot', jsonStr);
            localStorage.setItem('bojro_comfy_snapshot_name', fileName);
            
            if (!comfyActiveRun && comfySocket?.readyState === WebSocket.OPEN) {
                document.getElementById('comfyQueueBtn').disabled = false;
            }
        } catch (err) {
            await window.appAlert("Invalid JSON: " + err.message, { title: 'Invalid JSON', danger: true });
        }
    };
    reader.readAsText(file);
}

function saveComfySession(filename, jsonStr) {
    localStorage.setItem('bojro_comfy_template_name', filename);
    localStorage.setItem('bojro_comfy_template_json', jsonStr);
}

function restoreComfySession() {
    const snapshot = localStorage.getItem('bojro_comfy_snapshot');
    const snapshotName = localStorage.getItem('bojro_comfy_snapshot_name');

    if (snapshot && snapshotName) {
        try {
            comfyLoadedWorkflow = JSON.parse(snapshot);
            const label = document.getElementById('comfyLoadedFileName');
            if(label) label.innerText = snapshotName;
            
            buildComfyUI(comfyLoadedWorkflow);
            console.log("Restored Snapshot:", snapshotName);
            return;
        } catch(e) {
            console.warn("Snapshot corrupted, ignoring...");
        }
    }

    const savedName = localStorage.getItem('bojro_comfy_template_name');
    const savedJson = localStorage.getItem('bojro_comfy_template_json');
    
    if (savedName && savedJson) {
        try {
            comfyLoadedWorkflow = JSON.parse(savedJson);
            const label = document.getElementById('comfyLoadedFileName');
            if(label) label.innerText = savedName;
            buildComfyUI(comfyLoadedWorkflow);
        } catch(e) { console.warn(e); }
    }
}

async function unloadComfyTemplate() {
    if (await window.appConfirm("Unload current template?", { title: 'Unload Template', okText: 'UNLOAD' })) {
        localStorage.removeItem('bojro_comfy_template_name');
        localStorage.removeItem('bojro_comfy_template_json');
        localStorage.removeItem('bojro_comfy_snapshot');
        localStorage.removeItem('bojro_comfy_snapshot_name');
        
        comfyLoadedWorkflow = null;
        comfyInputMap = {};
        comfyNodeIds.clear();
        
        const container = document.getElementById('comfy-dynamic-controls');
        if(container) container.innerHTML = '';
        
        const label = document.getElementById('comfyLoadedFileName');
        if(label) label.innerText = "NO TEMPLATE LOADED";
        
        const btn = document.getElementById('comfyQueueBtn');
        if(btn) btn.disabled = true;
    }
}

function buildComfyUI(workflow) {
    const container = document.getElementById('comfy-dynamic-controls');
    if(!container) return;
    
    container.innerHTML = ''; 
    comfyInputMap = {};
    // Controls use unique DOM keys while the original IDs stay in the workflow and its snapshots.
    comfyNodeIds = new Map(Object.keys(workflow).map(nodeId => [safeId(nodeId), nodeId]));

    // 1. Create the "Resources" box (Persistent State)
    const resState = getCollapseClass('resources'); 
    let resourceBox = document.createElement('div');
    resourceBox.className = 'glass-box';
    resourceBox.style.borderLeft = '4px solid var(--accent-secondary)';
    resourceBox.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, 'resources')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <label style="font-size:12px; color:var(--accent-secondary); font-weight:900;">💾 MODELS & RESOURCES</label>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        <div id="comfy-resource-content" class="col ${resState}" style="gap:15px;"></div>
    `;
    let resourceContent = resourceBox.querySelector('#comfy-resource-content');
    let hasResources = false;

    // 2. Create the "Extra Nodes" box (Always Collapsed by Default)
    // We hardcode 'hidden' and the rotation (-90deg) so it starts closed.
    // The onclick toggles it visually but does NOT save to localStorage.
    let extrasBox = document.createElement('div');
    extrasBox.className = 'glass-box';
    extrasBox.style.marginTop = '15px';
    extrasBox.style.borderLeft = '4px solid #777';
    extrasBox.innerHTML = `
        <div class="row" onclick="const c=this.nextElementSibling; c.classList.toggle('hidden'); const i=this.querySelector('svg'); if(i) i.style.transform = c.classList.contains('hidden') ? 'rotate(-90deg)' : 'rotate(0deg)';" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <label style="font-size:12px; color:#ccc; font-weight:900;">🔧 EXTRA NODES</label>
            <i data-lucide="chevron-down" size="14" style="transition: transform 0.2s; transform: rotate(-90deg);"></i>
        </div>
        <div id="comfy-extras-content" class="col hidden" style="gap:15px;"></div>
    `;
    let extrasContent = extrasBox.querySelector('#comfy-extras-content');
    let hasExtras = false;

    // Sort nodes to keep order consistent
    const nodeIds = Object.keys(workflow).sort((a,b) => parseInt(a) - parseInt(b));

    for (const nodeId of nodeIds) {
        const node = workflow[nodeId];
        const type = node.class_type;
        const title = node._meta ? node._meta.title : type;

        // --- SPECIAL: Power Lora Loader (rgthree) ---
        if (type === 'Power Lora Loader (rgthree)') {
            createPowerLora(container, nodeId, node.inputs, title);
        }

        // --- A. RESOURCE NODES ---
        else if (type.includes('CheckpointLoader')) {
            addComfyDropdown(resourceContent, nodeId, 'ckpt_name', 'CHECKPOINT', comfyServerLists.checkpoints, node.inputs.ckpt_name);
            hasResources = true;
        }
        else if (type.includes('LoraLoader')) {
            addComfyLora(resourceContent, nodeId, title, node.inputs);
            hasResources = true;
        }
        else if (type.includes('VAELoader')) {
            addComfyDropdown(resourceContent, nodeId, 'vae_name', 'VAE', comfyServerLists.vaes, node.inputs.vae_name);
            hasResources = true;
        }
        else if (type.includes('CLIPLoader')) {
            addComfyDropdown(resourceContent, nodeId, 'clip_name', 'CLIP / TE', comfyServerLists.clips, node.inputs.clip_name);
            hasResources = true;
        }
        else if (type.includes('UNETLoader')) {
            addComfyDropdown(resourceContent, nodeId, 'unet_name', 'UNET', comfyServerLists.unets, node.inputs.unet_name);
            hasResources = true;
        }
        
        // --- B. STANDARD NODES (Main UI) ---
        else if (type === 'KSampler' || type === 'KSamplerAdvanced') {
            createComfySampler(container, nodeId, node.inputs, title);
        }
        else if (type === 'CLIPTextEncode') {
            createComfyText(container, nodeId, node.inputs, title);
        }
        else if (type === 'LoadImage') {
            createComfyImageUpload(container, nodeId, node.inputs, title);
        }
        else if (type === 'EmptyLatentImage' || type === 'EmptySD3LatentImage') {
            createComfyResolution(container, nodeId, node.inputs, title);
        }
        
        // --- C. GENERIC FALLBACK (To Extras Box) ---
        else {
            // We append to extrasContent, not the main container
            createGenericNode(extrasContent, nodeId, node.inputs, title);
            hasExtras = true;
        }
    }

    // Insert Boxes at the top or bottom
    if (hasResources) container.insertBefore(resourceBox, container.firstChild);
    
    // Append the Extras box at the very end
    if (hasExtras) container.appendChild(extrasBox);
    
    if(window.lucide) lucide.createIcons();
    // Styled triggers for the dropdowns just built (modelpicker.js).
    if (typeof initModelPickers === 'function') initModelPickers();
}

// --- 3. UI GENERATORS (Namespaced & Collapsible) ---

function addComfyDropdown(parent, nodeId, fieldName, label, listData, currentVal) {
    const uid = `in_${safeId(nodeId)}_${safeId(fieldName)}`;
    const options = listData && listData.length > 0
        ? listData.map(f => `<option value="${escapeHtmlAttr(f)}" ${f === currentVal ? 'selected' : ''}>${escapeHtmlAttr(f)}</option>`).join('')
        : `<option value="${escapeHtmlAttr(currentVal)}">${escapeHtmlAttr(currentVal)}</option>`;

    const div = document.createElement('div');
    div.className = 'col';
    div.innerHTML = `
        <div class="row" style="justify-content:space-between">
            <label>${escapeHtmlAttr(label)} <span style="opacity:0.5; font-weight:400;">#${escapeHtmlAttr(nodeId)}</span></label>
        </div>
        <select id="${uid}" onchange="updateComfyValue('${safeId(nodeId)}', ${escapeHtmlAttr(JSON.stringify(fieldName))}, this.value)" style="border-left: 2px solid var(--accent-secondary);">
            ${options}
        </select>
        <button type="button" class="model-picker-trigger hidden" data-target="${uid}" data-kind="option" data-modal-title="${escapeHtmlAttr(label)}" onclick="openModelPicker(this)"><span class="model-picker-trigger-primary"></span><span class="model-picker-trigger-subtitle hidden"></span></button>
    `;
    parent.appendChild(div);
    comfyInputMap[uid] = { nodeId, field: fieldName };
}

function addComfyLora(parent, nodeId, title, inputs) {
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'background:rgba(255,255,255,0.03); padding:8px; border-radius:8px; border:1px solid var(--border-color); margin-bottom:10px;';
    
    const listData = comfyServerLists.loras;
    const currentVal = inputs.lora_name;
    const options = listData && listData.length > 0
        ? listData.map(f => `<option value="${escapeHtmlAttr(f)}" ${f === currentVal ? 'selected' : ''}>${escapeHtmlAttr(f)}</option>`).join('')
        : `<option value="${escapeHtmlAttr(currentVal)}">${escapeHtmlAttr(currentVal)}</option>`;

    // Use model strength as the initial display value
    const initialStrength = inputs.strength_model || 1.0;
    const uid = `in_${safeId(nodeId)}_strength`;

    wrapper.innerHTML = `
        <div class="row" style="justify-content:space-between; margin-bottom:5px;">
            <label style="color:var(--accent-secondary); display:block;">🧩 LORA <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span></label>
            <div class="row" style="gap:5px;">
                <button onclick="window.setComfyLoraStrength('${safeId(nodeId)}', 1.0, this)" title="Max Strength"
                    style="background:rgba(76, 175, 80, 0.2); color:#4CAF50; border:1px solid rgba(76, 175, 80, 0.3); width:24px; height:24px; padding:0; display:flex; align-items:center; justify-content:center; border-radius:4px;">
                    <i data-lucide="check" size="14"></i>
                </button>
                <button onclick="window.setComfyLoraStrength('${safeId(nodeId)}', 0.0, this)" title="Disable"
                    style="background:rgba(244,67,54,0.2); color:#f44336; border:1px solid rgba(244,67,54,0.3); width:24px; height:24px; padding:0; display:flex; align-items:center; justify-content:center; border-radius:4px;">
                    <i data-lucide="x" size="14"></i>
                </button>
            </div>
        </div>

        <select id="in_${safeId(nodeId)}_lora_name" onchange="updateComfyValue('${safeId(nodeId)}', 'lora_name', this.value)" style="margin-bottom:8px;">
            ${options}
        </select>
        <div style="margin-bottom:8px;"><button type="button" class="model-picker-trigger hidden" data-target="in_${safeId(nodeId)}_lora_name" data-kind="option" data-modal-title="Select LoRA" onclick="openModelPicker(this)"><span class="model-picker-trigger-primary"></span><span class="model-picker-trigger-subtitle hidden"></span></button></div>

        <div class="col">
            <div class="row" style="justify-content:space-between">
                <label>Strength</label>
                <span id="val_${uid}" style="font-family:monospace; font-size:10px; color:var(--accent-primary)">${escapeHtmlAttr(initialStrength)}</span>
            </div>
            <input type="range" class="orange-slider" id="${uid}" min="0" max="2" step="0.1" value="${escapeHtmlAttr(initialStrength)}"
                oninput="
                    document.getElementById('val_${uid}').innerText = this.value; 
                    updateComfyValue('${safeId(nodeId)}', 'strength_model', this.value);
                    updateComfyValue('${safeId(nodeId)}', 'strength_clip', this.value);
                ">
        </div>
    `;
    
    comfyInputMap[`in_${safeId(nodeId)}_lora_name`] = { nodeId, field: 'lora_name' };
    parent.appendChild(wrapper);
    if(window.lucide) lucide.createIcons();
}

// --- GENERIC NODE BUILDER (The Catch-All) ---
function createGenericNode(parent, nodeId, inputs, title) {
    const wrapper = document.createElement('div');
    wrapper.className = 'glass-box node-group';
    // Grey border to distinguish "Generic" nodes from "Special" ones
    wrapper.style.borderLeft = '4px solid #777'; 

    // safeId keeps this key consistent with toggleCollapse().
    const collapseKey = 'node_' + safeId(nodeId);
    const state = getCollapseClass(collapseKey);

    wrapper.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, '${collapseKey}')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <div class="node-header" style="margin:0; color:#ccc"><span>⚙️ ${escapeHtmlAttr(title)}</span> <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span></div>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        <div class="col ${state}" style="gap:10px;"></div>
    `;
    
    const content = wrapper.querySelector('.col');

    // Loop through every input in the node
    for (const [key, val] of Object.entries(inputs)) {
        // SKIP CONNECTIONS: If value is an array like ["55", 0], it's a wire, not a user setting.
        if (Array.isArray(val)) continue;

        const fieldArg = escapeHtmlAttr(JSON.stringify(key));
        
        // 1. Handle BOOLEANS (Checkboxes)
        if (typeof val === 'boolean') {
            const row = document.createElement('div');
            row.className = 'row';
            row.style.justifyContent = 'space-between';
            const swId = nextComfySwitchId();
            row.innerHTML = `
                <label for="${swId}">${escapeHtmlAttr(key)}</label>
                <input type="checkbox" id="${swId}" class="bojro-switch" ${val ? 'checked' : ''} 
                    onchange="updateComfyValue('${safeId(nodeId)}', ${fieldArg}, this.checked)">
            `;
            content.appendChild(row);
        }
        
        // 2. Handle NUMBERS & STRINGS
        else {
            const isNumber = typeof val === 'number';
            const inputType = isNumber ? 'number' : 'text';
            const stepAttr = isNumber ? 'step="any"' : ''; // Allow decimals
            
            const div = document.createElement('div');
            div.className = 'col';
            div.innerHTML = `
                <label style="opacity:0.7; font-size:10px; margin-bottom:2px;">${escapeHtmlAttr(key)}</label>
                <input type="${inputType}" ${stepAttr} value="${escapeHtmlAttr(val)}" style="width:100%; background:rgba(0,0,0,0.2); border:1px solid var(--border-color); padding:6px; border-radius:4px; color:white;"
                    onchange="updateComfyValue('${safeId(nodeId)}', ${fieldArg}, this.value)">
            `;
            content.appendChild(div);
        }
    }

    parent.appendChild(wrapper);
}

// --- NEW: COLLAPSIBLE POWER LORA ---
function createPowerLora(parent, nodeId, inputs, title) {
    const wrapper = document.createElement('div');
    wrapper.className = 'glass-box node-group';
    wrapper.style.borderLeft = '4px solid #ab47bc'; 

    // safeId keeps this key consistent with toggleCollapse().
    const collapseKey = 'node_' + safeId(nodeId);
    const state = getCollapseClass(collapseKey);
    const slotsId = `power_slots_${safeId(nodeId)}`;

    wrapper.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, '${collapseKey}')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <div class="node-header" style="margin:0; color:#ab47bc"><span>⚡ ${escapeHtmlAttr(title)}</span> <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span></div>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        <div id="${slotsId}" class="col ${state}" style="gap:10px;"></div>
    `;
    
    const slotsContainer = wrapper.querySelector(`#${slotsId}`);

    const keys = Object.keys(inputs).filter(k => k.startsWith('lora_')).sort();
    keys.forEach(key => {
        renderPowerLoraSlot(slotsContainer, nodeId, key, inputs[key]);
    });

    const addBtn = document.createElement('button');
    addBtn.className = 'btn-small dashed';
    addBtn.innerText = "+ ADD LORA SLOT";
    addBtn.style.marginTop = "5px";
    addBtn.onclick = () => addPowerLoraSlot(nodeId);
    
    slotsContainer.appendChild(addBtn);
    parent.appendChild(wrapper);
}

function renderPowerLoraSlot(container, nodeId, key, data) {
    const div = document.createElement('div');
    div.className = 'col';
    div.style.cssText = "background:rgba(255,255,255,0.05); padding:10px; border-radius:8px; margin-bottom:8px; border:1px solid var(--border-color);";
    
    const loraList = comfyServerLists.loras || [];
    const options = loraList.length > 0 
        ? loraList.map(f => `<option value="${escapeHtmlAttr(f)}" ${f === data.lora ? 'selected' : ''}>${escapeHtmlAttr(f)}</option>`).join('')
        : `<option value="${escapeHtmlAttr(data.lora)}">${escapeHtmlAttr(data.lora)}</option>`;
    const valId = `val_${safeId(nodeId)}_${safeId(key)}`;
    const fieldArg = escapeHtmlAttr(JSON.stringify(key));
    const enabledSwId = nextComfySwitchId();

    div.innerHTML = `
        <div class="row" style="justify-content:space-between; margin-bottom:5px; align-items:center;">
            <label style="color:var(--text-main); font-weight:900; margin:0;">${escapeHtmlAttr(key.toUpperCase().replace('_', ' '))}</label>
            
            <div class="row" style="width:auto; gap:8px; align-items:center;">
                <label for="${enabledSwId}" style="margin:0; font-size:var(--fs-small);">ENABLED</label>
                <input type="checkbox" id="${enabledSwId}" class="bojro-switch" 
                    ${data.on ? 'checked' : ''} 
                    onchange="updateComfyValue('${safeId(nodeId)}', ${fieldArg}, this.checked, 'on')">
                
                <button onclick="removePowerLoraSlot('${safeId(nodeId)}', ${fieldArg}, this)"
                    style="background:rgba(244,67,54,0.2); color:#f44336; border:1px solid rgba(244,67,54,0.3); width:24px; height:24px; padding:0; display:flex; align-items:center; justify-content:center; border-radius:4px;">
                    <i data-lucide="trash-2" size="14"></i>
                </button>
            </div>
        </div>

        <select id="${valId}_lora" onchange="updateComfyValue('${safeId(nodeId)}', ${fieldArg}, this.value, 'lora')" style="margin-bottom:8px;">
            ${options}
        </select>
        <div style="margin-bottom:8px;"><button type="button" class="model-picker-trigger hidden" data-target="${valId}_lora" data-kind="option" data-modal-title="Select LoRA" onclick="openModelPicker(this)"><span class="model-picker-trigger-primary"></span><span class="model-picker-trigger-subtitle hidden"></span></button></div>

        <div class="row" style="justify-content:space-between">
            <label>Strength</label>
            <span id="${valId}" style="font-family:monospace; font-size:10px; color:var(--accent-primary)">${escapeHtmlAttr(data.strength)}</span>
        </div>
        <input type="range" class="orange-slider" min="0" max="2" step="0.1" value="${escapeHtmlAttr(data.strength)}"
            oninput="document.getElementById('${valId}').innerText = this.value; updateComfyValue('${safeId(nodeId)}', ${fieldArg}, this.value, 'strength')">
    `;
    
    container.appendChild(div);
    if (typeof initModelPickers === 'function') initModelPickers();
}

async function removePowerLoraSlot(controlId, key, btn) {
    const node = comfyNodeForControl(controlId);
    if (!(await window.appConfirm("Delete this LoRA slot?", { title: 'Delete LoRA Slot', okText: 'DELETE', danger: true }))) return;
    
    if (!node?.inputs || node !== comfyNodeForControl(controlId)) return;
    delete node.inputs[key];
    
    // 2. Update UI: Remove the visual box instantly
    const slotDiv = btn.closest('.col'); // Finds the wrapper div we created in render
    if(slotDiv) slotDiv.remove();
    
    // 3. Save Persistence (So it stays deleted on reload)
    localStorage.setItem('bojro_comfy_snapshot', JSON.stringify(comfyLoadedWorkflow));
    const currentName = document.getElementById('comfyLoadedFileName').innerText;
    localStorage.setItem('bojro_comfy_snapshot_name', currentName);
    
    // 4. Refresh icons
    if(window.lucide) lucide.createIcons();
}

function addPowerLoraSlot(nodeId) {
    const node = comfyLoadedWorkflow[nodeId];
    if (!node || !node.inputs) return;

    const existingKeys = Object.keys(node.inputs).filter(k => k.startsWith('lora_'));
    let maxIdx = 0;
    existingKeys.forEach(k => {
        const num = parseInt(k.split('_')[1]);
        if (num > maxIdx) maxIdx = num;
    });
    const newKey = `lora_${maxIdx + 1}`;
    const defaultLora = comfyServerLists.loras[0] || "None";
    
    node.inputs[newKey] = { "on": true, "lora": defaultLora, "strength": 1.0 };
    updateComfyValue(safeId(nodeId), newKey, 1.0, 'strength');
    
    // Append to UI without rebuilding everything
    const container = document.getElementById(`power_slots_${safeId(nodeId)}`);
    if (container) {
        // Insert before the "Add Button" (last child)
        const btn = container.lastElementChild;
        renderPowerLoraSlot(container, nodeId, newKey, node.inputs[newKey]);
        container.appendChild(btn); // Move button to bottom
    }
}

// --- NEW: COLLAPSIBLE SAMPLER ---
function createComfySampler(parent, nodeId, inputs, title) {
    const wrapper = document.createElement('div');
    wrapper.className = 'glass-box node-group';
    
    const collapseKey = 'node_' + safeId(nodeId);
    const state = getCollapseClass(collapseKey);

    wrapper.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, '${collapseKey}')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <div class="node-header" style="margin:0;"><span>🎛️ ${escapeHtmlAttr(title)}</span> <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span></div>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        <div class="col ${state}"></div>
    `;
    const content = wrapper.querySelector('.col');

    if (inputs.sampler_name !== undefined) addComfyDropdown(content, nodeId, 'sampler_name', 'Sampler', comfyServerLists.samplers, inputs.sampler_name);
    if (inputs.scheduler !== undefined) addComfyDropdown(content, nodeId, 'scheduler', 'Schedule', comfyServerLists.schedulers, inputs.scheduler);

    if (inputs.steps !== undefined) addComfySlider(content, nodeId, 'steps', 'Steps', inputs.steps, 1, 100, 1);
    if (inputs.cfg !== undefined) addComfySlider(content, nodeId, 'cfg', 'CFG Scale', inputs.cfg, 1, 20, 0.5);
    if (inputs.denoise !== undefined) addComfySlider(content, nodeId, 'denoise', 'Denoise', inputs.denoise, 0, 1, 0.01);

    if (inputs.seed !== undefined && !Array.isArray(inputs.seed)) addComfySeed(content, nodeId, 'seed', inputs.seed);

    parent.appendChild(wrapper);
}

// --- NEW: COLLAPSIBLE TEXT ---
function createComfyText(parent, nodeId, inputs, title) {
    const isNeg = title.toLowerCase().includes('negative') || title.toLowerCase().includes('neg');
    const color = isNeg ? '#f44336' : 'var(--success)';
    
    const wrapper = document.createElement('div');
    wrapper.className = 'glass-box node-group';
    wrapper.style.borderLeftColor = color;
    
    const collapseKey = 'node_' + safeId(nodeId);
    const state = getCollapseClass(collapseKey);
    const textId = `in_${safeId(nodeId)}_text`;

    wrapper.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, '${collapseKey}')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <div class="node-header" style="margin:0; color:${color}">
                <span>${isNeg ? '🛡️ NEGATIVE' : '✨ PROMPT'}</span> <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span>
            </div>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        <div class="col ${state}">
            <textarea id="${textId}" rows="${isNeg ? 2 : 5}" oninput="updateComfyValue('${safeId(nodeId)}', 'text', this.value)">${escapeHtmlAttr(inputs.text)}</textarea>
        </div>
    `;
    parent.appendChild(wrapper);
    comfyInputMap[textId] = { nodeId, field: 'text' };
}

// --- NEW: COLLAPSIBLE RESOLUTION ---
function createComfyResolution(parent, nodeId, inputs, title) {
    const wrapper = document.createElement('div');
    wrapper.className = 'glass-box node-group';
    
    const collapseKey = 'node_' + safeId(nodeId);
    const state = getCollapseClass(collapseKey);

    wrapper.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, '${collapseKey}')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <div class="node-header" style="margin:0;"><span>📐 RESOLUTION</span> <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span></div>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        <div class="col ${state}"></div>
    `;
    const content = wrapper.querySelector('.col');
    
    addComfySlider(content, nodeId, 'width', 'Width', inputs.width, 512, 2048, 64);
    addComfySlider(content, nodeId, 'height', 'Height', inputs.height, 512, 2048, 64);
    
    parent.appendChild(wrapper);
}

// --- NEW: COLLAPSIBLE IMAGE UPLOAD ---
function createComfyImageUpload(parent, nodeId, inputs, title) {
    const wrapper = document.createElement('div');
    wrapper.className = 'glass-box node-group';
    wrapper.style.padding = '10px';

    const safeNodeId = safeId(nodeId);
    const inputId = `file_${safeNodeId}`;
    const thumbId = `thumb_${safeNodeId}`;
    const labelId = `label_${safeNodeId}`;
    const placeholderId = `placeholder_${safeNodeId}`;
    const statusId = `status_${safeNodeId}`;
    const currentImgName = inputs.image || "No image selected";
    const currentImgUrl = inputs.image ? comfyImageUrl(inputs.image, 'input') : '';
    const displayStyle = currentImgUrl ? 'display:block;' : 'display:none;';

    const collapseKey = 'node_' + safeNodeId;
    const state = getCollapseClass(collapseKey);

    wrapper.innerHTML = `
        <div class="row" onclick="toggleCollapse(this, '${collapseKey}')" style="cursor:pointer; justify-content:space-between; margin-bottom:10px;">
            <div class="node-header" style="margin:0;"><span>🖼️ INPUT IMAGE</span> <span style="opacity:0.5">#${escapeHtmlAttr(nodeId)}</span></div>
            <i data-lucide="chevron-down" size="14"></i>
        </div>
        
        <div class="col ${state}">
            <div style="background:rgba(0,0,0,0.3); border-radius:8px; margin-bottom:10px; overflow:hidden; min-height:120px; display:flex; align-items:center; justify-content:center; border:1px solid var(--border-color);">
                <img id="${thumbId}" src="${escapeHtmlAttr(currentImgUrl)}" style="width:100%; height:auto; max-height:250px; object-fit:contain; ${displayStyle}" onerror="this.style.display='none'">
                <div id="${placeholderId}" style="color:var(--text-muted); font-size:10px; ${currentImgUrl ? 'display:none' : 'display:block'}">
                    <i data-lucide="image" size="24" style="opacity:0.5; margin-bottom:5px;"></i><br>NO IMAGE
                </div>
            </div>

            <input type="file" id="${inputId}" accept="image/*" class="hidden" onchange="uploadComfyImage('${safeNodeId}', '${inputId}')">
            
            <div class="row" style="background:var(--bg-input); padding:8px; border-radius:6px; margin-bottom:8px; align-items:center;">
                <i data-lucide="file" size="12" style="color:var(--text-muted); margin-right:6px;"></i>
                <span id="${labelId}" style="font-size:11px; font-family:monospace; color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtmlAttr(currentImgName)}</span>
            </div>

            <div class="row" style="gap:8px;">
                <button class="btn-small" onclick="document.getElementById('${inputId}').click()" style="flex:2; background:rgba(255,255,255,0.1);">
                    <i data-lucide="upload" size="12" style="margin-right:4px;"></i> UPLOAD
                </button>
                <button class="btn-small" onclick="startComfyMasking('${safeNodeId}')" style="flex:1; background:var(--accent-secondary); color:white;" title="Mask/Edit">
                    <i data-lucide="brush" size="12"></i>
                </button>
                <button class="btn-small" onclick="clearComfyImage('${safeNodeId}')" style="flex:0 0 32px; background:rgba(244,67,54,0.2); color:#f44336; padding:0; display:flex; align-items:center; justify-content:center; border:1px solid rgba(244,67,54,0.3);" title="Clear Image">
                    <i data-lucide="x" size="14"></i>
                </button>
            </div>
            <div id="${statusId}" style="font-size:var(--fs-small); color:var(--text-muted); margin-top:5px; text-align:right;"></div>
        </div>
    `;
    
    parent.appendChild(wrapper);
}

async function clearComfyImage(nodeId) {
    if (!(await window.appConfirm("Clear this image?", { title: 'Clear Image', okText: 'CLEAR', danger: true }))) return;

    // 1. Update Memory (Clear input)
    updateComfyValue(nodeId, 'image', '');

    // 2. Update UI Elements
    const thumbImg = document.getElementById(`thumb_${nodeId}`);
    const placeholder = document.getElementById(`placeholder_${nodeId}`);
    const labelSpan = document.getElementById(`label_${nodeId}`);
    const input = document.getElementById(`file_${nodeId}`);
    const status = document.getElementById(`status_${nodeId}`);

    if(thumbImg) {
        thumbImg.src = '';
        thumbImg.style.display = 'none';
    }
    if(placeholder) placeholder.style.display = 'block';
    if(labelSpan) labelSpan.innerText = "No image selected";
    if(input) input.value = ""; // Reset the file picker
    if(status) status.innerText = "";
}

function addComfySlider(parent, nodeId, field, label, val, min, max, step) {
    const uid = `in_${safeId(nodeId)}_${safeId(field)}`;
    const div = document.createElement('div');
    div.className = 'col';
    div.style.marginBottom = "8px";
    div.innerHTML = `
        <div class="row" style="justify-content:space-between">
            <label>${escapeHtmlAttr(label)}</label>
            <span id="val_${uid}" style="font-family:monospace; font-size:10px; color:var(--accent-primary)">${escapeHtmlAttr(val)}</span>
        </div>
        <input type="range" class="orange-slider" id="${uid}" min="${escapeHtmlAttr(min)}" max="${escapeHtmlAttr(max)}" step="${escapeHtmlAttr(step)}" value="${escapeHtmlAttr(val)}"
            oninput="document.getElementById('val_${uid}').innerText = this.value; updateComfyValue('${safeId(nodeId)}', ${escapeHtmlAttr(JSON.stringify(field))}, this.value)">
    `;
    parent.appendChild(div);
    comfyInputMap[uid] = { nodeId, field };
}

function addComfySeed(parent, nodeId, field, val) {
    const uid = `in_${safeId(nodeId)}_${safeId(field)}`;
    const div = document.createElement('div');
    div.className = 'col';
    div.innerHTML = `
        <div class="row" style="justify-content:space-between">
            <label>SEED</label>
            <button class="btn-icon" style="width:20px; height:20px;" onclick="randomizeComfySeed('${uid}')"><i data-lucide="dices" size="12"></i></button>
        </div>
        <input type="number" id="${uid}" value="${escapeHtmlAttr(val)}" onchange="updateComfyValue('${safeId(nodeId)}', ${escapeHtmlAttr(JSON.stringify(field))}, this.value)">
    `;
    parent.appendChild(div);
    comfyInputMap[uid] = { nodeId, field, type: 'int' };
}

// --- 4. EXECUTION ---

function updateComfyValue(controlId, field, value, nestedField) {
    const node = comfyNodeForControl(controlId);
    if (!node?.inputs) return;

    const inputs = nestedField === undefined ? node.inputs : node.inputs[field];
    const key = nestedField ?? field;
    if (!inputs) return;

    const originalValue = inputs[key];
    if (typeof originalValue === 'number') {
        value = Number.isInteger(originalValue) && !String(value).includes('.')
            ? parseInt(value, 10)
            : parseFloat(value);
    } else if (typeof originalValue === 'boolean') {
        value = value === true || value === 'true';
    }
    inputs[key] = value;

    localStorage.setItem('bojro_comfy_snapshot', JSON.stringify(comfyLoadedWorkflow));
    const currentName = document.getElementById('comfyLoadedFileName').innerText;
    localStorage.setItem('bojro_comfy_snapshot_name', currentName);
}

function randomizeComfySeed(uid) {
    const random = Math.floor(Math.random() * 1000000000000);
    document.getElementById(uid).value = random;
    const { nodeId, field } = comfyInputMap[uid];
    updateComfyValue(safeId(nodeId), field, random);
}

async function uploadComfyImage(nodeId, inputId) {
    const fileInput = document.getElementById(inputId);
    const statusSpan = document.getElementById(`status_${nodeId}`);
    const thumbImg = document.getElementById(`thumb_${nodeId}`);
    const placeholder = document.getElementById(`placeholder_${nodeId}`);
    const labelSpan = document.getElementById(`label_${nodeId}`);
    
    if (fileInput.files.length === 0) return;
    
    const file = fileInput.files[0];
    
    // Immediate UI update (Optimistic)
    if(labelSpan) labelSpan.innerText = file.name;

    const formData = new FormData();
    formData.append("image", file);
    formData.append("overwrite", "true");

    if(statusSpan) statusSpan.innerText = "UPLOADING...";

    try {
        const resp = await fetch(`${comfyBaseUrl}/upload/image`, {
            method: 'POST',
            body: formData
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        
        // 1. Update Memory
        updateComfyValue(nodeId, 'image', data.name);
        
        // 2. Update Status
        if(statusSpan) {
            statusSpan.innerText = "DONE";
            statusSpan.style.color = "var(--success)";
            setTimeout(() => statusSpan.innerText = "", 2000);
        }

        // 3. Update Visuals
        if (thumbImg) {
            thumbImg.src = comfyImageUrl(data.name, 'input', data.subfolder, true);
            thumbImg.style.display = 'block';
        }
        if (placeholder) placeholder.style.display = 'none';
        if (labelSpan) labelSpan.innerText = data.name;

    } catch (e) {
        await window.appAlert("Upload Failed: " + e, { title: 'Upload Failed', danger: true });
        if(statusSpan) statusSpan.innerText = "ERROR";
    }
}

async function queueComfyPrompt() {
    if (comfyActiveRun || !comfyLoadedWorkflow) return;
    if (!comfySocket || comfySocket.readyState !== WebSocket.OPEN) {
        await window.appAlert("Not Connected!");
        return;
    }

    const run = {
        socket: comfySocket,
        baseUrl: comfyBaseUrl,
        promptId: null,
        pendingMessages: [],
        outputs: [],
        started: false,
        previewActive: false,
        stopRequested: false
    };
    comfyActiveRun = run;
    if (isComfySelectionMode) toggleComfySelectionMode();

    const btn = document.getElementById('comfyQueueBtn');
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="spin"></i> RUNNING...`;
    document.getElementById('comfyProgressBar').style.width = '0%';
    document.getElementById('comfyProgressText').innerText = 'QUEUED';
    document.getElementById('comfyLivePreview').style.opacity = 0.3;
    if (window.lucide) lucide.createIcons();
    if (typeof updateBatchNotification === 'function') updateBatchNotification('ComfyUI: Generating...', true);

    try {
        await LlmMemory.beforeImage();
        if (run !== comfyActiveRun) return;
        if (run.stopRequested) return finishComfyRun(run, 'INTERRUPTED');
        const res = await fetch(`${run.baseUrl}/prompt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: comfyLoadedWorkflow, client_id: comfyClientId })
        });
        const data = await res.json().catch(() => null);
        if (run !== comfyActiveRun) return;
        if (!res.ok) {
            throw new Error(data?.error?.message || data?.error?.details || `HTTP ${res.status}`);
        }
        if (typeof data?.prompt_id !== 'string' || !data.prompt_id) {
            throw new Error('ComfyUI returned no prompt ID.');
        }

        run.promptId = data.prompt_id;
        // The WebSocket can deliver events before the HTTP queue response.
        for (const message of run.pendingMessages) handleComfyRunMessage(run, message);
        run.pendingMessages.length = 0;
        if (run.stopRequested && run === comfyActiveRun) await stopComfyPrompt(run);
    } catch (error) {
        if (run !== comfyActiveRun) return;
        finishComfyRun(run, 'ERROR');
        await window.appAlert(`Failed to queue: ${error.message}`, { title: 'Queue Failed', danger: true });
    }
}

async function interruptComfy() {
    const run = comfyActiveRun;
    if (!run || run.stopRequested) return;
    run.stopRequested = true;
    document.getElementById('comfyProgressText').innerText = 'STOPPING';
    if (run.promptId) await stopComfyPrompt(run);
}

async function stopComfyPrompt(run) {
    const post = async (path, body) => {
        const response = await fetch(`${run.baseUrl}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
    };

    try {
        if (!run.started) {
            await post('/queue', { delete: [run.promptId] });
            if (run !== comfyActiveRun) return;

            // A queued prompt may have started while the removal request was in flight.
            const response = await fetch(`${run.baseUrl}/queue`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const { queue_running } = await response.json();
            if (run !== comfyActiveRun) return;
            if (!queue_running.some(item => item[1] === run.promptId)) {
                finishComfyRun(run, 'INTERRUPTED');
                return;
            }
        }

        await post('/interrupt', { prompt_id: run.promptId });
    } catch (error) {
        if (run !== comfyActiveRun) return;
        run.stopRequested = false;
        document.getElementById('comfyProgressText').innerText = run.started ? 'RUNNING' : 'QUEUED';
        await window.appAlert(`Failed to stop: ${error.message}`, { title: 'Stop Failed', danger: true });
    }
}

// --- 5. HANDLER & SHARED GALLERY ---

let comfyPreviewUrl = null;

function releaseComfyPreview() {
    if (!comfyPreviewUrl) return;
    const img = document.getElementById('comfyLivePreview');
    if (img?.src === comfyPreviewUrl) {
        img.removeAttribute('src');
        img.style.opacity = 0.3;
    }
    URL.revokeObjectURL(comfyPreviewUrl);
    comfyPreviewUrl = null;
}

function handleComfyMessage(event) {
    const run = comfyActiveRun;
    if (!run) return;

    if (event.data instanceof ArrayBuffer) {
        // Legacy binary preview frames have an event code and an image-format code.
        if (!run.previewActive || event.data.byteLength <= 8) return;
        const header = new DataView(event.data, 0, 8);
        if (header.getUint32(0) !== 1) return;
        const type = header.getUint32(4) === 2 ? 'image/png' : 'image/jpeg';
        const img = document.getElementById('comfyLivePreview');
        if (!img) return;
        releaseComfyPreview();
        comfyPreviewUrl = URL.createObjectURL(new Blob([event.data.slice(8)], { type }));
        img.src = comfyPreviewUrl;
        img.style.opacity = 1.0;
        return;
    }

    let message;
    try {
        message = JSON.parse(event.data);
    } catch {
        return;
    }
    if (!message?.data?.prompt_id) return;
    if (!run.promptId) {
        run.pendingMessages.push(message);
        return;
    }
    handleComfyRunMessage(run, message);
}

function handleComfyRunMessage(run, { type, data }) {
    if (run !== comfyActiveRun) return;
    const matchesPrompt = data.prompt_id === run.promptId;
    if (type === 'execution_start' || type === 'progress' || (type === 'executing' && data.node !== null)) {
        run.previewActive = matchesPrompt;
        if (matchesPrompt) run.started = true;
    }
    if (!matchesPrompt) return;

    if (type === 'executed') {
        run.started = true;
        const image = data.output?.images?.[0];
        if (image?.filename) {
            const url = comfyImageUrl(image.filename, image.type || 'output', image.subfolder, false, run.baseUrl);
            run.outputs.push(url);
            const gallery = document.getElementById('comfyGalleryContainer');
            if (gallery) {
                const tile = document.createElement('div');
                tile.className = 'gallery-item';
                tile.innerHTML = `
                    <img src="${escapeHtmlAttr(url)}">
                    <div class="gallery-tag">OUTPUT ${gallery.children.length + 1}</div>
                `;
                tile.onclick = () => handleComfyItemClick(tile, url);
                gallery.appendChild(tile);
            }

            const preview = document.getElementById('comfyLivePreview');
            if (preview) {
                preview.src = url;
                preview.style.opacity = 1.0;
            }
            releaseComfyPreview();
        }
    } else if (type === 'progress') {
        const { value, max } = data;
        const bar = document.getElementById('comfyProgressBar');
        const text = document.getElementById('comfyProgressText');
        if (bar && max > 0) bar.style.width = `${(value / max) * 100}%`;
        if (text && !run.stopRequested) text.innerText = `STEP ${value} / ${max}`;
    } else if (type === 'execution_error') {
        finishComfyRun(run, 'ERROR');
        const details = String(data.exception_message || 'ComfyUI could not finish the workflow.').trim().slice(0, 240);
        window.appAlert(details, { title: 'ComfyUI Execution Error', danger: true });
    } else if (type === 'execution_interrupted') {
        finishComfyRun(run, 'INTERRUPTED');
    } else if (type === 'execution_success' || (type === 'executing' && data.node === null)) {
        finishComfyRun(run, 'COMPLETE');
    }
}

function finishComfyRun(run, status) {
    if (run !== comfyActiveRun) return;
    comfyActiveRun = null;
    releaseComfyPreview();

    const completed = status === 'COMPLETE';
    const bar = document.getElementById('comfyProgressBar');
    const text = document.getElementById('comfyProgressText');
    const btn = document.getElementById('comfyQueueBtn');
    if (bar) bar.style.width = completed ? '100%' : '0%';
    if (text) text.innerText = status;
    if (btn) {
        btn.disabled = status === 'DISCONNECTED' || !comfyLoadedWorkflow || comfySocket?.readyState !== WebSocket.OPEN;
        btn.innerHTML = `<i data-lucide="play"></i> GENERATE`;
    }
    if (window.lucide) lucide.createIcons();
    if (typeof stopProgressService === 'function') stopProgressService();

    if (completed) {
        if (typeof sendCompletionNotification === 'function') sendCompletionNotification('ComfyUI Generation Complete');
        const lastImage = run.outputs[run.outputs.length - 1];
        if (lastImage) {
            saveComfyToMainGallery(lastImage).catch(error => {
                window.appAlert(error.message, { title: 'Could Not Save ComfyUI Output', danger: true });
            });
        }
    }
}

async function saveComfyToMainGallery(url) {
    const blob = await fetchImageBlob(url);
    const savedId = await saveImageToDBInBackground(await comfyBlobDataUrl(blob));
    if (savedId == null) throw new Error('Could not save the image to History.');
}

function comfyBlobDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

// --- 6. UTILITIES: VIEW & FORCE DOWNLOAD ---

function viewComfyImage(url) {
    const modal = document.getElementById('fullScreenModal');
    const img = document.getElementById('fsImage');
    
    if (modal && img) {
        img.src = url;
        modal.classList.remove('hidden');
        
        // 1. Hide arrows (No navigation for strip images)
        const arrows = modal.querySelectorAll('.nav-arrow');
        arrows.forEach(el => el.style.display = 'none');
        
        // 2. Override Download Button for Cross-Origin logic
        const dlBtn = modal.querySelector('button[onclick="downloadCurrent()"]');
        if (dlBtn) {
            dlBtn.dataset.originalClick = dlBtn.getAttribute('onclick');
            dlBtn.removeAttribute('onclick');
            dlBtn.onclick = () => forceComfyDownload(url);
        }

        // 3. Setup cleanup (Restores normal gallery function)
        const closeBtn = modal.querySelector('.lightbox-controls button');
        if(closeBtn) {
            const cleanup = () => {
                arrows.forEach(el => el.style.display = ''); 
                
                if (dlBtn && dlBtn.dataset.originalClick) {
                    dlBtn.onclick = null;
                    dlBtn.setAttribute('onclick', dlBtn.dataset.originalClick);
                }
                
                closeBtn.removeEventListener('click', cleanup);
            };
            closeBtn.addEventListener('click', cleanup);
        }
    }
}

async function forceComfyDownload(url) {
    try {
        const blob = await fetchImageBlob(url);
        const dataUrl = await comfyBlobDataUrl(blob);

        if (window.Capacitor?.isNativePlatform?.() && typeof saveToMobileGallery === 'function') {
            await saveToMobileGallery(dataUrl, 'comfy');
            return;
        }

        const filename = await buildOutputFileName(dataUrl, 'comfy');
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.style.display = 'none';
        link.href = blobUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
            link.remove();
            URL.revokeObjectURL(blobUrl);
        }, 100);
    } catch (error) {
        await window.appAlert(error.message, { title: 'Download Error', danger: true });
    }
}

// --- 7. CLEAR UI ---
function clearComfyResults() {
    releaseComfyPreview();
    const gallery = document.getElementById('comfyGalleryContainer');
    if (gallery) gallery.innerHTML = "";
    
    const preview = document.getElementById('comfyLivePreview');
    if (preview) {
        preview.src = "";
        preview.style.opacity = 0.3;
    }
    
    const bar = document.getElementById('comfyProgressBar');
    if (bar) bar.style.width = "0%";
    
    const txt = document.getElementById('comfyProgressText');
    if (txt) txt.innerText = "IDLE";
    
    if (comfyActiveRun) comfyActiveRun.outputs.length = 0;
    
    // Force exit selection mode if active
    if(isComfySelectionMode) toggleComfySelectionMode();
}

// --- NEW SELECTION FUNCTIONS ---

function toggleComfySelectionMode() {
    isComfySelectionMode = !isComfySelectionMode;
    const gallery = document.getElementById('comfyGalleryContainer');
    const selectBtn = document.getElementById('comfySelectBtn');
    const saveBtn = document.getElementById('comfySaveSelectedBtn');

    // 1. Toggle the CSS class (This uses your new style.css rules)
    selectBtn.classList.toggle('active', isComfySelectionMode);
    
    // 2. Toggle the text
    selectBtn.innerText = isComfySelectionMode ? "CANCEL" : "SELECT";
    
    if (isComfySelectionMode) {
        gallery.classList.add('selection-mode');
        selectedComfyImages.clear();
        updateComfySelectionUI();
    } else {
        gallery.classList.remove('selection-mode');
        Array.from(gallery.children).forEach(el => el.classList.remove('selected'));
        saveBtn.classList.add('hidden');
    }
}

function handleComfyItemClick(element, url) {
    if (isComfySelectionMode) {
        // Use the DOM Element as the key (Always Unique)
        if (selectedComfyImages.has(element)) {
            // Deselect
            selectedComfyImages.delete(element);
            element.classList.remove('selected');
        } else {
            // Select
            selectedComfyImages.set(element, url);
            element.classList.add('selected');
        }
        updateComfySelectionUI();
    } else {
        // Standard View Mode (Fullscreen)
        viewComfyImage(url);
    }
}

function updateComfySelectionUI() {
    const saveBtn = document.getElementById('comfySaveSelectedBtn');
    const countSpan = document.getElementById('comfySelCount');
    
    countSpan.innerText = selectedComfyImages.size;
    
    // Only show SAVE button if at least 1 image is selected
    if (selectedComfyImages.size > 0) {
        saveBtn.classList.remove('hidden');
    } else {
        saveBtn.classList.add('hidden');
    }
}

async function saveSelectedComfyImages() {
    if (selectedComfyImages.size === 0) return;

    const btn = document.getElementById('comfySaveSelectedBtn');
    const originalText = btn.innerHTML;
    btn.disabled = true;
    btn.innerText = 'SAVING...';
    try {
        const results = await Promise.allSettled([...selectedComfyImages.values()].map(saveComfyToMainGallery));
        const failed = results.filter(result => result.status === 'rejected').length;
        if (failed) {
            await window.appAlert(`Could not save ${failed} of ${results.length} selected images.`, { title: 'Save Failed', danger: true });
        }
        if (isComfySelectionMode) toggleComfySelectionMode();
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
}


// 1. Function to actually put the file in the database
function saveTemplateToDB(name, json) {
    if (!db) return;
    const tx = db.transaction(["comfy_templates"], "readwrite");
    const store = tx.objectStore("comfy_templates");
    store.put({ name: name, data: json, date: new Date().toLocaleString() });
}

// 2. Open the popup and show the list
async function openComfyTemplateModal() {
    document.getElementById('comfyTemplateModal').classList.remove('hidden');
    renderTemplateList();
    if(window.lucide) lucide.createIcons();
}

// 3. Close the popup and reset settings
function closeComfyTemplateModal() {
    document.getElementById('comfyTemplateModal').classList.add('hidden');
    isTmplSelectionMode = false;
    selectedTemplates.clear();
    const btn = document.getElementById('tmplSelectBtn');
    btn.innerText = "SELECT";
    document.getElementById('tmplDeleteBtn').classList.add('hidden');
}

// 4. Create the list items you see on screen
// --- TEMPLATE MANAGER (Jitter-Free & Persistent) ---

// 4. Create the list items
async function renderTemplateList() {
    const list = document.getElementById('tmplList');
    list.innerHTML = "";
    
    if (!db) return;
    const tx = db.transaction(["comfy_templates"], "readonly");
    const store = tx.objectStore("comfy_templates");
    
    store.getAll().onsuccess = (e) => {
        const all = e.target.result;
        
        if (all.length === 0) {
            list.innerHTML = '<div style="text-align:center; color:var(--text-muted); margin-top:20px;">No templates saved yet.</div>';
            return;
        }

        all.forEach(tmpl => {
            const div = document.createElement('div');
            const isSelected = selectedTemplates.has(tmpl.name);
            
            div.className = `tmpl-item ${isSelected ? 'selected' : ''}`;
            div.style.marginBottom = "8px"; 
            
            // We pre-render the checkmark but hide it if not selected
            div.innerHTML = `
                <div class="tmpl-info">
                    <span class="tmpl-name">${escapeHtmlAttr(tmpl.name)}</span>
                    <span style="font-size:var(--fs-small); color:var(--text-muted);">${escapeHtmlAttr(tmpl.date)}</span>
                </div>
                <div class="tmpl-check ${isSelected ? '' : 'hidden'}">
                    <i data-lucide="check-circle" size="14" style="color:var(--error);"></i>
                </div>
            `;
            
            // CRITICAL FIX: Pass 'e' (event) AND 'tmpl'
            div.onclick = (e) => handleTmplClick(e, tmpl);
            list.appendChild(div);
        });
        
        if(window.lucide) lucide.createIcons();
    };
}

// 5. Handle Click (Selection or Load)
async function handleTmplClick(event, tmpl) {
    if (isTmplSelectionMode) {
        // Zero-Jitter Selection Logic
        const row = event.currentTarget;
        const checkIcon = row.querySelector('.tmpl-check');

        if (selectedTemplates.has(tmpl.name)) {
            selectedTemplates.delete(tmpl.name);
            row.classList.remove('selected');
            if(checkIcon) checkIcon.classList.add('hidden');
        } else {
            selectedTemplates.add(tmpl.name);
            row.classList.add('selected');
            if(checkIcon) checkIcon.classList.remove('hidden');
        }
        
        // Update ONLY text/buttons (No list re-render)
        updateTmplStats(); 
    } else {
        // Load Logic
        try {
            comfyLoadedWorkflow = JSON.parse(tmpl.data);
            document.getElementById('comfyLoadedFileName').innerText = tmpl.name;
            buildComfyUI(comfyLoadedWorkflow);
            
            // PERSISTENCE FIX: Save as Active Snapshot immediately
            localStorage.setItem('bojro_comfy_snapshot', tmpl.data);
            localStorage.setItem('bojro_comfy_snapshot_name', tmpl.name);
            
            if (!comfyActiveRun && comfySocket?.readyState === WebSocket.OPEN) {
                document.getElementById('comfyQueueBtn').disabled = false;
            }
            
            closeComfyTemplateModal();
        } catch (e) {
            await window.appAlert("Error loading template: " + e.message, { title: 'Template Load Failed', danger: true });
        }
    }
}

// 6. Mode Toggle
function toggleTmplSelectionMode() {
    isTmplSelectionMode = !isTmplSelectionMode;
    const btn = document.getElementById('tmplSelectBtn');
    
    if (isTmplSelectionMode) {
        btn.innerText = "CANCEL";
        btn.classList.add('btn-cancel-active');
    } else {
        btn.innerText = "SELECT";
        btn.classList.remove('btn-cancel-active');
        selectedTemplates.clear();
    }
    updateTmplUI(); // Full re-render when switching modes
}

// 7a. Full UI Update (For opening/closing/deleting)
function updateTmplUI() {
    renderTemplateList();
    updateTmplStats();
}

// 7b. Stats Update Only (For clicking items - Fast!)
function updateTmplStats() {
    const count = selectedTemplates.size;
    const countLabel = document.getElementById('tmplSelCount');
    const delBtn = document.getElementById('tmplDeleteBtn');
    
    if(countLabel) countLabel.innerText = count;
    
    if (count > 0 && isTmplSelectionMode) {
        delBtn.classList.remove('hidden');
    } else {
        delBtn.classList.add('hidden');
    }
}

// 8. Delete Selected
async function deleteSelectedTemplates() {
    if (selectedTemplates.size === 0) return;
    
    if (await window.appConfirm(`Delete ${selectedTemplates.size} selected templates?`, { title: 'Delete Templates', okText: 'DELETE', danger: true })) {
        const tx = db.transaction(["comfy_templates"], "readwrite");
        const store = tx.objectStore("comfy_templates");
        
        selectedTemplates.forEach(name => {
            store.delete(name);
        });
        
        tx.oncomplete = () => {
            selectedTemplates.clear();
            // Optional: isTmplSelectionMode = false; 
            updateTmplUI(); // Full Refresh needed here
        };
    }
}

// 9. Wipe everything
async function clearAllTemplates() {
    if (await window.appConfirm("Delete ALL saved templates? This cannot be undone.", { title: 'Clear All Templates', okText: 'DELETE ALL', danger: true })) {
        const tx = db.transaction(["comfy_templates"], "readwrite");
        tx.objectStore("comfy_templates").clear();
        tx.oncomplete = () => {
            selectedTemplates.clear();
            isTmplSelectionMode = false;
            renderTemplateList();
            updateTmplUI();
        };
    }
}

// Function to import many JSON files at once
// Upgraded Import Function
async function importMultipleTemplates(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    // Create a list of "tasks" for every file
    const tasks = Array.from(files).map(file => {
        return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const jsonStr = e.target.result;
                    JSON.parse(jsonStr); // Check if it's a real workflow
                    saveTemplateToDB(file.name.toUpperCase(), jsonStr);
                } catch (err) {
                    console.error("Skipped bad file: " + file.name);
                }
                resolve(); // Always finish, even if the file was bad
            };
            reader.readAsText(file);
        });
    });

    // Wait for ALL files to finish loading
    await Promise.all(tasks);
    
    // Refresh the list once at the end
    renderTemplateList();
    
    // Clear the button so you can import again
    event.target.value = ""; 
    
    if(typeof Toast !== 'undefined') {
        Toast.show({ text: `Import process complete`, duration: 'short' });
    }
}

// --- NEW MASKING FUNCTIONS (ROBUST TAB SWITCH) ---

// --- NEW MASKING FUNCTIONS (ROBUST TAB SWITCH) ---

let comfyBaseImage = null; // Stores the clean, original image without orange lines

// Injects a scoped style rule once so non-canvas controls inside #view-inp hide cleanly during Comfy masking
function ensureComfyMaskingStyles() {
    if (document.getElementById('comfy-mask-isolation-style')) return;
    const style = document.createElement('style');
    style.id = 'comfy-mask-isolation-style';
    style.textContent = `
        #view-inp.comfy-mode-active .comfy-isolated-hidden {
            display: none !important;
        }
    `;
    document.head.appendChild(style);
}

// Hides all Forge/WebUI form sections inside #view-inp & #canvasWrapper, keeping only the Comfy bar, canvas, and brush tools
function isolateComfyMaskingDOM(isolate) {
    ensureComfyMaskingStyles();
    const viewInp = document.getElementById('view-inp');
    const canvasWrap = document.getElementById('canvasWrapper');
    if (!viewInp || !canvasWrap) return;

    if (!isolate) {
        viewInp.querySelectorAll('.comfy-isolated-hidden').forEach(el => {
            el.classList.remove('comfy-isolated-hidden');
        });
        return;
    }

    const comfyBar = document.getElementById('comfy-mask-bar');
    const paintCanvas = document.getElementById('paintCanvas');
    const brushControls = document.getElementById('inpaintOnlyControls');

    // 1. Hide top INPAINT / IMG2IMG / UPSCALE switcher and upscale wrapper
    const topSwitcher = document.getElementById('inpTopModeSwitcher');
    if (topSwitcher) topSwitcher.classList.add('comfy-isolated-hidden');
    const upscaleWrap = document.getElementById('upscaleWrapper');
    if (upscaleWrap) upscaleWrap.classList.add('comfy-isolated-hidden');

    // 2. Hide any direct child of #view-inp that isn't #canvasWrapper
    Array.from(viewInp.children).forEach(child => {
        if (child !== canvasWrap) {
            child.classList.add('comfy-isolated-hidden');
        }
    });

    // 3. Inside #canvasWrapper, keep ONLY #comfy-mask-bar, the canvas box, and #inpaintOnlyControls (DRAW/ERASE + BRUSH SIZE)
    Array.from(canvasWrap.children).forEach(child => {
        const isComfyBar = (child === comfyBar);
        const hasCanvas = paintCanvas && (child === paintCanvas || child.contains(paintCanvas));
        const hasBrushTools = brushControls && (child === brushControls || child.contains(brushControls));

        if (!isComfyBar && !hasCanvas && !hasBrushTools) {
            child.classList.add('comfy-isolated-hidden');
        }
    });

    // 4. Force brush tools visible even if user was previously in img2img or upscale mode
    if (brushControls) brushControls.classList.remove('hidden');
    // The Mask card's other settings aren't used by Comfy masking.
    ['maskedContentGroup', 'maskOnlyControls'].forEach(id => document.getElementById(id)?.classList.add('comfy-isolated-hidden'));
    const maskToolBtns = document.getElementById('maskToolButtons');
    if (maskToolBtns) maskToolBtns.classList.remove('hidden');
}

async function startComfyMasking(nodeId) {
    // 1. Get the image filename from the node
    const node = comfyNodeForControl(nodeId);
    const currentImageName = node && node.inputs ? node.inputs.image : null;
    
    if (!currentImageName) {
        await window.appAlert("Please upload a base image first!");
        return;
    }

    // 2. Set Global Flags
    isComfyMaskingMode = true;
    comfyMaskTargetNodeId = nodeId;
    if (typeof activeEditorMode !== 'undefined') activeEditorMode = 'mask';

    // 3. Switch to the Inpaint Tab
    if (typeof switchTab === 'function') switchTab('inp');
    
    // 4. Create the "APPLY MASK" Toolbar if needed
    let comfyBar = document.getElementById('comfy-mask-bar');
    if (!comfyBar) {
        comfyBar = document.createElement('div');
        comfyBar.id = 'comfy-mask-bar';
        comfyBar.className = 'glass-box';
        comfyBar.style.cssText = "margin-top:10px; background:var(--accent-secondary); border:1px solid var(--accent-primary);";
        comfyBar.innerHTML = `
            <div class="row" style="justify-content:space-between; align-items:center;">
                <div class="row" style="width:auto; gap:10px; align-items:center;">
                    <label style="color:white; font-weight:900; margin:0;"><i data-lucide="brush"></i> EDIT:</label>
                    <div class="row" style="width:auto; gap:4px; background:rgba(0,0,0,0.3); padding:4px; border-radius:6px;">
                        <div class="toggle-opt active" id="canvas-mode-mask" onclick="setCanvasMode('mask')" style="color:white; border:none; padding:4px 10px; font-size:10px;">MASK</div>
                        <div class="toggle-opt" id="canvas-mode-paint" onclick="setCanvasMode('paint')" style="color:white; border:none; padding:4px 10px; font-size:10px;">PAINT</div>
                        <input type="color" id="paintColorPicker" value="#ff0000" class="hidden" style="width:24px; height:24px; border:none; padding:0; cursor:pointer;" onchange="updatePaintColor(this.value)">
                    </div>
                </div>

                <div class="row" style="width:auto; gap:10px;">
                    <button class="btn-small" onclick="cancelComfyMasking()" style="background:rgba(0,0,0,0.2); color:white; border:none;">CANCEL</button>
                    <button class="btn-small" onclick="finishComfyMasking()" style="background:white; color:var(--accent-secondary); font-weight:900; border:none;">APPLY</button>
                </div>
            </div>
        `;
        const canvasWrap = document.getElementById('canvasWrapper');
        canvasWrap.insertBefore(comfyBar, canvasWrap.firstChild);
    }
    comfyBar.classList.remove('hidden');

    // Reset mode toggle UI to MASK
    if (typeof setCanvasMode === 'function') setCanvasMode('mask');
    if (typeof setBrushMode === 'function') setBrushMode('draw');

    // 5. Isolate Comfy Masking UI (hides Prompt, LoRA, Negative, Params, Generate, etc.)
    const view = document.getElementById('view-inp');
    view.classList.add('comfy-mode-active');
    document.getElementById('img-input-container').classList.add('hidden');
    document.getElementById('canvasWrapper').classList.remove('hidden');
    isolateComfyMaskingDOM(true);

    if (typeof updateInpResultsAreaVisibility === 'function') updateInpResultsAreaVisibility();
    if (typeof syncThumbOnlySliderPosition === 'function') syncThumbOnlySliderPosition('brushSize');

    // 6. Load the Image
    const imageUrl = comfyImageUrl(currentImageName, 'input', '', true);
    const img = new Image();
    img.crossOrigin = "Anonymous";
    img.src = imageUrl;
    
    img.onload = () => {
        comfyBaseImage = img;

        const canvas = document.getElementById('paintCanvas');
        const ctx = canvas.getContext('2d');
        
        if (typeof resetPaintZoom === 'function') resetPaintZoom();

        // Resize visual canvas and set CSS background (required by editor.js's strokeLayerCanvas rendering)
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.style.backgroundImage = `url("${imageUrl}")`;
        canvas.style.backgroundSize = "100% 100%";
        canvas.style.touchAction = 'none';
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        
        if (typeof mainCanvas !== 'undefined') {
            mainCanvas = canvas;
            mainCtx = ctx;
        }

        // Resize & clear strokeLayerCanvas so strokes align and don't wipe the image
        if (typeof strokeLayerCanvas !== 'undefined' && strokeLayerCanvas) {
            strokeLayerCanvas.width = img.width;
            strokeLayerCanvas.height = img.height;
            strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
        }
        
        // Resize & clear maskCanvas to transparent
        if (typeof maskCanvas !== 'undefined' && maskCanvas) {
            maskCanvas.width = img.width;
            maskCanvas.height = img.height;
            const mCtx = maskCanvas.getContext('2d');
            mCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        }

        // Reset undo history for this Comfy edit session
        if (typeof historyStates !== 'undefined' && typeof BLANK_HISTORY_MARKER !== 'undefined') {
            if (typeof revokeHistoryState === 'function') historyStates.forEach(revokeHistoryState);
            historyStates = [BLANK_HISTORY_MARKER];
        }
        
        if (window.lucide) lucide.createIcons();
    };

    img.onerror = async () => {
        await window.appAlert("Could not load image from ComfyUI server. Make sure ComfyUI is connected.", { title: 'Image Load Error', danger: true });
        cancelComfyMasking();
    };
}

function cancelComfyMasking(stayOnCurrentTab = false) {
    isComfyMaskingMode = false;
    comfyMaskTargetNodeId = null;
    comfyBaseImage = null;
    
    // 1. Remove Comfy isolation classes & hide toolbar
    const viewInp = document.getElementById('view-inp');
    if (viewInp) viewInp.classList.remove('comfy-mode-active');
    isolateComfyMaskingDOM(false);
    
    const bar = document.getElementById('comfy-mask-bar');
    if (bar) bar.classList.add('hidden');
    
    // 2. Clean the canvases
    const canvas = document.getElementById('paintCanvas');
    if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.style.backgroundImage = 'none';
    }
    if (typeof strokeLayerCanvas !== 'undefined' && strokeLayerCanvas) {
        strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
    }
    if (typeof maskCanvas !== 'undefined' && maskCanvas) {
        const mCtx = maskCanvas.getContext('2d');
        mCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    }

    // 3. Restore normal INP tab state (restores upload box if no sourceImageB64, or restores loaded INP image)
    const hasNormalInpImage = (typeof sourceImageB64 !== 'undefined' && !!sourceImageB64);
    const topSwitcher = document.getElementById('inpTopModeSwitcher');
    if (topSwitcher) topSwitcher.classList.toggle('hidden', !hasNormalInpImage);

    if (hasNormalInpImage && typeof resetInpaintCanvas === 'function') {
        resetInpaintCanvas();
    }
    if (typeof setInpaintTopMode === 'function' && typeof currentInpaintTopMode !== 'undefined') {
        setInpaintTopMode(currentInpaintTopMode);
    } else {
        document.getElementById('canvasWrapper')?.classList.add('hidden');
        document.getElementById('img-input-container')?.classList.remove('hidden');
    }
    if (typeof updateInpResultsAreaVisibility === 'function') updateInpResultsAreaVisibility();

    // 4. Switch back to Comfy Tab unless caller requested staying on current tab
    if (!stayOnCurrentTab && typeof switchTab === 'function') {
        switchTab('comfy');
    }
}

async function finishComfyMasking() {
    if (!comfyBaseImage) {
        await window.appAlert("Error: Base image lost.", { title: 'Error', danger: true });
        return;
    }

    // 1. Create Canvas to Composite Original Image + Canvas Edits
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = comfyBaseImage.width;
    tempCanvas.height = comfyBaseImage.height;
    const ctx = tempCanvas.getContext('2d');

    // 2. Draw the clean base image first
    ctx.drawImage(comfyBaseImage, 0, 0);

    // 3. Apply Compositing based on Mode (strokeLayerCanvas has clean alpha cutouts for both draw & erase)
    const layerSource = (typeof strokeLayerCanvas !== 'undefined' && strokeLayerCanvas) ? strokeLayerCanvas : maskCanvas;
    if (layerSource) {
        if (typeof activeEditorMode !== 'undefined' && activeEditorMode === 'paint') {
            ctx.globalCompositeOperation = 'source-over';
        } else {
            ctx.globalCompositeOperation = 'destination-out';
        }
        ctx.drawImage(layerSource, 0, 0);
    }

    // 4. Export composite image to Blob
    tempCanvas.toBlob(async (blob) => {
        const btn = document.querySelector('#comfy-mask-bar button:last-child');
        const oldText = btn ? btn.innerText : '';
        if (btn) btn.innerText = "UPLOADING...";

        const formData = new FormData();
        const prefix = (typeof activeEditorMode !== 'undefined' && activeEditorMode === 'paint') ? 'paint' : 'mask';
        const filename = `${prefix}_edit_${Date.now()}.png`;
        
        formData.append("image", blob, filename);
        formData.append("overwrite", "true");

        try {
            const resp = await fetch(`${comfyBaseUrl}/upload/image`, {
                method: 'POST',
                body: formData
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();

            // 5. Update Comfy Node Logic & Visuals
            updateComfyValue(comfyMaskTargetNodeId, 'image', data.name);
            
            const thumbImg = document.getElementById(`thumb_${comfyMaskTargetNodeId}`);
            const labelSpan = document.getElementById(`label_${comfyMaskTargetNodeId}`);
            const placeholder = document.getElementById(`placeholder_${comfyMaskTargetNodeId}`);
            
            if (thumbImg) {
                thumbImg.src = comfyImageUrl(data.name, 'input', data.subfolder, true);
                thumbImg.style.display = 'block';
            }
            if (placeholder) placeholder.style.display = 'none';
            if (labelSpan) labelSpan.innerText = data.name; 
            
            if (btn) btn.innerText = oldText;
            
            // 6. Cleanup & Return to Comfy Tab
            cancelComfyMasking(); 
        } catch (e) {
            await window.appAlert("Upload Failed: " + e.message, { title: 'Upload Failed', danger: true });
            if (btn) btn.innerText = oldText;
        }
    }, 'image/png');
}

// --- COLLAPSE STATE MANAGERS ---

function toggleCollapse(headerElement, uniqueKey) {
    // 1. Toggle the visibility of the next element (the content)
    const content = headerElement.nextElementSibling;
    const isHidden = content.classList.toggle('hidden');
    
    // 2. Save the new state to LocalStorage (Persistent DB)
    // Key format: "bojro_collapse_node_50" or "bojro_collapse_resources"
    localStorage.setItem('bojro_collapse_' + uniqueKey, isHidden);
    
    // 3. Optional: Rotate the arrow if it exists
    const icon = headerElement.querySelector('svg');
    if(icon) {
        icon.style.transition = 'transform 0.2s';
        icon.style.transform = isHidden ? 'rotate(-90deg)' : 'rotate(0deg)';
    }
}

function getCollapseClass(uniqueKey) {
    // Read from DB. Default is '' (visible) if not set.
    // If 'true', return 'hidden' class.
    return localStorage.getItem('bojro_collapse_' + uniqueKey) === 'true' ? 'hidden' : '';
}

// --- FIX: Expose this function to the Window scope ---
window.setComfyLoraStrength = function(nodeId, val, btn) {
    // 1. Animation response
    if (btn) {
        btn.classList.add('btn-pop');
        setTimeout(() => btn.classList.remove('btn-pop'), 200);
    }
    
    // 2. Update BOTH background values
    updateComfyValue(nodeId, 'strength_model', val);
    updateComfyValue(nodeId, 'strength_clip', val);

    // 3. Update the single visual slider
    const slider = document.getElementById(`in_${nodeId}_strength`);
    const text = document.getElementById(`val_in_${nodeId}_strength`);
    if (slider) slider.value = val;
    if (text) text.innerText = val;
};

// 8. AUTO-INIT ON LOAD
document.addEventListener('DOMContentLoaded', restoreComfySession);