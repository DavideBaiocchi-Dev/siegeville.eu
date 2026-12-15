// Shared SiegeVille navbar for the standalone pages (/recoil, /hardware).
// Same markup and same mobile drawer behaviour as the home (see app.js),
// without the home's views: the section buttons open the right part of the home.
(function () {
    'use strict';

    var navBurgerBtn = document.getElementById('nav-burger-btn');
    var mobileNavDrawer = document.getElementById('mobile-nav-drawer');
    // The nav bar uses backdrop-filter, which would trap this fixed overlay inside it:
    // move the menu to <body> so it always covers the whole screen.
    if (mobileNavDrawer && mobileNavDrawer.parentElement !== document.body) document.body.appendChild(mobileNavDrawer);
    var mDrawerClose = document.getElementById('m-drawer-close');

    // Lock the page under the menu. overflow:hidden alone is ignored by iOS Safari,
    // so the body is pinned in place and restored to the same scroll position.
    var drawerScrollY = 0;
    function lockPageScroll() {
        drawerScrollY = window.scrollY || window.pageYOffset || 0;
        document.documentElement.classList.add('scroll-locked');
        document.body.style.position = 'fixed';
        document.body.style.top = '-' + drawerScrollY + 'px';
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
        mobileNavDrawer.addEventListener('touchmove', function (e) {
            var inner = e.target.closest('.m-drawer-inner');
            if (!inner || inner.scrollHeight <= inner.clientHeight) e.preventDefault();
        }, { passive: false });
        mobileNavDrawer.addEventListener('click', function (e) {
            if (e.target === mobileNavDrawer) closeMobileDrawer();
        });
    }
    if (navBurgerBtn) navBurgerBtn.addEventListener('click', openMobileDrawer);
    if (mDrawerClose) mDrawerClose.addEventListener('click', closeMobileDrawer);
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && mobileNavDrawer && !mobileNavDrawer.classList.contains('hidden')) closeMobileDrawer();
    });
    // Back from another page (bfcache) must not show the menu still open
    window.addEventListener('pageshow', function (e) { if (e.persisted) closeMobileDrawer(); });

    // Home sections: same buttons as the home, here they open the home on that section
    var targets = {
        'brand-home': '/',
        'nav-boosting-btn': '/#boosting',
        'm-nav-boosting-btn': '/#boosting',
        'nav-services-btn': '/#services',
        'm-nav-services-btn': '/#services',
        'nav-reviews-btn': '/#reviews',
        'm-nav-reviews-btn': '/#reviews',
        'nav-hub-btn': '/#hub',
        'm-nav-hub-btn': '/#hub'
    };
    Object.keys(targets).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('click', function () {
            closeMobileDrawer();
            window.location.href = targets[id];
        });
    });
})();
