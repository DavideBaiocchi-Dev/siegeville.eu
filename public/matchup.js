/* ==========================================================================
   SiegeVille: search by name + "Your matchup" panel
   - Search boxes accept a tag or a name. Names come from SiegeVille's own
     archive (the official API can only look players up by tag).
   - On a player page, your saved account is compared with that player:
     estimated win chance, their dangerous cards, your key cards, game plan.
   ========================================================================== */
(function () {
    const $ = (sel, root = document) => root.querySelector(sel);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const t = (s) => (window.svT ? window.svT(s) : s);
    const nf = new Intl.NumberFormat('en-US');
    const store = {
        get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; } },
        set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} }
    };
    const TAG_RE = /^[0289PYLQGRJCUV]{3,12}$/;

    function asTag(value) {
        const v = String(value || '').trim().toUpperCase().replace(/^#/, '').replace(/O/g, '0');
        return TAG_RE.test(v) ? v : null;
    }
    window.svLooksLikeTag = (v) => Boolean(asTag(v)) && !/\s/.test(String(v).trim());

    /* ----------------------------------------------------------------------
       1. Search by name
       ---------------------------------------------------------------------- */
    const trophyIcon = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V17h3v3H8v-3h3v-2.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3V3zm0 4H6v1a2 2 0 0 0 1 1.7V7zm11 0v2.7A2 2 0 0 0 18 8V7h-1z"/></svg>';

    function attachSuggest(input) {
        if (!input || input.dataset.svSuggest) return;
        input.dataset.svSuggest = '1';
        const form = input.closest('form');
        if (!form) return;
        form.classList.add('sv-suggest-host');
        const box = document.createElement('div');
        box.className = 'sv-suggest';
        box.setAttribute('role', 'listbox');
        box.hidden = true;
        form.appendChild(box);

        let timer = null, lastQ = '', active = -1, items = [];

        const close = () => { box.hidden = true; active = -1; };
        const open = () => { box.hidden = false; };

        function render(results, q, state) {
            items = results;
            active = -1;
            if (state === 'loading') {
                box.innerHTML = `<div class="sv-sg-note">${esc(t('Searching…'))}</div>`;
            } else if (!results.length) {
                box.innerHTML = `<div class="sv-sg-note">${esc(t('No player with this name yet.'))}<br><span>${esc(t('Only players already seen on SiegeVille can be found by name. Use the player tag to add them.'))}</span></div>`;
            } else {
                box.innerHTML = results.map((r, i) => `
                    <button type="button" class="sv-sg-item" role="option" data-i="${i}" data-tag="${esc(r.tag)}">
                        <span class="sv-sg-name" translate="no">${esc(r.name)}</span>
                        <span class="sv-sg-meta"><span translate="no">#${esc(r.tag)}</span>${r.clan ? ` · <span translate="no">${esc(r.clan)}</span>` : ''}</span>
                        ${r.trophies ? `<span class="sv-sg-tr">${trophyIcon}${nf.format(r.trophies)}</span>` : ''}
                    </button>`).join('') +
                    `<div class="sv-sg-foot">${esc(t('Names come from players seen on SiegeVille'))}</div>`;
            }
            open();
        }

        async function query(q, { autoOpenSingle = false } = {}) {
            lastQ = q;
            render([], q, 'loading');
            try {
                const r = await fetch(`/api/search/players?q=${encodeURIComponent(q)}`);
                const { results = [] } = await r.json();
                if (q !== lastQ) return;
                if (autoOpenSingle && results.length === 1) { choose(results[0].tag); return; }
                render(results, q);
            } catch (_) {
                if (q === lastQ) render([], q);
            }
        }

        function choose(tag) {
            close();
            input.value = '';
            input.blur();
            if (typeof window.searchPlayer === 'function') window.searchPlayer(tag);
        }

        input.addEventListener('input', () => {
            const v = input.value.trim();
            clearTimeout(timer);
            if (v.length < 2 || window.svLooksLikeTag(v)) { close(); lastQ = ''; return; }
            timer = setTimeout(() => query(v), 250);
        });
        input.addEventListener('keydown', (e) => {
            if (box.hidden || !items.length) return;
            const btns = [...box.querySelectorAll('.sv-sg-item')];
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                active = (active + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
                btns.forEach((b, i) => b.classList.toggle('active', i === active));
            } else if (e.key === 'Enter' && active >= 0) {
                e.preventDefault();
                e.stopPropagation();
                choose(items[active].tag);
            } else if (e.key === 'Escape') close();
        });
        box.addEventListener('click', (e) => {
            const b = e.target.closest('.sv-sg-item');
            if (b) choose(b.dataset.tag);
        });
        document.addEventListener('click', (e) => { if (!form.contains(e.target)) close(); });

        // Called by the form submit when the text is a name, not a tag
        input.svNameSearch = (v) => query(v, { autoOpenSingle: true });
    }

    window.svFindPlayer = function (value, input) {
        if (input && input.svNameSearch) input.svNameSearch(value.trim());
    };

    function setupSearch() {
        ['player-tag', 'header-player-tag'].forEach(id => {
            const input = document.getElementById(id);
            if (!input) return;
            attachSuggest(input);
        });
    }

    /* ----------------------------------------------------------------------
       2. Your matchup
       ---------------------------------------------------------------------- */
    const MY_KEY = 'sv_my_account';
    const getFavs = () => store.get('sv_favorite_players', []);
    const getRecent = () => store.get('sv_recent_players', []);

    function candidates(excludeTag) {
        const seen = new Set();
        const out = [];
        const mine = store.get(MY_KEY, null);
        [mine, ...getFavs(), ...getRecent()].forEach(p => {
            if (!p || !p.tag || seen.has(p.tag) || p.tag === excludeTag) return;
            seen.add(p.tag);
            out.push(p);
        });
        return out;
    }

    function joinList(list, how) {
        const items = (list || []).map(name => `<b translate="no">${esc(name)}</b>`);
        if (items.length <= 1) return items.join('');
        if (how === ',') return items.join(', ');
        const word = how === 'and' ? t('and') : t('or');
        return items.slice(0, -1).join(', ') + ` ${esc(word)} ` + items[items.length - 1];
    }

    function tipHtml(tip) {
        let html = esc(t(tip.tpl));
        html = html.replace('{a}', joinList(tip.a, tip.aJoin))
            .replace('{b}', joinList(tip.b, tip.bJoin))
            .replace('{x}', esc(tip.x ?? ''))
            .replace('{y}', esc(tip.y ?? ''));
        return html;
    }

    function icon(c, extra = '') {
        if (!c) return '';
        return `<span class="sv-mu-card ${extra}" title="${esc(c.name)}"><img src="${esc(c.icon)}" alt="${esc(c.name)}" loading="lazy" onerror="this.style.visibility='hidden'"></span>`;
    }

    const TIP_ICONS = {
        answer: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>',
        warning: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9.5 17h-19L12 3z"/><path d="M12 10v4M12 17.5v.01"/></svg>',
        spell: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.5 2.5M16.5 16.5L19 19M5 19l2.5-2.5M16.5 7.5L19 5"/><circle cx="12" cy="12" r="3"/></svg>',
        tempo: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/></svg>'
    };

    let currentTag = null;
    let reqId = 0;

    function section() {
        let sec = document.getElementById('sv-matchup');
        if (!sec) {
            sec = document.createElement('section');
            sec.id = 'sv-matchup';
            sec.className = 'glass-card sv-matchup';
            const anchor = document.getElementById('player-insights') || $('.metrics-row');
            if (!anchor) return null;
            anchor.insertAdjacentElement('afterend', sec);
        }
        return sec;
    }

    function pickerHtml(list, selected) {
        if (!list.length) return '';
        return `<label class="sv-mu-pick"><span>${esc(t('You'))}</span>
            <select id="sv-mu-select" aria-label="${esc(t('Your account'))}">
                ${list.map(p => `<option value="${esc(p.tag)}" ${p.tag === selected ? 'selected' : ''}>${esc(p.name || '#' + p.tag)}</option>`).join('')}
            </select></label>`;
    }

    function renderEmpty(sec, player) {
        sec.innerHTML = `
            <div class="sv-mu-head"><h3>${esc(t('Your matchup'))}</h3></div>
            <p class="sv-mu-empty">${esc(t('Save your own account with the ★ button on your profile, then open any player to see your chance of beating them and how to play the match.'))}</p>`;
    }

    async function renderMatchup(player) {
        const sec = section();
        if (!sec) return;
        const theirTag = player.tag.replace('#', '');
        currentTag = theirTag;
        const list = candidates(theirTag);
        const saved = store.get(MY_KEY, null);

        if (saved && saved.tag === theirTag) {
            sec.innerHTML = `<div class="sv-mu-head"><h3>${esc(t('Your matchup'))}</h3></div>
                <p class="sv-mu-empty">${esc(t('This is your account. Open another player to see how you would do against them.'))}</p>`;
            sec.hidden = false;
            return;
        }
        if (!list.length) { renderEmpty(sec, player); sec.hidden = false; return; }

        const me = saved && saved.tag !== theirTag ? saved : list[0];
        sec.hidden = false;
        sec.innerHTML = `
            <div class="sv-mu-head"><h3>${esc(t('Your matchup'))}</h3>${pickerHtml(list, me.tag)}</div>
            <div class="sv-mu-loading"><span class="sv-mu-spin"></span>${esc(t('Analysing both decks…'))}</div>`;
        bindPicker(sec, player);

        const id = ++reqId;
        let data;
        try {
            const r = await fetch(`/api/matchup/${encodeURIComponent(me.tag)}/${encodeURIComponent(theirTag)}`);
            data = await r.json();
            if (!r.ok) throw new Error(data.error || 'Matchup failed.');
        } catch (e) {
            if (id !== reqId) return;
            sec.querySelector('.sv-mu-loading').outerHTML = `<p class="sv-mu-empty">${esc(t(e.message))}</p>`;
            return;
        }
        if (id !== reqId || currentTag !== theirTag) return;

        const f = data.factors;
        const chance = data.winChance;
        const verdict = chance >= 60 ? 'You are favoured' : chance >= 45 ? 'Even match' : chance >= 35 ? 'Uphill battle' : 'Tough matchup';
        const lvl = f.levels.diff;
        const lvlText = lvl == null || lvl === 0 ? t('Same level') : `${lvl > 0 ? '+' : ''}${lvl} ${t(Math.abs(lvl) === 1 ? 'level' : 'levels')}`;
        const confText = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence: few battles analysed yet' }[data.confidence];

        sec.innerHTML = `
            <div class="sv-mu-head"><h3>${esc(t('Your matchup'))}</h3>${pickerHtml(list, me.tag)}</div>

            <div class="sv-mu-hero">
                <div class="sv-mu-ring" style="--p:${chance}">
                    <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" class="bg"/><circle cx="60" cy="60" r="52" class="fg" pathLength="100" style="stroke-dasharray:${chance} 100"/></svg>
                    <div class="sv-mu-ring-val"><strong>${chance}%</strong><span>${esc(t('to win'))}</span></div>
                </div>
                <div class="sv-mu-hero-text">
                    <div class="sv-mu-verdict">${esc(t(verdict))}</div>
                    <div class="sv-mu-vs"><span translate="no">${esc(data.me.name)}</span> <em>vs</em> <span translate="no">${esc(data.them.name)}</span></div>
                    <div class="sv-mu-conf">${esc(t(confText))} · ${nf.format(data.dataBattles)} ${esc(t('battles analysed'))}</div>
                    ${data.headToHead.games ? `<div class="sv-mu-h2h">${esc(t('You played them recently'))}: <b>${data.headToHead.wins}–${data.headToHead.losses}</b></div>` : ''}
                </div>
            </div>

            <div class="sv-mu-factors">
                <div><span>${esc(t('Deck matchup'))}</span><strong>${f.deck}%</strong></div>
                <div><span>${esc(t('Card levels'))}</span><strong>${esc(lvlText)}</strong></div>
                <div><span>${esc(t('Recent form'))}</span><strong>${f.form.mine}% <em>vs</em> ${f.form.theirs}%</strong></div>
                <div><span>${esc(t('Avg. elixir'))}</span><strong>${f.elixir.mine ?? '–'} <em>vs</em> ${f.elixir.theirs ?? '–'}</strong></div>
            </div>

            <div class="sv-mu-decks">
                <div><h4>${esc(t('Your deck'))}</h4><div class="sv-mu-deck">${data.myDeck.map(c => icon(c)).join('')}</div></div>
                <div><h4>${esc(t('Their deck'))}</h4><div class="sv-mu-deck">${data.theirDeck.map(c => icon(c)).join('')}</div></div>
            </div>

            <div class="sv-mu-grid">
                <div class="sv-mu-block">
                    <h4>${esc(t('Their best cards vs you'))}</h4>
                    <div class="sv-mu-cards">${data.threats.map(c => `<div>${icon(c)}<span>${c.rate}%</span></div>`).join('')}</div>
                    <p class="sv-muted">${esc(t('Win rate of their side when this card faces your deck'))}</p>
                </div>
                <div class="sv-mu-block">
                    <h4>${esc(t('Your key cards'))}</h4>
                    <div class="sv-mu-cards">${data.keyCards.map(c => `<div>${icon(c)}<span>${c.rate}%</span></div>`).join('')}</div>
                    <p class="sv-muted">${esc(t('Win rate of your side when this card faces their deck'))}</p>
                </div>
            </div>

            ${data.tips.length ? `<div class="sv-mu-plan">
                <h4>${esc(t('Game plan'))}</h4>
                <ul>${data.tips.map(tip => `<li class="sv-tip-${esc(tip.kind)}"><span class="sv-tip-ic">${TIP_ICONS[tip.kind] || ''}</span><div><p>${tipHtml(tip)}</p>${tip.why ? `<p class="sv-tip-why">${esc(t(tip.why))}</p>` : ''}</div></li>`).join('')}</ul>
            </div>` : ''}

            ${data.weakSpots.length ? `<div class="sv-mu-block sv-mu-weak">
                <h4>${esc(t('What beats them lately'))}</h4>
                <div class="sv-mu-chips">${data.weakSpots.map(w => `<span class="${w.youHaveIt ? 'have' : ''}"><b translate="no">${esc(w.name)}</b> ${w.count}×${w.youHaveIt ? ' ✓' : ''}</span>`).join('')}</div>
                <p class="sv-muted">${esc(t('Cards that show up more in their recent losses. ✓ = you have it.'))}</p>
            </div>` : ''}

            <p class="sv-mu-disclaimer">${esc(t('Estimate from real battles, card levels and recent form. Not a guarantee.'))}</p>`;
        bindPicker(sec, player);
    }

    function bindPicker(sec, player) {
        const sel = sec.querySelector('#sv-mu-select');
        if (!sel) return;
        sel.addEventListener('change', () => {
            const p = candidates(null).find(x => x.tag === sel.value);
            if (p) store.set(MY_KEY, { tag: p.tag, name: p.name });
            renderMatchup(player);
        });
    }

    // "This is me" button in the profile header
    function ensureMeButton(player) {
        const actions = document.querySelector('.tag-actions');
        if (!actions) return;
        let btn = document.getElementById('sv-me-btn');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'sv-me-btn';
            btn.className = 'sv-me-btn';
            actions.appendChild(btn);
            btn.addEventListener('click', () => {
                const p = btn._player;
                const mine = store.get(MY_KEY, null);
                const tag = p.tag.replace('#', '');
                if (mine && mine.tag === tag) store.set(MY_KEY, null);
                else store.set(MY_KEY, { tag, name: p.name });
                ensureMeButton(p);
                renderMatchup(p);
            });
        }
        btn._player = player;
        const mine = store.get(MY_KEY, null);
        const isMe = mine && mine.tag === player.tag.replace('#', '');
        btn.classList.toggle('on', Boolean(isMe));
        btn.textContent = isMe ? t('✓ My account') : t('This is me');
        btn.title = t('Use this account for matchups against other players');
    }

    if (typeof window.renderPlayer === 'function') {
        const original = window.renderPlayer;
        window.renderPlayer = function (player) {
            const out = original.apply(this, arguments);
            try {
                ensureMeButton(player);
                renderMatchup(player);
            } catch (e) { console.error('matchup:', e); }
            return out;
        };
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupSearch);
    else setupSearch();
})();
