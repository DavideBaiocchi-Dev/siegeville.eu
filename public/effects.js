/* ==========================================================================
   SiegeVille visual effects
   - one orchestrated hero entrance on page load
   - light that follows the finger/cursor over the wordmark and cards
   - numbers that count up when a player profile opens
   - rows and cards that rise in once as they scroll into view
   - floating search pill on phones once the hero search is off screen
   Everything is skipped when the visitor asked for reduced motion.
   ========================================================================== */
(function () {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const root = document.documentElement;
    root.classList.add('fx-ready');
    if (reduceMotion) root.classList.add('fx-reduced');

    /* ---------- 1. Hero entrance (once) ---------- */
    const hero = document.querySelector('.epic-hero-stage');
    if (hero && !reduceMotion) {
        const word = hero.querySelector('.headline-text');
        if (word && !word.dataset.split) {
            // Split the wordmark into letters so they can rise one after the other
            const text = word.textContent;
            word.dataset.split = '1';
            word.setAttribute('aria-label', text);
            word.innerHTML = [...text].map((ch, i) =>
                `<span class="fx-letter" aria-hidden="true" style="--i:${i}">${ch}</span>`).join('');
        }
        requestAnimationFrame(() => hero.classList.add('fx-in'));
    }

    /* ---------- 2. Light that follows pointer or finger ---------- */
    if (!reduceMotion) {
        let raf = null;
        const setLight = (x, y) => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
                root.style.setProperty('--fx-x', `${x}px`);
                root.style.setProperty('--fx-y', `${y}px`);
                raf = null;
            });
        };
        window.addEventListener('pointermove', e => setLight(e.clientX, e.clientY), { passive: true });
        window.addEventListener('touchmove', e => {
            const t = e.touches[0];
            if (t) setLight(t.clientX, t.clientY);
        }, { passive: true });

        // Cards light up under the finger/cursor
        document.addEventListener('pointermove', e => {
            const card = e.target.closest && e.target.closest('.glass-card, .leaderboard-deck-card, .modern-boost-card, .store-item-card, .seamless-hub-col, .battle-card, .hero-game-card');
            if (!card) return;
            const r = card.getBoundingClientRect();
            card.style.setProperty('--cx', `${e.clientX - r.left}px`);
            card.style.setProperty('--cy', `${e.clientY - r.top}px`);
        }, { passive: true });
    }

    /* ---------- 3. Reveal on scroll (each element once) ---------- */
    const revealSelector = '.hub-row-item, .leaderboard-deck-card, .metric-box, .deck-slot, .battle-card, .modern-boost-card, .modern-emote-card, .store-item-card, .refund-card, .review-tile, .member-roster-card, .seamless-hub-col';
    let io = null;
    if (!reduceMotion && 'IntersectionObserver' in window) {
        io = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                entry.target.classList.add('fx-shown');
                io.unobserve(entry.target);
            });
        }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    }

    function prepareReveal(scope) {
        if (!io) return;
        const items = scope.querySelectorAll ? scope.querySelectorAll(revealSelector) : [];
        let i = 0;
        items.forEach(el => {
            if (el.dataset.fx) return;
            el.dataset.fx = '1';
            el.classList.add('fx-reveal');
            el.style.setProperty('--d', `${Math.min(i++, 8) * 45}ms`);
            io.observe(el);
        });
    }

    /* ---------- 4. Count-up for player stats ---------- */
    const counting = new WeakSet();
    function countUp(el) {
        if (reduceMotion || counting.has(el)) return;
        const raw = el.textContent.trim();
        const target = Number(raw.replace(/[^\d]/g, ''));
        if (!target || !/^[\d.,\s]+$/.test(raw)) return;
        counting.add(el);
        const fmt = new Intl.NumberFormat(document.documentElement.lang || 'en');
        const start = performance.now();
        const dur = Math.min(1200, 500 + target / 40);
        const tick = now => {
            const p = Math.min(1, (now - start) / dur);
            const eased = 1 - Math.pow(1 - p, 3);
            el.textContent = fmt.format(Math.round(target * eased));
            if (p < 1) requestAnimationFrame(tick);
            else { el.textContent = raw; setTimeout(() => counting.delete(el), 50); }
        };
        requestAnimationFrame(tick);
    }

    // React to content the app renders later (player pages, decks, reviews...)
    const mo = new MutationObserver(mutations => {
        for (const m of mutations) {
            if (m.type === 'childList') {
                m.addedNodes.forEach(n => { if (n.nodeType === 1) prepareReveal(n.parentElement || n); });
                const metric = m.target.closest && m.target.closest('.metric-number');
                if (metric) countUp(metric);
            }
        }
    });
    mo.observe(document.body, { childList: true, subtree: true });
    prepareReveal(document);

    /* ---------- 5. Floating search pill on phones ---------- */
    const heroSearch = document.getElementById('search-form');
    if (heroSearch && 'IntersectionObserver' in window) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'fx-search-pill';
        pill.setAttribute('aria-label', 'Search a player');
        pill.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span>Search a player</span>';
        document.body.appendChild(pill);
        pill.addEventListener('click', () => {
            const input = document.getElementById('player-tag');
            if (typeof returnToHome === 'function' && document.getElementById('welcome-state')?.classList.contains('hidden')) {
                returnToHome(true);
            }
            heroSearch.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
            setTimeout(() => input && input.focus({ preventScroll: true }), reduceMotion ? 0 : 450);
        });
        const welcome = document.getElementById('welcome-state');
        let ticking = false;
        const update = () => {
            ticking = false;
            const onHome = welcome && !welcome.classList.contains('hidden');
            const r = heroSearch.getBoundingClientRect();
            const searchVisible = onHome && r.bottom > 0 && r.top < window.innerHeight;
            pill.classList.toggle('fx-visible', onHome && !searchVisible);
        };
        const schedule = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
        window.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('resize', schedule, { passive: true });
        if (welcome) new MutationObserver(schedule).observe(welcome, { attributes: true, attributeFilter: ['class'] });
        update();
    }

    /* ---------- 6. Haptic tick on primary buttons (Android) ---------- */
    document.addEventListener('click', e => {
        if (!navigator.vibrate) return;
        if (e.target.closest('.hero-cta-btn, .hero-boost-btn, .sic-buy-btn, .boost-ticket-btn, .fx-search-pill')) {
            try { navigator.vibrate(8); } catch (_) {}
        }
    }, { passive: true });
})();
