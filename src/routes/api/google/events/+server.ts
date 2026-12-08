import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import {
	insertEvent,
	isGoogleAuthorizationError,
	listCalendars,
	updateEvent
} from '$lib/server/google';
import {
	getCalendarById,
	getEventCalendarExternalId,
	getAllGoogleTokens,
	setEventProfileSelection,
	upsertEvent
} from '$lib/server/db/repo';
import {
	markGoogleReconnectProfile,
	runGoogleAccountOperation,
	validGoogleAccessToken,
	syncGoogle
} from '$lib/server/sync';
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

		if (input.eventId !== undefined) {
			const ref = getEventCalendarExternalId(input.eventId);
			if (!ref) throw error(404, 'The Google event is no longer available.');
			const calendar = getCalendarById(ref.calendarId);
			if (!calendar || calendar.provider !== 'google') {
				throw error(403, 'Only Google Calendar events can be edited here.');
			}
			externalCalendarId = calendar.externalId;
			externalEventId = ref.externalId;
			eventProfileRef = ref;
		} else {
			if (input.calendarId === undefined) throw error(400, 'Choose a Google Calendar.');
			const calendar = getCalendarById(input.calendarId);
			if (!calendar || calendar.provider !== 'google') {
				throw error(403, 'Choose a Google Calendar you own.');
			}
			externalCalendarId = calendar.externalId;
			eventProfileRef = { calendarId: calendar.id, externalId: '' };
		}

		const connectedProfiles = getAllGoogleTokens().map((token) => token.profileId);
		const profileCandidates =
			input.profileId === undefined
				? connectedProfiles
				: [...new Set([input.profileId ?? undefined, ...connectedProfiles])];
		if (profileCandidates.length === 0) {
			throw error(401, 'Connect a Google account before saving to Google Calendar.');
		}
		let profileId: number | undefined;
		let accessToken: string | null = null;
		let connectedAccounts = 0;
		let authorizationExpired = false;
		let lookupFailure: unknown;
		for (const candidateProfileId of profileCandidates) {
			try {
				const candidateToken = await validGoogleAccessToken(candidateProfileId);
				if (!candidateToken) continue;
				connectedAccounts += 1;
				const ownedCalendars = (await listCalendars(candidateToken)).filter(
					(calendar) => calendar.accessRole === 'owner'
				);
				if (ownedCalendars.some((calendar) => calendar.id === externalCalendarId)) {
					profileId = candidateProfileId;
					accessToken = candidateToken;
					break;
				}
			} catch (e) {
				lookupFailure = e;
				if (isGoogleAuthorizationError(e)) {
					authorizationExpired = true;
					markGoogleReconnectProfile(candidateProfileId);
					continue;
				}
			}
		}
		if (!accessToken) {
			if (
				authorizationExpired &&
				(input.profileId !== undefined || profileCandidates.length === 1)
			) {
				throw error(
					401,
					'Google authorization expired. Reconnect Google Calendar for this profile.'
				);
			}
			if (connectedAccounts === 0) {
				throw error(
					401,
					input.profileId === undefined
						? 'Connect a Google account before saving to Google Calendar.'
						: 'Connect this family member’s Google account before saving to Google Calendar.'
				);
			}
			if (lookupFailure) {
				throw error(
					502,
					lookupFailure instanceof Error
						? lookupFailure.message
						: 'Could not verify Google Calendar ownership.'
				);
			}
			throw error(
				403,
				'No connected Google account owns this calendar. Shared calendars are view-only.'
			);
		}

		const event = {
			title: input.title,
			startTs: input.startTs,
			endTs: input.endTs,
			allDay: input.allDay,
			location: input.location || undefined
		};
		let savedEvent;
		try {
			if (externalEventId) {
				savedEvent = await updateEvent(accessToken, externalCalendarId, externalEventId, event);
			} else {
				savedEvent = await insertEvent(accessToken, externalCalendarId, event);
				if (eventProfileRef) eventProfileRef.externalId = savedEvent.externalId;
			}
		} catch (e) {
			if (isGoogleAuthorizationError(e)) {
				markGoogleReconnectProfile(profileId);
				throw error(
					401,
					'Google authorization expired. Reconnect Google Calendar for this profile.'
				);
			}
			throw error(502, e instanceof Error ? e.message : 'Google Calendar rejected the save.');
		}
		if (!eventProfileRef?.externalId || !savedEvent.externalId) {
			throw error(502, 'Google Calendar saved the event but did not return its event ID.');
		}
		upsertEvent({
			calendarId: eventProfileRef.calendarId,
			externalId: savedEvent.externalId,
			startTs: savedEvent.startTs,
			endTs: savedEvent.endTs,
			allDay: savedEvent.allDay,
			title: savedEvent.title,
			description: savedEvent.description,
			location: savedEvent.location,
			profileIds: input.profileIds ?? (profileId ? [profileId] : [])
		});
		if (input.profileIds !== undefined && eventProfileRef?.externalId) {
			setEventProfileSelection(
				eventProfileRef.calendarId,
				eventProfileRef.externalId,
				input.profileIds
			);
		}
	});

	publishLive();
	void syncGoogle()
		.then(() => publishLive())
		.catch((e) => {
			logEvent('google.events.postSaveSyncFailed', {
				errorType: e instanceof Error ? e.name : 'unknown'
			});
		});
	return json({ ok: true });
};
