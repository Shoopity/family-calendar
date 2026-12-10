import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	undoChoreCompletion: vi.fn(),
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
	undoChoreCompletion: mocks.undoChoreCompletion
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
	return new Request('http://localhost/api/chores/1/undo', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ pin })
	});
}

describe('POST /api/chores/:id/undo', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isPinSet.mockResolvedValue(true);
		mocks.pinAttemptAllowed.mockReturnValue(true);
		mocks.verifyPin.mockResolvedValue(true);
		mocks.undoChoreCompletion.mockResolvedValue({
			chore: { id: 1, name: 'Feed the cat', assignedTo: 2 },
			starsReversed: 3
		});
	});

	it('requires the current parental PIN before undoing a completion', async () => {
		mocks.verifyPin.mockResolvedValue(false);

		await expect(post({ params: { id: '1' }, request: request('9999') })).rejects.toMatchObject({
			status: 403
		});
		expect(mocks.recordPinAttempt).toHaveBeenCalledWith(false);
		expect(mocks.undoChoreCompletion).not.toHaveBeenCalled();
	});

	it('restores the chore and publishes the corrected board after PIN approval', async () => {
		const response = await post({ params: { id: '1' }, request: request('5678') });

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ starsReversed: 3, chore: { assignedTo: 2 } });
		expect(mocks.verifyPin).toHaveBeenCalledWith('5678');
		expect(mocks.undoChoreCompletion).toHaveBeenCalledWith(1);
		expect(mocks.publishLive).toHaveBeenCalledOnce();
	});

	it('surfaces the safe-undo limitation for legacy completions', async () => {
		const { ChoreActionError } = await import('$lib/server/familydata');
		mocks.undoChoreCompletion.mockRejectedValue(
			new ChoreActionError('Original award amount is unknown.', 409)
		);

		await expect(post({ params: { id: '1' }, request: request() })).rejects.toMatchObject({
			status: 409
		});
	});
});
