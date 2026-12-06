import type { RequestHandler } from './$types';
import { fetchArtworkImage } from '$lib/server/artworkImage';

export const GET: RequestHandler = ({ url }) => fetchArtworkImage(url.searchParams.get('url'));
