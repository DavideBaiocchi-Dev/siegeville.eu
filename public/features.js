/* ==========================================================================
   SiegeVille features layer (loaded after app.js)
   - Player form: last battles strip, win rate, net trophies, most used deck,
     cards that beat this player, trophy history chart
   - Favourites and recent searches (stored on this device)
   - Compare button on player pages
   - Best reviews on the homepage
   ========================================================================== */
(function () {
    const $ = (sel, root = document) => root.querySelector(sel);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const nf = new Intl.NumberFormat('en-US');
    const store = {
        get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; } },
        set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} }
    };
    const t = (s) => (window.svT ? window.svT(s) : s);

    /* ----------------------------------------------------------------------
       Favourites & recent searches
       ---------------------------------------------------------------------- */
    const RECENT_KEY = 'sv_recent_players';
    const FAV_KEY = 'sv_favorite_players';
    const getRecent = () => store.get(RECENT_KEY, []);
    const getFavs = () => store.get(FAV_KEY, []);

    function rememberPlayer(player) {
        const entry = { tag: player.tag.replace('#', ''), name: player.name };
        const list = getRecent().filter(p => p.tag !== entry.tag);
        list.unshift(entry);
        store.set(RECENT_KEY, list.slice(0, 8));
        // keep favourite names up to date
        store.set(FAV_KEY, getFavs().map(f => f.tag === entry.tag ? entry : f));
        renderShortcuts();
    }

    function isFav(tag) { return getFavs().some(f => f.tag === tag); }

    function toggleFav(player) {
        const tag = player.tag.replace('#', '');
        let favs = getFavs();
        if (favs.some(f => f.tag === tag)) favs = favs.filter(f => f.tag !== tag);
        else favs.unshift({ tag, name: player.name });
        store.set(FAV_KEY, favs.slice(0, 12));
        renderShortcuts();
        updateFavButton(player);
    }

    function renderShortcuts() {
        const dock = $('.hero-floating-dock');
        if (!dock) return;
        let box = $('#sv-shortcuts');
        if (!box) {
            box = document.createElement('div');
            box.id = 'sv-shortcuts';
            box.className = 'sv-shortcuts';
            dock.appendChild(box);
            box.addEventListener('click', e => {
                const btn = e.target.closest('[data-tag]');
                if (btn) {
                    const input = document.getElementById('player-tag');
                    if (input) input.value = btn.dataset.tag;
                    if (typeof searchPlayer === 'function') searchPlayer(btn.dataset.tag);
                    return;
                }
                if (e.target.closest('[data-clear-recent]')) { store.set(RECENT_KEY, []); renderShortcuts(); }
            });
        }
        const favs = getFavs();
        const favTags = new Set(favs.map(f => f.tag));
        const recent = getRecent().filter(r => !favTags.has(r.tag)).slice(0, 5);
        const chip = (p, fav) => `<button type="button" class="sv-chip${fav ? ' sv-chip-fav' : ''}" data-tag="${esc(p.tag)}">${fav ? '★ ' : ''}${esc(p.name || '#' + p.tag)}</button>`;
        let html = '';
        if (favs.length) html += `<div class="sv-short-row"><span class="sv-short-lbl">${t('Favourites')}</span>${favs.map(p => chip(p, true)).join('')}</div>`;
        if (recent.length) html += `<div class="sv-short-row"><span class="sv-short-lbl">${t('Recent')}</span>${recent.map(p => chip(p, false)).join('')}<button type="button" class="sv-chip-clear" data-clear-recent aria-label="${t('Clear recent searches')}">×</button></div>`;
        box.innerHTML = html;
        box.hidden = !html;
    }

    /* ----------------------------------------------------------------------
       Player header buttons: favourite + compare
       ---------------------------------------------------------------------- */
    let currentPlayer = null;

    function updateFavButton(player) {
        const btn = document.getElementById('sv-fav-btn');
        if (!btn || !player) return;
        const on = isFav(player.tag.replace('#', ''));
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
        btn.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/></svg><span>${on ? t('Saved') : t('Save')}</span>`;
        btn.title = on ? t('Saved') : t('Save');
    }

    function ensureHeaderButtons() {
        const actions = $('.tag-actions');
        if (!actions || document.getElementById('sv-fav-btn')) return;
        const fav = document.createElement('button');
        fav.type = 'button';
        fav.id = 'sv-fav-btn';
        fav.className = 'pill-btn sv-icon-btn sv-fav-btn';
        fav.addEventListener('click', () => currentPlayer && toggleFav(currentPlayer));
        const cmp = document.createElement('a');
        cmp.id = 'sv-compare-btn';
        cmp.className = 'pill-btn sv-icon-btn';
        cmp.title = t('Compare');
        cmp.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/></svg><span>${t('Compare')}</span>`;
        const share = document.getElementById('share-profile-btn');
        actions.insertBefore(fav, share ? share.nextSibling : null);
        actions.insertBefore(cmp, fav.nextSibling);

        // Tap the tag to copy it
        const tagChip = document.getElementById('player-tag-display');
        if (tagChip && !tagChip.dataset.copy) {
            tagChip.dataset.copy = '1';
            tagChip.addEventListener('click', async () => {
                try { await navigator.clipboard.writeText(tagChip.textContent.trim()); } catch (_) {}
                tagChip.classList.add('sv-done');
                setTimeout(() => tagChip.classList.remove('sv-done'), 1400);
            });
        }
    }

    /* ----------------------------------------------------------------------
       Player form & history
       ---------------------------------------------------------------------- */
    function deckKey(cards) { return cards.map(c => c.name).sort().join('|'); }

    function analyseBattles(battles) {
        const list = (battles || []).filter(b => b.team?.[0] && b.opponent?.[0]).slice(0, 25);
        let wins = 0, losses = 0, draws = 0, net = 0, threeCrowns = 0;
        const results = [];
        const decks = new Map();
        const nemesis = new Map();
        for (const b of list) {
            const me = b.team[0], them = b.opponent[0];
            const my = me.crowns || 0, op = them.crowns || 0;
            const r = my > op ? 'W' : my < op ? 'L' : 'D';
            results.push(r);
            if (r === 'W') { wins++; if (my === 3) threeCrowns++; } else if (r === 'L') losses++; else draws++;
            if (typeof me.trophyChange === 'number') net += me.trophyChange;
            if (me.cards?.length === 8) {
                const k = deckKey(me.cards);
                const d = decks.get(k) || { cards: me.cards, games: 0, wins: 0 };
                d.games++; if (r === 'W') d.wins++;
                decks.set(k, d);
            }
            if (r === 'L') (them.cards || []).forEach(c => {
                const n = nemesis.get(c.name) || { card: c, count: 0 };
                n.count++;
                nemesis.set(c.name, n);
            });
        }
        const topDeck = [...decks.values()].sort((a, b) => b.games - a.games)[0] || null;
        const nemesisCards = [...nemesis.values()].sort((a, b) => b.count - a.count).slice(0, 5);
        return { total: list.length, wins, losses, draws, net, threeCrowns, results, topDeck, nemesisCards };
    }

    function cardIcon(c) {
        const src = c.iconUrls ? ((c.evolutionLevel > 0 && c.iconUrls.evolutionMedium) || c.iconUrls.medium) : '';
        return `<img src="${esc(src)}" alt="${esc(c.name)}" title="${esc(c.name)}" loading="lazy" onerror="this.style.visibility='hidden'">`;
    }

    function sparkline(points) {
        const W = 640, H = 150, pad = 8;
        const vals = points.map(p => p.trophies);
        const min = Math.min(...vals), max = Math.max(...vals);
        const span = Math.max(1, max - min);
        const t0 = points[0].t, t1 = points[points.length - 1].t, ts = Math.max(1, t1 - t0);
        const xy = points.map(p => [pad + ((p.t - t0) / ts) * (W - pad * 2), pad + (1 - (p.trophies - min) / span) * (H - pad * 2)]);
        const line = xy.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
        const area = `${line} L${xy[xy.length - 1][0].toFixed(1)},${H} L${xy[0][0].toFixed(1)},${H} Z`;
        const last = xy[xy.length - 1];
        return `<svg class="sv-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${t('Trophies over time')}">
            <defs><linearGradient id="svSparkFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
            <path d="${area}" fill="url(#svSparkFill)"/>
            <path d="${line}" fill="none" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
            <circle cx="${last[0]}" cy="${last[1]}" r="4" fill="#fff"/>
        </svg>
        <div class="sv-spark-axis"><span>${nf.format(min)}</span><span>${nf.format(max)}</span></div>`;
    }

    async function renderHistory(player, box) {
        const tag = player.tag.replace('#', '');
        try {
            const r = await fetch(`/api/player/${encodeURIComponent(tag)}/history`);
            const { points } = await r.json();
            if (currentPlayer?.tag !== player.tag) return;
            const now = { t: Date.now(), trophies: player.trophies };
            const all = (points || []).concat(points?.length && points[points.length - 1].trophies === player.trophies ? [] : [now]);
            if (all.length < 2) {
                box.innerHTML = `<p class="sv-muted">${t('Trophy history starts today. Come back in a few days to see the trend.')}</p>`;
                return;
            }
            const first = all[0], diff = player.trophies - first.trophies;
            const days = Math.max(1, Math.round((Date.now() - first.t) / 86400000));
            box.innerHTML = `<div class="sv-hist-head"><span>${t('Last')} ${days} ${days === 1 ? t('day') : t('days')}</span>
                <strong class="${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${nf.format(diff)}</strong></div>${sparkline(all)}`;
        } catch (_) {
            box.innerHTML = `<p class="sv-muted">${t('Trophy history is not available right now.')}</p>`;
        }
    }

    function renderInsights(player, battles) {
        const metrics = $('.metrics-row');
        if (!metrics) return;
        let sec = document.getElementById('player-insights');
        if (!sec) {
            sec = document.createElement('section');
            sec.id = 'player-insights';
            sec.className = 'glass-card sv-insights';
            metrics.insertAdjacentElement('afterend', sec);
        }
        const a = analyseBattles(battles);
        if (!a.total) { sec.hidden = true; return; }
        sec.hidden = false;
        const rate = a.total ? Math.round((a.wins / a.total) * 100) : 0;
        const strip = a.results.slice().reverse().map(r => `<span class="sv-res sv-res-${r}" title="${r === 'W' ? t('Win') : r === 'L' ? t('Loss') : t('Draw')}"></span>`).join('');
        const top = a.topDeck;
        sec.innerHTML = `
            <div class="sv-ins-head">
                <h3>${t('Current form')}</h3>
                <span class="sv-muted">${t('Last')} ${a.total} ${t('battles')}</span>
            </div>
            <div class="sv-strip" aria-label="${t('Results, oldest to newest')}">${strip}</div>
            <div class="sv-ins-stats">
                <div><span class="sv-muted">${t('Win rate')}</span><strong>${rate}%</strong></div>
                <div><span class="sv-muted">${t('Record')}</span><strong>${a.wins}–${a.losses}${a.draws ? '–' + a.draws : ''}</strong></div>
                <div><span class="sv-muted">${t('Trophies')}</span><strong>${a.net >= 0 ? '+' : ''}${nf.format(a.net)}</strong></div>
                <div><span class="sv-muted">${t('3-crown wins')}</span><strong>${a.threeCrowns}</strong></div>
            </div>
            <div class="sv-ins-grid">
                <div class="sv-ins-block">
                    <h4>${t('Trophy history')}</h4>
                    <div id="sv-history" class="sv-history"><p class="sv-muted">${t('Loading…')}</p></div>
                </div>
                ${top ? `<div class="sv-ins-block">
                    <h4>${t('Most played deck')}</h4>
                    <div class="sv-mini-deck">${top.cards.map(cardIcon).join('')}</div>
                    <p class="sv-muted">${top.games} ${t('games')} · ${Math.round((top.wins / top.games) * 100)}% ${t('win rate')}</p>
                </div>` : ''}
                ${a.nemesisCards.length ? `<div class="sv-ins-block">
                    <h4>${t('Cards that beat them')}</h4>
                    <div class="sv-nemesis">${a.nemesisCards.map(n => `<div>${cardIcon(n.card)}<span>${n.count}×</span></div>`).join('')}</div>
                    <p class="sv-muted">${t('Most common cards in the decks they lost to')}</p>
                </div>` : ''}
            </div>`;
        renderHistory(player, document.getElementById('sv-history'));
    }

    /* ----------------------------------------------------------------------
       Hook into the app's renderPlayer
       ---------------------------------------------------------------------- */
    if (typeof window.renderPlayer === 'function') {
        const original = window.renderPlayer;
        window.renderPlayer = function (player, chests, battles, verifiedInfo) {
            const out = original.apply(this, arguments);
            try {
                currentPlayer = player;
                ensureHeaderButtons();
                updateFavButton(player);
                const cmp = document.getElementById('sv-compare-btn');
                if (cmp) cmp.href = `/compare/${encodeURIComponent(player.tag.replace('#', ''))}`;
                rememberPlayer(player);
                const lvl = document.getElementById('sv-lvl-chip');
                if (lvl) lvl.textContent = player.expLevel || '';
                renderInsights(player, battles);
            } catch (e) { console.error('features:', e); }
            return out;
        };
    }

    /* ----------------------------------------------------------------------
       Best reviews on the homepage
       ---------------------------------------------------------------------- */
    async function renderHomeReviews() {
        const anchor = $('.seamless-decks-section');
        if (!anchor || document.getElementById('sv-home-reviews')) return;
        let reviews = [];
        try {
            const r = await fetch('/api/reviews');
            if (r.ok) reviews = await r.json();
        } catch (_) {}
        const best = (reviews || []).filter(r => (r.stars || 0) >= 4 && (r.content || '').length >= 15).slice(0, 3);
        const sec = document.createElement('section');
        sec.id = 'sv-home-reviews';
        sec.className = 'sv-home-reviews';
        const avg = reviews.length ? (reviews.reduce((s, r) => s + (r.stars || 0), 0) / reviews.length).toFixed(1) : null;
        sec.innerHTML = `
            <div class="col-header-bar"><div class="col-title-group"><div>
                <h3>${t('What customers say')}</h3>
                <p class="col-sub">${reviews.length ? `${avg} / 5 · ${reviews.length} ${reviews.length === 1 ? t('verified review') : t('verified reviews')}` : t('Reviews from verified buyers on our Discord')}</p>
            </div></div></div>
            <div class="sv-review-row">
                ${best.map(r => `<figure class="sv-review">
                    <div class="sv-stars" aria-label="${r.stars} / 5">${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}</div>
                    <blockquote>${esc(r.content.length > 220 ? r.content.slice(0, 217) + '…' : r.content)}</blockquote>
                    <figcaption>${esc(r.author)} · ${esc(r.category || '')}</figcaption>
                </figure>`).join('')}
                <a class="sv-review sv-review-cta" href="/reviews#write">
                    <strong>${t('Bought from us?')}</strong>
                    <span>${t('Log in with Discord and leave your review. It takes 30 seconds.')}</span>
                    <span class="sv-cta-link">${t('Write a review')}</span>
                </a>
            </div>`;
        anchor.insertAdjacentElement('beforebegin', sec);
    }

    renderShortcuts();
    renderHomeReviews();

    // Opening /reviews#write scrolls to the review form
    if (location.hash === '#write') {
        setTimeout(() => {
            const target = document.getElementById('vouch-submit-section');
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 600);
    }
})();
