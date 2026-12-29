import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const mocks = vi.hoisted(() => ({
	getDb: vi.fn(),
	listCalendars: vi.fn(),
	listEvents: vi.fn(),
	isGoogleConfigured: vi.fn(),
	loadConfig: vi.fn(),
	logEvent: vi.fn(),
	GoogleRequestError: class GoogleRequestError extends Error {
		readonly status = 0;
		readonly code = undefined;
	}
}));

vi.mock('./db/index', () => ({
	getDb: mocks.getDb,
	dbExists: () => true
}));
vi.mock('./crypto', () => ({
	encryptString: (value: string) => Buffer.from(value),
	decryptString: (value: Buffer) => value.toString(),
	encrypt: (value: Buffer) => value,
	decrypt: (value: Buffer) => value
}));
vi.mock('./google', () => ({
	GOOGLE_PROVIDER: 'google',
	GoogleRequestError: mocks.GoogleRequestError,
	isGoogleConfigured: mocks.isGoogleConfigured,
	isGoogleAuthorizationError: () => false,
	listCalendars: mocks.listCalendars,
	listEvents: mocks.listEvents,
	refreshAccessToken: vi.fn()
}));
vi.mock('./config', () => ({ loadConfig: mocks.loadConfig }));
vi.mock('./ical', () => ({ fetchIcsEvents: vi.fn() }));
vi.mock('./debugLog', () => ({ logEvent: mocks.logEvent }));

import { migrations } from './db/migrations';
import {
	deleteOAuthToken,
	getSyncedEventsLean,
	pruneUnselectedGoogleCalendarEvents,
	saveGoogleCalendarSelections,
	saveOAuthToken,
	setEventOverride,
	setEventProfileSelection
} from './db/repo';
import { syncGoogle } from './sync';

const accountACalendars = [
	{ id: 'a@example.com', summary: 'A primary', primary: true, accessRole: 'owner' as const },
	{ id: 'b@example.com', summary: 'B primary shared with A', accessRole: 'writer' as const }
];
const accountBCalendars = [
	{ id: 'b@example.com', summary: 'B primary', primary: true, accessRole: 'owner' as const }
];

let db: Database.Database;

function connectAccount(profileId: number, accountEmail: string, accessToken: string) {
	saveOAuthToken({
		provider: 'google',
		profileId,
		accountEmail,
		refreshToken: `${accessToken}-refresh`,
		accessToken,
		accessExpiresAt: 4_000_000_000
	});
}

function eventRows() {
	return getSyncedEventsLean(
		Math.floor(Date.now() / 1000) - 86_400,
		Math.floor(Date.now() / 1000) + 10 * 86_400
	);
}

describe('Google calendar account visibility and attribution', () => {
	beforeEach(() => {
		db = new Database(':memory:');
		db.pragma('foreign_keys = ON');
		for (const migration of migrations) db.exec(migration.sql);
		mocks.getDb.mockReturnValue(db);
		mocks.isGoogleConfigured.mockReturnValue(true);
		mocks.loadConfig.mockResolvedValue({
			profiles: [
				{ id: 1, name: 'A', emails: [] },
				{ id: 2, name: 'B', emails: [] }
			],
			family: {}
		});
		mocks.listCalendars.mockImplementation(async (accessToken: string) =>
			accessToken === 'token-a' ? accountACalendars : accountBCalendars
		);
		mocks.listEvents.mockImplementation(async (_token: string, calendarId: string) => {
			if (calendarId !== 'b@example.com') return [];
			const startTs = Math.floor(Date.now() / 1000) + 3_600;
			return [
				{
					externalId: 'b-event',
					startTs,
					endTs: startTs + 3_600,
					allDay: false,
					title: 'B event',
					attendees: []
				}
			];
		});
	});

	afterEach(() => db.close());

	it('backfills account access from existing per-account visibility preferences', () => {
		const legacyDb = new Database(':memory:');
		try {
			legacyDb.pragma('foreign_keys = ON');
			for (const migration of migrations.slice(0, -1)) legacyDb.exec(migration.sql);
			legacyDb
				.prepare(
					`INSERT INTO google_calendar_selections
						(account_email, calendar_external_id, selected, updated_at)
					 VALUES ('a@example.com', 'b@example.com', 1, 1)`
				)
				.run();

			legacyDb.exec(migrations.at(-1)!.sql);

			expect(
				legacyDb
					.prepare('SELECT account_email, calendar_external_id FROM google_calendar_access')
					.get()
			).toEqual({ account_email: 'a@example.com', calendar_external_id: 'b@example.com' });
		} finally {
			legacyDb.close();
		}
	});

	it.each([
		['A syncs before B', [1, 2]],
		['B syncs before A', [2, 1]]
	])('keeps B events visible when accounts sync in order: %s', async (_label, order) => {
		for (const profileId of order) {
			if (profileId === 1) connectAccount(1, 'a@example.com', 'token-a');
			else connectAccount(2, 'b@example.com', 'token-b');
		}
		saveGoogleCalendarSelections('a@example.com', [
			{ id: 'a@example.com', selected: false },
			{ id: 'b@example.com', selected: false }
		]);
		saveGoogleCalendarSelections('b@example.com', [{ id: 'b@example.com', selected: true }]);

		await syncGoogle();

		expect(eventRows()).toHaveLength(1);
		expect(eventRows()[0]).toMatchObject({ title: 'B event', profileIds: [2] });

		const calendarId = (
			db.prepare('SELECT calendar_id FROM events WHERE external_id = ?').get('b-event') as {
				calendar_id: number;
			}
		).calendar_id;
		setEventProfileSelection(calendarId, 'b-event', [1]);
		setEventOverride(calendarId, 'b-event', {
			startTs: eventRows()[0].startTs + 60,
			endTs: eventRows()[0].endTs + 60,
			allDay: false,
			location: 'Locally overridden',
			profileIds: [1]
		});

		saveGoogleCalendarSelections('a@example.com', [
			{ id: 'a@example.com', selected: false },
			{ id: 'b@example.com', selected: false }
		]);
		pruneUnselectedGoogleCalendarEvents();
		expect(eventRows()).toHaveLength(1);

		mocks.listCalendars.mockRejectedValueOnce(new Error('temporary Google failure'));
		await syncGoogle();
		expect(eventRows()).toHaveLength(1);

		saveGoogleCalendarSelections('b@example.com', [{ id: 'b@example.com', selected: false }]);
		pruneUnselectedGoogleCalendarEvents();
		expect(eventRows()).toHaveLength(0);
		expect(db.prepare('SELECT profile_ids_json FROM event_profile_selections').get()).toEqual({
			profile_ids_json: '[1]'
		});
		expect(db.prepare('SELECT location FROM event_overrides').get()).toEqual({
			location: 'Locally overridden'
		});
	});

	it('corrects A-first cached attribution to B before and after A disconnects', async () => {
		connectAccount(1, 'a@example.com', 'token-a');
		saveGoogleCalendarSelections('a@example.com', [
			{ id: 'a@example.com', selected: false },
			{ id: 'b@example.com', selected: true }
		]);
		await syncGoogle();
		expect(eventRows()[0].profileIds).toEqual([1]);
		const calendarIdBeforeBConnect = (
			db.prepare('SELECT calendar_id FROM events WHERE external_id = ?').get('b-event') as {
				calendar_id: number;
			}
		).calendar_id;

		connectAccount(2, 'b@example.com', 'token-b');
		await syncGoogle();
		expect(eventRows()).toHaveLength(1);
		expect(eventRows()[0].profileIds).toEqual([2]);
		expect(
			(
				db.prepare('SELECT calendar_id FROM events WHERE external_id = ?').get('b-event') as {
					calendar_id: number;
				}
			).calendar_id
		).toBe(calendarIdBeforeBConnect);
		expect(db.prepare('SELECT COUNT(*) AS count FROM oauth_tokens').get()).toEqual({ count: 2 });

		deleteOAuthToken('google', 1);
		pruneUnselectedGoogleCalendarEvents();
		await syncGoogle();

		expect(eventRows()).toHaveLength(1);
		expect(eventRows()[0].profileIds).toEqual([2]);
		expect(db.prepare('SELECT COUNT(*) AS count FROM oauth_tokens').get()).toEqual({ count: 1 });
	});
});
