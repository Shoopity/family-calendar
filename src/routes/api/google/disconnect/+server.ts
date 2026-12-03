import { json } from '@sveltejs/kit';
import { GOOGLE_PROVIDER } from '$lib/server/google';
import { deleteOAuthToken } from '$lib/server/db/repo';
import { clearGoogleAccount } from '$lib/server/sync';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ url }) => {
	const profileId = url.searchParams.get('profileId');
	if (profileId) deleteOAuthToken(GOOGLE_PROVIDER, parseInt(profileId));
	else await clearGoogleAccount();
	publishLive();
	return json({ ok: true });
};
