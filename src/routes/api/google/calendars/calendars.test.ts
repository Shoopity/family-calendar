import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	listCalendars: vi.fn(),
	ensureGoogleCalendarSelections: vi.fn(),
	getOAuthToken: vi.fn(),
	getAllGoogleTokens: vi.fn(),
	saveGoogleCalendarSelections: vi.fn(),
	saveGoogleCalendarAccess: vi.fn(),
	pruneUnselectedGoogleCalendarEvents: vi.fn(),
	upsertCalendar: vi.fn(),
	runGoogleAccountOperation: vi.fn(),
	validGoogleAccessToken: vi.fn(),
	isGoogleAuthorizationError: vi.fn(),
	clearGoogleReconnectProfile: vi.fn(),
	markGoogleReconnectProfile: vi.fn(),
	publishLive: vi.fn()
}));

vi.mock('$lib/server/google', () => ({
	listCalendars: mocks.listCalendars,
	isGoogleAuthorizationError: mocks.isGoogleAuthorizationError
}));
vi.mock('$lib/server/db/repo', () => ({
	ensureGoogleCalendarSelections: mocks.ensureGoogleCalendarSelections,
	getOAuthToken: mocks.getOAuthToken,
	getAllGoogleTokens: mocks.getAllGoogleTokens,
	saveGoogleCalendarSelections: mocks.saveGoogleCalendarSelections,
	saveGoogleCalendarAccess: mocks.saveGoogleCalendarAccess,
	pruneUnselectedGoogleCalendarEvents: mocks.pruneUnselectedGoogleCalendarEvents,
	upsertCalendar: mocks.upsertCalendar
}));
vi.mock('$lib/server/sync', () => ({
	runGoogleAccountOperation: (operation: () => Promise<unknown>) => operation(),
	validGoogleAccessToken: mocks.validGoogleAccessToken,
	clearGoogleReconnectProfile: mocks.clearGoogleReconnectProfile,
	markGoogleReconnectProfile: mocks.markGoogleReconnectProfile
}));
vi.mock('$lib/server/live', () => ({ publishLive: mocks.publishLive }));

import { GET, PUT } from './+server';

const get = GET as (event: { url: URL }) => Promise<Response>;
const put = PUT as (event: { request: Request }) => Promise<Response>;

function request(selectedCalendarIds: string[], profileId?: number) {
	return new Request('http://localhost/api/google/calendars', {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ selectedCalendarIds, profileId })
	});
}

describe('/api/google/calendars selections', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.validGoogleAccessToken.mockResolvedValue('access-token');
		mocks.isGoogleAuthorizationError.mockReturnValue(false);
		mocks.getOAuthToken.mockReturnValue({ accountEmail: 'wife@example.com' });
		mocks.getAllGoogleTokens.mockReturnValue([]);
		mocks.listCalendars.mockResolvedValue([
			{ id: 'wife@example.com', summary: 'Wife calendar', primary: true, accessRole: 'owner' },
			{ id: 'shared@example.com', summary: 'Shared calendar', accessRole: 'reader' }
		]);
		mocks.ensureGoogleCalendarSelections.mockReturnValue(
			new Map([
				['wife@example.com', true],
				['shared@example.com', false]
			])
		);
		mocks.upsertCalendar.mockReturnValueOnce(12).mockReturnValueOnce(13);
	});

	it('returns writable and read-only calendars with their Google IDs and selection state', async () => {
		const response = await get({ url: new URL('http://localhost/api/google/calendars') });
		const result = await response.json();

		expect(result.calendars).toEqual([
			{
				id: 12,
				googleId: 'wife@example.com',
				name: 'Wife calendar',
				primary: true,
				selected: true,
				writable: true,
				profileId: null,
				accountEmail: 'wife@example.com'
			},
			{
				id: 13,
				googleId: 'shared@example.com',
				name: 'Shared calendar',
				primary: false,
				selected: false,
				writable: false,
				profileId: null,
				accountEmail: 'wife@example.com'
			}
		]);
		expect(result.primaryCalendarId).toBe(12);
		expect(mocks.runGoogleAccountOperation).not.toHaveBeenCalled();
	});

	it('saves account-scoped choices, deletes hidden cache, and publishes a dashboard refresh', async () => {
		const response = await put({ request: request(['wife@example.com']) });

		expect(response.status).toBe(200);
		expect(mocks.saveGoogleCalendarSelections).toHaveBeenCalledWith('wife@example.com', [
			{ id: 'wife@example.com', selected: true },
			{ id: 'shared@example.com', selected: false }
		]);
		expect(mocks.saveGoogleCalendarAccess).toHaveBeenCalledWith('wife@example.com', [
			'wife@example.com',
			'shared@example.com'
		]);
		expect(mocks.pruneUnselectedGoogleCalendarEvents).toHaveBeenCalledOnce();
		expect(mocks.publishLive).toHaveBeenCalledOnce();
	});

	it('rejects calendar IDs that do not belong to the connected account', async () => {
		await expect(put({ request: request(['other@example.com']) })).rejects.toMatchObject({
			status: 400
		});
		expect(mocks.saveGoogleCalendarSelections).not.toHaveBeenCalled();
	});

	it('loads and saves selections for a profile-connected account independently', async () => {
		const response = await get({
			url: new URL('http://localhost/api/google/calendars?profileId=7')
		});
		expect(response.status).toBe(200);
		expect(mocks.validGoogleAccessToken).toHaveBeenCalledWith(7);
		expect(mocks.getOAuthToken).toHaveBeenCalledWith('google', 7);
		expect(mocks.upsertCalendar).toHaveBeenCalledWith(expect.objectContaining({ profileId: 7 }));

		await put({ request: request(['wife@example.com'], 7) });
		expect(mocks.saveGoogleCalendarSelections).toHaveBeenCalledWith('wife@example.com', [
			{ id: 'wife@example.com', selected: true },
			{ id: 'shared@example.com', selected: false }
		]);
		expect(mocks.saveGoogleCalendarAccess).toHaveBeenCalledWith('wife@example.com', [
			'wife@example.com',
			'shared@example.com'
		]);
	});

	it('returns writable destinations from profile-connected accounts for event creation', async () => {
		mocks.getAllGoogleTokens.mockReturnValue([{ profileId: 7, accountEmail: 'wife@example.com' }]);

		const response = await get({
			url: new URL('http://localhost/api/google/calendars?allAccounts=1')
		});
		const result = await response.json();

		expect(response.status).toBe(200);
		expect(mocks.validGoogleAccessToken).toHaveBeenCalledWith(7);
		expect(result.connected).toBe(true);
		expect(result.calendars[0]).toMatchObject({
			id: 12,
			name: 'Wife calendar',
			writable: true,
			profileId: 7,
			accountEmail: 'wife@example.com'
		});
	});

	it('returns a profile-specific reconnect response when Google authorization has expired', async () => {
		mocks.isGoogleAuthorizationError.mockReturnValue(true);
		mocks.listCalendars.mockRejectedValue(new Error('expired'));

		await expect(
			get({ url: new URL('http://localhost/api/google/calendars?profileId=7') })
		).rejects.toMatchObject({ status: 401 });

		expect(mocks.markGoogleReconnectProfile).toHaveBeenCalledWith(7);
	});
});
