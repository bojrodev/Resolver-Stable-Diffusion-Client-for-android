/**
 * BOJRO SAA CLIENT (Character Select)
 * Version: IndexedDB Support for Large Files (125MB+)
 */
window.SaacManager = {
    data: [], 
    imgDb: null, 
    displayedCount: 0,
    BATCH_SIZE: 30,
    observer: null,
    isLoaded: false,
    filteredData: [],
    currentXhr: null, 
    EXTERNAL_DB_URL: 'https://huggingface.co/datasets/Resolvexx/exdb/resolve/main/exact_db.json',
    DB_NAME: 'SaacDatabase',
    STORE_NAME: 'ImageCache',

    // --- DATABASE LOGIC (INDEXEDDB) ---
    getDb: function() {
        return new Promise((resolve) => {
            const request = indexedDB.open(this.DB_NAME, 1);
            request.onupgradeneeded = (e) => {
                e.target.result.createObjectStore(this.STORE_NAME);
            };
            request.onsuccess = (e) => resolve(e.target.result);
            request.onerror = () => resolve(null);
        });
    },

    saveToCache: async function(data) {
        const db = await this.getDb();
        if (!db) return;
        const tx = db.transaction(this.STORE_NAME, 'readwrite');
        tx.objectStore(this.STORE_NAME).put(data, 'exact_db');
    },

    loadFromCache: async function() {
        const db = await this.getDb();
        if (!db) return null;
        return new Promise((resolve) => {
            const tx = db.transaction(this.STORE_NAME, 'readonly');
            const request = tx.objectStore(this.STORE_NAME).get('exact_db');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve(null);
        });
    },

    // Whether the character database is already cached on-device.
    hasCachedDb: async function() {
        try {
            const cached = await this.loadFromCache();
            return !!cached;
        } catch (e) {
            return false;
        }
    },

    // Deletes the cached database from disk. Not called at the moment: Reset App Configuration keeps the database.
    clearCache: async function() {
        this.imgDb = null;
        this.isLoaded = false;
        try {
            const db = await this.getDb();
            if (!db) return;
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            tx.objectStore(this.STORE_NAME).delete('exact_db');
        } catch (e) {
            console.error("SAAC cache clear failed:", e);
        }
    },

    // --- CORE LOGIC ---
    init: async function() {
        if(this.isLoaded) return;
        try {
            const response = await fetch('assets/saac_data/wai_characters.csv');
            const csvText = await response.text();
            this.data = csvText.split('\n').filter(l=>l.trim().length>0).map(l=>{
                const p = l.split(','); if(p.length<2) return null;
                const tag = p[1].trim();
                const name = tag.split(' ').map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(' ');
                return { name, tag };
            }).filter(x=>x);
            
            document.getElementById('saacSearch')?.addEventListener('input', () => this.render());
            this.isLoaded = true;
        } catch(e) { console.error("SAAC Init failed", e); }
    },

    loadImages: async function() {
        if (this.imgDb) return true;
        
        // Try IndexedDB first
        const cachedData = await this.loadFromCache();
        if (cachedData) {
            try {
                this.imgDb = JSON.parse(cachedData);
                return true;
            } catch(e) {
                console.error("Cache Parse Error", e);
            }
        }
        
        return await this.downloadDb();
    },

    downloadDb: function() {
        return new Promise((resolve) => {
            const grid = document.getElementById('saacGrid');
            if (!grid) return resolve(false);

            grid.innerHTML = `
                <div class="saac-sync">
                    <div class="saac-sync-icon"><i data-lucide="database" width="26" height="26"></i></div>
                    <div class="saac-sync-title">Downloading characters</div>
                    <div class="saac-sync-note">One-time download. Keep this window open<br>until it finishes.</div>
                    <div class="saac-sync-track"><div id="saac-progress-bar" class="saac-sync-fill"></div></div>
                    <div class="saac-sync-row"><span id="saac-progress-text">Connecting...</span><span id="saac-progress-pct" class="saac-sync-pct"></span></div>
                </div>`;
            if (window.lucide) lucide.createIcons();

            if (this.currentXhr) this.currentXhr.abort();
            this.currentXhr = new XMLHttpRequest();
            const xhr = this.currentXhr;
            
            xhr.open('GET', this.EXTERNAL_DB_URL, true);

            xhr.onprogress = (event) => {
                if (event.lengthComputable) {
                    const percent = (event.loaded / event.total) * 100;
                    const progressFill = document.getElementById('saac-progress-bar');
                    const progressText = document.getElementById('saac-progress-text');
                    if (progressFill) progressFill.style.width = percent + '%';
                    if (progressText) {
                        const loadedMb = (event.loaded / (1024 * 1024)).toFixed(1);
                        const totalMb = (event.total / (1024 * 1024)).toFixed(1);
                        progressText.innerText = `${loadedMb} MB of ${totalMb} MB`;
                    }
                    const pct = document.getElementById('saac-progress-pct');
                    if (pct) pct.innerText = `${Math.round(percent)}%`;
                }
            };

            xhr.onload = () => {
                if (xhr.status === 200) {
                    const progressText = document.getElementById('saac-progress-text');
                    if (progressText) progressText.innerText = "Preparing the list...";
                    
                    setTimeout(async () => {
                        try {
                            const rawText = xhr.responseText;
                            this.imgDb = JSON.parse(rawText);
                            await this.saveToCache(rawText); // Save to IndexedDB
                            this.currentXhr = null;
                            resolve(true);
                        } catch (e) {
                            grid.innerHTML = `<div style="padding:40px; color:var(--error); text-align:center;">
                                Parse Error: Data too large.<br>
                                <button onclick="location.reload()" style="margin-top:10px; padding:5px 10px; cursor:pointer;">Reload UI</button>
                            </div>`;
                            resolve(false);
                        }
                    }, 500); 
                } else {
                    grid.innerHTML = `<div style="padding:40px; color:var(--error); text-align:center;">Error: ${xhr.status}</div>`;
                    resolve(false);
                }
            };

            xhr.onerror = () => {
                grid.innerHTML = `<div style="padding:40px; color:var(--error); text-align:center;">Network Error.</div>`;
                resolve(false);
            };
            xhr.send();
        });
    },

    open: async function() {
        if(!this.isLoaded) await this.init();
        document.getElementById('saacModal')?.classList.remove('hidden');
        if (typeof lockBodyScroll === 'function') lockBodyScroll();
        const success = await this.loadImages();
        if (success) this.render();
    },

    close: function() { 
        if (this.currentXhr) {
            this.currentXhr.abort();
            this.currentXhr = null;
        }
        document.getElementById('saacModal')?.classList.add('hidden'); 
        if (typeof unlockBodyScroll === 'function') unlockBodyScroll();
    },

    render: function() {
        // #saacGrid scrolls; #saacCardsGrid inside it is the CSS grid; the infinite-scroll trigger is a sibling after the grid.
        const scrollContainer = document.getElementById('saacGrid');
        if(!scrollContainer) return;
        // downloadDb() replaces #saacGrid's contents, so rebuild the structure here.
        let cardsGrid = document.getElementById('saacCardsGrid');
        if (!cardsGrid) {
            scrollContainer.innerHTML = '';
            cardsGrid = document.createElement('div');
            cardsGrid.id = 'saacCardsGrid';
            scrollContainer.appendChild(cardsGrid);
        }
        const rawQ = document.getElementById('saacSearch')?.value || '';
        const q = searchQuery(rawQ);
        const clearBtn = document.getElementById('saacSearchClear');
        if (clearBtn) clearBtn.classList.toggle('hidden', !rawQ);
        let filtered = q ? searchFilter(this.data, c => [c.name, c.tag], q) : [...this.data];
        // Favourites view: favourites only, unless searching (then everything, favourites first).
        if (this.favOnly && !q) filtered = filtered.filter(c => this.isFav(c.tag));
        this.paintFavButton();
        // Characters already in the prompt first, then the order chosen with the sort button. Matched loosely (normaliseTag), so a formatted tag counts.
        const inPrompt = this.promptTags();
        const favFirst = this.favOnly && q;
        const order = ListSort.compare('saac', { name: c => c.name, key: c => normaliseTag(c.tag), added: () => 0 });
        ListSort.paint(document.getElementById('saacSortBtn'), 'saac');
        filtered.sort((a, b) => {
            if (favFirst && this.isFav(a.tag) !== this.isFav(b.tag)) return this.isFav(a.tag) ? -1 : 1;
            const aActive = inPrompt.has(normaliseTag(a.tag));
            const bActive = inPrompt.has(normaliseTag(b.tag));
            if (aActive && !bActive) return -1;
            if (!aActive && bActive) return 1;
            return order(a, b);
        });
        this.filteredData = filtered;
        cardsGrid.innerHTML = "";
        document.getElementById('saac-trigger')?.remove();
        this.displayedCount = 0;
        const trigger = document.createElement('div');
        trigger.id = 'saac-trigger';
        // 1px rather than 0, which some browsers never report as intersecting.
        trigger.style.height = '1px';
        // A sibling of cardsGrid, in normal flow after it.
        scrollContainer.appendChild(trigger);
        this.renderMore();
        this.fillAhead();
        if (this.favOnly && !filtered.length) cardsGrid.innerHTML = `<div class="saac-empty">${q ? 'No matches.' : 'Empty.'}</div>`;
        this.fitGridHeight(scrollContainer, cardsGrid);
        if(this.observer) this.observer.disconnect();
        this.observer = new IntersectionObserver(e => {
            if(e[0].isIntersecting) this.fillAhead();
        }, { root: scrollContainer });
        this.observer.observe(trigger);
        if (!scrollContainer.saacFillListener) {
            scrollContainer.saacFillListener = true;
            scrollContainer.addEventListener('scroll', () => this.fillAhead(), { passive: true });
        }
    },

    // Renders batches until there are two screens of cards past those shown, so a fling never reaches the end of the
    // rendered cards (where it would stop) before the next batch is in.
    fillAhead: function() {
        const grid = document.getElementById('saacGrid');
        if (!grid) return;
        while (this.displayedCount < this.filteredData.length
            && grid.scrollHeight - (grid.scrollTop + grid.clientHeight) < grid.clientHeight * 2 + 400) {
            this.renderMore();
        }
    },

    refitGrid: function() {
        const scrollContainer = document.getElementById('saacGrid');
        const cardsGrid = document.getElementById('saacCardsGrid');
        if (scrollContainer && cardsGrid) this.fitGridHeight(scrollContainer, cardsGrid);
    },

    // As many whole rows of cards as fit on screen (ui.js); scroll indicator hooks.
    fitGridHeight: function(scrollContainer, cardsGrid) {
        const cards = cardsGrid.children;
        if (cards.length > 3) {
            const stride = cards[3].getBoundingClientRect().top - cards[0].getBoundingClientRect().top;
            if (stride > 0) this.rowStride = stride;
        }
        fitListToWholeRows(scrollContainer, cards, 3);
        scrollContainer.indicatorScale = () => (this.displayedCount ? Math.max(1, this.filteredData.length / this.displayedCount) : 1);
        // Renders enough rows to fill the view at the dragged-to position, without measuring between batches.
        scrollContainer.indicatorGrow = (target) => {
            const need = Math.ceil((target + scrollContainer.clientHeight) / (this.rowStride || 148) + 1) * 3;
            const end = Math.min(need, this.filteredData.length);
            while (this.displayedCount < end) this.renderMore();
        };
    },

    renderMore: function() {
        const cardsGrid = document.getElementById('saacCardsGrid');
        const batch = this.filteredData.slice(this.displayedCount, this.displayedCount + this.BATCH_SIZE);
        const inPrompt = this.promptTags();
        const frag = document.createDocumentFragment();
        batch.forEach(c => {
            const active = inPrompt.has(normaliseTag(c.tag));
            const imgSrc = this.imgDb?.[c.tag];
            const card = document.createElement('div');
            card.className = `saac-card ${active ? 'saac-active' : ''}`;
            card.innerHTML = `
                <div class="saac-card-thumb">
                    ${imgSrc ? `<img src="${imgSrc}" loading="lazy">` : `<div class="saac-no-img">${c.name.charAt(0)}</div>`}
                    <button type="button" class="saac-fav" aria-label="Favorite"></button>
                </div>
                <div class="saac-card-info">
                    <div class="saac-card-name">${c.name}</div>
                </div>`;
            card.onclick = () => this.toggle(c);
            const fav = card.querySelector('.saac-fav');
            this.paintFav(fav, c.tag);
            fav.onclick = e => { e.stopPropagation(); this.toggleFav(c.tag, fav); };
            // Held: the picture full screen; a tap there closes it.
            if (imgSrc && typeof attachLongPress === 'function') attachLongPress(card.querySelector('.saac-card-thumb'), () => this.showImage(c.tag, c.name));
            frag.appendChild(card);
        });
        // Append only; the trigger is outside this grid.
        cardsGrid.appendChild(frag);
        this.displayedCount += batch.length;
    },

    // The prompt's tags: the prompt box's, and with Forge Couple on its region boxes' too.
    promptTags: function() {
        const tags = boxTagSet(document.getElementById('xl_prompt'));
        if (window.ForgeCouple && ForgeCouple.regionBoxes) ForgeCouple.regionBoxes('xl').forEach(b => boxTagSet(b).forEach(t => tags.add(t)));
        return tags;
    },

    // A character in the prompt (box or region) comes out of where it is; otherwise it goes in, with Forge Couple on into
    // the region box last tapped (as a LoRA's trigger words, forgecouple.js).
    toggle: function(c) {
        const el = document.getElementById('xl_prompt');
        if(!el) return;
        const FC = window.ForgeCouple && ForgeCouple.regionBoxes ? ForgeCouple : null;
        const tidy = v => v.replace(/^[\s,]+|[\s,]+$/g, '').replace(/,\s*,/g, ',');
        const key = normaliseTag(c.tag);
        const holders = [el, ...(FC ? FC.regionBoxes('xl') : [])].filter(b => boxTagSet(b).has(key));
        if (holders.length) {
            holders.forEach(b => {
                const v = tidy(removeTagsFromText(b.value, new Set([key]), true));
                if (b === el) el.value = v;
                else FC.setBox(b, v ? withTrailingComma(v) : '');
            });
        } else {
            // New tags are appended after the existing prompt, formatted as the box would be (Prompt Auto-Formatting).
            const tag = window.formatInsertedTags ? window.formatInsertedTags(c.tag, 'xl') : c.tag;
            const region = FC && FC.triggerBox('xl');
            if (region) FC.addTo(region, tag);
            else el.value = tidy(el.value ? `${el.value}, ${tag}` : tag);
        }
        this.render(); 
    },

    // ---- favourites (saved, by tag) ----
    FAV_KEY: 'bojroSaacFavs',
    FAV_ONLY_KEY: 'bojroSaacFavOnly',
    favOnly: (() => { try { return localStorage.getItem('bojroSaacFavOnly') === 'true'; } catch (e) { return false; } })(),
    favs: null,
    // Drawn here rather than by lucide.createIcons(), which would search the whole page for every card.
    starSvg: (size, filled) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>`,
    favSet: function() {
        if (!this.favs) {
            try { this.favs = new Set(JSON.parse(localStorage.getItem(this.FAV_KEY) || '[]')); } catch (e) { this.favs = new Set(); }
        }
        return this.favs;
    },
    isFav: function(tag) { return this.favSet().has(tag); },
    paintFav: function(btn, tag) {
        const on = this.isFav(tag);
        btn.classList.toggle('on', on);
        btn.title = on ? 'Unfavorite' : 'Favorite';
        btn.innerHTML = this.starSvg(14, on);
    },
    // Showing favourites only, one taken off goes from the grid at once.
    toggleFav: function(tag, btn) {
        const set = this.favSet();
        if (set.has(tag)) set.delete(tag); else set.add(tag);
        try { localStorage.setItem(this.FAV_KEY, JSON.stringify([...set])); } catch (e) {}
        if (this.favOnly && !set.has(tag)) this.render();
        else this.paintFav(btn, tag);
    },
    toggleFavOnly: function() {
        this.favOnly = !this.favOnly;
        try { localStorage.setItem(this.FAV_ONLY_KEY, String(this.favOnly)); } catch (e) {}
        const grid = document.getElementById('saacGrid');
        if (grid) grid.scrollTop = 0;
        this.render();
    },
    paintFavButton: function() {
        const btn = document.getElementById('saacFavBtn');
        if (!btn) return;
        btn.classList.toggle('saac-fav-filter-on', this.favOnly);
        btn.setAttribute('aria-pressed', String(this.favOnly));
        btn.title = this.favOnly ? 'Show all' : 'Show favorites';
        btn.innerHTML = this.starSvg(16, this.favOnly);
    },

    showImage: function(key, name) {
        const modal = document.getElementById('saac-img-modal');
        const img = document.getElementById('saac-img-content');
        const title = document.getElementById('saac-img-title');
        if(!modal || !img) return;
        if(this.imgDb?.[key]) {
            img.src = this.imgDb[key];
            if(title) title.textContent = name;
            modal.classList.add('active');
        }
    },

    closeImage: function() { 
        document.getElementById('saac-img-modal')?.classList.remove('active'); 
    }
};

// As clearLoraSearch() (lora.js): don't refocus the field on clear.
window.clearSaacSearch = function() {
    const searchEl = document.getElementById('saacSearch');
    if (!searchEl) return;
    searchEl.value = '';
    window.SaacManager.render();
};