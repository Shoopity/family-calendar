/** Google Calendar OAuth 2.0 authorization-code flow and API helpers. */

import crypto from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_REQUEST_TIMEOUT_MS = 8_000;
export const GOOGLE_SCOPES = [
	'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
	'https://www.googleapis.com/auth/calendar.events.owned',
	'https://www.googleapis.com/auth/calendar.events.readonly'
] as const;

export const GOOGLE_PROVIDER = 'google';

export class GoogleRequestError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code?: string
	) {
		super(message);
		this.name = 'GoogleRequestError';
	}
}

export function isGoogleAuthorizationError(error: unknown): boolean {
	const code = error instanceof GoogleRequestError ? error.code?.toLowerCase() : undefined;
	return (
		error instanceof GoogleRequestError &&
		(error.status === 401 ||
			code === 'invalid_grant' ||
			code === 'unauthenticated' ||
			code === 'invalid_token')
	);
}

async function googleRequest<T>(
	input: RequestInfo | URL,
	init: RequestInit,
	handleResponse: (response: Response) => Promise<T>
): Promise<T> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), GOOGLE_REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(input, { ...init, signal: controller.signal });
		return await handleResponse(response);
	} catch (e) {
		if (controller.signal.aborted) {
			throw new Error(
				`Google request timed out after ${GOOGLE_REQUEST_TIMEOUT_MS / 1000} seconds.`,
				{ cause: e }
			);
		}
		throw e;
	} finally {
		clearTimeout(timeout);
	}
}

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
async function googleError(res: Response, what: string): Promise<GoogleRequestError> {
	const raw = await res.text().catch(() => '');
	let detail = raw.slice(0, 300);
	let code = '';
	try {
		const j = JSON.parse(raw);
		const nested = typeof j.error === 'object' && j.error !== null ? j.error : null;
		code = nested?.status ?? nested?.code ?? (typeof j.error === 'string' ? j.error : '');
		const desc = nested?.message ?? j.error_description ?? '';
		if (code || desc) detail = [code, desc].filter(Boolean).join(': ');
	} catch {
		/* not JSON — keep the truncated raw body */
	}
	return new GoogleRequestError(
		`${what} failed: ${res.status}${detail ? ` (${detail})` : ''}`,
		res.status,
		code
	);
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
	const j = await googleRequest(
		TOKEN_URL,
		{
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
		},
		async (res) => {
			if (!res.ok) throw await googleError(res, 'authorization-code exchange');
			const response = await res.json();
			if (!response.refresh_token) {
				throw new Error(
					'Google did not return an offline refresh token. Disconnect the app in Google Account settings and try again.'
				);
			}
			return response;
		}
	);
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
	return googleRequest(
		TOKEN_URL,
		{
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				refresh_token: refreshToken,
				grant_type: 'refresh_token'
			})
		},
		async (res) => {
			if (!res.ok) throw await googleError(res, 'token refresh');
			const j = await res.json();
			return { accessToken: j.access_token, expiresIn: j.expires_in };
		}
	);
}

export interface GoogleCalendarListEntry {
	id: string;
	summary: string;
	backgroundColor?: string;
	primary?: boolean;
	accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
}

export async function listCalendars(accessToken: string): Promise<GoogleCalendarListEntry[]> {
	return googleRequest(
		'https://www.googleapis.com/calendar/v3/users/me/calendarList',
		{ headers: { authorization: `Bearer ${accessToken}` } },
		async (res) => {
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
	);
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
): Promise<GoogleEvent> {
	const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
	return googleRequest(
		url,
		{
			method: 'POST',
			headers: {
				authorization: `Bearer ${accessToken}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify(googleEventBody(event))
		},
		async (res) => {
			if (!res.ok) throw await googleError(res, 'events.insert');
			const result = await res.json();
			return googleEventFromResponse(result, event);
		}
	);
}

/** Update an existing event on a calendar the account owns. */
export async function updateEvent(
	accessToken: string,
	calendarId: string,
	eventId: string,
	event: GoogleEventInput
): Promise<GoogleEvent> {
	const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
	return googleRequest(
		url,
		{
			method: 'PATCH',
			headers: {
				authorization: `Bearer ${accessToken}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify(googleEventBody(event))
		},
		async (res) => {
			if (!res.ok) throw await googleError(res, 'events.patch');
			const result = res.status === 204 ? {} : await res.json();
			return googleEventFromResponse(result, event, eventId);
		}
	);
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

function googleEventFromResponse(
	event: Record<string, unknown>,
	fallback: GoogleEventInput,
	fallbackId?: string
): GoogleEvent {
	const start = event.start as { date?: string; dateTime?: string } | undefined;
	const end = event.end as { date?: string; dateTime?: string } | undefined;
	const allDay = start?.date !== undefined;
	const startDate = start?.date ?? start?.dateTime;
	const endDate = end?.date ?? end?.dateTime;
	const startMs = startDate
		? allDay
			? googleDateToLocalMs(startDate)
			: new Date(startDate).getTime()
		: fallback.startTs * 1000;
	const endMs = endDate
		? allDay
			? googleDateToLocalMs(endDate) - 1000
			: new Date(endDate).getTime()
		: fallback.endTs * 1000;
	const attendees = [
		...new Set(
			((event.attendees as { email?: string }[] | undefined) ?? [])
				.map((attendee) => attendee.email?.trim().toLowerCase())
				.filter((value): value is string => !!value)
		)
	];
	return {
		externalId: (event.id as string | undefined) ?? fallbackId ?? '',
		startTs: Math.floor(startMs / 1000),
		endTs: Math.floor(endMs / 1000),
		allDay: startDate ? allDay : fallback.allDay,
		title: (event.summary as string | undefined) ?? fallback.title,
		description: event.description as string | undefined,
		location: (event.location as string | undefined) ?? fallback.location,
		attendees
	};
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
		const page = await googleRequest(
			pageUrl,
			{ headers: { authorization: `Bearer ${accessToken}` } },
			async (res) => {
				if (!res.ok) throw await googleError(res, 'events.list');
				return res.json();
			}
		);
		items.push(...(page.items ?? []));
		pageToken = page.nextPageToken;
	} while (pageToken);

	return items
		.filter((event) => event.status !== 'cancelled')
		.map((event) =>
			googleEventFromResponse(event, {
				title: '(untitled)',
				startTs: 0,
				endTs: 0,
				allDay: false
			})
		);
}
