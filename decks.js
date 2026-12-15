// ============================================================================
// Live decks built from real battles of the top Path of Legends players.
// Refreshed every 30 minutes in the background; the homepage reads the cache.
//   - leaderboardDecks: the deck each top player used in their latest battle
//   - metaDecks: the decks with the best results across all those battles
// ============================================================================

const REFRESH_MS = 30 * 60 * 1000;
const TOP_PLAYERS = 50;
const CONCURRENCY = 8;
const EXTRA_LOGS = 60; // opponents' battle logs read per refresh, for matchup data

// Cards that usually define what a deck is "about"
const WIN_CONDITIONS = [
    'Hog Rider', 'Golem', 'Lava Hound', 'X-Bow', 'Mortar', 'Royal Giant', 'Giant', 'Electro Giant',
    'Goblin Giant', 'Elixir Golem', 'Graveyard', 'Miner', 'Goblin Barrel', 'Goblin Drill', 'Balloon',
    'Royal Hogs', 'Ram Rider', 'Battle Ram', 'Wall Breakers', 'Three Musketeers', 'Sparky',
    'Giant Skeleton', 'Skeleton Barrel', 'P.E.K.K.A', 'Mega Knight', 'Royal Recruits', 'Lumberjack', 'Bandit'
];

function parseBattleTime(s) {
    // "20261010T200000.000Z" -> Date
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(s || '');
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

function timeAgo(date) {
    if (!date) return '';
    const min = Math.max(1, Math.round((Date.now() - date.getTime()) / 60000));
    if (min < 60) return `${min}m ago`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h}h ${String(min % 60).padStart(2, '0')}m ago`;
    return `${Math.floor(h / 24)}d ago`;
}

function toCard(c) {
    const evo = (c.evolutionLevel || 0) > 0;
    return {
        id: c.id,
        name: evo ? `${c.name} (Evo)` : c.name,
        baseName: c.name,
        elixir: c.elixirCost ?? null,
        icon: (evo && c.iconUrls?.evolutionMedium) || c.iconUrls?.medium || ''
    };
}

function deckName(cards) {
    const names = cards.map(c => c.baseName);
    const wins = WIN_CONDITIONS.filter(w => names.includes(w));
    const main = wins[0] || [...cards].sort((a, b) => (b.elixir || 0) - (a.elixir || 0))[0]?.baseName || 'Deck';
    const support = wins[1]
        || [...cards].filter(c => c.baseName !== main).sort((a, b) => (b.elixir || 0) - (a.elixir || 0))[0]?.baseName;
    return support ? `${main} ${support}` : main;
}

function archetypeOf(cards) {
    const n = cards.map(c => c.baseName.toLowerCase());
    const has = (...k) => k.some(x => n.some(name => name.includes(x)));
    if (has('golem', 'lava hound', 'electro giant', 'goblin giant')) return 'Beatdown';
    if (has('x-bow', 'mortar')) return 'Siege';
    if (has('graveyard', 'miner', 'poison') && !has('hog')) return 'Control';
    if (has('goblin barrel', 'princess', 'goblin gang')) return 'Spell bait';
    if (has('hog rider', 'royal hogs', 'wall breakers')) return 'Cycle';
    if (has('battle ram', 'ram rider', 'bandit', 'royal ghost', 'p.e.k.k.a')) return 'Bridge spam';
    if (has('balloon', 'lumberjack')) return 'Air pressure';
    return 'Midrange';
}

function deckLink(cards) {
    const ids = cards.map(c => c.id).filter(Boolean);
    return ids.length === 8 ? `https://link.clashroyale.com/deck/en?deck=${ids.join(';')}` : null;
}

function avgElixir(cards) {
    const list = cards.map(c => c.elixir).filter(v => typeof v === 'number');
    return list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : null;
}

// Lower bound of the Wilson score interval: ranks decks by win rate while
// penalising decks with only a handful of games
function wilson(wins, games) {
    if (!games) return 0;
    const z = 1.64, p = wins / games;
    return (p + z * z / (2 * games) - z * Math.sqrt((p * (1 - p) + z * z / (4 * games)) / games)) / (1 + z * z / games);
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (i < items.length) {
            const idx = i++;
            try { out[idx] = await fn(items[idx], idx); } catch (_) { out[idx] = null; }
        }
    }));
    return out;
}

function createDeckService({ baseUrl, headers, hasKey, formatTag, onPlayers = () => {}, onBattles = () => {} }) {
    let cache = null;          // { players, battlesByPlayer, updatedAt }
    let refreshing = null;

    async function fetchJson(url) {
        const r = await fetch(url, { headers: headers() });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
    }

    async function refresh() {
        if (!hasKey()) return;
        if (refreshing) return refreshing;
        refreshing = (async () => {
            const data = await fetchJson(`${baseUrl}/locations/global/pathoflegend/players?limit=${TOP_PLAYERS}`);
            const players = (data.items || []).slice(0, TOP_PLAYERS);
            if (!players.length) return;
            const logs = await mapLimit(players, CONCURRENCY, p => fetchJson(`${baseUrl}/players/${formatTag(p.tag)}/battlelog`));
            const battlesByPlayer = new Map();
            players.forEach((p, i) => battlesByPlayer.set(p.tag, Array.isArray(logs[i]) ? logs[i] : []));
            cache = { players, battlesByPlayer, updatedAt: Date.now() };
            console.log(`✓ Live decks refreshed from ${players.length} top players`);
            try {
                onPlayers(players);
                for (const list of battlesByPlayer.values()) onBattles(list);
            } catch (_) {}
            // Widen the matchup data: also read the battle logs of some of their opponents
            const known = new Set(players.map(p => p.tag));
            const opponents = [];
            for (const list of battlesByPlayer.values()) {
                for (const b of list) {
                    const t = b.opponent?.[0]?.tag;
                    if (t && !known.has(t)) { known.add(t); opponents.push(t); }
                }
            }
            const sample = opponents.sort(() => Math.random() - 0.5).slice(0, EXTRA_LOGS);
            const extra = await mapLimit(sample, 4, t => fetchJson(`${baseUrl}/players/${formatTag(t)}/battlelog`));
            extra.forEach(list => { if (Array.isArray(list)) { try { onBattles(list); } catch (_) {} } });
        })().catch(e => console.error('Live decks refresh failed:', e.message)).finally(() => { refreshing = null; });
        return refreshing;
    }

    function isRanked(b) {
        return b && (b.type === 'pathOfLegend' || /ranked|pathoflegend/i.test(b.gameMode?.name || ''));
    }

    function leaderboardDecks(limit = 6) {
        if (!cache) return null;
        const out = [];
        for (const p of cache.players) {
            const battles = cache.battlesByPlayer.get(p.tag) || [];
            const last = battles.find(isRanked) || battles.find(b => b.team?.[0]?.cards?.length === 8);
            const raw = last?.team?.[0]?.cards;
            if (!raw || raw.length < 8) continue;
            const cards = raw.map(toCard);
            const rank = p.rank || out.length + 1;
            out.push({
                playerRank: rank,
                playerName: p.name,
                playerTag: p.tag,
                playerClan: p.clan?.name || 'No clan',
                lastPlayed: timeAgo(parseBattleTime(last.battleTime)),
                name: deckName(cards),
                archetype: `Path of Legends #${rank} · ${archetypeOf(cards)}`,
                avgElixir: avgElixir(cards),
                deckLink: deckLink(cards),
                cards
            });
            if (out.length >= limit) break;
        }
        return out.length ? out : null;
    }

    function metaDecks(limit = 6) {
        if (!cache) return null;
        const decks = new Map();
        const seen = new Set();
        for (const battles of cache.battlesByPlayer.values()) {
            for (const b of battles) {
                if (!isRanked(b)) continue;
                const sides = [[b.team?.[0], b.opponent?.[0]], [b.opponent?.[0], b.team?.[0]]];
                for (const [me, them] of sides) {
                    if (!me?.cards || me.cards.length !== 8 || !them) continue;
                    // The same battle appears in both players' logs: count it once per side
                    const battleKey = `${b.battleTime}|${me.tag}`;
                    if (seen.has(battleKey)) continue;
                    seen.add(battleKey);
                    const key = me.cards.map(c => `${c.id}:${(c.evolutionLevel || 0) > 0 ? 1 : 0}`).sort().join(',');
                    let d = decks.get(key);
                    if (!d) { d = { cards: me.cards.map(toCard), games: 0, wins: 0 }; decks.set(key, d); }
                    d.games++;
                    if ((me.crowns || 0) > (them.crowns || 0)) d.wins++;
                }
            }
        }
        const ranked = [...decks.values()]
            .filter(d => d.games >= 5)
            .sort((a, b) => wilson(b.wins, b.games) - wilson(a.wins, a.games) || b.games - a.games)
            .slice(0, limit);
        if (!ranked.length) return null;
        return ranked.map((d, i) => ({
            name: deckName(d.cards),
            archetype: `${archetypeOf(d.cards)} · #${i + 1} this week`,
            winRate: `${Math.round((d.wins / d.games) * 1000) / 10}%`,
            rating: `${d.games} games`,
            games: d.games,
            avgElixir: avgElixir(d.cards),
            deckLink: deckLink(d.cards),
            cards: d.cards
        }));
    }

    function start() {
        refresh();
        setInterval(refresh, REFRESH_MS).unref();
    }

    return { start, refresh, leaderboardDecks, metaDecks, updatedAt: () => cache?.updatedAt || null };
}

module.exports = { createDeckService, parseBattleTime, timeAgo, toCard, deckName, archetypeOf, avgElixir };
