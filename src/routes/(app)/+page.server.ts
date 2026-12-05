import { error, redirect } from '@sveltejs/kit';
import {
	cancelGoogleAuthorization,
	completeGoogleAuthorization,
	GOOGLE_PROVIDER,
	listCalendars
} from '$lib/server/google';
import { replaceGoogleAccount, saveGoogleProfileToken, syncGoogle } from '$lib/server/sync';
import { publishLive } from '$lib/server/live';
import { logEvent } from '$lib/server/debugLog';
import type { PageServerLoad } from './$types';

/** Handle Google's loopback redirect at the Desktop-app-required root URI. */
export const load: PageServerLoad = async ({ url }) => {
	const state = url.searchParams.get('state') ?? '';
	const code = url.searchParams.get('code');
	const oauthError = url.searchParams.get('error');
	if (!state && !code && !oauthError) return {};
	if (oauthError) {
		cancelGoogleAuthorization(state);
		logEvent('google.oauth.denied', { reason: oauthError });
		throw redirect(303, '/settings?googleError=denied');
	}
	if (!state || !code)
		throw error(400, 'Google sign-in callback is missing authorization details.');

	try {
		const { token, profileId } = await completeGoogleAuthorization(state, code);
		const calendars = await listCalendars(token.accessToken);
		const primaryCalendar = calendars.find((calendar) => calendar.primary);
		if (!primaryCalendar)
			throw new Error('Google did not return a primary calendar for this account.');
		const storedToken = {
			provider: GOOGLE_PROVIDER,
			profileId,
			refreshToken: token.refreshToken,
			accessToken: token.accessToken,
			accessExpiresAt: Math.floor(Date.now() / 1000) + token.expiresIn,
			scope: token.scope,
			accountEmail: primaryCalendar.id
		};
		if (profileId === undefined) {
			await replaceGoogleAccount(storedToken);
		} else {
			await saveGoogleProfileToken(storedToken);
		}
		try {
			await syncGoogle();
		} catch (e) {
			logEvent('google.oauth.initialSyncFailed', {
				detail: e instanceof Error ? e.message : String(e)
			});
		}
		publishLive();
		logEvent('google.oauth.connected', { profileId: profileId ?? null });
	} catch (e) {
		const message = e instanceof Error ? e.message : 'could not complete Google sign-in';
		logEvent('google.oauth.callbackFailed', { detail: message });
		throw error(400, `Google sign-in failed: ${message}`);
	}
	throw redirect(303, '/settings?googleConnected=1');
};
