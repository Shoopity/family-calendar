import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import {
	createRecipeCategory,
	deleteRecipeCategory,
	renameRecipeCategory
} from '$lib/server/familydata';
import { isMirrorToken } from '$lib/server/mirror';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

const Body = z.discriminatedUnion('action', [
	z.object({ token: z.string(), action: z.literal('create'), name: z.string() }),
	z.object({
		token: z.string(),
		action: z.literal('rename'),
		name: z.string(),
		nextName: z.string()
	}),
	z.object({ token: z.string(), action: z.literal('delete'), name: z.string() })
]);

export const POST: RequestHandler = async ({ request }) => {
	const parsed = Body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(400, 'invalid recipe category request');
	if (!isMirrorToken(parsed.data.token)) throw error(410, 'session expired');
	try {
		if (parsed.data.action === 'create') {
			await createRecipeCategory(parsed.data.name);
		} else if (parsed.data.action === 'rename') {
			await renameRecipeCategory(parsed.data.name, parsed.data.nextName);
		} else {
			await deleteRecipeCategory(parsed.data.name);
		}
		publishLive();
		return json({ ok: true });
	} catch (cause) {
		throw error(400, cause instanceof Error ? cause.message : 'could not update recipe category');
	}
};
