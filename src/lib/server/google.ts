/** Google Calendar OAuth 2.0 authorization-code flow and API helpers. */

import crypto from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_SCOPES = [
	'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
	'https://www.googleapis.com/auth/calendar.events.owned',
	'https://www.googleapis.com/auth/calendar.events.readonly'
] as const;

export const GOOGLE_PROVIDER = 'google';

function creds(): { clientId: string; clientSecret: string } {
	const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
	const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
	if (!clientId || !clientSecret) {
		throw new Error(
			'Google Calendar is not configured. Add GOOGLE_OAUTH_CLIENT_ID and ' +
				'GOOGLE_OAUTH_CLIENT_SECRET to .env (create a "Desktop app" OAuth client ' +
				'in Google Cloud).'
		);
	}
	return { clientId, clientSecret };
}

export function isGoogleConfigured(): boolean {
	return !!(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);
}

interface PendingAuthorization {
	verifier: string;
	redirectUri: string;
	profileId?: number;
	expiresAt: number;
}

const pendingAuthorizations = new Map<string, PendingAuthorization>();
const AUTHORIZATION_TTL_MS = 10 * 60_000;

export function cancelGoogleAuthorization(state: string): void {
	pendingAuthorizations.delete(state);
}

function pruneAuthorizations() {
	const now = Date.now();
	for (const [state, pending] of pendingAuthorizations) {
		if (pending.expiresAt <= now) pendingAuthorizations.delete(state);
	}
}

/** Create a one-use OAuth authorization URL with a PKCE S256 challenge. */
export function startGoogleAuthorization(
	redirectUri: string,
	profileId?: number
): { authorizationUrl: string; state: string } {
	const { clientId } = creds();
	pruneAuthorizations();
	const state = crypto.randomBytes(32).toString('base64url');
	const verifier = crypto.randomBytes(32).toString('base64url');
	const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
	pendingAuthorizations.set(state, {
		verifier,
		redirectUri,
		profileId,
		expiresAt: Date.now() + AUTHORIZATION_TTL_MS
	});

	const url = new URL(AUTH_URL);
	url.search = new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirectUri,
		response_type: 'code',
		scope: GOOGLE_SCOPES.join(' '),
		access_type: 'offline',
		prompt: 'select_account consent',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state
	}).toString();
	return { authorizationUrl: url.toString(), state };
}

/**
 * Google explains OAuth failures in the response body, not the status line.
 */
async function googleError(res: Response, what: string): Promise<Error> {
	const raw = await res.text().catch(() => '');
	let detail = raw.slice(0, 300);
	try {
		const j = JSON.parse(raw);
		const nested = typeof j.error === 'object' && j.error !== null ? j.error : null;
		const code = nested?.status ?? nested?.code ?? (typeof j.error === 'string' ? j.error : '');
		const desc = nested?.message ?? j.error_description ?? '';
		if (code || desc) detail = [code, desc].filter(Boolean).join(': ');
	} catch {
		/* not JSON — keep the truncated raw body */
	}
	return new Error(`${what} failed: ${res.status}${detail ? ` (${detail})` : ''}`);
}

export interface GoogleTokenResponse {
	refreshToken: string;
	accessToken: string;
	expiresIn: number;
	scope: string;
}

/** Consume a pending state and exchange the authorization code exactly once. */
export async function completeGoogleAuthorization(
	state: string,
	code: string
): Promise<{ token: GoogleTokenResponse; profileId?: number }> {
	pruneAuthorizations();
	const pending = pendingAuthorizations.get(state);
	if (!pending) throw new Error('Google sign-in expired or state was already used. Try again.');
	pendingAuthorizations.delete(state);
	const { clientId, clientSecret } = creds();
	const res = await fetch(TOKEN_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			code,
			code_verifier: pending.verifier,
			redirect_uri: pending.redirectUri,
			grant_type: 'authorization_code'
		})
	});
	if (!res.ok) throw await googleError(res, 'authorization-code exchange');
	const j = await res.json();
	if (!j.refresh_token) {
		throw new Error(
			'Google did not return an offline refresh token. Disconnect the app in Google Account settings and try again.'
		);
	}
	return {
		token: {
			refreshToken: j.refresh_token,
			accessToken: j.access_token,
			expiresIn: j.expires_in,
			scope: j.scope ?? GOOGLE_SCOPES.join(' ')
		},
		profileId: pending.profileId
	};
}

/** Exchange a refresh token for a fresh access token. */
export async function refreshAccessToken(
	refreshToken: string
): Promise<{ accessToken: string; expiresIn: number }> {
	const { clientId, clientSecret } = creds();
	const res = await fetch(TOKEN_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: clientSecret,
			refresh_token: refreshToken,
			grant_type: 'refresh_token'
		})
	});
	if (!res.ok) throw await googleError(res, 'token refresh');
	const j = await res.json();
	return { accessToken: j.access_token, expiresIn: j.expires_in };
}

export interface GoogleCalendarListEntry {
	id: string;
	summary: string;
	backgroundColor?: string;
	primary?: boolean;
	accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
}

export async function listCalendars(accessToken: string): Promise<GoogleCalendarListEntry[]> {
	const res = await fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
		headers: { authorization: `Bearer ${accessToken}` }
	});
	if (!res.ok) throw await googleError(res, 'calendarList');
	const j = await res.json();
	return (j.items ?? []).map((c: Record<string, unknown>) => ({
		id: c.id as string,
		summary: (c.summaryOverride as string) ?? (c.summary as string),
		backgroundColor: c.backgroundColor as string | undefined,
		primary: c.primary as boolean | undefined,
		accessRole: c.accessRole as GoogleCalendarListEntry['accessRole']
	}));
}

export interface GoogleEventInput {
	title: string;
	startTs: number;
	endTs: number;
	allDay: boolean;
	location?: string;
}

function dateOnly(ts: number): string {
	const d = new Date(ts * 1000);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dateAfter(ts: number): string {
	const d = new Date(ts * 1000);
	d.setDate(d.getDate() + 1);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function googleDateToLocalMs(date: string): number {
	const [year, month, day] = date.split('-').map(Number);
	return new Date(year, month - 1, day).getTime();
}

function googleEventBody(event: GoogleEventInput) {
	const start = event.allDay
		? { date: dateOnly(event.startTs) }
		: { dateTime: new Date(event.startTs * 1000).toISOString() };
	const end = event.allDay
		? { date: dateAfter(event.endTs) }
		: { dateTime: new Date(event.endTs * 1000).toISOString() };
	return {
		summary: event.title,
		location: event.location ?? '',
		start,
		end
	};
}

/** Create an event on a calendar the account owns. */
export async function insertEvent(
	accessToken: string,
	calendarId: string,
	event: GoogleEventInput
): Promise<{ id: string }> {
	const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
	const res = await fetch(url, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${accessToken}`,
			'content-type': 'application/json'
		},
		body: JSON.stringify(googleEventBody(event))
	});
	if (!res.ok) throw await googleError(res, 'events.insert');
	const result = await res.json();
	return { id: result.id };
}

/** Update an existing event on a calendar the account owns. */
export async function updateEvent(
	accessToken: string,
	calendarId: string,
	eventId: string,
	event: GoogleEventInput
): Promise<void> {
	const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
	const res = await fetch(url, {
		method: 'PATCH',
		headers: {
			authorization: `Bearer ${accessToken}`,
			'content-type': 'application/json'
		},
		body: JSON.stringify(googleEventBody(event))
	});
	if (!res.ok) throw await googleError(res, 'events.patch');
}

export interface GoogleEvent {
	externalId: string;
	startTs: number;
	endTs: number;
	allDay: boolean;
	title: string;
	description?: string;
	location?: string;
	/** ATTENDEE addresses (lowercased), for tagging by who's actually
	 *  invited rather than the organizer or a name match in the title. */
	attendees: string[];
}

/** Fetch events for a calendar within a time window (RFC3339). */
export async function listEvents(
	accessToken: string,
	calendarId: string,
	timeMin: Date,
	timeMax: Date
): Promise<GoogleEvent[]> {
	const url = new URL(
		`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`
	);
	url.searchParams.set('timeMin', timeMin.toISOString());
	url.searchParams.set('timeMax', timeMax.toISOString());
	url.searchParams.set('singleEvents', 'true');
	url.searchParams.set('orderBy', 'startTime');
	url.searchParams.set('maxResults', '2500');
	const items: Array<Record<string, unknown>> = [];
	let pageToken: string | undefined;
	do {
		const pageUrl = new URL(url);
		if (pageToken) pageUrl.searchParams.set('pageToken', pageToken);
		const res = await fetch(pageUrl, { headers: { authorization: `Bearer ${accessToken}` } });
		if (!res.ok) throw await googleError(res, 'events.list');
		const page = await res.json();
		items.push(...(page.items ?? []));
		pageToken = page.nextPageToken;
	} while (pageToken);

	return items
		.filter((e) => e.status !== 'cancelled')
		.map((e: Record<string, unknown>) => {
			const start = e.start as { date?: string; dateTime?: string };
			const end = e.end as { date?: string; dateTime?: string };
			const allDay = !!start.date;
			const startStr = start.date ?? start.dateTime!;
			const endStr = end.date ?? end.dateTime!;
			// Google's all-day `end.date`, like ICS's DTEND, is exclusive (the
			// day after the event's own last day) — subtract a second so it
			// matches the inclusive convention everything downstream expects
			// (see ical.ts's allDayInclusiveEnd for the full explanation).
			const startMs = allDay ? googleDateToLocalMs(startStr) : new Date(startStr).getTime();
			const endMs = allDay ? googleDateToLocalMs(endStr) - 1000 : new Date(endStr).getTime();
			const attendees = [
				...new Set(
					((e.attendees as { email?: string }[] | undefined) ?? [])
						.map((a) => a.email?.trim().toLowerCase())
						.filter((v): v is string => !!v)
				)
			];
			return {
				externalId: e.id as string,
				startTs: Math.floor(startMs / 1000),
				endTs: Math.floor(endMs / 1000),
				allDay,
				title: (e.summary as string) ?? '(untitled)',
				description: e.description as string | undefined,
				location: e.location as string | undefined,
				attendees
			};
		});
}
