// ControlNet units 1-5 (Forge Neo's range; Config > Extensions > ControlNet units, through Resolver Bridge 1.8).
// The page has units 1-3 for each tab; 4 and 5 are copies of unit 3 made here, before the other scripts read them.
// A tab shows as many as Forge's UI was built with (3 when not known), and only those are sent.
(function () {
    const MAX = 5, BASE = 3;
    window.CN_MAX = MAX;
    const RUN = 'bojroCnUnitsRun';
    window.cnUnitCount = () => {
        const n = parseInt(localStorage.getItem(RUN), 10);
        return n >= 1 && n <= MAX ? n : BASE;
    };
    const MODES = ['inp', 'img2img', 'xl', 'flux', 'qwen', 'anima', 'krea'];
    const last = BASE - 1;
    function copyUnit(mode, u) {
        const chip = document.getElementById(`${mode}-cn-unit-chip-${last}`);
        const fields = document.getElementById(`${mode}_cn_${last}_fields`);
        if (!chip || !fields || document.getElementById(`${mode}-cn-unit-chip-${u}`)) return;
        const swap = html => html
            .split(`${mode}_cn_${last}_`).join(`${mode}_cn_${u}_`)
            .split(`${mode}-cn-unit-chip-${last}`).join(`${mode}-cn-unit-chip-${u}`)
            .split(`'${mode}', ${last})`).join(`'${mode}', ${u})`);
        const c = document.createElement('div');
        c.innerHTML = swap(chip.outerHTML);
        const newChip = c.firstElementChild;
        newChip.classList.remove('active');
        const num = newChip.querySelector('.ad-pass-num');
        if (num) num.textContent = String(u + 1);
        const f = document.createElement('div');
        f.innerHTML = swap(fields.outerHTML);
        const newFields = f.firstElementChild;
        newFields.classList.add('hidden');
        const prevChip = document.getElementById(`${mode}-cn-unit-chip-${u - 1}`), prevFields = document.getElementById(`${mode}_cn_${u - 1}_fields`);
        prevChip.after(newChip);
        prevFields.after(newFields);
    }
    MODES.forEach(mode => { for (let u = BASE; u < MAX; u++) copyUnit(mode, u); });

    // Chips past Forge's count hidden (their settings kept); the unit shown moves back into range.
    window.paintCnUnits = function () {
        const n = cnUnitCount();
        MODES.forEach(mode => {
            for (let u = 0; u < MAX; u++) {
                const chip = document.getElementById(`${mode}-cn-unit-chip-${u}`);
                if (chip) chip.classList.toggle('hidden', u >= n);
                if (u >= n && chip?.classList.contains('active') && typeof selectControlNetUnit === 'function') selectControlNetUnit(mode, 0);
            }
        });
    };
    window.paintCnUnits();
})();
