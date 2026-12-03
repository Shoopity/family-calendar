import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	listCalendars: vi.fn(),
	clearUnselectedGoogleCalendarEvents: vi.fn(),
	ensureGoogleCalendarSelections: vi.fn(),
	getOAuthToken: vi.fn(),
	saveGoogleCalendarSelections: vi.fn(),
	upsertCalendar: vi.fn(),
	runGoogleAccountOperation: vi.fn(),
	validGoogleAccessToken: vi.fn(),
	publishLive: vi.fn()
}));

vi.mock('$lib/server/google', () => ({ listCalendars: mocks.listCalendars }));
vi.mock('$lib/server/db/repo', () => ({
	clearUnselectedGoogleCalendarEvents: mocks.clearUnselectedGoogleCalendarEvents,
	ensureGoogleCalendarSelections: mocks.ensureGoogleCalendarSelections,
	getOAuthToken: mocks.getOAuthToken,
	saveGoogleCalendarSelections: mocks.saveGoogleCalendarSelections,
	upsertCalendar: mocks.upsertCalendar
}));
vi.mock('$lib/server/sync', () => ({
	runGoogleAccountOperation: (operation: () => Promise<unknown>) => operation(),
	validGoogleAccessToken: mocks.validGoogleAccessToken
}));
vi.mock('$lib/server/live', () => ({ publishLive: mocks.publishLive }));

import { GET, PUT } from './+server';

const get = GET as () => Promise<Response>;
const put = PUT as (event: { request: Request }) => Promise<Response>;

function request(selectedCalendarIds: string[]) {
	return new Request('http://localhost/api/google/calendars', {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ selectedCalendarIds })
	});
}

describe('/api/google/calendars selections', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.validGoogleAccessToken.mockResolvedValue('access-token');
		mocks.getOAuthToken.mockReturnValue({ accountEmail: 'wife@example.com' });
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
		const response = await get();
		const result = await response.json();

		expect(result.calendars).toEqual([
			{
				id: 12,
				googleId: 'wife@example.com',
				name: 'Wife calendar',
				primary: true,
				selected: true,
				writable: true
			},
			{
				id: 13,
				googleId: 'shared@example.com',
				name: 'Shared calendar',
				primary: false,
				selected: false,
				writable: false
			}
		]);
		expect(result.primaryCalendarId).toBe(12);
	});

	it('saves account-scoped choices, deletes hidden cache, and publishes a dashboard refresh', async () => {
		const response = await put({ request: request(['wife@example.com']) });

		expect(response.status).toBe(200);
		expect(mocks.saveGoogleCalendarSelections).toHaveBeenCalledWith('wife@example.com', [
			{ id: 'wife@example.com', selected: true },
			{ id: 'shared@example.com', selected: false }
		]);
		expect(mocks.clearUnselectedGoogleCalendarEvents).toHaveBeenCalledWith(undefined, [
			'shared@example.com'
		]);
		expect(mocks.publishLive).toHaveBeenCalledOnce();
	});

	it('rejects calendar IDs that do not belong to the connected account', async () => {
		await expect(put({ request: request(['other@example.com']) })).rejects.toMatchObject({
			status: 400
		});
		expect(mocks.saveGoogleCalendarSelections).not.toHaveBeenCalled();
	});
});
