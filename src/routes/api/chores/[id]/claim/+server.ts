import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { ChoreActionError, claimChore } from '$lib/server/familydata';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

const ClaimBody = z.object({ profileId: z.number().int().positive() });

export const POST: RequestHandler = async ({ params, request }) => {
	const parsed = ClaimBody.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(400, 'Choose a family member to claim this chore.');

	try {
		const id = Number(params.id);
		if (!Number.isInteger(id) || id < 1) throw error(400, 'Invalid chore.');
		const chore = await claimChore(id, parsed.data.profileId);
		if (!chore) throw error(404, 'Chore not found.');
		publishLive();
		return json(chore);
	} catch (e) {
		if (e instanceof ChoreActionError) throw error(e.status, e.message);
		if (e && typeof e === 'object' && 'status' in e) throw e;
		throw error(500, e instanceof Error ? e.message : 'Failed to claim chore.');
	}
};
