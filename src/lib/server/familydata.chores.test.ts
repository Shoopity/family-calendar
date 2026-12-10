import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dataDir: string;
let familyData: typeof import('./familydata');

const chore = {
	id: 1,
	name: 'Feed the cat',
	icon: '🐈',
	starReward: 5,
	frequency: 'daily' as const,
	completed: false
};

beforeEach(async () => {
	dataDir = mkdtempSync(path.join(os.tmpdir(), 'family-calendar-chores-'));
	vi.stubEnv('DATA_DIR', dataDir);
	vi.resetModules();
	familyData = await import('./familydata');
	writeFileSync(
		path.join(dataDir, 'config.json'),
		JSON.stringify({
			family: { name: 'Family', timezone: 'UTC', weekStartsOn: 1 },
			profiles: [
				{
					id: 1,
					name: 'Frank',
					age: 40,
					role: 'parent',
					color: 'pink',
					avatarEmoji: 'F'
				},
				{
					id: 2,
					name: 'Sam',
					age: 10,
					role: 'child',
					color: 'sage',
					avatarEmoji: 'S'
				}
			]
		})
	);
	await familyData.saveFamilyData({ ...familyData.emptyData(), chores: [chore] });
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(dataDir, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

function setClock(value: string) {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(value));
}

function setTimezone(timezone: string) {
	const configPath = path.join(dataDir, 'config.json');
	const config = JSON.parse(readFileSync(configPath, 'utf8'));
	config.family.timezone = timezone;
	writeFileSync(configPath, JSON.stringify(config));
}

async function updateChore(
	fields: Partial<{
		name: string;
		starReward: number;
		frequency: 'once' | 'daily' | 'weekly';
		dueTime: string;
		dueWeekday: number;
		dueDate: string;
	}>
) {
	return familyData.updateChore(1, {
		name: fields.name ?? 'Feed the cat',
		icon: '🐈',
		starReward: fields.starReward ?? 5,
		frequency: fields.frequency ?? 'daily',
		dueTime: fields.dueTime ?? '',
		dueWeekday: fields.dueWeekday,
		dueDate: fields.dueDate ?? ''
	});
}

describe('chore actions', () => {
	it('allows only one concurrent claimant and rejects unknown profiles', async () => {
		const attempts = await Promise.allSettled([
			familyData.claimChore(1, 1),
			familyData.claimChore(1, 2)
		]);

		expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
		expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
		const failure = attempts.find((attempt) => attempt.status === 'rejected');
		expect(failure).toMatchObject({
			status: 'rejected',
			reason: expect.objectContaining({ status: 409 })
		});
		const claimed = (await familyData.getAllChores())[0];
		expect([1, 2]).toContain(claimed.assignedTo);
		expect(claimed.completed).toBe(false);
		await expect(familyData.claimChore(1, 999)).rejects.toMatchObject({ status: 400 });
	});

	it('persists parental-PIN authorization and the previous assignee on unclaim', async () => {
		await familyData.claimChore(1, 1);
		await familyData.unclaimChore(1);

		const data = await familyData.loadFamilyData();
		expect(data?.chores[0].assignedTo).toBeUndefined();
		expect(data?.chores[0].claimedAt).toBeUndefined();
		expect(data?.choreActivity).toEqual([
			{
				id: 1,
				choreId: 1,
				choreName: 'Feed the cat',
				action: 'unclaim',
				previousAssigneeId: 1,
				timestamp: expect.any(Number),
				authorization: 'parental_pin'
			}
		]);
	});

	it('edits chore details without clearing the claim', async () => {
		await familyData.claimChore(1, 2);
		const updated = await familyData.updateChore(1, {
			name: 'Feed the cats',
			icon: '🐈',
			starReward: 8,
			frequency: 'weekly',
			dueTime: '18:30',
			dueWeekday: 0
		});

		expect(updated).toMatchObject({
			name: 'Feed the cats',
			starReward: 8,
			frequency: 'weekly',
			dueTime: '18:30',
			assignedTo: 2,
			completed: false
		});
	});

	it('preserves a protected claim through general family-data saves', async () => {
		await familyData.claimChore(1, 2);
		const data = (await familyData.loadFamilyData())!;
		data.chores = [{ ...data.chores[0], assignedTo: undefined, claimedAt: undefined }];
		await familyData.saveFamilyData(data);

		expect((await familyData.getAllChores())[0].assignedTo).toBe(2);
	});

	it('preserves earned chore stars through stale general family-data saves', async () => {
		await familyData.claimChore(1, 2);
		await familyData.completeChore(1);
		const stale = (await familyData.loadFamilyData())!;
		stale.stars = [];
		await familyData.saveFamilyData(stale, { preserveStars: true });

		expect((await familyData.loadFamilyData())?.stars).toEqual([{ profileId: 2, stars: 5 }]);
	});

	it('requires an assigned chore and awards stars only once on concurrent completion', async () => {
		await expect(familyData.completeChore(1)).rejects.toMatchObject({ status: 409 });
		await familyData.claimChore(1, 2);

		const attempts = await Promise.allSettled([
			familyData.completeChore(1),
			familyData.completeChore(1)
		]);
		expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
		expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
		const completed = (await familyData.loadFamilyData())!;
		expect(completed.chores[0]).toMatchObject({
			assignedTo: 2,
			completed: true,
			completedBy: 2
		});
		expect(completed.stars).toEqual([{ profileId: 2, stars: 5 }]);
	});

	it('awards full stars before the deadline and rounded-up half after it', async () => {
		setClock('2026-12-10T10:00:00.000Z');
		await updateChore({ dueTime: '11:00' });
		await familyData.claimChore(1, 2);
		expect((await familyData.completeChore(1))?.starsAwarded).toBe(5);

		vi.setSystemTime(new Date('2026-12-11T10:00:00.000Z'));
		await updateChore({ dueTime: '09:00' });
		await familyData.claimChore(1, 2);
		expect((await familyData.completeChore(1))?.starsAwarded).toBe(3);
		expect((await familyData.loadFamilyData())?.stars).toEqual([{ profileId: 2, stars: 8 }]);
	});

	it('expires an unfinished Daily claim at local midnight and refreshes the open-board data', async () => {
		setTimezone('America/Los_Angeles');
		setClock('2026-12-10T07:59:00.000Z');
		await familyData.claimChore(1, 2);
		expect((await familyData.getAllChores())[0].assignedTo).toBe(2);

		vi.setSystemTime(new Date('2026-12-10T08:00:00.000Z'));
		const refreshed = await familyData.getAllChores();
		expect(refreshed[0].assignedTo).toBeUndefined();
		expect(refreshed[0].completed).toBe(false);
	});

	it('expires Weekly claims at midnight after the selected due weekday', async () => {
		setClock('2026-12-13T23:59:00.000Z');
		await updateChore({ frequency: 'weekly', dueWeekday: 0, dueTime: '23:00' });
		await familyData.claimChore(1, 2);
		expect((await familyData.getAllChores())[0].assignedTo).toBe(2);

		vi.setSystemTime(new Date('2026-12-14T00:00:00.000Z'));
		const refreshed = await familyData.getAllChores();
		expect(refreshed[0].assignedTo).toBeUndefined();
		expect(refreshed[0].completed).toBe(false);
	});

	it('keeps an unfinished Once chore, then hides it the local day after completion', async () => {
		setTimezone('America/Los_Angeles');
		setClock('2026-12-10T07:30:00.000Z');
		await updateChore({ frequency: 'once' });
		await familyData.claimChore(1, 2);
		expect(await familyData.getAllChores()).toHaveLength(1);
		await familyData.completeChore(1);
		expect(await familyData.getAllChores()).toHaveLength(1);

		vi.setSystemTime(new Date('2026-12-10T08:00:00.000Z'));
		expect(await familyData.getAllChores()).toHaveLength(0);
		expect((await familyData.getChoreLifetimeHistory()).records).toHaveLength(1);
	});

	it('requires a date for timed Once chores and a weekday for Weekly chores', async () => {
		const editable = familyData.EditableChoreSchema;
		const base = { name: 'Feed the cat', icon: '🐈', starReward: 5 };
		expect(editable.safeParse({ ...base, frequency: 'once', dueTime: '09:00' }).success).toBe(
			false
		);
		expect(editable.safeParse({ ...base, frequency: 'once' }).success).toBe(true);
		expect(editable.safeParse({ ...base, frequency: 'weekly' }).success).toBe(false);
		expect(editable.safeParse({ ...base, frequency: 'weekly', dueWeekday: 0 }).success).toBe(true);
	});

	it('preserves completion history through reward edits and deletion, and undoes the saved award', async () => {
		setClock('2026-12-10T10:00:00.000Z');
		await updateChore({ dueTime: '11:00' });
		await familyData.claimChore(1, 2);
		const completed = await familyData.completeChore(1);
		expect(completed?.starsAwarded).toBe(5);

		await updateChore({ starReward: 9 });
		const undo = await familyData.undoChoreCompletion(1);
		expect(undo).toMatchObject({ starsReversed: 5, chore: { assignedTo: 2, completed: false } });
		expect((await familyData.loadFamilyData())?.stars).toEqual([{ profileId: 2, stars: 0 }]);
		await familyData.deleteChore(1);

		const history = await familyData.getChoreLifetimeHistory();
		expect(history.records[0]).toMatchObject({
			choreName: 'Feed the cat',
			profileId: 2,
			starsAwarded: 5,
			reversedAt: expect.any(Number)
		});
		expect(history.totals.household).toEqual({ completed: 0, starsEarned: 0 });
	});

	it('refuses to guess an award when undoing a legacy completion without a record', async () => {
		await familyData.claimChore(1, 2);
		await familyData.completeChore(1);
		const storedPath = path.join(dataDir, 'family-data.json');
		const stored = JSON.parse(readFileSync(storedPath, 'utf8'));
		stored.choreCompletions = [];
		delete stored.chores[0].completionRecordId;
		writeFileSync(storedPath, JSON.stringify(stored));

		await expect(familyData.undoChoreCompletion(1)).rejects.toThrow(
			'older completion has no saved award amount'
		);
		expect((await familyData.loadFamilyData())?.stars).toEqual([{ profileId: 2, stars: 5 }]);
	});
});
