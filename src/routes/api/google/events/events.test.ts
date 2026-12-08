import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getCalendarById: vi.fn(),
	getEventCalendarExternalId: vi.fn(),
	getAllGoogleTokens: vi.fn(),
	setEventProfileSelection: vi.fn(),
	upsertEvent: vi.fn(),
	insertEvent: vi.fn(),
	listCalendars: vi.fn(),
	updateEvent: vi.fn(),
	validGoogleAccessToken: vi.fn(),
	syncGoogle: vi.fn(),
	publishLive: vi.fn(),
	logEvent: vi.fn()
}));

vi.mock('$lib/server/db/repo', () => ({
	getCalendarById: mocks.getCalendarById,
	getEventCalendarExternalId: mocks.getEventCalendarExternalId,
	getAllGoogleTokens: mocks.getAllGoogleTokens,
	setEventProfileSelection: mocks.setEventProfileSelection,
	upsertEvent: mocks.upsertEvent
}));
vi.mock('$lib/server/google', () => ({
	insertEvent: mocks.insertEvent,
	listCalendars: mocks.listCalendars,
	updateEvent: mocks.updateEvent
}));
vi.mock('$lib/server/sync', () => ({
	validGoogleAccessToken: mocks.validGoogleAccessToken,
	runGoogleAccountOperation: (operation: () => Promise<unknown>) => operation(),
	syncGoogle: mocks.syncGoogle
}));
vi.mock('$lib/server/live', () => ({ publishLive: mocks.publishLive }));
vi.mock('$lib/server/debugLog', () => ({ logEvent: mocks.logEvent }));

import { POST } from './+server';

const post = POST as (event: { request: Request }) => Promise<Response>;

function request(body: object) {
	return new Request('http://localhost/api/google/events', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

describe('POST /api/google/events', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.validGoogleAccessToken.mockResolvedValue('access-token');
		mocks.getAllGoogleTokens.mockReturnValue([{ profileId: 7 }]);
		mocks.getCalendarById.mockReturnValue({
			id: 12,
			provider: 'google',
			externalId: 'wife@example.com',
			profileId: 7
		});
		mocks.listCalendars.mockResolvedValue([
			{ id: 'wife@example.com', summary: 'Wife', accessRole: 'owner' }
		]);
		mocks.insertEvent.mockResolvedValue({
			externalId: 'created-event',
			startTs: 100,
			endTs: 200,
			allDay: false,
			title: 'Family dinner',
			attendees: []
		});
		mocks.updateEvent.mockResolvedValue({
			externalId: 'existing-event',
			startTs: 300,
			endTs: 400,
			allDay: false,
			title: 'Updated appointment',
			attendees: []
		});
		mocks.syncGoogle.mockResolvedValue(1);
	});

	it('refuses to write to a shared read-only calendar', async () => {
		mocks.listCalendars.mockResolvedValue([
			{ id: 'wife@example.com', summary: 'Shared', accessRole: 'reader' }
		]);
		await expect(
			post({
				request: request({
					calendarId: 12,
					profileId: 7,
					title: 'Family dinner',
					startTs: 100,
					endTs: 200,
					allDay: false
				})
			})
		).rejects.toMatchObject({ status: 403 });
		expect(mocks.insertEvent).not.toHaveBeenCalled();
	});

	it('creates on an owned calendar and updates synced Google events', async () => {
		const created = await post({
			request: request({
				calendarId: 12,
				title: 'Family dinner',
				startTs: 100,
				endTs: 200,
				allDay: false,
				profileIds: [2]
			})
		});
		expect(created.status).toBe(200);
		expect(mocks.validGoogleAccessToken).toHaveBeenCalledWith(7);
		expect(mocks.insertEvent).toHaveBeenCalledWith(
			'access-token',
			'wife@example.com',
			expect.objectContaining({ title: 'Family dinner' })
		);
		expect(mocks.setEventProfileSelection).toHaveBeenCalledWith(12, 'created-event', [2]);
		expect(mocks.upsertEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				calendarId: 12,
				externalId: 'created-event',
				title: 'Family dinner'
			})
		);
		mocks.getEventCalendarExternalId.mockReturnValue({
			calendarId: 12,
			externalId: 'existing-event'
		});
		const updated = await post({
			request: request({
				eventId: 44,
				title: 'Updated appointment',
				startTs: 300,
				endTs: 400,
				allDay: false
			})
		});
		expect(updated.status).toBe(200);
		expect(mocks.updateEvent).toHaveBeenCalledWith(
			'access-token',
			'wife@example.com',
			'existing-event',
			expect.objectContaining({ title: 'Updated appointment' })
		);
	});

	it('returns after caching a confirmed write while the follow-up sync is stalled', async () => {
		let finishSync!: (count: number) => void;
		mocks.syncGoogle.mockReturnValue(
			new Promise<number>((resolve) => {
				finishSync = resolve;
			})
		);

		const response = await post({
			request: request({
				calendarId: 12,
				title: 'Family dinner',
				startTs: 100,
				endTs: 200,
				allDay: false,
				profileIds: [2]
			})
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
		expect(mocks.upsertEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				calendarId: 12,
				externalId: 'created-event',
				startTs: 100,
				endTs: 200,
				title: 'Family dinner'
			})
		);
		expect(mocks.publishLive).toHaveBeenCalledOnce();
		expect(mocks.syncGoogle).toHaveBeenCalledOnce();
		finishSync(0);
	});

	it('updates the cached row using the original Google event ID', async () => {
		mocks.getEventCalendarExternalId.mockReturnValue({
			calendarId: 12,
			externalId: 'existing-event'
		});

		await post({
			request: request({
				eventId: 44,
				title: 'Updated appointment',
				startTs: 300,
				endTs: 400,
				allDay: false,
				profileIds: [2]
			})
		});

		expect(mocks.updateEvent).toHaveBeenCalledWith(
			'access-token',
			'wife@example.com',
			'existing-event',
			expect.objectContaining({ title: 'Updated appointment' })
		);
		expect(mocks.upsertEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				calendarId: 12,
				externalId: 'existing-event',
				title: 'Updated appointment'
			})
		);
	});

	it('uses the owner connection when the cached calendar profile is stale', async () => {
		mocks.getCalendarById.mockReturnValue({
			id: 12,
			provider: 'google',
			externalId: 'wife@example.com',
			profileId: 7
		});
		mocks.getEventCalendarExternalId.mockReturnValue({
			calendarId: 12,
			externalId: 'existing-event'
		});
		mocks.validGoogleAccessToken.mockImplementation(
			async (profileId: number) => `token-${profileId}`
		);
		mocks.getAllGoogleTokens.mockReturnValue([{ profileId: 7 }, { profileId: 8 }]);
		mocks.listCalendars.mockImplementation(async (token: string) => [
			{
				id: 'wife@example.com',
				summary: 'Family',
				accessRole: token === 'token-8' ? 'owner' : 'reader'
			}
		]);

		await post({
			request: request({
				eventId: 44,
				profileId: 7,
				title: 'Updated appointment',
				startTs: 300,
				endTs: 400,
				allDay: false
			})
		});

		expect(mocks.validGoogleAccessToken).toHaveBeenNthCalledWith(1, 7);
		expect(mocks.validGoogleAccessToken).toHaveBeenNthCalledWith(2, 8);
		expect(mocks.validGoogleAccessToken).toHaveBeenCalledWith(8);
		expect(mocks.updateEvent).toHaveBeenCalledWith(
			'token-8',
			'wife@example.com',
			'existing-event',
			expect.objectContaining({ title: 'Updated appointment' })
		);
	});
});
