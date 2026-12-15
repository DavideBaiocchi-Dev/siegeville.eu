// ============================================================================
// First-party analytics: visits (IP, country, device), clicks, views,
// time on site, searches and profile claims. Data is kept for 30 days.
// IPs are stored truncated (last IPv4 octet / IPv6 beyond /48 zeroed) and
// no device fingerprint, graphics card or city is collected.
// Stored in MongoDB when available, otherwise in memory (lost on restart).
// ============================================================================
const crypto = require('crypto');

const RETENTION_DAYS = 30;
const ONLINE_WINDOW_MS = 45 * 1000;
const MAX_EVENTS_PER_BEAT = 50;
const MAX_BEAT_SECONDS = 30;
const MEMORY_MAX_VISITS = 5000;
const MEMORY_MAX_EVENTS = 50000;

const regionNames = (() => {
    try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch (_) { return null; }
})();

function countryName(code) {
    if (!code || code === 'XX' || code === 'T1') return 'Unknown';
    try { return regionNames ? regionNames.of(code) : code; } catch (_) { return code; }
}

function parseUserAgent(ua = '') {
    const s = String(ua);
    let device = 'Desktop';
    if (/iPad|Tablet/i.test(s)) device = 'Tablet';
    else if (/Mobi|Android|iPhone/i.test(s)) device = 'Mobile';
    if (/bot|crawler|spider|crawling|preview|headless|lighthouse|facebookexternalhit|whatsapp|discordbot|telegrambot/i.test(s)) device = 'Bot';

    let browser = 'Other', browserVersion = '';
    const pick = (re) => { const m = s.match(re); return m ? m[1] : ''; };
    if (/Edg\//.test(s)) { browser = 'Edge'; browserVersion = pick(/Edg\/([\d]+)/); }
    else if (/OPR\/|Opera/.test(s)) { browser = 'Opera'; browserVersion = pick(/OPR\/([\d]+)/); }
    else if (/SamsungBrowser/.test(s)) { browser = 'Samsung'; browserVersion = pick(/SamsungBrowser\/([\d]+)/); }
    else if (/FxiOS\//.test(s)) { browser = 'Firefox'; browserVersion = pick(/FxiOS\/([\d]+)/); }
    else if (/Firefox\//.test(s)) { browser = 'Firefox'; browserVersion = pick(/Firefox\/([\d]+)/); }
    else if (/CriOS\//.test(s)) { browser = 'Chrome'; browserVersion = pick(/CriOS\/([\d]+)/); }
    else if (/Instagram/.test(s)) browser = 'Instagram app';
    else if (/musical_ly|BytedanceWebview|TikTok/i.test(s)) browser = 'TikTok app';
    else if (/FBAN|FBAV/.test(s)) browser = 'Facebook app';
    else if (/Chrome\//.test(s)) { browser = 'Chrome'; browserVersion = pick(/Chrome\/([\d]+)/); }
    else if (/Safari\//.test(s)) { browser = 'Safari'; browserVersion = pick(/Version\/([\d.]+)/); }

    let os = 'Other', osVersion = '', model = '';
    if (/Windows NT/.test(s)) { os = 'Windows'; osVersion = pick(/Windows NT ([\d.]+)/) === '10.0' ? '10/11' : pick(/Windows NT ([\d.]+)/); }
    else if (/iPhone|iPad|iPod/.test(s)) { os = 'iOS'; osVersion = pick(/OS ([\d_]+) like Mac/).replace(/_/g, '.'); model = /iPad/.test(s) ? 'iPad' : 'iPhone'; }
    else if (/Android/.test(s)) {
        os = 'Android'; osVersion = pick(/Android ([\d.]+)/);
        const m = s.match(/Android [\d.]+;(?: [a-z]{2}[-_][A-Za-z]{2};)? ([^;)]+?)(?: Build|\))/);
        if (m && !/^K$/.test(m[1].trim())) model = m[1].trim().slice(0, 40);
    }
    else if (/CrOS/.test(s)) os = 'ChromeOS';
    else if (/Mac OS X|Macintosh/.test(s)) { os = 'macOS'; osVersion = pick(/Mac OS X ([\d_]+)/).replace(/_/g, '.'); }
    else if (/Linux/.test(s)) os = 'Linux';

    return { device, browser, browserVersion, os, osVersion, model };
}

function isPrivateIp(ip) {
    return !ip || ip === '::1' || ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80');
}

function clientIp(req) {
    // Render/Cloudflare put the real visitor IP in these headers
    const direct = req.headers['cf-connecting-ip'] || req.headers['true-client-ip'];
    if (typeof direct === 'string' && direct) return direct.trim().replace(/^::ffff:/, '');
    const xff = req.headers['x-forwarded-for'];
    const first = typeof xff === 'string' ? xff.split(',')[0].trim() : '';
    return (first || req.ip || '').replace(/^::ffff:/, '');
}

// Truncated IP for storage: enough to group visits and spot abuse without
// identifying a single household
function anonIp(ip) {
    ip = String(ip || '');
    if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.replace(/\.\d+$/, '.0');
    if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::';
    return ip;
}

// Location & network lookup: Cloudflare headers when present, plus a cached
// free GeoIP lookup for region, city and internet provider
const geoCache = new Map();
async function lookupGeo(req, ip) {
    const cfCountry = typeof req.headers['cf-ipcountry'] === 'string' ? req.headers['cf-ipcountry'].toUpperCase() : '';
    const base = { countryCode: cfCountry && cfCountry !== 'XX' ? cfCountry : 'XX', region: '', city: '', isp: '', org: '', asn: '', geoTz: '' };
    if (isPrivateIp(ip)) return base;
    if (geoCache.has(ip)) return { ...geoCache.get(ip), countryCode: geoCache.get(ip).countryCode !== 'XX' ? geoCache.get(ip).countryCode : base.countryCode };

    let geo = { ...base };
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        const r = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code,connection,timezone`, { signal: controller.signal });
        clearTimeout(timer);
        if (r.ok) {
            const d = await r.json();
            if (d.success) {
                geo = {
                    countryCode: d.country_code || base.countryCode,
                    region: d.region || '',
                    city: d.city || '',
                    isp: d.connection?.isp || '',
                    org: d.connection?.org || '',
                    asn: d.connection?.asn ? `AS${d.connection.asn}` : '',
                    geoTz: d.timezone?.id || ''
                };
            }
        }
    } catch (_) {}
    if (geoCache.size > 5000) geoCache.delete(geoCache.keys().next().value);
    geoCache.set(ip, geo);
    return geo;
}

// Hosting / datacenter networks: visits from these are usually VPNs, proxies or bots
const DATACENTER_RE = /amazon|aws|google cloud|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|contabo|oracle|alibaba|tencent|choopa|m247|datacamp|leaseweb|scaleway|cloudflare|fastly|hosting|server|vpn|proxy|private internet|nord|surfshark|expressvpn|mullvad|proton/i;

function cleanText(v, max) {
    return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function refHost(ref) {
    try {
        if (!ref) return '';
        return new URL(ref).hostname.replace(/^www\./, '');
    } catch (_) {
        return '';
    }
}

function setupAnalytics(app, { getDb, requireAdmin, getVerifiedProfiles, getSessionUser = async () => null }) {
    // In-memory fallback
    const memVisits = new Map();
    const memEvents = [];
    let indexesReady = false;

    // Create a TTL index, or shorten an existing one (createIndex refuses to
    // change expireAfterSeconds on its own)
    async function ttlIndex(db, col, key, ttl) {
        try {
            await col.createIndex(key, { expireAfterSeconds: ttl });
        } catch (e) {
            if (e.code !== 85 && e.codeName !== 'IndexOptionsConflict') throw e;
            await db.command({ collMod: col.collectionName, index: { keyPattern: key, expireAfterSeconds: ttl } });
        }
    }

    async function cols() {
        const db = getDb();
        if (!db) return null;
        const visits = db.collection('analytics_visits');
        const events = db.collection('analytics_events');
        if (!indexesReady) {
            indexesReady = true;
            const ttl = RETENTION_DAYS * 24 * 3600;
            await Promise.all([
                ttlIndex(db, visits, { startedAt: 1 }, ttl),
                visits.createIndex({ lastSeen: -1 }),
                ttlIndex(db, events, { at: 1 }, ttl),
                events.createIndex({ vid: 1, at: 1 }),
                events.createIndex({ type: 1, at: -1 })
            ]).catch(e => console.error('Analytics index error:', e.message));
        }
        return { visits, events };
    }

    async function insertEvents(list) {
        if (!list.length) return;
        const c = await cols();
        if (c) {
            try { await c.events.insertMany(list, { ordered: false }); return; } catch (e) { console.error('Analytics events error:', e.message); }
        }
        memEvents.push(...list);
        if (memEvents.length > MEMORY_MAX_EVENTS) memEvents.splice(0, memEvents.length - MEMORY_MAX_EVENTS);
    }

    // Server-side events (searches, profile claims) — callable from server.js
    async function trackServerEvent(req, type, label, extra = {}) {
        try {
            await insertEvents([{
                vid: cleanText(req.headers['x-visit-id'], 40) || null,
                type,
                label: cleanText(label, 80),
                ip: anonIp(clientIp(req)),
                at: new Date(),
                ...extra
            }]);
        } catch (_) {}
    }

    // 1. Visit start
    app.post('/api/analytics/start', async (req, res) => {
        try {
            const ip = clientIp(req);
            const ua = req.headers['user-agent'] || '';
            const ua_ = parseUserAgent(ua);
            const [geo, user] = await Promise.all([lookupGeo(req, ip), getSessionUser(req).catch(() => null)]);
            const body = req.body || {};
            const now = new Date();
            const utm = body.utm && typeof body.utm === 'object' ? body.utm : {};
            const network = geo.isp || geo.org || '';
            const visit = {
                _id: crypto.randomBytes(12).toString('hex'),
                ip: anonIp(ip),
                countryCode: geo.countryCode,
                country: countryName(geo.countryCode),
                region: '',
                city: '',
                isp: geo.isp,
                org: geo.org,
                asn: geo.asn,
                datacenter: Boolean(network && DATACENTER_RE.test(network)),
                device: ua_.device, browser: ua_.browser, browserVersion: ua_.browserVersion,
                os: ua_.os, osVersion: ua_.osVersion, model: ua_.model || cleanText(body.model, 40),
                userAgent: cleanText(ua, 300),
                language: cleanText(req.headers['accept-language'], 10).split(',')[0],
                languages: Array.isArray(body.languages) ? body.languages.slice(0, 4).map(l => cleanText(l, 12)) : [],
                timezone: cleanText(body.timezone, 40) || geo.geoTz,
                referrer: refHost(body.referrer),
                referrerUrl: cleanText(body.referrer, 200),
                landing: cleanText(body.path, 120) || '/',
                utmSource: cleanText(utm.source, 60), utmMedium: cleanText(utm.medium, 60), utmCampaign: cleanText(utm.campaign, 80),
                screen: cleanText(body.screen, 20),
                viewport: cleanText(body.viewport, 20),
                dpr: Number(body.dpr) > 0 && Number(body.dpr) < 6 ? Math.round(Number(body.dpr) * 100) / 100 : null,
                darkMode: body.darkMode === true,
                touch: body.touch === true,
                connection: cleanText(body.connection, 12),
                loadMs: Number(body.loadMs) > 0 && Number(body.loadMs) < 120000 ? Math.round(Number(body.loadMs)) : null,
                standalone: body.standalone === true,
                discordId: user ? String(user.id) : null,
                discordUsername: user ? cleanText(user.username, 40) : null,
                cores: Number(body.cores) > 0 && Number(body.cores) <= 256 ? Math.round(Number(body.cores)) : null,
                memoryGb: Number(body.memory) > 0 && Number(body.memory) <= 1024 ? Number(body.memory) : null,
                platform: cleanText(body.platform, 40),
                colorDepth: Number(body.colorDepth) > 0 && Number(body.colorDepth) <= 64 ? Math.round(Number(body.colorDepth)) : null,
                maxScroll: 0,
                exitPage: cleanText(body.path, 120) || '/',
                startedAt: now,
                lastSeen: now,
                durationSec: 0,
                clicks: 0,
                views: 0
            };
            const c = await cols();
            if (c) {
                await c.visits.insertOne(visit);
            } else {
                memVisits.set(visit._id, visit);
                if (memVisits.size > MEMORY_MAX_VISITS) memVisits.delete(memVisits.keys().next().value);
            }
            res.json({ vid: visit._id });
        } catch (e) {
            console.error('Analytics start error:', e.message);
            res.status(500).json({ error: 'analytics unavailable' });
        }
    });

    // 2. Heartbeat + batched events (also sent with sendBeacon on page hide)
    app.post('/api/analytics/beat', async (req, res) => {
        try {
            const body = req.body || {};
            const vid = cleanText(body.vid, 40);
            if (!/^[a-f0-9]{24}$/.test(vid)) return res.status(400).json({ error: 'bad vid' });

            const active = Math.max(0, Math.min(MAX_BEAT_SECONDS, Number(body.active) || 0));
            const raw = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS_PER_BEAT) : [];
            const now = new Date();
            const events = raw
                .filter(e => e && (e.type === 'click' || e.type === 'view'))
                .map(e => ({
                    vid,
                    type: e.type,
                    label: cleanText(e.label, 80) || '(unnamed)',
                    view: cleanText(e.view, 40),
                    at: e.t && Math.abs(Date.now() - Number(e.t)) < 10 * 60 * 1000 ? new Date(Number(e.t)) : now
                }));
            const clicks = events.filter(e => e.type === 'click').length;
            const views = events.filter(e => e.type === 'view').length;
            const user = await getSessionUser(req).catch(() => null);
            const scroll = Math.max(0, Math.min(100, Math.round(Number(body.scroll) || 0)));
            const page = cleanText(body.page, 120);

            const c = await cols();
            if (c) {
                const update = { $set: { lastSeen: now }, $inc: { durationSec: Math.round(active), clicks, views }, $max: { maxScroll: scroll } };
                if (page) update.$set.exitPage = page;
                if (user) { update.$set.discordId = String(user.id); update.$set.discordUsername = cleanText(user.username, 40); }
                const r = await c.visits.updateOne({ _id: vid }, update);
                if (!r.matchedCount) return res.status(404).json({ error: 'unknown visit' });
            } else {
                const v = memVisits.get(vid);
                if (!v) return res.status(404).json({ error: 'unknown visit' });
                v.lastSeen = now; v.durationSec += Math.round(active); v.clicks += clicks; v.views += views;
                v.maxScroll = Math.max(v.maxScroll || 0, scroll);
                if (page) v.exitPage = page;
                if (user) { v.discordId = String(user.id); v.discordUsername = cleanText(user.username, 40); }
            }
            await insertEvents(events);
            res.json({ ok: true });
        } catch (e) {
            console.error('Analytics beat error:', e.message);
            res.status(500).json({ error: 'analytics unavailable' });
        }
    });

    async function loadRange(since) {
        const c = await cols();
        if (c) {
            const [visits, events] = await Promise.all([
                c.visits.find({ startedAt: { $gte: since } }).sort({ startedAt: -1 }).limit(50000).toArray(),
                c.events.find({ at: { $gte: since } }, { projection: { _id: 0 } }).limit(300000).toArray()
            ]);
            // Online = distinct IPs active in the last 45s
            const online = (await c.visits.distinct('ip', { lastSeen: { $gte: new Date(Date.now() - ONLINE_WINDOW_MS) } })).length;
            return { visits, events, online };
        }
        const visits = [...memVisits.values()].filter(v => v.startedAt >= since).sort((a, b) => b.startedAt - a.startedAt);
        const events = memEvents.filter(e => e.at >= since);
        const online = new Set([...memVisits.values()].filter(v => Date.now() - v.lastSeen < ONLINE_WINDOW_MS).map(v => v.ip)).size;
        return { visits, events, online };
    }

    function topN(map, n = 12) {
        return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([label, count]) => ({ label, count }));
    }

    function countBy(list, fn) {
        const m = new Map();
        for (const item of list) {
            const k = fn(item);
            if (k === null || k === undefined || k === '') continue;
            m.set(k, (m.get(k) || 0) + 1);
        }
        return m;
    }

    // 3. Admin: aggregated analytics
    app.get('/api/admin/analytics', requireAdmin, async (req, res) => {
        try {
            const RANGES = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 };
            const range = RANGES[req.query.range] ? req.query.range : '7d';
            const days = RANGES[range];
            const since = new Date(Date.now() - days * 24 * 3600 * 1000);

            const { visits, events, online } = await loadRange(since);
            const humans = visits.filter(v => v.device !== 'Bot');

            // One visitor per IP: all sessions from the same IP are merged and counted once
            const visitorsByIp = new Map();
            for (const v of humans) { // humans is sorted newest first
                let p = visitorsByIp.get(v.ip);
                if (!p) {
                    p = {
                        ip: v.ip,
                        countryCode: v.countryCode, country: v.country, city: v.city, region: v.region || '',
                        isp: v.isp || v.org || '', asn: v.asn || '', datacenter: Boolean(v.datacenter),
                        device: v.device, browser: v.browser, os: v.os,
                        browserVersion: v.browserVersion || '', osVersion: v.osVersion || '', model: v.model || '',
                        userAgent: v.userAgent || '', language: v.language || '', languages: v.languages || [],
                        timezone: v.timezone || '', screen: v.screen || '', viewport: v.viewport || '', dpr: v.dpr || null,
                        darkMode: Boolean(v.darkMode), touch: Boolean(v.touch), connection: v.connection || '',
                        loadMs: v.loadMs || null, standalone: Boolean(v.standalone),
                        gpu: v.gpu || '', cores: v.cores || null, memoryGb: v.memoryGb || null, platform: v.platform || '',
                        fingerprint: v.fingerprint || '', fingerprints: new Set(),
                        utm: '', referrerUrl: '', exitPage: v.exitPage || '', maxScroll: 0,
                        discordUsername: v.discordUsername || null,
                        referrer: '', landing: v.landing,
                        discordId: v.discordId || null,
                        firstSeen: new Date(v.startedAt).getTime(),
                        lastSeen: new Date(v.lastSeen).getTime(),
                        sessions: 0, durationSec: 0, clicks: 0, views: 0, vids: []
                    };
                    visitorsByIp.set(v.ip, p);
                }
                p.sessions++;
                p.durationSec += v.durationSec || 0;
                p.clicks += v.clicks || 0;
                p.views += v.views || 0;
                if (p.vids.length < 50) p.vids.push(v._id);
                p.firstSeen = Math.min(p.firstSeen, new Date(v.startedAt).getTime());
                p.lastSeen = Math.max(p.lastSeen, new Date(v.lastSeen).getTime());
                if (!p.discordId && v.discordId) p.discordId = v.discordId;
                if (!p.discordUsername && v.discordUsername) p.discordUsername = v.discordUsername;
                if (v.fingerprint) p.fingerprints.add(v.fingerprint);
                p.maxScroll = Math.max(p.maxScroll, v.maxScroll || 0);
                if (v.utmSource || v.utmCampaign) p.utm = [v.utmSource, v.utmMedium, v.utmCampaign].filter(Boolean).join(' / ');
                if (v.referrerUrl) p.referrerUrl = v.referrerUrl;
                // Older sessions overwrite: we keep the FIRST source/landing page of that visitor
                if (v.referrer) p.referrer = v.referrer;
                p.landing = v.landing || p.landing;
            }
            const visitors = [...visitorsByIp.values()];
            // Same device seen from several IPs (e.g. Wi-Fi then mobile data)
            const ipsByFp = new Map();
            for (const p of visitors) for (const f of p.fingerprints) {
                if (!ipsByFp.has(f)) ipsByFp.set(f, new Set());
                ipsByFp.get(f).add(p.ip);
            }
            for (const p of visitors) {
                const others = new Set();
                for (const f of p.fingerprints) for (const ip of ipsByFp.get(f) || []) if (ip !== p.ip) others.add(ip);
                p.otherIps = [...others].slice(0, 10);
                p.fingerprints = [...p.fingerprints].slice(0, 5);
            }
            const loadTimes = humans.map(v => v.loadMs).filter(Boolean).sort((a, b) => a - b);
            const scrolls = visitors.map(p => p.maxScroll).filter(n => n > 0);

            // Time series: hourly for 24h, daily otherwise. Each IP counts once per bucket.
            const hourly = days === 1;
            const bucketMs = hourly ? 3600 * 1000 : 24 * 3600 * 1000;
            const bucketCount = hourly ? 24 : days;
            const start = hourly
                ? Math.floor(Date.now() / bucketMs) * bucketMs - (bucketCount - 1) * bucketMs
                : new Date(new Date().setHours(0, 0, 0, 0)).getTime() - (bucketCount - 1) * bucketMs;
            const series = Array.from({ length: bucketCount }, (_, i) => ({ t: start + i * bucketMs, ips: new Set(), sessions: 0, clicks: 0 }));
            const bucketOf = (d) => {
                const idx = Math.floor((new Date(d).getTime() - start) / bucketMs);
                return series[idx] || null;
            };
            for (const v of humans) {
                const b = bucketOf(v.startedAt);
                if (b) { b.ips.add(v.ip); b.sessions++; }
            }
            for (const e of events) {
                if (e.type !== 'click') continue;
                const b = bucketOf(e.at);
                if (b) b.clicks++;
            }

            const clicks = events.filter(e => e.type === 'click');
            const viewsEv = events.filter(e => e.type === 'view');
            const searches = events.filter(e => e.type === 'search');
            const claimStarts = events.filter(e => e.type === 'claim_start');
            const claimDone = events.filter(e => e.type === 'claim_done');
            const totalDuration = visitors.reduce((sum, p) => sum + p.durationSec, 0);
            const bounces = visitors.filter(p => p.clicks === 0 && p.durationSec < 15).length;

            const profiles = await getVerifiedProfiles();
            const newProfiles = profiles.filter(p => (p.verifiedAt || 0) >= since.getTime());

            res.json({
                range,
                hourly,
                kpis: {
                    online,
                    visits: visitors.length,          // unique IPs
                    sessions: humans.length,          // total site openings
                    returning: visitors.filter(p => p.sessions > 1).length,
                    pageViews: viewsEv.length,
                    clicks: clicks.length,
                    avgDurationSec: visitors.length ? Math.round(totalDuration / visitors.length) : 0,
                    bounceRate: visitors.length ? Math.round((bounces / visitors.length) * 100) : 0,
                    searches: searches.length,
                    claimsStarted: claimStarts.length,
                    claimsCompleted: claimDone.length,
                    newVerifiedProfiles: newProfiles.length,
                    totalVerifiedProfiles: profiles.length,
                    discordAccounts: new Set(visits.filter(v => v.discordId).map(v => v.discordId)).size,
                    loggedIn: visitors.filter(p => p.discordId).length,
                    vpn: visitors.filter(p => p.datacenter).length,
                    medianLoadMs: loadTimes.length ? loadTimes[Math.floor(loadTimes.length / 2)] : 0,
                    avgScroll: scrolls.length ? Math.round(scrolls.reduce((a, b) => a + b, 0) / scrolls.length) : 0,
                    bots: new Set(visits.filter(v => v.device === 'Bot').map(v => v.ip)).size
                },
                series: series.map(b => ({ t: b.t, visits: b.ips.size, sessions: b.sessions, clicks: b.clicks })),
                countries: topN(countBy(visitors, p => p.countryCode || 'XX'), 15).map(c => ({ code: c.label, name: countryName(c.label), count: c.count })),
                topClicks: topN(countBy(clicks, e => e.label), 15),
                topViews: topN(countBy(viewsEv, e => e.label), 12),
                topSearches: topN(countBy(searches, e => e.label), 12),
                devices: topN(countBy(visitors, p => p.device), 5),
                browsers: topN(countBy(visitors, p => p.browser), 6),
                os: topN(countBy(visitors, p => p.os), 6),
                referrers: topN(countBy(visitors, p => p.referrer || 'Direct'), 10),
                cities: topN(countBy(visitors.filter(p => p.city), p => `${p.city}${p.region && p.region !== p.city ? ', ' + p.region : ''} (${p.countryCode})`), 15),
                isps: topN(countBy(visitors.filter(p => p.isp), p => p.isp), 12),
                campaigns: topN(countBy(visitors.filter(p => p.utm), p => p.utm), 10),
                languages: topN(countBy(visitors.filter(p => p.language), p => p.language), 10),
                screens: topN(countBy(visitors.filter(p => p.screen), p => p.screen), 10),
                models: topN(countBy(visitors.filter(p => p.model), p => p.model), 12),
                gpus: topN(countBy(visitors.filter(p => p.gpu), p => p.gpu.replace(/^ANGLE \((.*)\)$/, '$1').slice(0, 70)), 10),
                exitPages: topN(countBy(visitors.filter(p => p.exitPage), p => p.exitPage), 10),
                visitors: visitors.sort((a, b) => b.lastSeen - a.lastSeen).slice(0, 200),
                claims: {
                    recent: claimDone.concat(claimStarts)
                        .sort((a, b) => new Date(b.at) - new Date(a.at))
                        .slice(0, 100)
                        .map(e => ({ type: e.type, label: e.label, method: e.method || '', ip: e.ip, at: new Date(e.at).getTime() })),
                    profiles: newProfiles.slice(0, 100)
                }
            });
        } catch (e) {
            console.error('Admin analytics error:', e);
            res.status(500).json({ error: 'Failed to load analytics.' });
        }
    });

    // 4. Admin: timeline of one visitor (all their sessions): what they clicked
    app.get('/api/admin/analytics/visitor', requireAdmin, async (req, res) => {
        const vids = String(req.query.vids || '').split(',').filter(v => /^[a-f0-9]{24}$/.test(v)).slice(0, 50);
        if (!vids.length) return res.status(400).json({ error: 'bad vids' });
        const c = await cols();
        let events;
        if (c) {
            events = await c.events.find({ vid: { $in: vids } }, { projection: { _id: 0 } }).sort({ at: 1 }).limit(1000).toArray();
        } else {
            events = memEvents.filter(e => vids.includes(e.vid)).sort((a, b) => a.at - b.at).slice(0, 1000);
        }
        res.json({ events: events.map(e => ({ vid: e.vid, type: e.type, label: e.label, view: e.view, at: new Date(e.at).getTime() })) });
    });

    return { trackServerEvent };
}

module.exports = { setupAnalytics, clientIp, anonIp };
