// www/js/advcontrol.js
// Config's Mode selector. Simple (the default, for everyone) shows the essentials: Connection, Dock style,
// Visible tabs, System Settings and Contributors. Advanced Control shows every option as well. The Config parts it adds are marked
// .cfg-adv in index.html and hidden by body:not(.adv-control) (style.css); hidden options keep working as they are set.
// Holding the CPU in the Mode Selector window until its bar fills switches Advanced Control on; the choice is remembered.
window.AdvControl = (function () {
    const KEY = 'bojroCfgMode';      // 'advanced', or absent for Simple
    const HOLD_MS = 1600;            // how long the CPU is held to switch on
    const ENGAGE_MS = 1100;          // the window stays open this long after, as the energy reaches the app

    let hold = null, engageTimer = 0, afterActivation = null, flashTimer = 0;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const $ = id => document.getElementById(id);
    const isAdvanced = () => document.body.classList.contains('adv-control');

    function haptic(kind) {
        try {
            const d = window.Capacitor?.Plugins?.ResolverDevice;
            if (d && typeof d.haptic === 'function') { d.haptic({ kind }).catch(() => {}); return; }
        } catch (e) { }
        try { if (navigator.vibrate) navigator.vibrate(kind === 'confirm' ? 14 : 5); } catch (e) { }
    }

    function save(adv) {
        try { adv ? localStorage.setItem(KEY, 'advanced') : localStorage.removeItem(KEY); } catch (e) { }
    }

    // Shows the mode in the Config tab and in the window.
    function apply(adv) {
        document.body.classList.toggle('adv-control', adv);
        if (window.ForgeSys && ForgeSys.paintCfg) ForgeSys.paintCfg();
        const name = adv ? 'Advanced Control' : 'Simple';
        const bar = $('cfgModeName');
        if (bar) { bar.textContent = name; bar.classList.toggle('adv', adv); }
        if ($('acStatusName')) $('acStatusName').textContent = name;
        $('acBoard')?.classList.toggle('live', adv);
        $('acSimpleBtn')?.classList.toggle('hidden', !adv);
        if ($('acCpuHint')) $('acCpuHint').textContent = adv ? 'ACTIVE' : 'HOLD TO ACTIVATE';
        if ($('acInfo')) $('acInfo').innerHTML = adv
            ? '<b>Advanced Control</b> shows all settings. Switching to Simple hides advanced options and keeps your choices.'
            : 'Hold the CPU until the bar fills to enable <b>Advanced Control</b>. Your current settings stay in effect in either mode.';
    }

    // Only animate the first screen of new cards. Read layout once, before
    // starting any animations, and leave controls in open sections usable.
    function reveal() {
        const view = $('view-cfg');
        if (!view || reducedMotion.matches || document.hidden) return;
        const visible = [];
        for (const card of view.querySelectorAll('.cfg-card.cfg-adv')) {
            const rect = card.getBoundingClientRect();
            if (rect.top >= window.innerHeight || visible.length >= 8) break;
            if (rect.bottom > 0 && rect.height) visible.push(card);
        }
        visible.forEach((card, i) => card.animate?.([
            { opacity: 0, transform: 'translateY(10px)' },
            { opacity: 1, transform: 'none' }
        ], { duration: 360, delay: i * 45, easing: 'ease-out', fill: 'backwards' }));
        $('cfgModeBar')?.classList.add('ac-flash');
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => $('cfgModeBar')?.classList.remove('ac-flash'), 1050);
    }

    function cancelHold(e) {
        if (!hold || (e?.pointerId != null && e.pointerId !== hold.pointerId)) return;
        hold.timers.forEach(clearTimeout);
        hold = null;
        $('acBoard').classList.remove('charging');
        $('acCpuHint').textContent = 'HOLD TO ACTIVATE';
    }

    // Held to the end: the energy runs to the app, then Config shows every option.
    function engage() {
        if (!hold || document.hidden || $('advControlModal').classList.contains('hidden')) {
            cancelHold();
            return;
        }
        hold = null;
        const board = $('acBoard');
        board.classList.remove('charging');
        board.classList.add('engaged');
        $('acCpuHint').textContent = 'ACTIVATED';
        haptic('confirm');
        save(true);
        engageTimer = setTimeout(finishEngage, reducedMotion.matches ? 150 : ENGAGE_MS);
    }
    function hideModal() {
        $('advControlModal').classList.add('hidden');
        $('appTitle')?.classList.remove('ac-paused');
    }
    function finishEngage() {
        if (!engageTimer) return;
        clearTimeout(engageTimer);
        engageTimer = 0;
        $('acBoard')?.classList.remove('engaged');
        apply(true);
        hideModal();
        const next = afterActivation;
        afterActivation = null;
        if (next) next();
        else reveal();
        if (typeof Toast !== 'undefined') Toast.show({ text: 'Advanced Control activated', duration: 'short' });
    }

    function onDown(e) {
        if (isAdvanced() || engageTimer || hold || e.isPrimary === false) return;
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { }
        // CSS fills the bar on the compositor. JS only handles haptics and completion.
        hold = { pointerId: e.pointerId, timers: [] };
        $('acBoard').classList.add('charging');
        $('acCpuHint').textContent = 'CHARGING...';
        haptic('tick');
        for (let i = 1; i < 4; i++) {
            hold.timers.push(setTimeout(() => haptic('tick'), HOLD_MS * i / 4));
        }
        hold.timers.push(setTimeout(engage, HOLD_MS));
    }

    function init() {
        let adv = false;
        try { adv = localStorage.getItem(KEY) === 'advanced'; } catch (e) { }
        apply(adv);
        const cpu = $('acCpu');
        if (cpu) {
            cpu.style.setProperty('--hold-time', HOLD_MS + 'ms');
            cpu.addEventListener('pointerdown', onDown);
            cpu.addEventListener('lostpointercapture', cancelHold);
            // Also handle release outside the chip if pointer capture was refused.
            window.addEventListener('pointerup', cancelHold, true);
            window.addEventListener('pointercancel', cancelHold, true);
            cpu.addEventListener('contextmenu', e => e.preventDefault());
            window.addEventListener('blur', cancelHold);
            window.addEventListener('pagehide', cancelHold);
            document.addEventListener('visibilitychange', () => { if (document.hidden) cancelHold(); });
        }
    }

    return {
        isAdvanced,
        open(onActivated = null) {
            if (engageTimer) return;
            afterActivation = onActivated;
            cancelHold();
            $('appTitle')?.classList.add('ac-paused');
            $('advControlModal').classList.remove('hidden');
            $('advControlModal').querySelector('.ac-content').scrollTop = 0;
        },
        // The × (and back, or a tap outside): an activation already reached finishes at once.
        close() {
            cancelHold();
            if (engageTimer) { finishEngage(); return; }
            afterActivation = null;
            hideModal();
        },
        setSimple() {
            cancelHold();
            clearTimeout(engageTimer);
            engageTimer = 0;
            afterActivation = null;
            $('acBoard').classList.remove('engaged');
            $('cfgModeBar')?.classList.remove('ac-flash');
            save(false);
            apply(false);
            hideModal();
            if (typeof window.closeCfgSearch === 'function' && !$('cfgSearchWrap')?.classList.contains('hidden')) window.closeCfgSearch();
            if (typeof Toast !== 'undefined') Toast.show({ text: 'Simple mode', duration: 'short' });
        },
        init,
    };
})();
AdvControl.init();
