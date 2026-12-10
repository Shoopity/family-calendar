import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { EditableChoreSchema, getAllChores, upsertChore } from '$lib/server/familydata';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

const CreateChoreSchema = EditableChoreSchema.extend({ dueDate: z.string().optional() });

export const GET: RequestHandler = async () => {
	const chores = await getAllChores();
	return json(chores);
};

export const POST: RequestHandler = async ({ request }) => {
	const parsed = CreateChoreSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid chore data.');
	const chore = await upsertChore({
		id: 0,
		...parsed.data,
		completed: false
	});
	publishLive();
	return json(chore, { status: 201 });
};
