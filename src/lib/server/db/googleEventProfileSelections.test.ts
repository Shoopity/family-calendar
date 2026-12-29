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

import { getEventsInRange, setEventProfileSelection, upsertEvent } from './repo';

let db: Database.Database;

describe('Google event profile selections', () => {
	beforeEach(() => {
		db = new Database(':memory:');
		db.exec(`
			CREATE TABLE calendars (
				id INTEGER PRIMARY KEY,
				provider TEXT NOT NULL,
				name TEXT,
				profile_id INTEGER,
				enabled INTEGER NOT NULL DEFAULT 1
			);
			CREATE TABLE events (
				id INTEGER PRIMARY KEY,
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL,
				start_ts INTEGER NOT NULL,
				end_ts INTEGER NOT NULL,
				all_day INTEGER NOT NULL,
				title TEXT,
				description_encrypted BLOB,
				location TEXT,
				profile_ids_json TEXT NOT NULL,
				updated_at INTEGER NOT NULL,
				UNIQUE (calendar_id, external_id)
			);
			CREATE TABLE event_overrides (
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL,
				start_ts INTEGER NOT NULL,
				end_ts INTEGER NOT NULL,
				all_day INTEGER NOT NULL,
				location TEXT,
				profile_ids_json TEXT NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (calendar_id, external_id)
			);
			CREATE TABLE event_profile_selections (
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL,
				profile_ids_json TEXT NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (calendar_id, external_id)
			);
			INSERT INTO calendars VALUES (1, 'google', 'Family', NULL, 1);
			INSERT INTO events VALUES (1, 1, 'event-1', 100, 200, 0, 'Practice', NULL, NULL, '[1]', 1);
		`);
		mocks.getDb.mockReturnValue(db);
	});

	afterEach(() => db.close());

	it('overrides synced profile tags locally without pinning event time or location', () => {
		setEventProfileSelection(1, 'event-1', [2]);

		const [event] = getEventsInRange(0, 300);
		expect(event.profileIds).toEqual([2]);
		expect(event.startTs).toBe(100);
		expect(event.title).toBe('Practice');

		setEventProfileSelection(1, 'event-1', []);
		expect(getEventsInRange(0, 300)[0].profileIds).toEqual([]);
	});

	it('updates one cached Google event while preserving its local profile tags', () => {
		setEventProfileSelection(1, 'event-1', [2]);

		upsertEvent({
			calendarId: 1,
			externalId: 'event-1',
			startTs: 150,
			endTs: 250,
			allDay: false,
			title: 'Updated practice',
			profileIds: [3]
		});

		expect(db.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({ count: 1 });
		expect(getEventsInRange(0, 300)[0]).toMatchObject({
			title: 'Updated practice',
			startTs: 150,
			profileIds: [2]
		});
	});
});
