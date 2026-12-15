(function () {
    const DISCORD_URL = 'https://discord.gg/RXXQgsUYQZ';
    const CATEGORY_META = {
        tools: { label: 'Tools', gridId: 'shop-grid-tools', countId: 'shop-count-tools' },
        hardware: { label: 'Hardware', gridId: 'shop-grid-hardware', countId: 'shop-count-hardware' },
        services: { label: 'Services', gridId: 'shop-grid-services', countId: 'shop-count-services' },
    };

    let shopMeta = { shopId: 136460, shopUrl: 'https://pvvrq.mysellauth.com' };

    function formatPrice(price, currency) {
        if (price == null || Number.isNaN(Number(price))) return '—';
        try {
            return new Intl.NumberFormat(undefined, {
                style: 'currency',
                currency: currency || 'EUR',
            }).format(Number(price));
        } catch {
            return `${Number(price).toFixed(2)} ${currency || 'EUR'}`;
        }
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function bindSellAuthEmbed(btn, productId, variantId) {
        if (!btn) return;
        const item = { productId: Number(productId), quantity: 1 };
        if (variantId != null) item.variantId = Number(variantId);
        btn.setAttribute('data-sellauth-shop', String(shopMeta.shopId));
        btn.setAttribute('data-sellauth-shop-url', shopMeta.shopUrl);
        btn.setAttribute('data-sellauth-cart', JSON.stringify([item]));
    }

    function renderProductCard(product) {
        const card = document.createElement('article');
        card.className = 'sv-shop-card';

        const isRecoil = /recoil/i.test(product.name || '');
        const imgUrl = (product.images && product.images[0]) || (isRecoil ? '/recoil-card.jpg' : '/side_emblem_transparent.png');
        const variants = Array.isArray(product.variants) ? product.variants : [];
        const hasMultiVariants = variants.length > 1;
        const initialVariantId = variants[0] ? variants[0].id : null;
        const initialPrice = variants[0] && variants[0].price != null ? variants[0].price : product.price;

        card.innerHTML = `
            <div class="sv-shop-card-media">
                <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(product.name)}" loading="lazy">
            </div>
            <div class="sv-shop-card-body">
                <h3 class="sv-shop-card-title">${escapeHtml(product.name)}</h3>
                ${hasMultiVariants ? `
                    <select class="sv-shop-variant-select" aria-label="Select variant">
                        ${variants.map((v) => `<option value="${v.id}" data-price="${v.price ?? ''}">${escapeHtml(v.name)} — ${escapeHtml(formatPrice(v.price, product.currency))}</option>`).join('')}
                    </select>
                ` : ''}
                <div class="sv-shop-card-footer">
                    <span class="sv-shop-price">${escapeHtml(formatPrice(initialPrice, product.currency))}</span>
                    <button type="button" class="sv-shop-buy-btn">Buy now</button>
                </div>
            </div>
        `;

        const selectEl = card.querySelector('.sv-shop-variant-select');
        const priceEl = card.querySelector('.sv-shop-price');
        const buyBtn = card.querySelector('.sv-shop-buy-btn');

        bindSellAuthEmbed(buyBtn, product.id, initialVariantId);

        if (selectEl && priceEl) {
            selectEl.addEventListener('change', () => {
                const opt = selectEl.options[selectEl.selectedIndex];
                const p = opt ? opt.getAttribute('data-price') : null;
                if (p !== null && p !== '') {
                    priceEl.textContent = formatPrice(p, product.currency);
                }
                bindSellAuthEmbed(buyBtn, product.id, Number(selectEl.value));
            });
        }

        return card;
    }

    function renderFeaturedProduct(product) {
        const wrap = document.createElement('article');
        wrap.className = 'sv-featured-product';

        const isRecoil = /recoil/i.test(product.name || '');
        const imgUrl = (product.images && product.images[0]) || (isRecoil ? '/recoil-card.jpg' : '/side_emblem_transparent.png');
        const variants = Array.isArray(product.variants) ? product.variants : [];
        let selectedIdx = 0;

        const highlights = isRecoil
            ? [
                  '78 Operators supported',
                  'Auto-Learn [F6] calibration',
                  'Automatic R6 GameSettings.ini sync',
                  'Makcu 2-PC hardware support',
                  'Instant SellAuth delivery',
              ]
            : ['Instant delivery via SellAuth', '24/7 Discord support'];

        const initialVariantId = variants[0] ? variants[0].id : null;
        const initialPrice = variants[0] && variants[0].price != null ? variants[0].price : product.price;

        wrap.innerHTML = `
            <div class="sv-featured-media">
                <div class="sv-featured-glow" aria-hidden="true"></div>
                <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(product.name)}" class="sv-featured-img">
                <span class="sv-featured-badge">Official Tool</span>
            </div>
            <div class="sv-featured-info">
                <span class="sv-featured-kicker">SiegeVille · Tools</span>
                <h2 class="sv-featured-title">${escapeHtml(product.name)}</h2>
                <p class="sv-featured-desc">${escapeHtml(product.description || 'Premium SiegeVille software.')}</p>

                <ul class="sv-featured-features">
                    ${highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
                </ul>

                ${variants.length > 0 ? `
                    <div class="sv-featured-plans-label">Select plan</div>
                    <div class="sv-featured-plans" role="radiogroup" aria-label="Select plan">
                        ${isRecoil ? `
                            <a href="${DISCORD_URL}" target="_blank" rel="noopener noreferrer" class="sv-plan-pill sv-plan-pill-free">
                                <span class="sv-plan-name">Free 1 Day · Only Testing</span>
                                <span class="sv-plan-price sv-plan-price-free">FREE · Discord</span>
                            </a>
                        ` : ''}
                        ${variants.map((v, idx) => `
                            <button type="button" class="sv-plan-pill${idx === 0 ? ' is-selected' : ''}" data-idx="${idx}">
                                <span class="sv-plan-name">${escapeHtml(v.name)}</span>
                                <span class="sv-plan-price">${escapeHtml(formatPrice(v.price, product.currency))}</span>
                            </button>
                        `).join('')}
                    </div>
                ` : ''}

                <div class="sv-featured-cta-row">
                    <div class="sv-featured-total">
                        <span class="sv-featured-total-label">Total</span>
                        <span class="sv-featured-total-price">${escapeHtml(formatPrice(initialPrice, product.currency))}</span>
                    </div>
                    <button type="button" class="sv-shop-buy-btn sv-featured-buy-btn">Buy now</button>
                </div>
            </div>
        `;

        const pills = wrap.querySelectorAll('button.sv-plan-pill');
        const totalEl = wrap.querySelector('.sv-featured-total-price');
        const buyBtn = wrap.querySelector('.sv-featured-buy-btn');

        bindSellAuthEmbed(buyBtn, product.id, initialVariantId);

        pills.forEach((pill) => {
            pill.addEventListener('click', () => {
                selectedIdx = Number(pill.getAttribute('data-idx')) || 0;
                pills.forEach((p) => p.classList.remove('is-selected'));
                pill.classList.add('is-selected');
                const v = variants[selectedIdx];
                if (v) {
                    if (totalEl) totalEl.textContent = formatPrice(v.price, product.currency);
                    bindSellAuthEmbed(buyBtn, product.id, v.id);
                }
            });
        });

        return wrap;
    }

    function renderGrouped(grouped, activeCategory) {
        const entries = activeCategory && CATEGORY_META[activeCategory]
            ? [[activeCategory, CATEGORY_META[activeCategory]]]
            : Object.entries(CATEGORY_META);

        for (const [cat, meta] of entries) {
            const grid = document.getElementById(meta.gridId);
            const count = document.getElementById(meta.countId);
            const items = (grouped && grouped[cat]) || [];
            if (count) {
                count.textContent = items.length ? String(items.length) : 'SOON';
                count.classList.toggle('is-soon', !items.length);
            }
            if (!grid) continue;
            grid.innerHTML = '';
            grid.classList.toggle('is-single-featured', Boolean(activeCategory && items.length === 1));
            if (!items.length) {
                const msg = document.createElement('p');
                msg.className = 'sv-shop-empty';
                msg.textContent = 'Coming soon.';
                grid.appendChild(msg);
            } else if (activeCategory && items.length === 1) {
                grid.appendChild(renderFeaturedProduct(items[0]));
            } else {
                for (const item of items) {
                    grid.appendChild(renderProductCard(item));
                }
            }
        }
    }

    async function loadShop() {
        const root = document.getElementById('sv-shop-root');
        if (!root) return;
        const activeCategory = (root.getAttribute('data-category') || '').toLowerCase() || null;

        try {
            const resp = await fetch('/api/shop/products');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            if (data.shopId) shopMeta.shopId = data.shopId;
            if (data.shopUrl) shopMeta.shopUrl = data.shopUrl;

            const products = Array.isArray(data.products) ? data.products : [];

            const grouped = { tools: [], hardware: [], services: [] };
            for (const p of products) {
                const variants = Array.isArray(p.variants) ? p.variants : [];
                const isService = p.deliverablesType === 'service';
                const hasStock = isService || variants.length === 0 || variants.some((v) => v.stock == null || v.stock !== 0);
                if (!hasStock) continue;
                const cat = grouped[p.category] ? p.category : 'services';
                grouped[cat].push(p);
            }

            renderGrouped(grouped, activeCategory);
        } catch {
            renderGrouped({ tools: [], hardware: [], services: [] }, activeCategory);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', loadShop);
    } else {
        loadShop();
    }
})();
