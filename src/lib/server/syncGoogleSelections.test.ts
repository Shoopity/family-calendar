import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	isGoogleConfigured: vi.fn(),
	listCalendars: vi.fn(),
	listEvents: vi.fn(),
	refreshAccessToken: vi.fn(),
	clearCalendarEvents: vi.fn(),
	clearGoogleAccount: vi.fn(),
	ensureGoogleCalendarSelections: vi.fn(),
	getCalendars: vi.fn(),
	getOAuthToken: vi.fn(),
	reconcileGoogleCalendarEvents: vi.fn(),
	replaceGoogleAccount: vi.fn(),
	saveOAuthToken: vi.fn(),
	setCalendarSynced: vi.fn(),
	upsertCalendar: vi.fn(),
	upsertEvent: vi.fn(),
	getAllGoogleTokens: vi.fn(),
	saveGoogleCalendarAccess: vi.fn(),
	pruneUnselectedGoogleCalendarEvents: vi.fn(),
	loadConfig: vi.fn(),
	logEvent: vi.fn(),
	isGoogleAuthorizationError: vi.fn(),
	GoogleRequestError: class GoogleRequestError extends Error {
		constructor(
			message: string,
			readonly status: number,
			readonly code?: string
		) {
			super(message);
		}
	}
}));

vi.mock('./google', () => ({
	GOOGLE_PROVIDER: 'google',
	isGoogleConfigured: mocks.isGoogleConfigured,
	isGoogleAuthorizationError: mocks.isGoogleAuthorizationError,
	GoogleRequestError: mocks.GoogleRequestError,
	listCalendars: mocks.listCalendars,
	listEvents: mocks.listEvents,
	refreshAccessToken: mocks.refreshAccessToken
}));
vi.mock('./db/repo', () => ({
	clearCalendarEvents: mocks.clearCalendarEvents,
	clearGoogleAccount: mocks.clearGoogleAccount,
	ensureGoogleCalendarSelections: mocks.ensureGoogleCalendarSelections,
	getCalendars: mocks.getCalendars,
	getOAuthToken: mocks.getOAuthToken,
	reconcileGoogleCalendarEvents: mocks.reconcileGoogleCalendarEvents,
	replaceGoogleAccount: mocks.replaceGoogleAccount,
	saveOAuthToken: mocks.saveOAuthToken,
	setCalendarSynced: mocks.setCalendarSynced,
	upsertCalendar: mocks.upsertCalendar,
	upsertEvent: mocks.upsertEvent,
	getAllGoogleTokens: mocks.getAllGoogleTokens,
	saveGoogleCalendarAccess: mocks.saveGoogleCalendarAccess,
	pruneUnselectedGoogleCalendarEvents: mocks.pruneUnselectedGoogleCalendarEvents
}));
vi.mock('./config', () => ({ loadConfig: mocks.loadConfig }));
vi.mock('./ical', () => ({ fetchIcsEvents: vi.fn() }));
vi.mock('./debugLog', () => ({ logEvent: mocks.logEvent }));

import { getGoogleReconnectProfiles, syncGoogle } from './sync';

describe('Google calendar selection sync', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		const token = {
			provider: 'google',
			accountEmail: 'wife@example.com',
			refreshToken: 'refresh-token',
			accessToken: 'access-token',
			accessExpiresAt: 4_000_000_000
		};
		mocks.isGoogleConfigured.mockReturnValue(true);
		mocks.isGoogleAuthorizationError.mockImplementation(
			(error: unknown) =>
				error instanceof mocks.GoogleRequestError &&
				(error.status === 401 || error.code === 'invalid_grant')
		);
		mocks.getAllGoogleTokens.mockReturnValue([token]);
		mocks.getOAuthToken.mockReturnValue(token);
		mocks.loadConfig.mockResolvedValue({ profiles: [], family: {} });
		mocks.listCalendars.mockResolvedValue([
			{ id: 'wife@example.com', summary: 'Wife', primary: true },
			{ id: 'shared@example.com', summary: 'Shared' }
		]);
		mocks.ensureGoogleCalendarSelections.mockReturnValue(
			new Map([
				['wife@example.com', true],
				['shared@example.com', false]
			])
		);
		mocks.getCalendars.mockReturnValue([]);
		mocks.upsertCalendar.mockReturnValue(1);
		mocks.listEvents.mockResolvedValue([]);
	});

	it('skips unchecked calendars and records account access before global visibility pruning', async () => {
		await syncGoogle();

		expect(mocks.listEvents).toHaveBeenCalledOnce();
		expect(mocks.listEvents).toHaveBeenCalledWith(
			'access-token',
			'wife@example.com',
			expect.any(Date),
			expect.any(Date)
		);
		expect(mocks.saveGoogleCalendarAccess).toHaveBeenCalledWith('wife@example.com', [
			'wife@example.com',
			'shared@example.com'
		]);
		expect(mocks.pruneUnselectedGoogleCalendarEvents).toHaveBeenCalledOnce();
	});

	it('reconciles a selected calendar against its complete fetched event set', async () => {
		mocks.listEvents.mockResolvedValue([
			{
				externalId: 'active-event',
				startTs: 100,
				endTs: 200,
				allDay: false,
				title: 'Active',
				attendees: []
			}
		]);

		await syncGoogle();

		expect(mocks.reconcileGoogleCalendarEvents).toHaveBeenCalledWith(
			1,
			expect.any(Number),
			expect.any(Number),
			['active-event']
		);
	});

	it('continues syncing working profile accounts after an expired account fails refresh', async () => {
		mocks.getAllGoogleTokens.mockReturnValue([
			{
				provider: 'google',
				profileId: 71,
				accountEmail: 'expired@example.com',
				refreshToken: 'expired-refresh-token'
			},
			{
				provider: 'google',
				profileId: 72,
				accountEmail: 'working@example.com',
				refreshToken: 'working-refresh-token'
			}
		]);
		mocks.getOAuthToken.mockImplementation((_provider: string, profileId: number) => ({
			provider: 'google',
			profileId,
			accountEmail: profileId === 71 ? 'expired@example.com' : 'working@example.com',
			refreshToken: `${profileId}-refresh-token`
		}));
		mocks.refreshAccessToken
			.mockRejectedValueOnce(
				new mocks.GoogleRequestError('expired authorization', 400, 'invalid_grant')
			)
			.mockResolvedValueOnce({ accessToken: 'working-access-token', expiresIn: 3600 });

		await expect(syncGoogle()).resolves.toBe(0);

		expect(mocks.refreshAccessToken).toHaveBeenCalledTimes(2);
		expect(mocks.listCalendars).toHaveBeenCalledOnce();
		expect(mocks.listEvents).toHaveBeenCalledWith(
			'working-access-token',
			'wife@example.com',
			expect.any(Date),
			expect.any(Date)
		);
		expect(getGoogleReconnectProfiles()).toContain(71);
		expect(mocks.logEvent).toHaveBeenCalledWith(
			'google.sync.phaseFailed',
			expect.objectContaining({
				profileId: 71,
				phase: 'tokenRefresh',
				durationMs: expect.any(Number),
				errorCode: 'invalid_grant'
			})
		);
		expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('expired-refresh-token');
	});
});
