// Escape any text coming from users or external APIs before putting it in innerHTML
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Only allow http(s) image/link URLs
function safeUrl(value) {
    try {
        const u = new URL(String(value || ''), window.location.origin);
        return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
    } catch (_) {
        return '';
    }
}

// Inline fallback for broken card images (via.placeholder.com no longer exists)
const CARD_FALLBACK_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='72' height='90'%3E%3Crect width='72' height='90' rx='8' fill='%231e293b'/%3E%3Ctext x='36' y='50' font-size='12' fill='%2394a3b8' text-anchor='middle' font-family='sans-serif'%3ECard%3C/text%3E%3C/svg%3E";

// Real URLs for each section (indexable by Google); same URL => replace instead of push
function setRoute(state, url) {
    try {
        if (window.location.pathname + window.location.hash === url) history.replaceState(state, '', url);
        else history.pushState(state, '', url);
    } catch (_) {}
}

function setAdminLinksVisible(visible) {
    ['nav-admin-link', 'm-nav-admin-link'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('hidden', !visible);
    });
}

// Cloudflare Turnstile gate: shown on first visit when enabled server-side
(async function initHumanCheck() {
    let config;
    try {
        const res = await fetch('/api/site-config');
        config = await res.json();
    } catch (_) {
        return;
    }
    if (!config.turnstileSiteKey || config.humanVerified) return;

    const overlay = document.getElementById('human-check-overlay');
    const errorEl = document.getElementById('human-check-error');
    if (!overlay) return;
    overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    const showErr = (msg) => {
        if (!errorEl) return;
        errorEl.textContent = msg;
        errorEl.classList.remove('hidden');
    };

    window.onTurnstileLoad = () => {
        window.turnstile.render('#human-check-widget', {
            sitekey: config.turnstileSiteKey,
            theme: 'dark',
            callback: async (token) => {
                try {
                    const r = await fetch('/api/turnstile/verify', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ token })
                    });
                    if (!r.ok) throw new Error((await r.json()).error || 'Security check failed.');
                    // Reload so every section loads with the verified cookie
                    window.location.reload();
                } catch (e) {
                    showErr(e.message);
                    window.turnstile.reset('#human-check-widget');
                }
            },
            'error-callback': () => showErr('Security check could not load. Please refresh the page.')
        });
    };

    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
})();

async function logoutDiscord() {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
    checkAuthSession();
}

const searchForm = document.getElementById('search-form');
const playerTagInput = document.getElementById('player-tag');
const clearBtn = document.getElementById('clear-btn');
const brandHome = document.getElementById('brand-home');
const welcomeState = document.getElementById('welcome-state');
const loader = document.getElementById('loader');
const errorMessage = document.getElementById('error-message');
const errorText = document.getElementById('error-text');
const resultsContainer = document.getElementById('results');
const copyTagBtn = document.getElementById('copy-tag-btn');

// Header search form
const headerSearchForm = document.getElementById('header-search-form');
const headerPlayerTag = document.getElementById('header-player-tag');

// Homepage containers
const metaDecksContainer = document.getElementById('meta-decks-container');
const hubTopPlayers = document.getElementById('hub-top-players');
const hubTopClans = document.getElementById('hub-top-clans');

// Clan elements & Full Page View
const clanCard = document.getElementById('clan-card');
const clanView = document.getElementById('clan-view');
const clanBackBtn = document.getElementById('clan-back-btn');
const clanBackText = document.getElementById('clan-back-text');
const clanRosterCardsContainer = document.getElementById('clan-roster-cards-container');

// Boosting Page View
const navBoostingBtn = document.getElementById('nav-boosting-btn');
const boostingView = document.getElementById('boosting-view');
const boostingBackBtn = document.getElementById('boosting-back-btn');

// Services (Currency & Subscriptions) View
const navServicesBtn = document.getElementById('nav-services-btn');
const servicesView = document.getElementById('services-view');
const servicesBackBtn = document.getElementById('services-back-btn');
const tabCurrencyBtn = document.getElementById('tab-currency-btn');
const tabSubscriptionsBtn = document.getElementById('tab-subscriptions-btn');
const paneCurrency = document.getElementById('pane-currency');
const paneSubscriptions = document.getElementById('pane-subscriptions');

let currentClanTag = null;
let previousViewState = 'welcome'; // 'welcome' | 'results' | 'boosting' | 'services'

// Sub-category selector elements
const subcatFortniteBtn = document.getElementById('subcat-fortnite-btn');
const subpaneFortnite = document.getElementById('subpane-fortnite');
const subcatRobloxBtn = document.getElementById('subcat-roblox-btn');
const subpaneRoblox = document.getElementById('subpane-roblox');
const subcatSpotifyBtn = document.getElementById('subcat-spotify-btn');
const subpaneSpotify = document.getElementById('subpane-spotify');
const subcatDiscordBtn = document.getElementById('subcat-discord-btn');
const subpaneDiscord = document.getElementById('subpane-discord');
const subcatCrunchyrollBtn = document.getElementById('subcat-crunchyroll-btn');
const subpaneCrunchyroll = document.getElementById('subpane-crunchyroll');
const subcatPrimeBtn = document.getElementById('subcat-prime-btn');
const subpanePrime = document.getElementById('subpane-prime');

// Switch between Fortnite and Roblox inside Currency tab
function switchSubcatCurrency(game) {
    if (game === 'fortnite') {
        if (subcatFortniteBtn) subcatFortniteBtn.classList.add('active');
        if (subcatRobloxBtn) subcatRobloxBtn.classList.remove('active');
        if (subpaneFortnite) subpaneFortnite.classList.remove('hidden');
        if (subpaneRoblox) subpaneRoblox.classList.add('hidden');
    } else {
        if (subcatRobloxBtn) subcatRobloxBtn.classList.add('active');
        if (subcatFortniteBtn) subcatFortniteBtn.classList.remove('active');
        if (subpaneRoblox) subpaneRoblox.classList.remove('hidden');
        if (subpaneFortnite) subpaneFortnite.classList.add('hidden');
    }
}

if (subcatFortniteBtn) {
    subcatFortniteBtn.addEventListener('click', () => switchSubcatCurrency('fortnite'));
}
if (subcatRobloxBtn) {
    subcatRobloxBtn.addEventListener('click', () => switchSubcatCurrency('roblox'));
}

// Services internal tab switcher
function switchServicesTab(tab) {
    if (tab === 'currency') {
        if (tabCurrencyBtn) tabCurrencyBtn.classList.add('active');
        if (tabSubscriptionsBtn) tabSubscriptionsBtn.classList.remove('active');
        if (paneCurrency) paneCurrency.classList.remove('hidden');
        if (paneSubscriptions) paneSubscriptions.classList.add('hidden');
    } else {
        if (tabSubscriptionsBtn) tabSubscriptionsBtn.classList.add('active');
        if (tabCurrencyBtn) tabCurrencyBtn.classList.remove('active');
        if (paneSubscriptions) paneSubscriptions.classList.remove('hidden');
        if (paneCurrency) paneCurrency.classList.add('hidden');
    }
}

if (tabCurrencyBtn) {
    tabCurrencyBtn.addEventListener('click', () => switchServicesTab('currency'));
}
if (tabSubscriptionsBtn) {
    tabSubscriptionsBtn.addEventListener('click', () => switchServicesTab('subscriptions'));
}

// Switch between Spotify, Discord, Crunchyroll and Amazon Prime inside Subscriptions
function switchSubcatSubscription(target) {
    const subs = [
        { name: 'spotify', btn: subcatSpotifyBtn, pane: subpaneSpotify },
        { name: 'discord', btn: subcatDiscordBtn, pane: subpaneDiscord },
        { name: 'crunchyroll', btn: subcatCrunchyrollBtn, pane: subpaneCrunchyroll },
        { name: 'prime', btn: subcatPrimeBtn, pane: subpanePrime }
    ];

    subs.forEach(item => {
        if (item.btn) {
            if (item.name === target) item.btn.classList.add('active');
            else item.btn.classList.remove('active');
        }
        if (item.pane) {
            if (item.name === target) item.pane.classList.remove('hidden');
            else item.pane.classList.add('hidden');
        }
    });
}

if (subcatSpotifyBtn) {
    subcatSpotifyBtn.addEventListener('click', () => switchSubcatSubscription('spotify'));
}
if (subcatDiscordBtn) {
    subcatDiscordBtn.addEventListener('click', () => switchSubcatSubscription('discord'));
}
if (subcatCrunchyrollBtn) {
    subcatCrunchyrollBtn.addEventListener('click', () => switchSubcatSubscription('crunchyroll'));
}
if (subcatPrimeBtn) {
    subcatPrimeBtn.addEventListener('click', () => switchSubcatSubscription('prime'));
}

// Show Boosting page
function showBoostingView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (boostingView) boostingView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'boosting' }, '/boosting');
    }
}

// Hide Boosting page and restore previous view
function hideBoostingView() {
    if (boostingView) boostingView.classList.add('hidden');
    if (previousViewState === 'results' && resultsContainer && !resultsContainer.innerHTML.includes('hidden')) {
        resultsContainer.classList.remove('hidden');
        history.pushState({ view: 'results' }, '', window.location.pathname);
    } else {
        returnToHome(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Show Services page
function showServicesView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (servicesView) servicesView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'services' }, '/services');
    }
}

// Hide Services page and restore previous view
function hideServicesView() {
    if (servicesView) servicesView.classList.add('hidden');
    if (previousViewState === 'results' && resultsContainer && !resultsContainer.innerHTML.includes('hidden')) {
        resultsContainer.classList.remove('hidden');
        history.pushState({ view: 'results' }, '', window.location.pathname);
    } else {
        returnToHome(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Reviews View Elements & Handlers
const reviewsView = document.getElementById('reviews-view');
const reviewsBackBtn = document.getElementById('reviews-back-btn');
const footerReviewsLink = document.getElementById('footer-reviews-link');
const navReviewsBtn = document.getElementById('nav-reviews-btn');
const mNavReviewsBtn = document.getElementById('m-nav-reviews-btn');

function showReviewsView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'reviews' }, '/reviews');
    }
}

function hideReviewsView() {
    if (reviewsView) reviewsView.classList.add('hidden');
    if (previousViewState === 'results' && resultsContainer && !resultsContainer.innerHTML.includes('hidden')) {
        resultsContainer.classList.remove('hidden');
        history.pushState({ view: 'results' }, '', window.location.pathname);
    } else {
        returnToHome(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

if (reviewsBackBtn) {
    reviewsBackBtn.addEventListener('click', () => {
        hideReviewsView();
    });
}

if (navReviewsBtn) {
    navReviewsBtn.addEventListener('click', () => {
        showReviewsView();
    });
}

if (footerReviewsLink) {
    footerReviewsLink.addEventListener('click', (e) => {
        e.preventDefault();
        showReviewsView();
    });
}

// Live Reviews & Discord Auth Logic
const liveReviewsGrid = document.getElementById('live-reviews-grid');
const reviewsCountBadge = document.getElementById('reviews-count-badge');
const reviewsRefreshBtn = document.getElementById('reviews-refresh-btn');

const vouchAuthGuest = document.getElementById('vouch-auth-guest');
const vouchAuthUser = document.getElementById('vouch-auth-user');
const vouchUserAvatar = document.getElementById('vouch-user-avatar');
const vouchUserName = document.getElementById('vouch-user-name');
const vouchRoleStatus = document.getElementById('vouch-role-status');
const vouchLogoutBtn = document.getElementById('vouch-logout-btn');
const vouchSubmitForm = document.getElementById('vouch-submit-form');
const vouchRoleDenied = document.getElementById('vouch-role-denied');
const vouchFormMsg = document.getElementById('vouch-form-msg');
const vouchSubmitBtn = document.getElementById('vouch-submit-btn');

// Check URL query params for session from OAuth callback
(function handleOAuthCallbackUrl() {
    const fullHash = window.location.hash || '';
    const fullSearch = window.location.search || '';
    
    // Check in hash or query search (e.g. #reviews?session=... or ?session=...)
    let sessionToken = null;
    let shouldOpenReviews = fullHash.includes('reviews');
    let shouldOpenHub = fullHash.includes('hub');
    let shouldOpenPrivacy = fullHash.includes('privacy');
    let shouldOpenTerms = fullHash.includes('terms');

    if (fullHash.includes('session=')) {
        const parts = fullHash.split('?');
        if (parts[1]) {
            const params = new URLSearchParams(parts[1]);
            sessionToken = params.get('session');
        }
    } else if (fullSearch.includes('session=')) {
        const params = new URLSearchParams(fullSearch);
        sessionToken = params.get('session');
    }

    // Sessions now live in an HttpOnly cookie: drop any legacy token from older versions
    try { localStorage.removeItem('sv_discord_session'); } catch (_) {}

    if (shouldOpenHub) {
        setTimeout(() => {
            showHubView(false);
            history.replaceState({ view: 'hub' }, '', '/#hub');
        }, 50);
    } else if (shouldOpenReviews) {
        // Stay strictly on reviews view!
        setTimeout(() => {
            showReviewsView(false);
            history.replaceState({ view: 'reviews' }, '', '/reviews');
        }, 50);
    } else if (shouldOpenPrivacy) {
        setTimeout(() => {
            showPrivacyView(false);
            history.replaceState({ view: 'privacy' }, '', '/privacy');
        }, 50);
    } else if (shouldOpenTerms) {
        setTimeout(() => {
            showTermsView(false);
            history.replaceState({ view: 'terms' }, '', '/terms');
        }, 50);
    } else if (fullHash === '#boosting' || fullHash === '#services') {
        // Links from the standalone pages (/recoil, /hardware): /#boosting and /#services
        const view = fullHash.slice(1);
        setTimeout(() => {
            if (view === 'boosting') showBoostingView(false);
            else showServicesView(false);
            history.replaceState({ view }, '', '/' + view);
        }, 50);
    } else if (fullHash.startsWith('#player/')) {
        const rawTag = fullHash.replace('#player/', '').trim();
        if (rawTag) {
            setTimeout(() => {
                if (playerTagInput) playerTagInput.value = rawTag;
                searchPlayer(rawTag);
            }, 50);
        }
    } else {
        // Real URLs: /player/TAG, /clan/TAG, /boosting, /services, /reviews, /refunds, /privacy, /terms
        const path = window.location.pathname.replace(/\/+$/, '');
        const playerMatch = path.match(/^\/player\/([0-9A-Za-z]+)$/);
        const clanMatch = path.match(/^\/clan\/([0-9A-Za-z]+)$/);
        const pageViews = {
            '/boosting': () => showBoostingView(false),
            '/services': () => showServicesView(false),
            '/reviews': () => showReviewsView(false),
            '/refunds': () => showRefundsView(false),
            '/privacy': () => showPrivacyView(false),
            '/terms': () => showTermsView(false)
        };
        setTimeout(() => {
            if (playerMatch) {
                if (playerTagInput) playerTagInput.value = playerMatch[1];
                searchPlayer(playerMatch[1]);
            } else if (clanMatch) {
                previousViewState = 'welcome';
                fetchClanPage(clanMatch[1]);
            } else if (pageViews[path]) {
                pageViews[path]();
                history.replaceState({ view: path.slice(1) }, '', path);
            }
        }, 50);
    }
})();

async function checkAuthSession() {
    let data = null;
    try {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
        if (res.ok) data = await res.json();
    } catch (_) {}
    const navHubBtn = document.getElementById('nav-hub-btn');
    const navHubText = document.getElementById('nav-hub-text');
    const navHubAvatar = document.getElementById('nav-hub-avatar');
    const mNavHubBtn = document.getElementById('m-nav-hub-btn');
    const mNavHubText = document.getElementById('m-nav-hub-text');
    const mNavHubAvatar = document.getElementById('m-nav-hub-avatar');

    if (!data || !data.authenticated) {
        setAdminLinksVisible(false);
        window.currentDiscordUser = null;
        window.currentClaimedProfiles = [];
        if (vouchAuthGuest) vouchAuthGuest.classList.remove('hidden');
        if (vouchAuthUser) vouchAuthUser.classList.add('hidden');
        if (navHubText) navHubText.textContent = 'Player Hub';
        if (navHubAvatar) { navHubAvatar.innerHTML = ''; navHubAvatar.classList.add('hidden'); }
        if (mNavHubText) mNavHubText.textContent = 'Player Hub';
        if (mNavHubAvatar) { mNavHubAvatar.innerHTML = ''; mNavHubAvatar.classList.add('hidden'); }
        renderHubView();
        return;
    }

    try {
        if (data.authenticated) {
            window.currentDiscordUser = data.user;
            setAdminLinksVisible(Boolean(data.isAdmin));
            window.currentClaimedProfiles = data.claimedProfiles || [];
        
            const fallbackAvatar = `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(data.user.id || '0') >> 22n) % 6n)}.png`;
            const userAvatarUrl = data.user.avatar || fallbackAvatar;
            const displayName = data.user.globalName || data.user.username;

            // Update Navbar Player Hub button with real Discord avatar
            if (navHubText) navHubText.textContent = `@${data.user.username}`;
            if (mNavHubText) mNavHubText.textContent = `@${data.user.username}`;
            if (navHubAvatar) {
                navHubAvatar.innerHTML = `<img src="${esc(safeUrl(userAvatarUrl))}" alt="${esc(displayName)}" class="nav-user-avatar-img">`;
                navHubAvatar.classList.remove('hidden');
            }
            if (mNavHubAvatar) {
                mNavHubAvatar.innerHTML = `<img src="${esc(safeUrl(userAvatarUrl))}" alt="${esc(displayName)}" class="m-nav-user-avatar-img">`;
                mNavHubAvatar.classList.remove('hidden');
            }

            if (vouchAuthGuest) vouchAuthGuest.classList.add('hidden');
            if (vouchAuthUser) vouchAuthUser.classList.remove('hidden');

            if (vouchUserName) vouchUserName.textContent = data.user.globalName || data.user.username;
            if (vouchUserAvatar && data.user.avatar) vouchUserAvatar.src = data.user.avatar;

            if (data.hasRole) {
                if (vouchRoleStatus) {
                    vouchRoleStatus.textContent = '✓ Verified Customer Role Confirmed';
                    vouchRoleStatus.className = 'vouch-status-tag verified';
                }
                if (vouchSubmitForm) vouchSubmitForm.classList.remove('hidden');
                if (vouchRoleDenied) vouchRoleDenied.classList.add('hidden');
            } else {
                if (vouchRoleStatus) {
                    vouchRoleStatus.textContent = '✕ Customer Role Missing';
                    vouchRoleStatus.className = 'vouch-status-tag denied';
                }
                if (vouchSubmitForm) vouchSubmitForm.classList.add('hidden');
                if (vouchRoleDenied) vouchRoleDenied.classList.remove('hidden');
            }

            renderHubView();
        } else {
            window.currentDiscordUser = null;
            window.currentClaimedProfiles = [];
            if (vouchAuthGuest) vouchAuthGuest.classList.remove('hidden');
            if (vouchAuthUser) vouchAuthUser.classList.add('hidden');
            if (navHubText) navHubText.textContent = '🎮 Player Hub';
            if (navHubAvatar) { navHubAvatar.innerHTML = ''; navHubAvatar.classList.add('hidden'); }
            renderHubView();
        }
    } catch (e) {
        if (vouchAuthGuest) vouchAuthGuest.classList.remove('hidden');
        if (vouchAuthUser) vouchAuthUser.classList.add('hidden');
    }
}

if (vouchLogoutBtn) {
    vouchLogoutBtn.addEventListener('click', () => {
        logoutDiscord();
    });
}

// Interactive Star Rating Picker Logic
const starRatingPicker = document.getElementById('star-rating-picker');
const vouchStarsInput = document.getElementById('vouch-stars');
const starRatingLabel = document.getElementById('star-rating-label');

if (starRatingPicker && vouchStarsInput) {
    const starBtns = starRatingPicker.querySelectorAll('.star-btn');
    
    function updateStarsDisplay(val) {
        starBtns.forEach(btn => {
            const btnRating = parseInt(btn.dataset.rating, 10);
            if (btnRating <= val) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
            btn.classList.remove('hovered');
        });
        if (starRatingLabel) {
            starRatingLabel.textContent = `${val}/5`;
        }
    }

    starBtns.forEach(btn => {
        const rating = parseInt(btn.dataset.rating, 10);

        // Click to set rating
        btn.addEventListener('click', () => {
            vouchStarsInput.value = rating;
            updateStarsDisplay(rating);
        });

        // Hover preview
        btn.addEventListener('mouseenter', () => {
            starBtns.forEach(b => {
                const bRating = parseInt(b.dataset.rating, 10);
                if (bRating <= rating) {
                    b.classList.add('hovered');
                } else {
                    b.classList.remove('hovered');
                }
            });
            if (starRatingLabel) {
                starRatingLabel.textContent = `${rating}/5`;
            }
        });
    });

    starRatingPicker.addEventListener('mouseleave', () => {
        const currentVal = parseInt(vouchStarsInput.value, 10) || 5;
        updateStarsDisplay(currentVal);
    });
}

// Fetch and render reviews from /api/reviews
async function loadLiveReviews() {
    if (!liveReviewsGrid) return;
    try {
        const res = await fetch('/api/reviews');
        if (!res.ok) throw new Error('Failed to load reviews');
        const reviews = await res.json();

        if (reviewsCountBadge) {
            reviewsCountBadge.textContent = reviews.length;
        }

        if (reviews.length === 0) {
            liveReviewsGrid.innerHTML = '<div class="list-placeholder">No reviews submitted yet. Be the first verified customer to leave one!</div>';
            return;
        }

        liveReviewsGrid.innerHTML = '';
        reviews.forEach(rev => {
            const tile = document.createElement('div');
            tile.className = 'review-tile';

            const starCount = Math.min(5, Math.max(1, rev.stars || 5));
            const starsStr = '★'.repeat(starCount) + '☆'.repeat(5 - starCount);

            const dateStr = rev.timestamp 
                ? new Date(rev.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                : 'Verified Order';

            const avatarHtml = rev.avatar && safeUrl(rev.avatar)
                ? `<img src="${esc(safeUrl(rev.avatar))}" alt="${esc(rev.author)}" class="review-avatar" style="object-fit:cover;">`
                : `<div class="review-avatar">${esc((rev.author || 'U').charAt(0).toUpperCase())}</div>`;

            tile.innerHTML = `
                <div class="review-tile-header">
                    <div class="review-user-info">
                        ${avatarHtml}
                        <div>
                            <div class="review-username">
                                ${esc(rev.author)} 
                                <span class="verified-check" title="Verified Customer via Discord Role">✓ Verified</span>
                            </div>
                            <div class="review-date">${dateStr}</div>
                        </div>
                    </div>
                    <div class="review-stars-sm">${starsStr}</div>
                </div>
                <div class="review-tag-badge">${esc(rev.category || 'Verified Service')}</div>
                ${rev.content ? `<p class="review-text">"${esc(rev.content)}"</p>` : ''}
            `;
            liveReviewsGrid.appendChild(tile);
        });
    } catch (e) {
        liveReviewsGrid.innerHTML = '<div class="list-placeholder">Unable to load community reviews at the moment.</div>';
    }
}

if (reviewsRefreshBtn) {
    reviewsRefreshBtn.addEventListener('click', () => {
        loadLiveReviews();
    });
}

// Review Form Submit Handler
if (vouchSubmitForm) {
    vouchSubmitForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!window.currentDiscordUser) return alert('Please log in with Discord first.');

        const category = document.getElementById('vouch-category').value;
        const stars = parseInt(document.getElementById('vouch-stars').value, 10);
        const text = document.getElementById('vouch-text').value.trim();


        vouchSubmitBtn.disabled = true;
        vouchSubmitBtn.textContent = 'Publishing...';
        vouchFormMsg.classList.add('hidden');

        try {
            const res = await fetch('/api/reviews', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ category, stars, content: text })
            });

            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Failed to submit review');
            }

            vouchFormMsg.className = 'vouch-msg success';
            vouchFormMsg.textContent = '✓ Thank you! Your verified review has been published.';
            vouchFormMsg.classList.remove('hidden');
            document.getElementById('vouch-text').value = '';

            // Reload live reviews immediately
            loadLiveReviews();
        } catch (err) {
            vouchFormMsg.className = 'vouch-msg error';
            vouchFormMsg.textContent = err.message;
            vouchFormMsg.classList.remove('hidden');
        } finally {
            vouchSubmitBtn.disabled = false;
            vouchSubmitBtn.textContent = 'PUBLISH REVIEW ↗';
        }
    });
}

// Initialize reviews and auth session on load
checkAuthSession();
loadLiveReviews();

// Refunds View Elements & Handlers
const refundsView = document.getElementById('refunds-view');
const refundsBackBtn = document.getElementById('refunds-back-btn');
const footerRefundsLink = document.getElementById('footer-refunds-link');
const mNavRefundsBtn = document.getElementById('m-nav-refunds-btn');

// Player Hub View Elements & Handlers
const hubView = document.getElementById('hub-view');
const hubBackBtn = document.getElementById('hub-back-btn');
const navHubBtn = document.getElementById('nav-hub-btn');
const mNavHubBtn = document.getElementById('m-nav-hub-btn');
const hubGuestBox = document.getElementById('hub-guest-box');
const hubLoggedBox = document.getElementById('hub-logged-box');
const hubUserAvatar = document.getElementById('hub-user-avatar');
const hubUserName = document.getElementById('hub-user-name');
const hubUserDiscordId = document.getElementById('hub-user-discord-id');
const hubLogoutBtn = document.getElementById('hub-logout-btn');
const hubClaimNewBtn = document.getElementById('hub-claim-new-btn');
const hubProfilesGrid = document.getElementById('hub-profiles-grid');
const hubSubsGrid = document.getElementById('hub-subs-grid');
const hubSubsRefresh = document.getElementById('hub-subs-refresh');

// ---- My Subscriptions (Matrix keys linked to the logged-in Discord ID) ----
let hubSubsLoadedFor = null;
const SUB_STATUS = {
    active:    { label: 'Active',          cls: 'sub-ok' },
    unused:    { label: 'Not activated',   cls: 'sub-idle' },
    expired:   { label: 'Expired',         cls: 'sub-ko' },
    suspended: { label: 'Suspended',       cls: 'sub-warn' },
    revoked:   { label: 'Revoked',         cls: 'sub-ko' },
    removed:   { label: 'Removed',         cls: 'sub-ko' },
    inactive:  { label: 'Inactive',        cls: 'sub-ko' },
};

function subDate(ms) {
    if (!ms) return '-';
    return new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

function maskKey(k) {
    const parts = String(k || '').split('-');
    return parts.length === 4 ? `${parts[0]}-••••-••••-${parts[3]}` : '••••';
}

async function loadHubSubscriptions(force = false) {
    const user = window.currentDiscordUser;
    if (!hubSubsGrid || !user) return;
    if (!force && hubSubsLoadedFor === user.id) return;
    hubSubsLoadedFor = user.id;
    hubSubsGrid.innerHTML = '<div class="list-placeholder">Loading your subscriptions...</div>';
    let data = null;
    try {
        const res = await fetch('/api/me/subscriptions', { credentials: 'same-origin', cache: 'no-store' });
        data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error) || 'Could not load your subscriptions.');
    } catch (e) {
        hubSubsLoadedFor = null;
        hubSubsGrid.innerHTML = `<div class="hub-subs-empty">${esc(e.message || 'Could not load your subscriptions.')}</div>`;
        return;
    }
    const subs = (data && data.subscriptions) || [];
    if (!subs.length) {
        hubSubsGrid.innerHTML = `<div class="hub-subs-empty">No subscriptions linked to this Discord account yet.<br>
            Bought a key? Open a ticket on Discord and ask staff to link it to your account.</div>`;
        return;
    }
    hubSubsGrid.innerHTML = subs.map(s => {
        const st = SUB_STATUS[s.status] || { label: s.status, cls: 'sub-idle' };
        const plan = s.days == null ? 'Lifetime' : `${s.days} days`;
        let expiry;
        if (s.status === 'unused') expiry = 'Starts when you activate the key';
        else if (s.expires == null) expiry = 'Never expires';
        else if (s.status === 'active') expiry = `Until ${subDate(s.expires)} · ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'} left`;
        else expiry = `Ended ${subDate(s.expires)}`;
        const pcs = s.pcs == null ? '' : `<div class="hub-sub-row"><span>Devices</span><b>${esc(String(s.pcs))}/${esc(String(s.maxPcs ?? '?'))}</b></div>`;
        return `<div class="hub-sub-card">
            <div class="hub-sub-top">
                <span class="hub-sub-name">${esc(s.productName)}</span>
                <span class="hub-sub-pill ${st.cls}">${esc(st.label)}</span>
            </div>
            <div class="hub-sub-row"><span>Plan</span><b>${esc(plan)}</b></div>
            <div class="hub-sub-row"><span>Expiry</span><b>${esc(expiry)}</b></div>
            ${pcs}
            <div class="hub-sub-key">
                <code data-key="${esc(s.key)}" data-shown="0">${esc(maskKey(s.key))}</code>
                <button type="button" class="hub-sub-btn" data-act="show">Show</button>
                <button type="button" class="hub-sub-btn" data-act="copy">Copy</button>
            </div>
        </div>`;
    }).join('');
}

if (hubSubsGrid) {
    hubSubsGrid.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.hub-sub-btn');
        if (!btn) return;
        const code = btn.parentElement.querySelector('code');
        const key = code.dataset.key;
        if (btn.dataset.act === 'show') {
            const shown = code.dataset.shown === '1';
            code.textContent = shown ? maskKey(key) : key;
            code.dataset.shown = shown ? '0' : '1';
            btn.textContent = shown ? 'Show' : 'Hide';
        } else {
            navigator.clipboard.writeText(key).then(() => {
                btn.textContent = 'Copied';
                setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
            });
        }
    });
}
if (hubSubsRefresh) hubSubsRefresh.addEventListener('click', () => loadHubSubscriptions(true));

function showHubView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (hubView) hubView.classList.remove('hidden');
    renderHubView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'hub' }, '/#hub');
    }
}

function hideHubView() {
    if (hubView) hubView.classList.add('hidden');
    returnToHome(true);
}

function renderHubView() {
    if (!hubView) return;
    const user = window.currentDiscordUser;

    if (!user) {
        if (hubGuestBox) hubGuestBox.classList.remove('hidden');
        if (hubLoggedBox) hubLoggedBox.classList.add('hidden');
        return;
    }

    if (hubGuestBox) hubGuestBox.classList.add('hidden');
    if (hubLoggedBox) hubLoggedBox.classList.remove('hidden');

    if (hubUserName) hubUserName.textContent = user.globalName || user.username;
    if (hubUserDiscordId) hubUserDiscordId.textContent = `Discord ID: ${user.id} (@${user.username})`;
    if (hubUserAvatar && user.avatar) hubUserAvatar.src = user.avatar;
    loadHubSubscriptions();

    // Filter strictly Clash Royale profiles (profiles with a valid player tag and no platform property)
    const claimedRaw = window.currentClaimedProfiles || [];
    const crClaimed = claimedRaw.filter(p => p && !p.platform && (p.tag || p.rawTag));

    if (hubProfilesGrid) {
        if (crClaimed.length === 0) {
            hubProfilesGrid.innerHTML = `
                <div style="grid-column: 1 / -1; background: rgba(0,0,0,0.3); border: 1px dashed rgba(255,255,255,0.15); border-radius: 14px; padding: 24px; text-align: center;">
                    <p style="color: #bdbdbd; font-size: 0.88rem; margin-bottom: 12px;">You haven't connected any Clash Royale account yet.</p>
                    <button type="button" id="hub-start-claim-btn" class="pill-btn" style="background:#ffffff; color:#050505; font-weight:800; padding:8px 18px;">
                        ⚡ Claim Your Player Profile Now
                    </button>
                </div>
            `;
            const startBtn = document.getElementById('hub-start-claim-btn');
            if (startBtn) startBtn.onclick = () => openVerifyModal();
        } else {
            hubProfilesGrid.innerHTML = '';
            crClaimed.forEach(profile => {
                const card = document.createElement('div');
                card.className = 'hub-profile-card';

                const cleanTag = (profile.tag || profile.rawTag || '').replace('#', '');
                card.innerHTML = `
                    <div class="hpc-top">
                        <div>
                            <h4 class="hpc-name">${esc(profile.playerName || 'Player')}</h4>
                            <span class="hpc-tag">#${esc(cleanTag)}</span>
                        </div>
                        <span class="player-verified-badge" style="font-size:0.65rem;">✓ OWNER</span>
                    </div>
                    <div style="font-size:0.75rem; color:#bdbdbd; display:flex; flex-direction:column; gap:4px;">
                        ${profile.discordUsername ? `<span>Discord: <strong style="color:#ececec;">@${esc(profile.discordUsername)}</strong></span>` : ''}
                        ${profile.bio ? `<span>Bio: <em style="color:#ececec;">"${esc(profile.bio.slice(0, 36))}..."</em></span>` : ''}
                    </div>
                    <div class="hpc-actions" style="margin-top:8px;">
                        <button type="button" class="pill-btn hub-view-profile-btn" data-tag="${esc(cleanTag)}" style="flex:1;">
                            View Page ↗
                        </button>
                        <button type="button" class="pill-btn hub-edit-profile-btn" data-tag="${esc(cleanTag)}" style="background:rgba(255,255,255,0.08); border-color:rgba(255,255,255,0.2); color:#fff;">
                            Edit Socials ✏️
                        </button>
                    </div>
                `;
                hubProfilesGrid.appendChild(card);
            });

            // Bind buttons
            hubProfilesGrid.querySelectorAll('.hub-view-profile-btn').forEach(b => {
                b.onclick = () => {
                    const tag = b.dataset.tag;
                    searchPlayer(tag, false);
                };
            });

            hubProfilesGrid.querySelectorAll('.hub-edit-profile-btn').forEach(b => {
                b.onclick = () => {
                    const tag = b.dataset.tag;
                    const match = crClaimed.find(p => (p.tag || p.rawTag || '').replace('#', '') === tag);
                    if (match) window.currentVerifiedInfo = match;
                    openEditProfileModal(`#${tag}`);
                };
            });
        }
    }

}

if (hubBackBtn) hubBackBtn.addEventListener('click', hideHubView);
if (navHubBtn) navHubBtn.addEventListener('click', () => showHubView(true));
if (mNavHubBtn) {
    mNavHubBtn.addEventListener('click', () => {
        closeMobileDrawer();
        showHubView(true);
    });
}
if (hubClaimNewBtn) hubClaimNewBtn.addEventListener('click', () => openVerifyModal());
if (hubLogoutBtn) {
    hubLogoutBtn.addEventListener('click', () => {
        logoutDiscord();
    });
}

function showRefundsView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'refunds' }, '/refunds');
    }
}

function hideRefundsView() {
    if (refundsView) refundsView.classList.add('hidden');
    if (previousViewState === 'results' && resultsContainer && !resultsContainer.innerHTML.includes('hidden')) {
        resultsContainer.classList.remove('hidden');
        history.pushState({ view: 'results' }, '', window.location.pathname);
    } else {
        returnToHome(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

if (refundsBackBtn) {
    refundsBackBtn.addEventListener('click', () => {
        hideRefundsView();
    });
}

if (footerRefundsLink) {
    footerRefundsLink.addEventListener('click', (e) => {
        e.preventDefault();
        showRefundsView();
    });
}

if (navBoostingBtn) {
    navBoostingBtn.addEventListener('click', () => {
        showBoostingView();
    });
}

const heroGoBoostingBtn = document.getElementById('hero-go-boosting-btn');
if (heroGoBoostingBtn) {
    heroGoBoostingBtn.addEventListener('click', () => {
        showBoostingView();
    });
}

if (boostingBackBtn) {
    boostingBackBtn.addEventListener('click', () => {
        hideBoostingView();
    });
}

if (navServicesBtn) {
    navServicesBtn.addEventListener('click', () => {
        showServicesView();
    });
}

// Mobile Hamburger Drawer Logic
const navBurgerBtn = document.getElementById('nav-burger-btn');
const mobileNavDrawer = document.getElementById('mobile-nav-drawer');
// The nav bar uses backdrop-filter, which would trap this fixed overlay inside it:
// move the menu to <body> so it always covers the whole screen.
if (mobileNavDrawer && mobileNavDrawer.parentElement !== document.body) document.body.appendChild(mobileNavDrawer);
const mDrawerClose = document.getElementById('m-drawer-close');
const mNavServicesBtn = document.getElementById('m-nav-services-btn');
const mNavBoostingBtn = document.getElementById('m-nav-boosting-btn');

// Lock the page under the menu. overflow:hidden alone is ignored by iOS Safari,
// so the body is pinned in place and restored to the same scroll position.
let drawerScrollY = 0;
function lockPageScroll() {
    drawerScrollY = window.scrollY || window.pageYOffset || 0;
    document.documentElement.classList.add('scroll-locked');
    document.body.style.position = 'fixed';
    document.body.style.top = `-${drawerScrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
}
function unlockPageScroll() {
    if (!document.documentElement.classList.contains('scroll-locked')) return;
    document.documentElement.classList.remove('scroll-locked');
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    window.scrollTo(0, drawerScrollY);
}

function openMobileDrawer() {
    if (mobileNavDrawer) mobileNavDrawer.classList.remove('hidden');
    if (navBurgerBtn) navBurgerBtn.setAttribute('aria-expanded', 'true');
    lockPageScroll();
}

function closeMobileDrawer() {
    if (mobileNavDrawer) mobileNavDrawer.classList.add('hidden');
    if (navBurgerBtn) navBurgerBtn.setAttribute('aria-expanded', 'false');
    unlockPageScroll();
}

// Touches on the dark backdrop must not move the page behind
if (mobileNavDrawer) {
    mobileNavDrawer.addEventListener('touchmove', (e) => {
        const inner = e.target.closest('.m-drawer-inner');
        if (!inner || inner.scrollHeight <= inner.clientHeight) e.preventDefault();
    }, { passive: false });
}

if (navBurgerBtn) {
    navBurgerBtn.addEventListener('click', openMobileDrawer);
}

if (mDrawerClose) {
    mDrawerClose.addEventListener('click', closeMobileDrawer);
}

if (mobileNavDrawer) {
    mobileNavDrawer.addEventListener('click', (e) => {
        if (e.target === mobileNavDrawer) {
            closeMobileDrawer();
        }
    });
}

if (mNavServicesBtn) {
    mNavServicesBtn.addEventListener('click', () => {
        closeMobileDrawer();
        showServicesView();
    });
}

if (mNavBoostingBtn) {
    mNavBoostingBtn.addEventListener('click', () => {
        closeMobileDrawer();
        showBoostingView();
    });
}

if (mNavReviewsBtn) {
    mNavReviewsBtn.addEventListener('click', () => {
        closeMobileDrawer();
        showReviewsView();
    });
}

if (mNavRefundsBtn) {
    mNavRefundsBtn.addEventListener('click', () => {
        closeMobileDrawer();
        showRefundsView();
    });
}

if (servicesBackBtn) {
    servicesBackBtn.addEventListener('click', () => {
        hideServicesView();
    });
}

const resultsBackBtn = document.getElementById('results-back-btn');

// Go back to Homepage helper
function returnToHome(pushState = true) {
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (hubView) hubView.classList.add('hidden');
    if (welcomeState) welcomeState.classList.remove('hidden');
    previousViewState = 'welcome';
    if (playerTagInput) playerTagInput.value = '';
    if (clearBtn) clearBtn.classList.add('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'welcome' }, '/');
    }
}

// Return home when clicking brand logo
brandHome.addEventListener('click', () => {
    returnToHome(true);
});

// Profile Results Back Button
if (resultsBackBtn) {
    resultsBackBtn.addEventListener('click', () => {
        returnToHome(true);
    });
}

// Clan Back Button
if (clanBackBtn) {
    clanBackBtn.addEventListener('click', () => {
        clanView.classList.add('hidden');
        if (previousViewState === 'results' && resultsContainer) {
            resultsContainer.classList.remove('hidden');
            history.pushState({ view: 'results' }, '', window.location.pathname);
        } else {
            returnToHome(true);
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
}

// Mobile Swipe-back / Browser History Navigation
window.addEventListener('popstate', (event) => {
    const state = event.state;
    if (!state || state.view === 'welcome') {
        if (resultsContainer) resultsContainer.classList.add('hidden');
        if (clanView) clanView.classList.add('hidden');
        if (boostingView) boostingView.classList.add('hidden');
        if (servicesView) servicesView.classList.add('hidden');
        if (reviewsView) reviewsView.classList.add('hidden');
        if (refundsView) refundsView.classList.add('hidden');
        if (hubView) hubView.classList.add('hidden');
        if (welcomeState) welcomeState.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (state.view === 'results' && resultsContainer) {
        if (welcomeState) welcomeState.classList.add('hidden');
        if (clanView) clanView.classList.add('hidden');
        if (boostingView) boostingView.classList.add('hidden');
        if (servicesView) servicesView.classList.add('hidden');
        if (reviewsView) reviewsView.classList.add('hidden');
        if (refundsView) refundsView.classList.add('hidden');
        if (hubView) hubView.classList.add('hidden');
        resultsContainer.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (state.view === 'clan' && clanView) {
        if (welcomeState) welcomeState.classList.add('hidden');
        if (resultsContainer) resultsContainer.classList.add('hidden');
        if (boostingView) boostingView.classList.add('hidden');
        if (servicesView) servicesView.classList.add('hidden');
        if (reviewsView) reviewsView.classList.add('hidden');
        if (refundsView) refundsView.classList.add('hidden');
        if (hubView) hubView.classList.add('hidden');
        clanView.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (state.view === 'boosting' && boostingView) {
        showBoostingView(false);
    } else if (state.view === 'services' && servicesView) {
        showServicesView(false);
    } else if (state.view === 'reviews' && reviewsView) {
        showReviewsView(false);
    } else if (state.view === 'refunds' && refundsView) {
        showRefundsView(false);
    } else if (state.view === 'hub' && hubView) {
        showHubView(false);
    }
});

// Search Input events
playerTagInput.addEventListener('input', () => {
    if (playerTagInput.value.trim().length > 0) {
        clearBtn.classList.remove('hidden');
    } else {
        clearBtn.classList.add('hidden');
    }
});

clearBtn.addEventListener('click', () => {
    playerTagInput.value = '';
    clearBtn.classList.add('hidden');
    playerTagInput.focus();
});

searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const tag = playerTagInput.value.trim();
    if (!tag) return;
    // A name instead of a tag: search SiegeVille's name archive
    if (window.svLooksLikeTag && !window.svLooksLikeTag(tag) && window.svFindPlayer) return window.svFindPlayer(tag, playerTagInput);
    searchPlayer(tag);
});

if (headerSearchForm) {
    headerSearchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const tag = headerPlayerTag.value.trim();
        if (!tag) return;
        if (window.svLooksLikeTag && !window.svLooksLikeTag(tag) && window.svFindPlayer) return window.svFindPlayer(tag, headerPlayerTag);
        searchPlayer(tag);
    });
}

// Copy Tag Button
copyTagBtn.addEventListener('click', () => {
    const tag = document.getElementById('player-tag-display').textContent;
    navigator.clipboard.writeText(tag).then(() => {
        copyTagBtn.textContent = 'Copied ✓';
        setTimeout(() => copyTagBtn.textContent = 'Copy Tag', 1500);
    });
});

// Share Profile Button (Native Web Share on Mobile, Clipboard link on Desktop)
const shareProfileBtn = document.getElementById('share-profile-btn');
if (shareProfileBtn) {
    shareProfileBtn.addEventListener('click', async () => {
        const rawTag = (document.getElementById('player-tag-display')?.textContent || '').replace('#', '').trim();
        const playerName = document.getElementById('player-name')?.textContent || 'Player';
        const profileUrl = `${window.location.origin}/#player/${rawTag}`;

        if (navigator.share) {
            try {
                await navigator.share({
                    title: `${playerName} • SiegeVille Clash Royale Profile`,
                    text: `Check out ${playerName}'s Clash Royale stats on SiegeVille!`,
                    url: profileUrl
                });
                return;
            } catch (err) {
                // Se l'utente annulla la condivisione, fallback alla copia
                if (err.name === 'AbortError') return;
            }
        }

        // Fallback: Copia link negli appunti
        try {
            await navigator.clipboard.writeText(profileUrl);
            shareProfileBtn.classList.add('sv-done');
            setTimeout(() => {
                shareProfileBtn.classList.remove('sv-done');
            }, 1800);
        } catch (_) {
            prompt('Copy profile link:', profileUrl);
        }
    });
}

// Clan click on player profile
clanCard.addEventListener('click', () => {
    if (currentClanTag) {
        previousViewState = 'results';
        fetchClanPage(currentClanTag);
    }
});

// Global cache for home overview decks
let homeOverviewData = null;
let currentDecksView = 'leaderboard'; // 'leaderboard' | 'meta'

function renderDecksView() {
    if (!metaDecksContainer || !homeOverviewData) return;

    const decksSectionTitle = document.getElementById('decks-section-title');
    const decksSectionSub = document.getElementById('decks-section-sub');
    const tabLeaderboard = document.getElementById('tab-leaderboard-decks');
    const tabMeta = document.getElementById('tab-meta-decks');

    const isLeaderboard = currentDecksView === 'leaderboard';
    const decks = isLeaderboard 
        ? (homeOverviewData.leaderboardDecks || homeOverviewData.topDecks || [])
        : (homeOverviewData.metaDecks || homeOverviewData.topDecks || []);

    if (decksSectionTitle) {
        decksSectionTitle.textContent = isLeaderboard ? 'Decks of the top players' : 'Meta decks';
    }
    if (decksSectionSub) {
        decksSectionSub.textContent = isLeaderboard 
            ? 'What the Path of Legends leaders are playing right now'
            : 'Highest win rate archetypes this season';
    }

    if (tabLeaderboard && tabMeta) {
        tabLeaderboard.classList.toggle('active', isLeaderboard);
        tabMeta.classList.toggle('active', !isLeaderboard);
    }

    metaDecksContainer.innerHTML = '';

    if (decks.length === 0) {
        metaDecksContainer.innerHTML = '<div class="list-placeholder">No decks available.</div>';
        return;
    }

    decks.forEach((deck, idx) => {
        const deckCard = document.createElement('div');
        deckCard.className = 'leaderboard-deck-card';

        const cardsHtml = deck.cards.map(c => `
            <div class="deck-card-slot" title="${c.name} (${c.elixir} Elixir)">
                <span class="card-elixir-pill">${c.elixir}</span>
                <img src="${c.icon}" alt="${c.name}" width="54" height="65" loading="lazy">
                <span class="card-slot-name">${c.name}</span>
            </div>
        `).join('');

        const rankPill = isLeaderboard 
            ? `<span class="deck-rank-badge">#${deck.playerRank || idx + 1}</span>`
            : `<span class="deck-rank-badge">#${idx + 1}</span>`;

        const titleText = isLeaderboard && deck.playerName
            ? `${deck.playerName}`
            : deck.name;

        const subText = isLeaderboard && deck.playerClan
            ? `${deck.playerClan} • ${deck.archetype}`
            : deck.archetype;

        const metricTag = isLeaderboard
            ? (deck.lastPlayed ? `<span class="deck-winrate-tag">${deck.lastPlayed}</span>` : '')
            : (deck.winRate ? `<span class="deck-winrate-tag">${deck.winRate} win rate</span>` : '');

        deckCard.innerHTML = `
            <div class="deck-top-meta">
                <div class="deck-identity">
                    ${rankPill}
                    <div>
                        <h4 class="deck-title">${titleText}</h4>
                        <span class="deck-sub-type">${subText}</span>
                    </div>
                </div>
                <div class="deck-metrics">
                    ${metricTag}
                    <span class="deck-elixir-tag">${deck.avgElixir} elixir</span>
                </div>
            </div>
            <div class="deck-card-strip">
                ${cardsHtml}
            </div>
            <div class="deck-card-actions">
                <a href="${deck.deckLink || '#'}" target="_blank" rel="noopener noreferrer" class="deck-action-btn">
                    Copy to game
                </a>
            </div>
        `;
        metaDecksContainer.appendChild(deckCard);
    });
}

// Fetch Home Overview data on startup
async function loadHomeOverview() {
    try {
        const response = await fetch('/api/home-overview');
        const data = await response.json();
        homeOverviewData = data;

        // Wire tabs
        const tabLeaderboard = document.getElementById('tab-leaderboard-decks');
        const tabMeta = document.getElementById('tab-meta-decks');
        if (tabLeaderboard && !tabLeaderboard.dataset.listener) {
            tabLeaderboard.dataset.listener = 'true';
            tabLeaderboard.addEventListener('click', () => {
                currentDecksView = 'leaderboard';
                renderDecksView();
            });
        }
        if (tabMeta && !tabMeta.dataset.listener) {
            tabMeta.dataset.listener = 'true';
            tabMeta.addEventListener('click', () => {
                currentDecksView = 'meta';
                renderDecksView();
            });
        }

        // Render decks dual view
        renderDecksView();

        // Render Top Players (Top 6 initial + toggle up to Top 100)
        if (data.topPlayers && data.topPlayers.length > 0) {
            hubTopPlayers.innerHTML = '';
            data.topPlayers.forEach((p, idx) => {
                const row = document.createElement('div');
                row.className = `hub-row-item ${idx >= 6 ? 'hub-player-hidden' : ''}`;
                row.innerHTML = `
                    <div class="hub-item-left">
                        <span class="hub-rank-badge top-${idx + 1}">${p.rank || idx + 1}</span>
                        <div class="hub-item-meta">
                            <span class="hub-item-name">${esc(p.name)}</span>
                            <span class="hub-item-sub">${esc(p.clan ? p.clan.name : 'No Clan')}</span>
                        </div>
                    </div>
                    <span class="hub-trophy-val">${(p.trophies || p.eloRating || 0).toLocaleString()}</span>
                `;
                row.addEventListener('click', () => {
                    playerTagInput.value = p.tag;
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    searchPlayer(p.tag);
                });
                hubTopPlayers.appendChild(row);
            });

            if (data.topPlayers.length > 6) {
                const moreWrap = document.createElement('div');
                moreWrap.className = 'hub-more-wrap';
                moreWrap.innerHTML = `
                    <button type="button" class="btn-more-players" id="toggle-top-players-btn">
                        Show top ${data.topPlayers.length}
                    </button>
                `;

                moreWrap.querySelector('#toggle-top-players-btn').addEventListener('click', function() {
                    const isExpanded = this.getAttribute('data-expanded') === 'true';
                    const allHiddenRows = hubTopPlayers.querySelectorAll('.hub-row-item');
                    if (isExpanded) {
                        allHiddenRows.forEach((r, idx) => {
                            if (idx >= 6) r.classList.add('hub-player-hidden');
                        });
                        this.setAttribute('data-expanded', 'false');
                        this.textContent = `Show top ${data.topPlayers.length}`;
                    } else {
                        allHiddenRows.forEach(r => r.classList.remove('hub-player-hidden'));
                        this.setAttribute('data-expanded', 'true');
                        this.textContent = 'Show top 6';
                    }
                });

                hubTopPlayers.appendChild(moreWrap);
            }
        } else {
            hubTopPlayers.innerHTML = '<div class="list-placeholder">Querying top global ladder rankings...</div>';
        }

        // Render Top Clans
        if (data.topClans && data.topClans.length > 0) {
            hubTopClans.innerHTML = '';
            data.topClans.forEach((c, idx) => {
                const row = document.createElement('div');
                row.className = 'hub-row-item';
                row.innerHTML = `
                    <div class="hub-item-left">
                        <span class="hub-rank-badge top-${idx + 1}">${c.rank || idx + 1}</span>
                        <div class="hub-item-meta">
                            <span class="hub-item-name">${esc(c.name)}</span>
                            <span class="hub-item-sub">${c.members || 50}/50 Members</span>
                        </div>
                    </div>
                    <span class="hub-trophy-val">${(c.clanScore || 0).toLocaleString()}</span>
                `;
                row.addEventListener('click', () => {
                    previousViewState = 'welcome';
                    fetchClanPage(c.tag);
                });
                hubTopClans.appendChild(row);
            });
        } else {
            hubTopClans.innerHTML = '<div class="list-placeholder">Supercell Clan rankings active.</div>';
        }
    } catch (err) {
        console.error('Home overview failed to load:', err);
    }
}

async function searchPlayer(tag, forceFresh = false) {
    showError(null);
    welcomeState.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');

    const cleanTag = tag.replace('#', '').trim().toUpperCase();

    // 1. Check client session storage for instant 0ms rendering (unless forceFresh is requested)
    if (!forceFresh) {
        try {
            const cachedRaw = sessionStorage.getItem(`sv_p_${cleanTag}`);
            if (cachedRaw) {
                const cachedItem = JSON.parse(cachedRaw);
                // Cache valida per 3 minuti
                if (Date.now() - cachedItem.timestamp < 180000) {
                    renderPlayer(cachedItem.data.player, cachedItem.data.upcomingChests, cachedItem.data.battleLog, cachedItem.data.verifiedInfo);
                    previousViewState = 'results';
                    setRoute({ view: 'results', tag: cleanTag }, `/player/${cleanTag}`);
                    return;
                }
            }
        } catch (_) {}
    }

    resultsContainer.classList.add('hidden');
    const searchActiveTag = document.getElementById('search-active-tag');
    if (searchActiveTag) {
        searchActiveTag.textContent = `PLAYER #${cleanTag}`;
    }
    loader.classList.remove('hidden');

    try {
        const response = await fetch(`/api/player/${cleanTag}`);
        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Player not found.');
        }

        // Salva in cache client
        try {
            sessionStorage.setItem(`sv_p_${cleanTag}`, JSON.stringify({
                timestamp: Date.now(),
                data: data
            }));
        } catch (_) {}

        renderPlayer(data.player, data.upcomingChests, data.battleLog, data.verifiedInfo);
        previousViewState = 'results';
        setRoute({ view: 'results', tag: cleanTag }, `/player/${cleanTag}`);
    } catch (err) {
        showError(err.message);
        welcomeState.classList.remove('hidden');
    } finally {
        loader.classList.add('hidden');
    }
}

function renderPlayer(player, chests, battles, verifiedInfo = null) {
    // Identity
    document.getElementById('player-name').textContent = player.name;
    document.getElementById('player-tag-display').textContent = player.tag;
    const playerLevelText = document.getElementById('player-level-text');
    if (playerLevelText) playerLevelText.textContent = player.expLevel || 1;
    document.getElementById('arena-name').textContent = player.arena ? player.arena.name : 'Arena';

    // Account Verification & Owner Contact Bar
    const verifiedBadge = document.getElementById('player-verified-badge');
    const claimProfileBtn = document.getElementById('claim-profile-btn');
    const ownerContactBar = document.getElementById('player-owner-contact-bar');
    const pocDiscordItem = document.getElementById('poc-discord-item');
    const pocDiscordName = document.getElementById('poc-discord-name');
    const pocBioItem = document.getElementById('poc-bio-item');
    const pocBioText = document.getElementById('poc-bio-text');

    if (verifiedInfo) {
        if (verifiedBadge) {
            verifiedBadge.classList.remove('hidden');
            verifiedBadge.onclick = null;
        }
        if (claimProfileBtn) claimProfileBtn.classList.add('hidden');
        if (ownerContactBar) ownerContactBar.classList.remove('hidden');

        const cleanDiscord = (verifiedInfo.discordUsername || '').replace(/^@/, '').trim();
        const pocDiscordLink = document.getElementById('poc-discord-link');
        const pocCopyDiscordBtn = document.getElementById('poc-copy-discord-btn');

        if (cleanDiscord) {
            if (pocDiscordLink) {
                pocDiscordLink.classList.remove('hidden');
                if (verifiedInfo.discordId) {
                    pocDiscordLink.href = `https://discord.com/users/${verifiedInfo.discordId}`;
                } else {
                    pocDiscordLink.href = `https://discord.com/channels/@me`;
                }
            }
            if (pocDiscordName) pocDiscordName.textContent = `@${cleanDiscord}`;
            if (pocCopyDiscordBtn) pocCopyDiscordBtn.classList.remove('hidden');
        } else {
            if (pocDiscordLink) pocDiscordLink.classList.add('hidden');
            if (pocCopyDiscordBtn) pocCopyDiscordBtn.classList.add('hidden');
        }

        // Social Links Rendering
        const pocWebsiteLink = document.getElementById('poc-website-link');
        const pocWebsiteVal = document.getElementById('poc-website-val');
        if (verifiedInfo.website) {
            if (pocWebsiteLink) {
                let siteUrl = verifiedInfo.website;
                if (!siteUrl.startsWith('http://') && !siteUrl.startsWith('https://')) siteUrl = 'https://' + siteUrl;
                pocWebsiteLink.href = siteUrl;
                pocWebsiteLink.classList.remove('hidden');
            }
            if (pocWebsiteVal) {
                pocWebsiteVal.textContent = verifiedInfo.website.replace(/^https?:\/\//, '').replace(/\/$/, '');
            }
        } else if (pocWebsiteLink) {
            pocWebsiteLink.classList.add('hidden');
        }

        const pocTwitterLink = document.getElementById('poc-twitter-link');
        const pocTwitterVal = document.getElementById('poc-twitter-val');
        if (verifiedInfo.twitter) {
            const cleanTw = verifiedInfo.twitter.replace(/^@/, '').trim();
            if (pocTwitterLink) {
                pocTwitterLink.href = `https://x.com/${cleanTw}`;
                pocTwitterLink.classList.remove('hidden');
            }
            if (pocTwitterVal) pocTwitterVal.textContent = `@${cleanTw}`;
        } else if (pocTwitterLink) {
            pocTwitterLink.classList.add('hidden');
        }

        const pocTwitchLink = document.getElementById('poc-twitch-link');
        const pocTwitchVal = document.getElementById('poc-twitch-val');
        if (verifiedInfo.twitch) {
            const cleanTwitch = verifiedInfo.twitch.replace(/^@/, '').trim();
            if (pocTwitchLink) {
                pocTwitchLink.href = `https://twitch.tv/${cleanTwitch}`;
                pocTwitchLink.classList.remove('hidden');
            }
            if (pocTwitchVal) pocTwitchVal.textContent = cleanTwitch;
        } else if (pocTwitchLink) {
            pocTwitchLink.classList.add('hidden');
        }

        const pocYoutubeLink = document.getElementById('poc-youtube-link');
        const pocYoutubeVal = document.getElementById('poc-youtube-val');
        if (verifiedInfo.youtube) {
            let ytUrl = verifiedInfo.youtube.trim();
            if (!ytUrl.startsWith('http')) {
                ytUrl = ytUrl.startsWith('@') ? `https://youtube.com/${ytUrl}` : `https://youtube.com/@${ytUrl}`;
            }
            if (pocYoutubeLink) {
                pocYoutubeLink.href = ytUrl;
                pocYoutubeLink.classList.remove('hidden');
            }
            if (pocYoutubeVal) pocYoutubeVal.textContent = 'YouTube';
        } else if (pocYoutubeLink) {
            pocYoutubeLink.classList.add('hidden');
        }

        const pocTiktokLink = document.getElementById('poc-tiktok-link');
        const pocTiktokVal = document.getElementById('poc-tiktok-val');
        const cleanTt = String(verifiedInfo.tiktok || '').replace(/^@+/, '').replace(/[^A-Za-z0-9._]/g, '');
        const ttUrl = verifiedInfo.tiktokUrl && /^https:\/\/([a-z0-9-]+\.)*tiktok\.com\//i.test(verifiedInfo.tiktokUrl) ? verifiedInfo.tiktokUrl : '';
        if (cleanTt || ttUrl) {
            if (pocTiktokLink) {
                // Same format as the TikTok link in the site header, which opens fine in the app
                pocTiktokLink.href = ttUrl || `https://www.tiktok.com/@${cleanTt}`;
                pocTiktokLink.classList.remove('hidden');
            }
            if (pocTiktokVal) pocTiktokVal.textContent = cleanTt ? `@${cleanTt}` : 'TikTok';
        } else if (pocTiktokLink) {
            pocTiktokLink.classList.add('hidden');
        }

        // Instagram Link
        const pocInstagramLink = document.getElementById('poc-instagram-link');
        const pocInstagramVal = document.getElementById('poc-instagram-val');
        if (verifiedInfo.instagram) {
            const cleanIg = verifiedInfo.instagram.replace(/^@/, '').trim();
            if (pocInstagramLink) {
                pocInstagramLink.href = `https://www.instagram.com/${encodeURIComponent(cleanIg)}/`;
                pocInstagramLink.classList.remove('hidden');
            }
            if (pocInstagramVal) pocInstagramVal.textContent = `@${cleanIg}`;
        } else if (pocInstagramLink) {
            pocInstagramLink.classList.add('hidden');
        }

        // Apply Privacy Visibility Switches
        const showDiscord = verifiedInfo.showDiscord !== false;
        const showSocials = verifiedInfo.showSocials !== false;
        const showBio = verifiedInfo.showBio !== false;

        if (!showDiscord) {
            if (pocDiscordLink) pocDiscordLink.classList.add('hidden');
            if (pocCopyDiscordBtn) pocCopyDiscordBtn.classList.add('hidden');
        }

        if (!showSocials) {
            if (pocWebsiteLink) pocWebsiteLink.classList.add('hidden');
            if (pocTwitterLink) pocTwitterLink.classList.add('hidden');
            if (pocTiktokLink) pocTiktokLink.classList.add('hidden');
            if (pocInstagramLink) pocInstagramLink.classList.add('hidden');
            if (pocYoutubeLink) pocYoutubeLink.classList.add('hidden');
            if (pocTwitchLink) pocTwitchLink.classList.add('hidden');
        }

        if (verifiedInfo.bio && showBio) {
            if (pocBioItem) pocBioItem.classList.remove('hidden');
            if (pocBioText) pocBioText.textContent = verifiedInfo.bio;
        } else {
            if (pocBioItem) pocBioItem.classList.add('hidden');
        }

        // Optional Custom Profile Picture (Replaces level number)
        const playerLevelBox = document.getElementById('player-level');
        const customAvatarImg = document.getElementById('player-custom-avatar-img');
        const levelTextEl = document.getElementById('player-level-text');
        if (customAvatarImg) {
            if (verifiedInfo.customAvatar && verifiedInfo.customAvatar.trim()) {
                customAvatarImg.src = verifiedInfo.customAvatar.trim();
                customAvatarImg.classList.remove('hidden');
                if (levelTextEl) levelTextEl.classList.add('hidden');
                if (playerLevelBox) playerLevelBox.classList.remove('is-default');
            } else {
                customAvatarImg.classList.add('hidden');
                if (levelTextEl) levelTextEl.classList.remove('hidden');
                if (playerLevelBox) playerLevelBox.classList.add('is-default');
            }
        }

        // Cache last verified info on window for quick modal prefill
        window.currentVerifiedInfo = verifiedInfo;

        // Security: Show Edit Settings button ONLY if user is logged into Discord as the verified owner
        const pocEditBtnEl = document.getElementById('poc-edit-btn');
        if (pocEditBtnEl) {
            const currentDiscord = window.currentDiscordUser;
            let isCurrentOwner = false;
            if (currentDiscord) {
                const curId = String(currentDiscord.id);
                const curU = (currentDiscord.username || '').toLowerCase();
                const ownerId = verifiedInfo.discordId ? String(verifiedInfo.discordId) : null;
                const ownerU = (verifiedInfo.discordUsername || '').toLowerCase().replace(/^@/, '');
                if ((ownerId && ownerId === curId) || (ownerU && ownerU === curU)) {
                    isCurrentOwner = true;
                }
            }
            if (isCurrentOwner) {
                pocEditBtnEl.classList.remove('hidden');
            } else {
                pocEditBtnEl.classList.add('hidden');
            }
        }
    } else {
        if (verifiedBadge) verifiedBadge.classList.add('hidden');
        if (claimProfileBtn) claimProfileBtn.classList.remove('hidden');
        if (ownerContactBar) ownerContactBar.classList.add('hidden');

        const playerLevelBox = document.getElementById('player-level');
        const customAvatarImg = document.getElementById('player-custom-avatar-img');
        const levelTextEl = document.getElementById('player-level-text');
        if (customAvatarImg) customAvatarImg.classList.add('hidden');
        if (levelTextEl) levelTextEl.classList.remove('hidden');
        if (playerLevelBox) playerLevelBox.classList.add('is-default');
    }

    // Clan Handling
    const clanName = document.getElementById('clan-name');
    const clanRole = document.getElementById('clan-role');
    const clanArrow = document.getElementById('clan-arrow');

    if (player.clan) {
        currentClanTag = player.clan.tag;
        clanName.textContent = player.clan.name;
        clanRole.textContent = formatRole(player.role);
        clanCard.style.cursor = 'pointer';
        clanArrow.style.display = 'block';
    } else {
        currentClanTag = null;
        clanName.textContent = 'No Clan';
        clanRole.textContent = 'Solo Player';
        clanCard.style.cursor = 'default';
        clanArrow.style.display = 'none';
    }

    // Numbers & Metrics
    document.getElementById('current-trophies').textContent = (player.trophies || 0).toLocaleString();
    document.getElementById('best-trophies').textContent = (player.bestTrophies || 0).toLocaleString();
    document.getElementById('wins').textContent = (player.wins || 0).toLocaleString();
    document.getElementById('three-crowns').textContent = (player.threeCrownWins || 0).toLocaleString();
    document.getElementById('losses').textContent = (player.losses || 0).toLocaleString();
    document.getElementById('total-battles').textContent = (player.battleCount || 0).toLocaleString();

    // Win Rate Calculation
    const totalBattles = (player.wins || 0) + (player.losses || 0);
    if (totalBattles > 0) {
        const winRate = (((player.wins || 0) / totalBattles) * 100).toFixed(1);
        document.getElementById('win-rate-text').textContent = `${winRate}% Winrate`;
    } else {
        document.getElementById('win-rate-text').textContent = '-';
    }

    // Active Deck
    const deckContainer = document.getElementById('deck-cards');
    deckContainer.innerHTML = '';
    let totalElixir = 0;

    if (player.currentDeck && player.currentDeck.length > 0) {
        player.currentDeck.forEach(card => {
            totalElixir += card.elixirCost || 0;
            const cardEl = document.createElement('div');
            cardEl.className = 'deck-slot';

            const imgUrl = card.iconUrls ? (card.iconUrls.medium || card.iconUrls.evolutionMedium) : '';
            // Supercell API normalized level formula: with Level 16 (Elite), max card level in-game is 16
            const displayLevel = card.level + (16 - card.maxLevel);

            cardEl.innerHTML = `
                ${card.elixirCost ? `<div class="deck-drop">${card.elixirCost}</div>` : ''}
                <img class="deck-img" src="${esc(imgUrl)}" alt="${esc(card.name)}" loading="lazy" onerror="this.onerror=null;this.src=CARD_FALLBACK_IMG">
                <div class="deck-meta">
                    <div class="deck-name" title="${esc(card.name)}">${esc(card.name)}</div>
                    <div class="deck-lvl">Lv. ${displayLevel}</div>
                </div>
            `;
            deckContainer.appendChild(cardEl);
        });

        const avgElixir = (totalElixir / player.currentDeck.length).toFixed(1);
        document.getElementById('avg-elixir-val').textContent = avgElixir;
    } else {
        deckContainer.innerHTML = '<p style="grid-column: span 8; text-align: center; color: var(--text-muted);">No deck data found.</p>';
    }

    // Chest Cycle (if element exists in DOM)
    const chestsContainer = document.getElementById('chests-container');
    if (chestsContainer) {
        chestsContainer.innerHTML = '';
        if (chests && chests.length > 0) {
            chests.slice(0, 8).forEach((chest, idx) => {
                const chestEl = document.createElement('div');
                chestEl.className = `chest-pill ${idx === 0 ? 'next' : ''}`;
                const chestNameClean = chest.name.replace(/([A-Z])/g, ' $1').trim();

                chestEl.innerHTML = `
                    <div class="c-ico">${getChestIcon(chest.name)}</div>
                    <div class="c-index">+${chest.index + 1}</div>
                    <div class="c-title">${chestNameClean}</div>
                `;
                chestsContainer.appendChild(chestEl);
            });
        } else {
            chestsContainer.innerHTML = '<p style="color: var(--text-muted);">No chest data.</p>';
        }
    }

    // Full Clickable Recent Battles with Opponent Deck Breakdown
    const battleContainer = document.getElementById('battle-list-container');
    battleContainer.innerHTML = '';

    if (battles && battles.length > 0) {
        battles.forEach((match, bIdx) => {
            const team = match.team?.[0];
            const opponent = match.opponent?.[0];
            if (!team || !opponent) return;

            const myCrowns = team.crowns !== undefined ? team.crowns : 0;
            const oppCrowns = opponent.crowns !== undefined ? opponent.crowns : 0;
            const isWin = myCrowns > oppCrowns;
            const isDraw = myCrowns === oppCrowns;
            const resultLabel = isDraw ? 'Draw' : (isWin ? 'Win' : 'Loss');
            const resultClass = isDraw ? 'draw' : (isWin ? 'win' : 'loss');

            const battleCard = document.createElement('div');
            battleCard.className = `battle-card ${resultClass}`;

            // Helper to render deck slots
            const renderDeckMini = (deckList) => {
                if (!deckList || deckList.length === 0) return '<p class="b-deck-empty">No cards recorded</p>';
                return deckList.map(c => {
                    const imgUrl = c.iconUrls ? (c.iconUrls.medium || c.iconUrls.evolutionMedium) : '';
                    const displayLevel = c.level + (16 - c.maxLevel);
                    return `
                        <div class="mini-card-slot" title="${esc(c.name)} (Lv. ${displayLevel})">
                            <img src="${esc(imgUrl)}" alt="${esc(c.name)}" loading="lazy" onerror="this.onerror=null;this.src=CARD_FALLBACK_IMG">
                            <span class="mini-card-lvl">Lv. ${displayLevel}</span>
                        </div>
                    `;
                }).join('');
            };

            const myDeckHtml = renderDeckMini(team.cards);
            const oppDeckHtml = renderDeckMini(opponent.cards);

            const oppTag = opponent.tag ? esc(opponent.tag.replace(/^#/, '')) : '';
            const myName = esc(team.name || 'You');

            battleCard.innerHTML = `
                <div class="battle-summary-row">
                    <!-- Left: Current Player -->
                    <div class="b-player-side b-side-left">
                        <span class="b-player-name is-user" title="${myName}">${myName}</span>
                        ${team.trophyChange !== undefined ? `<span class="b-trophy-tag ${team.trophyChange >= 0 ? 'pos' : 'neg'}">${team.trophyChange >= 0 ? '+' : ''}${team.trophyChange}</span>` : ''}
                    </div>

                    <!-- Center: Result & Score Badge -->
                    <div class="b-center-score">
                        <div class="b-score-badge ${resultClass}">
                            <span class="b-score-numbers">${myCrowns} - ${oppCrowns}</span>
                            <span class="b-score-status">${resultLabel}</span>
                        </div>
                        <span class="b-game-mode">${formatGameMode(match.gameMode?.name || match.type)}</span>
                    </div>

                    <!-- Right: Opponent (Clickable to visit profile) -->
                    <div class="b-player-side b-side-right">
                        <div class="b-opp-info">
                            ${oppTag ? `
                                <button type="button" class="b-opp-profile-btn" data-tag="${oppTag}" title="View opponent profile (#${oppTag})">
                                    <span class="b-opp-name">${esc(opponent.name)}</span>
                                    <span class="b-opp-tag-sub">#${oppTag} ↗</span>
                                </button>
                            ` : `
                                <span class="b-opp-name">${esc(opponent.name)}</span>
                            `}
                        </div>
                        <button type="button" class="btn-toggle-battle" aria-label="Toggle Deck Details">
                            <span class="toggle-icon">▼</span>
                        </button>
                    </div>
                </div>

                <!-- Expandable Deck Breakdown (User vs Opponent) -->
                <div class="battle-details-pane hidden">
                    <div class="battle-decks-comparison">
                        <!-- My Deck -->
                        <div class="b-deck-column">
                            <div class="b-deck-col-header">
                                <span class="b-deck-user">${myName} (Your Deck)</span>
                                ${team.trophyChange !== undefined ? `<span class="b-trophy-diff ${team.trophyChange >= 0 ? 'pos' : 'neg'}">${team.trophyChange >= 0 ? '+' : ''}${team.trophyChange}</span>` : ''}
                            </div>
                            <div class="b-deck-grid">
                                ${myDeckHtml}
                            </div>
                        </div>

                        <div class="b-vs-divider">VS</div>

                        <!-- Opponent Deck -->
                        <div class="b-deck-column opponent">
                            <div class="b-deck-col-header">
                                <span class="b-deck-user">${opponent.name}</span>
                                ${opponent.tag ? `<button type="button" class="b-opp-tag-link" data-tag="${oppTag}">#${oppTag} ↗</button>` : ''}
                            </div>
                            <div class="b-deck-grid">
                                ${oppDeckHtml}
                            </div>
                        </div>
                    </div>
                </div>
            `;

            // Click on opponent name / tag navigates to opponent profile without toggling deck accordion
            battleCard.querySelectorAll('.b-opp-profile-btn, .b-opp-tag-link').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const targetTag = btn.getAttribute('data-tag');
                    if (targetTag) {
                        playerTagInput.value = targetTag;
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                        searchPlayer(targetTag);
                    }
                });
            });

            // Click to toggle deck details
            battleCard.querySelector('.battle-summary-row').addEventListener('click', (e) => {
                // If clicked on an interactive button inside, don't trigger accordion
                if (e.target.closest('.b-opp-profile-btn') || e.target.closest('.b-opp-tag-link')) {
                    return;
                }
                const detailsPane = battleCard.querySelector('.battle-details-pane');
                const toggleIcon = battleCard.querySelector('.toggle-icon');
                const isHidden = detailsPane.classList.contains('hidden');
                
                if (isHidden) {
                    detailsPane.classList.remove('hidden');
                    toggleIcon.textContent = '▲';
                    battleCard.classList.add('expanded');
                } else {
                    detailsPane.classList.add('hidden');
                    toggleIcon.textContent = '▼';
                    battleCard.classList.remove('expanded');
                }
            });

            battleContainer.appendChild(battleCard);
        });

        // Show only first 5 battles, and add a toggle button for the rest
        const allBattleCards = battleContainer.querySelectorAll('.battle-card');
        const INITIAL_VISIBLE_COUNT = 5;
        if (allBattleCards.length > INITIAL_VISIBLE_COUNT) {
            allBattleCards.forEach((card, index) => {
                if (index >= INITIAL_VISIBLE_COUNT) {
                    card.classList.add('battle-card-hidden');
                }
            });

            const toggleWrap = document.createElement('div');
            toggleWrap.className = 'battles-toggle-wrap';
            toggleWrap.innerHTML = `
                <button type="button" class="btn-more-battles" id="toggle-more-battles-btn">
                    Show all battles (${allBattleCards.length})
                </button>
            `;

            toggleWrap.querySelector('#toggle-more-battles-btn').addEventListener('click', function() {
                const isExpanded = this.getAttribute('data-expanded') === 'true';
                if (isExpanded) {
                    allBattleCards.forEach((card, index) => {
                        if (index >= INITIAL_VISIBLE_COUNT) {
                            card.classList.add('battle-card-hidden');
                        }
                    });
                    this.setAttribute('data-expanded', 'false');
                    this.textContent = `Show all battles (${allBattleCards.length})`;
                } else {
                    allBattleCards.forEach(card => card.classList.remove('battle-card-hidden'));
                    this.setAttribute('data-expanded', 'true');
                    this.textContent = "Show fewer battles";
                }
            });

            battleContainer.appendChild(toggleWrap);
        }
    } else {
        battleContainer.innerHTML = '<p style="color: var(--text-muted); padding: 18px 0; text-align: center;">No battle log history available for this player.</p>';
    }

    // Full Player Card Collection & Levels (RoyaleAPI Style Grouped by Level)
    const collectionContainer = document.getElementById('collection-groups-container');
    const collectionCountEl = document.getElementById('collection-count');
    const cardFilterInput = document.getElementById('card-filter-search');
    const cardLevelFilter = document.getElementById('card-level-filter');
    const cardSortSelect = document.getElementById('card-sort-select');
    const levelPillsBar = document.getElementById('level-pills-bar');

    if (collectionContainer && player.cards && player.cards.length > 0) {
        let playerCards = [...player.cards];
        let currentSelectedLevel = 'all';

        function renderCardCollection() {
            collectionContainer.innerHTML = '';
            const query = (cardFilterInput?.value || '').trim().toLowerCase();
            const sortMode = cardSortSelect?.value || 'level-desc';

            let filtered = playerCards.filter(c => {
                const nameMatches = c.name.toLowerCase().includes(query);
                if (!nameMatches) return false;

                const displayLevel = c.level + (16 - c.maxLevel);
                if (currentSelectedLevel === 'all') return true;
                if (currentSelectedLevel === '9') return displayLevel <= 9;
                return displayLevel === parseInt(currentSelectedLevel, 10);
            });

            collectionCountEl.textContent = `${filtered.length} / ${playerCards.length}`;

            if (filtered.length === 0) {
                collectionContainer.innerHTML = '<p class="collection-empty">No cards match the selected level or search filter.</p>';
                return;
            }

            // Group cards by their calculated level
            const groupsByLevel = {};
            filtered.forEach(c => {
                const lvl = c.level + (16 - c.maxLevel);
                if (!groupsByLevel[lvl]) groupsByLevel[lvl] = [];
                groupsByLevel[lvl].push(c);
            });

            // Get sorted level keys (e.g. 16, 15, 14...)
            let levelKeys = Object.keys(groupsByLevel).map(Number);
            if (sortMode.startsWith('level-asc')) {
                levelKeys.sort((a, b) => a - b);
            } else {
                levelKeys.sort((a, b) => b - a);
            }

            levelKeys.forEach(lvl => {
                const cardsAtLevel = groupsByLevel[lvl];
                
                // Sort inside the level group
                cardsAtLevel.sort((a, b) => {
                    if (sortMode === 'elixir-asc') return (a.elixirCost || 0) - (b.elixirCost || 0) || a.name.localeCompare(b.name);
                    if (sortMode === 'elixir-desc') return (b.elixirCost || 0) - (a.elixirCost || 0) || a.name.localeCompare(b.name);
                    return a.name.localeCompare(b.name);
                });

                const countAtLevel = cardsAtLevel.length;
                const percentage = ((countAtLevel / playerCards.length) * 100).toFixed(0);

                const groupSection = document.createElement('div');
                groupSection.className = 'level-group-block';

                groupSection.innerHTML = `
                    <div class="level-group-header">
                        <div class="lvl-header-left">
                            <span class="lvl-title">Level ${lvl}</span>
                            ${lvl === 16 ? '<span class="lvl-max-tag">MAX</span>' : ''}
                        </div>
                        <div class="lvl-header-stats">
                            <span class="lvl-stat-item"><strong>${countAtLevel}</strong> cards (${percentage}%)</span>
                        </div>
                    </div>
                    <div class="level-compact-grid">
                        ${cardsAtLevel.map(card => {
                            const imgUrl = card.iconUrls ? (card.iconUrls.medium || card.iconUrls.evolutionMedium) : '';
                            return `
                                <div class="compact-card-tile" title="${card.name} (Lv. ${lvl})">
                                    ${card.elixirCost ? `<span class="tile-elixir-badge">${card.elixirCost}</span>` : ''}
                                    <img src="${esc(imgUrl)}" alt="${esc(card.name)}" loading="lazy" onerror="this.onerror=null;this.src=CARD_FALLBACK_IMG">
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;

                collectionContainer.appendChild(groupSection);
            });
        }

        renderCardCollection();

        if (cardFilterInput) {
            cardFilterInput.oninput = () => renderCardCollection();
        }
        if (cardLevelFilter) {
            cardLevelFilter.onchange = (e) => {
                currentSelectedLevel = e.target.value;
                if (levelPillsBar) {
                    levelPillsBar.querySelectorAll('.level-pill').forEach(btn => {
                        btn.classList.toggle('active', btn.dataset.lvl === currentSelectedLevel);
                    });
                }
                renderCardCollection();
            };
        }
        if (cardSortSelect) {
            cardSortSelect.onchange = () => renderCardCollection();
        }

        if (levelPillsBar) {
            levelPillsBar.querySelectorAll('.level-pill').forEach(btn => {
                btn.onclick = () => {
                    levelPillsBar.querySelectorAll('.level-pill').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    currentSelectedLevel = btn.dataset.lvl;
                    if (cardLevelFilter) cardLevelFilter.value = currentSelectedLevel;
                    renderCardCollection();
                };
            });
        }
    } else if (collectionContainer) {
        collectionContainer.innerHTML = '<p class="collection-empty">No cards unlocked or data unavailable.</p>';
    }

    // Sync Tab Collection Counter
    const tabCollectionCountEl = document.getElementById('tab-collection-count');
    if (tabCollectionCountEl && player.cards) {
        tabCollectionCountEl.textContent = player.cards.length;
    }

    // Initialize Section Tabs Switcher
    const playerNavTabs = document.getElementById('player-nav-tabs');
    if (playerNavTabs) {
        const tabs = playerNavTabs.querySelectorAll('.player-nav-tab');
        const panels = document.querySelectorAll('.player-tab-panel');

        tabs.forEach(tab => {
            tab.onclick = () => {
                const target = tab.dataset.tab;
                tabs.forEach(t => t.classList.toggle('active', t === tab));

                panels.forEach(panel => {
                    if (target === 'all') {
                        panel.classList.remove('hidden');
                    } else if (target === 'deck') {
                        panel.classList.toggle('hidden', panel.id !== 'player-section-deck');
                    } else if (target === 'battles') {
                        panel.classList.toggle('hidden', panel.id !== 'player-section-battles');
                    } else if (target === 'collection') {
                        panel.classList.toggle('hidden', panel.id !== 'player-section-collection');
                    }
                });
            };
        });

        // Reset to Overview (All) active when loading a new player
        tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === 'all'));
        panels.forEach(p => p.classList.remove('hidden'));
    }

    resultsContainer.classList.remove('hidden');
    resultsContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Fetch and open Dedicated Clan Page (Full Page View, No Modal)
async function fetchClanPage(clanTag) {
    showError(null);
    welcomeState.classList.add('hidden');
    resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    loader.classList.remove('hidden');

    try {
        const cleanTag = clanTag.replace('#', '').trim();
        const response = await fetch(`/api/clan/${cleanTag}`);
        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to retrieve clan details.');
        }

        renderClanPage(data.clan, data.members);
        setRoute({ view: 'clan', tag: cleanTag }, `/clan/${cleanTag}`);
    } catch (err) {
        showError(err.message);
        if (previousViewState === 'results') {
            resultsContainer.classList.remove('hidden');
        } else {
            welcomeState.classList.remove('hidden');
        }
    } finally {
        loader.classList.add('hidden');
    }
}

function renderClanPage(clan, members) {
    document.getElementById('clan-page-name').textContent = clan.name;
    document.getElementById('clan-page-tag').textContent = clan.tag;
    document.getElementById('clan-page-desc').textContent = clan.description || 'No clan description provided.';
    document.getElementById('clan-page-members').textContent = `${clan.members || members.length}/50`;
    document.getElementById('clan-page-score').textContent = (clan.clanScore || 0).toLocaleString();
    document.getElementById('clan-page-donations').textContent = (clan.donationsPerWeek || 0).toLocaleString();
    document.getElementById('clan-page-req').textContent = (clan.requiredTrophies || 0).toLocaleString();
    document.getElementById('roster-count-txt').textContent = members.length;
    document.getElementById('clan-page-type').textContent = clan.type ? clan.type.replace(/([A-Z])/g, ' $1').trim() : 'Clan';

    if (clanBackText) {
        clanBackText.textContent = previousViewState === 'results' ? 'Back to Player' : 'Back to Home';
    }

    clanRosterCardsContainer.innerHTML = '';

    members.forEach((member, index) => {
        const card = document.createElement('div');
        card.className = 'member-roster-card';
        const roleBadgeClass = member.role === 'leader' ? 'leader' : (member.role === 'coLeader' ? 'coleader' : '');

        card.innerHTML = `
            <div class="m-card-left">
                <span class="m-rank-badge top-${index + 1}">${index + 1}</span>
                <div class="m-info">
                    <div class="m-name-row">
                        <span class="m-name">${esc(member.name)}</span>
                        <span class="m-role-badge ${roleBadgeClass}">${formatRole(member.role)}</span>
                    </div>
                    <span class="m-tag">${esc(member.tag)}</span>
                </div>
            </div>

            <div class="m-card-right">
                <div class="m-stats">
                    <span class="m-trophies">🏆 ${(member.trophies || 0).toLocaleString()}</span>
                    <span class="m-donations">🎁 ${(member.donations || 0).toLocaleString()} don.</span>
                </div>
                <button type="button" class="btn-inspect" data-tag="${esc(member.tag)}">Inspect</button>
            </div>
        `;

        card.querySelector('.btn-inspect').addEventListener('click', (e) => {
            e.stopPropagation();
            const playerTag = e.currentTarget.dataset.tag;
            clanView.classList.add('hidden');
            playerTagInput.value = playerTag;
            searchPlayer(playerTag);
        });

        // Tap entire card to inspect
        card.addEventListener('click', () => {
            clanView.classList.add('hidden');
            playerTagInput.value = member.tag;
            searchPlayer(member.tag);
        });

        clanRosterCardsContainer.appendChild(card);
    });

    clanView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function formatRole(role) {
    const roles = {
        'member': 'Member',
        'elder': 'Elder',
        'coLeader': 'Co-Leader',
        'leader': 'Leader'
    };
    return roles[role] || role;
}

function formatGameMode(mode) {
    if (!mode) return 'Ladder';
    return mode.replace(/([A-Z])/g, ' $1').trim();
}

function getChestIcon(chestName) {
    const name = chestName.toLowerCase();
    if (name.includes('magical') || name.includes('magic')) return '🔮';
    if (name.includes('mega') || name.includes('lightning')) return '⚡';
    if (name.includes('gold')) return '🪙';
    if (name.includes('giant')) return '🗿';
    if (name.includes('epic')) return '🟣';
    if (name.includes('legendary')) return '👑';
    return '📦';
}

function showError(msg) {
    if (!msg) {
        errorMessage.classList.add('hidden');
        errorText.textContent = '';
    } else {
        errorText.textContent = msg;
        errorMessage.classList.remove('hidden');
    }
}

// Start loading homepage data
loadHomeOverview();

// ============================================================================
// Account Ownership Verification Modal & Challenge Handlers
// ============================================================================
const verifyModal = document.getElementById('verify-modal');
const verifyModalClose = document.getElementById('verify-modal-close');
const claimProfileBtn = document.getElementById('claim-profile-btn');
const verifyAccountForm = document.getElementById('verify-account-form');
const vmPlayerTag = document.getElementById('vm-player-tag');
const vmCardImg1 = document.getElementById('vm-card-img-1');
const vmCardName1 = document.getElementById('vm-card-name-1');
const vmCardImg2 = document.getElementById('vm-card-img-2');
const vmCardName2 = document.getElementById('vm-card-name-2');
const vmTimerCountdown = document.getElementById('vm-timer-countdown');
const vmRefreshChallengeBtn = document.getElementById('vm-refresh-challenge-btn');
const vmDiscordUsername = document.getElementById('vm-discord-username');
const vmPlayerBio = document.getElementById('vm-player-bio');
const vmSubmitBtn = document.getElementById('vm-submit-btn');
const vmMsgBox = document.getElementById('vm-msg-box');
const pocCopyDiscordBtn = document.getElementById('poc-copy-discord-btn');
const pocDiscordName = document.getElementById('poc-discord-name');

let challengeInterval = null;

async function requestVerificationChallenge(tag) {
    if (challengeInterval) clearInterval(challengeInterval);
    if (vmMsgBox) vmMsgBox.classList.add('hidden');
    if (vmSubmitBtn) {
        vmSubmitBtn.disabled = true;
        vmSubmitBtn.textContent = 'Generating unique challenge...';
    }

    try {
        const res = await fetch('/api/player/verify/challenge', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ playerTag: tag })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to generate challenge');

        const ch = data.challenge;
        if (vmCardImg1 && ch.cardData) vmCardImg1.src = ch.cardData.icon;
        if (vmCardName1) vmCardName1.textContent = ch.card;
        
        // Dynamically update Official Clan name & tag in verification modal
        if (ch.officialClan) {
            const clanNameEl = document.getElementById('vm-clan-name');
            const clanTagEl = document.getElementById('vm-clan-tag');
            if (clanNameEl) clanNameEl.textContent = ch.officialClan.name;
            if (clanTagEl) clanTagEl.textContent = ch.officialClan.tag;
        }

        // 15-minute Countdown Timer
        let secondsLeft = Math.floor((ch.expiresAt - Date.now()) / 1000);
        function updateTimer() {
            if (secondsLeft <= 0) {
                clearInterval(challengeInterval);
                if (vmTimerCountdown) vmTimerCountdown.textContent = 'EXPIRED';
                if (vmMsgBox) {
                    vmMsgBox.className = 'vm-msg error';
                    vmMsgBox.textContent = 'Session expired. Click "Refresh" to get a new challenge.';
                    vmMsgBox.classList.remove('hidden');
                }
                if (vmSubmitBtn) vmSubmitBtn.disabled = true;
                return;
            }
            const m = Math.floor(secondsLeft / 60).toString().padStart(2, '0');
            const s = (secondsLeft % 60).toString().padStart(2, '0');
            if (vmTimerCountdown) vmTimerCountdown.textContent = `${m}:${s}`;
            secondsLeft--;
        }
        updateTimer();
        challengeInterval = setInterval(updateTimer, 1000);

        // Auto-check in background continuously (every 2.5s) without needing any clicks
        if (autoPollTimer) clearInterval(autoPollTimer);
        // Initial quick check right away
        setTimeout(() => checkVerificationAttempt(true), 1000);
        autoPollTimer = setInterval(() => {
            checkVerificationAttempt(true);
        }, 4000);
    } catch (e) {
        if (vmMsgBox) {
            vmMsgBox.className = 'vm-msg error';
            vmMsgBox.textContent = e.message;
            vmMsgBox.classList.remove('hidden');
        }
    }
}

function openVerifyModal(presetTag = '') {
    const currentTag = presetTag || vmPlayerTag?.value || document.getElementById('player-tag-display')?.textContent || '';
    if (vmPlayerTag) vmPlayerTag.value = currentTag;
    
    // Auto fill discord username if user is logged into session
    if (vmDiscordUsername && window.currentDiscordUser) {
        vmDiscordUsername.value = window.currentDiscordUser.username || '';
    }

    if (verifyModal) verifyModal.classList.remove('hidden');

    // Claiming a profile requires Discord login (ownership is bound to the Discord account)
    if (!window.currentDiscordUser) {
        if (vmMsgBox) {
            vmMsgBox.className = 'vm-msg error';
            vmMsgBox.innerHTML = 'Log in with Discord first to claim a profile. <a href="/api/auth/discord?dest=hub" style="color:#ffffff;font-weight:800;">Login with Discord ↗</a>';
            vmMsgBox.classList.remove('hidden');
        }
        if (vmSubmitBtn) vmSubmitBtn.disabled = true;
        return;
    }

    if (currentTag) {
        requestVerificationChallenge(currentTag);
    }
}

if (claimProfileBtn) {
    claimProfileBtn.addEventListener('click', () => {
        const currentTag = document.getElementById('player-tag-display')?.textContent || '';
        openVerifyModal(currentTag);
    });
}

if (vmPlayerTag) {
    vmPlayerTag.addEventListener('change', () => {
        const val = vmPlayerTag.value.trim();
        if (val) requestVerificationChallenge(val);
    });
}

if (vmRefreshChallengeBtn) {
    vmRefreshChallengeBtn.addEventListener('click', () => {
        const currentTag = vmPlayerTag?.value || '';
        if (currentTag) requestVerificationChallenge(currentTag);
    });
}

if (verifyModalClose) {
    verifyModalClose.addEventListener('click', () => {
        if (challengeInterval) clearInterval(challengeInterval);
        if (autoPollTimer) clearInterval(autoPollTimer);
        if (verifyModal) verifyModal.classList.add('hidden');
    });
}

if (verifyModal) {
    verifyModal.addEventListener('click', (e) => {
        if (e.target === verifyModal) {
            if (challengeInterval) clearInterval(challengeInterval);
            if (autoPollTimer) clearInterval(autoPollTimer);
            verifyModal.classList.add('hidden');
        }
    });
}

// Copy Discord Username from profile
if (pocCopyDiscordBtn && pocDiscordName) {
    pocCopyDiscordBtn.addEventListener('click', async () => {
        const rawDiscord = pocDiscordName.textContent.replace('@', '').trim();
        try {
            await navigator.clipboard.writeText(rawDiscord);
            const orig = pocCopyDiscordBtn.textContent;
            pocCopyDiscordBtn.textContent = 'Copied!';
            setTimeout(() => { pocCopyDiscordBtn.textContent = orig; }, 2000);
        } catch (_) {}
    });
}

// Submit Verification Form to Confirm Equipped Deck
let autoPollTimer = null;
let isPollingCheck = false;

async function checkVerificationAttempt(isAuto = false) {
    if (isPollingCheck) return;
    const playerTag = vmPlayerTag.value.trim();
    const discordUsername = vmDiscordUsername ? vmDiscordUsername.value.trim() : '';
    const bio = vmPlayerBio ? vmPlayerBio.value.trim() : '';

    if (!playerTag) return;

    isPollingCheck = true;
    if (!isAuto) {
        vmSubmitBtn.disabled = true;
        vmSubmitBtn.textContent = 'Checking active battle deck on Supercell...';
        if (vmMsgBox) vmMsgBox.classList.add('hidden');
    }

    try {
        const headers = { 'Content-Type': 'application/json' };

        const res = await fetch('/api/player/verify/confirm', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({ playerTag, discordUsername, bio })
        });

        const data = await res.json();
        if (!res.ok) {
            if (!isAuto) {
                throw new Error(data.error || 'Verification check failed. Make sure both cards are in your active deck in-game!');
            }
            return;
        }

        // SUCCESS!
        if (challengeInterval) clearInterval(challengeInterval);
        if (autoPollTimer) clearInterval(autoPollTimer);

        if (vmMsgBox) {
            vmMsgBox.className = 'vm-msg success';
            vmMsgBox.textContent = '✓ Ownership Confirmed! You are now the verified owner of this profile.';
            vmMsgBox.classList.remove('hidden');
        }
        if (vmSubmitBtn) {
            vmSubmitBtn.disabled = true;
            vmSubmitBtn.textContent = '✓ VERIFIED!';
        }

        // Invalidate local session storage cache
        const clean = playerTag.replace('#', '').toUpperCase();
        sessionStorage.removeItem(`sv_p_${clean}`);

        setTimeout(() => {
            if (verifyModal) verifyModal.classList.add('hidden');
            // Refresh profile view
            searchPlayer(clean);
        }, 1200);

    } catch (err) {
        if (!isAuto && vmMsgBox) {
            vmMsgBox.className = 'vm-msg error';
            vmMsgBox.textContent = err.message;
            vmMsgBox.classList.remove('hidden');
        }
    } finally {
        isPollingCheck = false;
        if (!isAuto && (!vmMsgBox || !vmMsgBox.classList.contains('success'))) {
            vmSubmitBtn.disabled = false;
            vmSubmitBtn.textContent = 'I HAVE EQUIPPED THE CARDS • CONFIRM NOW ➔';
        }
    }
}

if (verifyAccountForm) {
    verifyAccountForm.addEventListener('submit', (e) => {
        e.preventDefault();
        checkVerificationAttempt(false);
    });
}

// ============================================================================
// Edit Profile & Socials Modal Handlers
// ============================================================================
const editProfileModal = document.getElementById('edit-profile-modal');
const editProfileModalClose = document.getElementById('edit-profile-modal-close');
const pocEditBtn = document.getElementById('poc-edit-btn');
const editProfileForm = document.getElementById('edit-profile-form');
const epPlayerTag = document.getElementById('ep-player-tag');
const epDiscordUsername = document.getElementById('ep-discord-username');
const epPlayerBio = document.getElementById('ep-player-bio');
const epWebsite = document.getElementById('ep-website');
const epTwitter = document.getElementById('ep-twitter');
const epTwitch = document.getElementById('ep-twitch');
const epYoutube = document.getElementById('ep-youtube');
const epTiktok = document.getElementById('ep-tiktok');
const epSaveBtn = document.getElementById('ep-save-btn');
const epUnlinkBtn = document.getElementById('ep-unlink-btn');
const epMsgBox = document.getElementById('ep-msg-box');

const epInstagram = document.getElementById('ep-instagram');
const epCustomTheme = document.getElementById('ep-custom-theme');
const epCustomBanner = document.getElementById('ep-custom-banner');
const epCustomAvatar = document.getElementById('ep-custom-avatar');
const epShowDiscord = document.getElementById('ep-show-discord');
const epShowSocials = document.getElementById('ep-show-socials');
const epShowBio = document.getElementById('ep-show-bio');

function openEditProfileModal(presetTag = null) {
    const currentTag = presetTag || document.getElementById('player-tag-display')?.textContent || '';
    if (epPlayerTag) epPlayerTag.value = currentTag;

    const info = window.currentVerifiedInfo || {};
    if (epDiscordUsername) epDiscordUsername.value = (info.discordUsername || '').replace(/^@/, '');
    if (epPlayerBio) epPlayerBio.value = info.bio || '';
    if (epWebsite) epWebsite.value = info.website || '';
    if (epTwitter) epTwitter.value = (info.twitter || '').replace(/^@/, '');
    if (epInstagram) epInstagram.value = (info.instagram || '').replace(/^@/, '');
    if (epTwitch) epTwitch.value = (info.twitch || '').replace(/^@/, '');
    if (epYoutube) epYoutube.value = info.youtube || '';
    if (epTiktok) epTiktok.value = info.tiktokUrl || (info.tiktok || '').replace(/^@/, '');
    if (epCustomAvatar) epCustomAvatar.value = info.customAvatar || '';
    if (epShowDiscord) epShowDiscord.checked = info.showDiscord !== false;
    if (epShowSocials) epShowSocials.checked = info.showSocials !== false;
    if (epShowBio) epShowBio.checked = info.showBio !== false;

    if (epMsgBox) epMsgBox.classList.add('hidden');
    if (editProfileModal) editProfileModal.classList.remove('hidden');
}

function closeEditProfileModal() {
    if (editProfileModal) editProfileModal.classList.add('hidden');
}

if (pocEditBtn) {
    pocEditBtn.addEventListener('click', () => openEditProfileModal());
}

if (editProfileModalClose) {
    editProfileModalClose.addEventListener('click', closeEditProfileModal);
}

const epCancelBtn = document.getElementById('ep-cancel-btn');
const vmCancelBtn = document.getElementById('vm-cancel-btn');

if (epCancelBtn) {
    epCancelBtn.addEventListener('click', closeEditProfileModal);
}

if (vmCancelBtn) {
    vmCancelBtn.addEventListener('click', () => {
        if (challengeInterval) clearInterval(challengeInterval);
        if (autoPollTimer) clearInterval(autoPollTimer);
        if (verifyModal) verifyModal.classList.add('hidden');
    });
}

if (editProfileModal) {
    editProfileModal.addEventListener('click', (e) => {
        if (e.target === editProfileModal) closeEditProfileModal();
    });
}

// Submit Profile Edit
if (editProfileForm) {
    editProfileForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const playerTag = epPlayerTag?.value.trim();
        if (!playerTag) return;

        if (epSaveBtn) {
            epSaveBtn.disabled = true;
            epSaveBtn.textContent = 'Saving changes...';
        }

        try {
            const headers = { 'Content-Type': 'application/json' };

            const res = await fetch('/api/player/verify/update', {
                method: 'POST',
                headers: headers,
                body: JSON.stringify({
                    playerTag,
                    discordUsername: epDiscordUsername?.value || '',
                    bio: epPlayerBio?.value || '',
                    website: epWebsite?.value || '',
                    twitter: epTwitter?.value || '',
                    instagram: epInstagram?.value || '',
                    twitch: epTwitch?.value || '',
                    youtube: epYoutube?.value || '',
                    tiktok: epTiktok?.value || '',
                    customAvatar: epCustomAvatar?.value || '',
                    showDiscord: epShowDiscord ? epShowDiscord.checked : true,
                    showSocials: epShowSocials ? epShowSocials.checked : true,
                    showBio: epShowBio ? epShowBio.checked : true
                })
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to update profile.');

            if (epMsgBox) {
                epMsgBox.className = 'vm-msg success';
                epMsgBox.textContent = '✓ Profile details updated!';
                epMsgBox.classList.remove('hidden');
            }

            // Invalidate sessionStorage & refresh immediately with live data
            const clean = playerTag.replace('#', '').toUpperCase();
            sessionStorage.removeItem(`sv_p_${clean}`);
            if (data.verifiedInfo) {
                window.currentVerifiedInfo = data.verifiedInfo;
            }

            setTimeout(() => {
                closeEditProfileModal();
                searchPlayer(clean, true);
            }, 500);
        } catch (err) {
            if (epMsgBox) {
                epMsgBox.className = 'vm-msg error';
                epMsgBox.textContent = err.message;
                epMsgBox.classList.remove('hidden');
            }
        } finally {
            if (epSaveBtn) {
                epSaveBtn.disabled = false;
                epSaveBtn.textContent = 'SAVE CHANGES ✓';
            }
        }
    });
}

// Unlink / Disconnect Ownership
if (epUnlinkBtn) {
    epUnlinkBtn.addEventListener('click', async () => {
        const playerTag = epPlayerTag?.value.trim();
        if (!playerTag) return;

        if (!confirm('Are you sure you want to disconnect ownership of this profile? The badge and contacts will be removed.')) {
            return;
        }

        epUnlinkBtn.disabled = true;
        epUnlinkBtn.textContent = 'Disconnecting...';

        try {
            const headers = { 'Content-Type': 'application/json' };

            const res = await fetch('/api/player/verify/unlink', {
                method: 'POST',
                headers: headers,
                body: JSON.stringify({ playerTag })
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to disconnect.');

            const clean = playerTag.replace('#', '').toUpperCase();
            sessionStorage.removeItem(`sv_p_${clean}`);
            window.currentVerifiedInfo = null;

            closeEditProfileModal();
            searchPlayer(clean);
        } catch (err) {
            alert(err.message);
        } finally {
            epUnlinkBtn.disabled = false;
            epUnlinkBtn.textContent = 'Disconnect ✕';
        }
    });
}

// ============================================================================
// Privacy Policy & Terms of Service View Handlers
// ============================================================================
const privacyView = document.getElementById('privacy-view');
const privacyBackBtn = document.getElementById('privacy-back-btn');
const footerPrivacyLink = document.getElementById('footer-privacy-link');

const termsView = document.getElementById('terms-view');
const termsBackBtn = document.getElementById('terms-back-btn');
const footerTermsLink = document.getElementById('footer-terms-link');

function showPrivacyView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (termsView) termsView.classList.add('hidden');
    if (privacyView) privacyView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'privacy' }, '/privacy');
    }
}

function hidePrivacyView() {
    if (privacyView) privacyView.classList.add('hidden');
    returnToHome(true);
}

if (privacyBackBtn) privacyBackBtn.addEventListener('click', hidePrivacyView);
if (footerPrivacyLink) {
    footerPrivacyLink.addEventListener('click', (e) => {
        e.preventDefault();
        showPrivacyView();
    });
}

function showTermsView(pushState = true) {
    if (welcomeState) welcomeState.classList.add('hidden');
    if (resultsContainer) resultsContainer.classList.add('hidden');
    if (clanView) clanView.classList.add('hidden');
    if (boostingView) boostingView.classList.add('hidden');
    if (servicesView) servicesView.classList.add('hidden');
    if (reviewsView) reviewsView.classList.add('hidden');
    if (refundsView) refundsView.classList.add('hidden');
    if (privacyView) privacyView.classList.add('hidden');
    if (termsView) termsView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (pushState) {
        setRoute({ view: 'terms' }, '/terms');
    }
}

function hideTermsView() {
    if (termsView) termsView.classList.add('hidden');
    returnToHome(true);
}

if (termsBackBtn) termsBackBtn.addEventListener('click', hideTermsView);
if (footerTermsLink) {
    footerTermsLink.addEventListener('click', (e) => {
        e.preventDefault();
        showTermsView();
    });
}

// Cookie Banner Interactivity
(function setupCookieBanner() {
    const banner = document.getElementById('cookie-banner');
    const acceptBtn = document.getElementById('cookie-accept-btn');
    const declineBtn = document.getElementById('cookie-decline-btn');
    const cbPrivacy = document.getElementById('cb-privacy-link');
    const cbTerms = document.getElementById('cb-terms-link');

    if (!banner) return;

    // Check if consent was already recorded
    // Consent version 3: no fingerprint, truncated IPs, 30-day retention. Older answers are asked again
    let hasConsented = null;
    try { hasConsented = localStorage.getItem('sv_cookie_consent'); } catch (_) {}
    if (hasConsented !== 'accepted-v3' && hasConsented !== 'declined') {
        // Show after brief polite delay
        setTimeout(() => {
            banner.classList.remove('hidden');
        }, 1000);
    }

    function acceptBanner() {
        try { localStorage.setItem('sv_cookie_consent', 'accepted-v3'); } catch (_) {}
        banner.classList.add('hidden');
        if (window.svStartAnalytics) window.svStartAnalytics();
    }
    function declineBanner() {
        try { localStorage.setItem('sv_cookie_consent', 'declined'); } catch (_) {}
        banner.classList.add('hidden');
    }

    if (acceptBtn) acceptBtn.addEventListener('click', acceptBanner);
    if (declineBtn) declineBtn.addEventListener('click', declineBanner);

    if (cbPrivacy) {
        cbPrivacy.addEventListener('click', (e) => {
            e.preventDefault();
            showPrivacyView();
        });
    }
    if (cbTerms) {
        cbTerms.addEventListener('click', (e) => {
            e.preventDefault();
            showTermsView();
        });
    }
})();

// ============================================================================
// First-party analytics (starts only after the cookie banner is accepted)
// ============================================================================
(function setupAnalytics() {
    let vid = null;
    let queue = [];
    let activeSeconds = 0;
    let lastTick = Date.now();
    let started = false;
    let lastView = '';
    let maxScroll = 0;

    window.addEventListener('scroll', () => {
        const doc = document.documentElement;
        const h = doc.scrollHeight - window.innerHeight;
        if (h > 0) maxScroll = Math.max(maxScroll, Math.min(100, Math.round((window.scrollY / h) * 100)));
    }, { passive: true });

    async function deviceInfo() {
        const nav = navigator;
        // Chrome hides the phone model in the user agent: ask for it via client hints
        let hints = {};
        try {
            if (nav.userAgentData && nav.userAgentData.getHighEntropyValues) {
                hints = await nav.userAgentData.getHighEntropyValues(['model']);
            }
        } catch (_) {}
        return {
            model: hints.model || '',
            cores: nav.hardwareConcurrency || null,
            memory: nav.deviceMemory || null,
            platform: nav.userAgentData?.platform || nav.platform || '',
            colorDepth: screen.colorDepth || null
        };
    }

    const currentView = () => {
        const h = (window.location.hash || '').split('?')[0];
        if (h === '#hub') return '#hub';
        const path = window.location.pathname.replace(/\/+$/, '');
        if (!path) return '#home';
        if (path.startsWith('/player/')) return '#player';
        if (path.startsWith('/clan/')) return '#clan';
        return '#' + path.slice(1);
    };

    function tickActive() {
        const now = Date.now();
        if (document.visibilityState === 'visible') {
            activeSeconds += Math.min(30, (now - lastTick) / 1000);
        }
        lastTick = now;
    }

    function payload() {
        tickActive();
        const body = {
            vid,
            active: Math.round(activeSeconds),
            events: queue.splice(0, 50),
            scroll: maxScroll,
            page: window.location.pathname + (window.location.hash || '')
        };
        activeSeconds = 0;
        return body;
    }

    async function beat() {
        if (!vid) return;
        try {
            const r = await fetch('/api/analytics/beat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload()),
                keepalive: true
            });
            if (r.status === 404) { vid = null; started = false; start(); }
        } catch (_) {}
    }

    function beacon() {
        if (!vid || !navigator.sendBeacon) return beat();
        const blob = new Blob([JSON.stringify(payload())], { type: 'application/json' });
        navigator.sendBeacon('/api/analytics/beat', blob);
    }

    function recordView() {
        const v = currentView();
        if (v === lastView) return;
        lastView = v;
        queue.push({ type: 'view', label: v, view: v, t: Date.now() });
    }

    function labelFor(el) {
        const text = (el.getAttribute('aria-label') || el.innerText || el.value || el.title || '').replace(/\s+/g, ' ').trim();
        if (text) return text.slice(0, 60);
        if (el.id) return '#' + el.id;
        return el.tagName.toLowerCase();
    }

    async function start() {
        if (started) return;
        started = true;
        try {
            const r = await fetch('/api/analytics/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(await (async () => {
                    const qs = new URLSearchParams(window.location.search);
                    const conn = navigator.connection || {};
                    const nav = performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
                    let tz = '';
                    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) {}
                    return {
                        path: window.location.pathname + (window.location.hash || ''),
                        referrer: document.referrer,
                        screen: `${window.screen.width}x${window.screen.height}`,
                        viewport: `${window.innerWidth}x${window.innerHeight}`,
                        dpr: window.devicePixelRatio,
                        timezone: tz,
                        languages: navigator.languages || [],
                        darkMode: window.matchMedia('(prefers-color-scheme: dark)').matches,
                        touch: navigator.maxTouchPoints > 0,
                        connection: conn.effectiveType || '',
                        loadMs: nav && nav.loadEventEnd > 0 ? nav.loadEventEnd : (nav ? nav.domContentLoadedEventEnd : null),
                        standalone: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
                        utm: { source: qs.get('utm_source') || '', medium: qs.get('utm_medium') || '', campaign: qs.get('utm_campaign') || '' },
                        ...(await deviceInfo())
                    };
                })())
            });
            if (!r.ok) { started = false; return; }
            vid = (await r.json()).vid;
            lastTick = Date.now();
            recordView();
        } catch (_) {
            started = false;
        }
    }

    // Clicks on anything interactive
    document.addEventListener('click', (e) => {
        if (!started) return;
        const el = e.target.closest('a, button, [role="button"], .hub-row-item, .member-roster-card, input[type="submit"], summary, select');
        if (!el) return;
        queue.push({ type: 'click', label: labelFor(el), view: currentView(), t: Date.now() });
        if (queue.length >= 40) beat();
    }, true);

    // The site switches sections with pushState, which fires no event: wrap it
    ['pushState', 'replaceState'].forEach(fn => {
        const orig = history[fn];
        history[fn] = function (...args) {
            const result = orig.apply(this, args);
            if (started) setTimeout(recordView, 0);
            return result;
        };
    });
    window.addEventListener('popstate', () => started && recordView());
    window.addEventListener('hashchange', () => started && recordView());

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') beacon();
        else lastTick = Date.now();
    });
    window.addEventListener('pagehide', beacon);
    setInterval(() => { if (document.visibilityState === 'visible') beat(); }, 15000);

    window.svStartAnalytics = start;
    try {
        if (localStorage.getItem('sv_cookie_consent') === 'accepted-v3') start();
    } catch (_) {}
})();

// ============================================================================
// Navbar "Tools" dropdown
// ============================================================================
(function setupNavMore() {
    const btn = document.getElementById('nav-more-btn');
    const menu = document.getElementById('nav-more-menu');
    if (!btn || !menu) return;
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = menu.hidden;
        menu.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (e) => { if (!menu.hidden && !document.getElementById('nav-more').contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) close(); });
})();
