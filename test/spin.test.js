const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { setupSpin, draw, PRIZES, TOTAL_WEIGHT } = require('../spin');
const RushCore = require('../public/rush-core');

const OLD_ID = '334786851460087808';   // Discord account from 2017
const STAFF_ID = '334786851460087809';
const START = 1_800_000_000_000;      // the test clock
const NEW_ID = String((BigInt(START - 86400000) - 1420070400000n) << 22n); // created 1 day before

// A bot that plays Crown Rush with the real rules: aims at the hole of the next wall,
// grabs crowns when there is time. Used to prove every level can be won, and to make valid runs.
function botRun(seed) {
    const w = RushCore.newWorld(seed, false), samples = [];
    while (!w.over && w.tick < 120 * 60 * 5) {
        if (w.tick % RushCore.INPUT_EVERY === 0) {
            // a wall counts until the rider is fully past it (walls are .5 deep)
            const walls = w.objs.filter(o => o.type === 'wall' && o.d + 0.5 > -0.15);
            let aim = w.target;
            if (walls.length) {
                const dNear = Math.min(...walls.map(o => o.d));
                const row = walls.filter(o => Math.abs(o.d - dNear) < 1e-9);
                let lo = -RushCore.EDGE, hi = RushCore.EDGE;
                row.filter(o => !o.pillar).forEach(o => { if (o.x0 <= -RushCore.EDGE + 1e-9) lo = o.x1; else hi = o.x0; });
                aim = (lo + hi) / 2;
                const pil = row.find(o => o.pillar);
                if (pil) aim = (pil.x0 - lo > hi - pil.x1) ? (lo + pil.x0) / 2 : (pil.x1 + hi) / 2;
                const crown = w.objs.find(o => o.type === 'crown' && o.d > 0 && o.d < dNear - 0.3);
                if (crown && dNear > 2.2 && Math.abs(crown.x - aim) < 0.9) aim = crown.x;
            }
            samples.push(Math.round(Math.max(-1.3, Math.min(1.3, aim)) * 100));
        }
        RushCore.step(w, samples[samples.length - 1] / 100);
    }
    return { samples, won: w.won, ticks: w.tick, crowns: w.crowns };
}

function harness(opts = {}) {
    let clock = START;
    const app = express();
    app.use(express.json());
    setupSpin(app, {
        getDb: () => null,
        getSession: async req => req.headers['x-user'] ? { user: { id: req.headers['x-user'], username: 'u' + req.headers['x-user'].slice(-3) } } : null,
        isAdmin: s => s.user.id === STAFF_ID,
        now: () => clock,
        rand: opts.rand,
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
    const advance = ms => { clock += ms; };
    // A real run: the server picks the seed, a bot plays it for real, time passes as played, then claim.
    const play = async user => {
        const r = await call(user, '/api/game/start', {});
        if (r.status !== 200) return r;
        const run = botRun(r.body.seed);
        advance(run.ticks * RushCore.TICK * 1000 + 500);
        return call(user, '/api/spin', { runId: r.body.runId, inputs: RushCore.encodeInputs(run.samples) });
    };
    return { call, advance, play, close: () => server.close() };
}

test('10 prizes: everything but discounts is 0.0000000001%, 10% off now and then, 5% off the rest', () => {
    assert.strictEqual(PRIZES.length, 10);
    assert.strictEqual(TOTAL_WEIGHT, 1000000000000);
    for (const p of PRIZES.filter(p => p.kind !== 'discount')) assert.strictEqual(p.weight / TOTAL_WEIGHT, 1e-12, p.id);
    const w = Object.fromEntries(PRIZES.map(p => [p.id, p.weight]));
    assert.strictEqual(w.off10 / TOTAL_WEIGHT, 0.04);
    assert.ok(w.off5 / TOTAL_WEIGHT > 0.959);
    assert.ok(PRIZES.every(p => p.weight > 0));               // nothing listed is impossible
});

test('draw maps every random number to the right prize, and skips prizes already won once', () => {
    const order = ['princess', 'boost1k', 'boost10k', 'lifetime', 'vb9000', 'website', 'month', 'vb4500'];
    order.forEach((id, i) => assert.strictEqual(draw(() => i).id, id));
    assert.strictEqual(draw(() => 8).id, 'off10');
    assert.strictEqual(draw(() => 40000000007).id, 'off10');
    assert.strictEqual(draw(() => 40000000008).id, 'off5');
    assert.strictEqual(draw(() => 999999999999).id, 'off5');
    assert.notStrictEqual(draw(() => 5, ['website']).id, 'website');
});
test('real draws over 200k chests stay close to the odds', () => {
    const n = 200000, count = {};
    for (let i = 0; i < n; i++) { const p = draw().id; count[p] = (count[p] || 0) + 1; }
    assert.ok(Math.abs(count.off5 / n - 0.96) < 0.004);
    assert.ok(Math.abs(count.off10 / n - 0.04) < 0.004);
    assert.strictEqual(Object.keys(count).filter(k => k !== 'off5' && k !== 'off10').length, 0); // nothing free in 200k chests
});

test('the free website can be won only once, ever', async () => {
    const h = harness({ rand: () => 5 });                      // always draws the website if available
    try {
        const a = await h.play(OLD_ID);
        assert.strictEqual(a.body.prize.id, 'website');
        const list = await h.call(null, '/api/spin/prizes');
        assert.strictEqual(list.body.prizes.find(p => p.id === 'website').gone, true);
        const b = await h.play(STAFF_ID);                      // someone else, same lucky number
        assert.notStrictEqual(b.body.prize.id, 'website');
    } finally { h.close(); }
});
test('no prize without a real run on the server', async () => {
    const h = harness();
    try {
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', {})).status, 400);
        const r = await h.call(OLD_ID, '/api/game/start', {});
        h.advance(3000); // too fast to have collected 30 crowns
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: r.body.runId })).status, 400);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: 'made-up' })).status, 400);
    } finally { h.close(); }
});

test('login needed, new accounts blocked', async () => {
    const h = harness();
    try {
        assert.strictEqual((await h.call(null, '/api/game/start', {})).status, 401);
        assert.strictEqual((await h.play(NEW_ID)).status, 403);
    } finally { h.close(); }
});

test('3 chests a day: keep the 1st and the day is over', async () => {
    const h = harness();
    try {
        const first = await h.play(OLD_ID);
        assert.strictEqual(first.status, 200);
        assert.strictEqual(first.body.code, null);          // nothing given yet: keep or play again
        assert.strictEqual(first.body.day.left, 2);
        const kept = await h.call(OLD_ID, '/api/spin/keep', {});
        assert.match(kept.body.code.code, /^SV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
        assert.strictEqual(kept.body.code.prize, first.body.prize.id);
        assert.strictEqual(kept.body.day.done, true);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin/keep', {})).status, 400);
        assert.strictEqual((await h.play(OLD_ID)).status, 429);
        h.advance(24 * 3600 * 1000);
        assert.strictEqual((await h.play(OLD_ID)).status, 200);
    } finally { h.close(); }
});

test('play again twice: earlier prizes are given up, the 3rd chest is final', async () => {
    const seq = [3, 999999999999, 8]; // lifetime key, 5% off, 10% off
    const h = harness({ rand: () => seq.shift() });
    try {
        const one = await h.play(OLD_ID);
        assert.strictEqual(one.body.prize.id, 'lifetime');
        const two = await h.play(OLD_ID);                    // gave up the lifetime key
        assert.strictEqual(two.body.prize.id, 'off5');
        assert.strictEqual(two.body.day.left, 1);
        const three = await h.play(OLD_ID);
        assert.strictEqual(three.body.prize.id, 'off10');
        assert.strictEqual(three.body.final, true);
        assert.strictEqual(three.body.code.prize, 'off10');  // last chest: kept automatically
        assert.strictEqual((await h.play(OLD_ID)).status, 429);
        const me = await h.call(OLD_ID, '/api/spin/me');
        assert.deepStrictEqual(me.body.codes.map(c => c.prize), ['off10']);
    } finally { h.close(); }
});

test('a prize left waiting is given when the day ends', async () => {
    const h = harness();
    try {
        const one = await h.play(OLD_ID);
        h.advance(24 * 3600 * 1000 + 1);
        const me = await h.call(OLD_ID, '/api/spin/me');
        assert.deepStrictEqual(me.body.codes.map(c => c.prize), [one.body.prize.id]);
        assert.strictEqual(me.body.day.left, 3);
    } finally { h.close(); }
});
test('staff can check and redeem a code once; players cannot', async () => {
    const h = harness({ rand: () => 0 });
    try {
        const won = await h.play(OLD_ID);
        assert.strictEqual(won.body.prize.id, 'princess');
        const code = (await h.call(OLD_ID, '/api/spin/keep', {})).body.code.code;
        assert.strictEqual((await h.call(OLD_ID, '/api/spin/admin/redeem', { code })).status, 403);
        const look = await h.call(STAFF_ID, '/api/spin/admin/code?code=' + code);
        assert.strictEqual(look.body.code.userId, OLD_ID);
        assert.strictEqual((await h.call(STAFF_ID, '/api/spin/admin/redeem', { code })).status, 200);
        assert.strictEqual((await h.call(STAFF_ID, '/api/spin/admin/redeem', { code })).status, 400);
    } finally { h.close(); }
});

test('codes expire after 30 days', async () => {
    const h = harness();
    try {
        await h.play(OLD_ID);
        const code = (await h.call(OLD_ID, '/api/spin/keep', {})).body.code.code;
        h.advance(31 * 24 * 3600 * 1000);
        const r = await h.call(STAFF_ID, '/api/spin/admin/redeem', { code });
        assert.strictEqual(r.status, 400);
        assert.match(r.body.error, /expired/i);
    } finally { h.close(); }
});

test('the prize list API does not reveal the odds', async () => {
    const h = harness();
    try {
        const r = await h.call(null, '/api/spin/prizes');
        assert.strictEqual(r.body.prizes.length, 10);
        assert.ok(r.body.prizes.every(p => !('chance' in p) && !('weight' in p)));
    } finally { h.close(); }
});

test('every level can be won: a bot reaches 30 crowns on 40 different seeds', () => {
    for (let s = 1; s <= 40; s++) {
        const r = botRun(s * 7919);
        assert.ok(r.won, 'seed ' + s + ' lost with ' + r.crowns + ' crowns');
        assert.ok(r.ticks * RushCore.TICK > 12, 'a perfect run still lasts more than 12 s');
    }
});

test('anti-cheat: fake, crashed, borrowed, sped-up and replayed runs win nothing', async () => {
    const h = harness();
    try {
        // inputs that crash into the first wall
        let r = await h.call(OLD_ID, '/api/game/start', {});
        const still = Array(3000).fill(130);
        h.advance(60000);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: r.body.runId, inputs: RushCore.encodeInputs(still) })).status, 400);

        // a winning run recorded on another seed
        r = await h.call(OLD_ID, '/api/game/start', {});
        const other = botRun((r.body.seed + 1) >>> 0);
        h.advance(other.ticks * 20);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: r.body.runId, inputs: RushCore.encodeInputs(other.samples) })).status, 400);

        // the right run, but claimed faster than it can be played (speed hack)
        r = await h.call(OLD_ID, '/api/game/start', {});
        const good = botRun(r.body.seed);
        h.advance(good.ticks * RushCore.TICK * 1000 * 0.7);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: r.body.runId, inputs: RushCore.encodeInputs(good.samples) })).status, 400);
        // ...and the same run cannot be sent again
        h.advance(60000);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: r.body.runId, inputs: RushCore.encodeInputs(good.samples) })).status, 400);

        // garbage input
        r = await h.call(OLD_ID, '/api/game/start', {});
        h.advance(60000);
        assert.strictEqual((await h.call(OLD_ID, '/api/spin', { runId: r.body.runId, inputs: 'zzzz,<script>' })).status, 400);

        // starting runs too fast
        await h.call(OLD_ID, '/api/game/start', {});
        assert.strictEqual((await h.call(OLD_ID, '/api/game/start', {})).status, 429);

        // none of this used up today's prize
        h.advance(2000);
        assert.strictEqual((await h.play(OLD_ID)).status, 200);
    } finally { h.close(); }
});