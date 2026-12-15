const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { setupReseller, resellerCost, PLANS } = require('../reseller');

// Fake login: the "x-user" header is the Discord id, "admin" is an admin.
function harness() {
    const keys = new Map();
    let n = 0, failNext = 0;
    const matrix = {
        configured: true,
        async createKey(nome, days) {
            if (failNext > 0) { failNext--; throw new Error('down'); }
            const token = 'MX-TEST-' + String(++n).padStart(4, '0');
            keys.set(token, { nome, days, state: 'active' });
            return { ok: true, token, scade: days == null ? null : Date.now() + days * 86400000 };
        },
        async setKeyState(token, azione) {
            keys.get(token).state = azione === 'sospendi' ? 'suspended' : 'active';
            return { ok: true };
        },
    };
    const app = express();
    app.use(express.json());
    setupReseller(app, {
        getDb: () => null,
        getSession: async req => req.headers['x-user'] ? { user: { id: req.headers['x-user'], username: 'u' + req.headers['x-user'], avatar: '' } } : null,
        isAdmin: s => s.user.id === 'admin',
        matrix,
    });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (user, path, body) => {
        const res = await fetch(base + path, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', ...(user ? { 'x-user': user } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json() };
    };
    return { call, keys, close: () => server.close(), failOnce: k => { failNext = k; } };
}

async function makeReseller(h, id, euros) {
    await h.call(id, '/api/reseller/apply', { contact: 'disc#1', channels: 'my shop online', acceptTerms: true });
    return h.call('admin', '/api/reseller/admin/approve', { id, amount: euros });
}

test('reseller pays 50% of monthly and yearly, lifetime is not resellable', () => {
    assert.strictEqual(resellerCost(PLANS.monthly), 1000);
    assert.strictEqual(resellerCost(PLANS.yearly), 2500);
    assert.strictEqual(PLANS.lifetime.retail, 15000);
    assert.strictEqual(PLANS.lifetime.resellable, false);
});

test('first deposit must be at least â‚¬200', async () => {
    const h = harness();
    try {
        await h.call('r1', '/api/reseller/apply', { contact: 'x1', channels: 'my shop', acceptTerms: true });
        const low = await h.call('admin', '/api/reseller/admin/approve', { id: 'r1', amount: 199 });
        assert.strictEqual(low.status, 400);
        const ok = await h.call('admin', '/api/reseller/admin/approve', { id: 'r1', amount: 200 });
        assert.strictEqual(ok.status, 200);
    } finally { h.close(); }
});

test('apply requires accepting the rules and non-admins cannot approve', async () => {
    const h = harness();
    try {
        const noTerms = await h.call('r1', '/api/reseller/apply', { contact: 'x1', channels: 'my shop' });
        assert.strictEqual(noTerms.status, 400);
        await h.call('r1', '/api/reseller/apply', { contact: 'x1', channels: 'my shop', acceptTerms: true });
        const self = await h.call('r1', '/api/reseller/admin/approve', { id: 'r1', amount: 1000 });
        assert.strictEqual(self.status, 403);
        const anon = await h.call(null, '/api/reseller/me');
        assert.strictEqual(anon.status, 401);
    } finally { h.close(); }
});

test('â‚¬200 buys exactly 20 monthly keys, then the balance stops it', async () => {
    const h = harness();
    try {
        await makeReseller(h, 'r1', 200);
        for (let i = 0; i < 2; i++) {
            const r = await h.call('r1', '/api/reseller/keys', { plan: 'monthly', quantity: 10, customer: 'cust' });
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.body.keys.length, 10);
        }
        const broke = await h.call('r1', '/api/reseller/keys', { plan: 'monthly', quantity: 1, customer: 'cust' });
        assert.strictEqual(broke.status, 402);
        const me = await h.call('r1', '/api/reseller/me');
        assert.strictEqual(me.body.reseller.balance, 0);
        assert.strictEqual(me.body.reseller.keys, 20);
        assert.strictEqual(h.keys.size, 20);
        assert.strictEqual([...h.keys.values()][0].days, 30);
    } finally { h.close(); }
});

test('resellers cannot create lifetime keys', async () => {
    const h = harness();
    try {
        await makeReseller(h, 'r1', 500);
        const r = await h.call('r1', '/api/reseller/keys', { plan: 'lifetime', quantity: 1, customer: 'cust' });
        assert.strictEqual(r.status, 400);
    } finally { h.close(); }
});

test('failed keys are refunded', async () => {
    const h = harness();
    try {
        await makeReseller(h, 'r1', 200);
        h.failOnce(2);
        const r = await h.call('r1', '/api/reseller/keys', { plan: 'yearly', quantity: 3, customer: 'cust' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.keys.length, 1);
        assert.strictEqual(r.body.failed, 2);
        assert.strictEqual(r.body.balance, 20000 - 2500);
    } finally { h.close(); }
});

test('blocking suspends every key of the reseller and stops new ones', async () => {
    const h = harness();
    try {
        await makeReseller(h, 'r1', 200);
        await makeReseller(h, 'r2', 200);
        await h.call('r1', '/api/reseller/keys', { plan: 'monthly', quantity: 3, customer: 'cust-a' });
        await h.call('r2', '/api/reseller/keys', { plan: 'monthly', quantity: 2, customer: 'cust-b' });
        const b = await h.call('admin', '/api/reseller/admin/block', { id: 'r1', reason: 'sold at â‚¬10' });
        assert.strictEqual(b.body.changed, 3);
        const states = [...h.keys.values()].map(k => k.state);
        assert.deepStrictEqual(states, ['suspended', 'suspended', 'suspended', 'active', 'active']);
        const again = await h.call('r1', '/api/reseller/keys', { plan: 'monthly', quantity: 1, customer: 'cust-a' });
        assert.strictEqual(again.status, 403);
        const u = await h.call('admin', '/api/reseller/admin/unblock', { id: 'r1' });
        assert.strictEqual(u.body.changed, 3);
        assert.ok([...h.keys.values()].every(k => k.state === 'active'));
    } finally { h.close(); }
});

