// The dock's sliding highlight and drag-to-switch (style.css, "Dock glide").
// One pill (.dock-glider) slides to the lit item: the active tab, or during a slide, the item under the finger. Tap an
// item, or slide along the dock and lift on one; a label above names the item while sliding. A press alone moves
// nothing (a swipe up from the bottom edge starts as one). The tab switches as the
// finger lifts (switchTab(), boot.js). A press that goes upwards is dropped at once and a slide starts only sideways,
// so Android's swipe up from the bottom edge (home, recent apps) changes nothing; lifting well above the dock cancels a
// slide too. Haptics come from Android itself (ResolverDevice.haptic), so they follow the phone's touch-feedback
// setting; without it (a browser) navigator.vibrate stands in where allowed.
window.DockGlide = (() => {
    const CANCEL_ABOVE = 60;   // px above the dock's top edge where a lift cancels
    const DRAG_SLOP = 8;       // px moved before a press counts as a slide (shows the label)
    const TAP_SLOP = 24;       // px between press and lift beyond which it isn't a tap
    const SWIPE_UP = 16;       // px moved upwards, more than sideways, that drops a press: a system swipe, not the dock's
    let dock, glider, tip, press = null, lit = null, ready = false, raf = 0;

    function haptic(kind) {
        try {
            const d = window.Capacitor?.Plugins?.ResolverDevice;
            if (d && typeof d.haptic === 'function') { d.haptic({ kind }).catch(() => {}); return; }
        } catch (e) { }
        try { if (navigator.vibrate) navigator.vibrate(kind === 'confirm' ? 14 : kind === 'tap' ? 10 : 5); } catch (e) { }
    }

    const items = () => Array.from(dock.querySelectorAll('.dock-item')).filter(el => !el.classList.contains('hidden') && el.offsetWidth);
    const viewOf = el => el.id.replace(/^dock-/, '');

    // The item under a finger at x (the nearest by its centre, so a finger a little off the dock still counts), or null
    // above the cancel line.
    function itemAt(x, y) {
        const r = dock.getBoundingClientRect();
        if (y < r.top - CANCEL_ABOVE) return null;
        let best = null, bestD = Infinity;
        for (const el of items()) {
            const b = el.getBoundingClientRect(), d = Math.abs(x - (b.left + b.width / 2));
            if (d < bestD) { best = el; bestD = d; }
        }
        return best;
    }

    // Puts the pill (and the lit look) on el; the active tab when el is null.
    function place(el, instant) {
        if (!ready) return;
        const target = el || dock.querySelector('.dock-item.active:not(.hidden)');
        if (lit && lit !== target) lit.classList.remove('lit');
        lit = target;
        if (!target || !target.offsetWidth) { glider.style.opacity = '0'; return; }
        if (!target.classList.contains('lit')) target.classList.add('lit');
        if (instant) glider.classList.add('no-anim');
        glider.style.opacity = '1';
        // A square (never taller or wider than it is the other way: no ovals), the item's own corners, a circle once
        // they meet.
        const w = target.offsetWidth, h = target.offsetHeight, s = Math.min(w, h);
        const cr = getComputedStyle(target).borderTopLeftRadius, r = /%/.test(cr) ? s / 2 : Math.min(parseFloat(cr) || 0, s / 2);
        glider.style.width = s + 'px';
        glider.style.height = s + 'px';
        glider.style.borderRadius = r + 'px';
        glider.style.setProperty('--gx', (target.offsetLeft + (w - s) / 2) + 'px');
        glider.style.setProperty('--gy', (target.offsetTop + (h - s) / 2) + 'px');
        if (instant) { void glider.offsetWidth; glider.classList.remove('no-anim'); }
        if (press && press.sliding) {
            tip.textContent = target.getAttribute('aria-label') || '';
            tip.style.setProperty('--tx', (target.offsetLeft + target.offsetWidth / 2) + 'px');
        }
    }
    const soon = instant => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => place(press ? press.over : null, instant)); };

    function end(commit) {
        const p = press;
        press = null;
        dock.classList.remove('sliding');
        if (!p) return;
        window.__dockHandledAt = Date.now();
        if (commit && p.over) {
            haptic(p.sliding ? 'confirm' : 'tap');
            if (typeof window.switchTab === 'function') window.switchTab(viewOf(p.over));
        }
        // On the (new) active tab.
        place(null);
    }

    // For 30 s after the app appears (boot.js bootWatch): each dock touch in the Debug Log, with how late it was handled.
    function bootNote(kind, e, extra) {
        try {
            if (!(performance.now() < (window.__bootWatchUntil || 0)) || !window.dbg) return;
            const late = Math.round(performance.now() - e.timeStamp);
            window.dbg(`start-up: dock ${kind}${extra ? ' ' + extra : ''}, handled ${late} ms after the touch`);
        } catch (err) { }
    }
    function onDown(e) {
        bootNote('press', e, press ? '(a press already open)' : '');
        if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
        if (dock.classList.contains('selecting') || (e.target.closest && e.target.closest('#galSelectBar'))) return;
        const over = itemAt(e.clientX, e.clientY);
        if (!over) return;
        press = { id: e.pointerId, x: e.clientX, y: e.clientY, over, sliding: false };
        try { dock.setPointerCapture(e.pointerId); } catch (err) { }
    }
    function onMove(e) {
        if (!press || e.pointerId !== press.id) return;
        const dx = e.clientX - press.x, dy = e.clientY - press.y;
        if (!press.sliding && -dy > SWIPE_UP && -dy > Math.abs(dx)) { end(false); return; }
        if (!press.sliding && Math.abs(dx) > DRAG_SLOP && Math.abs(dx) >= Math.abs(dy)) {
            press.sliding = true;
            dock.classList.add('sliding');
            place(press.over);   // shows the label over the pressed item
        }
        if (!press.sliding) return;
        const over = itemAt(e.clientX, e.clientY);
        if (over === press.over) return;
        press.over = over;
        dock.classList.toggle('cancelling', !over);
        if (over) haptic('tick');
        place(over);
    }
    function onUp(e) {
        bootNote('lift', e, press ? (press.over ? press.over.id : 'on nothing') : '(no press)');
        if (!press || e.pointerId !== press.id) return;
        dock.classList.remove('cancelling');
        // Where the finger lifts decides (a fast swipe can end without a move event in between): a tap that ended far
        // from where it began isn't one, and a slide ends on the item under the lift, or none above the cancel line.
        if (press.sliding) press.over = itemAt(e.clientX, e.clientY);
        else if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_SLOP) { end(false); return; }
        end(true);
    }
    function onCancel(e) {
        if (press) bootNote(e.type === 'pointercancel' ? 'touch cancelled by the system' : 'touch lost', e);
        if (!press || e.pointerId !== press.id) return;
        dock.classList.remove('cancelling');
        end(false);
    }

    function init() {
        dock = document.querySelector('.glass-dock');
        if (!dock || dock.querySelector('.dock-glider')) return;
        glider = document.createElement('div');
        glider.className = 'dock-glider';
        glider.setAttribute('aria-hidden', 'true');
        tip = document.createElement('div');
        tip.className = 'dock-tip';
        tip.setAttribute('aria-hidden', 'true');
        dock.insertBefore(glider, dock.firstChild);
        dock.appendChild(tip);
        dock.classList.add('has-glider');
        ready = true;

        dock.addEventListener('pointerdown', onDown);
        dock.addEventListener('pointermove', onMove);
        dock.addEventListener('pointerup', onUp);
        dock.addEventListener('pointercancel', onCancel);
        dock.addEventListener('lostpointercapture', onCancel);

        // Follows the active tab wherever it's set (switchTab(), items shown or hidden, the Dock style option). Only a real
        // change counts: this module's own class changes (lit, sliding...) also reach the observers.
        const dockSig = () => Array.from(dock.querySelectorAll('.dock-item')).map(el => el.id + (el.classList.contains('active') ? '*' : '') + (el.classList.contains('hidden') ? '-' : '')).join() + (dock.classList.contains('selecting') ? '|s' : '');
        const bodySig = () => Array.from(document.body.classList).filter(c => c.startsWith('dock-') || c === 'app-loading').sort().join();
        let lastDock = dockSig(), lastBody = bodySig();
        new MutationObserver(() => {
            const s = dockSig();
            if (s === lastDock) return;
            lastDock = s;
            if (!press) soon(false);
        }).observe(dock, { subtree: true, attributes: true, attributeFilter: ['class'] });
        new MutationObserver(() => {
            const s = bodySig();
            if (s === lastBody) return;
            lastBody = s;
            soon(true);
        }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
        if (window.ResizeObserver) new ResizeObserver(() => soon(true)).observe(dock);
        window.addEventListener('resize', () => soon(true));
        place(null, true);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
    return { refresh: () => soon(true), haptic };
})();
