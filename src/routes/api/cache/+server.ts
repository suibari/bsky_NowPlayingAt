import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { hasServiceAuthorization } from '$lib/server/serviceAuth';

export async function PUT(event) {
    if (!hasServiceAuthorization(event.request, env.NOWPLAYINGAT_SHARED_SECRET)) {
        return json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const body = await event.request.json();
        const { key, data } = body;

        // `artists` is sharded (artists_0 … artists_N); the rest are single entries.
        const ALLOWED_KEYS = ['snapshot', 'stats', 'user_stats'];
        const isArtistShard = /^artists_\d+$/.test(key);
        if (!ALLOWED_KEYS.includes(key) && !isArtistShard) {
            return json({ error: 'Invalid key' }, { status: 400 });
        }

        if (event.platform?.env?.CACHE) {
            await event.platform.env.CACHE.put(key, JSON.stringify(data), {
                metadata: { updatedAt: Date.now() }
            });
            return json({ success: true });
        } else {
            console.warn('CACHE binding not found in platform.env');
            return json({ error: 'Cache binding missing' }, { status: 500 });
        }
    } catch (e) {
        console.error('Failed to update cache', e);
        return json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
