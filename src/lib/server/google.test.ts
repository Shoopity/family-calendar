import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	completeGoogleAuthorization,
	GOOGLE_SCOPES,
	insertEvent,
	listCalendars,
	listEvents,
	startGoogleAuthorization,
	updateEvent
} from './google';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

function configureGoogle() {
	vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'desktop-client-id');
	vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'desktop-client-secret');
}

describe('Google OAuth and Calendar requests', () => {
	it('starts PKCE offline authorization and exchanges the one-use state', async () => {
		configureGoogle();
		const { authorizationUrl, state } = startGoogleAuthorization('http://127.0.0.1:5173', 4);
		const auth = new URL(authorizationUrl);
		expect(auth.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5173');
		expect(auth.searchParams.get('scope')).toBe(GOOGLE_SCOPES.join(' '));
		expect(auth.searchParams.get('access_type')).toBe('offline');
		expect(auth.searchParams.get('prompt')).toBe('select_account consent');
		expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
		expect(auth.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
		expect(auth.searchParams.get('state')).toBe(state);

		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = new URLSearchParams(String(init?.body));
			expect(body.get('grant_type')).toBe('authorization_code');
			expect(body.get('code')).toBe('google-auth-code');
			expect(body.get('redirect_uri')).toBe('http://127.0.0.1:5173');
			expect(body.get('code_verifier')).toMatch(/^[\w-]{43}$/);
			expect(body.get('client_secret')).toBe('desktop-client-secret');
			return Response.json({
				access_token: 'access-token',
				refresh_token: 'refresh-token',
				expires_in: 3600,
				scope: GOOGLE_SCOPES.join(' ')
			});
		});
		vi.stubGlobal('fetch', fetchMock);

		const result = await completeGoogleAuthorization(state, 'google-auth-code');
		expect(result.profileId).toBe(4);
		expect(result.token.refreshToken).toBe('refresh-token');
		expect(fetchMock).toHaveBeenCalledOnce();
		await expect(completeGoogleAuthorization(state, 'google-auth-code')).rejects.toThrow(
			'already used'
		);
	});

	it('lists calendars with roles, and creates events using Calendar API requests', async () => {
		configureGoogle();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({
					items: [
						{ id: 'wife@example.com', summary: 'Wife', primary: true, accessRole: 'owner' },
						{ id: 'shared@example.com', summary: 'Shared', accessRole: 'reader' }
					]
				})
			)
			.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
				expect(String(input)).toBe(
					'https://www.googleapis.com/calendar/v3/calendars/wife%40example.com/events'
				);
				expect(init?.method).toBe('POST');
				expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
				expect(JSON.parse(String(init?.body))).toMatchObject({
					summary: 'Family dinner',
					start: { date: '2026-01-02' },
					end: { date: '2026-01-03' }
				});
				return Response.json({ id: 'new-event' });
			});
		vi.stubGlobal('fetch', fetchMock);

		const calendars = await listCalendars('token');
		expect(calendars.map((calendar) => calendar.accessRole)).toEqual(['owner', 'reader']);
		const startTs = Math.floor(new Date(2026, 0, 2, 0, 0).getTime() / 1000);
		const endTs = Math.floor(new Date(2026, 0, 2, 23, 59).getTime() / 1000);
		await expect(
			insertEvent('token', 'wife@example.com', {
				title: 'Family dinner',
				startTs,
				endTs,
				allDay: true
			})
		).resolves.toMatchObject({ externalId: 'new-event', title: 'Family dinner', allDay: true });
	});

	it('patches an existing event and reports Google save failures', async () => {
		configureGoogle();
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 204 }))
			.mockResolvedValueOnce(
				Response.json(
					{ error: { message: 'Calendar is read-only' } },
					{ status: 403, statusText: 'Forbidden' }
				)
			);
		vi.stubGlobal('fetch', fetchMock);

		await updateEvent('token', 'wife@example.com', 'event/123', {
			title: 'Updated appointment',
			startTs: 1_767_345_600,
			endTs: 1_767_349_200,
			allDay: false
		});
		expect(String(fetchMock.mock.calls[0][0])).toContain('/events/event%2F123');
		expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH');
		await expect(
			insertEvent('token', 'shared@example.com', {
				title: 'Not allowed',
				startTs: 1_767_345_600,
				endTs: 1_767_349_200,
				allDay: false
			})
		).rejects.toThrow(/events\.insert failed: 403.*Calendar is read-only/);
	});

	it('keeps Google all-day event dates aligned to the Pi local calendar day', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			Response.json({
				items: [
					{
						id: 'all-day',
						summary: 'School holiday',
						start: { date: '2026-01-02' },
						end: { date: '2026-01-03' }
					}
				]
			})
		);
		vi.stubGlobal('fetch', fetchMock);
		const [event] = await listEvents('token', 'primary', new Date(), new Date());
		expect(event.startTs).toBe(Math.floor(new Date(2026, 0, 2).getTime() / 1000));
		expect(event.endTs).toBe(Math.floor(new Date(2026, 0, 3).getTime() / 1000) - 1);
	});

	it('fetches every event page before returning a calendar snapshot', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({
					items: [
						{
							id: 'kept-event',
							summary: 'Keep',
							start: { dateTime: '2026-01-02T10:00:00Z' },
							end: { dateTime: '2026-01-02T11:00:00Z' }
						}
					],
					nextPageToken: 'next-page'
				})
			)
			.mockResolvedValueOnce(
				Response.json({
					items: [
						{
							id: 'cancelled-event',
							status: 'cancelled',
							summary: 'Deleted',
							start: { dateTime: '2026-01-03T10:00:00Z' },
							end: { dateTime: '2026-01-03T11:00:00Z' }
						},
						{
							id: 'second-page-event',
							summary: 'Second page',
							start: { dateTime: '2026-01-04T10:00:00Z' },
							end: { dateTime: '2026-01-04T11:00:00Z' }
						}
					]
				})
			);
		vi.stubGlobal('fetch', fetchMock);

		const events = await listEvents('token', 'primary', new Date(), new Date());

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.has('pageToken')).toBe(false);
		expect(new URL(String(fetchMock.mock.calls[1][0])).searchParams.get('pageToken')).toBe(
			'next-page'
		);
		expect(events.map((event) => event.externalId)).toEqual(['kept-event', 'second-page-event']);
	});

	it('aborts a stalled calendar-list request at the Google request timeout', async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn(
			(_input: RequestInfo | URL, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () =>
						reject(new DOMException('Aborted', 'AbortError'))
					);
				})
		);
		vi.stubGlobal('fetch', fetchMock);

		const pending = listCalendars('token');
		const timedOut = expect(pending).rejects.toThrow('timed out after 8 seconds');
		await vi.advanceTimersByTimeAsync(8_000);

		await timedOut;
		expect(fetchMock).toHaveBeenCalledOnce();
	});
});
