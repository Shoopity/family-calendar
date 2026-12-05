import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	isGoogleConfigured: vi.fn(),
	listCalendars: vi.fn(),
	listEvents: vi.fn(),
	refreshAccessToken: vi.fn(),
	clearCalendarEvents: vi.fn(),
	clearGoogleAccount: vi.fn(),
	clearUnselectedGoogleCalendarEvents: vi.fn(),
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
	loadConfig: vi.fn()
}));

vi.mock('./google', () => ({
	GOOGLE_PROVIDER: 'google',
	isGoogleConfigured: mocks.isGoogleConfigured,
	listCalendars: mocks.listCalendars,
	listEvents: mocks.listEvents,
	refreshAccessToken: mocks.refreshAccessToken
}));
vi.mock('./db/repo', () => ({
	clearCalendarEvents: mocks.clearCalendarEvents,
	clearGoogleAccount: mocks.clearGoogleAccount,
	clearUnselectedGoogleCalendarEvents: mocks.clearUnselectedGoogleCalendarEvents,
	ensureGoogleCalendarSelections: mocks.ensureGoogleCalendarSelections,
	getCalendars: mocks.getCalendars,
	getOAuthToken: mocks.getOAuthToken,
	reconcileGoogleCalendarEvents: mocks.reconcileGoogleCalendarEvents,
	replaceGoogleAccount: mocks.replaceGoogleAccount,
	saveOAuthToken: mocks.saveOAuthToken,
	setCalendarSynced: mocks.setCalendarSynced,
	upsertCalendar: mocks.upsertCalendar,
	upsertEvent: mocks.upsertEvent,
	getAllGoogleTokens: mocks.getAllGoogleTokens
}));
vi.mock('./config', () => ({ loadConfig: mocks.loadConfig }));
vi.mock('./ical', () => ({ fetchIcsEvents: vi.fn() }));

import { syncGoogle } from './sync';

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

	it('skips unchecked calendars on future sync and clears their cached events', async () => {
		await syncGoogle();

		expect(mocks.listEvents).toHaveBeenCalledOnce();
		expect(mocks.listEvents).toHaveBeenCalledWith(
			'access-token',
			'wife@example.com',
			expect.any(Date),
			expect.any(Date)
		);
		expect(mocks.clearUnselectedGoogleCalendarEvents).toHaveBeenCalledWith(undefined, [
			'shared@example.com'
		]);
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
});
