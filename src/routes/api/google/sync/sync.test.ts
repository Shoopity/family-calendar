import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	syncGoogle: vi.fn(),
	publishLive: vi.fn()
}));

vi.mock('$lib/server/sync', () => ({ syncGoogle: mocks.syncGoogle }));
vi.mock('$lib/server/live', () => ({ publishLive: mocks.publishLive }));

import { POST } from './+server';

const post = POST as () => Promise<Response>;

describe('/api/google/sync', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('syncs all connected accounts and publishes a dashboard refresh', async () => {
		mocks.syncGoogle.mockResolvedValue(4);

		const response = await post();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true, count: 4 });
		expect(mocks.publishLive).toHaveBeenCalledOnce();
	});

	it('does not publish a refresh when sync fails', async () => {
		mocks.syncGoogle.mockRejectedValue(new Error('Google unavailable'));

		await expect(post()).rejects.toMatchObject({ status: 400 });
		expect(mocks.publishLive).not.toHaveBeenCalled();
	});
});
