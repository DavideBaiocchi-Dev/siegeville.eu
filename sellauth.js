const SELLAUTH_BASE = 'https://api.sellauth.com/v1';
const SHOP_FALLBACK_URL = 'https://pvvrq.mysellauth.com';

function classifyCategory(product) {
    const groupName = (product.group && product.group.name ? product.group.name : '').toLowerCase();
    const name = (product.name || '').toLowerCase();
    const text = `${groupName} ${name}`;

    if (/\b(hardware|dma|kmbox|makcu|fuser|arduino|device|board|usb|adapter)\b/.test(text)) {
        return 'hardware';
    }
    if (/\b(tool|tools|script|recoil|remote|macro|software|loader|app|bot)\b/.test(text)) {
        return 'tools';
    }
    if (/\b(service|services|boost|boosting|coaching|credits|account|carry)\b/.test(text)) {
        return 'services';
    }
    if (groupName.includes('tool')) return 'tools';
    if (groupName.includes('hardware')) return 'hardware';
    return 'services';
}

function normalizeProduct(p) {
    const variants = Array.isArray(p.variants)
        ? p.variants.map((v) => ({
              id: v.id,
              name: v.name || 'Default',
              price: v.price != null ? Number(v.price) : null,
              stock: v.stock,
          }))
        : [];
    const basePrice = p.price != null ? Number(p.price) : (variants[0]?.price ?? null);
    const images = Array.isArray(p.images) ? p.images.map((i) => i.url).filter(Boolean) : [];
    const path = p.path || String(p.id);

    return {
        id: p.id,
        name: p.name || 'Product',
        path,
        description: p.description || '',
        currency: p.currency || 'EUR',
        price: basePrice,
        variants,
        images,
        group: p.group ? p.group.name : null,
        deliverablesType: p.deliverables_type || null,
        category: classifyCategory(p),
        productUrl: `${SHOP_FALLBACK_URL}/product/${encodeURIComponent(path)}`,
    };
}

function setupSellAuth(app) {
    let cache = { ts: 0, data: null };
    const CACHE_TTL_MS = 60_000;

    app.get('/api/shop/products', async (req, res) => {
        const apiKey = process.env.SELLAUTH_API_KEY;
        const shopId = process.env.SELLAUTH_SHOP_ID;

        if (!apiKey || !shopId) {
            return res.status(503).json({ error: 'SellAuth non configurato sul server.' });
        }

        if (cache.data && Date.now() - cache.ts < CACHE_TTL_MS && !req.query.refresh) {
            return res.json(cache.data);
        }

        try {
            const resp = await fetch(`${SELLAUTH_BASE}/shops/${encodeURIComponent(shopId)}/products`, {
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    Accept: 'application/json',
                },
            });

            if (!resp.ok) {
                const text = await resp.text().catch(() => '');
                return res.status(resp.status).json({ error: `SellAuth API error (${resp.status})`, detail: text.slice(0, 200) });
            }

            const raw = await resp.json();
            const list = Array.isArray(raw) ? raw : (raw.data || []);
            const products = list
                .filter((p) => !p.visibility || p.visibility === 'public' || p.visibility === 'visible')
                .map(normalizeProduct);

            const payload = {
                shopId: Number(shopId),
                shopUrl: SHOP_FALLBACK_URL,
                products,
            };

            cache = { ts: Date.now(), data: payload };
            return res.json(payload);
        } catch (err) {
            return res.status(500).json({ error: 'Errore di connessione a SellAuth.', detail: err.message });
        }
    });

    app.post('/api/shop/checkout', async (req, res) => {
        const apiKey = process.env.SELLAUTH_API_KEY;
        const shopId = process.env.SELLAUTH_SHOP_ID;
        const { productId, variantId, quantity, path } = req.body || {};

        if (!productId) {
            return res.status(400).json({ error: 'productId mancante.' });
        }

        const fallbackUrl = path
            ? `${SHOP_FALLBACK_URL}/product/${encodeURIComponent(path)}`
            : SHOP_FALLBACK_URL;

        if (!apiKey || !shopId) {
            return res.json({ url: fallbackUrl, fallback: true });
        }

        try {
            const cartItem = {
                productId: Number(productId),
                quantity: Math.max(1, Number(quantity) || 1),
            };
            if (variantId != null) {
                cartItem.variantId = Number(variantId);
            }

            const resp = await fetch(`${SELLAUTH_BASE}/shops/${encodeURIComponent(shopId)}/checkout`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify({ cart: [cartItem] }),
            });

            const data = await resp.json().catch(() => ({}));
            const checkoutUrl = data.url || data.invoice_url;
            if (resp.ok && checkoutUrl) {
                return res.json({ url: checkoutUrl, invoice_id: data.invoice_id || null });
            }

            return res.json({ url: fallbackUrl, fallback: true });
        } catch {
            return res.json({ url: fallbackUrl, fallback: true });
        }
    });
}

module.exports = { setupSellAuth };
