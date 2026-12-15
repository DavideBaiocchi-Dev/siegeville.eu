/* ==========================================================================
   SiegeVille i18n
   English is the default for everyone. Visitors can switch to Italian,
   Russian or Chinese with the language button; the choice is saved on the
   device. /it, /ru, /zh URLs open directly in that language (for Google).
   Dictionaries live in /i18n/<lang>.js and load only when needed.
   ========================================================================== */
(function () {
    const LANGS = [
        { code: 'en', label: 'English', short: 'EN' },
        { code: 'it', label: 'Italiano', short: 'IT' },
        { code: 'ru', label: 'Русский', short: 'RU' },
        { code: 'zh', label: '中文', short: '中文' }
    ];
    const CODES = LANGS.map(l => l.code);
    const VERSION = '31';

    const urlMatch = location.pathname.match(/^\/(it|ru|zh)(\/|$)/);
    let saved = null;
    try { saved = localStorage.getItem('sv_lang'); } catch (_) {}
    const lang = urlMatch ? urlMatch[1] : (CODES.includes(saved) ? saved : 'en');
    if (urlMatch) { try { localStorage.setItem('sv_lang', lang); } catch (_) {} }

    // /it/player/ABC -> /player/ABC so the app's own routing keeps working
    if (urlMatch) {
        const rest = location.pathname.replace(/^\/(it|ru|zh)/, '') || '/';
        try { history.replaceState(history.state, '', rest + location.search + location.hash); } catch (_) {}
    }

    window.SV_LANG = lang;
    document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : lang;

    let dict = null;
    let terms = {};
    let patterns = [];

    function lookup(s) { return dict && Object.prototype.hasOwnProperty.call(dict, s) ? dict[s] : undefined; }

    function translateString(s) {
        if (!dict || !s) return s;
        const key = s.trim();
        if (!key) return s;
        let out = lookup(key);
        if (out === undefined) {
            for (const [re, rep] of patterns) {
                const m = key.match(re);
                if (m) {
                    out = rep.replace(/\$(\d)/g, (_, i) => {
                        const part = m[+i] || '';
                        const tr = lookup(part);
                        if (tr !== undefined) return tr;
                        return Object.prototype.hasOwnProperty.call(terms, part) ? terms[part] : part;
                    });
                    break;
                }
            }
        }
        if (out === undefined) return s;
        const lead = s.match(/^\s*/)[0], trail = s.match(/\s*$/)[0];
        return lead + out + trail;
    }
    window.svT = translateString;

    const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'INPUT']);

    // Values we wrote ourselves are remembered, so they are never translated twice
    // (e.g. "Best" -> "Record" must not become "Record" -> "Bilancio")
    const written = new WeakMap();
    function translateText(node) {
        if (written.get(node) === node.nodeValue) return;
        const t = translateString(node.nodeValue);
        if (t !== node.nodeValue) { node.nodeValue = t; written.set(node, t); }
    }
    function translateAttrs(el) {
        ATTRS.forEach(a => {
            if (el.hasAttribute && el.hasAttribute(a)) {
                const v = el.getAttribute(a);
                if (el.__svAttr && el.__svAttr[a] === v) return;
                const t = translateString(v);
                if (t !== v) { el.setAttribute(a, t); (el.__svAttr = el.__svAttr || {})[a] = t; }
            }
        });
    }

    function translateNode(root) {
        if (!dict || !root) return;
        if (root.nodeType === 3) { translateText(root); return; }
        if (root.nodeType !== 1) return;
        if (root.closest && root.closest('.sv-lang, .sv-lang-row, [translate="no"]')) return;
        translateAttrs(root);
        if (SKIP.has(root.tagName)) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode(n) {
                if (n.nodeType === 1 && (n.classList.contains('sv-lang') || n.classList.contains('sv-lang-row') || n.getAttribute('translate') === 'no')) return NodeFilter.FILTER_REJECT;
                if (n.nodeType === 1 && SKIP.has(n.tagName)) { translateAttrs(n); return NodeFilter.FILTER_REJECT; }
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        let n;
        while ((n = walker.nextNode())) {
            if (n.nodeType === 3) {
                translateText(n);
            } else {
                translateAttrs(n);
            }
        }
    }

    function reveal() { document.documentElement.classList.remove('sv-i18n-loading'); }

    function setLang(next) {
        try { localStorage.setItem('sv_lang', next); } catch (_) {}
        // Leave /it/... style URLs so the new choice is not overridden
        location.reload();
    }
    window.svSetLang = setLang;

    /* ---------- Language picker ---------- */
    const globe = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>';
    const current = LANGS.find(l => l.code === lang);

    function buildDropdown() {
        const wrap = document.createElement('div');
        wrap.className = 'sv-lang';
        wrap.innerHTML = `
            <button type="button" class="sv-lang-toggle" aria-haspopup="true" aria-expanded="false" aria-label="Language: ${current.label}">
                ${globe}<span>${current.short}</span>
            </button>
            <div class="sv-lang-menu" role="menu" hidden>
                ${LANGS.map(l => `<button type="button" role="menuitemradio" aria-checked="${l.code === lang}" data-lang="${l.code}" class="${l.code === lang ? 'active' : ''}" lang="${l.code}">${l.label}</button>`).join('')}
            </div>`;
        const toggle = wrap.querySelector('.sv-lang-toggle');
        const menu = wrap.querySelector('.sv-lang-menu');
        const close = () => { menu.hidden = true; toggle.setAttribute('aria-expanded', 'false'); };
        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const open = menu.hidden;
            menu.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
        });
        menu.addEventListener('click', (e) => {
            const b = e.target.closest('[data-lang]');
            if (b && b.dataset.lang !== lang) setLang(b.dataset.lang);
            else close();
        });
        document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
        return wrap;
    }

    function buildRow() {
        const row = document.createElement('div');
        row.className = 'sv-lang-row';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', 'Language');
        row.innerHTML = LANGS.map(l => `<button type="button" data-lang="${l.code}" class="${l.code === lang ? 'active' : ''}" aria-pressed="${l.code === lang}" lang="${l.code}">${l.short}</button>`).join('');
        row.addEventListener('click', (e) => {
            const b = e.target.closest('[data-lang]');
            if (b && b.dataset.lang !== lang) setLang(b.dataset.lang);
        });
        return row;
    }

    function addPickers() {
        // Desktop header (main site)
        const socials = document.querySelector('.nav-socials');
        if (socials && !socials.querySelector('.sv-lang')) socials.insertAdjacentElement('beforebegin', buildDropdown());
        // Mobile menu
        const drawerFooter = document.querySelector('.m-drawer-footer');
        if (drawerFooter && !document.querySelector('.sv-lang-row')) drawerFooter.insertAdjacentElement('beforebegin', buildRow());
        // Compare page header
        const top = document.querySelector('.top-in');
        if (top && !top.querySelector('.sv-lang')) {
            const back = top.querySelector('.back');
            top.insertBefore(buildDropdown(), back || null);
        }
    }

    function startTranslating() {
        translateNode(document.body);
        const mo = new MutationObserver(muts => {
            for (const m of muts) {
                if (m.type === 'characterData') translateNode(m.target);
                else if (m.type === 'attributes') translateAttrs(m.target);
                else m.addedNodes.forEach(translateNode);
            }
        });
        mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    }

    function onReady(fn) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
        else fn();
    }

    onReady(addPickers);

    if (lang === 'en') { reveal(); return; }

    const failSafe = setTimeout(reveal, 2500);
    const s = document.createElement('script');
    s.src = `/i18n/${lang}.js?v=${VERSION}`;
    s.onload = () => {
        const pack = window.SV_I18N;
        if (pack && pack.dict) {
            dict = pack.dict;
            terms = pack.terms || {};
            patterns = (pack.patterns || []).map(([re, rep]) => [new RegExp(re), rep]);
            onReady(() => { startTranslating(); clearTimeout(failSafe); reveal(); });
        } else { reveal(); }
    };
    s.onerror = () => { clearTimeout(failSafe); reveal(); };
    document.head.appendChild(s);
})();
