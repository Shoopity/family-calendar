import { error, json } from '@sveltejs/kit';
import {
	ChoreActionError,
	EditableChoreSchema,
	deleteChore,
	getChoreById,
	updateChore
} from '$lib/server/familydata';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const id = parseInt(params.id);
	const chore = await getChoreById(id);
	if (!chore) throw error(404, 'Chore not found');
	return json(chore);
};

export const PUT: RequestHandler = async ({ params, request }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id < 1) throw error(400, 'Invalid chore.');
	const parsed = EditableChoreSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		throw error(400, parsed.error.issues[0]?.message ?? 'Invalid chore details.');
	}
	try {
		const chore = await updateChore(id, parsed.data);
		if (!chore) throw error(404, 'Chore not found.');
		publishLive();
		return json(chore);
	} catch (e) {
		if (e instanceof ChoreActionError) throw error(e.status, e.message);
		if (e && typeof e === 'object' && 'status' in e) throw e;
		throw error(500, e instanceof Error ? e.message : 'Failed to update chore.');
	}
};

export const DELETE: RequestHandler = async ({ params }) => {
	const id = parseInt(params.id);
	const success = await deleteChore(id);
	if (!success) throw error(404, 'Chore not found');
	publishLive();
	return json({ ok: true });
};
