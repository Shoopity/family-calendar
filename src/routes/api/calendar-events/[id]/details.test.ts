import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getSyncedEventDetails: vi.fn() }));

vi.mock('$lib/server/db/repo', () => ({
	getSyncedEventDetails: mocks.getSyncedEventDetails
}));

import { GET } from './+server';

const get = GET as (event: { params: { id: string } }) => Response;

describe('GET /api/calendar-events/[id]', () => {
	it('returns synced calendar details when an event is opened', async () => {
		mocks.getSyncedEventDetails.mockReturnValue({
			provider: 'google',
			calendarName: 'Family',
			description: 'Bring the signed permission form.'
		});

		const response = await get({ params: { id: '42' } });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			provider: 'google',
			calendarName: 'Family',
			description: 'Bring the signed permission form.'
		});
	});

	it('rejects invalid and missing event IDs', async () => {
		await expect(get({ params: { id: 'nope' } })).rejects.toMatchObject({ status: 400 });
		mocks.getSyncedEventDetails.mockReturnValue(null);
		await expect(get({ params: { id: '42' } })).rejects.toMatchObject({ status: 404 });
	});
});
