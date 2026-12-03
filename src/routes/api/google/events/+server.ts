import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { insertEvent, listCalendars, updateEvent } from '$lib/server/google';
import {
	getCalendarById,
	getEventCalendarExternalId,
	setEventProfileSelection
} from '$lib/server/db/repo';
import { runGoogleAccountOperation, validGoogleAccessToken, syncGoogle } from '$lib/server/sync';
import { publishLive } from '$lib/server/live';
import { logEvent } from '$lib/server/debugLog';
import type { RequestHandler } from './$types';

const Body = z.object({
	calendarId: z.number().int().positive().optional(),
	profileId: z.number().int().positive().nullable().optional(),
	eventId: z.number().int().positive().optional(),
	title: z.string().trim().min(1).max(120),
	startTs: z.number().int(),
	endTs: z.number().int(),
	allDay: z.boolean(),
	location: z.string().trim().max(120).optional(),
	profileIds: z.array(z.number().int().positive()).max(50).optional()
});

/** Create or update an event only on a calendar owned by the selected Google account. */
export const POST: RequestHandler = async ({ request }) => {
	let eventProfileRef: { calendarId: number; externalId: string } | null = null;
	await runGoogleAccountOperation(async () => {
		const parsed = Body.safeParse(await request.json().catch(() => null));
		if (!parsed.success) throw error(400, 'Enter a title and valid event times.');
		const input = parsed.data;
		if (input.endTs <= input.startTs) throw error(400, 'The event end must be after its start.');

		let externalEventId: string | undefined;
		let externalCalendarId: string;
		let calendarProfileId: number | undefined;

		if (input.eventId !== undefined) {
			const ref = getEventCalendarExternalId(input.eventId);
			if (!ref) throw error(404, 'The Google event is no longer available.');
			const calendar = getCalendarById(ref.calendarId);
			if (!calendar || calendar.provider !== 'google') {
				throw error(403, 'Only Google Calendar events can be edited here.');
			}
			externalCalendarId = calendar.externalId;
			externalEventId = ref.externalId;
			calendarProfileId = calendar.profileId ?? undefined;
			eventProfileRef = ref;
		} else {
			if (input.calendarId === undefined) throw error(400, 'Choose a Google Calendar.');
			const calendar = getCalendarById(input.calendarId);
			if (!calendar || calendar.provider !== 'google') {
				throw error(403, 'Choose a Google Calendar you own.');
			}
			externalCalendarId = calendar.externalId;
			calendarProfileId = calendar.profileId ?? undefined;
			eventProfileRef = { calendarId: calendar.id, externalId: '' };
		}

		const profileId =
			input.profileId === undefined ? calendarProfileId : (input.profileId ?? undefined);
		const accessToken = await validGoogleAccessToken(profileId);
		if (!accessToken) {
			throw error(
				401,
				profileId === undefined
					? 'Connect a shared Google account before saving to Google Calendar.'
					: 'Connect this family member’s Google account before saving to Google Calendar.'
			);
		}

		let ownedCalendars;
		try {
			ownedCalendars = (await listCalendars(accessToken)).filter(
				(calendar) => calendar.accessRole === 'owner'
			);
		} catch (e) {
			throw error(
				502,
				e instanceof Error ? e.message : 'Could not verify Google Calendar ownership.'
			);
		}
		if (!ownedCalendars.some((calendar) => calendar.id === externalCalendarId)) {
			throw error(
				403,
				'This Google account does not own that calendar. Shared calendars are view-only.'
			);
		}

		const event = {
			title: input.title,
			startTs: input.startTs,
			endTs: input.endTs,
			allDay: input.allDay,
			location: input.location || undefined
		};
		try {
			if (externalEventId) {
				await updateEvent(accessToken, externalCalendarId, externalEventId, event);
			} else {
				const created = await insertEvent(accessToken, externalCalendarId, event);
				if (eventProfileRef) eventProfileRef.externalId = created.id;
			}
		} catch (e) {
			throw error(502, e instanceof Error ? e.message : 'Google Calendar rejected the save.');
		}
		if (input.profileIds !== undefined && eventProfileRef?.externalId) {
			setEventProfileSelection(
				eventProfileRef.calendarId,
				eventProfileRef.externalId,
				input.profileIds
			);
		}
	});

	try {
		await syncGoogle();
	} catch (e) {
		logEvent('google.events.postSaveSyncFailed', {
			detail: e instanceof Error ? e.message : String(e)
		});
	}
	publishLive();
	return json({ ok: true });
};
