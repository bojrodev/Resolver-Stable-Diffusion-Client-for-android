// -----------------------------------------------------------
// IMAGE EDITOR LOGIC (CROPPER & TRANSFORM)
// -----------------------------------------------------------

// Hint under the Denoising slider showing the effective step count (Forge uses min(denoising, 0.999), so 1.0 shows the full count).
window.updateDenoiseStepHint = function() {
    const hint = document.getElementById('denoiseStepHint');
    if (!hint) return;
    const steps = parseInt(document.getElementById('inp_steps')?.value) || 0;
    const denoise = parseFloat(document.getElementById('denoisingStrength')?.value);
    if (!steps || isNaN(denoise)) { hint.textContent = ''; return; }
    const effective = Math.floor(Math.min(denoise, 0.999) * steps) + 1;
    hint.textContent = effective >= steps
        ? `All ${steps} steps will run`
        : `${steps} steps set \u2192 ~${effective} will actually run`;
}
// Setting either box's value by code refreshes the hint too.
;(() => {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (!desc || !desc.set) return;
    ['inp_steps', 'denoisingStrength'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        Object.defineProperty(el, 'value', {
            configurable: true,
            get() { return desc.get.call(this); },
            set(v) { desc.set.call(this, v); window.updateDenoiseStepHint(); }
        });
    });
})();

// The main tabs' 1MP/2MP aspect ratio presets (index.html resGrid), stored in landscape form; portraitLabel is the same ratio the other way round. Sides are multiples of 16, identical to those grids.
const EDITOR_RATIO_PRESETS_1MP = [
    { w: 1024, h: 1024, landscapeLabel: '1:1', portraitLabel: '1:1' },
    { w: 1216, h: 832, landscapeLabel: '3:2', portraitLabel: '2:3' },
    { w: 1152, h: 896, landscapeLabel: '4:3', portraitLabel: '3:4' },
    { w: 1344, h: 768, landscapeLabel: '16:9', portraitLabel: '9:16' }
];
const EDITOR_RATIO_PRESETS_2MP = [
    { w: 1408, h: 1408, landscapeLabel: '1:1', portraitLabel: '1:1' },
    { w: 1728, h: 1152, landscapeLabel: '3:2', portraitLabel: '2:3' },
    { w: 1536, h: 1152, landscapeLabel: '4:3', portraitLabel: '3:4' },
    { w: 2048, h: 1152, landscapeLabel: '16:9', portraitLabel: '9:16' }
];

const PHONE_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/></svg>';
// 'landscape' or 'portrait': which form the preset buttons show. Set from the image's orientation, toggleable with the swap button.
let editorPresetOrientation = 'landscape';

// Highlights the preset matching the active crop (none when it matches no fixed preset; FIT TO IMAGE has its own indicator).
function renderEditorRatioPresets() {
    const c1 = document.getElementById('editorRatios1mp');
    const c2 = document.getElementById('editorRatios2mp');
    if (!c1 || !c2) return;
    const isPortrait = editorPresetOrientation === 'portrait';
    const build = (presets) => presets.map(p => {
        const w = isPortrait ? p.h : p.w;
        const h = isPortrait ? p.w : p.h;
        const label = isPortrait ? p.portraitLabel : p.landscapeLabel;
        const isActive = w === editorTargetW && h === editorTargetH;
        const style = isActive ? ' style="border-color: var(--accent-primary); color: var(--accent-primary);"' : '';
        return `<button class="btn-small"${style} onclick="setEditorRatio(${w},${h})">${label}</button>`;
    }).join('');
    // The phone (wallpaper) chip at the end of each row, turned with the others.
    const wp = area => {
        if (typeof computeWallpaperRes !== 'function') return '';
        const r = computeWallpaperRes(area), w = isPortrait ? r.w : r.h, h = isPortrait ? r.h : r.w;
        const on = w === editorTargetW && h === editorTargetH;
        return `<button class="btn-small editor-wp${isPortrait ? '' : ' land'}"${on ? ' style="border-color: var(--accent-primary); color: var(--accent-primary);"' : ''} onclick="setEditorRatio(${w},${h})" aria-label="Phone screen">${PHONE_SVG}</button>`;
    };
    c1.innerHTML = build(EDITOR_RATIO_PRESETS_1MP) + wp();
    c2.innerHTML = build(EDITOR_RATIO_PRESETS_2MP) + wp(1.06 * 1440 * 1440);
}

// Flips the preset button orientation and the active crop (via setEditorRatio()), swapping editorTargetW/H. Mirrors flipRes().
window.flipEditorOrientation = function() {
    editorPresetOrientation = editorPresetOrientation === 'landscape' ? 'portrait' : 'landscape';
    renderEditorRatioPresets();

    if (editorTargetW && editorTargetH) {
        setEditorRatio(editorTargetH, editorTargetW);
    }
}

// Called once per image load: default the preset buttons to the image's shape.
function detectAndSetEditorOrientation(img) {
    editorPresetOrientation = img.naturalHeight > img.naturalWidth ? 'portrait' : 'landscape';
    renderEditorRatioPresets();
}

// Halfway between the two tiers' 1:1 preset areas; decides which label highlightEditorMpLabel colours.
const EDITOR_MP_TIER_MIDPOINT = (1024 * 1024 + 1448 * 1448) / 2;

// Highlights "1MP Presets" or "2MP Presets", whichever the image's resolution is closer to.
function highlightEditorMpLabel(img) {
    const label1mp = document.getElementById('editorLabel1mp');
    const label2mp = document.getElementById('editorLabel2mp');
    if (!label1mp || !label2mp) return;
    const area = img.naturalWidth * img.naturalHeight;
    const isCloserTo2MP = area >= EDITOR_MP_TIER_MIDPOINT;
    label1mp.style.color = isCloserTo2MP ? '#777' : 'var(--accent-primary)';
    label2mp.style.color = isCloserTo2MP ? 'var(--accent-primary)' : '#777';
}

// Applies the toggle button's appearance for confineToImageEnabled (shared by resetConfineToImageState() and toggleConfineToImage()).
function updateConfineToImageButtonAppearance() {
    const btn = document.getElementById('confineToImageBtn');
    if (!btn) return;
    btn.style.borderColor = confineToImageEnabled ? 'var(--accent-primary)' : 'var(--border-color)';
    btn.style.color = confineToImageEnabled ? 'var(--accent-primary)' : 'var(--text-main)';
    btn.style.background = confineToImageEnabled ? 'rgba(var(--accent-primary-rgb), 0.15)' : 'var(--btn-bg)';
    // Rebuilt from scratch because lucide.createIcons() replaces the <i data-lucide> with an <svg>.
    btn.innerHTML = `<i data-lucide="${confineToImageEnabled ? 'lock' : 'lock-open'}" size="16"></i>`;
    if (typeof lucide !== 'undefined') lucide.createIcons();
}

// Resets confineToImageEnabled to on for every newly loaded image.
function resetConfineToImageState() {
    confineToImageEnabled = true;
    updateConfineToImageButtonAppearance();
}

function setupEditorEvents() {
    const cvs = document.getElementById('editorCanvas');
    if (!cvs) return;

    cvs.style.touchAction = 'none';

    // Touch
    cvs.addEventListener('touchstart', handleTouchStart, {
        passive: false
    });
    cvs.addEventListener('touchmove', handleTouchMove, {
        passive: false
    });
    cvs.addEventListener('touchend', handleTouchEnd);
    // The browser can cancel a touch sequence without touchend; reuse handleTouchEnd() to reset the gesture state.
    cvs.addEventListener('touchcancel', handleTouchEnd, {
        passive: false
    });

    // Mouse
    cvs.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
}

window.openEditorFromFile = function(e) {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    if (typeof EditHistory !== 'undefined') EditHistory.save(file);
    openEditorFromBlob(file);
};

// Android's photo picker fades back to the upload screen before the image arrives, so a cover goes up 0.3s after it
// opens and lifts once Crop & Edit or Analyze shows the image (at once on cancel or a tap).
const PickerCover = (() => {
    const INPUTS = ['inpUpload', 'imageUpload'];
    let armed = false, picked = false, timer = 0, showTimer = 0, cover = null;
    // At once when the image is shown (same frame); faded out, alongside the picker's own fade, when nothing was picked.
    const lift = (fade) => {
        clearTimeout(timer);
        clearTimeout(showTimer);
        armed = false;
        if (!cover || cover.classList.contains('hidden')) return;
        if (fade !== true) {
            cover.classList.remove('fading');
            cover.classList.add('hidden');
            return;
        }
        cover.classList.add('fading');
        setTimeout(() => {
            if (!cover.classList.contains('fading')) return;
            cover.classList.remove('fading');
            cover.classList.add('hidden');
        }, 260);
    };
    const cancelled = () => lift(true);
    const returned = () => {
        if (!armed || picked) return;
        clearTimeout(timer);
        timer = setTimeout(() => { if (!picked) cancelled(); }, 1500);
    };
    const show = () => {
        if (!cover) {
            cover = document.createElement('div');
            cover.id = 'pickerCover';
            cover.addEventListener('pointerdown', cancelled);
            document.body.appendChild(cover);
        }
        cover.classList.remove('hidden', 'fading');
    };
    INPUTS.forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('click', () => {
            armed = true;
            picked = false;
            clearTimeout(timer);
            clearTimeout(showTimer);
            showTimer = setTimeout(() => { if (armed) show(); }, 300);
        });
        input.addEventListener('change', () => {
            picked = true;
            // Never left up if the image can't be shown.
            clearTimeout(timer);
            timer = setTimeout(lift, 5000);
        });
        input.addEventListener('cancel', cancelled);
    });
    document.addEventListener('visibilitychange', () => {
        if (!armed) return;
        if (document.hidden) { show(); return; }
        returned();
    });
    window.addEventListener('focus', returned);
    return { lift, cancelled };
})();

// Opens Crop & Edit on a loaded image, drawn in the same frame. beforeShow runs just before, so the screen changes once.
function presentEditorImage(img, beforeShow) {
    editorImage = img;
    // Placeholder matching this image's shape, before anything renders.
    editorTargetW = img.naturalWidth;
    editorTargetH = img.naturalHeight;
    detectAndSetEditorOrientation(img);
    highlightEditorMpLabel(img);
    resetConfineToImageState();
    if (beforeShow) beforeShow();
    const editorCanvasEl = document.getElementById('editorCanvas');
    editorCanvasEl?.getContext('2d')?.clearRect(0, 0, editorCanvasEl.width, editorCanvasEl.height);
    document.getElementById('editorModal').classList.remove('hidden');
    // Laid out on the spot (the fit measures the viewport), so the crop box fits the image's aspect ratio rather than 1:1.
    fitEditorToImage();
    PickerCover.lift();
}
// Loads and decodes an image, then presents it (above).
function loadEditorImage(src, beforeShow) {
    const img = new Image();
    img.crossOrigin = "Anonymous";
    img.onload = () => {
        (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => presentEditorImage(img, beforeShow));
    };
    img.onerror = () => { PickerCover.lift(); window.appAlert("Failed to load image for editing."); };
    img.src = src;
}

// An uploaded image (or one reopened from RECENT) into Crop & Edit.
function openEditorFromBlob(file, beforeShow) {
    // Read the original file's embedded prompt/negative now, since PROCEED re-encodes the image and drops PNG text chunks (see inpSourceMetadata, globals.js). Held as a pending promise and committed by applyEditorChanges(), so backing out leaves the loaded image's metadata alone.
    editorPendingMetadataPromise = readImportablePromptsFromBlob(file);
    editorPendingTextChunksPromise = readPngTextChunks(file);
    editorPendingBadges = null;
    // Picked from the phone on the Inpaint tab: cancelling stays here.
    editorReturnTo = null;

    // Opens once the image is decoded, with it drawn (loadEditorImage()).
    const reader = new FileReader();
    reader.onload = (evt) => loadEditorImage(evt.target.result, beforeShow);
    reader.readAsDataURL(file);
}

// Snaps the crop box to the image's aspect ratio and resolution. Extracted so matchesFitToImageState() uses the same target dimensions.
function computeFitToImageTargetDims() {
    const nativeRatio = editorImage.naturalWidth / editorImage.naturalHeight;

    // Scales to the source image's resolution (not a fixed ~1MP) to keep detail.
    const targetArea = editorImage.naturalWidth * editorImage.naturalHeight;
    let w = Math.sqrt(targetArea * nativeRatio);
    let h = Math.sqrt(targetArea / nativeRatio);

    w = Math.max(8, Math.round(w / 8) * 8);
    h = Math.max(8, Math.round(h / 8) * 8);
    return { w, h };
}

window.fitEditorToImage = function() {
    if (!editorImage) return;
    const { w, h } = computeFitToImageTargetDims();

    setEditorRatio(w, h);
    // setEditorRatio() cleared this; set it back for this path.
    isFitToImageActive = true;
    updateFitToImageButtonAppearance();
}

// isFitToImageActive: the crop still represents the whole image; cleared by anything that moves away from it.
window.setEditorRatio = function(targetW, targetH) {
    editorTargetW = targetW;
    editorTargetH = targetH;
    isFitToImageActive = false;
    updateFitToImageButtonAppearance();
    renderEditorRatioPresets();
    updateEditorResolutionReadout();
    recalcEditorLayout();
    resetEditorView();
}

// Live readout of the resolution that will be sent (pinch-zoom-only cropping sends the native resolution). Hooked into setEditorRatio(), which every preset/FIT TO IMAGE/flip goes through.
function updateEditorResolutionReadout() {
    const el = document.getElementById('editorResolutionReadout');
    if (el) el.textContent = `${editorTargetW} × ${editorTargetH}`;
}

function recalcEditorLayout() {
    if (!editorImage) return;
    const viewport = document.getElementById('editorViewport');
    const cvs = document.getElementById('editorCanvas');

    // 1. Resize canvas to match screen
    cvs.width = viewport.clientWidth;
    cvs.height = viewport.clientHeight;

    // 2. Calculate Box Size (fit within canvas with padding)
    const padding = 20;
    const availableW = cvs.width - (padding * 2);
    const availableH = cvs.height - (padding * 2);

    const targetRatio = editorTargetW / editorTargetH;

    let boxW = availableW;
    let boxH = boxW / targetRatio;

    if (boxH > availableH) {
        boxH = availableH;
        boxW = boxH * targetRatio;
    }

    // 3. Center the box
    cropBox = {
        x: (cvs.width - boxW) / 2,
        y: (cvs.height - boxH) / 2,
        w: boxW,
        h: boxH
    };

    drawEditor();
}

function resetEditorView() {
    if (!editorImage) return;

    // Calculate min scale to cover the crop box
    const scaleW = cropBox.w / editorImage.naturalWidth;
    const scaleH = cropBox.h / editorImage.naturalHeight;
    editorMinScale = Math.max(scaleW, scaleH);

    // Set current scale to min (cover)
    editorScale = editorMinScale;

    // Center image relative to the CANVAS center
    editorTranslateX = (document.getElementById('editorCanvas').width - (editorImage.naturalWidth * editorScale)) / 2;
    editorTranslateY = (document.getElementById('editorCanvas').height - (editorImage.naturalHeight * editorScale)) / 2;

    // Reset Sliders (guarded: the Scale/X/Y sliders were removed from the UI).
    const scaleEl = document.getElementById('editScale');
    const xEl = document.getElementById('editX');
    const yEl = document.getElementById('editY');
    if (scaleEl) scaleEl.value = 1;
    if (xEl) xEl.value = 0;
    if (yEl) yEl.value = 0;

    drawEditor();
}

// Prevents zooming past native resolution (scale=1), regardless of confineToImageEnabled. When confine is on, editorMinScale (cover) wins if the crop box is larger than the image.
function clampEditorScale(scale) {
    let s = Math.min(scale, 1);
    if (confineToImageEnabled) s = Math.max(s, editorMinScale);
    return s;
}

// With confine on, clamps translation so the image always fully contains the crop box.
function clampEditorTransform() {
    if (!editorImage) return;

    editorScale = clampEditorScale(editorScale);

    if (!confineToImageEnabled) return;

    const imgW = editorImage.naturalWidth * editorScale;
    const imgH = editorImage.naturalHeight * editorScale;

    // maxX/maxY: the image's left/top edge can't pass the crop box's. minX/minY: its right/bottom edge must reach the crop box's. No validity guard: Math.min/Math.max handle floating-point drift at editorMinScale.
    const minX = cropBox.x + cropBox.w - imgW;
    const maxX = cropBox.x;
    editorTranslateX = Math.min(maxX, Math.max(editorTranslateX, minX));

    const minY = cropBox.y + cropBox.h - imgH;
    const maxY = cropBox.y;
    editorTranslateY = Math.min(maxY, Math.max(editorTranslateY, minY));
}

// FIT TO IMAGE button accent shows only while the crop represents the whole image.
function updateFitToImageButtonAppearance() {
    const btn = document.getElementById('fitToImageBtn');
    if (!btn) return;
    btn.style.borderColor = isFitToImageActive ? 'var(--accent-primary)' : 'var(--border-color)';
    btn.style.color = isFitToImageActive ? 'var(--accent-primary)' : 'var(--text-main)';
}

// Threshold for a gesture that actually moved the crop, above floating-point noise from clampEditorTransform().
const FIT_TO_IMAGE_CHANGE_EPSILON = 0.01;

// Whether pan/zoom exactly matches what fitEditorToImage() would produce (target dimensions and centred position), using computeFitToImageTargetDims().
function matchesFitToImageState() {
    if (!editorImage) return false;

    const { w: fitW, h: fitH } = computeFitToImageTargetDims();
    // Both are rounded integers (multiples of 8), so an exact comparison.
    if (editorTargetW !== fitW || editorTargetH !== fitH) return false;

    const scaleW = cropBox.w / editorImage.naturalWidth;
    const scaleH = cropBox.h / editorImage.naturalHeight;
    const fitScale = Math.max(scaleW, scaleH);
    const cvs = getEditorCanvasEl();
    const fitTranslateX = (cvs.width - (editorImage.naturalWidth * fitScale)) / 2;
    const fitTranslateY = (cvs.height - (editorImage.naturalHeight * fitScale)) / 2;

    return Math.abs(editorScale - fitScale) <= FIT_TO_IMAGE_CHANGE_EPSILON &&
           Math.abs(editorTranslateX - fitTranslateX) <= FIT_TO_IMAGE_CHANGE_EPSILON &&
           Math.abs(editorTranslateY - fitTranslateY) <= FIT_TO_IMAGE_CHANGE_EPSILON;
}

// Re-derives isFitToImageActive on every pan/zoom, so zooming back to the fit position restores the highlight.
function clearFitToImageStateIfActive() {
    const matches = matchesFitToImageState();
    if (matches !== isFitToImageActive) {
        isFitToImageActive = matches;
        updateFitToImageButtonAppearance();
    }
}

// Toggles confineToImageEnabled and the button; re-clamps immediately when turned on.
window.toggleConfineToImage = function() {
    confineToImageEnabled = !confineToImageEnabled;
    updateConfineToImageButtonAppearance();
    if (confineToImageEnabled) {
        clampEditorTransform();
        drawEditor();
    }
}

// editorCanvas is static; cache it instead of re-querying during gestures.
let _editorCanvasElCache = null;
let _editorCanvasCtxCache = null;
function getEditorCanvasEl() {
    if (!_editorCanvasElCache) {
        _editorCanvasElCache = document.getElementById('editorCanvas');
    }
    return _editorCanvasElCache;
}
function drawEditor() {
    if (!editorImage) return;
    const cvs = getEditorCanvasEl();
    if (!_editorCanvasCtxCache) {
        _editorCanvasCtxCache = cvs.getContext('2d');
    }
    const ctx = _editorCanvasCtxCache;

    // 1. Clear
    ctx.clearRect(0, 0, cvs.width, cvs.height);

    // 2. Draw Image (Transformed)
    ctx.save();
    ctx.translate(editorTranslateX, editorTranslateY);
    ctx.scale(editorScale, editorScale);
    ctx.drawImage(editorImage, 0, 0);
    ctx.restore();

    // 3. Draw Dimmed Overlay with "Hole" using Path Winding
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.beginPath();
    // Outer Rectangle (Clockwise)
    ctx.rect(0, 0, cvs.width, cvs.height);
    // Inner Rectangle (Counter-Clockwise) -> Creates Hole
    ctx.rect(cropBox.x + cropBox.w, cropBox.y, -cropBox.w, cropBox.h);
    ctx.fill();

    // 4. Draw Border
    ctx.strokeStyle = 'white';
    ctx.lineWidth = 2;
    ctx.strokeRect(cropBox.x, cropBox.y, cropBox.w, cropBox.h);
}

// The midpoint of two touches in canvas pixels (the units editorTranslateX/Y and the crop box use).
let editorPinchStartMid = null;
function editorPinchMid(a, b) {
    const cvs = getEditorCanvasEl();
    const rect = cvs.getBoundingClientRect();
    return {
        x: ((a.clientX + b.clientX) / 2 - rect.left) * (cvs.width / rect.width),
        y: ((a.clientY + b.clientY) / 2 - rect.top) * (cvs.height / rect.height)
    };
}

// Touch Handling (Gestures)
function handleTouchStart(e) {
    if (e.target.closest('input')) return;
    if (e.cancelable) e.preventDefault();
    if (e.touches.length === 2) {
        pinchStartDist = getDist(e.touches[0], e.touches[1]);
        editorPinchStartMid = editorPinchMid(e.touches[0], e.touches[1]);
        startScale = editorScale;
        startTranslate = {
            x: editorTranslateX,
            y: editorTranslateY
        };
    } else if (e.touches.length === 1) {
        const t = e.touches[0];
        const now = Date.now();
        const dx = t.clientX - editorLastTapX, dy = t.clientY - editorLastTapY;
        const isDoubleTap = (now - editorLastTapTime < EDITOR_DOUBLE_TAP_MAX_DELAY) && Math.sqrt(dx * dx + dy * dy) < EDITOR_DOUBLE_TAP_MAX_DIST;
        editorLastTapTime = now;
        editorLastTapX = t.clientX;
        editorLastTapY = t.clientY;

        if (isDoubleTap) {
            editorLastTapTime = 0; // consumed - don't chain into a 3rd-tap toggle
            const cvs = getEditorCanvasEl();
            const rect = cvs.getBoundingClientRect();
            const scaleX = cvs.width / rect.width;
            const scaleY = cvs.height / rect.height;
            const tapX = (t.clientX - rect.left) * scaleX;
            const tapY = (t.clientY - rect.top) * scaleY;

            // Toggles between fully zoomed out (editorMinScale) and 100% (editorMaxScale, which equals editorMinScale if the crop box is larger than the source).
            const editorMaxScale = Math.max(editorMinScale, 1);
            const isNearMax = editorScale >= editorMaxScale - FIT_TO_IMAGE_CHANGE_EPSILON;
            const newScale = isNearMax ? editorMinScale : editorMaxScale;
            const scaleFactor = newScale / editorScale;

            // Anchors the zoom at the tapped point (same formula as the pinch handler).
            editorScale = newScale;
            editorTranslateX = tapX - (tapX - editorTranslateX) * scaleFactor;
            editorTranslateY = tapY - (tapY - editorTranslateY) * scaleFactor;
            clampEditorTransform();
            clearFitToImageStateIfActive();
            drawEditor();
            return; // don't also start a pan gesture from this same touch
        }

        isEditorActive = true;
        panStart = {
            x: t.clientX,
            y: t.clientY
        };
        startTranslate = {
            x: editorTranslateX,
            y: editorTranslateY
        };
    }
}

function handleTouchMove(e) {
    if (e.target.closest('input')) return;
    if (e.cancelable) e.preventDefault();
    if (e.touches.length === 2 && pinchStartDist > 0) {
        const dist = getDist(e.touches[0], e.touches[1]);
        const scaleFactor = dist / pinchStartDist;
        // Clamp the proposed scale before the anchor maths, so pinching past the cap doesn't slide the image.
        const clampedScale = clampEditorScale(startScale * scaleFactor);
        const effectiveScaleFactor = clampedScale / startScale;
        const prevScale = editorScale, prevX = editorTranslateX, prevY = editorTranslateY;
        editorScale = clampedScale;

        // The image point that was under the fingers' midpoint when the pinch began stays under it (and follows it as they move).
        const mid = editorPinchMid(e.touches[0], e.touches[1]);
        const start = editorPinchStartMid || mid;
        editorTranslateX = mid.x - (start.x - startTranslate.x) * effectiveScaleFactor;
        editorTranslateY = mid.y - (start.y - startTranslate.y) * effectiveScaleFactor;
        clampEditorTransform();
        // Only clears if the crop actually changed (tolerance, see the 1-finger pan branch below).
        if (Math.abs(editorScale - prevScale) > FIT_TO_IMAGE_CHANGE_EPSILON ||
            Math.abs(editorTranslateX - prevX) > FIT_TO_IMAGE_CHANGE_EPSILON ||
            Math.abs(editorTranslateY - prevY) > FIT_TO_IMAGE_CHANGE_EPSILON) {
            clearFitToImageStateIfActive();
        }
        drawEditor();
    } else if (e.touches.length === 1 && isEditorActive) {
        const dx = e.touches[0].clientX - panStart.x;
        const dy = e.touches[0].clientY - panStart.y;
        const prevX = editorTranslateX, prevY = editorTranslateY;
        editorTranslateX = startTranslate.x + dx;
        editorTranslateY = startTranslate.y + dy;
        clampEditorTransform();
        // Clear the FIT TO IMAGE highlight only if position changed beyond a floating-point tolerance (clamping can drift ~1e-13px even on a stationary tap).
        if (Math.abs(editorTranslateX - prevX) > FIT_TO_IMAGE_CHANGE_EPSILON ||
            Math.abs(editorTranslateY - prevY) > FIT_TO_IMAGE_CHANGE_EPSILON) {
            clearFitToImageStateIfActive();
        }
        drawEditor();
    }
}

function handleTouchEnd() {
    isEditorActive = false;
    pinchStartDist = 0;
    editorPinchStartMid = null;
}

function handleMouseDown(e) {
    isEditorActive = true;
    panStart = {
        x: e.clientX,
        y: e.clientY
    };
    startTranslate = {
        x: editorTranslateX,
        y: editorTranslateY
    };
}

function handleMouseMove(e) {
    if (!isEditorActive) return;
    e.preventDefault();
    const dx = e.clientX - panStart.x;
    const dy = e.clientY - panStart.y;
    const prevX = editorTranslateX, prevY = editorTranslateY;
    editorTranslateX = startTranslate.x + dx;
    editorTranslateY = startTranslate.y + dy;
    clampEditorTransform();
    // Same tolerance as the touch pan handler above.
    if (Math.abs(editorTranslateX - prevX) > FIT_TO_IMAGE_CHANGE_EPSILON ||
        Math.abs(editorTranslateY - prevY) > FIT_TO_IMAGE_CHANGE_EPSILON) {
        clearFitToImageStateIfActive();
    }
    drawEditor();
}

function handleMouseUp() {
    isEditorActive = false;
}

function getDist(t1, t2) {
    return Math.sqrt(Math.pow(t1.clientX - t2.clientX, 2) + Math.pow(t1.clientY - t2.clientY, 2));
}

// A canvas as a PNG data URL, via toBlob() so the UI doesn't freeze. Chrome encodes toBlob() in idle time between frames,
// and the WebView can stop drawing frames until the screen is touched, which left PROCEED stuck on PROCESSING...
// So frames are kept coming while it encodes, and after 3 seconds it falls back to the synchronous toDataURL().
function canvasToPngDataUrl(canvas) {
    return new Promise(resolve => {
        let done = false, raf = 0;
        const fallback = () => canvas.toDataURL('image/png');
        const finish = url => {
            if (done) return;
            done = true;
            cancelAnimationFrame(raf);
            clearTimeout(timer);
            resolve(url);
        };
        const pump = () => { raf = requestAnimationFrame(pump); };
        pump();
        const timer = setTimeout(() => finish(fallback()), 3000);
        canvas.toBlob(blob => {
            if (done) return;
            if (!blob) { finish(fallback()); return; }
            const reader = new FileReader();
            reader.onload = () => finish(reader.result);
            reader.onerror = () => finish(fallback());
            reader.readAsDataURL(blob);
        }, 'image/png');
    });
}

// Outpainting: where the image sits in a crop that goes beyond it ({x0, y0, x1, y1} in output pixels), or null.
let outpaintRect = null;
function imageRectInCrop(sx, sy, sw, sh) {
    const iw = editorImage.naturalWidth || editorImage.width, ih = editorImage.naturalHeight || editorImage.height;
    const kx = editorTargetW / sw, ky = editorTargetH / sh;
    const r = {
        x0: Math.max(0, Math.ceil(-sx * kx)), y0: Math.max(0, Math.ceil(-sy * ky)),
        x1: Math.min(editorTargetW, Math.floor((iw - sx) * kx)), y1: Math.min(editorTargetH, Math.floor((ih - sy) * ky))
    };
    if (r.x1 - r.x0 < 2 || r.y1 - r.y0 < 2) return null;
    return (r.x0 > 0 || r.y0 > 0 || r.x1 < editorTargetW || r.y1 < editorTargetH) ? r : null;
}
// The empty margins take the image's edge colours (sides first, then top and bottom with the corners), blurred into
// soft colour so no streaks are left for the model to follow.
function fillOutpaintMargins(ctx, r) {
    const c = ctx.canvas, W = c.width, H = c.height, h = r.y1 - r.y0;
    ctx.imageSmoothingEnabled = false;
    if (r.x0 > 0) ctx.drawImage(c, r.x0 + 1, r.y0, 1, h, 0, r.y0, r.x0 + 1, h);
    if (r.x1 < W) ctx.drawImage(c, r.x1 - 2, r.y0, 1, h, r.x1 - 1, r.y0, W - r.x1 + 1, h);
    if (r.y0 > 0) ctx.drawImage(c, 0, r.y0 + 1, W, 1, 0, 0, W, r.y0 + 1);
    if (r.y1 < H) ctx.drawImage(c, 0, r.y1 - 2, W, 1, 0, r.y1 - 1, W, H - r.y1 + 1);
    ctx.imageSmoothingEnabled = true;
    // Blurred with the edges carried on past the canvas, so its borders keep full colour.
    const rad = Math.max(6, Math.round(Math.max(W, H) * 0.02)), p = rad * 3;
    const pad = document.createElement('canvas');
    pad.width = W + 2 * p;
    pad.height = H + 2 * p;
    const pc = pad.getContext('2d');
    pc.imageSmoothingEnabled = false;
    pc.drawImage(c, p, p);
    pc.drawImage(pad, p, p, 1, H, 0, p, p, H);
    pc.drawImage(pad, p + W - 1, p, 1, H, p + W, p, p, H);
    pc.drawImage(pad, 0, p, W + 2 * p, 1, 0, 0, W + 2 * p, p);
    pc.drawImage(pad, 0, p + H - 1, W + 2 * p, 1, 0, p + H, W + 2 * p, p);
    const blur = document.createElement('canvas');
    blur.width = pad.width;
    blur.height = pad.height;
    const b = blur.getContext('2d');
    b.filter = `blur(${rad}px)`;
    b.drawImage(pad, 0, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    ctx.clip('evenodd');
    ctx.drawImage(blur, p, p, W, H, 0, 0, W, H);
    ctx.restore();
}
// Masks the margins plus a small overlap into the image, as if painted.
function maskOutpaintMargins(r) {
    const W = maskCanvas.width, H = maskCanvas.height;
    const o = Math.round(Math.max(8, Math.min(W, H) * 0.03));
    const keep = {
        x: r.x0 > 0 ? r.x0 + o : 0, y: r.y0 > 0 ? r.y0 + o : 0,
        x1: r.x1 < W ? r.x1 - o : W, y1: r.y1 < H ? r.y1 - o : H
    };
    const paint = (g, colour) => {
        g.save();
        g.fillStyle = colour;
        g.beginPath();
        g.rect(0, 0, W, H);
        if (keep.x1 > keep.x && keep.y1 > keep.y) g.rect(keep.x, keep.y, keep.x1 - keep.x, keep.y1 - keep.y);
        g.fill('evenodd');
        g.restore();
    };
    paint(maskCtx, 'white');
    paint(strokeLayerCtx, 'rgba(255, 165, 0, 1)');
    mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
    mainCtx.globalAlpha = 0.5;
    mainCtx.drawImage(strokeLayerCanvas, 0, 0);
    mainCtx.globalAlpha = 1;
    saveHistory();
}

window.applyEditorChanges = async function() {
    // toDataURL('image/png') is synchronous and freezes the UI, so show feedback on tap, use toBlob() and read it back into the data-URL format downstream code expects.
    const proceedBtn = document.getElementById('editorProceedBtn');
    const originalBtnText = proceedBtn ? proceedBtn.textContent : '';
    if (proceedBtn) {
        proceedBtn.textContent = 'PROCESSING...';
        proceedBtn.disabled = true;
    }

    try {
        const finalCvs = document.createElement('canvas');
        finalCvs.width = editorTargetW;
        finalCvs.height = editorTargetH;
        const ctx = finalCvs.getContext('2d');

        // Map visual crop box coords to image coords
        const relX = cropBox.x - editorTranslateX;
        const relY = cropBox.y - editorTranslateY;

        const sourceX = relX / editorScale;
        const sourceY = relY / editorScale;
        const sourceW = cropBox.w / editorScale;
        const sourceH = cropBox.h / editorScale;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(editorImage, sourceX, sourceY, sourceW, sourceH, 0, 0, editorTargetW, editorTargetH);
        outpaintRect = imageRectInCrop(sourceX, sourceY, sourceW, sourceH);
        if (outpaintRect) fillOutpaintMargins(ctx, outpaintRect);

        sourceImageB64 = await canvasToPngDataUrl(finalCvs);
        // Commit the metadata captured when this image entered the editor (inpSourceMetadata, globals.js) together with its image. Unconditional, so a path that captured none leaves null rather than the previous image's prompts. Awaited, since the read is async.
        inpSourceMetadata = editorPendingMetadataPromise ? await editorPendingMetadataPromise : null;
        editorPendingMetadataPromise = null;
        inpSourceTextChunks = editorPendingTextChunksPromise ? await editorPendingTextChunksPromise : null;
        upscaleSourceBadges = editorPendingBadges;
        editorPendingBadges = null;
        editorPendingTextChunksPromise = null;
    } finally {
        if (proceedBtn) {
            proceedBtn.textContent = originalBtnText;
            proceedBtn.disabled = false;
        }
    }

    // Only Inpaint fills the new area, so a crop beyond the image switches there (from img2img or Upscale).
    const toInpaint = outpaintRect && currentTask === 'inp' && currentInpaintTopMode !== 'inpaint' && typeof setInpaintTopMode === 'function';
    if (toInpaint) setInpaintTopMode('inpaint');
    resetInpaintCanvas();
    if (outpaintRect) maskOutpaintMargins(outpaintRect);
    if (toInpaint && typeof Toast !== 'undefined' && Toast) Toast.show({ text: 'Switched to Inpaint to fill the new area', duration: 'short' });

    // As clearInpaintImage(): any uploaded ControlNet image was for the previous image.
    if (typeof clearControlNetImage === 'function') {
        ['inp', 'img2img'].forEach(mode => {
            for (let u = 0; u < (window.CN_MAX || 3); u++) clearControlNetImage(mode, u);
        });
    }

    // classList, not inline style (a leftover inline display:none would override classList.remove('hidden')).
    document.getElementById('img-input-container').classList.add('hidden');
    editorReturnTo = null;
    document.getElementById('editorModal').classList.add('hidden');
    document.getElementById('inpTopModeSwitcher').classList.remove('hidden');

    // Re-applies visibility for the active mode via setInpaintTopMode(), which shows exactly one of canvasWrapper/upscaleWrapper.
    if (typeof setInpaintTopMode === 'function' && typeof currentInpaintTopMode !== 'undefined') {
        setInpaintTopMode(currentInpaintTopMode);
    } else {
        document.getElementById('canvasWrapper').classList.remove('hidden');
        // This fallback bypasses setInpaintTopMode()'s own sync (THUMB_ONLY_SLIDER_IDS), so repeat it for Brush Size.
        if (typeof syncThumbOnlySliderPosition === 'function') syncThumbOnlySliderPosition('brushSize');
        if (typeof updateInpResultsAreaVisibility === 'function') updateInpResultsAreaVisibility();
    }

    // The editor modal overlays the page, so scroll to the top on every completed crop.
    window.scrollTo(0, 0);

    // currentMode and currentTask are separate state: only run this for the main tabs' crop-before-generating flow. Inpaint/img2img read editorTargetW/H directly.
    if (currentTask !== 'inp') {
        const mode = currentMode;
        document.getElementById(`${mode}_width`).value = editorTargetW;
        document.getElementById(`${mode}_height`).value = editorTargetH;
        // Direct .value assignment fires no event; update the res-switch highlight.
        if (typeof updateResSwitchHighlight === 'function') updateResSwitchHighlight(mode);
    }
}

// Set when Crop & Edit is opened from another place (fullscreen viewer, Analyzer); CANCEL or back returns there.
let editorReturnTo = null;
// viewer: the fullscreen viewer's images and position, when opened from there.
window.rememberEditorReturn = function(viewer = null) {
    const view = [...document.querySelectorAll('[id^="view-"]')].find(v => v.getClientRects().length);
    editorReturnTo = view ? { tab: view.id.slice(5), scrollY: window.scrollY, topMode: currentInpaintTopMode, viewer } : null;
};
window.closeEditor = () => {
    const back = editorReturnTo;
    editorReturnTo = null;
    const viewer = back && back.viewer && back.viewer.images[back.viewer.index] ? back.viewer : null;
    // Back to the viewer: the editor stays up until it opens, a frame after the scroll is restored, as the open
    // viewer skips the tab's layout (and its scroll height with it).
    if (!viewer) document.getElementById('editorModal').classList.add('hidden');
    if (!back) return;
    if (back.topMode && back.topMode !== currentInpaintTopMode) setInpaintTopMode(back.topMode);
    if (back.tab !== 'inp') window.switchTab(back.tab);
    requestAnimationFrame(() => {
        window.scrollTo({ top: back.scrollY, behavior: 'instant' });
        if (viewer) requestAnimationFrame(() => {
            fullscreenOpenedFromGalleryGrid = viewer.fromGrid;
            currentGalleryImages = viewer.images;
            currentGalleryIndex = viewer.index;
            updateLightboxImage();
            document.getElementById('fullScreenModal').classList.remove('hidden');
            document.getElementById('editorModal').classList.add('hidden');
        });
    });
};

// -----------------------------------------------------------
// INPAINTING CANVAS LOGIC (DRAWING/MASKING)
// -----------------------------------------------------------

// Native scroll works in img2img (no mask painting) but touches stay captured in Inpaint. Called from initMainCanvas() and setInpaintTopMode().
function updateCanvasTouchBehavior() {
    if (!mainCanvas) return;
    mainCanvas.style.touchAction = (currentInpaintTopMode === 'img2img') ? 'pan-y' : 'none';
}

// The reset-zoom button is visible only once zoomed in.
function updatePaintResetZoomButtonVisibility() {
    const btn = document.getElementById('paintResetZoomBtn');
    if (btn) btn.classList.toggle('hidden', paintZoomScale <= PAINT_MIN_ZOOM && !paintTranslateX && !paintTranslateY);
}

// Keeps pinch-zoomed panning from showing empty space (like the crop editor's confine clamp). Padding is cached (getComputedStyle() is expensive); sizes are read fresh.
function clampPaintTransform() {
    paintZoomScale = Math.min(PAINT_MAX_ZOOM, Math.max(PAINT_MIN_ZOOM, paintZoomScale));
    if (!mainCanvas || !mainCanvas.parentElement || !mainCanvas.width || !mainCanvas.height) return;

    // The canvas's laid-out size (offsetWidth / offsetHeight ignore the transform).
    const viewportW = mainCanvas.offsetWidth;
    const viewportH = mainCanvas.offsetHeight;
    if (!viewportW || !viewportH) return;

    const scaledW = viewportW * paintZoomScale;
    const scaledH = viewportH * paintZoomScale;

    let maxX = Math.max(0, (scaledW - viewportW) / 2);
    let maxY = Math.max(0, (scaledH - viewportH) / 2);
    // Full screen: free to move until 80px of the image is left on screen.
    const stage = window.InpFullscreen && InpFullscreen.isOpen() ? document.getElementById('inpFsStage') : null;
    if (stage) {
        maxX = Math.max(maxX, (scaledW + stage.clientWidth) / 2 - 80);
        maxY = Math.max(maxY, (scaledH + stage.clientHeight) / 2 - 80);
    }

    paintTranslateX = Math.min(maxX, Math.max(-maxX, paintTranslateX));
    paintTranslateY = Math.min(maxY, Math.max(-maxY, paintTranslateY));
}

// scale() after translate() makes paintTranslateX/Y plain on-screen pixel offsets, independent of zoom.
function applyPaintTransform() {
    if (!mainCanvas) return;
    mainCanvas.style.transform = `translate(${paintTranslateX}px, ${paintTranslateY}px) scale(${paintZoomScale})`;
    // Its own layer while not zoomed, so scrolling the page moves the drawn picture rather than drawing it again; zoomed,
    // none (a layer keeps the size it was drawn at, so the picture would blur).
    mainCanvas.style.willChange = paintZoomScale === 1 ? 'transform' : 'auto';
    updatePaintResetZoomButtonVisibility();
}

// After a pinch: back inside the pan limit, eased.
let _paintSettleTimer = null;
function settlePaintTransform() {
    if (!mainCanvas) return;
    const x = paintTranslateX, y = paintTranslateY;
    clampPaintTransform();
    if (x === paintTranslateX && y === paintTranslateY) return;
    mainCanvas.style.transition = 'transform 0.15s ease-out';
    applyPaintTransform();
    clearTimeout(_paintSettleTimer);
    _paintSettleTimer = setTimeout(() => { if (mainCanvas) mainCanvas.style.transition = ''; }, 170);
}

window.resetPaintZoom = function() {
    paintZoomScale = 1;
    paintTranslateX = 0;
    paintTranslateY = 0;
    applyPaintTransform();
}

function getPaintTouchDist(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

function initMainCanvas() {
    mainCanvas = document.getElementById('paintCanvas');
    if (!mainCanvas) return;
    mainCtx = mainCanvas.getContext('2d');
    maskCanvas = document.createElement('canvas');
    maskCtx = maskCanvas.getContext('2d');
    // Created alongside maskCanvas (see painting()).
    strokeLayerCanvas = document.createElement('canvas');
    strokeLayerCtx = strokeLayerCanvas.getContext('2d');
    // Same pattern, separate purpose (see globals.js).
    inpaintModeSwitchSnapshot = document.createElement('canvas');
    inpaintModeSwitchSnapshotCtx = inpaintModeSwitchSnapshot.getContext('2d');
    inpaintModeSwitchMaskSnapshot = document.createElement('canvas');
    inpaintModeSwitchMaskSnapshotCtx = inpaintModeSwitchMaskSnapshot.getContext('2d');

    updateCanvasTouchBehavior();

    mainCanvas.addEventListener('touchstart', (e) => {
        // Let native scroll handle it (see updateCanvasTouchBehavior()).
        if (currentInpaintTopMode === 'img2img' && !(typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode)) return;
        if (e.cancelable) e.preventDefault();
        blurActiveTextField();
        if (e.touches.length === 2) {
            // A pending single-finger paint with a second finger arriving was a pinch: discard it.
            if (pendingPaintTimer) {
                clearTimeout(pendingPaintTimer);
                pendingPaintTimer = null;
                pendingPaintTouch = null;
            }
            // A second finger mid-stroke means a pinch: cancel the stroke rather than drawing a stray line.
            if (isDrawing) stopPaint();
            paintPinchStartDist = getPaintTouchDist(e.touches[0], e.touches[1]);
            paintPinchStartScale = paintZoomScale;
            const r = mainCanvas.getBoundingClientRect();
            paintPinchCentre = { x: r.left + r.width / 2 - paintTranslateX, y: r.top + r.height / 2 - paintTranslateY };
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - paintPinchCentre.x;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - paintPinchCentre.y;
            paintPinchAnchor = { x: (midX - paintTranslateX) / paintZoomScale, y: (midY - paintTranslateY) / paintZoomScale };
        } else if (e.touches.length === 1) {
            // A pinch's fingers never land in the same event, so hold the first touch pending (PAINT_START_DELAY_MS, globals.js) and commit on touchmove, the timer, or touchend (a quick tap).
            pendingPaintTouch = { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY };
            pendingPaintTimer = setTimeout(() => {
                pendingPaintTimer = null;
                if (pendingPaintTouch) {
                    startPaint(pendingPaintTouch);
                    pendingPaintTouch = null;
                }
            }, PAINT_START_DELAY_MS);
        }
    }, {
        passive: false
    });
    mainCanvas.addEventListener('touchmove', (e) => {
        if (currentInpaintTopMode === 'img2img' && !(typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode)) return;
        if (e.cancelable) e.preventDefault();
        if (e.touches.length === 2 && paintPinchStartDist > 0) {
            const dist = getPaintTouchDist(e.touches[0], e.touches[1]);
            const scaleFactor = dist / paintPinchStartDist;
            // Clamped first so the anchor holds at the zoom limits.
            paintZoomScale = Math.min(PAINT_MAX_ZOOM, Math.max(PAINT_MIN_ZOOM, paintPinchStartScale * scaleFactor));

            // Keeps the pinched point under the fingers.
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - paintPinchCentre.x;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - paintPinchCentre.y;
            paintTranslateX = midX - paintZoomScale * paintPinchAnchor.x;
            paintTranslateY = midY - paintZoomScale * paintPinchAnchor.y;

            // Not limited while pinching (that pulled the image away from the fingers); settlePaintTransform() at the end.
            applyPaintTransform();
        } else if (e.touches.length === 1) {
            if (pendingPaintTimer) {
                // Real movement past PAINT_MOVE_THRESHOLD_PX (globals.js) confirms a single-finger drag, so commit immediately instead of waiting out the delay.
                const dx = e.touches[0].clientX - pendingPaintTouch.clientX;
                const dy = e.touches[0].clientY - pendingPaintTouch.clientY;
                if (Math.hypot(dx, dy) >= PAINT_MOVE_THRESHOLD_PX) {
                    clearTimeout(pendingPaintTimer);
                    pendingPaintTimer = null;
                    startPaint(pendingPaintTouch);
                    pendingPaintTouch = null;
                } else {
                    return;
                }
            }
            // isDrawing is only true once a pending paint has committed, so a leftover finger after a pinch doesn't start drawing.
            if (isDrawing) painting(e.touches[0]);
        }
    }, {
        passive: false
    });
    mainCanvas.addEventListener('touchend', (e) => {
        if (currentInpaintTopMode === 'img2img' && !(typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode)) return;
        if (e.cancelable) e.preventDefault();
        if (e.touches.length < 2 && paintPinchStartDist > 0) settlePaintTransform();
        if (e.touches.length < 2) paintPinchStartDist = 0;
        if (e.touches.length === 0) {
            // A pending paint never confirmed by a move or the delay is a quick tap: commit via startPaint()+stopPaint() with no painting() call in between.
            if (pendingPaintTimer) {
                clearTimeout(pendingPaintTimer);
                pendingPaintTimer = null;
                if (pendingPaintTouch) {
                    startPaint(pendingPaintTouch);
                    pendingPaintTouch = null;
                }
            }
            stopPaint();
        }
    }, {
        passive: false
    });
    // As editorCanvas's touchcancel: reset isDrawing and paintPinchStartDist after an interrupted gesture.
    mainCanvas.addEventListener('touchcancel', () => {
        if (currentInpaintTopMode === 'img2img' && !(typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode)) return;
        // An interrupted gesture isn't a completed tap: discard a pending paint.
        if (pendingPaintTimer) {
            clearTimeout(pendingPaintTimer);
            pendingPaintTimer = null;
            pendingPaintTouch = null;
        }
        if (paintPinchStartDist > 0) settlePaintTransform();
        paintPinchStartDist = 0;
        stopPaint();
    }, {
        passive: false
    });

    mainCanvas.addEventListener('mousedown', (e) => { blurActiveTextField(); startPaint(e); });
    mainCanvas.addEventListener('mousemove', painting);
    mainCanvas.addEventListener('mouseup', stopPaint);
    mainCanvas.addEventListener('mouseleave', stopPaint);
}

// Blurring stops the view snapping back to the textarea on each stroke and the cursor blinking after the keyboard closes.
function blurActiveTextField() {
    const active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
        active.blur();
    }
}

// The on-screen keyboard shrinks the visual viewport well below the screen height.
function isKeyboardUp() {
    return !!window.visualViewport && window.visualViewport.height < screen.height * 0.7;
}

// FIX: Set image as background instead of drawing it (allows real erasing)
// Clears the loaded Inpaint image and returns to the upload screen (without NEW IMAGE's file picker on top).
window.clearInpaintImage = function() {
    if (window.InpFullscreen) InpFullscreen.close();
    // If the X button was clicked during ComfyUI masking, exit Comfy mode cleanly
    if (typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode && typeof cancelComfyMasking === 'function') {
        cancelComfyMasking(true); // true = stay on INP tab and show the Upload Image box
        return;
    }

    sourceImageB64 = null;
    editorImage = null;
    // Belongs to the image just cleared - see inpSourceMetadata (globals.js).
    inpSourceMetadata = null;
    editorPendingMetadataPromise = null;
    inpSourceTextChunks = null;
    upscaleSourceBadges = null;
    editorPendingBadges = null;
    editorPendingTextChunksPromise = null;

    if (mainCtx && mainCanvas) mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
    if (mainCanvas) mainCanvas.style.backgroundImage = 'none';
    paintBackgroundUrl(null);
    historyStates.forEach(revokeHistoryState);
    historyStates = [];

    const uploadInput = document.getElementById('inpUpload');
    if (uploadInput) uploadInput.value = ''; // allow re-selecting the same file

    // A ControlNet image is tied to this source image; inp and img2img are cleared together (they share the canvas). Reuses clearControlNetImage() (network.js).
    if (typeof clearControlNetImage === 'function') {
        ['inp', 'img2img'].forEach(mode => {
            for (let u = 0; u < (window.CN_MAX || 3); u++) clearControlNetImage(mode, u);
        });
    }

    // Ensure no leftover Comfy classes block the upload container
    const viewInp = document.getElementById('view-inp');
    if (viewInp) viewInp.classList.remove('comfy-mode-active');
    if (typeof isolateComfyMaskingDOM === 'function') isolateComfyMaskingDOM(false);

    document.getElementById('inpTopModeSwitcher').classList.add('hidden');
    // Clearing the image keeps the current sub-mode: re-apply its visibility rules via currentInpaintTopMode.
    if (typeof setInpaintTopMode === 'function') setInpaintTopMode(currentInpaintTopMode);
}

// Stand-in for a {visual, mask} history entry for the blank starting state (see resetInpaintCanvas()); undoLastStroke() checks for it by reference.
const BLANK_HISTORY_MARKER = { blank: true };

// Object URLs need explicit revocation. Called wherever a history entry becomes unreachable (oldest over the cap, undone, or array discarded).
function revokeHistoryState(state) {
    if (!state || state === BLANK_HISTORY_MARKER) return;
    try { URL.revokeObjectURL(state.strokeLayer); } catch (e) {}
    try { URL.revokeObjectURL(state.mask); } catch (e) {}
}

// Serialises saveHistory() pushes so overlapping saves commit in call order (toBlob() snapshots pixels synchronously but encodings may finish out of order).
let historySaveQueue = Promise.resolve();

// The picture behind the paint canvas as a blob URL (one copy of the bytes) instead of the ~3 MB data URL in its style.
let paintBgUrl = null, paintBgSrc = null;
function paintBackgroundUrl(src) {
    if (paintBgUrl && src === paintBgSrc) return paintBgUrl;
    if (paintBgUrl) { try { URL.revokeObjectURL(paintBgUrl); } catch (e) {} paintBgUrl = null; }
    paintBgSrc = src;
    if (!src || !/^data:/.test(src)) return src;
    try {
        const i = src.indexOf(','), mime = src.slice(5, i).split(';')[0] || 'image/png', bin = atob(src.slice(i + 1));
        const bytes = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
        paintBgUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
        return paintBgUrl;
    } catch (e) { return src; }
}

function resetInpaintCanvas() {
    if (!sourceImageB64) return;

    // A fresh image or crop shouldn't inherit the previous zoom/pan.
    if (typeof resetPaintZoom === 'function') resetPaintZoom();

    // Nor the previous image's paint via the mode-switch snapshot (globals.js).
    hasInpaintModeSwitchSnapshot = false;

    // 1. Set CSS Background
    mainCanvas.width = editorTargetW;
    mainCanvas.height = editorTargetH;
    mainCanvas.style.backgroundImage = `url(${paintBackgroundUrl(sourceImageB64)})`;
    mainCanvas.style.backgroundSize = "100% 100%";
    // Sized alongside mainCanvas (see painting()).
    strokeLayerCanvas.width = editorTargetW;
    strokeLayerCanvas.height = editorTargetH;

    // 2. Clear Visual Canvas (It should only hold strokes)
    mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);

    // 3. Reset Mask Canvas (Solid Black)
    maskCanvas.width = editorTargetW;
    maskCanvas.height = editorTargetH;
    maskCtx.fillStyle = "black";
    maskCtx.fillRect(0, 0, maskCanvas.width, maskCanvas.height);

    // A blank marker instead of saveHistory() skips toBlob() for this always-reproducible state (clear visual, solid black mask); undoLastStroke() never reads real data for the first entry.
    historyStates.forEach(revokeHistoryState);
    historyStates = [BLANK_HISTORY_MARKER];
}

function startPaint(e) {
    if (currentInpaintTopMode === 'img2img' && !(typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode)) return; // no mask painting in img2img mode
    isDrawing = true;
    document.getElementById('paintBox')?.classList.add('painting');
    // Cached once for the whole stroke (see globals.js).
    currentStrokeBrushSize = document.getElementById('brushSize').value;
    const rect = mainCanvas.getBoundingClientRect();
    const scaleX = mainCanvas.width / rect.width;
    const scaleY = mainCanvas.height / rect.height;

    const clientX = e.clientX;
    const clientY = e.clientY;

    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    mainCtx.beginPath();
    mainCtx.moveTo(x, y);
    maskCtx.beginPath();
    maskCtx.moveTo(x, y);

    // strokeLayerCanvas is not cleared here: it persists as the accumulated full-opacity shape of every stroke in the session, so separate strokes don't stack their 0.5-alpha passes (painting opaque over opaque with source-over never darkens). Only beginPath()/moveTo() runs, starting a fresh path; the canvas is cleared by saveHistory()/undoLastStroke() or a full reset (resetInpaintCanvas()).
    strokeLayerCtx.beginPath();
    strokeLayerCtx.moveTo(x, y);
}

function painting(e) {
    if (!isDrawing) return;
    const rect = mainCanvas.getBoundingClientRect();
    const scaleX = mainCanvas.width / rect.width;
    const scaleY = mainCanvas.height / rect.height;

    const clientX = e.clientX;
    const clientY = e.clientY;

    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    const size = currentStrokeBrushSize;
    const strokeAlpha = (typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode && typeof activeEditorMode !== 'undefined' && activeEditorMode === 'paint') ? 1.0 : 0.5;

    maskCtx.lineWidth = size;
    maskCtx.lineCap = 'round';
    maskCtx.lineJoin = 'round';

    if (currentBrushMode === 'draw') {
        // Painted onto the persistent strokeLayerCanvas (see startPaint()); mainCanvas is rebuilt from the full accumulated shape at one 0.5 globalAlpha pass, so separate strokes don't compound.
        strokeLayerCtx.lineWidth = size;
        strokeLayerCtx.lineCap = 'round';
        strokeLayerCtx.lineJoin = 'round';
        strokeLayerCtx.globalCompositeOperation = 'source-over';
        strokeLayerCtx.strokeStyle = strokeAlpha === 1 ? activePaintColor : 'rgba(255, 165, 0, 1)';
        strokeLayerCtx.lineTo(x, y);
        strokeLayerCtx.stroke();

        mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
        mainCtx.globalAlpha = strokeAlpha;
        mainCtx.drawImage(strokeLayerCanvas, 0, 0);
        mainCtx.globalAlpha = 1;

        maskCtx.globalCompositeOperation = 'source-over';
        maskCtx.strokeStyle = 'white';
        maskCtx.lineTo(x, y);
        maskCtx.stroke();
    } else {
        // Erase mode also cuts the shape out of strokeLayerCanvas, since mainCanvas is rebuilt from it on every draw stroke. destination-out has no double-erase stacking problem.
        strokeLayerCtx.lineWidth = size;
        strokeLayerCtx.lineCap = 'round';
        strokeLayerCtx.lineJoin = 'round';
        strokeLayerCtx.globalCompositeOperation = 'destination-out';
        strokeLayerCtx.strokeStyle = 'rgba(0,0,0,1)';
        strokeLayerCtx.lineTo(x, y);
        strokeLayerCtx.stroke();
        strokeLayerCtx.globalCompositeOperation = 'source-over';

        mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
        mainCtx.globalAlpha = strokeAlpha;
        mainCtx.drawImage(strokeLayerCanvas, 0, 0);
        mainCtx.globalAlpha = 1;

        maskCtx.globalCompositeOperation = 'source-over'; // Paint over with black
        maskCtx.strokeStyle = 'black';
        maskCtx.lineTo(x, y);
        maskCtx.stroke();
    }
}

function stopPaint() {
    document.getElementById('paintBox')?.classList.remove('painting');
    if (isDrawing) {
        isDrawing = false;
        mainCtx.closePath();
        maskCtx.closePath();
        mainCtx.globalCompositeOperation = 'source-over';
        // FIX: Removed destructive logic that was wiping the canvas
        saveHistory();
    }
}

function saveHistory() {
    // Async (toBlob + object URLs) instead of the synchronous toDataURL(), which blocked the main thread on every stroke end (as PROCEED). targetArray is captured now, so a stale save lands in the old array if the image resets while encoding.
    const targetArray = historyStates;
    // Saves strokeLayerCanvas (the accumulated full-opacity shape) rather than mainCanvas's rendering; mainCanvas is that layer at 0.5 alpha (see painting()), so restoring one and re-deriving the other keeps them in step.
    const strokeLayerBlobPromise = new Promise(resolve => strokeLayerCanvas.toBlob(resolve));
    const maskBlobPromise = new Promise(resolve => maskCanvas.toBlob(resolve));
    historySaveQueue = historySaveQueue.then(async () => {
        const [strokeLayerBlob, maskBlob] = await Promise.all([strokeLayerBlobPromise, maskBlobPromise]);
        if (targetArray.length > 10) revokeHistoryState(targetArray.shift());
        targetArray.push({
            strokeLayer: URL.createObjectURL(strokeLayerBlob),
            mask: URL.createObjectURL(maskBlob)
        });
    });
}

window.undoLastStroke = async function() {
    // Waits for still-encoding saveHistory() calls so a quick undo doesn't act on a stale array.
    await historySaveQueue;
    if (historyStates.length > 1) {
        revokeHistoryState(historyStates.pop());
        const lastState = historyStates[historyStates.length - 1];
        if (lastState === BLANK_HISTORY_MARKER) {
            // The same clear/fill as resetInpaintCanvas(), directly on the canvas (no snapshot to load).
            strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
            mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
            maskCtx.fillStyle = "black";
            maskCtx.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
            return;
        }
        const imgS = new Image();
        imgS.src = lastState.strokeLayer;
        const imgM = new Image();
        imgM.src = lastState.mask;
        imgS.onload = () => {
            // Restores the accumulated shape layer, then re-derives mainCanvas from it.
            strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
            strokeLayerCtx.drawImage(imgS, 0, 0);
            mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
            mainCtx.globalAlpha = isComfyMaskingMode && activeEditorMode === 'paint' ? 1 : 0.5;
            mainCtx.drawImage(strokeLayerCanvas, 0, 0);
            mainCtx.globalAlpha = 1;
        };
        imgM.onload = () => {
            maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
            maskCtx.drawImage(imgM, 0, 0);
        }
    } else {
        resetInpaintCanvas();
    }
}

window.clearMask = () => resetInpaintCanvas();
window.setBrushMode = function(mode) {
    currentBrushMode = mode;
    // Scoped by ID (the old broad selector also cleared mode-fill/mode-mask when DRAW/ERASE was tapped).
    document.getElementById('tool-draw').classList.toggle('active', mode === 'draw');
    document.getElementById('tool-erase').classList.toggle('active', mode === 'erase');
    document.getElementById('fbbTool')?.classList.toggle('erase', mode === 'erase');
    const sizeLab = document.getElementById('brushSizeLab'); if (sizeLab) sizeLab.textContent = mode === 'erase' ? 'Eraser Size' : 'Brush Size';
    document.getElementById('brushSizeFloat')?.setAttribute('aria-label', mode === 'erase' ? 'Eraser size' : 'Brush size');
    if (window.InpFullscreen) InpFullscreen.sync();
}
window.setInpaintMode = function(mode) {
    currentInpaintMode = mode;
    document.getElementById('mode-fill').classList.toggle('active', mode === 'fill');
    document.getElementById('mode-mask').classList.toggle('active', mode === 'mask');
    // Whole/Masked is a plain global (currentInpaintMode) with no element to read a .value from, so it gets its own storage key, saved on every call here (toggle buttons, Load Default, restoreInpaintModeState).
    try { localStorage.setItem('bojro_inp_mask_mode', mode); } catch (e) {}
}

// Switches between mask-based Inpaint and whole-image img2img (no mask). They share the image and canvas, but Prompt, Negative, Generation Params and Denoising Strength are saved and restored separately per mode. Batch Count is excluded (resetPerGenerationFieldsOnBoot(), boot.js).
const INPAINT_SHARED_STATE_FIELDS = ['inp_prompt', 'inp_neg', 'inp_steps', 'inp_cfg', 'inp_sampler', 'inp_scheduler', 'denoisingStrength'];

// Fallback defaults per mode, used only when nothing is saved.
const INPAINT_MODE_DEFAULTS = {
    inpaint: { inp_prompt: 'original', inp_neg: 'bad quality, blur', inp_steps: '25', inp_cfg: '7', denoisingStrength: '0.75', inp_batch_count: '1' },
    img2img: { inp_prompt: '', inp_neg: 'bad quality, blur', inp_steps: '25', inp_cfg: '7', denoisingStrength: '0.5', inp_batch_count: '1' }
};

function saveInpaintModeState(mode) {
    INPAINT_SHARED_STATE_FIELDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) localStorage.setItem(`bojro_${mode}_state_${id}`, el.value);
    });
}

// Persists every field here (steps/cfg/sampler/scheduler/denoising/batch count) as it changes, not only on mode-switch/preset events. Reads currentInpaintTopMode since the fields are shared. No-op on Upscale.
function saveCurrentInpaintModeStateLive() {
    if (typeof currentInpaintTopMode !== 'undefined' && currentInpaintTopMode) {
        saveInpaintModeState(currentInpaintTopMode);
    }
}

function restoreInpaintModeState(mode) {
    const defaults = INPAINT_MODE_DEFAULTS[mode] || {};
    INPAINT_SHARED_STATE_FIELDS.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const saved = localStorage.getItem(`bojro_${mode}_state_${id}`);
        if (saved !== null) {
            el.value = saved;
        } else if (defaults.hasOwnProperty(id)) {
            el.value = defaults[id];
        }
        // sampler/scheduler are populated from the server, so setting .value before the list exists is ignored.
        if (id === 'denoisingStrength') {
            const dv = document.getElementById('denoiseVal');
            if (dv) dv.innerText = Number(el.value).toFixed(2);
        }
    });

    // Direct .value assignments fire no events, so refresh the sampler/scheduler triggers and preset tracking.
    if (typeof updateModelPickerTriggerText === 'function') ['inp_sampler', 'inp_scheduler'].forEach(updateModelPickerTriggerText);
    if (typeof updateNegPromptDimming === 'function') updateNegPromptDimming('inp');
    if (typeof clearActiveImg2imgPreset === 'function') clearActiveImg2imgPreset();
}

let inpaintModeInitialized = false; // guards against the very first setInpaintTopMode() call (during boot) saving over real stored state with un-restored HTML defaults

window.setInpaintTopMode = function(mode) {
    // Captured before currentInpaintTopMode is overwritten: both the snapshot-and-clear and restore branches need the previous mode.
    const previousMode = currentInpaintTopMode;

    // Also decides whether the restore call below runs (it needs a genuine switch).
    const isGenuineSwitch = !inpaintModeInitialized || previousMode !== mode;

    // Save the outgoing mode's fields, but not on the very first call (the fields still hold HTML defaults).
    if (inpaintModeInitialized && currentInpaintTopMode && currentInpaintTopMode !== mode) {
        saveInpaintModeState(currentInpaintTopMode);
    }
    inpaintModeInitialized = true;

    // Inpaint and img2img share the canvas, so snapshot mainCanvas's paint and maskCanvas's mask data into offscreen canvases when leaving Inpaint and restore them on returning. Skipped for the boot-time call and same-mode "switches".
    if (previousMode && previousMode !== mode) {
        if (previousMode === 'inpaint' && mainCanvas && maskCanvas) {
            // Snapshots strokeLayerCanvas (the accumulated full-opacity shape), not mainCanvas, for the same reason as saveHistory().
            inpaintModeSwitchSnapshot.width = strokeLayerCanvas.width;
            inpaintModeSwitchSnapshot.height = strokeLayerCanvas.height;
            inpaintModeSwitchSnapshotCtx.clearRect(0, 0, inpaintModeSwitchSnapshot.width, inpaintModeSwitchSnapshot.height);
            inpaintModeSwitchSnapshotCtx.drawImage(strokeLayerCanvas, 0, 0);

            inpaintModeSwitchMaskSnapshot.width = maskCanvas.width;
            inpaintModeSwitchMaskSnapshot.height = maskCanvas.height;
            inpaintModeSwitchMaskSnapshotCtx.clearRect(0, 0, inpaintModeSwitchMaskSnapshot.width, inpaintModeSwitchMaskSnapshot.height);
            inpaintModeSwitchMaskSnapshotCtx.drawImage(maskCanvas, 0, 0);

            hasInpaintModeSwitchSnapshot = true;
            strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
            mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
        } else if (mode === 'inpaint' && hasInpaintModeSwitchSnapshot && mainCanvas && maskCanvas &&
                   inpaintModeSwitchSnapshot.width === mainCanvas.width && inpaintModeSwitchSnapshot.height === mainCanvas.height) {
            // The dimension check guards against a new image loaded while away; resetInpaintCanvas() also invalidates the flag.
            strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
            strokeLayerCtx.drawImage(inpaintModeSwitchSnapshot, 0, 0);
            mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
            mainCtx.globalAlpha = 0.5;
            mainCtx.drawImage(strokeLayerCanvas, 0, 0);
            mainCtx.globalAlpha = 1;
            maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
            maskCtx.drawImage(inpaintModeSwitchMaskSnapshot, 0, 0);
        }
    }

    currentInpaintTopMode = mode;
    if (typeof refreshLowBitsControls === 'function') refreshLowBitsControls(); // Low Bits follows the checkpoint of the view now in front
    document.getElementById('topmode-inpaint').classList.toggle('active', mode === 'inpaint');
    document.getElementById('topmode-img2img').classList.toggle('active', mode === 'img2img');
    document.getElementById('topmode-upscale').classList.toggle('active', mode === 'upscale');

    const isUpscale = mode === 'upscale';

    // Upscale has its own panel. The upload box hides based on sourceImageB64, not isUpscale alone.
    document.getElementById('img-input-container').classList.toggle('hidden', !!sourceImageB64);
    document.getElementById('canvasWrapper').classList.toggle('hidden', isUpscale || !sourceImageB64);
    document.getElementById('upscaleWrapper').classList.toggle('hidden', !isUpscale || !sourceImageB64);
    if (typeof updateInpResultsAreaVisibility === 'function') updateInpResultsAreaVisibility();
    // Preview toggle on this tab depends on the sub-mode (hidden for Upscale).
    if (typeof updateInpPreviewToggleVisibility === 'function') updateInpPreviewToggleVisibility();

    if (isUpscale) {
        if (typeof renderUpscalePreview === 'function') renderUpscalePreview();
        localStorage.setItem('bojroInpaintTopMode', mode);
        return; // none of the inpaint/img2img field restore/visibility logic below applies
    }

    // Gated by isGenuineSwitch so it only restores on a real mode switch (not discarding live edits).
    if (isGenuineSwitch) restoreInpaintModeState(mode);
    updateCanvasTouchBehavior();
    if (typeof updateInpaintNegativePromptVisibility === 'function') updateInpaintNegativePromptVisibility();
    // Checked for both sub-modes: the Flux CLIP/T5 row (ui.js) is a separate element per sub-mode with its own checkpoint.
    if (typeof updateInpFluxModuleVisibility === 'function') {
        updateInpFluxModuleVisibility('inp');
        updateInpFluxModuleVisibility('img2img');
    }
    // Refresh here too so the hint isn't blank until Steps/Denoising are touched.
    if (typeof updateDenoiseStepHint === 'function') updateDenoiseStepHint();

    const isInpaint = mode === 'inpaint';
    document.getElementById('inpaintOnlyControls').classList.toggle('hidden', !isInpaint);
    document.getElementById('maskOnlyControls').classList.toggle('hidden', !isInpaint);
    document.getElementById('maskedContentGroup').classList.toggle('hidden', !isInpaint);
    document.getElementById('maskToolButtons').classList.toggle('hidden', !isInpaint);
    document.getElementById('inpModelRow').classList.toggle('hidden', !isInpaint);
    document.getElementById('img2imgModelRow').classList.toggle('hidden', isInpaint);
    document.getElementById('inpVaeTeGroup').classList.toggle('hidden', !isInpaint);
    document.getElementById('inpAdetailerGroup').classList.toggle('hidden', !isInpaint);
    document.getElementById('inpControlnetGroup').classList.toggle('hidden', !isInpaint);
    document.getElementById('img2imgVaeTeGroup').classList.toggle('hidden', isInpaint);
    document.getElementById('img2imgAdetailerGroup').classList.toggle('hidden', isInpaint);
    document.getElementById('img2imgControlnetGroup').classList.toggle('hidden', isInpaint);
    document.getElementById('inp_add_lora_btn').classList.toggle('hidden', !isInpaint);
    document.getElementById('img2img_add_lora_btn').classList.toggle('hidden', isInpaint);
    document.getElementById('img2imgColorCorrectionRow').classList.toggle('hidden', isInpaint);
    document.getElementById('img2imgPresetsBtn').classList.toggle('hidden', isInpaint);
    document.getElementById('img2imgStylesBtn').classList.toggle('hidden', isInpaint);
    // The import-from-image-metadata buttons are img2img only: there the prompt describes the whole image. In Inpaint the box describes only the masked region.
    document.getElementById('img2imgImportPromptBtn').classList.toggle('hidden', isInpaint);
    document.getElementById('img2imgImportNegBtn').classList.toggle('hidden', isInpaint);

    localStorage.setItem('bojroInpaintTopMode', mode);
    // The restore can change thumb-only sliders without their drag handler, so resync them all here.
    THUMB_ONLY_SLIDER_IDS.forEach(syncThumbOnlySliderPosition);
}

// The real <input> is inert (pointer-events:none, .thumb-only-slider); a .slider-fake-thumb is the only draggable element. The input's value/min/max/step stay the source of truth: the thumb is positioned from them and writes back via a real 'input' event.
const THUMB_ONLY_SLIDER_IDS = ['inp_mask_blur', 'inp_padding', 'denoisingStrength', 'brushSize', 'brushSizeFloat', 'brushSizeFs', 'cfgWeight'];

function syncThumbOnlySliderPosition(sliderId) {
    const input = document.getElementById(sliderId);
    const thumb = document.querySelector(`.slider-fake-thumb[data-for="${sliderId}"]`);
    if (!input || !thumb) return;
    const wrap = thumb.parentElement;
    const wrapRect = wrap.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    if (inputRect.width === 0) return; // Not visible right now - nothing to position against.
    const min = parseFloat(input.min) || 0;
    const max = parseFloat(input.max) || 100;
    const value = parseFloat(input.value);
    const percent = max > min ? (value - min) / (max - min) : 0;
    const thumbX = (inputRect.left - wrapRect.left) + percent * inputRect.width;
    thumb.style.left = `${thumbX}px`;
}

function initThumbOnlySlider(sliderId) {
    const input = document.getElementById(sliderId);
    const thumb = document.querySelector(`.slider-fake-thumb[data-for="${sliderId}"]`);
    if (!input || !thumb) return;

    // Hysteresis stops a finger near a step boundary from flickering between values: a new step commits only once the finger passes the midpoint plus HYSTERESIS_STEP_FRACTION (0.4).
    let lastStepIndex = null;
    const HYSTERESIS_STEP_FRACTION = 0.4;

    function valueFromClientX(clientX) {
        const inputRect = input.getBoundingClientRect();
        const min = parseFloat(input.min) || 0;
        const max = parseFloat(input.max) || 100;
        // data-drag-step: a coarser step for dragging than the input's own (Denoising: 0.05, with − / + in 0.01).
        const step = parseFloat(input.dataset.dragStep || input.step) || 1;
        const rawPercent = inputRect.width > 0 ? (clientX - inputRect.left) / inputRect.width : 0;
        const clampedPercent = Math.min(1, Math.max(0, rawPercent));
        const rawValue = min + clampedPercent * (max - min);
        const rawStepIndex = (rawValue - min) / step;

        let steppedIndex;
        if (lastStepIndex === null || Math.abs(rawStepIndex - lastStepIndex) > 0.5 + HYSTERESIS_STEP_FRACTION) {
            // No committed step yet, or the finger moved well past the last one: plain nearest-step rounding.
            steppedIndex = Math.round(rawStepIndex);
        } else {
            // Within the sticky margin of the committed step: stay on it.
            steppedIndex = lastStepIndex;
        }
        lastStepIndex = steppedIndex;

        const stepped = steppedIndex * step + min;
        // Round to step's own number of decimals so floating-point steps don't leave values like 0.7300000000000001 (a no-op for integer steps).
        const decimals = (step.toString().split('.')[1] || '').length;
        return parseFloat(Math.min(max, Math.max(min, stepped)).toFixed(decimals));
    }

    thumb.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        thumb.setPointerCapture(e.pointerId);
        thumb.classList.add('dragging');
        lastStepIndex = null;
        input.value = valueFromClientX(e.clientX);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        syncThumbOnlySliderPosition(sliderId);
    });
    thumb.addEventListener('pointermove', (e) => {
        if (!thumb.classList.contains('dragging')) return;
        input.value = valueFromClientX(e.clientX);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        syncThumbOnlySliderPosition(sliderId);
    });
    const endDrag = (e) => {
        if (!thumb.classList.contains('dragging')) return;
        thumb.classList.remove('dragging');
        try { thumb.releasePointerCapture(e.pointerId); } catch (err) {}
        input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);

    syncThumbOnlySliderPosition(sliderId);
}

THUMB_ONLY_SLIDER_IDS.forEach(initThumbOnlySlider);

// − / + beside a slider's value: moves it by delta (0.01) within its range, as if typed, so its input/change handlers
// save it. Dragging afterwards snaps back to the slider's own drag step.
window.nudgeSlider = function (id, delta) {
    const input = document.getElementById(id);
    if (!input) return;
    const min = parseFloat(input.min), max = parseFloat(input.max);
    const v = Math.min(max, Math.max(min, Math.round((parseFloat(input.value) + delta) * 100) / 100));
    input.value = v.toFixed(2);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (THUMB_ONLY_SLIDER_IDS.includes(id)) syncThumbOnlySliderPosition(id);
};
// The thumb position comes from the input's rendered width, which a rotation, resize or the tab becoming visible can change without the value changing.
window.addEventListener('resize', () => THUMB_ONLY_SLIDER_IDS.forEach(syncThumbOnlySliderPosition));

// Floating Brush Size and brush size preview.
(function () {
    const main = document.getElementById('brushSize');
    const float = document.getElementById('brushSizeFloat');
    const bar = document.getElementById('floatingBrushBar');
    const preview = document.getElementById('brushSizePreview');
    const mainThumb = document.querySelector('.slider-fake-thumb[data-for="brushSize"]');
    if (!mainThumb || !main || !float || !bar || !preview) return;
    const GAP = 10;
    // Toast container is after this script in index.html, so looked up on use.
    let toastBottom = null;
    const toastBox = () => {
        const el = document.getElementById('appToastContainer');
        if (el && toastBottom === null) toastBottom = el.style.bottom;
        return el;
    };

    const dockTop = () => document.querySelector('.glass-dock')?.getBoundingClientRect().top ?? window.innerHeight;

    const mainWrap = main.closest('.slider-fake-thumb-wrap') || main;
    // Shown once the whole real slider (thumb included) is behind the dock, with the canvas on screen. The real slider
    // is hidden meanwhile (its space kept), so it doesn't show moving in the gap under a floating dock.
    function update() {
        const on = localStorage.getItem('bojroFloatingBrushSize') !== 'false';
        if (!on || main.offsetParent === null || document.body.classList.contains('inp-fs-open')) { hide(); return; }
        const r = mainThumb.getBoundingClientRect();
        const limit = dockTop();
        const c = mainCanvas ? mainCanvas.getBoundingClientRect() : null;
        const canvasOnScreen = !!c && c.bottom > 0 && c.top < limit;
        const track = main.getBoundingClientRect();
        if (!(r.width > 0 && canvasOnScreen && Math.min(track.top, r.top) >= limit && !isKeyboardUp())) { hide(); return; }
        bar.classList.remove('hidden');
        document.getElementById('paintBox')?.classList.add('fbb-on');
        mainWrap.style.visibility = 'hidden';
        bar.style.bottom = `${window.innerHeight - limit + GAP}px`;
        // Toasts sit just above the dock, so lift them over the bar while it shows.
        const toasts = toastBox();
        if (toasts) toasts.style.bottom = `${Math.max(parseFloat(toastBottom) || 0, window.innerHeight - bar.getBoundingClientRect().top + GAP)}px`;
        if (float.value !== main.value) float.value = main.value;
        syncThumbOnlySliderPosition('brushSizeFloat');
    }
    function hide() {
        if (bar.classList.contains('hidden')) return;
        bar.classList.add('hidden');
        document.getElementById('paintBox')?.classList.remove('fbb-on');
        mainWrap.style.visibility = '';
        const toasts = toastBox();
        if (toasts) toasts.style.bottom = toastBottom;
    }
    window.updateFloatingBrushBar = update;

    let queued = false;
    const schedule = () => {
        if (queued || (bar.classList.contains('hidden') && localStorage.getItem('bojroFloatingBrushSize') === 'false')) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; update(); });
    };
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    // Tab, mode and image changes.
    const mo = new MutationObserver(schedule);
    ['view-inp', 'canvasWrapper', 'inpaintOnlyControls'].forEach(id => {
        const el = document.getElementById(id);
        if (el) mo.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
    });

    // Brush-sized circle in the middle of the visible canvas.
    let hideTimer = null;
    function showPreview(size) {
        if (!mainCanvas || !mainCanvas.width) return;
        const c = mainCanvas.getBoundingClientRect();
        if (!c.width) return;
        const d = size * c.width / mainCanvas.width;
        const fsBar = document.body.classList.contains('inp-fs-open') ? document.querySelector('.inp-fs-bar') : null;
        const bottomLimit = fsBar ? fsBar.getBoundingClientRect().top : bar.classList.contains('hidden') ? dockTop() : bar.getBoundingClientRect().top;
        const top = Math.max(c.top, 0), bottom = Math.min(c.bottom, bottomLimit);
        const left = Math.max(c.left, 0), right = Math.min(c.right, window.innerWidth);
        const cx = right > left ? (left + right) / 2 : window.innerWidth / 2;
        const cy = bottom > top ? (top + bottom) / 2 : bottomLimit / 2;
        preview.style.width = preview.style.height = `${d}px`;
        preview.style.left = `${cx - d / 2}px`;
        preview.style.top = `${cy - d / 2}px`;
        preview.classList.toggle('erase', currentBrushMode === 'erase');
        preview.classList.add('visible');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => preview.classList.remove('visible'), 700);
    }

    main.addEventListener('input', () => {
        if (float.value !== main.value) { float.value = main.value; syncThumbOnlySliderPosition('brushSizeFloat'); }
        if (window.InpFullscreen) InpFullscreen.sync();
        showPreview(parseFloat(main.value));
    });
    float.addEventListener('input', () => {
        main.value = float.value;
        syncThumbOnlySliderPosition('brushSize');
        showPreview(parseFloat(float.value));
    });
})();

// 1. Mode Switching & UI Logic
function setCanvasMode(mode) {
    activeEditorMode = mode;
    
    document.getElementById('canvas-mode-mask')?.classList.toggle('active', mode === 'mask');
    document.getElementById('canvas-mode-paint')?.classList.toggle('active', mode === 'paint');
    
    const colorPicker = document.getElementById('paintColorPicker');
    if (colorPicker) {
        colorPicker.classList.toggle('hidden', mode !== 'paint');
    }
}

function updatePaintColor(hexColor) {
    activePaintColor = hexColor.toLowerCase();
    document.querySelectorAll('#paintSwatches button').forEach(b => b.setAttribute('aria-pressed', b.dataset.hex === activePaintColor));
    const preview = document.querySelector('#paintCustom span');
    if (preview) preview.style.backgroundColor = activePaintColor;
}

function initPaintPalette(bar) {
    const swatches = bar.querySelector('#paintSwatches');
    for (const hex of ['ff0000','ff7a00','ffeb3b','00e676','00e5ff','2979ff','d500f9','ffffff','888888','000000']) {
        const b = document.createElement('button');
        b.dataset.hex = '#' + hex;
        b.setAttribute('aria-label', b.dataset.hex);
        b.style.backgroundColor = b.dataset.hex;
        b.onclick = () => updatePaintColor(b.dataset.hex);
        swatches.append(b);
    }
}

function closePaintRgb() {
    document.getElementById('paintRgbModal').classList.add('hidden');
}

function openPaintRgb() {
    const hex = document.getElementById('paintHex'), apply = document.getElementById('applyPaintRgb');
    const channels = document.getElementById('paintChannels');
    channels.replaceChildren();
    const fields = ['Red','Green','Blue'].map(name => {
        const row = document.createElement('div');
        row.innerHTML = `<b>${name[0]}</b><input type="range" min="0" max="255" aria-label="${name} slider">
            <input type="number" min="0" max="255" inputmode="numeric" aria-label="${name}">`;
        channels.append(row);
        return [...row.querySelectorAll('input')];
    });
    function sync(source) {
        if (source === hex) {
            const match = /^#?([0-9a-f]{6})$/i.exec(hex.value.trim());
            if (!match) { apply.disabled = true; return; }
            fields.forEach(([slider,number],i) => {
                number.value = slider.value = parseInt(match[1].slice(i*2,i*2+2),16);
            });
        } else {
            if (fields.some(([,n]) => !n.value || !n.validity.valid)) { apply.disabled = true; return; }
            hex.value = '#' + fields.map(([,n]) => (+n.value).toString(16).padStart(2,'0')).join('').toUpperCase();
        }
        apply.disabled = false;
        const color = '#' + hex.value.trim().replace(/^#/,'');
        document.getElementById('paintPreview').style.backgroundColor = color;
        apply.onclick = () => { updatePaintColor(color); closePaintRgb(); };
    }
    for (const [slider,number] of fields) {
        slider.oninput = () => { number.value = slider.value; sync(slider); };
        number.oninput = () => {
            if (number.value && number.validity.valid) slider.value = number.value;
            sync(number);
        };
    }
    hex.value = activePaintColor.toUpperCase();
    hex.oninput = () => sync(hex);
    sync(hex);
    document.getElementById('paintRgbModal').classList.remove('hidden');
}

// 3. Fail-Safe Patch for the Delete (Trash) Button
const originalClearMask = window.clearMask;
window.clearMask = function() {
    if (typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode) {
        if (mainCtx && mainCanvas) {
            mainCtx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);
        }
        if (typeof strokeLayerCtx !== 'undefined' && strokeLayerCanvas) {
            strokeLayerCtx.clearRect(0, 0, strokeLayerCanvas.width, strokeLayerCanvas.height);
        }
        if (typeof maskCtx !== 'undefined' && maskCanvas) {
            maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        }
        if (typeof historyStates !== 'undefined') {
            if (typeof revokeHistoryState === 'function') historyStates.forEach(revokeHistoryState);
            historyStates = [BLANK_HISTORY_MARKER];
        }
    } else if (typeof originalClearMask === 'function') {
        originalClearMask();
    }
};

// Horizontal swipe steps through the Inpaint modes and the Generate model tabs, like tapping the next chip; in the Civitai
// tab, Civitai > Hugging Face > ON THE PC > DOWNLOADS (civitai.js swipeTarget).
(function () {
    const INP_ORDER = ['inpaint', 'img2img', 'upscale'];
    const GEN_ORDER = ['xl', 'anima', 'qwen', 'flux', 'krea'];
    const MIN_DX = 60;
    const HOLD_MS = 300;
    // A slider's ball (its track does nothing), or a plain range input (its track moves it).
    const IGNORED = 'input[type="range"]:not(.thumb-only-slider),.slider-fake-thumb,.modal,#inpTopModeSwitcher,#modeSwitcher,#floatingBrushBar';
    let g = null;

    // Slider balls, tab headers, the painting canvas and scrollable areas keep their touches.
    function ignoresSwipe(el, view) {
        if (view.id === 'view-inp' && typeof isComfyMaskingMode !== 'undefined' && isComfyMaskingMode) return true;
        // A window that swipes (Magic Prompt): only another window over it stops it.
        const win = view.classList.contains('modal');
        if (win ? [...document.querySelectorAll('.modal:not(.hidden)')].some(m => m !== view && m.getClientRects().length && (Number(getComputedStyle(m).zIndex) || 0) >= (Number(getComputedStyle(view).zIndex) || 0))
            : bodyScrollLockCount > 0 || [...document.querySelectorAll('.modal:not(.hidden)')].some(m => m.getClientRects().length)) return true;
        const out = el.closest(IGNORED);
        if (out && !(win && out === view)) return true;
        const sel = window.getSelection && window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString()) return true;
        const paintStage = document.getElementById('paintCanvas')?.parentElement;
        for (let e = el; e && e !== view; e = e.parentElement) {
            if (e === paintStage && view.id === 'view-inp' && currentInpaintTopMode === 'inpaint') return true;
            if (e.scrollWidth > e.clientWidth + 1) {
                const ox = getComputedStyle(e).overflowX;
                if (ox === 'auto' || ox === 'scroll') return true;
            }
        }
        return false;
    }

    // Next mode in the swipe direction, or null at either end.
    function nextTarget(view, dx) {
        const step = dx < 0 ? 1 : -1;
        if (view.id === 'llmModal') {
            const want = step > 0 ? 'describe' : 'prompt', btn = document.querySelector(`#llmTabs .toggle-opt[data-tab="${want}"]`);
            if (!btn || btn.classList.contains('active') || btn.classList.contains('hidden') || btn.offsetParent === null) return null;
            return () => window.Describe && Describe.setTab(want);
        }
        // Wildcard editor: swipe left for TEXT, right for LIST (only while the LIST / TEXT switch shows).
        if (view.id === 'wcEditorModal') {
            const seg = document.getElementById('wcViewSeg'), want = step > 0 ? 'text' : 'list';
            const btn = seg && seg.querySelector(`button[data-v="${want}"]`);
            if (!btn || seg.classList.contains('hidden') || seg.offsetParent === null || btn.classList.contains('on')) return null;
            return () => window.WcList && WcList.setView(want);
        }
        if (view.id === 'view-civ') return window.CivitaiTab && CivitaiTab.swipeTarget ? CivitaiTab.swipeTarget(step) : null;
        if (view.id === 'view-inp') {
            if (document.getElementById('inpTopModeSwitcher').classList.contains('hidden')) return null;
            const next = INP_ORDER[INP_ORDER.indexOf(currentInpaintTopMode) + step];
            return next ? () => setInpaintTopMode(next) : null;
        }
        const tabs = GEN_ORDER.filter(m => {
            const b = document.getElementById('btn-' + m);
            return b && b.offsetParent !== null;
        });
        const next = tabs[tabs.indexOf(currentMode) + step];
        return next ? () => setMode(next) : null;
    }

    const TEXT_FIELD = 'textarea,input:not([type]),input[type="text"],input[type="search"],input[type="number"],input[type="url"]';
    let locked = null; // field made read-only for the current touch
    let holdTimer = 0;
    let guardUntil = 0;
    const isEditing = (el) => el && el.matches && el.matches('input,textarea,select,[contenteditable]');
    function release() {
        clearTimeout(holdTimer);
        if (locked) { locked.readOnly = false; delete locked.dataset.touchLock; locked = null; }
    }
    function unfocus() {
        if (isEditing(document.activeElement)) document.activeElement.blur();
    }
    // Undo focus that Android gives a field mid-swipe or just after.
    document.addEventListener('focusin', (e) => {
        if (((g && g.locked) || Date.now() < guardUntil) && isEditing(e.target)) e.target.blur();
    }, true);
    // Lift-off restores the field before the tap's click, so a tap still focuses it.
    document.addEventListener('touchend', release, { capture: true, passive: true });
    document.addEventListener('touchcancel', release, { capture: true, passive: true });

    function attach(view) {
        if (!view) return;
        // el: the touch's element (outside the view: the view itself).
        const start = (e, el) => {
            release();
            g = null;
            guardUntil = 0;
            el = el || e.target;
            if (e.touches.length !== 1 || ignoresSwipe(el, view)) return;
            g = { x0: e.touches[0].clientX, y0: e.touches[0].clientY, sy: window.scrollY, t: Date.now(), locked: false, field: el.closest('input,textarea,select,[contenteditable]') };
            if (!g.field) return;
            const f = g.field;
            // The box being edited keeps its touches (selection, caret): no swipe from it.
            if (document.activeElement === f && f.matches(TEXT_FIELD)) { g = null; return; }
            // A field not being typed in is read-only during the touch, so a drag can't focus it or move its caret.
            if (f.matches(TEXT_FIELD) && !f.readOnly) {
                if (document.activeElement === f) f.blur();
                f.dataset.touchLock = '1';
                f.readOnly = true;
                locked = f;
            }
            // A held touch on a field is a text selection, not a swipe.
            const s = g;
            holdTimer = setTimeout(() => { if (g === s && !s.locked) { release(); g = null; } }, HOLD_MS);
        };
        const move = (e) => {
            if (!g) return;
            if (e.touches.length > 1) { g = null; return; }
            const dx = e.touches[0].clientX - g.x0;
            const dy = e.touches[0].clientY - g.y0;
            if (!g.locked) {
                if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
                clearTimeout(holdTimer);
                if (Math.abs(dx) < Math.abs(dy) * 1.5) { g = null; return; }
                g.locked = true;
                unfocus();
            }
            // A swipe that turns into a scroll is a scroll.
            if (Math.abs(dy) > Math.max(40, Math.abs(dx))) { g = null; return; }
            g.dx = dx;
            g.dy = dy;
        };
        const end = (e) => {
            const s = g;
            g = null;
            if (!s || !s.locked) return;
            const fast = Math.abs(s.dx) / Math.max(1, Date.now() - s.t) > 0.5 && Math.abs(s.dx) > 40;
            if (Math.abs(s.dx) < MIN_DX && !fast) return;
            // The page scrolled meanwhile (a fling still moving, or content arriving): not a swipe.
            const scrolled = window.scrollY - s.sy;
            if (Math.abs(scrolled) > 12) return;
            if (typeof dlog === 'function') dlog(`tab swipe: across ${Math.round(s.dx)}px, down ${Math.round(s.dy || 0)}px, scrolled ${Math.round(scrolled)}px, ${Date.now() - s.t}ms`);
            // Stop the lift-off from focusing a field, and close one still being edited.
            if (e && e.cancelable) e.preventDefault();
            guardUntil = Date.now() + 600;
            unfocus();
            const go = nextTarget(view, s.dx);
            if (go) go();
        };
        view.addEventListener('touchstart', e => start(e), { passive: true });
        view.addEventListener('touchmove', move, { passive: true });
        view.addEventListener('touchend', end, { passive: false });
        view.addEventListener('touchcancel', () => { g = null; }, { passive: true });
        return { start, move, end };
    }
    const views = ['view-inp', 'view-gen', 'view-civ'].map(id => document.getElementById(id)).filter(Boolean);
    const hands = new Map(views.map(v => [v, attach(v)]));
    attach(document.getElementById('llmModal'));
    attach(document.getElementById('wcEditorModal'));
    // The space below a short tab (DOWNLOADS with a few rows) is the page around the view, not the view: a touch
    // there, below the view, on what holds it, counts for that view.
    let around = null;
    document.addEventListener('touchstart', e => {
        around = null;
        const t = e.target, y = e.touches && e.touches[0] ? e.touches[0].clientY : -1;
        // Only below the view's end (what's beside or over it keeps its own rules).
        const v = t && t.contains ? views.find(x => x !== t && t.contains(x) && !x.classList.contains('hidden') && x.offsetParent !== null && y > x.getBoundingClientRect().bottom) : null;
        if (v) { around = hands.get(v); around.start(e, v); }
    }, { passive: true });
    document.addEventListener('touchmove', e => { if (around) around.move(e); }, { passive: true });
    document.addEventListener('touchend', e => { if (around) { const h = around; around = null; h.end(e); } }, { passive: false });
    document.addEventListener('touchcancel', () => { if (around) { around = null; g = null; } }, { passive: true });
})();


// Inpaint full screen: the image box (#paintBox) moves into #inpFsStage while open, so painting, pinch zoom, undo and
// the mask are the same ones as on the tab. Brush size and Draw / Erase follow the tab's.
window.InpFullscreen = (function () {
    let home = null, next = null, canvasWidth = '';
    const fs = () => document.getElementById('inpFs');
    const box = () => document.getElementById('paintBox');
    const isOpen = () => !!fs() && !fs().classList.contains('hidden');
    function fit() {
        if (!isOpen() || !mainCanvas || !mainCanvas.width) return;
        const st = document.getElementById('inpFsStage');
        const k = Math.min(st.clientWidth / mainCanvas.width, st.clientHeight / mainCanvas.height);
        mainCanvas.style.width = `${Math.floor(mainCanvas.width * k)}px`;
        clampPaintTransform();
        applyPaintTransform();
    }
    function sync() {
        const main = document.getElementById('brushSize'), s = document.getElementById('brushSizeFs');
        if (main && s && s.value !== main.value) s.value = main.value;
        const v = document.getElementById('inpFsSizeVal'); if (v && main) v.textContent = main.value;
        document.getElementById('inpFsTool')?.classList.toggle('erase', currentBrushMode === 'erase');
        const lab = document.getElementById('inpFsSizeLab'); if (lab) lab.textContent = currentBrushMode === 'erase' ? 'Eraser size' : 'Brush size';
        if (isOpen()) syncThumbOnlySliderPosition('brushSizeFs');
    }
    function open() {
        const b = box();
        if (!b || isOpen() || !mainCanvas) return;
        blurActiveTextField();
        home = b.parentElement; next = b.nextSibling;
        canvasWidth = mainCanvas.style.width;
        fs().classList.remove('hidden');
        document.body.classList.add('inp-fs-open');
        document.getElementById('inpFsStage').appendChild(b);
        resetPaintZoom();
        fit();
        sync();
        if (window.lucide) lucide.createIcons();
        if (window.updateFloatingBrushBar) updateFloatingBrushBar();
    }
    function close() {
        if (!isOpen()) return;
        const b = box();
        if (b && home) home.insertBefore(b, next && next.parentElement === home ? next : null);
        fs().classList.add('hidden');
        document.body.classList.remove('inp-fs-open');
        if (mainCanvas) mainCanvas.style.width = canvasWidth || '100%';
        resetPaintZoom();
        THUMB_ONLY_SLIDER_IDS.forEach(syncThumbOnlySliderPosition);
        if (window.updateFloatingBrushBar) updateFloatingBrushBar();
    }
    const s = document.getElementById('brushSizeFs');
    if (s) s.addEventListener('input', () => {
        const main = document.getElementById('brushSize');
        if (!main || main.value === s.value) return;
        main.value = s.value;
        syncThumbOnlySliderPosition('brushSize');
        main.dispatchEvent(new Event('input', { bubbles: true }));
    });
    window.addEventListener('resize', () => requestAnimationFrame(fit));
    return { open, close, isOpen, sync, fit };
})();

// Inpaint: the image's top buttons follow the top of the screen while the image's top is scrolled off.
(function () {
    const box = document.getElementById('paintBox');
    if (!box) return;
    const tl = box.querySelector('.paint-tl'), fs = document.getElementById('paintFsWrap');
    if (!tl || !fs) return;
    let queued = false, last = 10;
    function place() {
        queued = false;
        let top = 10;
        if (!document.body.classList.contains('inp-fs-open') && box.offsetParent !== null) {
            const b = box.getBoundingClientRect();
            const screenTop = parseFloat(getComputedStyle(document.body).paddingTop) || 0;
            if (b.top < screenTop) top = Math.min(screenTop - b.top + 10, Math.max(10, b.height - 110));
        }
        top = Math.round(top);
        if (top === last) return;
        last = top;
        tl.style.top = top + 'px';
        fs.style.top = top + 'px';
    }
    const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(place); } };
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    const mo = new MutationObserver(schedule);
    ['view-inp', 'canvasWrapper'].forEach(id => { const el = document.getElementById(id); if (el) mo.observe(el, { attributes: true, attributeFilter: ['class', 'style'] }); });
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
})();
