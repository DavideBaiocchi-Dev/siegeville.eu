// ============================================================================
// Player name search + head-to-head matchups
//
// 1. Name archive: the Supercell API can only look players up by tag, so every
//    player the site sees (searches, battle logs, top players, clan rosters) is
//    stored as name -> tag, which makes "search by name" possible.
// 2. Card matchups: every 1v1 battle the site sees is turned into card-vs-card
//    results (when card A faced card B, how often did A's side win). From that
//    we estimate how one deck does against another, which enemy cards are the
//    biggest threat and which of your cards matter most.
// 3. Game plan: a small hand-written counter table turns the two decks into
//    concrete advice ("keep Cannon for their Hog Rider").
// ============================================================================

const { parseBattleTime } = require('./decks');

const NAME_TTL_DAYS = 180;
const SEEN_TTL_DAYS = 40;
const FLUSH_MS = 60 * 1000;
const PRIOR = 12; // virtual games at 50% for each card pair (smoothing)

/* ---------------------------------------------------------------------------
   Card knowledge (API card names)
   --------------------------------------------------------------------------- */
const BUILDINGS = ['Cannon', 'Tesla', 'Inferno Tower', 'Bomb Tower', 'Goblin Cage', 'Tombstone', 'Goblin Hut', 'Furnace', 'Barbarian Hut'];
const TANK_KILLERS = ['Inferno Tower', 'Inferno Dragon', 'Mini P.E.K.K.A', 'P.E.K.K.A', 'Hunter', 'Mighty Miner', 'Prince', 'Elite Barbarians', 'Barbarians', 'Minion Horde', 'Skeleton Army', 'Goblin Cage', 'Lumberjack', 'Golden Knight', 'Fisherman'];
const SMALL_SPELLS = ['The Log', 'Zap', 'Arrows', 'Barbarian Barrel', 'Giant Snowball', 'Royal Delivery', 'Tornado', 'Electro Spirit', 'Vines'];
const BIG_SPELLS = ['Fireball', 'Poison', 'Rocket', 'Lightning', 'Earthquake', 'Freeze', 'Void'];
const AIR_DEFENSE = ['Musketeer', 'Minions', 'Minion Horde', 'Mega Minion', 'Bats', 'Archers', 'Wizard', 'Ice Wizard', 'Electro Wizard', 'Executioner', 'Baby Dragon', 'Inferno Dragon', 'Electro Dragon', 'Hunter', 'Dart Goblin', 'Firecracker', 'Princess', 'Magic Archer', 'Archer Queen', 'Tesla', 'Inferno Tower', 'Phoenix', 'Flying Machine', 'Zappies', 'Spear Goblins', 'Witch', 'Mother Witch', 'Little Prince', 'Goblin Demolisher', 'Skeleton Dragons'];
const SWARMS = ['Skeleton Army', 'Goblin Gang', 'Minion Horde', 'Bats', 'Guards', 'Barbarians', 'Royal Recruits', 'Skeleton Barrel', 'Goblin Barrel', 'Rascals', 'Goblins', 'Spear Goblins', 'Minions', 'Skeletons', 'Royal Hogs', 'Wall Breakers', 'Three Musketeers', 'Elite Barbarians', 'Goblin Hut', 'Tombstone', 'Witch', 'Night Witch', 'Graveyard', 'Goblin Drill'];
const SPLASH = ['Valkyrie', 'Baby Dragon', 'Wizard', 'Executioner', 'Bowler', 'Dark Prince', 'Mega Knight', 'Bomber', 'Bomb Tower', 'Electro Dragon', 'Firecracker', 'Magic Archer', 'Princess', 'Ice Wizard', 'Mother Witch', 'Witch', 'Giant Skeleton', 'Electro Wizard', 'Phoenix', 'Monk', 'Goblin Demolisher', 'Skeleton Dragons'];

// For each win condition: what answers it, and a short reason
const COUNTERS = {
    'Hog Rider': { answers: [...BUILDINGS, 'Tornado', 'Mini P.E.K.K.A', 'Skeleton Army', 'Guards', 'Goblin Gang', 'Barbarians', 'Mighty Miner', 'Hunter', 'Knight', 'Valkyrie'], why: 'buildings pull it, cheap swarms and Mini P.E.K.K.A shred it' },
    'Royal Hogs': { answers: [...SPLASH, 'The Log', 'Arrows', 'Zap', 'Barbarian Barrel', 'Bomb Tower', 'Tornado'], why: 'splash damage and small spells clear all four hogs' },
    'Ram Rider': { answers: [...BUILDINGS, 'Mini P.E.K.K.A', 'Skeleton Army', 'Guards', 'Barbarians', 'Knight', 'Mighty Miner', 'Hunter'], why: 'a building takes the ram, a melee troop kills it fast' },
    'Battle Ram': { answers: [...BUILDINGS, 'Skeleton Army', 'Guards', 'Barbarians', 'Knight', 'Mini P.E.K.K.A', 'Hunter', 'The Log', 'Barbarian Barrel'], why: 'cheap units or a building stop the ram before it hits' },
    'Royal Giant': { answers: ['Inferno Tower', 'Inferno Dragon', 'Mini P.E.K.K.A', 'P.E.K.K.A', 'Hunter', 'Mighty Miner', 'Barbarians', 'Minion Horde', 'Skeleton Army', 'Goblin Cage', 'Elite Barbarians', 'Fisherman'], why: 'high single-target damage melts it while it shoots the tower' },
    'Giant': { answers: TANK_KILLERS, why: 'tank killers behind your tower deal with it cheaply' },
    'Goblin Giant': { answers: TANK_KILLERS, why: 'kill the giant first, then clear the spear goblins' },
    'Electro Giant': { answers: ['Inferno Tower', 'Inferno Dragon', 'P.E.K.K.A', 'Mini P.E.K.K.A', 'Hunter', 'Mighty Miner', 'Lightning', 'Rocket', 'Barbarians', 'Elite Barbarians', 'Fisherman'], why: 'high damage single hits; avoid swarms that get zapped' },
    'Golem': { answers: TANK_KILLERS, why: 'punish the other lane when they drop it in the back' },
    'Elixir Golem': { answers: [...TANK_KILLERS, ...SPLASH], why: 'kill it fast but remember every split gives them elixir' },
    'Lava Hound': { answers: [...AIR_DEFENSE, 'Inferno Tower', 'Inferno Dragon', 'Arrows', 'Fireball'], why: 'strong anti-air for the hound, a spell for the pups' },
    'Balloon': { answers: [...AIR_DEFENSE, 'Inferno Tower', 'Inferno Dragon', 'Tesla', 'Bomb Tower'], why: 'pull it with a building and shoot it down before it connects' },
    'Graveyard': { answers: ['Poison', 'Valkyrie', 'Bowler', 'Baby Dragon', 'Wizard', 'Executioner', 'Dark Prince', 'Arrows', 'The Log', 'Monk', 'Mega Knight'], why: 'splash on top of the tower or Poison on the graveyard' },
    'Miner': { answers: ['The Log', 'Zap', 'Arrows', 'Barbarian Barrel', 'Knight', 'Valkyrie', 'Guards', 'Ice Spirit', 'Skeletons', 'Royal Delivery', 'Mighty Miner'], why: 'a cheap troop or spell on top of the tower' },
    'Goblin Barrel': { answers: ['The Log', 'Zap', 'Arrows', 'Barbarian Barrel', 'Giant Snowball', 'Royal Delivery', 'Valkyrie', 'Tornado', 'Electro Spirit', 'Bomber', 'Skeletons'], why: 'keep a small spell ready, they will throw it at the first chance' },
    'Goblin Drill': { answers: ['The Log', 'Zap', 'Arrows', 'Barbarian Barrel', 'Giant Snowball', 'Valkyrie', 'Knight', 'Guards', 'Bomber', 'Dark Prince', 'Royal Delivery'], why: 'clear the goblins and kill the drill with a troop' },
    'X-Bow': { answers: ['Earthquake', 'Rocket', 'Lightning', 'Knight', 'Ice Golem', 'Giant', 'Royal Giant', 'Golem', 'P.E.K.K.A', 'Mega Knight', 'Valkyrie', 'Royal Ghost', 'Bandit', 'Miner'], why: 'tank it with a sturdy troop and pressure the other lane' },
    'Mortar': { answers: ['Miner', 'Earthquake', 'Rocket', 'Knight', 'Ice Golem', 'Royal Ghost', 'Bandit', 'Giant', 'Hog Rider', 'Valkyrie', 'Mega Knight'], why: 'get a troop on top of it or spell it and pressure' },
    'Wall Breakers': { answers: ['The Log', 'Zap', 'Arrows', 'Barbarian Barrel', 'Giant Snowball', 'Skeletons', 'Ice Spirit', 'Electro Spirit', 'Valkyrie', 'Bomber', 'Royal Delivery'], why: 'one cheap card stops them; never leave a lane empty' },
    'Mega Knight': { answers: ['P.E.K.K.A', 'Mini P.E.K.K.A', 'Inferno Tower', 'Inferno Dragon', 'Hunter', 'Mighty Miner', 'Minion Horde', 'Minions', 'Skeleton Dragons', 'Mega Minion', 'Bats', 'Knight', 'Fisherman'], why: 'avoid dropping swarms under it; air troops or high damage beat it' },
    'P.E.K.K.A': { answers: ['Inferno Tower', 'Inferno Dragon', 'Skeleton Army', 'Guards', 'Minion Horde', 'Minions', 'Bats', 'Goblin Gang', 'Hunter', 'Mighty Miner', 'Fisherman', 'Tornado'], why: 'distract it with cheap units, it only hits one target at a time' },
    'Sparky': { answers: ['Zap', 'Electro Spirit', 'Electro Wizard', 'Lightning', 'Rocket', 'Freeze', 'Minions', 'Skeleton Army', 'Goblin Gang', 'Guards', 'Bats', 'Electro Dragon', 'Zappies'], why: 'reset its charge or swarm it' },
    'Skeleton Barrel': { answers: [...AIR_DEFENSE, 'The Log', 'Zap', 'Arrows', 'Barbarian Barrel'], why: 'shoot the barrel in the air, then clear the skeletons' },
    'Three Musketeers': { answers: ['Fireball', 'Lightning', 'Rocket', 'Poison', 'Valkyrie', 'Bowler', 'Mega Knight', 'Dark Prince', 'Executioner', 'Bomber'], why: 'a big spell on two of them is a huge trade' },
    'Giant Skeleton': { answers: ['Tornado', 'Inferno Tower', 'Inferno Dragon', 'Mini P.E.K.K.A', 'Hunter', 'Minion Horde', 'Minions', 'Bats', 'Mega Minion'], why: 'kill it away from your tower so the bomb lands harmlessly' },
    'Royal Recruits': { answers: [...SPLASH, 'Poison', 'Arrows', 'Fireball'], why: 'splash damage beats the split' },
    'Lumberjack': { answers: ['Knight', 'Valkyrie', 'Mini P.E.K.K.A', 'Guards', 'Skeleton Army', 'Tesla', 'Cannon', 'Bomb Tower', 'Mighty Miner', 'Hunter'], why: 'kill it on your side, watch out for the rage it drops' },
    'Bandit': { answers: ['The Log', 'Knight', 'Valkyrie', 'Mini P.E.K.K.A', 'Guards', 'Skeletons', 'Ice Spirit', 'Cannon', 'Tesla', 'Barbarian Barrel'], why: 'wait for the dash, then hit it while it is visible' },
    'Prince': { answers: ['Skeleton Army', 'Guards', 'Goblin Gang', 'Skeletons', 'Ice Spirit', ...BUILDINGS, 'Mini P.E.K.K.A', 'Knight', 'Barbarians'], why: 'cheap units reset the charge' },
    'Dark Prince': { answers: ['Mini P.E.K.K.A', 'Knight', 'Barbarians', 'Guards', 'Valkyrie', 'Hunter', 'Minions', 'Mega Minion', ...BUILDINGS], why: 'a sturdy melee troop wins the trade' }
};

const WIN_CONDITION_LIST = Object.keys(COUNTERS);

function cardKey(c) { return String(c.id || c.name); }
function logit(p) { const q = Math.min(0.97, Math.max(0.03, p)); return Math.log(q / (1 - q)); }
function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

function isOneVsOne(b) {
    if (!b || b.team?.length !== 1 || b.opponent?.length !== 1) return false;
    const mode = String(b.gameMode?.name || '');
    if (/draft|mirror|clone|touchdown|heist|sudden|rage|triple|elixir|2v2|double|pick|mega ?deck|showdown|duel/i.test(mode)) return false;
    const a = b.team[0].cards, o = b.opponent[0].cards;
    return Array.isArray(a) && Array.isArray(o) && a.length === 8 && o.length === 8;
}

// Card level as "how far from max", independent of rarity and level cap changes
function levelGap(cards) {
    const list = (cards || []).filter(c => typeof c.level === 'number' && typeof c.maxLevel === 'number');
    if (!list.length) return null;
    return list.reduce((s, c) => s + (c.level - c.maxLevel), 0) / list.length;
}

function avgElixir(cards) {
    const list = (cards || []).map(c => c.elixirCost).filter(v => typeof v === 'number');
    return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
}

function createInsights({ getDb }) {
    /* ------------------------------ storage ------------------------------ */
    const pairs = new Map();      // "a|b" -> { g, w }  (a's side won w of g games where a faced b)
    const cards = new Map();      // key -> { g, w, name }
    const cardNames = new Map();  // key -> name
    const pendingPairs = new Map();
    const pendingCards = new Map();
    const seen = new Set();
    let totalBattles = 0;

    const names = new Map();      // tag -> entry (memory fallback / write buffer)
    const pendingNames = new Map();

    let loaded = false;
    let indexesReady = false;
    const startedAt = Date.now();
    let early = []; // battles that arrive before the database is connected

    function cols() {
        const db = getDb();
        if (!db) return null;
        const c = {
            names: db.collection('player_names'),
            pairs: db.collection('card_pairs'),
            cards: db.collection('card_stats'),
            seen: db.collection('seen_battles'),
            meta: db.collection('insights_meta')
        };
        if (!indexesReady) {
            indexesReady = true;
            c.names.createIndex({ nameLower: 1 }).catch(() => {});
            c.names.createIndex({ seenAt: 1 }, { expireAfterSeconds: NAME_TTL_DAYS * 86400 }).catch(() => {});
            c.seen.createIndex({ at: 1 }, { expireAfterSeconds: SEEN_TTL_DAYS * 86400 }).catch(() => {});
        }
        return c;
    }

    async function load() {
        if (loaded) return;
        const c = cols();
        if (!c) return;
        loaded = true;
        try {
            const [p, cs, meta] = await Promise.all([
                c.pairs.find({}).toArray(),
                c.cards.find({}).toArray(),
                c.meta.findOne({ _id: 'totals' })
            ]);
            p.forEach(d => pairs.set(d._id, { g: d.g || 0, w: d.w || 0 }));
            cs.forEach(d => { cards.set(d._id, { g: d.g || 0, w: d.w || 0 }); if (d.name) cardNames.set(d._id, d.name); });
            totalBattles = meta?.battles || 0;
            console.log(`✓ Matchup data loaded: ${totalBattles} battles, ${pairs.size} card pairs`);
            if (early.length) { const list = early; early = []; ingest(list).catch(() => {}); }
        } catch (e) {
            loaded = false;
            console.error('Matchup data load failed:', e.message);
        }
    }

    /* ---------------------------- name archive ---------------------------- */
    function rememberName(tag, name, extra = {}) {
        if (!tag || !name) return;
        const clean = String(tag).replace('#', '').toUpperCase();
        const entry = {
            tag: clean,
            name: String(name).slice(0, 40),
            nameLower: String(name).toLowerCase().slice(0, 40),
            trophies: typeof extra.trophies === 'number' ? extra.trophies : (names.get(clean)?.trophies ?? null),
            clan: extra.clan || names.get(clean)?.clan || '',
            seenAt: new Date()
        };
        names.set(clean, entry);
        pendingNames.set(clean, entry);
        if (names.size > 20000) names.delete(names.keys().next().value);
    }

    function rememberPlayer(p) {
        if (!p) return;
        rememberName(p.tag, p.name, { trophies: p.trophies, clan: p.clan?.name });
    }

    function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

    async function searchNames(q, limit = 10) {
        const needle = String(q || '').trim().toLowerCase().slice(0, 30);
        if (needle.length < 2) return [];
        const c = cols();
        let found = [];
        if (c) {
            try {
                const prefix = await c.names.find({ nameLower: { $regex: '^' + escapeRegex(needle) } })
                    .sort({ trophies: -1 }).limit(limit).toArray();
                found = prefix;
                if (found.length < limit) {
                    const more = await c.names.find({ nameLower: { $regex: escapeRegex(needle) }, _id: { $nin: found.map(f => f._id) } })
                        .sort({ trophies: -1 }).limit(limit - found.length).toArray();
                    found = found.concat(more);
                }
            } catch (e) { console.error('Name search failed:', e.message); }
        }
        // Include not-yet-flushed / memory-only names
        const have = new Set(found.map(f => f._id || f.tag));
        for (const e of names.values()) {
            if (found.length >= limit * 2) break;
            if (!have.has(e.tag) && e.nameLower.includes(needle)) found.push(e);
        }
        return found
            .map(f => ({ tag: f._id || f.tag, name: f.name, trophies: f.trophies, clan: f.clan || '' }))
            .sort((a, b) => {
                const ap = a.name.toLowerCase().startsWith(needle) ? 1 : 0, bp = b.name.toLowerCase().startsWith(needle) ? 1 : 0;
                return bp - ap || (b.trophies || 0) - (a.trophies || 0);
            })
            .slice(0, limit);
    }

    /* --------------------------- battle ingestion -------------------------- */
    function battleKey(b) {
        const tags = [b.team[0].tag, b.opponent[0].tag].sort().join('|');
        return `${b.battleTime}|${tags}`;
    }

    function addTo(map, key, win, name) {
        const e = map.get(key) || { g: 0, w: 0 };
        e.g++; if (win) e.w++;
        if (name) e.name = name;
        map.set(key, e);
    }

    function countBattle(b) {
        const A = b.team[0], B = b.opponent[0];
        const ac = A.crowns || 0, bc = B.crowns || 0;
        if (ac === bc) return;
        const aWon = ac > bc;
        for (const [me, them, won] of [[A, B, aWon], [B, A, !aWon]]) {
            for (const x of me.cards) {
                const kx = cardKey(x);
                cardNames.set(kx, x.name);
                addTo(cards, kx, won); addTo(pendingCards, kx, won, x.name);
                for (const y of them.cards) {
                    const k = `${kx}|${cardKey(y)}`;
                    addTo(pairs, k, won); addTo(pendingPairs, k, won);
                }
            }
        }
        totalBattles++;
    }

    // Battles from any battle log the site fetches
    async function ingest(battles) {
        if (!Array.isArray(battles) || !battles.length) return;
        await load();
        // Wait (briefly) for the database so restarts don't count the same battles twice
        if (!loaded && Date.now() - startedAt < 60000) {
            if (early.length < 20000) early.push(...battles);
            return;
        }
        const fresh = [];
        for (const b of battles) {
            if (!b?.team?.[0] || !b?.opponent?.[0]) continue;
            // names of everyone in the battle
            for (const p of [...(b.team || []), ...(b.opponent || [])]) rememberName(p.tag, p.name, { clan: p.clan?.name, trophies: p.startingTrophies });
            if (!isOneVsOne(b)) continue;
            const key = battleKey(b);
            if (seen.has(key)) continue;
            seen.add(key);
            fresh.push({ key, b });
        }
        if (seen.size > 300000) seen.clear();
        if (!fresh.length) return;

        // Skip battles already counted before a restart
        const c = cols();
        let toCount = fresh;
        if (c) {
            try {
                const already = await c.seen.find({ _id: { $in: fresh.map(f => f.key) } }, { projection: { _id: 1 } }).toArray();
                const skip = new Set(already.map(d => d._id));
                toCount = fresh.filter(f => !skip.has(f.key));
                if (toCount.length) {
                    await c.seen.insertMany(toCount.map(f => ({ _id: f.key, at: parseBattleTime(f.b.battleTime) || new Date() })), { ordered: false }).catch(() => {});
                }
            } catch (_) {}
        }
        toCount.forEach(f => countBattle(f.b));
    }

    async function flush() {
        const c = cols();
        if (!c) return;
        try {
            if (pendingNames.size) {
                const ops = [...pendingNames.values()].map(e => ({
                    updateOne: {
                        filter: { _id: e.tag },
                        update: { $set: { name: e.name, nameLower: e.nameLower, seenAt: e.seenAt, ...(e.trophies != null ? { trophies: e.trophies } : {}), ...(e.clan ? { clan: e.clan } : {}) } },
                        upsert: true
                    }
                }));
                pendingNames.clear();
                for (let i = 0; i < ops.length; i += 1000) await c.names.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
            }
            if (pendingPairs.size) {
                const ops = [...pendingPairs.entries()].map(([k, v]) => ({ updateOne: { filter: { _id: k }, update: { $inc: { g: v.g, w: v.w } }, upsert: true } }));
                pendingPairs.clear();
                for (let i = 0; i < ops.length; i += 2000) await c.pairs.bulkWrite(ops.slice(i, i + 2000), { ordered: false });
            }
            if (pendingCards.size) {
                const ops = [...pendingCards.entries()].map(([k, v]) => ({ updateOne: { filter: { _id: k }, update: { $inc: { g: v.g, w: v.w }, $set: { name: v.name } }, upsert: true } }));
                pendingCards.clear();
                await c.cards.bulkWrite(ops, { ordered: false });
                await c.meta.updateOne({ _id: 'totals' }, { $set: { battles: totalBattles, at: new Date() } }, { upsert: true });
            }
        } catch (e) {
            console.error('Matchup flush failed:', e.message);
        }
    }

    function start() {
        setTimeout(load, 3000).unref?.();
        // No database after a minute (local dev): use memory only
        setTimeout(() => { if (!loaded && early.length) { const list = early; early = []; ingest(list).catch(() => {}); } }, 61000).unref?.();
        setInterval(flush, FLUSH_MS).unref?.();
    }

    /* ------------------------------ matchup -------------------------------- */
    function pairRate(a, b) {
        const e = pairs.get(`${cardKey(a)}|${cardKey(b)}`) || { g: 0, w: 0 };
        return { p: (e.w + PRIOR * 0.5) / (e.g + PRIOR), g: e.g };
    }

    function recentForm(battles) {
        const list = (battles || []).filter(b => b.team?.[0] && b.opponent?.[0]).slice(0, 25);
        let w = 0, l = 0, streak = 0, streakType = null, streakOpen = true;
        for (const b of list) { // newest first
            const r = (b.team[0].crowns || 0) > (b.opponent[0].crowns || 0) ? 'W' : (b.team[0].crowns || 0) < (b.opponent[0].crowns || 0) ? 'L' : 'D';
            if (r === 'W') w++; else if (r === 'L') l++;
            if (streakType === null) { streakType = r; streak = 1; }
            else if (streakOpen && r === streakType) streak++;
            else streakOpen = false;
        }
        return { games: w + l, wins: w, losses: l, rate: w + l ? w / (w + l) : 0.5, streak, streakType };
    }

    // In their recent losses, which cards did the winners use (vs. in their wins)?
    function nemesisCards(battles) {
        const inLoss = new Map(), inWin = new Map();
        let losses = 0, wins = 0;
        for (const b of (battles || []).slice(0, 25)) {
            if (!b.team?.[0] || !b.opponent?.[0]) continue;
            const r = (b.team[0].crowns || 0) - (b.opponent[0].crowns || 0);
            if (!r) continue;
            const target = r < 0 ? inLoss : inWin;
            if (r < 0) losses++; else wins++;
            for (const c of b.opponent[0].cards || []) target.set(c.name, (target.get(c.name) || 0) + 1);
        }
        return { inLoss, inWin, losses, wins };
    }

    function matchup({ me, myBattles, them, theirBattles }) {
        const myDeck = me?.currentDeck || [];
        const theirDeck = them?.currentDeck || [];
        if (myDeck.length !== 8 || theirDeck.length !== 8) return { error: 'Both players need a full current deck.' };

        // 1. Deck vs deck from card pair data
        let sumLogit = 0, n = 0, dataGames = 0;
        const myCardScore = new Map(), theirCardScore = new Map();
        for (const a of myDeck) {
            for (const b of theirDeck) {
                const { p, g } = pairRate(a, b);
                const l = logit(p);
                sumLogit += l; n++; dataGames += g;
                myCardScore.set(a.name, (myCardScore.get(a.name) || { s: 0, g: 0 }));
                theirCardScore.set(b.name, (theirCardScore.get(b.name) || { s: 0, g: 0 }));
                myCardScore.get(a.name).s += l; myCardScore.get(a.name).g += g;
                theirCardScore.get(b.name).s -= l; theirCardScore.get(b.name).g += g;
            }
        }
        const deckLogit = n ? sumLogit / n : 0;
        // The average of 64 pair effects is pulled toward 50%: scale it back up a little, capped
        const deckEffect = Math.max(-1.4, Math.min(1.4, deckLogit * 1.6));

        // 2. Card levels
        const myGap = levelGap(myDeck), theirGap = levelGap(theirDeck);
        const levelDiff = myGap != null && theirGap != null ? myGap - theirGap : 0;
        const levelEffect = Math.max(-2, Math.min(2, levelDiff * 0.55));

        // 3. Recent form
        const myForm = recentForm(myBattles), theirForm = recentForm(theirBattles);
        const smooth = f => (f.wins + 3) / (f.games + 6);
        const formEffect = 0.45 * (logit(smooth(myForm)) - logit(smooth(theirForm)));

        // 4. Trophies (skill proxy), small effect
        const trophyDiff = (me.trophies || 0) - (them.trophies || 0);
        const trophyEffect = Math.max(-0.4, Math.min(0.4, trophyDiff / 2500));

        const total = deckEffect + levelEffect + formEffect + trophyEffect;
        const winChance = Math.round(Math.min(0.9, Math.max(0.1, sigmoid(total))) * 100);

        const confidence = dataGames > 6000 ? 'high' : dataGames > 1200 ? 'medium' : 'low';
        const pct = (l) => Math.round(sigmoid(l) * 100);

        const findCard = (deck, name) => deck.find(c => c.name === name);
        const threats = [...theirCardScore.entries()]
            .map(([name, v]) => ({ card: findCard(theirDeck, name), score: v.s / 8, games: v.g }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 3)
            .map(t => ({ ...slimCard(t.card), rate: pct(t.score), games: t.games }));
        const keyCards = [...myCardScore.entries()]
            .map(([name, v]) => ({ card: findCard(myDeck, name), score: v.s / 8, games: v.g }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 3)
            .map(t => ({ ...slimCard(t.card), rate: pct(t.score), games: t.games }));

        // 5. Game plan
        const tips = gamePlan(myDeck, theirDeck);

        // 6. What has beaten them lately, and do you have it
        const nem = nemesisCards(theirBattles);
        const myNames = new Set(myDeck.map(c => c.name));
        const weakSpots = [...nem.inLoss.entries()]
            .map(([name, count]) => ({ name, count, lift: count / Math.max(1, nem.losses) - (nem.inWin.get(name) || 0) / Math.max(1, nem.wins) }))
            .filter(x => x.count >= 2 && x.lift > 0.15)
            .sort((a, b) => b.lift - a.lift)
            .slice(0, 6)
            .map(x => ({ name: x.name, count: x.count, youHaveIt: myNames.has(x.name) }));

        // 7. Have these two already played each other?
        const theirTag = String(them.tag || '');
        const h2h = (myBattles || []).filter(b => b.opponent?.[0]?.tag === theirTag);
        const h2hWins = h2h.filter(b => (b.team[0].crowns || 0) > (b.opponent[0].crowns || 0)).length;

        return {
            winChance,
            confidence,
            dataBattles: totalBattles,
            factors: {
                deck: pct(deckEffect),
                levels: { mine: myGap, theirs: theirGap, diff: Math.round(levelDiff * 10) / 10 },
                form: { mine: Math.round(myForm.rate * 100), theirs: Math.round(theirForm.rate * 100), myGames: myForm.games, theirGames: theirForm.games },
                trophies: { mine: me.trophies || 0, theirs: them.trophies || 0 },
                elixir: { mine: round1(avgElixir(myDeck)), theirs: round1(avgElixir(theirDeck)) }
            },
            threats,
            keyCards,
            tips,
            weakSpots,
            headToHead: { games: h2h.length, wins: h2hWins, losses: h2h.length - h2hWins },
            myDeck: myDeck.map(slimCard),
            theirDeck: theirDeck.map(slimCard)
        };
    }

    function round1(v) { return v == null ? null : Math.round(v * 10) / 10; }

    function slimCard(c) {
        if (!c) return null;
        const evo = (c.evolutionLevel || 0) > 0;
        return {
            name: c.name,
            elixir: c.elixirCost ?? null,
            level: typeof c.level === 'number' && typeof c.maxLevel === 'number' ? c.level - c.maxLevel : null,
            evo,
            icon: (evo && c.iconUrls?.evolutionMedium) || c.iconUrls?.medium || ''
        };
    }

    // Each tip is a template + values so the site can translate it:
    //   tpl: English sentence with {a} {b} (card lists) and {x} {y} (numbers/names)
    //   aJoin/bJoin: how to join list items ('or', 'and', ',')
    function gamePlan(myDeck, theirDeck) {
        const mine = myDeck.map(c => c.name);
        const theirs = theirDeck.map(c => c.name);
        const has = (list, name) => list.includes(name);
        const tips = [];

        // Answers to each of their win conditions
        for (const wc of WIN_CONDITION_LIST) {
            if (!has(theirs, wc)) continue;
            const answers = [...new Set(COUNTERS[wc].answers.filter(a => has(mine, a)))].slice(0, 3);
            if (answers.length) {
                tips.push({ kind: 'answer', tpl: 'Save {a} for their {b}.', a: answers, aJoin: 'or', b: [wc], why: COUNTERS[wc].why });
            } else {
                tips.push({ kind: 'warning', tpl: 'You have no clean answer to {b}: defend it with several cheap cards and pressure the other lane.', a: [], b: [wc], why: COUNTERS[wc].why });
            }
        }

        // Their swarms vs your small spells
        const theirSwarms = theirs.filter(n => SWARMS.includes(n));
        const mySmall = mine.filter(n => SMALL_SPELLS.includes(n));
        if (theirSwarms.length >= 3 && mySmall.length) {
            tips.push({ kind: 'spell', tpl: "Don't waste {a}: they have {b} to bait it out.", a: [mySmall[0]], b: theirSwarms.slice(0, 3), bJoin: ',' });
        }
        if (theirSwarms.length >= 3 && !mySmall.length && !mine.some(n => SPLASH.includes(n))) {
            tips.push({ kind: 'warning', tpl: 'They play many swarm cards ({b}) and you have no small spell or splash troop: place your troops so they defend together.', a: [], b: theirSwarms.slice(0, 3), bJoin: ',' });
        }

        // Air threat vs your anti-air
        const airCards = ['Lava Hound', 'Balloon', 'Skeleton Barrel', 'Phoenix', 'Electro Dragon', 'Inferno Dragon', 'Baby Dragon', 'Minion Horde', 'Mega Minion'].filter(n => has(theirs, n));
        const myAir = mine.filter(n => AIR_DEFENSE.includes(n));
        if (airCards.length >= 2 && myAir.length <= 2) {
            tips.push(myAir.length
                ? { kind: 'warning', tpl: 'Their deck is air-heavy ({b}) and you have few anti-air cards: keep {a} for the air push.', a: myAir.slice(0, 2), aJoin: 'and', b: airCards.slice(0, 3), bJoin: ',' }
                : { kind: 'warning', tpl: 'Their deck is air-heavy ({b}) and you have no anti-air troops: your towers will have to do the work, defend early.', a: [], b: airCards.slice(0, 3), bJoin: ',' });
        }

        // Their big spells vs your fragile ranged troops
        const theirBig = theirs.filter(n => BIG_SPELLS.includes(n));
        const myFragile = mine.filter(n => ['Musketeer', 'Wizard', 'Witch', 'Executioner', 'Princess', 'Dart Goblin', 'Magic Archer', 'Archer Queen', 'Firecracker', 'Three Musketeers', 'Sparky', 'Electro Wizard', 'Ice Wizard', 'Hunter', 'Mother Witch'].includes(n));
        if (theirBig.length && myFragile.length >= 2) {
            tips.push({ kind: 'spell', tpl: "They carry {b}: don't place {a} close together.", a: myFragile.slice(0, 2), aJoin: 'and', b: theirBig, bJoin: 'and' });
        }

        // Elixir tempo
        const me = avgElixir(myDeck), them = avgElixir(theirDeck);
        if (me != null && them != null) {
            if (them - me >= 0.6) tips.push({ kind: 'tempo', tpl: 'Their deck is heavy ({x} vs your {y} elixir): when they drop a big card in the back, punish the other lane.', a: [], b: [], x: them.toFixed(1), y: me.toFixed(1) });
            else if (me - them >= 0.6) tips.push({ kind: 'tempo', tpl: 'Their deck cycles faster ({x} vs your {y} elixir): defend first and build one strong push in double elixir.', a: [], b: [], x: them.toFixed(1), y: me.toFixed(1) });
        }

        // Their buildings vs your building-targeting win condition
        const theirBuildings = theirs.filter(n => BUILDINGS.includes(n) || n === 'X-Bow' || n === 'Mortar');
        const myTargeters = mine.filter(n => ['Hog Rider', 'Giant', 'Royal Giant', 'Golem', 'Balloon', 'Goblin Giant', 'Electro Giant', 'Ram Rider', 'Battle Ram', 'Elixir Golem', 'Lava Hound', 'Royal Hogs', 'Wall Breakers'].includes(n));
        if (theirBuildings.length && myTargeters.length) {
            tips.push({ kind: 'tempo', tpl: 'They defend with {b}: wait until it is used or out of cycle before sending {a}.', a: [myTargeters[0]], b: [theirBuildings[0]] });
        }

        return tips.slice(0, 6);
    }

    // Opponent card without "your" account: their deck, form and weak spots
    function scout({ them, theirBattles }) {
        const deck = them?.currentDeck || [];
        const form = recentForm(theirBattles);
        const nem = nemesisCards(theirBattles);
        const weakSpots = [...nem.inLoss.entries()]
            .map(([name, count]) => ({ name, count, lift: count / Math.max(1, nem.losses) - (nem.inWin.get(name) || 0) / Math.max(1, nem.wins) }))
            .filter(x => x.count >= 2 && x.lift > 0.15)
            .sort((a, b) => b.lift - a.lift)
            .slice(0, 6)
            .map(x => ({ name: x.name, count: x.count }));
        const names = deck.map(c => c.name);
        const winConditions = WIN_CONDITION_LIST.filter(w => names.includes(w))
            .map(w => ({ name: w, answers: [...new Set(COUNTERS[w].answers)].slice(0, 6), why: COUNTERS[w].why }));
        // How often their current deck appears in their recent games
        const key = names.slice().sort().join('|');
        const sameDeck = (theirBattles || []).slice(0, 25).filter(b => (b.team?.[0]?.cards || []).map(c => c.name).sort().join('|') === key).length;
        return {
            deck: deck.map(slimCard),
            elixir: round1(avgElixir(deck)),
            levelGap: levelGap(deck),
            form: { wins: form.wins, losses: form.losses, rate: Math.round(form.rate * 100), streak: form.streak, streakType: form.streakType },
            weakSpots,
            winConditions,
            deckGamesRecent: sameDeck
        };
    }

    return { start, ingest, rememberPlayer, scout, rememberName, searchNames, matchup, flush, stats: () => ({ battles: totalBattles, pairs: pairs.size, names: names.size }) };
}

module.exports = { createInsights };
