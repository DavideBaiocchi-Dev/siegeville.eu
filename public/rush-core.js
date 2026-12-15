/* Crown Rush game rules, shared by the page (public/rush.html) and the server (spin.js).
 *
 * Everything here is deterministic: same seed + same inputs = same run, in any
 * browser and in Node. The page plays with this code and records the input; the
 * server replays the same input with the same code before giving any prize, so
 * an edited page, a fake score or a direct API call cannot win.
 *
 * Fixed step: 120 ticks per second. Input (where the finger wants the rider) is
 * sampled every INPUT_EVERY ticks and held in between, so it is cheap to send.
 * Only + - * / min max are used: no Math.random, sin or pow in the rules. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.RushCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    var TICK = 1 / 120;           // 120 steps per second: smooth on 120 Hz phones and monitors
    var INPUT_EVERY = 4;          // 30 input samples per second
    var GOAL = 30;
    var FAR = 14;                 // walls and crowns are born at this depth
    var EDGE = 1.55, PW = .17, PMAX = 1.3;
    var MAX_TICKS = 120 * 60 * 5; // a run longer than 5 minutes is not accepted

    // Small seeded PRNG (mulberry32): fast, same numbers everywhere.
    function rng(seed) {
        var a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            var t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // Difficulty by seconds survived: hard but fair.
    function diff(t) {
        return {
            speed: Math.min(22, 8.5 + t * .28),
            gapW: Math.max(.62, 1.3 - t * .015),
            spacing: Math.max(3.4, 6 - t * .055),
            shift: Math.min(1.2, .6 + t * .016),
            split: t > 20 ? Math.min(.35, (t - 20) * .012) : 0,
        };
    }

    function newWorld(seed, idle) {
        return {
            seed: seed >>> 0, rand: rng(seed), idle: Boolean(idle),
            tick: 0, t: 0, dist: 0, speed: 7.5, crowns: 0,
            px: 0, target: 0, objs: [], spawnD: 2, gap: 0, rows: 0, rowsSinceCrown: 0,
            over: false, won: false,
        };
    }

    function clampX(x) { return Math.max(-PMAX, Math.min(PMAX, x)); }

    function spawnRow(w, d) {
        var r = w.rand, k = diff(w.t), gw = w.idle ? 1.4 : k.gapW;
        // The new hole is always within reach of the previous one, so every run can be won.
        var lim = EDGE - gw / 2 - .05;
        var g = Math.max(-lim, Math.min(lim, w.gap + (r() * 2 - 1) * k.shift));
        w.gap = g; w.rows++;
        var left = g - gw / 2, right = g + gw / 2;
        if (left > -EDGE + .02) w.objs.push({ type: 'wall', x0: -EDGE, x1: left, d: d });
        if (right < EDGE - .02) w.objs.push({ type: 'wall', x0: right, x1: EDGE, d: d });
        if (r() < k.split && gw > .9) w.objs.push({ type: 'wall', x0: g - .07, x1: g + .07, d: d, pillar: true });
        var crownChance = .5 + (w.rowsSinceCrown > 2 ? .4 : 0);
        if (r() < crownChance) {
            var risky = w.t > 8 && r() < .38;
            var side = r() < .5 ? -1 : 1, off = r(), jitter = r();
            var cx = risky ? g + side * (.45 + off * .5) : g + (jitter - .5) * gw * .4;
            cx = clampX(cx);
            var n = r() < .2 ? 2 : 1;
            for (var c = 0; c < n; c++) w.objs.push({ type: 'crown', x: cx, d: d + (risky ? k.spacing * .5 : 1) + c * .8, spin: r() * 6 });
            w.rowsSinceCrown = 0;
        } else w.rowsSinceCrown++;
    }

    /* One fixed step. `target` is where the player wants to be (-1.3..1.3).
     * Returns the events of this tick: { crown: [x...], crash: bool, win: bool }. */
    function step(w, target) {
        var ev = { crown: [], crash: false, win: false };
        if (w.over) return ev;
        var dt = TICK;
        w.tick++;
        w.t += dt;
        var k = diff(w.t);
        w.speed = w.idle ? 3 : k.speed;
        var adv = w.speed * dt;
        w.dist += adv;
        w.spawnD -= adv;
        while (w.spawnD <= 0) { spawnRow(w, FAR + w.spawnD); w.spawnD += w.idle ? 4.5 : k.spacing; }
        for (var j = 0; j < w.objs.length; j++) w.objs[j].d -= adv;

        w.target = clampX(target);
        w.px += (w.target - w.px) * Math.min(1, dt * 22);

        for (var i = w.objs.length - 1; i >= 0; i--) {
            var o = w.objs[i];
            if (o.d < -1.2) { w.objs.splice(i, 1); continue; }
            if (w.idle) continue;
            if (o.type === 'wall') {
                if (o.d > .12 || o.d + .5 < -.12) continue;
                if (w.px + PW > o.x0 + .02 && w.px - PW < o.x1 - .02) { w.over = true; ev.crash = true; return ev; }
                continue;
            }
            if (o.d > .45 || o.d < -.45 || Math.abs(o.x - w.px) > .34) continue;
            w.objs.splice(i, 1);
            w.crowns++;
            ev.crown.push(o.x);
            if (w.crowns >= GOAL) { w.over = true; w.won = true; ev.win = true; return ev; }
        }
        return ev;
    }

    /* Input encoding: one integer per sample, target * 100, delta from the previous
     * sample, joined as base-36 text. A 60 s run is about 2-4 KB. */
    function encodeInputs(samples) {
        var out = [], prev = 0;
        for (var i = 0; i < samples.length; i++) { out.push((samples[i] - prev).toString(36)); prev = samples[i]; }
        return out.join(',');
    }
    function decodeInputs(text) {
        if (typeof text !== 'string' || text.length > 200000) return null;
        if (!text) return [];
        var parts = text.split(','), out = [], prev = 0;
        for (var i = 0; i < parts.length; i++) {
            if (!/^-?[0-9a-z]{1,3}$/.test(parts[i])) return null;
            prev += parseInt(parts[i], 36);
            if (prev < -130 || prev > 130) return null;
            out.push(prev);
        }
        return out;
    }

    /* Server side: replay a whole run. Returns { won, crashed, crowns, ticks }. */
    function replay(seed, samples) {
        var w = newWorld(seed, false);
        var need = 0;
        while (!w.over && w.tick < MAX_TICKS) {
            var idx = Math.floor(w.tick / INPUT_EVERY);
            if (idx >= samples.length) break;   // ran out of input before the run ended
            need = idx;
            step(w, samples[idx] / 100);
        }
        return { won: w.won, crashed: w.over && !w.won, crowns: w.crowns, ticks: w.tick, used: need + 1 };
    }

    return {
        TICK: TICK, INPUT_EVERY: INPUT_EVERY, GOAL: GOAL, FAR: FAR, EDGE: EDGE, PW: PW, PMAX: PMAX,
        rng: rng, diff: diff, newWorld: newWorld, step: step,
        encodeInputs: encodeInputs, decodeInputs: decodeInputs, replay: replay,
    };
}));
