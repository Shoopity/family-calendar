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
	ensureGoogleCalendarSelections,
	pruneUnselectedGoogleCalendarEvents,
	saveGoogleCalendarAccess,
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
			CREATE TABLE google_calendar_access (
				account_email TEXT NOT NULL,
				calendar_external_id TEXT NOT NULL,
				PRIMARY KEY (account_email, calendar_external_id)
			);
			CREATE TABLE oauth_tokens (
				provider TEXT NOT NULL,
				account_email TEXT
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

	it('keeps events selected by any connected account with access and hides them after the final uncheck', () => {
		db.exec(`
			INSERT INTO calendars VALUES (1, 'google', 'shared@example.com', NULL);
			INSERT INTO events VALUES (1, 1, 'shared-event');
			INSERT INTO oauth_tokens VALUES
				('google', 'a@example.com'),
				('google', 'b@example.com');
		`);
		saveGoogleCalendarAccess('a@example.com', ['shared@example.com']);
		saveGoogleCalendarAccess('b@example.com', ['shared@example.com']);
		saveGoogleCalendarSelections('a@example.com', [{ id: 'shared@example.com', selected: false }]);
		saveGoogleCalendarSelections('b@example.com', [{ id: 'shared@example.com', selected: true }]);

		pruneUnselectedGoogleCalendarEvents();
		expect(db.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({ count: 1 });

		saveGoogleCalendarSelections('b@example.com', [{ id: 'shared@example.com', selected: false }]);
		pruneUnselectedGoogleCalendarEvents();
		expect(db.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({ count: 0 });
	});

	it('ignores a disconnected account selection when deciding visibility', () => {
		db.exec(`
			INSERT INTO calendars VALUES (1, 'google', 'shared@example.com', NULL);
			INSERT INTO events VALUES (1, 1, 'shared-event');
			INSERT INTO oauth_tokens VALUES ('google', 'b@example.com');
		`);
		saveGoogleCalendarAccess('a@example.com', ['shared@example.com']);
		saveGoogleCalendarAccess('b@example.com', ['shared@example.com']);
		saveGoogleCalendarSelections('a@example.com', [{ id: 'shared@example.com', selected: true }]);

		pruneUnselectedGoogleCalendarEvents();

		expect(db.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({ count: 0 });
	});
});
