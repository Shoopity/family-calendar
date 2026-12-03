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

import {
	clearUnselectedGoogleCalendarEvents,
	ensureGoogleCalendarSelections,
	saveGoogleCalendarSelections
} from './repo';

let db: Database.Database;

describe('Google calendar selections', () => {
	beforeEach(() => {
		db = new Database(':memory:');
		db.exec(`
			CREATE TABLE google_calendar_selections (
				account_email TEXT NOT NULL,
				calendar_external_id TEXT NOT NULL,
				selected INTEGER NOT NULL DEFAULT 0,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (account_email, calendar_external_id)
			);
			CREATE TABLE calendars (
				id INTEGER PRIMARY KEY,
				provider TEXT NOT NULL,
				external_id TEXT NOT NULL,
				profile_id INTEGER
			);
			CREATE TABLE events (
				id INTEGER PRIMARY KEY,
				calendar_id INTEGER NOT NULL,
				external_id TEXT NOT NULL
			);
		`);
		mocks.getDb.mockReturnValue(db);
	});

	afterEach(() => db.close());

	it('defaults to the primary calendar and keeps preferences isolated by account', () => {
		expect(
			ensureGoogleCalendarSelections('wife@example.com', [
				{ id: 'wife@example.com', primary: true },
				{ id: 'shared@example.com' }
			])
		).toEqual(
			new Map([
				['wife@example.com', true],
				['shared@example.com', false]
			])
		);

		saveGoogleCalendarSelections('wife@example.com', [
			{ id: 'wife@example.com', selected: false },
			{ id: 'shared@example.com', selected: true }
		]);
		expect(
			ensureGoogleCalendarSelections('wife@example.com', [
				{ id: 'wife@example.com', primary: true },
				{ id: 'shared@example.com' },
				{ id: 'new@example.com' }
			])
		).toEqual(
			new Map([
				['wife@example.com', false],
				['shared@example.com', true],
				['new@example.com', false]
			])
		);
		expect(
			ensureGoogleCalendarSelections('test@example.com', [
				{ id: 'test@example.com', primary: true },
				{ id: 'shared@example.com' }
			])
		).toEqual(
			new Map([
				['test@example.com', true],
				['shared@example.com', false]
			])
		);
	});

	it('removes only hidden shared-account Google events from the local cache', () => {
		db.exec(`
			INSERT INTO calendars VALUES
				(1, 'google', 'hidden@example.com', NULL),
				(2, 'google', 'visible@example.com', NULL),
				(3, 'google', 'hidden@example.com', 8),
				(4, 'ical', 'hidden@example.com', NULL);
			INSERT INTO events VALUES
				(1, 1, 'hidden-event'),
				(2, 2, 'visible-event'),
				(3, 3, 'profile-event'),
				(4, 4, 'ical-event');
		`);

		clearUnselectedGoogleCalendarEvents(undefined, ['hidden@example.com']);

		const remaining = db.prepare('SELECT id FROM events ORDER BY id').all() as Array<{
			id: number;
		}>;
		expect(remaining.map((row) => row.id)).toEqual([2, 3, 4]);
	});
});
