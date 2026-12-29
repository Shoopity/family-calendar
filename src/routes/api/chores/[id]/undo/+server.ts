import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { ChoreActionError, undoChoreCompletion } from '$lib/server/familydata';
import { isPinSet, verifyPin } from '$lib/server/pin';
import { pinAttemptAllowed, recordPinAttempt } from '$lib/server/pinRateLimit';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

const Body = z.object({ pin: z.string().regex(/^\d{4,8}$/) });

export const POST: RequestHandler = async ({ params, request }) => {
	const parsed = Body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) throw error(400, 'Enter the parental PIN to undo this completion.');
	if (!(await isPinSet())) {
		throw error(428, 'Set a parental PIN in Settings → Parental lock before undoing completions.');
	}
	if (!pinAttemptAllowed()) throw error(429, 'Too many PIN attempts — try again shortly.');
	const valid = await verifyPin(parsed.data.pin);
	recordPinAttempt(valid);
	if (!valid) throw error(403, 'Incorrect parental PIN.');

	try {
		const id = Number(params.id);
		if (!Number.isInteger(id) || id < 1) throw error(400, 'Invalid chore.');
		const result = await undoChoreCompletion(id);
		if (!result) throw error(404, 'Chore not found.');
		publishLive();
		return json(result);
	} catch (cause) {
		if (cause instanceof ChoreActionError) throw error(cause.status, cause.message);
		if (cause && typeof cause === 'object' && 'status' in cause) throw cause;
		throw error(500, cause instanceof Error ? cause.message : 'Could not undo completion.');
	}
};
