// ============================================================================
// SiegeVille Remote Control: key prices and the reseller program.
//
// - Retail prices: 1 month €20, 1 year €50, lifetime €150.
// - Resellers prepay a balance (at least €200 per deposit, recorded by an
//   admin after the money arrives) and buy monthly / yearly keys at 50%.
//   Lifetime keys are not part of the reseller program.
// - Resellers must sell at exactly the retail price. If something looks wrong
//   an admin blocks the reseller and every key they ever created is suspended
//   on matrix-api in one go.
//
// Keys are real Remote tokens created on the matrix-api worker
// (POST /admin/remote), so the app checks them exactly like any other token.
// Money is always stored in euro cents (integers).
// Data lives in MongoDB; without it an in-memory store is used (dev only).
// ============================================================================
const crypto = require('crypto');

const PLANS = {
    monthly:  { id: 'monthly',  label: '1 month',  days: 30,   retail: 2000,  resellable: true },
    yearly:   { id: 'yearly',   label: '1 year',   days: 365,  retail: 5000,  resellable: true },
    lifetime: { id: 'lifetime', label: 'Lifetime', days: null, retail: 15000, resellable: false },
};
const RESELLER_SHARE = 0.5;        // resellers pay 50% of retail
const MIN_DEPOSIT = 20000;         // €200, every deposit
const MAX_KEYS_PER_ORDER = 10;
const MAX_KEYS_PER_HOUR = 60;      // brake against a stolen session draining the balance

function resellerCost(plan) {
    return Math.round(plan.retail * RESELLER_SHARE);
}

function publicPlans() {
    return Object.values(PLANS).map(p => ({
        id: p.id, label: p.label, days: p.days, retail: p.retail,
        resellable: p.resellable, resellerCost: p.resellable ? resellerCost(p) : null,
    }));
}

function cleanText(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);
}

// ----------------------------------------------------------------------------
// Storage: same interface on MongoDB and in memory
// ----------------------------------------------------------------------------
function mongoStore(db) {
    const resellers = db.collection('resellers');
    const ledger = db.collection('reseller_ledger');
    const applications = db.collection('reseller_applications');
    ledger.createIndex({ resellerId: 1, at: -1 }).catch(() => {});
    ledger.createIndex({ token: 1 }).catch(() => {});
    applications.createIndex({ status: 1, at: -1 }).catch(() => {});
    const strip = d => { if (!d) return d; const { _id, ...rest } = d; return { id: _id, ...rest }; };

    return {
        async getReseller(id) { return strip(await resellers.findOne({ _id: id })); },
        async listResellers() { return (await resellers.find({}).sort({ createdAt: -1 }).toArray()).map(strip); },
        async createReseller(doc) { const { id, ...rest } = doc; await resellers.insertOne({ _id: id, ...rest }); },
        async updateReseller(id, set) { await resellers.updateOne({ _id: id }, { $set: set }); },
        async credit(id, amount) {
            return strip(await resellers.findOneAndUpdate({ _id: id },
                { $inc: { balance: amount, deposited: amount } }, { returnDocument: 'after' }));
        },
        // Atomic: succeeds only if the reseller is active and can afford it.
        async debit(id, amount) {
            return strip(await resellers.findOneAndUpdate(
                { _id: id, status: 'active', balance: { $gte: amount } },
                { $inc: { balance: -amount, spent: amount } }, { returnDocument: 'after' }));
        },
        async refund(id, amount) {
            await resellers.updateOne({ _id: id }, { $inc: { balance: amount, spent: -amount } });
        },
        async addLedger(entry) { const { id, ...rest } = entry; await ledger.insertOne({ _id: id, ...rest }); },
        async listLedger(filter, limit) {
            return (await ledger.find(filter || {}).sort({ at: -1 }).limit(limit || 500).toArray()).map(strip);
        },
        async countKeysSince(resellerId, since) {
            return ledger.countDocuments({ resellerId, type: 'key', at: { $gte: since } });
        },
        async getApplication(id) { return strip(await applications.findOne({ _id: id })); },
        async saveApplication(doc) { const { id, ...rest } = doc; await applications.replaceOne({ _id: id }, rest, { upsert: true }); },
        async listApplications() { return (await applications.find({}).sort({ at: -1 }).limit(200).toArray()).map(strip); },
    };
}

function memoryStore() {
    const resellers = new Map(), applications = new Map(), ledger = [];
    const copy = o => (o ? JSON.parse(JSON.stringify(o)) : null);
    return {
        async getReseller(id) { return copy(resellers.get(id)); },
        async listResellers() { return [...resellers.values()].map(copy).sort((a, b) => b.createdAt - a.createdAt); },
        async createReseller(doc) { if (resellers.has(doc.id)) throw new Error('duplicate'); resellers.set(doc.id, copy(doc)); },
        async updateReseller(id, set) { const r = resellers.get(id); if (r) Object.assign(r, set); },
        async credit(id, amount) { const r = resellers.get(id); if (!r) return null; r.balance += amount; r.deposited += amount; return copy(r); },
        async debit(id, amount) {
            const r = resellers.get(id);
            if (!r || r.status !== 'active' || r.balance < amount) return null;
            r.balance -= amount; r.spent += amount; return copy(r);
        },
        async refund(id, amount) { const r = resellers.get(id); if (r) { r.balance += amount; r.spent -= amount; } },
        async addLedger(entry) { ledger.unshift(copy(entry)); },
        async listLedger(filter, limit) {
            return ledger.filter(e => Object.entries(filter || {}).every(([k, v]) => e[k] === v)).slice(0, limit || 500).map(copy);
        },
        async countKeysSince(resellerId, since) { return ledger.filter(e => e.resellerId === resellerId && e.type === 'key' && e.at >= since).length; },
        async getApplication(id) { return copy(applications.get(id)); },
        async saveApplication(doc) { applications.set(doc.id, copy(doc)); },
        async listApplications() { return [...applications.values()].map(copy).sort((a, b) => b.at - a.at); },
    };
}

// ----------------------------------------------------------------------------
// matrix-api client (the worker that owns every Remote token)
// ----------------------------------------------------------------------------
function matrixClient({ url, key, fetchImpl }) {
    const f = fetchImpl || globalThis.fetch;
    const base = String(url || '').replace(/\/+$/, '');
    async function call(path, body) {
        if (!base || !key) {
            const e = new Error('Key server not configured (MATRIX_API_URL / MATRIX_API_KEY).');
            e.status = 503; throw e;
        }
        const res = await f(base + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Api-Key': key },
            body: JSON.stringify(body),
        });
        let data = null;
        try { data = await res.json(); } catch (_) { /* empty */ }
        if (!res.ok || !data || data.ok === false) {
            const e = new Error((data && (data.msg || data.errore || data.error)) || `Key server error ${res.status}`);
            e.status = 502; throw e;
        }
        return data;
    }
    return {
        configured: Boolean(base && key),
        createKey: (nome, days) => call('/admin/remote', { nome, giorni: days == null ? 'lifetime' : days }),
        setKeyState: (token, azione) => call('/admin/remote/gestisci', { token, azione }),
    };
}

// ----------------------------------------------------------------------------
// Routes
// ----------------------------------------------------------------------------
function setupReseller(app, { getDb, getSession, isAdmin, matrix, now, requireDb }) {
    const clock = now || (() => Date.now());
    let store = null, storeIsMongo = false;
    function getStore() {
        const db = getDb && getDb();
        if (db && !storeIsMongo) { store = mongoStore(db); storeIsMongo = true; }
        // In production money must never land in memory: wait for MongoDB.
        if (!storeIsMongo && requireDb) {
            const e = new Error('Database not ready, try again in a moment.'); e.status = 503; throw e;
        }
        if (!store) store = memoryStore();
        return store;
    }

    async function requireUser(req, res, next) {
        const session = await getSession(req);
        if (!session || !session.user) return res.status(401).json({ error: 'Log in with Discord first.' });
        req.rsUser = session.user;
        req.rsAdmin = isAdmin(session);
        next();
    }
    // Everything lives on the site: only logged-in Discord users through the panel.
    function route(method, path, ...handlers) {
        app[method]('/api/reseller' + path, requireUser, ...handlers);
    }
    function requireAdminHere(req, res, next) {
        if (!req.rsAdmin) return res.status(403).json({ error: 'Admins only.' });
        next();
    }
    const wrap = fn => (req, res) => fn(req, res).catch(e => {
        console.error('Reseller error:', e);
        res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong.' });
    });

    function publicReseller(r) {
        if (!r) return null;
        return {
            id: r.id, username: r.username, globalName: r.globalName, avatar: r.avatar,
            status: r.status, blockedReason: r.blockedReason || '', balance: r.balance,
            deposited: r.deposited, spent: r.spent, keys: r.keys || 0, createdAt: r.createdAt,
            contact: r.contact || '',
        };
    }

    // Public: prices for the /remote page and the panel.
    app.get('/api/remote/plans', (req, res) => {
        res.json({ plans: publicPlans(), resellerShare: RESELLER_SHARE, minDeposit: MIN_DEPOSIT, currency: 'EUR' });
    });

    // Who am I in the reseller program?
    route('get', '/me', wrap(async (req, res) => {
        const s = getStore();
        const id = String(req.rsUser.id);
        const [reseller, application] = await Promise.all([s.getReseller(id), s.getApplication(id)]);
        const keys = reseller ? await s.listLedger({ resellerId: id }, 500) : [];
        res.json({
            user: req.rsUser, isAdmin: req.rsAdmin,
            plans: publicPlans(), minDeposit: MIN_DEPOSIT,
            reseller: publicReseller(reseller),
            application: application || null,
            ledger: keys,
            keyServer: matrix.configured,
        });
    }));

    // Apply to become a reseller (one open application per Discord account).
    route('post', '/apply', wrap(async (req, res) => {
        const s = getStore();
        const id = String(req.rsUser.id);
        if (await s.getReseller(id)) return res.status(400).json({ error: 'You are already a reseller.' });
        const prev = await s.getApplication(id);
        if (prev && prev.status === 'pending') return res.status(400).json({ error: 'Your application is already under review.' });
        if (req.body?.acceptTerms !== true) return res.status(400).json({ error: 'You must accept the reseller rules.' });
        const contact = cleanText(req.body?.contact, 80);
        const channels = cleanText(req.body?.channels, 300);
        const volume = cleanText(req.body?.volume, 60);
        if (contact.length < 2) return res.status(400).json({ error: 'Tell us how to reach you (Discord, Telegram...).' });
        if (channels.length < 5) return res.status(400).json({ error: 'Tell us where you will sell the keys.' });
        const doc = {
            id, status: 'pending', at: clock(), termsAcceptedAt: clock(),
            username: req.rsUser.username, globalName: req.rsUser.globalName || req.rsUser.username,
            avatar: req.rsUser.avatar || '', contact, channels, volume,
        };
        await s.saveApplication(doc);
        res.json({ success: true, application: doc });
    }));

    // Create keys from the prepaid balance.
    route('post', '/keys', wrap(async (req, res) => {
        const s = getStore();
        const id = String(req.rsUser.id);
        const reseller = await s.getReseller(id);
        if (!reseller) return res.status(403).json({ error: 'You are not a reseller.' });
        if (reseller.status !== 'active') return res.status(403).json({ error: 'Your reseller account is blocked.' });
        const plan = PLANS[req.body?.plan];
        if (!plan || !plan.resellable) return res.status(400).json({ error: 'Resellers can only create 1 month and 1 year keys.' });
        const qty = Number(req.body?.quantity ?? 1);
        if (!Number.isInteger(qty) || qty < 1 || qty > MAX_KEYS_PER_ORDER) {
            return res.status(400).json({ error: `Quantity must be between 1 and ${MAX_KEYS_PER_ORDER}.` });
        }
        const customer = cleanText(req.body?.customer, 40);
        if (customer.length < 2) return res.status(400).json({ error: 'Write who the key is for (customer name or Discord).' });
        const recent = await s.countKeysSince(id, clock() - 3600 * 1000);
        if (recent + qty > MAX_KEYS_PER_HOUR) {
            return res.status(429).json({ error: `Limit of ${MAX_KEYS_PER_HOUR} keys per hour reached. Contact us if you need more.` });
        }
        if (!matrix.configured) return res.status(503).json({ error: 'Key server not configured yet.' });

        const unit = resellerCost(plan);
        const total = unit * qty;
        // Take the money first (atomic), give it back for every key that fails.
        const after = await s.debit(id, total);
        if (!after) return res.status(402).json({ error: 'Balance too low. Top up with at least €200.' });

        const created = [];
        let failed = 0, lastError = '';
        for (let i = 0; i < qty; i++) {
            try {
                // matrix-api keeps 40 chars of name: "R:<reseller>:<customer>"
                const nome = cleanText(`R:${reseller.username}:${customer}`, 40);
                const out = await matrix.createKey(nome, plan.days);
                const entry = {
                    id: crypto.randomUUID(), type: 'key', resellerId: id, resellerName: reseller.username,
                    plan: plan.id, amount: -unit, retail: plan.retail, token: out.token,
                    expires: out.scade ?? null, customer, at: clock(), state: 'active',
                };
                await s.addLedger(entry);
                created.push(entry);
            } catch (e) {
                failed++; lastError = e.message;
            }
        }
        if (failed) await s.refund(id, unit * failed);
        if (created.length) {
            await s.updateReseller(id, { keys: (reseller.keys || 0) + created.length, lastKeyAt: clock() });
        }
        if (!created.length) return res.status(502).json({ error: lastError || 'Could not create the keys. You were not charged.' });
        const fresh = await s.getReseller(id);
        res.json({ success: true, keys: created, failed, balance: fresh.balance });
    }));

    // ---------------------------- Admin ----------------------------
    route('get', '/admin', requireAdminHere, wrap(async (req, res) => {
        const s = getStore();
        const [resellers, applications, ledger] = await Promise.all([
            s.listResellers(), s.listApplications(), s.listLedger({}, 300),
        ]);
        res.json({ resellers: resellers.map(publicReseller), applications, ledger, keyServer: matrix.configured });
    }));

    // Approve an application together with the first deposit.
    route('post', '/admin/approve', requireAdminHere, wrap(async (req, res) => {
        const s = getStore();
        const id = cleanText(req.body?.id, 32);
        const amount = Math.round(Number(req.body?.amount) * 100);
        const app_ = await s.getApplication(id);
        if (!app_ || app_.status !== 'pending') return res.status(404).json({ error: 'No pending application for this user.' });
        if (!(amount >= MIN_DEPOSIT)) return res.status(400).json({ error: 'The first deposit must be at least €200.' });
        if (await s.getReseller(id)) return res.status(400).json({ error: 'Already a reseller.' });
        await s.createReseller({
            id, username: app_.username, globalName: app_.globalName, avatar: app_.avatar, contact: app_.contact,
            status: 'active', balance: 0, deposited: 0, spent: 0, keys: 0, createdAt: clock(),
            termsAcceptedAt: app_.termsAcceptedAt,
        });
        await s.credit(id, amount);
        await s.addLedger({ id: crypto.randomUUID(), type: 'deposit', resellerId: id, resellerName: app_.username,
            amount, note: cleanText(req.body?.note, 120) || 'First deposit', at: clock(), by: req.rsUser.username });
        await s.saveApplication({ ...app_, status: 'approved', decidedAt: clock(), decidedBy: req.rsUser.username });
        res.json({ success: true });
    }));

    route('post', '/admin/reject', requireAdminHere, wrap(async (req, res) => {
        const s = getStore();
        const id = cleanText(req.body?.id, 32);
        const app_ = await s.getApplication(id);
        if (!app_ || app_.status !== 'pending') return res.status(404).json({ error: 'No pending application for this user.' });
        await s.saveApplication({ ...app_, status: 'rejected', reason: cleanText(req.body?.reason, 200),
            decidedAt: clock(), decidedBy: req.rsUser.username });
        res.json({ success: true });
    }));

    // Record a top-up the reseller has already paid.
    route('post', '/admin/deposit', requireAdminHere, wrap(async (req, res) => {
        const s = getStore();
        const id = cleanText(req.body?.id, 32);
        const amount = Math.round(Number(req.body?.amount) * 100);
        const r = await s.getReseller(id);
        if (!r) return res.status(404).json({ error: 'Reseller not found.' });
        if (!(amount >= MIN_DEPOSIT)) return res.status(400).json({ error: 'Every deposit must be at least €200.' });
        const after = await s.credit(id, amount);
        await s.addLedger({ id: crypto.randomUUID(), type: 'deposit', resellerId: id, resellerName: r.username,
            amount, note: cleanText(req.body?.note, 120) || 'Top-up', at: clock(), by: req.rsUser.username });
        res.json({ success: true, balance: after.balance });
    }));

    // Block: the reseller can no longer create keys and EVERY key they made is suspended.
    // Unblock: the reseller is active again and their keys are reactivated.
    async function setBlocked(req, res, blocked) {
        const s = getStore();
        const id = cleanText(req.body?.id, 32);
        const r = await s.getReseller(id);
        if (!r) return res.status(404).json({ error: 'Reseller not found.' });
        const reason = cleanText(req.body?.reason, 200);
        if (blocked && reason.length < 3) return res.status(400).json({ error: 'Write why you are blocking this reseller.' });
        await s.updateReseller(id, blocked
            ? { status: 'blocked', blockedReason: reason, blockedAt: clock(), blockedBy: req.rsUser.username }
            : { status: 'active', blockedReason: '', unblockedAt: clock() });

        const keys = (await s.listLedger({ resellerId: id, type: 'key' }, 100000)).filter(k => k.token);
        let changed = 0, failed = 0;
        for (const k of keys) {
            try { await matrix.setKeyState(k.token, blocked ? 'sospendi' : 'riattiva'); changed++; }
            catch (e) { failed++; }
        }
        await s.addLedger({ id: crypto.randomUUID(), type: blocked ? 'block' : 'unblock', resellerId: id,
            resellerName: r.username, amount: 0, note: blocked ? reason : 'Unblocked',
            keysChanged: changed, keysFailed: failed, at: clock(), by: req.rsUser.username });
        res.json({ success: true, keys: keys.length, changed, failed });
    }
    route('post', '/admin/block', requireAdminHere, wrap((req, res) => setBlocked(req, res, true)));
    route('post', '/admin/unblock', requireAdminHere, wrap((req, res) => setBlocked(req, res, false)));

    return { getStore };
}

module.exports = { setupReseller, matrixClient, memoryStore, PLANS, RESELLER_SHARE, MIN_DEPOSIT, resellerCost, publicPlans };
