import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	unclaimChore: vi.fn(),
	isPinSet: vi.fn(),
	verifyPin: vi.fn(),
	pinAttemptAllowed: vi.fn(),
	recordPinAttempt: vi.fn(),
	publishLive: vi.fn()
}));

vi.mock('$lib/server/familydata', () => ({
	ChoreActionError: class ChoreActionError extends Error {
		constructor(
			message: string,
			readonly status: 400 | 404 | 409
		) {
			super(message);
		}
	},
	unclaimChore: mocks.unclaimChore
}));
vi.mock('$lib/server/pin', () => ({
	isPinSet: mocks.isPinSet,
	verifyPin: mocks.verifyPin
}));
vi.mock('$lib/server/pinRateLimit', () => ({
	pinAttemptAllowed: mocks.pinAttemptAllowed,
	recordPinAttempt: mocks.recordPinAttempt
}));
vi.mock('$lib/server/live', () => ({ publishLive: mocks.publishLive }));

import { POST } from './+server';

const post = POST as (event: { params: { id: string }; request: Request }) => Promise<Response>;

function request(pin = '1234') {
	return new Request('http://localhost/api/chores/1/unclaim', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ pin })
	});
}

describe('POST /api/chores/:id/unclaim', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isPinSet.mockResolvedValue(true);
		mocks.pinAttemptAllowed.mockReturnValue(true);
		mocks.verifyPin.mockResolvedValue(true);
		mocks.unclaimChore.mockResolvedValue({ id: 1, name: 'Feed the cat' });
	});

	it('rejects unclaim when no parental PIN is configured', async () => {
		mocks.isPinSet.mockResolvedValue(false);

		await expect(post({ params: { id: '1' }, request: request() })).rejects.toMatchObject({
			status: 428
		});
		expect(mocks.verifyPin).not.toHaveBeenCalled();
		expect(mocks.unclaimChore).not.toHaveBeenCalled();
	});

	it('requires the submitted PIN to verify before releasing the chore', async () => {
		mocks.verifyPin.mockResolvedValue(false);

		await expect(post({ params: { id: '1' }, request: request() })).rejects.toMatchObject({
			status: 403
		});
		expect(mocks.recordPinAttempt).toHaveBeenCalledWith(false);
		expect(mocks.unclaimChore).not.toHaveBeenCalled();
	});

	it('verifies a fresh PIN before unclaiming', async () => {
		const response = await post({ params: { id: '1' }, request: request('9876') });

		expect(response.status).toBe(200);
		expect(mocks.verifyPin).toHaveBeenCalledWith('9876');
		expect(mocks.recordPinAttempt).toHaveBeenCalledWith(true);
		expect(mocks.unclaimChore).toHaveBeenCalledWith(1);
		expect(mocks.publishLive).toHaveBeenCalledOnce();
	});
});
