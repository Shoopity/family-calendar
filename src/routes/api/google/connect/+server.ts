import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { startGoogleAuthorization } from '$lib/server/google';
import { logEvent } from '$lib/server/debugLog';
import type { RequestHandler } from './$types';

const Query = z.object({ profileId: z.coerce.number().int().positive().optional() });

/** Start Desktop-app OAuth using the Pi's local loopback callback. */
export const POST: RequestHandler = ({ url }) => {
	const parsed = Query.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) throw error(400, 'invalid profile id');

	const port = Number(process.env.PORT ?? 5173);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw error(500, 'The Family Calendar server has an invalid PORT setting.');
	}
	const redirectUri = `http://127.0.0.1:${port}`;
	try {
		const result = startGoogleAuthorization(redirectUri, parsed.data.profileId);
		logEvent('google.oauth.started', { profileId: parsed.data.profileId ?? null });
		return json({ authorizationUrl: result.authorizationUrl });
	} catch (e) {
		logEvent('google.oauth.startFailed', {
			detail: e instanceof Error ? e.message : String(e)
		});
		throw error(400, e instanceof Error ? e.message : 'could not start Google sign-in');
	}
};
