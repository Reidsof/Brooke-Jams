const { Redis } = require('@upstash/redis');
const redis = Redis.fromEnv();

const START = Date.UTC(2026, 10, 3);
const TOP = 10;
const keyFor = day => `decipherdle:lb2:${day}`;
const HINT_PENALTY = 10;

function rankScore(seconds, hints) {
    return (seconds + hints * HINT_PENALTY) * 100 + hints;
}

function serverDay() {
    const now = new Date();
    return Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - START) / 86400000);
}

function cleanName(raw) {
    if (typeof raw !== 'string') return null; // if invalid input like not a string
                                //Unicode Normalization Form KC
                                // remove non unicode letter
                                // remove whitespace
    const name = raw.normalize('NFKC').replace(/[^\p{L}\p{N} _.!-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 10);
    return name || null;
}

async function topEntries(day) {
    const members = await redis.zrange(keyFor(day), 0, TOP - 1);
    // const entries = [];
    // for (let i = 0; i < flat.length; i += 2) {
    //     const member = String(flat[i]);
    //     const score = Number(flat[i + 1]);
    //     entries.push({
    //         rank: entries.length + 1, // zeroindex 
    //         name: member.split(':').slice(2).join(':'), // delimted 
    //         seconds: Math.floor(score / 1000),
    //         hints: score % 1000
    //     });
    // }
    // return entries;

    return members.map((m,i) => {
        const [, , seconds, hint, ...nameParts] = String(m).split(':');
        return {
            rank: i + 1,
            name: nameParts.join(':'),
            seconds: Number(seconds),
            hints: Number(hints)
        };
    });
}

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const today = serverDay();

    if (req.method === 'GET') {
        const day = Number(req.query.day);
        if (!Number.isInteger(day) || day < 0 || day > today + 1) {
            return res.status(400).json({ error: 'bad day' });
        }
        return res.json({ entries: await topEntries(day) });
    }

    if (req.method === 'POST') {
        const { day, name: rawName, seconds, hints} = req.body || {};

        if (!Number.isInteger(day) || Math.abs(day - today) > 1) return res.status(400).json({ error: 'bad day' });

        const name = cleanName(rawName);

        if (!name) return res.status(400).json({ error: 'bad name' });

        if (!Number.isInteger(seconds) || seconds < 15 || seconds > 86400) return res.status(400).json({error: 'bad time' });
        if (!Number.isInteger(hints) || hints < 0 || hints > 99) return res.status(400).json({ error: 'bad hints' });

        const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
        const limitKey = `decipherdle:rl:${ip}`;
        const count = await redis.incr(limitKey);
        if (count === 1) await redis.expire(limitKey, 3600);
        if (count > 10) return res.status(429).json({ error: 'too many submissions' });

        const key = keyFor(day);

        // ranks earlier submissions over later ones in case theres a tie 
        const member = `${String(Date.now()).padStart(13, '0')}:${Math.random().toString(36).slice(2, 6)}:${seconds}:${hints}:${name}`;
        
        await redis.zadd(key, { score: rankScore(seconds, hints), member });
        await redis.zremrangebyrank(key, TOP, -1);
        await redis.expire(key, 60 * 60 * 24 * 90);
        const rank = await redis.zrank(key, member);

        return res.json({ rank: rank === null ? null : rank + 1, entries: await topEntries(day) });
    }

    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: `method not allowed`});
}