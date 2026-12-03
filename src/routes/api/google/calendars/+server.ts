import { error, json } from '@sveltejs/kit';
import { listCalendars } from '$lib/server/google';
import { upsertCalendar } from '$lib/server/db/repo';
import { runGoogleAccountOperation, validGoogleAccessToken } from '$lib/server/sync';
import type { RequestHandler } from './$types';

/** Return the connected account's owned calendars for writable destinations. */
export const GET: RequestHandler = () =>
	runGoogleAccountOperation(async () => {
		const accessToken = await validGoogleAccessToken();
		if (!accessToken) return json({ connected: false, calendars: [], primaryCalendarId: null });

		try {
			const calendars = await listCalendars(accessToken);
			const owned = calendars.filter((calendar) => calendar.accessRole === 'owner');
			const primaryCalendar = calendars.find((calendar) => calendar.primary);
			const writable = owned.map((calendar) => {
				const id = upsertCalendar({
					provider: 'google',
					externalId: calendar.id,
					name: calendar.summary,
					colorHex: calendar.backgroundColor
				});
				return {
					id,
					name: calendar.summary,
					primary: !!calendar.primary
				};
			});
			const primaryCalendarId = writable.find((calendar) => calendar.primary)?.id ?? null;
			return json({
				connected: true,
				calendars: writable,
				primaryCalendarId,
				accountEmail: primaryCalendar?.id ?? null
			});
		} catch (e) {
			throw error(502, e instanceof Error ? e.message : 'Could not load Google calendars.');
		}
	});
