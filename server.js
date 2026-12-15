require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const { setupAnalytics, clientIp } = require('./analytics');
const { setupReseller, matrixClient } = require('./reseller');
const { setupSpin } = require('./spin');
const { createInsights } = require('./insights');
const { createDeckService } = require('./decks');

const compression = require('compression');

const app = express();
app.use(compression());
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.CLASH_ROYALE_API_KEY;
const BASE_URL = 'https://api.clashroyale.com/v1';

// Behind Render/Netlify/Cloudflare the real client IP is in X-Forwarded-For
app.set('trust proxy', 1);
app.disable('x-powered-by');

// The site calls its own API from the same origin, which needs no CORS. Only the
// origins listed here (plus CORS_ORIGINS, comma-separated) may call it from
// another site, so third-party pages can't spend the Supercell API quota.
const CORS_ORIGINS = new Set([
    'https://siegeville.eu',
    'https://www.siegeville.eu',
    ...String(process.env.CORS_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean)
]);
app.use(cors({
    origin(origin, cb) {
        cb(null, !origin || CORS_ORIGINS.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
    }
}));
app.use(express.json({ limit: '20kb' }));

// Basic security headers
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    // Light CSP: blocks plugins, <base> hijacking and framing by other sites
    // without touching the many inline scripts and styles the pages rely on
    res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
});

// Tiny in-memory rate limiter (per IP, fixed window) to protect the Supercell API key
function rateLimit({ windowMs, max }) {
    const hits = new Map();
    setInterval(() => {
        const now = Date.now();
        for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
    }, windowMs).unref();
    return (req, res, next) => {
        // Real visitor IP (Cloudflare/Render headers), not the proxy's IP
        const key = clientIp(req) || 'unknown';
        const now = Date.now();
        let entry = hits.get(key);
        if (!entry || now > entry.resetAt) {
            entry = { count: 0, resetAt: now + windowMs };
            hits.set(key, entry);
        }
        entry.count++;
        if (entry.count > max) {
            res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
            return res.status(429).json({ error: 'Too many requests. Please slow down.' });
        }
        next();
    };
}
app.use('/api/', rateLimit({ windowMs: 60 * 1000, max: 120 }));
app.use('/api/player/verify/', rateLimit({ windowMs: 60 * 1000, max: 40 }));

// ============================================================================
// Cloudflare Turnstile: human check when the site opens.
// Leave the keys empty to disable it.
// ============================================================================
const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';
const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';
const TURNSTILE_ENABLED = Boolean(TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY);
const HUMAN_COOKIE = 'sv_human';
const HUMAN_TTL_MS = 24 * 60 * 60 * 1000; // ask again after 24h

function signHuman(expiresAt) {
    return crypto.createHmac('sha256', TURNSTILE_SECRET_KEY).update(`human:${expiresAt}`).digest('hex');
}

function isHumanVerified(req) {
    if (!TURNSTILE_ENABLED) return true;
    const value = getCookie(req, HUMAN_COOKIE);
    if (!value) return false;
    const [exp, sig] = value.split('.');
    const expiresAt = Number(exp);
    if (!expiresAt || Date.now() > expiresAt || !sig) return false;
    const expected = signHuman(expiresAt);
    return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

// Search engine crawlers must be able to render pages, so they skip the check
const SEARCH_BOT_UA = /Googlebot|Google-InspectionTool|bingbot|DuckDuckBot|YandexBot|Applebot|Baiduspider/i;

function requireHuman(req, res, next) {
    if (isHumanVerified(req) || SEARCH_BOT_UA.test(req.headers['user-agent'] || '')) return next();
    res.status(403).json({ error: 'Please complete the security check first.', reason: 'turnstile_required' });
}

app.get('/api/site-config', (req, res) => {
    res.json({
        turnstileSiteKey: TURNSTILE_ENABLED ? TURNSTILE_SITE_KEY : null,
        humanVerified: isHumanVerified(req) || SEARCH_BOT_UA.test(req.headers['user-agent'] || '')
    });
});

app.post('/api/turnstile/verify', async (req, res) => {
    if (!TURNSTILE_ENABLED) return res.json({ success: true });
    const token = req.body?.token;
    if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'Missing token.' });
    try {
        const params = new URLSearchParams({
            secret: TURNSTILE_SECRET_KEY.trim(),
            response: token
        });
        const cfRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: params
        });
        const data = await cfRes.json();
        if (!data.success) {
            console.warn('Turnstile rejected:', data['error-codes'] || data);
            return res.status(403).json({ error: 'Security check failed. Please try again.', details: data['error-codes'] });
        }
        const expiresAt = Date.now() + HUMAN_TTL_MS;
        res.setHeader('Set-Cookie',
            `${HUMAN_COOKIE}=${expiresAt}.${signHuman(expiresAt)}; Path=/; Max-Age=${HUMAN_TTL_MS / 1000}; SameSite=Lax; HttpOnly${process.env.NODE_ENV === 'production' || (process.env.DISCORD_REDIRECT_URI || 'https://').startsWith('https://') ? '; Secure' : ''}`
        );
        res.json({ success: true });
    } catch (e) {
        console.error('Turnstile verify error:', e);
        res.status(502).json({ error: 'Security check unavailable. Please retry.' });
    }
});

// Data endpoints require the check (ping, auth and admin stay open)
app.use(['/api/player', '/api/clan', '/api/home-overview', '/api/reviews', '/api/matchup', '/api/scout', '/api/search'], requireHuman);

// ============================================================================
// SEO: real, indexable URLs (/player/TAG, /clan/TAG, /boosting, ...) served
// with their own title/description, plus a dynamic sitemap.
// ============================================================================
const SITE_URL = 'https://siegeville.eu';
const INDEX_FILE = path.join(__dirname, 'public', 'index.html');

function escAttr(v) {
    return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const SITE_LANGS = ['en', 'it', 'ru', 'zh'];
const OG_LOCALE = { it: 'it_IT', ru: 'ru_RU', zh: 'zh_CN' };

function langUrl(lang, canonicalPath) {
    if (lang !== 'en') return SITE_URL + (canonicalPath === '/' ? `/${lang}` : `/${lang}${canonicalPath}`);
    return SITE_URL + canonicalPath;
}

function renderIndex({ title, description, canonicalPath, noindex = false, lang = 'en' }) {
    let html = fs.readFileSync(INDEX_FILE, 'utf-8');
    const url = langUrl(lang, canonicalPath);
    const t = escAttr(title), d = escAttr(description);
    html = html
        .replace(/<html lang="[^"]*">/, `<html lang="${lang === 'zh' ? 'zh-Hans' : lang}">`)
        .replace(/<title>[\s\S]*?<\/title>/, `<title>${t}</title>`)
        .replace(/(<meta name="description" content=")[^"]*(")/, `$1${d}$2`)
        .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${t}$2`)
        .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${d}$2`)
        .replace(/(<meta name="twitter:url" content=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${t}$2`)
        .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${d}$2`);
    // Language alternates for search engines
    const alternates = SITE_LANGS.map(l => `<link rel="alternate" hreflang="${l === 'zh' ? 'zh-Hans' : l}" href="${langUrl(l, canonicalPath)}">`)
        .concat(`<link rel="alternate" hreflang="x-default" href="${langUrl('en', canonicalPath)}">`).join('\n    ');
    html = html.replace(/(<link rel="canonical" href="[^"]*">)/, `$1\n    ${alternates}`);
    if (lang !== 'en') {
        html = html.replace('<meta property="og:type" content="website">', `<meta property="og:type" content="website">\n    <meta property="og:locale" content="${OG_LOCALE[lang]}">`);
    }
    if (noindex) {
        html = html.replace(/<meta name="robots" content="[^"]*">/, '<meta name="robots" content="noindex, follow">');
    }
    return html;
}

function sendPage(res, opts) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // Always revalidate, so phones never keep an old page that loads old scripts
    res.setHeader('Cache-Control', 'no-cache');
    res.send(renderIndex(opts));
}

const PAGE_META = {
    en: {
        '/': {
            title: 'SiegeVille – Clash Royale Boosting & Remote Control App',
            description: 'Clash Royale boosting by top players: Path of Legends Top 10K, 5K, 1K and Global Tournament finishes. Plus SiegeVille Remote Control, the Android app to control a phone in real time.'
        },
        '/tracker': {
            title: 'Clash Royale Tracker – Live Player Stats, Decks & Clans | SiegeVille',
            description: 'Free Clash Royale tracker: look up any player tag for live trophies, Path of Legends rank, current deck, win rate, battle log, card levels and clan stats. Plus top players and meta decks.'
        },
        '/boosting': {
            title: 'Clash Royale Boosting – Path of Legends & Global Tournament | SiegeVille',
            description: 'Clash Royale boosting by top ladder players: Path of Legends Top 10K, 5K, 1K, Global Tournament finishes and exclusive emotes. Fast, safe and tracked live.'
        },
        '/services': { title: 'Gaming Services – Gems, Passes & Subscriptions | SiegeVille', description: 'Clash Royale gems and Diamond Pass, plus gaming currencies and subscriptions, delivered by the SiegeVille team.' },
        '/reviews': { title: 'Customer Reviews | SiegeVille', description: 'Verified reviews from SiegeVille customers, published only by members with the buyer role on our Discord server.' },
        '/refunds': { title: 'Refund Policy | SiegeVille', description: 'SiegeVille refund policy for boosting and gaming services.' },
        '/privacy': { title: 'Privacy Policy | SiegeVille', description: 'How SiegeVille collects, uses and protects your data.' },
        '/terms': { title: 'Terms of Service | SiegeVille', description: 'Terms of service for SiegeVille, the Clash Royale tracker and boosting service.' }
    },
    it: {
        '/': {
            title: 'Clash Royale Tracker – Statistiche giocatori, mazzi e clan | SiegeVille',
            description: 'Tracker gratuito di Clash Royale: cerca qualsiasi tag per vedere trofei live, rango nel Percorso delle Leggende, mazzo attuale, percentuale di vittorie, battaglie, livelli delle carte e clan. In più migliori giocatori, mazzi meta e boosting.'
        },
        '/boosting': {
            title: 'Boosting Clash Royale – Percorso delle Leggende e Tornei Globali | SiegeVille',
            description: 'Boosting di Clash Royale fatto da giocatori top: Top 10K, 5K e 1K nel Percorso delle Leggende, piazzamenti nei Tornei Globali ed emote esclusive.'
        },
        '/services': { title: 'Servizi gaming – Gemme, pass e abbonamenti | SiegeVille', description: 'Gemme e Pass Diamante di Clash Royale, valute di gioco e abbonamenti, consegnati dal team SiegeVille.' },
        '/reviews': { title: 'Recensioni dei clienti | SiegeVille', description: 'Recensioni verificate dei clienti SiegeVille, pubblicate solo da chi ha il ruolo acquirente sul nostro Discord.' },
        '/refunds': { title: 'Politica di rimborso | SiegeVille', description: 'Politica di rimborso di SiegeVille per boosting e servizi gaming.' },
        '/privacy': { title: 'Privacy | SiegeVille', description: 'Come SiegeVille raccoglie, usa e protegge i tuoi dati.' },
        '/terms': { title: 'Termini di servizio | SiegeVille', description: 'Termini di servizio di SiegeVille, tracker e servizio di boosting per Clash Royale.' }
    },
    ru: {
        '/': {
            title: 'Трекер Clash Royale – статистика игроков, колоды и кланы | SiegeVille',
            description: 'Бесплатный трекер Clash Royale: введите тег любого игрока и смотрите кубки, ранг в Пути легенд, текущую колоду, процент побед, историю боёв, уровни карт и клан. А также лучшие игроки, мета-колоды и бустинг.'
        },
        '/boosting': {
            title: 'Бустинг Clash Royale – Путь легенд и Глобальный турнир | SiegeVille',
            description: 'Бустинг Clash Royale от топ-игроков: Топ 10K, 5K и 1K в Пути легенд, места в Глобальных турнирах и эксклюзивные эмодзи.'
        },
        '/services': { title: 'Игровые услуги – гемы, пропуски и подписки | SiegeVille', description: 'Гемы и Алмазный пропуск Clash Royale, игровая валюта и подписки от команды SiegeVille.' },
        '/reviews': { title: 'Отзывы клиентов | SiegeVille', description: 'Подтверждённые отзывы клиентов SiegeVille — публикуют только покупатели с ролью в нашем Discord.' },
        '/refunds': { title: 'Политика возврата | SiegeVille', description: 'Политика возврата SiegeVille для бустинга и игровых услуг.' },
        '/privacy': { title: 'Приватность | SiegeVille', description: 'Как SiegeVille собирает, использует и защищает ваши данные.' },
        '/terms': { title: 'Условия использования | SiegeVille', description: 'Условия использования SiegeVille — трекера и сервиса бустинга Clash Royale.' }
    },
    zh: {
        '/': {
            title: '皇室战争数据查询 – 玩家数据、卡组与部落 | SiegeVille',
            description: '免费的皇室战争数据查询：输入任意玩家标签，查看实时奖杯、传奇之路排名、当前卡组、胜率、对战记录、卡牌等级和部落。还有顶尖玩家、环境卡组和代练服务。'
        },
        '/boosting': {
            title: '皇室战争代练 – 传奇之路与全球锦标赛 | SiegeVille',
            description: '由顶尖玩家提供的皇室战争代练：传奇之路前 10K、5K、1K，全球锦标赛名次和专属表情。'
        },
        '/services': { title: '游戏服务 – 宝石、通行证与订阅 | SiegeVille', description: 'SiegeVille 团队提供的皇室战争宝石、钻石通行证、游戏货币和订阅服务。' },
        '/reviews': { title: '客户评价 | SiegeVille', description: 'SiegeVille 已验证客户的评价，仅限在我们 Discord 拥有买家身份组的成员发布。' },
        '/refunds': { title: '退款政策 | SiegeVille', description: 'SiegeVille 代练与游戏服务的退款政策。' },
        '/privacy': { title: '隐私政策 | SiegeVille', description: 'SiegeVille 如何收集、使用和保护你的数据。' },
        '/terms': { title: '服务条款 | SiegeVille', description: 'SiegeVille 皇室战争数据查询与代练服务的服务条款。' }
    }
};

for (const lang of SITE_LANGS) {
    const prefix = lang === 'en' ? '' : `/${lang}`;
    for (const [route, meta] of Object.entries(PAGE_META[lang])) {
        const paths = route === '/' ? (lang === 'en' ? ['/'] : [prefix, prefix + '/']) : [prefix + route];
        app.get(paths, (req, res) => sendPage(res, { ...meta, canonicalPath: route, lang }));
    }
}

// Lightweight name lookup for page titles (uses the API cache when possible)
async function lookupNameForSeo(kind, tag) {
    const cache = kind === 'player' ? playerCache : clanCache;
    const cached = getFromCache(cache, tag);
    if (cached) return kind === 'player' ? cached.player?.name : cached.clan?.name;
    if (!API_KEY) return null;
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        const r = await fetch(`${BASE_URL}/${kind === 'player' ? 'players' : 'clans'}/${formatTag(tag)}`, {
            headers: supercellHeaders(), signal: controller.signal
        });
        clearTimeout(timer);
        if (!r.ok) return null;
        const data = await r.json();
        return data.name || null;
    } catch (_) {
        return null;
    }
}

const SEO_TEXT = {
    player: {
        en: (n, t) => [`${n} (#${t}) – Clash Royale Stats, Deck & Battles | SiegeVille`, `Live Clash Royale stats for ${n} (#${t}): trophies, Path of Legends rank, current deck with elixir average, win rate, recent battles and card levels.`],
        it: (n, t) => [`${n} (#${t}) – Statistiche, mazzo e battaglie Clash Royale | SiegeVille`, `Statistiche live di ${n} (#${t}) su Clash Royale: trofei, rango nel Percorso delle Leggende, mazzo attuale, vittorie, battaglie recenti e livelli delle carte.`],
        ru: (n, t) => [`${n} (#${t}) – статистика, колода и бои Clash Royale | SiegeVille`, `Статистика ${n} (#${t}) в Clash Royale: кубки, ранг в Пути легенд, текущая колода, процент побед, последние бои и уровни карт.`],
        zh: (n, t) => [`${n} (#${t}) – 皇室战争数据、卡组与对战 | SiegeVille`, `${n} (#${t}) 的皇室战争实时数据：奖杯、传奇之路排名、当前卡组、胜率、最近对战和卡牌等级。`]
    },
    playerUnknown: {
        en: (t) => [`#${t} – Clash Royale Player Stats | SiegeVille`, `Clash Royale stats for player #${t}: trophies, current deck, battle log and card levels.`],
        it: (t) => [`#${t} – Statistiche Clash Royale | SiegeVille`, `Statistiche Clash Royale del giocatore #${t}: trofei, mazzo attuale, battaglie e livelli delle carte.`],
        ru: (t) => [`#${t} – статистика игрока Clash Royale | SiegeVille`, `Статистика игрока #${t} в Clash Royale: кубки, колода, бои и уровни карт.`],
        zh: (t) => [`#${t} – 皇室战争玩家数据 | SiegeVille`, `皇室战争玩家 #${t} 的数据：奖杯、当前卡组、对战记录和卡牌等级。`]
    },
    clan: {
        en: (n, t) => [`${n} (#${t}) – Clash Royale Clan Stats & Members | SiegeVille`, `Clash Royale clan ${n} (#${t}): clan score, members, trophies, donations and full roster with player stats.`],
        it: (n, t) => [`${n} (#${t}) – Statistiche e membri del clan | SiegeVille`, `Clan ${n} (#${t}) di Clash Royale: punteggio, membri, trofei, donazioni e statistiche di ogni giocatore.`],
        ru: (n, t) => [`${n} (#${t}) – статистика и участники клана | SiegeVille`, `Клан ${n} (#${t}) в Clash Royale: очки клана, участники, кубки, пожертвования и статистика каждого игрока.`],
        zh: (n, t) => [`${n} (#${t}) – 皇室战争部落数据与成员 | SiegeVille`, `皇室战争部落 ${n} (#${t})：部落积分、成员、奖杯、捐赠以及每位玩家的数据。`]
    },
    clanUnknown: {
        en: (t) => [`Clan #${t} – Clash Royale Clan Stats | SiegeVille`, `Clash Royale clan #${t}: clan score, members, trophies and donations.`],
        it: (t) => [`Clan #${t} – Statistiche clan Clash Royale | SiegeVille`, `Clan #${t} di Clash Royale: punteggio, membri, trofei e donazioni.`],
        ru: (t) => [`Клан #${t} – статистика клана Clash Royale | SiegeVille`, `Клан #${t} в Clash Royale: очки, участники, кубки и пожертвования.`],
        zh: (t) => [`部落 #${t} – 皇室战争部落数据 | SiegeVille`, `皇室战争部落 #${t}：积分、成员、奖杯和捐赠。`]
    }
};

function langFromPath(p) {
    const m = p.match(/^\/(it|ru|zh)\//);
    return m ? m[1] : 'en';
}

app.get(['/player/:tag', '/it/player/:tag', '/ru/player/:tag', '/zh/player/:tag'], async (req, res) => {
    const lang = langFromPath(req.path);
    const prefix = lang === 'en' ? '' : `/${lang}`;
    const tag = cleanTag(req.params.tag);
    if (!tag) return res.redirect(301, prefix || '/');
    if (req.params.tag !== tag) return res.redirect(301, `${prefix}/player/${tag}`);
    const name = await lookupNameForSeo('player', tag);
    const [title, description] = name ? SEO_TEXT.player[lang](name, tag) : SEO_TEXT.playerUnknown[lang](tag);
    sendPage(res, { title, description, canonicalPath: `/player/${tag}`, noindex: !name, lang });
});

app.get(['/clan/:tag', '/it/clan/:tag', '/ru/clan/:tag', '/zh/clan/:tag'], async (req, res) => {
    const lang = langFromPath(req.path);
    const prefix = lang === 'en' ? '' : `/${lang}`;
    const tag = cleanTag(req.params.tag);
    if (!tag) return res.redirect(301, prefix || '/');
    if (req.params.tag !== tag) return res.redirect(301, `${prefix}/clan/${tag}`);
    const name = await lookupNameForSeo('clan', tag);
    const [title, description] = name ? SEO_TEXT.clan[lang](name, tag) : SEO_TEXT.clanUnknown[lang](tag);
    sendPage(res, { title, description, canonicalPath: `/clan/${tag}`, noindex: !name, lang });
});

// Old TikTok bridge links: go straight to the TikTok profile
app.get('/out/tiktok/:handle', (req, res) => {
    const handle = String(req.params.handle || '').replace(/^@+/, '').replace(/[^A-Za-z0-9._]/g, '');
    res.redirect(302, handle ? `https://www.tiktok.com/@${handle}` : 'https://www.tiktok.com/');
});

// Brawl Stars e Rainbow Six non ci sono piu': i vecchi link portano alla home invece di un errore
app.get(/^\/(brawl|r6)(\/.*)?$/, (req, res) => res.redirect(301, '/'));

// Compare page: /compare, /compare/A, /compare/A/B
const COMPARE_FILE = path.join(__dirname, 'public', 'compare.html');
app.get(['/compare', '/compare/:a', '/compare/:a/:b'], async (req, res) => {
    const a = req.params.a ? cleanTag(req.params.a) : null;
    const b = req.params.b ? cleanTag(req.params.b) : null;
    let html = fs.readFileSync(COMPARE_FILE, 'utf-8');
    if (a && b) {
        const [na, nb] = await Promise.all([lookupNameForSeo('player', a), lookupNameForSeo('player', b)]);
        const title = escAttr(`${na || '#' + a} vs ${nb || '#' + b} – Clash Royale comparison | SiegeVille`);
        const desc = escAttr(`${na || '#' + a} vs ${nb || '#' + b}: trophies, win rate, current form and decks side by side.`);
        const url = `${SITE_URL}/compare/${a}/${b}`;
        html = html
            .replace(/<title>[\s\S]*?<\/title>/, `<title>${title}</title>`)
            .replace(/(<meta name="description" content=")[^"]*(")/, `$1${desc}$2`)
            .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
            .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
            .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${title}$2`)
            .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${desc}$2`)
            .replace(/(<meta name="twitter:url" content=")[^"]*(")/, `$1${url}$2`)
            .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${title}$2`)
            .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${desc}$2`)
            .replace('<meta name="robots" content="index, follow">', '<meta name="robots" content="noindex, follow">');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(html);
});

// App page: SiegeVille Remote Control
app.get('/remote', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'remote.html'));
});

// App page: SiegeVille Recoil (Standalone Windows App)
app.get(['/recoil', '/recoil.html'], (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'recoil.html'));
});

// Shop category pages: Tools, Hardware, Services
app.get(['/tools', '/tools.html'], (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'tools.html'));
});

app.get(['/hardware', '/hardware.html'], (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'hardware.html'));
});

app.get(['/services', '/services.html'], (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'services.html'));
});

// Crown Rush minigame (free, one prize a day, prizes as one-use codes)
app.get(['/rush', '/rush.html'], (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'rush.html'));
});

// Reseller panel for Remote Control keys (resellers and admins, Discord login)
app.get(['/reseller', '/reseller.html'], (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(path.join(__dirname, 'public', 'reseller.html'));
});

// Live scout page
app.get('/live', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'live.html'));
});

// Dynamic sitemap: main pages + current top players and clans
let sitemapCache = { xml: null, at: 0 };
app.get('/sitemap.xml', async (req, res) => {
    res.header('Content-Type', 'application/xml; charset=utf-8');
    if (sitemapCache.xml && Date.now() - sitemapCache.at < 6 * 3600 * 1000) return res.send(sitemapCache.xml);

    const today = new Date().toISOString().slice(0, 10);
    const urls = [
        { loc: '/', freq: 'daily', pri: '1.0' },
        { loc: '/boosting', freq: 'weekly', pri: '0.9' },
        { loc: '/tracker', freq: 'daily', pri: '0.7' },
        { loc: '/services', freq: 'weekly', pri: '0.8' },
        { loc: '/reviews', freq: 'weekly', pri: '0.7' },
        { loc: '/compare', freq: 'monthly', pri: '0.6' },
        { loc: '/live', freq: 'monthly', pri: '0.6' },
        { loc: '/remote', freq: 'monthly', pri: '0.6' },
        { loc: '/recoil', freq: 'monthly', pri: '0.7' },
        { loc: '/rush', freq: 'monthly', pri: '0.5' },
        { loc: '/hardware', freq: 'weekly', pri: '0.6' },
        { loc: '/refunds', freq: 'monthly', pri: '0.3' },
        { loc: '/privacy', freq: 'monthly', pri: '0.3' },
        { loc: '/terms', freq: 'monthly', pri: '0.3' }
    ];
    try {
        if (API_KEY) {
            const [pRes, cRes] = await Promise.all([
                fetch(`${BASE_URL}/locations/global/pathoflegend/players?limit=100`, { headers: supercellHeaders() }),
                fetch(`${BASE_URL}/locations/global/rankings/clans?limit=50`, { headers: supercellHeaders() })
            ]);
            if (pRes.ok) ((await pRes.json()).items || []).forEach(p => urls.push({ loc: `/player/${p.tag.replace('#', '')}`, freq: 'daily', pri: '0.6' }));
            if (cRes.ok) ((await cRes.json()).items || []).forEach(c => urls.push({ loc: `/clan/${c.tag.replace('#', '')}`, freq: 'daily', pri: '0.5' }));
        }
        const verified = typeof getAllVerifiedPlayers === 'function' ? await getAllVerifiedPlayers() : [];
        verified.forEach(p => p.tag && urls.push({ loc: `/player/${p.tag.replace('#', '')}`, freq: 'daily', pri: '0.7' }));
    } catch (e) {
        console.error('Sitemap build error:', e.message);
    }
    // Translated versions of the main pages
    ['it', 'ru', 'zh'].forEach(l => ['/', '/boosting', '/services', '/reviews'].forEach(p => urls.push({ loc: p === '/' ? `/${l}` : `/${l}${p}`, freq: 'weekly', pri: p === '/' ? '0.8' : '0.5' })));
    const seen = new Set();
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        urls.filter(u => !seen.has(u.loc) && seen.add(u.loc)).map(u =>
            `  <url><loc>${SITE_URL}${u.loc}</loc><lastmod>${today}</lastmod><changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`
        ).join('\n') + '\n</urlset>\n';
    sitemapCache = { xml, at: Date.now() };
    res.send(xml);
});

app.get('/robots.txt', (req, res) => {
    res.header('Content-Type', 'text/plain; charset=utf-8');
    res.send(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /test\nDisallow: /out/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
});

// Explicit Discord Domain Verification route
// Version shown in a corner of every page: changes at every deploy
const VERSION = {
    commit: String(process.env.RENDER_GIT_COMMIT || (() => {
        try { return require('child_process').execSync('git rev-parse HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch (_) { return 'dev'; }
    })()).trim().slice(0, 7),
    startedAt: Date.now()
};
app.get('/api/version', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(VERSION);
});

app.get('/.well-known/discord', (req, res) => {
    res.type('text/plain').send('dh=2264b9ce94569154e4528d1dae198e3c5e16f355');
});

// The admin page must never be cached, so it always matches the current API
app.get(['/admin', '/admin.html'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.use(express.static(path.join(__dirname, 'public'), {
    dotfiles: 'allow',
    setHeaders(res, filePath) {
        // HTML always fresh; OCR engine (~8 MB, never edited) cached for a month;
        // fonts and images cached for a week; CSS/JS always revalidated
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        else if (filePath.includes(`${path.sep}vendor${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=2592000');
        else if (/\.(woff2|png|jpg|jpeg|webp|svg|ico)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
        else if (/\.(css|js)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
}));

// Helper per ripulire e formattare il Player Tag
function formatTag(rawTag) {
    let tag = rawTag.trim().toUpperCase();
    if (!tag.startsWith('#')) {
        tag = '#' + tag;
    }
    // Encode # per le richieste HTTP (%23)
    return encodeURIComponent(tag);
}

// Supercell tags use only these characters: 0289PYLQGRJCUV
const TAG_REGEX = /^[0289PYLQGRJCUV]{3,12}$/;
function cleanTag(rawTag) {
    if (typeof rawTag !== 'string') return null;
    const tag = rawTag.trim().toUpperCase().replace(/^#/, '').replace(/O/g, '0');
    return TAG_REGEX.test(tag) ? tag : null;
}

function supercellHeaders() {
    return { 'Authorization': `Bearer ${API_KEY}`, 'Accept': 'application/json' };
}

// Name archive + card matchup data (see insights.js). db is assigned later on connect.
const insights = createInsights({ getDb: () => db });
insights.start();

const deckService = createDeckService({
    baseUrl: BASE_URL,
    headers: supercellHeaders,
    hasKey: () => Boolean(API_KEY),
    formatTag,
    onPlayers: (players) => players.forEach(p => insights.rememberPlayer(p)),
    onBattles: (battles) => insights.ingest(battles).catch(() => {})
});
deckService.start();

// Lightweight Ping / Healthcheck Endpoint (for UptimeRobot / Keep-Alive)
app.get('/api/ping', (req, res) => {
    res.status(200).json({ status: 'ok', timestamp: Date.now() });
});

// Lightweight in-memory LRU Cache for Player & Clan lookups
const playerCache = new Map();
const clanCache = new Map();
const PLAYER_CACHE_TTL = 3 * 60 * 1000; // 3 minuti (ottimo bilanciamento tra velocità istantanea e dati aggiornati)
const CLAN_CACHE_TTL = 5 * 60 * 1000;   // 5 minuti

function getFromCache(cache, key) {
    const item = cache.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
        cache.delete(key);
        return null;
    }
    return item.data;
}

function setToCache(cache, key, data, ttl) {
    if (cache.size > 500) {
        // Se la cache cresce troppo, cancella il primo elemento inserito
        const firstKey = cache.keys().next().value;
        cache.delete(firstKey);
    }
    cache.set(key, { data, expiresAt: Date.now() + ttl });
}

// Endpoint per ottenere il profilo del giocatore
app.get('/api/player/:tag', async (req, res) => {
    try {
        if (!API_KEY || API_KEY === 'inserisci_qui_la_tua_chiave_api') {
            return res.status(500).json({ 
                error: 'Chiave API mancante. Configura CLASH_ROYALE_API_KEY nel file .env' 
            });
        }

        const rawTag = cleanTag(req.params.tag);
        if (!rawTag) {
            return res.status(400).json({ error: 'Invalid player tag.' });
        }
        track(req, 'search', `#${rawTag}`);
        const cached = getFromCache(playerCache, rawTag);
        if (cached) {
            // Always inject fresh verifiedInfo from DB even when Supercell stats are cached!
            const verifiedInfo = await getVerifiedPlayer(rawTag);
            res.setHeader('X-Cache', 'HIT');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            return res.json({ ...cached, verifiedInfo: publicVerifiedInfo(verifiedInfo) });
        }

        const encodedTag = formatTag(rawTag);
        const headers = supercellHeaders();

        // Richieste parallele verso Supercell
        const [playerRes, chestsRes, battlesRes] = await Promise.all([
            fetch(`${BASE_URL}/players/${encodedTag}`, { headers }),
            fetch(`${BASE_URL}/players/${encodedTag}/upcomingchests`, { headers }),
            fetch(`${BASE_URL}/players/${encodedTag}/battlelog`, { headers })
        ]);

        if (!playerRes.ok) {
            const errData = await playerRes.json().catch(() => ({}));
            return res.status(playerRes.status).json({ 
                error: errData.message || `Errore Supercell: ${playerRes.statusText}`,
                reason: errData.reason
            });
        }

        // Parsing simultaneo in parallelo dei 3 JSON stream
        const [playerData, chestsData, battlelogData] = await Promise.all([
            playerRes.json(),
            chestsRes.ok ? chestsRes.json().catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
            battlesRes.ok ? battlesRes.json().catch(() => []) : Promise.resolve([])
        ]);

        const verifiedInfo = await getVerifiedPlayer(rawTag);

        const responsePayload = {
            player: playerData,
            upcomingChests: chestsData.items || [],
            battleLog: Array.isArray(battlelogData) ? battlelogData : []
        };

        setToCache(playerCache, rawTag, responsePayload, PLAYER_CACHE_TTL);
        recordPlayerSnapshot(rawTag, playerData).catch(() => {});
        insights.rememberPlayer(playerData);
        insights.ingest(responsePayload.battleLog).catch(() => {});
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.json({ ...responsePayload, verifiedInfo: publicVerifiedInfo(verifiedInfo) });
    } catch (error) {
        console.error('Server error:', error);
        res.status(500).json({ error: 'Internal server error while fetching player.' });
    }
});

// ---------------------------------------------------------------------------
// Trophy history: one snapshot per player per hour at most, kept 1 year
// ---------------------------------------------------------------------------
const memSnapshots = new Map(); // tag -> [{ at, trophies, bestTrophies, wins, losses }]
const SNAPSHOT_GAP_MS = 60 * 60 * 1000;
let snapshotIndexReady = false;

function snapshotsCollection() {
    if (!db) return null;
    const col = db.collection('player_snapshots');
    if (!snapshotIndexReady) {
        snapshotIndexReady = true;
        col.createIndex({ tag: 1, at: -1 }).catch(() => {});
        col.createIndex({ at: 1 }, { expireAfterSeconds: 365 * 24 * 3600 }).catch(() => {});
    }
    return col;
}

async function recordPlayerSnapshot(tag, player) {
    if (!player || typeof player.trophies !== 'number') return;
    const snap = {
        tag,
        at: new Date(),
        trophies: player.trophies,
        bestTrophies: player.bestTrophies || null,
        wins: player.wins || 0,
        losses: player.losses || 0
    };
    const col = snapshotsCollection();
    if (col) {
        const last = await col.findOne({ tag }, { sort: { at: -1 } });
        if (last && Date.now() - new Date(last.at).getTime() < SNAPSHOT_GAP_MS && last.trophies === snap.trophies) return;
        await col.insertOne(snap);
        return;
    }
    const list = memSnapshots.get(tag) || [];
    const last = list[list.length - 1];
    if (last && Date.now() - last.at.getTime() < SNAPSHOT_GAP_MS && last.trophies === snap.trophies) return;
    list.push(snap);
    if (list.length > 400) list.shift();
    memSnapshots.set(tag, list);
    if (memSnapshots.size > 5000) memSnapshots.delete(memSnapshots.keys().next().value);
}

// Public verified-profile info only (what the profile page already shows)
app.get('/api/player/:tag/owner', async (req, res) => {
    const tag = cleanTag(req.params.tag);
    if (!tag) return res.status(400).json({ error: 'Invalid player tag.' });
    const info = publicVerifiedInfo(await getVerifiedPlayer(tag));
    res.setHeader('Cache-Control', 'no-cache');
    if (!info) return res.json({ verified: false });
    const { discordId, verifiedBy, ...rest } = info;
    res.json({ verified: true, ...rest });
});

app.get('/api/player/:tag/history', async (req, res) => {
    const tag = cleanTag(req.params.tag);
    if (!tag) return res.status(400).json({ error: 'Invalid player tag.' });
    const since = new Date(Date.now() - 180 * 24 * 3600 * 1000);
    let points = [];
    try {
        const col = snapshotsCollection();
        if (col) {
            points = await col.find({ tag, at: { $gte: since } }, { projection: { _id: 0, tag: 0 } }).sort({ at: 1 }).limit(500).toArray();
        } else {
            points = (memSnapshots.get(tag) || []).filter(p => p.at >= since);
        }
    } catch (e) {
        console.error('History error:', e.message);
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.json({ points: points.map(p => ({ t: new Date(p.at).getTime(), trophies: p.trophies, wins: p.wins, losses: p.losses })) });
});

// ---------------------------------------------------------------------------
// Search players by name (from the name archive: only players the site has seen)
// ---------------------------------------------------------------------------
app.get('/api/search/players', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ results: [] });
    try {
        const results = await insights.searchNames(q, 10);
        res.setHeader('Cache-Control', 'no-cache');
        res.json({ results });
    } catch (e) {
        res.status(500).json({ error: 'Search failed.' });
    }
});

// ---------------------------------------------------------------------------
// Head-to-head: your account vs another player
// ---------------------------------------------------------------------------
const bundleCache = new Map();
async function getPlayerBundle(rawTag) {
    const full = getFromCache(playerCache, rawTag);
    if (full) return { player: full.player, battleLog: full.battleLog };
    const hit = getFromCache(bundleCache, rawTag);
    if (hit) return hit;
    const enc = formatTag(rawTag);
    const headers = supercellHeaders();
    const [pr, br] = await Promise.all([
        fetch(`${BASE_URL}/players/${enc}`, { headers }),
        fetch(`${BASE_URL}/players/${enc}/battlelog`, { headers })
    ]);
    if (!pr.ok) { const err = new Error(pr.status === 404 ? 'Player not found.' : 'Supercell API error.'); err.status = pr.status; throw err; }
    const player = await pr.json();
    const battleLog = br.ok ? await br.json().catch(() => []) : [];
    const bundle = { player, battleLog: Array.isArray(battleLog) ? battleLog : [] };
    setToCache(bundleCache, rawTag, bundle, PLAYER_CACHE_TTL);
    insights.rememberPlayer(player);
    insights.ingest(bundle.battleLog).catch(() => {});
    return bundle;
}

// ---------------------------------------------------------------------------
// Live scout: find the opponent from what the loading screen shows (name + clan)
// The API can search clans by name, so we read the members of matching clans.
// ---------------------------------------------------------------------------
const normName = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

async function clanMembers(clanTag) {
    const raw = clanTag.replace('#', '');
    const cached = getFromCache(clanCache, raw);
    if (cached) return cached.members;
    const r = await fetch(`${BASE_URL}/clans/${formatTag(raw)}/members`, { headers: supercellHeaders() });
    if (!r.ok) return [];
    const data = await r.json().catch(() => ({}));
    return data.items || [];
}

app.get('/api/scout', rateLimit({ windowMs: 60 * 1000, max: 20 }), async (req, res) => {
    const name = String(req.query.name || '').trim().slice(0, 30);
    const clan = String(req.query.clan || '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: 'Type the opponent name.' });
    const target = normName(name);
    const found = new Map();
    let clansChecked = 0;
    try {
        if (clan.length >= 3 && API_KEY) {
            const r = await fetch(`${BASE_URL}/clans?name=${encodeURIComponent(clan)}&limit=40`, { headers: supercellHeaders() });
            const items = r.ok ? ((await r.json().catch(() => ({}))).items || []) : [];
            const exact = items.filter(c => normName(c.name) === normName(clan));
            const pick = (exact.length ? exact : items).sort((a, b) => (b.clanScore || 0) - (a.clanScore || 0)).slice(0, 10);
            clansChecked = pick.length;
            const rosters = await Promise.all(pick.map(c => clanMembers(c.tag).catch(() => [])));
            pick.forEach((c, i) => {
                for (const m of rosters[i]) {
                    insights.rememberName(m.tag, m.name, { trophies: m.trophies, clan: c.name });
                    const n = normName(m.name);
                    if (n === target || n.startsWith(target)) {
                        found.set(m.tag.replace('#', ''), { tag: m.tag.replace('#', ''), name: m.name, clan: c.name, trophies: m.trophies, exact: n === target, viaClan: true });
                    }
                }
            });
        }
        const archive = await insights.searchNames(name, 15);
        for (const a of archive) {
            if (found.has(a.tag)) continue;
            const n = normName(a.name);
            // A clan was typed and matched: only keep archive players from that clan
            if (clan && found.size && normName(a.clan) !== normName(clan)) continue;
            found.set(a.tag, { ...a, exact: n === target, viaClan: false });
        }
        const results = [...found.values()]
            .sort((a, b) => (b.exact - a.exact) || (b.viaClan - a.viaClan) || ((b.trophies || 0) - (a.trophies || 0)))
            .slice(0, 10);
        track(req, 'scout', clan ? `${name} · ${clan}` : name);
        res.setHeader('Cache-Control', 'no-cache');
        res.json({ results, clansChecked });
    } catch (e) {
        console.error('Scout error:', e.message);
        res.status(500).json({ error: 'Search failed.' });
    }
});

// ---------------------------------------------------------------------------
// Scout from a screenshot: the browser reads the text (OCR) and sends only the
// text lines here. OCR makes mistakes, so names and clans are matched fuzzily.
// ---------------------------------------------------------------------------
function editSimilarity(a, b) {
    // OCR cannot read emoji or decorative symbols: compare letters and digits only
    a = normName(a).replace(/[^\p{L}\p{N}]/gu, ''); b = normName(b).replace(/[^\p{L}\p{N}]/gu, '');
    if (!a || !b) return 0;
    if (a === b) return 1;
    const m = a.length, n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
        const cur = [i];
        for (let j = 1; j <= n; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prev = cur;
    }
    return 1 - prev[n] / Math.max(m, n);
}

const OCR_STOP = /^(vs|v5|ok|battle|ranked|ladder|trophy road|path of legends|king|level|lvl|elixir|x2|x3|double elixir|triple elixir|overtime|tie|draw|victory|defeat|winner|clan|no clan|tap to continue|loading|friendly battle|1v1|2v2|party|tournament|challenge|league|arena|legendary arena|crowns?|time left|ends in|termina tra|succ|next|massimo|max|sudden death|emote|chat)$/i;

function cleanOcrLine(text) {
    let t = String(text || '').normalize('NFKC').replace(/[|_~`"“”‘’•·*<>\[\]{}\\]/g, ' ').replace(/\s+/g, ' ').trim();
    t = t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}!?.)]+$/gu, '').trim();
    if (t.length < 2 || t.length > 28) return null;
    if (/^[\d\s.,:+\-%x]+$/i.test(t)) return null;           // numbers, timers, trophies
    if (OCR_STOP.test(t)) return null;
    if (/clash\s*royale/i.test(t)) return null;              // window title bar ("Clash Royale - <your name>")
    const letters = (t.match(/\p{L}/gu) || []).length;
    if (letters < 2 || letters / t.length < 0.45) return null;  // mostly symbols = OCR noise
    return t;
}

app.post('/api/scout/screen', rateLimit({ windowMs: 60 * 1000, max: 40 }), async (req, res) => {
    // Auto mode is for logged-in Discord users only
    const session = await getRequestSession(req);
    if (!session) return res.status(401).json({ error: 'Log in with Discord to use auto mode.', reason: 'login_required' });
    const raw = Array.isArray(req.body?.lines) ? req.body.lines.slice(0, 40) : [];
    const me = req.body?.me ? cleanTag(String(req.body.me)) : null;
    const seenText = new Set();
    const lines = [];
    // Trophy counts read on screen (e.g. "12860" under the name): the strongest clue between same-named players
    const numbers = [...new Set(raw.flatMap(l => String(l && l.t || '').match(/\b\d{3,5}\b/g) || []).map(Number).filter(n => n >= 300 && n <= 20000))];
    for (const l of raw) {
        // the window title can come joined to other words: drop the whole line
        if (/clash\s*royale/i.test(String(l && l.t))) continue;
        const t = cleanOcrLine(l && l.t);
        if (!t || seenText.has(t.toLowerCase())) continue;
        seenText.add(t.toLowerCase());
        lines.push({ t, y: Number(l.y) || 0 });
    }
    if (!lines.length) return res.json({ results: [], lines: [] });
    lines.sort((a, b) => a.y - b.y);

    // 0. Fast path: in battle the top-left box shows name, clan and trophies. OCR often gets a
    //    letter or two wrong, so clans are searched by the line and by its first 4 letters, then
    //    the member whose trophies match a number read on screen (almost a fingerprint) wins.
    try {
        const corner = lines.filter(l => l.y < 0.13);
        if (API_KEY && corner.length && numbers.length) {
            const queries = new Map(); // query -> line
            for (const l of corner.slice(0, 6)) {
                const bare = l.t.replace(/[^\p{L}\p{N} ]/gu, '').trim();
                if (bare.length >= 3) queries.set(bare, l);
                const head = bare.replace(/\s+/g, '').slice(0, 4);
                if (head.length === 4 && !queries.has(head)) queries.set(head, l);
                if (queries.size >= 8) break;
            }
            const found = await Promise.all([...queries.keys()].map(q =>
                fetch(`${BASE_URL}/clans?name=${encodeURIComponent(q)}&limit=100`, { headers: supercellHeaders() })
                    .then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] }))));
            const clans = new Map(); // tag -> { clan, sim }
            [...queries.values()].forEach((line, i) => {
                for (const c of found[i].items || []) {
                    const sim = editSimilarity(c.name, line.t);
                    if (sim >= 0.7 && (!clans.has(c.tag) || sim > clans.get(c.tag).sim)) clans.set(c.tag, { clan: c, sim });
                }
            });
            // Common clan names ("PERU") have hundreds of clans: check up to 20 with the exact name,
            // the trophies then single out the right member
            const ranked = [...clans.values()].sort((x, y) => y.sim - x.sim || (y.clan.members || 0) - (x.clan.members || 0));
            const exactClans = ranked.filter(h => h.sim >= 0.95).slice(0, 20);
            const pick = exactClans.length ? exactClans.concat(ranked.filter(h => h.sim < 0.95).slice(0, 4)) : ranked.slice(0, 8);
            const rosters = await Promise.all(pick.map(h => clanMembers(h.clan.tag).catch(() => [])));
            let hit = null;
            pick.forEach((h, k) => {
                for (const m of rosters[k]) {
                    const tag = String(m.tag).replace('#', '');
                    if (tag === me || m.trophies == null) continue;
                    const tDiff = Math.min(...numbers.map(n => Math.abs(n - m.trophies)));
                    if (tDiff > 25) continue;
                    // name: best of whole line, single words, or a shared start ("Clums" ~ "ClumsyOlaf")
                    const bareName = normName(m.name).replace(/[^\p{L}\p{N}]/gu, '');
                    let nameSim = 0;
                    for (const l of corner) {
                        const bareLine = normName(l.t).replace(/[^\p{L}\p{N}]/gu, '');
                        nameSim = Math.max(nameSim, editSimilarity(m.name, l.t), ...l.t.split(' ').map(w => editSimilarity(m.name, w)));
                        let pre = 0; while (pre < bareName.length && bareName[pre] === bareLine[pre]) pre++;
                        if (pre >= 4) nameSim = Math.max(nameSim, 0.85);
                    }
                    const score = nameSim * 0.5 + h.sim * 0.3 + (tDiff <= 5 ? 0.3 : 0.2);
                    if (nameSim >= 0.5 && (!hit || score > hit._s)) {
                        hit = { tag, name: m.name, clan: h.clan.name, trophies: m.trophies, score: 1, _s: score, nameRead: '', clanRead: '' };
                    }
                }
            });
            if (hit && hit._s >= 0.75) {
                delete hit._s;
                track(req, 'scout_screen', `${hit.name} (fast)`);
                res.setHeader('Cache-Control', 'no-cache');
                return res.json({ results: [hit], lines: lines.map(l => l.t), fast: true });
            }
        }
    } catch (e) { console.error('Scout fast path:', e.message); }

    try {
        // 1. Clan candidates: search each plausible line (and its longest word) as a clan name
        const queries = [];
        for (const l of lines) {
            if (l.t.length >= 3) queries.push({ q: l.t, line: l });
            const longest = l.t.split(' ').sort((a, b) => b.length - a.length)[0];
            if (longest && longest.length >= 4 && longest !== l.t) queries.push({ q: longest, line: l });
            if (queries.length >= 10) break;
        }
        const clanHits = new Map(); // clanTag -> { clan, sim, line }
        if (API_KEY) {
            const results = await Promise.all(queries.map(({ q }) =>
                fetch(`${BASE_URL}/clans?name=${encodeURIComponent(q)}&limit=25`, { headers: supercellHeaders() })
                    .then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] }))));
            results.forEach((data, i) => {
                const line = queries[i].line;
                for (const c of data.items || []) {
                    const sim = editSimilarity(c.name, line.t);
                    if (sim < 0.6) continue;
                    const prev = clanHits.get(c.tag);
                    if (!prev || sim > prev.sim || (sim === prev.sim && (c.clanScore || 0) > (prev.clan.clanScore || 0))) clanHits.set(c.tag, { clan: c, sim, line });
                }
            });
        }
        const topClans = [...clanHits.values()]
            .sort((a, b) => b.sim - a.sim || (b.clan.clanScore || 0) - (a.clan.clanScore || 0))
            .slice(0, 6);
        const rosters = await Promise.all(topClans.map(h => clanMembers(h.clan.tag).catch(() => [])));

        // 2. Players: best name line for each member of those clans
        const cands = new Map();
        const consider = (p, clanName, clanSim, clanLine) => {
            const tag = String(p.tag).replace('#', '');
            if (tag === me) return;
            let best = 0, bestLine = null;
            const bare = normName(p.name).replace(/[^\p{L}\p{N}]/gu, '');
            for (const l of lines) {
                if (l === clanLine) continue;
                let sim = editSimilarity(p.name, l.t);
                // Icons next to the name often add a few junk letters ("aj" + "onat")
                const lineBare = normName(l.t).replace(/[^\p{L}\p{N}]/gu, '');
                if (bare.length >= 3 && lineBare.includes(bare) && lineBare.length - bare.length <= 3) sim = Math.max(sim, 0.93 - (lineBare.length - bare.length) * 0.02);
                if (sim > best) { best = sim; bestLine = l; }
            }
            if (best < 0.55) return;
            // 1-2 letter names ("al") match OCR noise too easily: only an exact read with its clan counts
            if (bare.length < 3 && (best < 1 || clanSim < 0.9)) return;
            if (bare.length < 5 && best < 0.75) return;
            // The clan must come from a different line than the name ("Clasher" is not also the clan "Clasher")
            if (clanLine && bestLine && normName(clanLine.t) === normName(bestLine.t)) clanSim = 0;
            // Name is normally right above the clan
            const adjacent = clanLine && bestLine && bestLine.y < clanLine.y && clanLine.y - bestLine.y < 0.12 ? 0.06 : 0;
            // Same upper/lower case as read on screen: small tie-breaker between similar names
            const exactCase = lines.some(l => l.t.includes(String(p.name).trim())) ? 0.04 : 0;
            // Trophies read on screen: big bonus when they match, penalty when numbers were read and none fits
            let trophyAdj = 0;
            if (numbers.length && p.trophies != null) {
                const diff = Math.min(...numbers.map(n => Math.abs(n - p.trophies)));
                trophyAdj = diff <= 40 ? 0.2 : diff <= 150 ? 0.05 : -0.15;
            }
            const score = Math.max(0, Math.min(1.2, best * 0.6 + clanSim * clanSim * 0.34 + adjacent + exactCase + trophyAdj));
            const prev = cands.get(tag);
            if (!prev || score > prev.score) cands.set(tag, { tag, name: p.name, clan: clanName || '', trophies: p.trophies ?? null, score: Math.round(score * 100) / 100, nameRead: bestLine?.t || '', clanRead: clanLine?.t || '' });
        };
        topClans.forEach((h, i) => {
            for (const m of rosters[i]) {
                insights.rememberName(m.tag, m.name, { trophies: m.trophies, clan: h.clan.name });
                consider(m, h.clan.name, h.sim, h.line);
            }
        });

        // 3. Players already seen on SiegeVille (no clan needed)
        const archiveHits = await Promise.all(lines.slice(0, 8).map(l => insights.searchNames(l.t.slice(0, 12), 10).catch(() => [])));
        for (const list of archiveHits) {
            for (const a of list) {
                let clanSim = 0, clanLine = null;
                if (a.clan) for (const l of lines) { const s2 = editSimilarity(a.clan, l.t); if (s2 > clanSim) { clanSim = s2; clanLine = l; } }
                consider(a, a.clan, clanSim >= 0.6 ? clanSim : 0, clanSim >= 0.6 ? clanLine : null);
            }
        }

        const results = [...cands.values()].sort((a, b) => b.score - a.score).slice(0, 6);
        track(req, 'scout_screen', results[0] ? `${results[0].name} (${results[0].score})` : 'no match');
        res.setHeader('Cache-Control', 'no-cache');
        res.json({ results, lines: lines.map(l => l.t), clansChecked: topClans.length });
    } catch (e) {
        console.error('Scout screen error:', e.message);
        res.status(500).json({ error: 'Search failed.' });
    }
});

// Opponent card: deck, form, weak spots (+ full matchup when ?me= is given)
app.get('/api/scout/:tag', async (req, res) => {
    const them = cleanTag(req.params.tag);
    const me = req.query.me ? cleanTag(String(req.query.me)) : null;
    if (!them) return res.status(400).json({ error: 'Invalid player tag.' });
    if (!API_KEY) return res.status(500).json({ error: 'API Key missing.' });
    try {
        const b = await getPlayerBundle(them);
        const out = {
            them: { tag: b.player.tag, name: b.player.name, trophies: b.player.trophies, clan: b.player.clan?.name || '', expLevel: b.player.expLevel },
            scout: insights.scout({ them: b.player, theirBattles: b.battleLog })
        };
        if (me && me !== them) {
            try {
                const a = await getPlayerBundle(me);
                const m = insights.matchup({ me: a.player, myBattles: a.battleLog, them: b.player, theirBattles: b.battleLog });
                if (!m.error) out.matchup = { me: { tag: a.player.tag, name: a.player.name }, ...m };
            } catch (_) {}
        }
        res.setHeader('Cache-Control', 'no-cache');
        res.json(out);
    } catch (e) {
        res.status(e.status || 500).json({ error: e.message || 'Scout failed.' });
    }
});

app.get('/api/matchup/:me/:them', async (req, res) => {
    const me = cleanTag(req.params.me), them = cleanTag(req.params.them);
    if (!me || !them) return res.status(400).json({ error: 'Invalid player tag.' });
    if (me === them) return res.status(400).json({ error: 'Pick two different players.' });
    if (!API_KEY) return res.status(500).json({ error: 'API Key missing.' });
    try {
        const [a, b] = await Promise.all([getPlayerBundle(me), getPlayerBundle(them)]);
        const result = insights.matchup({ me: a.player, myBattles: a.battleLog, them: b.player, theirBattles: b.battleLog });
        if (result.error) return res.status(422).json(result);
        track(req, 'matchup', `#${me} vs #${them}`);
        res.setHeader('Cache-Control', 'no-cache');
        res.json({
            me: { tag: a.player.tag, name: a.player.name, trophies: a.player.trophies },
            them: { tag: b.player.tag, name: b.player.name, trophies: b.player.trophies },
            ...result
        });
    } catch (e) {
        res.status(e.status || 500).json({ error: e.message || 'Matchup failed.' });
    }
});

// Endpoint to fetch clan details and member roster
app.get('/api/clan/:tag', async (req, res) => {
    try {
        if (!API_KEY) {
            return res.status(500).json({ error: 'API Key missing.' });
        }

        const rawTag = cleanTag(req.params.tag);
        if (!rawTag) {
            return res.status(400).json({ error: 'Invalid clan tag.' });
        }
        const cached = getFromCache(clanCache, rawTag);
        if (cached) {
            res.setHeader('X-Cache', 'HIT');
            res.setHeader('Cache-Control', 'public, max-age=180');
            return res.json(cached);
        }

        const encodedTag = formatTag(rawTag);
        const headers = {
            'Authorization': `Bearer ${API_KEY}`,
            'Accept': 'application/json'
        };

        const [clanRes, membersRes] = await Promise.all([
            fetch(`${BASE_URL}/clans/${encodedTag}`, { headers }),
            fetch(`${BASE_URL}/clans/${encodedTag}/members`, { headers })
        ]);

        if (!clanRes.ok) {
            const errData = await clanRes.json().catch(() => ({}));
            return res.status(clanRes.status).json({ 
                error: errData.message || 'Clan not found.',
                reason: errData.reason
            });
        }

        const clanData = await clanRes.json();
        let membersData = { items: [] };

        if (membersRes.ok) {
            membersData = await membersRes.json();
        }

        const clanPayload = {
            clan: clanData,
            members: membersData.items || []
        };

        setToCache(clanCache, rawTag, clanPayload, CLAN_CACHE_TTL);
        clanPayload.members.forEach(m => insights.rememberName(m.tag, m.name, { trophies: m.trophies, clan: clanData.name }));
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('Cache-Control', 'public, max-age=180');
        res.json(clanPayload);
    } catch (error) {
        console.error('Server error:', error);
        res.status(500).json({ error: 'Internal server error while fetching clan.' });
    }
});

// In-memory cache for live meta decks
let cachedDecksData = null;
let lastDecksFetchTime = 0;
const DECKS_CACHE_DURATION = 60 * 1000; // 60 seconds fresh live refresh

// Curated Competitive Meta Decks directly matching RoyaleAPI leaderboard & popular ratings
const ROYALEAPI_META_DECKS = [
    {
        name: "Hog EQ Firecracker",
        archetype: "Fast Cycle • #1 Meta",
        winRate: "55.8%",
        rating: "Rating: 88.4",
        avgElixir: 2.8,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000021;26000064;27000006;28000014;28000015;26000010;26000084;26000065",
        cards: [
            { name: "Hog Rider", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/hog-rider.png" },
            { name: "Firecracker", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/firecracker.png" },
            { name: "Tesla", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/tesla.png" },
            { name: "Earthquake", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/earthquake.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" },
            { name: "Electro Spirit", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/electro-spirit.png" },
            { name: "Mighty Miner", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/mighty-miner.png" }
        ]
    },
    {
        name: "Miner Poison Control",
        archetype: "Control • #2 Meta",
        winRate: "56.4%",
        rating: "Rating: 86.9",
        avgElixir: 3.1,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000032;28000008;26000062;26000010;27000009;28000011;26000030;26000038",
        cards: [
            { name: "Miner", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/miner.png" },
            { name: "Poison", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/poison.png" },
            { name: "Wall Breakers", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/wall-breakers.png" },
            { name: "Bomb Tower", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/bomb-tower.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" },
            { name: "Spear Goblins", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/spear-goblins.png" },
            { name: "Bats", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/bats.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" }
        ]
    },
    {
        name: "LavaLoon Beatdown",
        archetype: "Air Beatdown • #3 Meta",
        winRate: "57.9%",
        rating: "Rating: 85.3",
        avgElixir: 4.1,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000029;26000006;26000039;26000040;28000000;28000008;27000007;26000019",
        cards: [
            { name: "Lava Hound", elixir: 7, icon: "https://cdn.royaleapi.com/static/img/cards-75/lava-hound.png" },
            { name: "Balloon", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/balloon.png" },
            { name: "Mega Minion", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/mega-minion.png" },
            { name: "Inferno Dragon", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/inferno-dragon.png" },
            { name: "Fireball", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/fireball.png" },
            { name: "Zap", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/zap.png" },
            { name: "Tombstone", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/tombstone.png" },
            { name: "Skeleton Dragons", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeleton-dragons.png" }
        ]
    },
    {
        name: "Pekka Bridge Spam",
        archetype: "Bridge Spam • #4 Meta",
        winRate: "56.2%",
        rating: "Rating: 84.7",
        avgElixir: 3.9,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000004;26000046;26000036;26000049;28000008;28000000;26000015;26000027",
        cards: [
            { name: "P.E.K.K.A", elixir: 7, icon: "https://cdn.royaleapi.com/static/img/cards-75/pekka.png" },
            { name: "Battle Ram", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/battle-ram.png" },
            { name: "Bandit", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/bandit.png" },
            { name: "Royal Ghost", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/royal-ghost.png" },
            { name: "Zap", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/zap.png" },
            { name: "Poison", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/poison.png" },
            { name: "Minions", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/minions.png" },
            { name: "Electro Wizard", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/electro-wizard.png" }
        ]
    },
    {
        name: "Royal Giant Fisherman",
        archetype: "Heavy Control • #5 Meta",
        winRate: "57.1%",
        rating: "Rating: 83.5",
        avgElixir: 3.4,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000024;26000061;26000042;26000037;28000000;28000011;26000010;26000063",
        cards: [
            { name: "Royal Giant", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/royal-giant.png" },
            { name: "Fisherman", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/fisherman.png" },
            { name: "Hunter", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/hunter.png" },
            { name: "Electro Spirit", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/electro-spirit.png" },
            { name: "Fireball", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/fireball.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" },
            { name: "Monk", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/monk.png" }
        ]
    },
    {
        name: "Log Bait Classic",
        archetype: "Spell Bait • #6 Meta",
        winRate: "55.4%",
        rating: "Rating: 82.8",
        avgElixir: 3.3,
        deckLink: "https://link.clashroyale.com/deck/en?deck=27000006;28000011;26000041;26000026;26000000;27000003;28000003;26000030",
        cards: [
            { name: "Goblin Barrel", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/goblin-barrel.png" },
            { name: "Princess", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/princess.png" },
            { name: "Goblin Gang", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/goblin-gang.png" },
            { name: "Knight", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/knight.png" },
            { name: "Inferno Tower", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/inferno-tower.png" },
            { name: "Rocket", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/rocket.png" },
            { name: "Ice Spirit", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/ice-spirit.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" }
        ]
    }
];

// Leaderboard Decks played by top Path of Legends players (as seen on RoyaleAPI /decks/leaderboard)
const ROYALEAPI_LEADERBOARD_DECKS = [
    {
        playerRank: 1,
        playerName: "Limakulus",
        playerClan: "TheImpactGaming",
        lastPlayed: "",
        name: "Sparky Wizard Mini Pekka",
        archetype: "Path of Legends #1 • Control Beatdown",
        avgElixir: 3.4,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000017;26000008;28000008;26000033;26000018;28000012;26000010;26000083",
        cards: [
            { name: "Wizard (Evo)", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/wizard-ev1.png" },
            { name: "Barbarians (Evo)", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/barbarians-ev1.png" },
            { name: "Zap (Evo)", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/zap-ev1.png" },
            { name: "Sparky", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/sparky.png" },
            { name: "Mini P.E.K.K.A", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/mini-pekka.png" },
            { name: "Tornado", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/tornado.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" },
            { name: "Heal Spirit", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/heal-spirit.png" }
        ]
    },
    {
        playerRank: 2,
        playerName: "AK ⚡ Alina ⚡ 小小罗",
        playerClan: "YT: Alina CR",
        lastPlayed: "",
        name: "Hog Furnace Cannon Cart",
        archetype: "Path of Legends #2 • Fast Cycle",
        avgElixir: 2.8,
        deckLink: "https://link.clashroyale.com/deck/en?deck=27000010;26000032;26000054;26000021;28000014;26000010;26000084;28000011",
        cards: [
            { name: "Furnace (Evo)", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/furnace-ev1.png" },
            { name: "Miner", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/miner.png" },
            { name: "Cannon Cart (Evo)", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/cannon-cart-ev1.png" },
            { name: "Hog Rider", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/hog-rider.png" },
            { name: "Earthquake", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/earthquake.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" },
            { name: "Electro Spirit", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/electro-spirit.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" }
        ]
    },
    {
        playerRank: 3,
        playerName: "Lil Log",
        playerClan: "3yrozzi Verse",
        lastPlayed: "",
        name: "Ice Bow 3.5 Control",
        archetype: "Path of Legends #3 • Siege Control",
        avgElixir: 3.5,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000000;26000023;27000006;27000008;28000003;28000012;26000010;28000011",
        cards: [
            { name: "Knight (Evo)", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/knight-ev1.png" },
            { name: "Ice Wizard", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/ice-wizard.png" },
            { name: "Tesla (Evo)", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/tesla-ev1.png" },
            { name: "X-Bow", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/x-bow.png" },
            { name: "Rocket", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/rocket.png" },
            { name: "Tornado", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/tornado.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" }
        ]
    },
    {
        playerRank: 4,
        playerName: "Koh ™",
        playerClan: "No Clan",
        lastPlayed: "",
        name: "Giant Skeleton Log Bait",
        archetype: "Path of Legends #4 • Spell Bait",
        avgElixir: 3.4,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000026;26000020;28000008;26000041;28000003;26000002;26000030;28000011",
        cards: [
            { name: "Princess", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/princess.png" },
            { name: "Giant Skeleton", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/giant-skeleton.png" },
            { name: "Zap (Evo)", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/zap-ev1.png" },
            { name: "Goblin Barrel", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/goblin-barrel.png" },
            { name: "Rocket", elixir: 6, icon: "https://cdn.royaleapi.com/static/img/cards-75/rocket.png" },
            { name: "Goblins", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/goblins.png" },
            { name: "Ice Spirit", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/ice-spirit.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" }
        ]
    },
    {
        playerRank: 5,
        playerName: "Mohamed Light",
        playerClan: "Twisted Minds",
        lastPlayed: "",
        name: "Miner Wall Breakers Poison",
        archetype: "Path of Legends #5 • Fast Control",
        avgElixir: 2.9,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000032;28000008;26000062;26000010;27000009;28000011;26000030;26000038",
        cards: [
            { name: "Miner", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/miner.png" },
            { name: "Wall Breakers (Evo)", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/wall-breakers-ev1.png" },
            { name: "Poison", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/poison.png" },
            { name: "Bomb Tower", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/bomb-tower.png" },
            { name: "Spear Goblins", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/spear-goblins.png" },
            { name: "The Log", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/the-log.png" },
            { name: "Bats (Evo)", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/bats-ev1.png" },
            { name: "Skeletons", elixir: 1, icon: "https://cdn.royaleapi.com/static/img/cards-75/skeletons.png" }
        ]
    },
    {
        playerRank: 6,
        playerName: "LucasX-Gamer",
        playerClan: "SK Gaming",
        lastPlayed: "",
        name: "LavaLoon Void Beatdown",
        archetype: "Path of Legends #6 • Air Beatdown",
        avgElixir: 3.9,
        deckLink: "https://link.clashroyale.com/deck/en?deck=26000029;26000006;26000039;26000040;28000000;28000023;27000007;26000019",
        cards: [
            { name: "Lava Hound", elixir: 7, icon: "https://cdn.royaleapi.com/static/img/cards-75/lava-hound.png" },
            { name: "Balloon", elixir: 5, icon: "https://cdn.royaleapi.com/static/img/cards-75/balloon.png" },
            { name: "Mega Minion", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/mega-minion.png" },
            { name: "Inferno Dragon", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/inferno-dragon.png" },
            { name: "Fireball", elixir: 4, icon: "https://cdn.royaleapi.com/static/img/cards-75/fireball.png" },
            { name: "Void", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/void.png" },
            { name: "Tombstone", elixir: 3, icon: "https://cdn.royaleapi.com/static/img/cards-75/tombstone.png" },
            { name: "Zap (Evo)", elixir: 2, icon: "https://cdn.royaleapi.com/static/img/cards-75/zap-ev1.png" }
        ]
    }
];

// Helper to determine archetype name from card roster
function determineArchetype(cards) {
    const names = cards.map(c => c.name.toLowerCase());
    if (names.some(n => n.includes('golem') || n.includes('lava hound') || n.includes('giant'))) return 'Beatdown';
    if (names.some(n => n.includes('hog') || n.includes('wall breaker') || n.includes('drill'))) return 'Fast Cycle';
    if (names.some(n => n.includes('barrel') || n.includes('princess') || n.includes('bait'))) return 'Spell Bait';
    if (names.some(n => n.includes('ram') || n.includes('bandit') || n.includes('pekka'))) return 'Bridge Spam';
    if (names.some(n => n.includes('miner') || n.includes('graveyard') || n.includes('poison'))) return 'Control';
    if (names.some(n => n.includes('balloon') || n.includes('lumberjack'))) return 'Lumberloon';
    return 'Competitive Meta';
}

// Endpoint to fetch Global Leaderboard & Popular Meta Cards for Homepage
app.get('/api/home-overview', async (req, res) => {
    try {
        if (!API_KEY) {
            return res.status(500).json({ error: 'API Key missing.' });
        }

        const headers = {
            'Authorization': `Bearer ${API_KEY}`,
            'Accept': 'application/json'
        };

        const now = Date.now();
        if (cachedDecksData && (now - lastDecksFetchTime < DECKS_CACHE_DURATION)) {
            return res.json(cachedDecksData);
        }

        // Fetch top players: First try direct path of legend global rankings, then current seasons rankings
        let topPlayers = [];
        let topClans = [];

        try {
            const [topClansRes, polDirectRes, playersDirectRes] = await Promise.all([
                fetch(`${BASE_URL}/locations/global/rankings/clans?limit=6`, { headers }),
                fetch(`${BASE_URL}/locations/global/pathoflegend/players?limit=100`, { headers }),
                fetch(`${BASE_URL}/locations/global/rankings/players?limit=100`, { headers })
            ]);

            if (topClansRes.ok) {
                const data = await topClansRes.json();
                topClans = data.items || [];
            }

            if (polDirectRes.ok) {
                const pData = await polDirectRes.json();
                if (pData.items && pData.items.length > 0) {
                    topPlayers = pData.items;
                }
            }

            if (topPlayers.length === 0 && playersDirectRes.ok) {
                const data = await playersDirectRes.json();
                if (data.items && data.items.length > 0) {
                    topPlayers = data.items;
                }
            }

            // If direct endpoints didn't return players, query season list
            if (topPlayers.length === 0) {
                const seasonsRes = await fetch(`${BASE_URL}/locations/global/seasons`, { headers });
                if (seasonsRes.ok) {
                    const sData = await seasonsRes.json();
                    const seasons = sData.items || [];
                    if (seasons.length > 0) {
                        // Check last 2 seasons (current live season is often the last entry)
                        const latestSeason = seasons[seasons.length - 1].id;
                        const [seasonRankRes, seasonPolRes] = await Promise.all([
                            fetch(`${BASE_URL}/locations/global/pathoflegend/${latestSeason}/rankings/players?limit=100`, { headers }),
                            fetch(`${BASE_URL}/locations/global/seasons/${latestSeason}/rankings/players?limit=100`, { headers })
                        ]);

                        if (seasonRankRes.ok) {
                            const rData = await seasonRankRes.json();
                            if (rData.items && rData.items.length > 0) topPlayers = rData.items;
                        }
                        if (topPlayers.length === 0 && seasonPolRes.ok) {
                            const rData = await seasonPolRes.json();
                            if (rData.items && rData.items.length > 0) topPlayers = rData.items;
                        }
                    }
                }
            }
        } catch (e) {
            console.error('Leaderboard ranking error:', e);
        }

        // Live decks from real battles of the top players (static lists only as a fallback)
        const liveMeta = deckService.metaDecks();
        const liveLeaderboard = deckService.leaderboardDecks();
        const result = {
            topPlayers: topPlayers.slice(0, 100),
            topClans,
            topDecks: liveMeta || ROYALEAPI_META_DECKS,
            metaDecks: liveMeta || ROYALEAPI_META_DECKS,
            leaderboardDecks: liveLeaderboard || ROYALEAPI_LEADERBOARD_DECKS,
            decksUpdatedAt: deckService.updatedAt()
        };

        // Cache result
        cachedDecksData = result;
        lastDecksFetchTime = now;

        res.json(result);
    } catch (error) {
        console.error('Overview error:', error);
        res.json({
            topPlayers: [],
            topClans: [],
            topDecks: ROYALEAPI_META_DECKS,
            metaDecks: ROYALEAPI_META_DECKS,
            leaderboardDecks: ROYALEAPI_LEADERBOARD_DECKS
        });
    }
});

// ============================================================================
// Discord OAuth2 & Customer Reviews System
// ============================================================================
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1558200411687493712';
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const DISCORD_GUILD_ID = process.env.DISCORD_GUILD_ID || '1271633715390451824';

// Support multiple customer role IDs (comma-separated or fallback array)
const rawRoles = process.env.DISCORD_ROLE_IDS || process.env.DISCORD_ROLE_ID || '1272032191873945752,1303529919221071923';
const ALLOWED_ROLE_IDS = rawRoles.split(',').map(r => r.trim()).filter(Boolean);
const DISCORD_REDIRECT_URI = process.env.DISCORD_REDIRECT_URI || 'https://siegeville.eu/api/auth/discord/callback';
const REVIEWS_FILE = path.join(__dirname, 'reviews.json');
const VERIFIED_PLAYERS_FILE = path.join(__dirname, 'verified_players.json');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_COOKIE = 'sv_session';
const STATE_COOKIE = 'sv_oauth_state';
const IS_PROD = process.env.NODE_ENV === 'production' || DISCORD_REDIRECT_URI.startsWith('https://');
const ALLOWED_DESTS = ['hub', 'reviews', 'admin', 'live', 'reseller', 'rush'];
const REVIEW_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 1 review per user every 24h

// MongoDB Atlas Cloud Persistence
const { MongoClient } = require('mongodb');
const MONGODB_URI = process.env.MONGODB_URI;

let dbClient = null;
let db = null;
let reviewsCollection = null;
let verifiedPlayersCollection = null;
let sessionsCollection = null;

async function initMongoDB() {
    if (!MONGODB_URI) {
        console.warn('MONGODB_URI not set: using local JSON files (data is lost on redeploy).');
        return;
    }
    try {
        dbClient = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
        await dbClient.connect();
        db = dbClient.db('siegeville');
        reviewsCollection = db.collection('reviews');
        verifiedPlayersCollection = db.collection('verified_players');
        sessionsCollection = db.collection('sessions');
        // Mongo removes expired sessions automatically
        await sessionsCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
        await verifiedPlayersCollection.createIndex({ rawTag: 1 }).catch(() => {});
        console.log('✓ Connected successfully to MongoDB Atlas Cloud');
    } catch (e) {
        console.warn('MongoDB Atlas connection failed, using local file storage fallback:', e.message);
    }
}
initMongoDB();

// ---------------------------------------------------------------------------
// Sessions: persisted in MongoDB (survive restarts), with in-memory cache.
// Only a SHA-256 hash of the token is stored, never the token itself.
// ---------------------------------------------------------------------------
const sessionCache = new Map(); // tokenHash -> { user, hasRole, expiresAt }

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

async function createSession(data) {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const session = { ...data, expiresAt: Date.now() + SESSION_TTL_MS };
    sessionCache.set(tokenHash, session);
    if (sessionsCollection) {
        try {
            await sessionsCollection.insertOne({ _id: tokenHash, ...session, expiresAt: new Date(session.expiresAt) });
        } catch (e) {
            console.error('Mongo createSession error:', e.message);
        }
    }
    return token;
}

async function getSession(token) {
    if (!token || typeof token !== 'string') return null;
    const tokenHash = hashToken(token);
    let session = sessionCache.get(tokenHash);
    if (!session && sessionsCollection) {
        try {
            const doc = await sessionsCollection.findOne({ _id: tokenHash });
            if (doc) {
                session = { user: doc.user, hasRole: doc.hasRole, expiresAt: new Date(doc.expiresAt).getTime() };
                sessionCache.set(tokenHash, session);
            }
        } catch (e) {
            console.error('Mongo getSession error:', e.message);
        }
    }
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
        await deleteSession(token);
        return null;
    }
    return session;
}

async function deleteSession(token) {
    if (!token) return;
    const tokenHash = hashToken(token);
    sessionCache.delete(tokenHash);
    if (sessionsCollection) {
        try { await sessionsCollection.deleteOne({ _id: tokenHash }); } catch (_) {}
    }
}

// Helper to parse cookies from request headers
function getCookie(req, name) {
    const rc = req.headers.cookie;
    if (!rc) return undefined;
    for (const part of rc.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === name) {
            try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch (_) { return undefined; }
        }
    }
    return undefined;
}

function cookieString(name, value, maxAgeSec) {
    return `${name}=${value}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax; HttpOnly${IS_PROD ? '; Secure' : ''}`;
}

// Session token comes from the HttpOnly cookie (Authorization header kept for API clients)
function getRequestToken(req) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const t = authHeader.slice(7).trim();
        if (t && t !== 'null' && t !== 'undefined') return t;
    }
    return getCookie(req, SESSION_COOKIE) || null;
}

async function getRequestSession(req) {
    return getSession(getRequestToken(req));
}

// Ownership is bound to the Discord account ID. The username fallback is only
// for legacy profiles verified before discordId was stored.
function isProfileOwner(profile, session) {
    if (!profile || !session) return false;
    if (profile.discordId) return String(profile.discordId) === String(session.user.id);
    const ownerName = (profile.discordUsername || '').toLowerCase().replace(/^@/, '');
    return Boolean(ownerName) && ownerName === (session.user.username || '').toLowerCase();
}

function publicVerifiedInfo(info) {
    if (!info) return null;
    const { _id, ...rest } = info;
    return rest;
}

// ---------------------------------------------------------------------------
// Verified players storage
// ---------------------------------------------------------------------------
function readLocalVerified() {
    try {
        if (!fs.existsSync(VERIFIED_PLAYERS_FILE)) return {};
        return JSON.parse(fs.readFileSync(VERIFIED_PLAYERS_FILE, 'utf-8'));
    } catch (e) {
        return {};
    }
}

async function getVerifiedPlayer(rawTag) {
    if (verifiedPlayersCollection) {
        try {
            const doc = await verifiedPlayersCollection.findOne({ $or: [{ rawTag }, { tag: `#${rawTag}` }, { tag: rawTag }] });
            return doc ? publicVerifiedInfo(doc) : null;
        } catch (e) {
            console.error('Mongo getVerifiedPlayer error:', e);
        }
    }
    return readLocalVerified()[rawTag] || null;
}

async function getVerifiedPlayersByOwner(session) {
    const discordId = String(session.user.id);
    const username = (session.user.username || '').toLowerCase();
    let list = [];
    if (verifiedPlayersCollection) {
        try {
            list = await verifiedPlayersCollection.find({
                $or: [{ discordId: discordId }, { discordId: null }, { discordId: { $exists: false } }]
            }).toArray();
        } catch (e) {
            console.error('Mongo getVerifiedPlayersByOwner error:', e);
            list = Object.values(readLocalVerified());
        }
    } else {
        list = Object.values(readLocalVerified());
    }
    return list
        .filter(p => !p.platform && isProfileOwner(p, { user: { id: discordId, username } }))
        .map(publicVerifiedInfo);
}

async function saveVerifiedPlayer(rawTag, data) {
    const { _id, ...clean } = data;
    if (verifiedPlayersCollection) {
        try {
            await verifiedPlayersCollection.updateOne(
                { $or: [{ rawTag }, { tag: `#${rawTag}` }, { tag: rawTag }] },
                { $set: { ...clean, rawTag, tag: `#${rawTag}` } },
                { upsert: true }
            );
            return;
        } catch (e) {
            console.error('Mongo saveVerifiedPlayer error:', e);
        }
    }
    // Fallback locale
    try {
        const map = readLocalVerified();
        map[rawTag] = { ...clean, rawTag };
        fs.writeFileSync(VERIFIED_PLAYERS_FILE, JSON.stringify(map, null, 2), 'utf-8');
    } catch (e) {
        console.error('Local saveVerifiedPlayer error:', e);
    }
}

async function deleteVerifiedPlayer(rawTag) {
    if (verifiedPlayersCollection) {
        try {
            await verifiedPlayersCollection.deleteMany({ $or: [{ rawTag }, { tag: `#${rawTag}` }, { tag: rawTag }] });
            return;
        } catch (e) {
            console.error('Mongo deleteVerifiedPlayer error:', e);
        }
    }
    // Fallback locale
    try {
        const map = readLocalVerified();
        delete map[rawTag];
        fs.writeFileSync(VERIFIED_PLAYERS_FILE, JSON.stringify(map, null, 2), 'utf-8');
    } catch (e) {
        console.error('Local deleteVerifiedPlayer error:', e);
    }
}

// ---------------------------------------------------------------------------
// Reviews storage
// ---------------------------------------------------------------------------
function readLocalReviews() {
    try {
        if (!fs.existsSync(REVIEWS_FILE)) return [];
        return JSON.parse(fs.readFileSync(REVIEWS_FILE, 'utf-8'));
    } catch (e) {
        return [];
    }
}

async function getReviews() {
    if (reviewsCollection) {
        try {
            const list = await reviewsCollection.find({}).sort({ timestamp: -1 }).limit(500).toArray();
            return list.map(({ _id, ...rest }) => rest);
        } catch (e) {
            console.error('Mongo getReviews error:', e);
        }
    }
    return readLocalReviews();
}

async function getLastReviewByUser(discordId) {
    if (reviewsCollection) {
        try {
            return await reviewsCollection.findOne({ discordId: String(discordId) }, { sort: { timestamp: -1 } });
        } catch (e) {
            console.error('Mongo getLastReviewByUser error:', e);
        }
    }
    return readLocalReviews().find(r => String(r.discordId) === String(discordId)) || null;
}

async function insertReview(review) {
    if (reviewsCollection) {
        try {
            await reviewsCollection.insertOne({ ...review });
            return;
        } catch (e) {
            console.error('Mongo insertReview error:', e);
        }
    }
    // Fallback locale
    try {
        const reviews = readLocalReviews();
        reviews.unshift(review);
        fs.writeFileSync(REVIEWS_FILE, JSON.stringify(reviews, null, 2), 'utf-8');
    } catch (e) {
        console.error('Local insertReview error:', e);
    }
}

// 1. Initiate Discord OAuth2 login
app.get('/api/auth/discord', (req, res) => {
    const dest = ALLOWED_DESTS.includes(req.query.dest) ? req.query.dest : 'reviews';
    const nonce = crypto.randomBytes(16).toString('hex');
    const statePayload = Buffer.from(JSON.stringify({ dest, nonce })).toString('base64url');

    // The nonce is checked on callback to prevent login CSRF
    res.setHeader('Set-Cookie', cookieString(STATE_COOKIE, nonce, 10 * 60));

    const params = new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        redirect_uri: DISCORD_REDIRECT_URI,
        response_type: 'code',
        scope: 'identify guilds.members.read',
        state: statePayload
    });
    res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

// 2. OAuth2 Callback handler
app.get('/api/auth/discord/callback', async (req, res) => {
    const code = req.query.code;
    if (!code || typeof code !== 'string') {
        return res.redirect('/#reviews?auth=error&reason=no_code');
    }

    // Validate state against the nonce cookie
    let targetDest = 'hub';
    try {
        const parsed = JSON.parse(Buffer.from(String(req.query.state || ''), 'base64url').toString('utf8'));
        const expectedNonce = getCookie(req, STATE_COOKIE);
        if (!expectedNonce || parsed.nonce !== expectedNonce) {
            return res.redirect('/#reviews?auth=error&reason=state');
        }
        if (ALLOWED_DESTS.includes(parsed.dest)) targetDest = parsed.dest;
    } catch (e) {
        return res.redirect('/#reviews?auth=error&reason=state');
    }

    try {
        // Exchange code for Access Token
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: DISCORD_CLIENT_ID,
                client_secret: DISCORD_CLIENT_SECRET,
                grant_type: 'authorization_code',
                code: code,
                redirect_uri: DISCORD_REDIRECT_URI
            })
        });

        if (!tokenRes.ok) {
            const err = await tokenRes.text();
            console.error('Discord Token Exchange Error:', err);
            return res.redirect('/#reviews?auth=error&reason=token_exchange');
        }

        const tokenData = await tokenRes.json();
        const accessToken = tokenData.access_token;

        // Fetch User Identity
        const userRes = await fetch('https://discord.com/api/users/@me', {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        if (!userRes.ok) {
            return res.redirect('/#reviews?auth=error&reason=user_fetch');
        }
        const user = await userRes.json();

        // Check guild member role against allowed customer roles
        let hasCustomerRole = false;
        try {
            const memberRes = await fetch(`https://discord.com/api/users/@me/guilds/${DISCORD_GUILD_ID}/member`, {
                headers: { 'Authorization': `Bearer ${accessToken}` }
            });
            if (memberRes.ok) {
                const member = await memberRes.json();
                const roles = member.roles || [];
                hasCustomerRole = ALLOWED_ROLE_IDS.some(r => roles.includes(r));
            }
        } catch (e) {
            console.error('Guild member check error:', e);
        }


        const defaultAvatar = user.discriminator && user.discriminator !== '0'
            ? `https://cdn.discordapp.com/embed/avatars/${Number(user.discriminator) % 5}.png`
            : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
        const avatarUrl = user.avatar
            ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
            : defaultAvatar;

        const sessionToken = await createSession({
            user: {
                id: user.id,
                username: user.username,
                globalName: user.global_name || user.username,
                avatar: avatarUrl
            },
            hasRole: hasCustomerRole
        });

        // Session lives ONLY in an HttpOnly cookie (never in the URL or localStorage)
        res.setHeader('Set-Cookie', [
            cookieString(SESSION_COOKIE, sessionToken, SESSION_TTL_MS / 1000),
            cookieString(STATE_COOKIE, '', 0)
        ]);

        res.redirect(targetDest === 'admin' ? '/admin' : targetDest === 'live' ? '/live' : targetDest === 'reseller' ? '/reseller' : targetDest === 'rush' ? '/rush' : `/#${targetDest}`);
    } catch (error) {
        console.error('Discord callback exception:', error);
        res.redirect('/#reviews');
    }
});

// 3. Verify current session
app.get('/api/auth/me', async (req, res) => {
    const session = await getRequestSession(req);
    if (!session) return res.status(401).json({ authenticated: false });

    if (session.user && !session.user.avatar && session.user.id) {
        session.user.avatar = `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(session.user.id) >> 22n) % 6n)}.png`;
    }

    let claimedProfiles = [];
    try {
        claimedProfiles = await getVerifiedPlayersByOwner(session);
    } catch (e) {
        console.error('Error finding claimed profiles:', e);
    }

    res.json({
        authenticated: true,
        user: session.user,
        hasRole: session.hasRole,
        isAdmin: isAdmin(session),
        claimedProfiles: claimedProfiles,
    });
});

// 3b. Logout: destroy the session server-side and clear the cookie
app.post('/api/auth/logout', async (req, res) => {
    await deleteSession(getRequestToken(req));
    res.setHeader('Set-Cookie', cookieString(SESSION_COOKIE, '', 0));
    res.json({ success: true });
});

// 3b. My subscriptions: the Matrix keys linked to THIS Discord account.
// matrix-api is asked only for the logged-in user's own Discord ID, so a user
// never sees anyone else's keys. Keys are linked when staff create them with
// the customer's Discord ID (Neo/Jarvis "create key ... for <ID/@user>").
const SUB_PRODUCT_NAMES = { antirecoil: 'SiegeVille Recoil', screenfusion: 'ScreenFusion', futrix: 'FUTrix Pro', remote: 'Matrix Remote Control' };
app.get('/api/me/subscriptions', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = await getRequestSession(req);
    if (!session || !session.user || !/^\d{17,20}$/.test(String(session.user.id))) {
        return res.status(401).json({ error: 'Log in with Discord first.' });
    }
    const base = String(process.env.MATRIX_API_URL || '').replace(/\/+$/, '');
    const key = process.env.MATRIX_API_KEY;
    if (!base || !key) return res.status(503).json({ error: 'Subscriptions are not available right now.' });
    try {
        const r = await fetch(`${base}/admin/codici/cliente?q=${encodeURIComponent(String(session.user.id))}`, {
            headers: { 'X-Api-Key': key },
            signal: AbortSignal.timeout(10000),
        });
        const data = await r.json().catch(() => null);
        if (!r.ok || !data || !data.ok) throw new Error((data && data.msg) || `matrix-api ${r.status}`);
        const now = data.ora || Date.now();
        const subs = (data.codici || [])
            // Only rows linked by Discord ID: a key whose free-text username happens to equal the ID is not proof.
            .filter(c => String(c.discord_id || '') === String(session.user.id))
            .map(c => {
                let status;
                if (!c.usato_il) status = 'unused';
                else if (c.stato == null) status = 'removed';
                else if (c.stato === 'sospesa') status = 'suspended';
                else if (c.stato === 'revocata') status = 'revoked';
                else if (c.stato !== 'attiva') status = 'inactive';
                else if (c.scade && c.scade <= now) status = 'expired';
                else status = 'active';
                return {
                    key: c.codice,
                    product: c.prodotto_id,
                    productName: SUB_PRODUCT_NAMES[c.prodotto_id] || c.prodotto_id,
                    days: c.giorni == null ? null : c.giorni,
                    status,
                    created: c.creato || null,
                    redeemed: c.usato_il || null,
                    expires: c.usato_il ? (c.scade || null) : null,
                    daysLeft: status === 'active' && c.scade ? Math.max(0, Math.floor((c.scade - now) / 86400000)) : null,
                    pcs: c.usato_il ? Number(c.pc || 0) : null,
                    maxPcs: c.max_pc == null ? null : Number(c.max_pc),
                };
            });
        res.json({ subscriptions: subs, now });
    } catch (e) {
        console.error('Subscriptions lookup failed:', e.message);
        res.status(502).json({ error: 'Could not load your subscriptions, try again in a moment.' });
    }
});

// 4. Get all published reviews
app.get('/api/reviews', async (req, res) => {
    const reviews = await getReviews();
    res.json(reviews);
});

// 5. Submit a new review (role protected)
app.post('/api/reviews', async (req, res) => {
    const session = await getRequestSession(req);
    if (!session) {
        return res.status(401).json({ error: 'You must log in with Discord.' });
    }

    if (!session.hasRole) {
        return res.status(403).json({
            error: 'Permission denied. Only customers with the verified Discord buyer role can submit a review.'
        });
    }

    const { stars, category } = req.body || {};
    // The written part is optional: a review can be just the star rating
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (content.length > 1000) {
        return res.status(400).json({ error: 'Review text must be at most 1000 characters.' });
    }

    const last = await getLastReviewByUser(session.user.id);
    if (last && Date.now() - last.timestamp < REVIEW_COOLDOWN_MS) {
        return res.status(429).json({ error: 'You already published a review in the last 24 hours.' });
    }

    const parsedStars = Math.min(5, Math.max(1, parseInt(stars, 10) || 5));
    const safeCategory = (typeof category === 'string' && category.trim()) ? category.trim().slice(0, 40) : 'General Service';

    const newReview = {
        id: 'rev_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
        author: session.user.globalName || session.user.username,
        discordId: String(session.user.id),
        avatar: session.user.avatar,
        stars: parsedStars,
        category: safeCategory,
        content,
        timestamp: Date.now(),
        verified: true
    };

    await insertReview(newReview);

    res.json({ success: true, review: newReview });
});

// ---------------------------------------------------------------------------
// Player ownership verification
// Each method must prove the player CHANGED something after the challenge was
// issued, otherwise anyone could "verify" an account that already matches.
// ---------------------------------------------------------------------------
// In-memory challenges: `${discordId}:${tag}` -> challenge
const activeVerificationChallenges = new Map();
const CHALLENGE_TTL_MS = 15 * 60 * 1000;

const VERIFICATION_POOL = [
    'Skeletons', 'Ice Spirit', 'Electro Spirit', 'Fire Spirit', 'Goblins', 'Bats', 'Knight', 'Archers',
    'Spear Goblins', 'Minions', 'Bomber', 'Barbarians', 'Firecracker', 'Royal Giant', 'Mortar',
    'Cannon', 'Arrows', 'Zap', 'Giant Snowball', 'Tesla', 'Musketeer', 'Valkyrie', 'Mini P.E.K.K.A',
    'Hog Rider', 'Mega Minion', 'Goblin Cage', 'Skeleton Army', 'Fireball', 'Tombstone', 'Witch'
].map(name => ({
    name,
    icon: `https://cdn.royaleapi.com/static/img/cards-150/${name.toLowerCase().replace(/\./g, '').replace(/\s+/g, '-')}.png`
}));

function challengeKey(session, rawTag) {
    return `${session.user.id}:${rawTag}`;
}

async function fetchPlayerSnapshot(rawTag) {
    const encodedTag = formatTag(rawTag);
    const [playerRes, battlesRes] = await Promise.all([
        fetch(`${BASE_URL}/players/${encodedTag}`, { headers: supercellHeaders() }),
        fetch(`${BASE_URL}/players/${encodedTag}/battlelog`, { headers: supercellHeaders() }).catch(() => null)
    ]);
    if (!playerRes.ok) return { error: playerRes.status };

    const player = await playerRes.json();
    let battles = [];
    try {
        if (battlesRes && battlesRes.ok) {
            const data = await battlesRes.json();
            if (Array.isArray(data)) battles = data;
        }
    } catch (_) {}

    const deckCards = (player.currentDeck || []).map(c => c.name.toLowerCase().trim());
    const lastBattle = battles[0];
    const lastBattleCards = (lastBattle?.team?.[0]?.cards || []).map(c => c.name.toLowerCase().trim());
    return {
        player,
        cards: [...new Set([...deckCards, ...lastBattleCards])],
        lastBattleTime: lastBattle?.battleTime || null
    };
}

async function isClanMember(clanTag, rawTag) {
    try {
        const r = await fetch(`${BASE_URL}/clans/${formatTag(clanTag)}/members`, { headers: supercellHeaders() });
        if (!r.ok) return false;
        const data = await r.json();
        return (data.items || []).some(m => m.tag.replace('#', '').toUpperCase() === rawTag);
    } catch (_) {
        return false;
    }
}

async function getOfficialClan() {
    let officialClan = { name: 'SiegeVille', tag: '#J222YVGG' };
    try {
        const adminRes = await fetch(`${BASE_URL}/players/${formatTag('GQGLY0')}`, { headers: supercellHeaders() });
        if (adminRes.ok) {
            const adminData = await adminRes.json();
            if (adminData.clan && adminData.clan.tag) {
                officialClan = { name: adminData.clan.name, tag: adminData.clan.tag };
            }
        }
    } catch (_) {}
    return officialClan;
}

// Step A: Request a new challenge (valid for 15 minutes). Requires Discord login.
app.post('/api/player/verify/challenge', async (req, res) => {
    try {
        if (!API_KEY) return res.status(500).json({ error: 'Supercell API key not configured on server.' });

        const session = await getRequestSession(req);
        if (!session) {
            return res.status(401).json({ error: 'Log in with Discord first to claim a profile.' });
        }

        const rawTag = cleanTag(req.body?.playerTag);
        if (!rawTag) return res.status(400).json({ error: 'A valid Player Tag is required.' });

        const existing = await getVerifiedPlayer(rawTag);
        if (existing && !isProfileOwner(existing, session)) {
            return res.status(409).json({ error: 'This profile is already verified by another Discord account.' });
        }

        // Only ONE Discord account at a time can be verifying a given tag.
        // Otherwise, when the real owner joins the clan, a second person with
        // a pending challenge on the same tag would pass too.
        for (const [key, ch] of activeVerificationChallenges) {
            if (Date.now() > ch.expiresAt) { activeVerificationChallenges.delete(key); continue; }
            if (key.endsWith(`:${rawTag}`) && key !== challengeKey(session, rawTag)) {
                return res.status(409).json({ error: 'Someone else is verifying this player right now. Try again in 15 minutes.' });
            }
        }

        const snapshot = await fetchPlayerSnapshot(rawTag);
        if (snapshot.error) {
            return res.status(snapshot.error === 404 ? 404 : 502).json({ error: 'Player not found on Supercell servers.' });
        }

        // Pick a card the player is NOT currently using, so equipping it proves control
        const candidates = VERIFICATION_POOL.filter(c => !snapshot.cards.includes(c.name.toLowerCase()));
        const pool = candidates.length > 0 ? candidates : VERIFICATION_POOL;
        const randomCard = pool[crypto.randomInt(pool.length)];

        const officialClan = await getOfficialClan();
        const wasInOfficialClan = await isClanMember(officialClan.tag, rawTag);

        const challengeData = {
            card: randomCard.name,
            cardData: randomCard,
            officialClan: officialClan,
            expiresAt: Date.now() + CHALLENGE_TTL_MS
        };

        track(req, 'claim_start', `#${rawTag}`, { discordId: String(session.user.id) });

        activeVerificationChallenges.set(challengeKey(session, rawTag), {
            ...challengeData,
            // Baseline used to prove a change happened after the challenge
            initialLastBattleTime: snapshot.lastBattleTime,
            initialDeck: snapshot.cards,
            wasInOfficialClan
        });

        res.json({
            success: true,
            playerTag: `#${rawTag}`,
            challenge: challengeData
        });
    } catch (e) {
        console.error('Challenge generation error:', e);
        res.status(500).json({ error: 'Failed to generate verification challenge.' });
    }
});

// Step B: Confirm the challenge
app.post('/api/player/verify/confirm', async (req, res) => {
    try {
        if (!API_KEY) {
            return res.status(500).json({ error: 'Supercell API key not configured on server.' });
        }

        const session = await getRequestSession(req);
        if (!session) {
            return res.status(401).json({ error: 'Log in with Discord first to claim a profile.' });
        }

        const { discordUsername, bio } = req.body || {};
        const rawTag = cleanTag(req.body?.playerTag);
        if (!rawTag) return res.status(400).json({ error: 'A valid Player Tag is required.' });

        const key = challengeKey(session, rawTag);
        const challenge = activeVerificationChallenges.get(key);

        if (!challenge || Date.now() > challenge.expiresAt) {
            activeVerificationChallenges.delete(key);
            return res.status(400).json({
                error: 'Verification session expired. Please request a new verification challenge.'
            });
        }

        const existing = await getVerifiedPlayer(rawTag);
        if (existing && !isProfileOwner(existing, session)) {
            return res.status(409).json({ error: 'This profile is already verified by another Discord account.' });
        }

        const snapshot = await fetchPlayerSnapshot(rawTag);
        if (snapshot.error) {
            return res.status(502).json({ error: 'Unable to reach Supercell API to verify account.' });
        }

        let verifiedBy = null;
        const officialTag = challenge.officialClan?.tag || '#J222YVGG';

        // Check 1: player JOINED the official clan after the challenge was issued
        if (!challenge.wasInOfficialClan && await isClanMember(officialTag, rawTag)) {
            verifiedBy = `Official Clan Check (${officialTag})`;
        }

        // Check 2: the requested card (absent before) is now in the deck / a new battle
        const targetCard = challenge.card.toLowerCase().trim();
        if (!verifiedBy && !challenge.initialDeck.includes(targetCard) && snapshot.cards.includes(targetCard)) {
            verifiedBy = `Card Challenge (${challenge.card})`;
        }

        if (!verifiedBy) {
            return res.status(400).json({
                error: `Not detected yet. Either: 1) Join clan "${challenge.officialClan?.name || 'SiegeVille'}" (${officialTag}) for a few seconds, OR 2) Equip "${challenge.card}" in your deck and play 1 match!`
            });
        }

        // Verified!
        activeVerificationChallenges.delete(key);

        const contactDiscord = (typeof discordUsername === 'string' && discordUsername.trim())
            ? discordUsername.trim().replace(/^@/, '').slice(0, 40)
            : session.user.username;

        const verifiedInfo = {
            ...(existing || {}),
            tag: `#${rawTag}`,
            playerName: snapshot.player.name || rawTag,
            discordUsername: contactDiscord,
            discordId: String(session.user.id),
            bio: typeof bio === 'string' ? bio.trim().slice(0, 150) : (existing?.bio || ''),
            customTheme: existing?.customTheme || 'cyberpunk',
            customBanner: existing?.customBanner || '',
            verifiedBy,
            verifiedAt: Date.now()
        };

        await saveVerifiedPlayer(rawTag, verifiedInfo);

        // Invalidate player cache so the badge appears instantly
        playerCache.delete(rawTag);
        track(req, 'claim_done', `#${rawTag}`, { method: verifiedBy, discordId: String(session.user.id) });

        res.json({
            success: true,
            message: 'Ownership confirmed! Your account is now verified.',
            verifiedInfo: publicVerifiedInfo(verifiedInfo)
        });
    } catch (error) {
        console.error('Player verify confirm error:', error);
        res.status(500).json({ error: 'Server error during player verification.' });
    }
});

function cleanString(value, max, fallback = '') {
    return typeof value === 'string' ? value.trim().slice(0, max) : fallback;
}

// Accepts "name", "@name" or a full profile link (tiktok.com/@name, instagram.com/name, ...)
function cleanHandle(value, max, fallback = '') {
    if (typeof value !== 'string') return fallback;
    let v = value.trim();
    if (/^(https?:\/\/)?(www\.|m\.|vm\.)?[a-z0-9.-]+\.[a-z]{2,}\//i.test(v)) {
        v = v.replace(/^https?:\/\//i, '').split(/[?#]/)[0].replace(/\/+$/, '');
        const parts = v.split('/').filter(Boolean);
        v = parts.length > 1 ? parts[parts.length - 1] : '';
    }
    return v.replace(/^@+/, '').replace(/\s+/g, '').slice(0, max);
}

// TikTok: a name, or the share link copied from the TikTok app (the app opens
// its own share links on the profile; plain profile URLs often open the feed)
function cleanTiktok(value, existing) {
    if (typeof value !== 'string') return { tiktok: existing.tiktok || '', tiktokUrl: existing.tiktokUrl || '' };
    const v = value.trim();
    if (!v) return { tiktok: '', tiktokUrl: '' };
    let u = null;
    try { u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`); } catch (_) { u = null; }
    if (u && /(^|\.)tiktok\.com$/i.test(u.hostname) && u.pathname.length > 1) {
        const url = `https://${u.hostname}${u.pathname}${u.search}`.slice(0, 300);
        const m = u.pathname.match(/^\/@([A-Za-z0-9._]{1,40})/);
        return { tiktok: m ? m[1] : (existing.tiktok || ''), tiktokUrl: url };
    }
    return { tiktok: cleanHandle(v, 50, ''), tiktokUrl: '' };
}

// Only http(s) URLs are accepted for links and images
function cleanUrl(value, max, fallback = '') {
    if (typeof value !== 'string') return fallback;
    const v = value.trim().slice(0, max);
    if (!v) return '';
    const withProto = /^https?:\/\//i.test(v) ? v : `https://${v}`;
    try {
        const u = new URL(withProto);
        return (u.protocol === 'https:' || u.protocol === 'http:') ? withProto : '';
    } catch (_) {
        return '';
    }
}

// Update profile details. Only the authenticated Discord owner can edit.
app.post('/api/player/verify/update', async (req, res) => {
    try {
        const body = req.body || {};
        const rawTag = cleanTag(body.playerTag);
        if (!rawTag) return res.status(400).json({ error: 'A valid Player Tag is required.' });

        const existing = await getVerifiedPlayer(rawTag);
        if (!existing) {
            return res.status(404).json({ error: 'This profile is not verified yet.' });
        }

        const session = await getRequestSession(req);
        if (!session) {
            return res.status(401).json({ error: 'Unauthorized. You must log in with your verified Discord account to edit this profile.' });
        }

        if (!isProfileOwner(existing, session)) {
            return res.status(403).json({ error: 'Permission denied. You are not the verified owner of this profile.' });
        }

        const validThemes = ['cyberpunk', 'gold', 'crimson', 'emerald', 'amethyst', 'obsidian'];
        const selectedTheme = validThemes.includes(body.customTheme) ? body.customTheme : (existing.customTheme || 'cyberpunk');

        const updatedInfo = {
            ...existing,
            // Bind legacy (username-only) profiles to the Discord ID on first edit
            discordId: String(session.user.id),
            discordUsername: cleanHandle(body.discordUsername, 40, existing.discordUsername || ''),
            bio: cleanString(body.bio, 150, existing.bio || ''),
            website: cleanUrl(body.website, 120, existing.website || ''),
            twitter: cleanHandle(body.twitter, 50, existing.twitter || ''),
            instagram: cleanHandle(body.instagram, 50, existing.instagram || ''),
            youtube: cleanString(body.youtube, 100, existing.youtube || ''),
            twitch: cleanHandle(body.twitch, 50, existing.twitch || ''),
            ...cleanTiktok(body.tiktok, existing),
            customTheme: selectedTheme,
            customBanner: cleanUrl(body.customBanner, 300, existing.customBanner || ''),
            customAvatar: cleanUrl(body.customAvatar, 300, existing.customAvatar || ''),
            showDiscord: body.showDiscord !== undefined ? Boolean(body.showDiscord) : (existing.showDiscord !== false),
            showSocials: body.showSocials !== undefined ? Boolean(body.showSocials) : (existing.showSocials !== false),
            showBio: body.showBio !== undefined ? Boolean(body.showBio) : (existing.showBio !== false),
            updatedAt: Date.now()
        };

        await saveVerifiedPlayer(rawTag, updatedInfo);
        playerCache.delete(rawTag);

        res.json({
            success: true,
            message: 'Profile details updated successfully.',
            verifiedInfo: publicVerifiedInfo(updatedInfo)
        });
    } catch (err) {
        console.error('Error updating profile:', err);
        res.status(500).json({ error: 'Failed to update profile details.' });
    }
});

// Unlink / disconnect verified profile ownership (owner only)
app.post('/api/player/verify/unlink', async (req, res) => {
    try {
        const rawTag = cleanTag(req.body?.playerTag);
        if (!rawTag) return res.status(400).json({ error: 'A valid Player Tag is required.' });

        const session = await getRequestSession(req);
        if (!session) return res.status(401).json({ error: 'Unauthorized.' });

        const existing = await getVerifiedPlayer(rawTag);
        if (!existing) return res.status(404).json({ error: 'This profile is not verified.' });
        if (!isProfileOwner(existing, session)) return res.status(403).json({ error: 'Permission denied.' });

        await deleteVerifiedPlayer(rawTag);
        playerCache.delete(rawTag);

        res.json({
            success: true,
            message: 'Profile ownership disconnected successfully.'
        });
    } catch (err) {
        console.error('Error unlinking profile:', err);
        res.status(500).json({ error: 'Failed to disconnect profile.' });
    }
});


// ============================================================================
// Admin panel (only the Discord IDs listed here can access it)
// ============================================================================
const ADMIN_DISCORD_IDS = (process.env.ADMIN_DISCORD_IDS || [
    '1383392670487019532', // Dev (dxveblud)
    '334786851460087808',  // Proprietario
].join(',')).split(',').map(id => id.trim()).filter(Boolean);

function isAdmin(session) {
    return Boolean(session) && ADMIN_DISCORD_IDS.includes(String(session.user.id));
}

async function requireAdmin(req, res, next) {
    const session = await getRequestSession(req);
    if (!session) return res.status(401).json({ error: 'Log in with Discord first.' });
    if (!isAdmin(session)) return res.status(403).json({ error: 'Admins only.' });
    req.session = session;
    next();
}

async function getAllVerifiedPlayers() {
    if (verifiedPlayersCollection) {
        try {
            const list = await verifiedPlayersCollection.find({}).sort({ verifiedAt: -1 }).toArray();
            return list.map(publicVerifiedInfo);
        } catch (e) {
            console.error('Mongo getAllVerifiedPlayers error:', e);
        }
    }
    return Object.values(readLocalVerified()).sort((a, b) => (b.verifiedAt || 0) - (a.verifiedAt || 0));
}

async function deleteReview(id) {
    if (reviewsCollection) {
        try {
            const r = await reviewsCollection.deleteOne({ id });
            return r.deletedCount > 0;
        } catch (e) {
            console.error('Mongo deleteReview error:', e);
        }
    }
    const reviews = readLocalReviews();
    const filtered = reviews.filter(r => r.id !== id);
    fs.writeFileSync(REVIEWS_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
    return filtered.length !== reviews.length;
}

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
    const [reviews, profiles] = await Promise.all([getReviews(), getAllVerifiedPlayers()]);
    const avgStars = reviews.length
        ? (reviews.reduce((sum, r) => sum + (r.stars || 0), 0) / reviews.length).toFixed(2)
        : null;
    res.json({
        admin: req.session.user,
        stats: {
            reviews: reviews.length,
            avgStars,
            verifiedProfiles: profiles.length,
            cachedPlayers: playerCache.size,
            database: verifiedPlayersCollection ? 'MongoDB' : 'Local files',
            turnstile: TURNSTILE_ENABLED ? 'On' : 'Off',
            uptimeSec: Math.round(process.uptime())
        },
        reviews,
        profiles
    });
});

app.post('/api/admin/reviews/delete', requireAdmin, async (req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string' || !id) return res.status(400).json({ error: 'Review id required.' });
    const ok = await deleteReview(id);
    if (!ok) return res.status(404).json({ error: 'Review not found.' });
    res.json({ success: true });
});

app.post('/api/admin/profiles/unlink', requireAdmin, async (req, res) => {
    const rawTag = cleanTag(req.body?.playerTag);
    if (!rawTag) return res.status(400).json({ error: 'A valid Player Tag is required.' });
    await deleteVerifiedPlayer(rawTag);
    playerCache.delete(rawTag);
    res.json({ success: true });
});

// Analytics (visits, clicks, time on site, searches, claims)
const analyticsApi = setupAnalytics(app, {
    getDb: () => db,
    requireAdmin,
    getVerifiedProfiles: getAllVerifiedPlayers,
    getSessionUser: async (req) => {
        const session = await getRequestSession(req);
        return session && session.user ? { id: session.user.id, username: session.user.username } : null;
    }
});

// Remote Control prices and reseller program (keys are created on matrix-api)
setupReseller(app, {
    getDb: () => db,
    getSession: getRequestSession,
    isAdmin,
    requireDb: Boolean(MONGODB_URI),    matrix: matrixClient({ url: process.env.MATRIX_API_URL, key: process.env.MATRIX_API_KEY }),
});

setupSpin(app, {
    getDb: () => db,
    getSession: getRequestSession,
    isAdmin,
    requireDb: Boolean(MONGODB_URI),
});

function track(req, type, label, extra) {
    analyticsApi.trackServerEvent(req, type, label, extra).catch(() => {});
}

const { setupSellAuth } = require('./sellauth');

setupSellAuth(app);

app.listen(PORT, () => {
    console.log(`Clash Royale Tracker avviato su: http://localhost:${PORT}`);
});

