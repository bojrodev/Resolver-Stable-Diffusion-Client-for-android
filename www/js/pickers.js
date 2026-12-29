// Compare settings uses the searchable picker. Preserve native connection and provider menus.
(function () {
    const SELECTORS = {
        '#gridXKind': 'Vary across',
        '#gridYKind': 'Also vary',
    };
    let n = 0;
    const attached = [];
    function attach(select, title) {
        if (!select || select.dataset.picker || document.querySelector(`.model-picker-trigger[data-target="${select.id}"]`)) return;
        if (!select.id) select.id = 'appPick' + (++n);
        select.dataset.picker = '1';
        attached.push(select);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'model-picker-trigger hidden';
        b.dataset.target = select.id;
        b.dataset.kind = 'option';
        b.dataset.modalTitle = title;
        b.innerHTML = '<span class="model-picker-trigger-primary"></span><span class="model-picker-trigger-subtitle hidden"></span>';
        b.onclick = () => {
            // As listed (not A-Z), and the text refreshed in case a script changed the value.
            b.dataset.customOrder = Array.from(select.options).map(o => o.value).join(',');
            if (typeof openModelPicker === 'function') openModelPicker(b);
        };
        select.after(b);
        select.addEventListener('change', () => refresh(select, true));
        if (typeof initModelPickers === 'function') initModelPickers();
        refresh(select);
    }
    // Only when the value or the options changed since the text was last set (a cheap check: no page searches), so a tap
    // elsewhere costs nothing (it used to land on the dock's first animation frames).
    function refresh(select, force) {
        if (!select?.id || typeof updateModelPickerTriggerText !== 'function') return;
        const sig = select.value + '\u0001' + select.options.length;
        if (!force && select._pickSig === sig) return;
        select._pickSig = sig;
        updateModelPickerTriggerText(select.id);
    }
    function scan(root) {
        Object.entries(SELECTORS).forEach(([sel, title]) => {
            (root.querySelectorAll ? root.querySelectorAll(sel) : []).forEach(s => attach(s, title));
        });
    }
    window.AppPickers = { refresh: () => attached.forEach(select => refresh(select)) };
    // Both controls are static. No observer or global click handlers are needed.
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => scan(document));
    else scan(document);
})();
