import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { isMirrorToken } from '$lib/server/mirror';
import { appendRecipe, updateRecipe } from '$lib/server/familydata';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

const Body = z.object({
	token: z.string(),
	id: z.number().int().positive().optional(),
	name: z.string().trim().min(1).max(120),
	emoji: z.string().max(8).default('🍽️'),
	ingredients: z.array(z.string().max(300)).max(100),
	steps: z.array(z.string().max(1000)).max(100),
	sourceUrl: z.string().max(500).optional(),
	image: z.string().max(1000).optional(),
	cuisine: z.string().max(40).optional(),
	category: z.string().trim().min(1).max(40).optional(),
	blurb: z.string().max(500).optional()
});

/** Phone companion → server: add a recipe. */
export const POST: RequestHandler = async ({ request }) => {
	const parsed = Body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(400, 'invalid recipe');
	if (!isMirrorToken(parsed.data.token)) throw error(410, 'session expired');

	const { id, ...fields } = parsed.data;
	const recipe = id ? await updateRecipe(id, fields) : await appendRecipe(fields);
	if (!recipe) throw error(404, 'recipe not found');
	publishLive();
	return json({ ok: true, recipe });
};
