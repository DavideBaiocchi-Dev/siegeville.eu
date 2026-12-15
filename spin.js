// ============================================================================
// SiegeVille Crown Rush prizes: a free mobile minigame (public/rush.html).
//
// - Free, no purchase: play forever. Up to 3 chests a day per Discord account:
//   after each chest the player keeps the prize or plays again for another one;
//   the 3rd chest is final. Only real runs count (see the anti-cheat below).
// - The result is drawn on the server (crypto.randomInt), never in the browser.
// - Every win is a one-use code (SV-XXXX-XXXX) bound to the winner's Discord
//   account, valid 30 days. Staff checks and redeems codes on the /spin page.
// - Discord accounts younger than 30 days cannot spin (stops alt farming).
// Data lives in MongoDB; without it an in-memory store is used (dev only).
// ============================================================================
const crypto = require('crypto');
const RushCore = require('./public/rush-core');

// The 10 prizes, rarest first. Weights out of 1,000,000,000,000.
// Everything that is not a discount is 0.0000000001% per chest (1 in 1,000 billion): listed and
// really winnable, but in practice it never comes out. 10% off now and then, 5% off the rest.
// The odds stay on the server: the page and the API only get names, icons and rarity.
// `once: true` = can be won a single time ever. `kind` = how the prize is delivered.
const TOTAL = 1000000000000;
const NEVER = 1; // 1 / 1e12 = 0.0000000001%
const PRIZES = [
    { id: 'princess', label: 'Princess emote',       short: 'Princess emote', icon: '👸', tier: 'jackpot', kind: 'service', weight: NEVER },
    { id: 'boost1k',  label: 'Top 1K boost',         short: 'Top 1K boost',   icon: '🏆', tier: 'legend',  kind: 'service', weight: NEVER },
    { id: 'boost10k', label: 'Top 10K boost',        short: 'Top 10K boost',  icon: '🥇', tier: 'legend',  kind: 'service', weight: NEVER },
    { id: 'lifetime', label: 'Lifetime Remote key',  short: 'Lifetime key',   icon: '♾️', tier: 'jackpot', kind: 'key',     weight: NEVER },
    { id: 'vb9000',   label: '9,000 V-Bucks',        short: '9,000 V-Bucks',  icon: '💎', tier: 'epic',    kind: 'service', weight: NEVER },
    { id: 'website',  label: 'Free website',         short: 'Free website',   icon: '🌐', tier: 'epic',    kind: 'service', weight: NEVER, once: true },
    { id: 'month',    label: '1 month Remote key',   short: '1 month key',    icon: '🔑', tier: 'epic',    kind: 'key',     weight: NEVER },
    { id: 'vb4500',   label: '4,500 V-Bucks',        short: '4,500 V-Bucks',  icon: '💰', tier: 'rare',    kind: 'service', weight: NEVER },
    { id: 'off10',    label: '10% off',              short: '10% off',        icon: '🏷️', tier: 'uncommon', kind: 'discount', weight: 40000000000 }, // 4%
    { id: 'off5',     label: '5% off',               short: '5% off',         icon: '🎟️', tier: 'common',  kind: 'discount', weight: 0 },
];
PRIZES[PRIZES.length - 1].weight = TOTAL - PRIZES.reduce((s, p) => s + p.weight, 0); // 5% off: everything else
const TOTAL_WEIGHT = PRIZES.reduce((s, p) => s + p.weight, 0);
const BIG_PRIZES = PRIZES.filter(p => p.tier !== 'common' && p.tier !== 'uncommon').map(p => p.id);
const COOLDOWN_MS = 24 * 3600 * 1000;      // a day starts at the first chest opened
const CHESTS_PER_DAY = 3;
const CODE_TTL_MS = 30 * 24 * 3600 * 1000;
const MIN_ACCOUNT_AGE_MS = 30 * 24 * 3600 * 1000;
const DISCORD_EPOCH = 1420070400000n;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// `gone`: ids that left the pool (one-time prizes already won). Their share goes to 5% off.
function draw(rand, gone) {
    const pool = PRIZES.filter(p => !(gone && gone.includes(p.id)));
    const total = pool.reduce((s, p) => s + p.weight, 0);
    const r = rand ? rand(total) : crypto.randomInt(total);
    let acc = 0;
    for (const p of pool) {
        acc += p.weight;
        if (r < acc) return p;
    }
    return pool[pool.length - 1];
}

function publicPrizes(gone) {
    // Only what can be found, never the odds.
    return PRIZES.map(p => ({ id: p.id, label: p.label, short: p.short, icon: p.icon, tier: p.tier, kind: p.kind,
        once: Boolean(p.once), gone: Boolean(gone && gone.includes(p.id)) }));
}

function makeCode() {
    const part = () => Array.from(crypto.randomBytes(4), b => ALPHABET[b % ALPHABET.length]).join('');
    return 'SV-' + part() + '-' + part();
}

function discordCreatedAt(id) {
    try { return Number((BigInt(id) >> 22n) + DISCORD_EPOCH); } catch (_) { return 0; }
}

function cleanCode(v) {
    return String(v || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20);
}

// ----------------------------------------------------------------------------
function mongoStore(db) {
    const users = db.collection('spin_users');
    const codes = db.collection('spin_codes');
    codes.createIndex({ userId: 1, at: -1 }).catch(() => {});
    codes.createIndex({ prize: 1, at: -1 }).catch(() => {});
    const strip = d => { if (!d) return d; const { _id, ...rest } = d; return { code: _id, ...rest }; };
    return {
        // The player's day: chests opened, prize waiting for a decision. Saved with a
        // revision number so two requests at the same time cannot both win.
        // One-time prizes: a unique document per prize, so only one player can ever get it.
        async onceGone() { return (await db.collection('spin_once').find({}).toArray()).map(d => d._id); },
        async claimOnce(prizeId, userId, t) {
            try { await db.collection('spin_once').insertOne({ _id: prizeId, userId, at: t }); return true; }
            catch (e) { if (e && e.code === 11000) return false; throw e; }
        },
        async getDay(userId) { return users.findOne({ _id: userId }); },
        async saveDay(userId, rev, next) {
            if (rev === null) {
                try { await users.insertOne({ _id: userId, ...next, rev: 1 }); return true; }
                catch (e) { if (e && e.code === 11000) return false; throw e; }
            }
            const r = await users.updateOne({ _id: userId, rev: rev === undefined ? { $exists: false } : rev },
                { $set: { ...next, rev: (rev || 0) + 1 } });
            return r.modifiedCount === 1;
        },
        async addCode(doc) { const { code, ...rest } = doc; await codes.insertOne({ _id: code, ...rest }); },
        async getCode(code) { return strip(await codes.findOne({ _id: code })); },
        async redeem(code, by, now) {
            return strip(await codes.findOneAndUpdate({ _id: code, usedAt: null },
                { $set: { usedAt: now, usedBy: by } }, { returnDocument: 'after' }));
        },
        async userCodes(userId) { return (await codes.find({ userId }).sort({ at: -1 }).limit(20).toArray()).map(strip); },
        async recentBig() {
            return (await codes.find({ prize: { $in: BIG_PRIZES } }).sort({ at: -1 }).limit(50).toArray()).map(strip);
        },
    };
}

function memoryStore() {
    const users = new Map(), codes = new Map(), once = new Map();
    const copy = o => (o ? JSON.parse(JSON.stringify(o)) : null);
    return {
        async onceGone() { return [...once.keys()]; },
        async claimOnce(prizeId, userId, t) { if (once.has(prizeId)) return false; once.set(prizeId, { userId, at: t }); return true; },
        async getDay(userId) { return copy(users.get(userId)); },
        async saveDay(userId, rev, next) {
            const cur = users.get(userId);
            if (rev === null ? cur : (!cur || cur.rev !== rev)) return false;
            users.set(userId, copy({ ...next, rev: (rev || 0) + 1 }));
            return true;
        },
        async addCode(doc) { codes.set(doc.code, copy(doc)); },
        async getCode(code) { return copy(codes.get(code)); },
        async redeem(code, by, now) {
            const c = codes.get(code);
            if (!c || c.usedAt) return null;
            c.usedAt = now; c.usedBy = by; return copy(c);
        },
        async userCodes(userId) { return [...codes.values()].filter(c => c.userId === userId).sort((a, b) => b.at - a.at).slice(0, 20).map(copy); },
        async recentBig() {
            return [...codes.values()].filter(c => BIG_PRIZES.includes(c.prize)).sort((a, b) => b.at - a.at).slice(0, 50).map(copy);
        },
    };
}

// ----------------------------------------------------------------------------
function setupSpin(app, { getDb, getSession, isAdmin, requireDb, now, rand, minRunMs }) {
    const clock = now || (() => Date.now());
    let store = null, storeIsMongo = false;
    function getStore() {
        const db = getDb && getDb();
        if (db && !storeIsMongo) { store = mongoStore(db); storeIsMongo = true; }
        if (!storeIsMongo && requireDb) {
            const e = new Error('Database not ready, try again in a moment.'); e.status = 503; throw e;
        }
        if (!store) store = memoryStore();
        return store;
    }
    async function requireUser(req, res, next) {
        const session = await getSession(req);
        if (!session || !session.user) return res.status(401).json({ error: 'Log in with Discord to spin.' });
        req.spUser = session.user;
        req.spAdmin = isAdmin(session);
        next();
    }
    const requireAdmin = (req, res, next) => req.spAdmin ? next() : res.status(403).json({ error: 'Admins only.' });
    const wrap = fn => (req, res) => fn(req, res).catch(e => {
        console.error('Spin error:', e);
        res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong.' });
    });
    const prizeOf = id => PRIZES.find(p => p.id === id);
    const view = c => c && ({
        code: c.code, prize: c.prize, label: (prizeOf(c.prize) || {}).label || c.prize, tier: (prizeOf(c.prize) || {}).tier,
        icon: (prizeOf(c.prize) || {}).icon, kind: (prizeOf(c.prize) || {}).kind,
        at: c.at, expiresAt: c.expiresAt, usedAt: c.usedAt || null,
        expired: !c.usedAt && c.expiresAt < clock(),
    });

    // Anti-cheat. A prize run is generated from a seed the server picks; at the end
    // the page sends its recorded input and the server replays the whole run with
    // the same rules (public/rush-core.js). No 30 crowns in the replay, no prize.
    // The run must also have lasted for real (no speed hacks) and starts are rate-limited.
    const runs = new Map(); // userId -> { id, seed, startedAt }
    const MIN_RUN_MS = minRunMs == null ? 12000 : minRunMs;
    const START_GAP_MS = 1000;
    const RUN_TTL_MS = 30 * 60 * 1000;

    app.post('/api/game/start', requireUser, wrap(async (req, res) => {
        const uid = String(req.spUser.id);
        const prev = runs.get(uid);
        if (prev && clock() - prev.startedAt < START_GAP_MS) return res.status(429).json({ error: 'Slow down.' });
        const id = crypto.randomBytes(12).toString('hex');
        const seed = crypto.randomBytes(4).readUInt32BE(0);
        runs.delete(uid);
        runs.set(uid, { id, seed, startedAt: clock() });
        if (runs.size > 5000) runs.delete(runs.keys().next().value);
        res.json({ runId: id, seed });
    }));

    function checkRun(run, body, t) {
        if (!run || run.id !== String(body?.runId || '')) return 'Finish a run first.';
        if (t - run.startedAt > RUN_TTL_MS) return 'This run expired, play again.';
        const samples = RushCore.decodeInputs(body?.inputs);
        if (!samples) return 'Run data not valid.';
        const r = RushCore.replay(run.seed, samples);
        if (!r.won) return 'Run not valid.';
        const playedMs = r.ticks * RushCore.TICK * 1000;
        // The real time since the start must cover the played time (5% slack for timers).
        if (t - run.startedAt < Math.max(MIN_RUN_MS, playedMs * .95)) return 'Run not valid.';
        return null;
    }

    app.get('/api/spin/prizes', wrap(async (req, res) => {
        let gone = [];
        try { gone = await getStore().onceGone(); } catch (_) { /* db not ready: show all */ }
        res.json({ prizes: publicPrizes(gone), chestsPerDay: CHESTS_PER_DAY, codeDays: CODE_TTL_MS / 86400000 });
    }));

    // ---- The player's day: up to 3 chests, keep or play again ----
    // Day record: { windowStart, chests, kept, pending: { prize, at } | null, rev }.
    // The 24 h window starts at the first chest. A prize left waiting when the
    // window ends is given to the player automatically.
    async function issue(s, userId, username, prizeId, t) {
        const doc = { code: makeCode(), prize: prizeId, userId, username, at: t, expiresAt: t + CODE_TTL_MS, usedAt: null };
        await s.addCode(doc);
        return doc;
    }
    async function loadDay(s, userId, username, t) {
        const raw = await s.getDay(userId);
        const rev = raw ? raw.rev : null;
        let day = raw ? { windowStart: raw.windowStart || 0, chests: raw.chests || 0, kept: Boolean(raw.kept), pending: raw.pending || null } : null;
        // Records from the old one-spin version: that day counts as done.
        if (raw && raw.windowStart == null && raw.lastSpinAt) day = { windowStart: raw.lastSpinAt, chests: CHESTS_PER_DAY, kept: true, pending: null };
        if (!day) day = { windowStart: 0, chests: 0, kept: false, pending: null };
        if (day.windowStart && t >= day.windowStart + COOLDOWN_MS) {
            if (day.pending) {
                const saved = await s.saveDay(userId, rev, { windowStart: 0, chests: 0, kept: false, pending: null });
                if (saved) await issue(s, userId, username, day.pending.prize, t);
                return loadDay(s, userId, username, t);
            }
            day = { windowStart: 0, chests: 0, kept: false, pending: null };
        }
        return { rev, day };
    }
    function dayView(day) {
        const p = day.pending && prizeOf(day.pending.prize);
        return {
            max: CHESTS_PER_DAY, used: day.chests, left: Math.max(0, CHESTS_PER_DAY - day.chests),
            done: day.kept || day.chests >= CHESTS_PER_DAY,
            nextAt: day.windowStart ? day.windowStart + COOLDOWN_MS : 0,
            pending: p ? { id: p.id, label: p.label, short: p.short, icon: p.icon, tier: p.tier, kind: p.kind } : null,
        };
    }

    app.get('/api/spin/me', requireUser, wrap(async (req, res) => {
        const s = getStore();
        const id = String(req.spUser.id), t = clock();
        const { day } = await loadDay(s, id, req.spUser.username, t);
        res.json({
            user: req.spUser, isAdmin: req.spAdmin,
            day: dayView(day),
            tooNew: discordCreatedAt(id) > t - MIN_ACCOUNT_AGE_MS,
            codes: (await s.userCodes(id)).map(view),
        });
    }));

    // Open a chest after a run the server has replayed and found valid.
    app.post('/api/spin', requireUser, wrap(async (req, res) => {
        const s = getStore();
        const id = String(req.spUser.id);
        if (discordCreatedAt(id) > clock() - MIN_ACCOUNT_AGE_MS) {
            return res.status(403).json({ error: 'Your Discord account must be at least 30 days old to win prizes.' });
        }
        const t = clock();
        const run = runs.get(id);
        const bad = checkRun(run, req.body, t);
        if (run && run.id === String(req.body?.runId || '')) runs.delete(id); // one claim per run, valid or not
        if (bad) {
            if (bad === 'Run not valid.') console.warn('Crown Rush: rejected run from', id, req.spUser.username);
            return res.status(400).json({ error: bad });
        }
        const { rev, day } = await loadDay(s, id, req.spUser.username, t);
        if (day.kept || day.chests >= CHESTS_PER_DAY) {
            return res.status(429).json({ error: 'No chests left today.', day: dayView(day) });
        }
        let prize = draw(rand, await s.onceGone());
        // One-time prize: whoever draws it first takes it out of the pool for everyone.
        if (prize.once && !(await s.claimOnce(prize.id, id, t))) prize = PRIZES[PRIZES.length - 1];
        const chests = day.chests + 1;
        const final = chests >= CHESTS_PER_DAY;
        // A prize still waiting is given up: the player chose to play again.
        const next = { windowStart: day.windowStart || t, chests, kept: final, pending: final ? null : { prize: prize.id, at: t } };
        if (!(await s.saveDay(id, rev, next))) return res.status(409).json({ error: 'Try again.' });
        const code = final ? await issue(s, id, req.spUser.username, prize.id, t) : null;
        res.json({ prize: { id: prize.id, label: prize.label, short: prize.short, icon: prize.icon, tier: prize.tier, kind: prize.kind }, final, code: code ? view(code) : null, day: dayView(next) });
    }));

    // Keep the prize of the last chest: the day is over, the code is created.
    app.post('/api/spin/keep', requireUser, wrap(async (req, res) => {
        const s = getStore();
        const id = String(req.spUser.id), t = clock();
        const { rev, day } = await loadDay(s, id, req.spUser.username, t);
        if (!day.pending) return res.status(400).json({ error: 'No prize to keep.' });
        const next = { ...day, kept: true, pending: null };
        if (!(await s.saveDay(id, rev, next))) return res.status(409).json({ error: 'Try again.' });
        const code = await issue(s, id, req.spUser.username, day.pending.prize, t);
        res.json({ code: view(code), day: dayView(next) });
    }));
    // Staff: check a code before giving the discount or the key.
    app.get('/api/spin/admin/code', requireUser, requireAdmin, wrap(async (req, res) => {
        const c = await getStore().getCode(cleanCode(req.query.code));
        if (!c) return res.status(404).json({ error: 'Code not found.' });
        res.json({ code: { ...view(c), userId: c.userId, username: c.username, usedBy: c.usedBy || null } });
    }));

    app.post('/api/spin/admin/redeem', requireUser, requireAdmin, wrap(async (req, res) => {
        const s = getStore();
        const code = cleanCode(req.body?.code);
        const c = await s.getCode(code);
        if (!c) return res.status(404).json({ error: 'Code not found.' });
        if (c.usedAt) return res.status(400).json({ error: 'Code already used.' });
        if (c.expiresAt < clock()) return res.status(400).json({ error: 'Code expired.' });
        const done = await s.redeem(code, req.spUser.username, clock());
        if (!done) return res.status(400).json({ error: 'Code already used.' });
        res.json({ success: true, code: view(done) });
    }));

    app.get('/api/spin/admin/recent', requireUser, requireAdmin, wrap(async (req, res) => {
        res.json({ wins: (await getStore().recentBig()).map(c => ({ ...view(c), username: c.username, userId: c.userId })) });
    }));
}

module.exports = { setupSpin, draw, PRIZES, TOTAL_WEIGHT, discordCreatedAt, memoryStore };
