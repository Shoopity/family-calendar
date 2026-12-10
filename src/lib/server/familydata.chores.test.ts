import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
	rmSync(dataDir, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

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
			dueTime: '18:30'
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
});
