import { error, json } from '@sveltejs/kit';
import { ChoreActionError, completeChore } from '$lib/server/familydata';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params }) => {
	try {
		const id = Number(params.id);
		if (!Number.isInteger(id) || id < 1) throw error(400, 'Invalid chore.');
		const result = await completeChore(id);
		if (!result) throw error(404, 'Chore not found.');
		publishLive();
		return json(result);
	} catch (e) {
		if (e instanceof ChoreActionError) throw error(e.status, e.message);
		if (e && typeof e === 'object' && 'status' in e) throw e;
		throw error(500, e instanceof Error ? e.message : 'Failed to complete chore.');
	}
};
