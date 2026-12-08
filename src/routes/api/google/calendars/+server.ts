import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { isGoogleAuthorizationError, listCalendars } from '$lib/server/google';
import {
	ensureGoogleCalendarSelections,
	getAllGoogleTokens,
	getOAuthToken,
	saveGoogleCalendarSelections,
	saveGoogleCalendarAccess,
	pruneUnselectedGoogleCalendarEvents,
	upsertCalendar
} from '$lib/server/db/repo';
import {
	clearGoogleReconnectProfile,
	markGoogleReconnectProfile,
	runGoogleAccountOperation,
	validGoogleAccessToken
} from '$lib/server/sync';
import { publishLive } from '$lib/server/live';
import type { RequestHandler } from './$types';

const SelectionBody = z.object({
	selectedCalendarIds: z.array(z.string().min(1)).max(500),
	profileId: z.number().int().positive().nullable().optional()
});

async function connectedCalendars(profileId?: number) {
	const accessToken = await validGoogleAccessToken(profileId);
	if (!accessToken) return null;
	const calendars = await listCalendars(accessToken);
	clearGoogleReconnectProfile(profileId);
	const token = getOAuthToken('google', profileId);
	const primary = calendars.find((calendar) => calendar.primary);
	const accountEmail = token?.accountEmail ?? primary?.id;
	if (!accountEmail || !primary) {
		throw error(502, 'Google did not return a primary calendar for this account.');
	}
	saveGoogleCalendarAccess(
		accountEmail,
		calendars.map((calendar) => calendar.id)
	);
	const selected = ensureGoogleCalendarSelections(accountEmail, calendars);
	return { calendars, accountEmail, selected, profileId };
}

function formatCalendars(account: NonNullable<Awaited<ReturnType<typeof connectedCalendars>>>) {
	return account.calendars.map((calendar) => ({
		id: upsertCalendar({
			provider: 'google',
			externalId: calendar.id,
			name: calendar.summary,
			colorHex: calendar.backgroundColor,
			profileId: account.profileId
		}),
		googleId: calendar.id,
		name: calendar.summary,
		primary: !!calendar.primary,
		selected: account.selected.get(calendar.id) ?? false,
		writable: calendar.accessRole === 'owner',
		profileId: account.profileId ?? null,
		accountEmail: account.accountEmail
	}));
}

/** Return the connected account's calendar selection and writable destinations. */
export const GET: RequestHandler = async ({ url }) => {
	if (url.searchParams.get('allAccounts') === '1') {
		const calendars = [];
		const failures = [];
		for (const token of getAllGoogleTokens()) {
			try {
				const account = await connectedCalendars(token.profileId);
				if (account) calendars.push(...formatCalendars(account));
			} catch (e) {
				const needsReconnect = isGoogleAuthorizationError(e);
				if (needsReconnect) markGoogleReconnectProfile(token.profileId);
				failures.push({
					profileId: token.profileId ?? null,
					needsReconnect,
					message: needsReconnect
						? 'Google authorization expired. Reconnect Google Calendar for this profile.'
						: 'Could not load calendars for this account.'
				});
			}
		}
		return json({ connected: calendars.length > 0, calendars, failures });
	}

	const rawProfileId = url.searchParams.get('profileId');
	const profileId = rawProfileId === null ? undefined : Number(rawProfileId);
	if (profileId !== undefined && (!Number.isSafeInteger(profileId) || profileId < 1)) {
		throw error(400, 'Invalid Google account profile.');
	}

	try {
		const account = await connectedCalendars(profileId);
		if (!account) return json({ connected: false, calendars: [], primaryCalendarId: null });
		const { accountEmail } = account;
		const allCalendars = formatCalendars(account);
		const primaryCalendarId =
			allCalendars.find((calendar) => calendar.primary && calendar.writable)?.id ?? null;
		return json({
			connected: true,
			calendars: allCalendars,
			primaryCalendarId,
			accountEmail
		});
	} catch (e) {
		if (isGoogleAuthorizationError(e)) {
			markGoogleReconnectProfile(profileId);
			throw error(401, 'Google authorization expired. Reconnect Google Calendar for this profile.');
		}
		throw error(502, e instanceof Error ? e.message : 'Could not load Google calendars.');
	}
};

/** Save this account's visible calendars and immediately evict hidden cache rows. */
export const PUT: RequestHandler = ({ request }) =>
	runGoogleAccountOperation(async () => {
		const parsed = SelectionBody.safeParse(await request.json().catch(() => null));
		if (!parsed.success) throw error(400, 'Invalid Google calendar selection.');
		try {
			const profileId = parsed.data.profileId ?? undefined;
			const account = await connectedCalendars(profileId);
			if (!account) throw error(401, 'Connect a Google account first.');
			const currentIds = new Set(account.calendars.map((calendar) => calendar.id));
			const selectedIds = new Set(parsed.data.selectedCalendarIds);
			if ([...selectedIds].some((id) => !currentIds.has(id))) {
				throw error(400, 'The selection contains a calendar not available to this account.');
			}
			saveGoogleCalendarSelections(
				account.accountEmail,
				account.calendars.map((calendar) => ({
					id: calendar.id,
					selected: selectedIds.has(calendar.id)
				}))
			);
			pruneUnselectedGoogleCalendarEvents();
			publishLive();
			return json({ ok: true });
		} catch (e) {
			if (e && typeof e === 'object' && 'status' in e) throw e;
			throw error(
				502,
				e instanceof Error ? e.message : 'Could not save Google calendar selection.'
			);
		}
	});
