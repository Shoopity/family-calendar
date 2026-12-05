import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));

vi.mock('./index', () => ({
	getDb: mocks.getDb,
	dbExists: () => true
}));
vi.mock('../crypto', () => ({
	encryptString: (value: string) => Buffer.from(value),
	decryptString: (value: Buffer) => value.toString(),
	encrypt: (value: Buffer) => value,
	decrypt: (value: Buffer) => value
}));

import { reconcileGoogleCalendarEvents } from './repo';

let db: Database.Database;

describe('Google event reconciliation', () => {
	beforeEach(() => {
		db = new Database(':memory:');
		db.exec(`
			CREATE TABLE events (
				id INTEGER PRIMARY KEY,
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL,
				start_ts INTEGER NOT NULL,
				end_ts INTEGER NOT NULL
			);
			CREATE TABLE event_overrides (
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL,
				PRIMARY KEY (calendar_id, external_id)
			);
			CREATE TABLE event_profile_selections (
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL,
				profile_ids_json TEXT NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (calendar_id, external_id)
			);
		`);
		mocks.getDb.mockReturnValue(db);
	});

	afterEach(() => db.close());

	it('removes deleted events and their overrides only inside the fetched window', () => {
		db.exec(`
			INSERT INTO events VALUES
				(1, 4, 'kept', 150, 200),
				(2, 4, 'deleted', 150, 200),
				(3, 4, 'outside-window', 10, 20),
				(4, 5, 'other-calendar', 150, 200);
			INSERT INTO event_overrides VALUES
				(4, 'kept'),
				(4, 'deleted'),
				(4, 'outside-window');
			INSERT INTO event_profile_selections VALUES
				(4, 'deleted', '[2]', 1),
				(4, 'kept', '[1]', 1);
		`);

		const removed = reconcileGoogleCalendarEvents(4, 100, 300, ['kept']);

		expect(removed).toBe(1);
		expect(
			(
				db
					.prepare('SELECT external_id FROM events WHERE calendar_id = 4 ORDER BY id')
					.all() as Array<{
					external_id: string;
				}>
			).map((row) => row.external_id)
		).toEqual(['kept', 'outside-window']);
		expect(
			(
				db
					.prepare(
						'SELECT external_id FROM event_overrides WHERE calendar_id = 4 ORDER BY external_id'
					)
					.all() as Array<{
					external_id: string;
				}>
			).map((row) => row.external_id)
		).toEqual(['kept', 'outside-window']);
		expect(
			(
				db
					.prepare(
						'SELECT external_id FROM event_profile_selections WHERE calendar_id = 4 ORDER BY external_id'
					)
					.all() as Array<{ external_id: string }>
			).map((row) => row.external_id)
		).toEqual(['kept']);
		expect(db.prepare('SELECT COUNT(*) AS count FROM events WHERE calendar_id = 5').get()).toEqual({
			count: 1
		});
	});
});
