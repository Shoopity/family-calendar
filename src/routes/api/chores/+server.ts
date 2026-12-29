import { error, json } from '@sveltejs/kit';
import { EditableChoreSchema, getAllChores, upsertChore } from '$lib/server/familydata';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const chores = await getAllChores();
	return json(chores);
};

export const POST: RequestHandler = async ({ request }) => {
	const parsed = EditableChoreSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid chore data.');
	const chore = await upsertChore({
		id: 0,
		...parsed.data,
		completed: false
	});
	publishLive();
	return json(chore, { status: 201 });
};
