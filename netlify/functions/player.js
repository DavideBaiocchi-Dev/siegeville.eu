const BASE_URL = 'https://api.clashroyale.com/v1';

function formatTag(rawTag) {
    let tag = rawTag.trim().toUpperCase();
    if (!tag.startsWith('#')) {
        tag = '#' + tag;
    }
    return encodeURIComponent(tag);
}

exports.handler = async (event) => {
    // Gestione CORS preflight
    if (event.httpMethod === 'OPTIONS') {
        return {
            statusCode: 200,
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers': 'Content-Type',
                'Access-Control-Allow-Methods': 'GET, OPTIONS'
            },
            body: ''
        };
    }

    const API_KEY = process.env.CLASH_ROYALE_API_KEY;

    if (!API_KEY) {
        return {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ 
                error: 'CLASH_ROYALE_API_KEY non configurata su Netlify (Environment Variables).' 
            })
        };
    }

    // Estrai il tag dal path: /api/player/:tag o via query param
    // Su netlify: /.netlify/functions/player?tag=XXXX oppure estraendo dall'url
    const pathParts = event.path.split('/');
    const tagFromPath = pathParts[pathParts.length - 1];
    const rawTag = event.queryStringParameters?.tag || tagFromPath;

    if (!rawTag || rawTag === 'player') {
        return {
            statusCode: 400,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ error: 'Player Tag mancante.' })
        };
    }

    const encodedTag = formatTag(rawTag);
    const headers = {
        'Authorization': `Bearer ${API_KEY}`,
        'Accept': 'application/json'
    };

    try {
        const [playerRes, chestsRes] = await Promise.all([
            fetch(`${BASE_URL}/players/${encodedTag}`, { headers }),
            fetch(`${BASE_URL}/players/${encodedTag}/upcomingchests`, { headers })
        ]);

        if (!playerRes.ok) {
            const errData = await playerRes.json().catch(() => ({}));
            return {
                statusCode: playerRes.status,
                headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
                body: JSON.stringify({ 
                    error: errData.message || `Errore Supercell: ${playerRes.statusText}`,
                    reason: errData.reason
                })
            };
        }

        const playerData = await playerRes.json();
        let chestsData = { items: [] };

        if (chestsRes.ok) {
            chestsData = await chestsRes.json();
        }

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({
                player: playerData,
                upcomingChests: chestsData.items || []
            })
        };
    } catch (err) {
        return {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ error: 'Errore interno nel contattare i server Supercell.' })
        };
    }
};
