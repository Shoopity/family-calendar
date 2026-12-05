import { error, json } from '@sveltejs/kit';
import { getSyncedEventDetails } from '$lib/server/db/repo';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const id = Number(params.id);
	if (!Number.isSafeInteger(id) || id < 1) throw error(400, 'Invalid calendar event ID.');
	const details = getSyncedEventDetails(id);
	if (!details) throw error(404, 'Calendar event not found.');
	return json(details);
};
