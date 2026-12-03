import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	runs: [] as Array<{ sql: string; args: unknown[] }>,
	prepare: vi.fn(),
	transaction: vi.fn()
}));

mocks.prepare.mockImplementation((sql: string) => ({
	run: (...args: unknown[]) => mocks.runs.push({ sql, args })
}));
mocks.transaction.mockImplementation((operation: () => void) => () => operation());

vi.mock('./index', () => ({
	getDb: () => ({ prepare: mocks.prepare, transaction: mocks.transaction }),
	dbExists: () => true
}));
vi.mock('../crypto', () => ({
	encryptString: (value: string) => Buffer.from(value),
	decryptString: (value: Buffer) => value.toString(),
	encrypt: (value: Buffer) => value,
	decrypt: (value: Buffer) => value
}));

import { replaceGoogleAccount } from './repo';

describe('replaceGoogleAccount', () => {
	beforeEach(() => {
		mocks.runs.length = 0;
		vi.clearAllMocks();
		mocks.prepare.mockImplementation((sql: string) => ({
			run: (...args: unknown[]) => mocks.runs.push({ sql, args })
		}));
		mocks.transaction.mockImplementation((operation: () => void) => () => operation());
	});

	it('atomically replaces all Google tokens and cached calendars, preserving other providers', () => {
		replaceGoogleAccount({
			provider: 'google',
			accountEmail: 'wife@example.com',
			refreshToken: 'new-refresh-token',
			accessToken: 'new-access-token',
			accessExpiresAt: 1234,
			scope: 'calendar scopes'
		});

		expect(mocks.transaction).toHaveBeenCalledOnce();
		expect(mocks.runs.map((run) => run.sql)).toEqual([
			'DELETE FROM oauth_tokens WHERE provider = ?',
			'DELETE FROM calendars WHERE provider = ?',
			expect.stringContaining('INSERT INTO oauth_tokens')
		]);
		expect(mocks.runs[0].args).toEqual(['google']);
		expect(mocks.runs[1].args).toEqual(['google']);
		expect(mocks.runs[2].args[0]).toMatchObject({
			provider: 'google',
			profileId: null,
			email: 'wife@example.com'
		});
	});
});
