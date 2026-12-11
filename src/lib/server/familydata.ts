/**
 * Persistence for user-editable family content that isn't sensitive enough for
 * SQLite: meal plan + custom lists. Stored as data/family-data.json (atomic).
 * Empty file → null, so the store keeps its demo data until the family edits.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { DATA_DIR } from './paths';
import { atomicWriteFile } from './atomicWrite';
import { loadConfig } from './config';
import { choreDeadline, chorePeriodStart, sameLocalDay } from './choreSchedule';
import { RECIPE_CATALOG, RECIPE_CATEGORIES } from '$lib/recipeCatalog';

const MealSchema = z.object({
	id: z.number().int(),
	date: z.string(),
	mealType: z.enum(['breakfast', 'lunch', 'dinner', 'snack']),
	name: z.string().max(120),
	emoji: z.string().max(8),
	recipeId: z.number().int().optional()
});

const ListItemSchema = z.object({
	id: z.number().int(),
	text: z.string().max(200),
	completed: z.boolean(),
	completedBy: z.number().int().optional()
});

const ListSchema = z.object({
	id: z.number().int(),
	name: z.string().max(60),
	kind: z.enum(['grocery', 'todo', 'packing', 'custom']),
	icon: z.string().max(8),
	items: z.array(ListItemSchema).max(500)
});

const LocalEventSchema = z.object({
	id: z.number().int(),
	title: z.string().max(120),
	startTs: z.number().int(), // unix seconds
	endTs: z.number().int(),
	allDay: z.boolean(),
	location: z.string().max(120).optional(),
	profileIds: z.array(z.number().int()).max(12),
	// Which local calendar this is filed under — id 1 (the default "Family"
	// shared calendar) unless the family created more. Independent of
	// profileIds: calendarId is "where it's filed", profileIds is "who it's
	// for" — a shared calendar can still hold an event tagged to one person.
	calendarId: z.number().int().default(1)
});

const LocalCalendarSchema = z.object({
	id: z.number().int(),
	name: z.string().max(60),
	// undefined = shared/household calendar; set = "belongs to" one profile
	// (used to default quick-add placement, not to restrict who can see it).
	profileId: z.number().int().optional()
});

const TaskSchema = z.object({
	id: z.number().int(),
	text: z.string().max(200),
	done: z.boolean(),
	profileId: z.number().int().optional(),
	dueDate: z.string().optional() // YYYY-MM-DD
});

const RecipeSchema = z.object({
	id: z.number().int(),
	name: z.string().max(120),
	emoji: z.string().max(8).default('🍽️'),
	ingredients: z.array(z.string().max(300)).max(100),
	steps: z.array(z.string().max(1000)).max(100),
	sourceUrl: z.string().max(500).optional(),
	image: z.string().max(1000).optional(),
	cuisine: z.string().max(40).optional(),
	category: z.string().trim().min(1).max(40).optional(),
	blurb: z.string().max(500).optional()
});
const RecipeCategorySchema = z.string().trim().min(1).max(40);

const StarBalanceSchema = z.object({
	profileId: z.number().int(),
	stars: z.number().int().min(-1_000_000_000)
});

const RewardClaimSchema = z.object({
	id: z.number().int(),
	rewardId: z.number().int(),
	profileId: z.number().int(),
	rewardName: z.string().max(120),
	icon: z.string().max(8),
	starCost: z.number().int().min(0),
	ts: z.number().int()
});

const ChoreSchema = z.object({
	id: z.number().int(),
	name: z.string().max(120),
	icon: z.string().max(8).default('🎯'),
	starReward: z.number().int().min(1).max(100),
	frequency: z.enum(['once', 'daily', 'weekly']).default('daily'),
	dueTime: z.string().optional(),
	dueWeekday: z.number().int().min(0).max(6).optional(),
	dueDate: z.string().optional(),
	periodKey: z.string().optional(),
	assignedTo: z.number().int().optional(), // Profile ID who claimed it
	claimedAt: z.number().int().optional(), // unix seconds
	completed: z.boolean().default(false),
	completedAt: z.number().int().optional(),
	completedBy: z.number().int().optional(), // Profile ID who completed it
	completionRecordId: z.number().int().optional()
});

const ChoreActivitySchema = z.object({
	id: z.number().int(),
	choreId: z.number().int(),
	choreName: z.string().max(120),
	action: z.enum(['unclaim', 'undo_completion']).default('unclaim'),
	previousAssigneeId: z.number().int().optional(),
	completionRecordId: z.number().int().optional(),
	starsReversed: z.number().int().optional(),
	timestamp: z.number().int(),
	authorization: z.literal('parental_pin')
});

const CompletionRecordSchema = z.object({
	id: z.number().int(),
	choreId: z.number().int(),
	choreName: z.string().max(120),
	profileId: z.number().int(),
	claimedAt: z.number().int().optional(),
	completedAt: z.number().int(),
	starsAwarded: z.number().int().min(0).nullable(),
	reversedAt: z.number().int().optional()
});

export const EditableChoreSchema = z
	.object({
		name: z.string().trim().min(1).max(120),
		icon: z.string().max(8).default('🎯'),
		starReward: z.number().int().min(1).max(100),
		frequency: z.enum(['once', 'daily', 'weekly']).default('daily'),
		dueTime: z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)]).optional(),
		dueWeekday: z.number().int().min(0).max(6).optional(),
		dueDate: z
			.union([
				z.literal(''),
				z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.refine((value) => {
						const date = new Date(`${value}T00:00:00.000Z`);
						return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
					}, 'Enter a valid due date.')
			])
			.optional()
	})
	.superRefine((chore, context) => {
		if (chore.frequency === 'weekly' && chore.dueWeekday === undefined) {
			context.addIssue({
				code: 'custom',
				path: ['dueWeekday'],
				message: 'Choose a due weekday for weekly chores.'
			});
		}
		if (chore.frequency === 'once' && chore.dueTime && !chore.dueDate) {
			context.addIssue({
				code: 'custom',
				path: ['dueDate'],
				message: 'A once chore with a due time needs a due date.'
			});
		}
	});

const RewardSchema = z.object({
	id: z.number().int(),
	name: z.string().max(120),
	starCost: z.number().int().min(1).max(1000),
	active: z.boolean().default(true),
	icon: z.string().max(8).default('🎁')
});

export const FamilyDataSchema = z
	.object({
		meals: z.array(MealSchema).max(200),
		lists: z.array(ListSchema).max(50),
		localEvents: z.array(LocalEventSchema).max(500).default([]),
		localCalendars: z.array(LocalCalendarSchema).max(20).default([]),
		tasks: z.array(TaskSchema).max(500).default([]),
		recipes: z.array(RecipeSchema).max(200).default([]),
		stars: z.array(StarBalanceSchema).max(50).default([]),
		rewardClaims: z.array(RewardClaimSchema).max(1000).default([]),
		rewards: z.array(RewardSchema).max(50).default([]),
		chores: z.array(ChoreSchema).max(100).default([]),
		choreActivity: z.array(ChoreActivitySchema).default([]),
		choreCompletions: z.array(CompletionRecordSchema).default([]),
		recipeCategories: z.array(RecipeCategorySchema).max(100).default([]),
		recipeCatalogSeeded: z.boolean().default(false)
	})
	.superRefine((data, context) => {
		const unique = new Set<string>();
		for (const [index, category] of data.recipeCategories.entries()) {
			const key = category.trim().toLocaleLowerCase();
			if (unique.has(key)) {
				context.addIssue({
					code: 'custom',
					path: ['recipeCategories', index],
					message: 'Recipe category names must be unique.'
				});
			}
			unique.add(key);
		}
	});

export type FamilyDataPersist = z.infer<typeof FamilyDataSchema>;
export type EditableChore = z.infer<typeof EditableChoreSchema>;
export type ChoreActivity = z.infer<typeof ChoreActivitySchema>;
export type ChoreCompletion = z.infer<typeof CompletionRecordSchema>;
export type RecipeCategory = z.infer<typeof RecipeCategorySchema>;

const FILE = path.join(DATA_DIR, 'family-data.json');

export async function loadFamilyData(): Promise<FamilyDataPersist | null> {
	try {
		const raw = await fsp.readFile(FILE, 'utf8').catch((cause: NodeJS.ErrnoException) => {
			if (cause.code === 'ENOENT') return null;
			throw cause;
		});
		const data = raw
			? FamilyDataSchema.parse(JSON.parse(raw))
			: { ...emptyData(), recipeCatalogSeeded: false };
		if (data.recipeCatalogSeeded) return data;
		const migrated = seedRecipeCatalog(data);
		await writeFamilyData(migrated);
		return migrated;
	} catch {
		return null;
	}
}

function seedRecipeCatalog(data: FamilyDataPersist): FamilyDataPersist {
	const recipes = data.recipes.map((recipe) =>
		recipe.category?.trim().toLocaleLowerCase() === 'uncategorized'
			? { ...recipe, category: undefined }
			: { ...recipe }
	);
	let nextId = recipes.reduce((max, recipe) => Math.max(max, recipe.id), 0) + 1;
	for (const starter of RECIPE_CATALOG) {
		if (recipes.some((recipe) => recipe.sourceUrl === starter.sourceUrl)) continue;
		recipes.push({
			id: nextId++,
			name: starter.name,
			emoji: starter.emoji,
			cuisine: starter.cuisine,
			category: starter.category,
			sourceUrl: starter.sourceUrl,
			blurb: starter.blurb,
			ingredients: [],
			steps: []
		});
	}
	const categories = [...data.recipeCategories];
	for (const category of [
		...RECIPE_CATEGORIES,
		...recipes.flatMap((recipe) => (recipe.category ? [recipe.category] : []))
	]) {
		if (
			category.toLocaleLowerCase() !== 'uncategorized' &&
			!categories.some(
				(existing) => existing.trim().toLocaleLowerCase() === category.toLocaleLowerCase()
			)
		) {
			categories.push(category);
		}
	}
	const filteredCategories = categories.filter(
		(category) => category.trim().toLocaleLowerCase() !== 'uncategorized'
	);
	return {
		...data,
		recipes,
		recipeCategories: filteredCategories,
		recipeCatalogSeeded: true
	};
}

async function writeFamilyData(data: FamilyDataPersist): Promise<void> {
	await fsp.mkdir(DATA_DIR, { recursive: true });
	await atomicWriteFile(FILE, JSON.stringify(data, null, 2), 'utf8');
}

let familyDataWriteQueue: Promise<void> = Promise.resolve();

function withFamilyDataWriteLock<T>(operation: () => Promise<T>): Promise<T> {
	const result = familyDataWriteQueue.then(operation, operation);
	familyDataWriteQueue = result.then(
		() => undefined,
		() => undefined
	);
	return result;
}

function preserveProtectedChoreState(
	incoming: FamilyDataPersist,
	current: FamilyDataPersist | null,
	options: SaveFamilyDataOptions
): FamilyDataPersist {
	if (!current || options.allowChoreStateReset) return incoming;
	return {
		...incoming,
		chores: current.chores,
		stars: options.preserveStars === false ? incoming.stars : current.stars,
		choreActivity: current.choreActivity,
		choreCompletions: current.choreCompletions,
		recipeCatalogSeeded: current.recipeCatalogSeeded
	};
}

export interface SaveFamilyDataOptions {
	preserveStars?: boolean;
	allowChoreStateReset?: boolean;
}

export async function saveFamilyData(
	data: FamilyDataPersist,
	options: SaveFamilyDataOptions = { preserveStars: true }
): Promise<void> {
	const validated = FamilyDataSchema.parse(data);
	await withFamilyDataWriteLock(async () => {
		const hasDataFile = await fsp
			.access(FILE)
			.then(() => true)
			.catch((cause: NodeJS.ErrnoException) => {
				if (cause.code === 'ENOENT') return false;
				throw cause;
			});
		if (!hasDataFile) {
			await writeFamilyData(
				validated.recipeCatalogSeeded ? validated : seedRecipeCatalog(validated)
			);
			return;
		}
		const protectedData = preserveProtectedChoreState(validated, await loadFamilyData(), options);
		await writeFamilyData(FamilyDataSchema.parse(protectedData));
	});
}

export type LocalEventInput = z.infer<typeof LocalEventSchema>;
export type TaskInput = z.infer<typeof TaskSchema>;
export type MealInput = z.infer<typeof MealSchema>;
export type RecipeInput = z.infer<typeof RecipeSchema>;
export type ListInput = z.infer<typeof ListSchema>;
export type RewardInput = z.infer<typeof RewardSchema>;
export type ChoreInput = z.infer<typeof ChoreSchema>;

export function emptyData(): FamilyDataPersist {
	return {
		meals: [],
		lists: [],
		localEvents: [],
		localCalendars: [],
		tasks: [],
		recipes: [],
		stars: [],
		rewardClaims: [],
		rewards: [],
		chores: [],
		choreActivity: [],
		choreCompletions: [],
		recipeCategories: [],
		recipeCatalogSeeded: true
	};
}

/** Append a local event server-side (used by phone quick-add). Assigns an id. */
export async function appendLocalEvent(e: Omit<LocalEventInput, 'id'>): Promise<LocalEventInput> {
	const data = (await loadFamilyData()) ?? emptyData();
	const id = data.localEvents.reduce((m, x) => Math.max(m, x.id), 0) + 1;
	const event = LocalEventSchema.parse({ ...e, id });
	data.localEvents.push(event);
	await saveFamilyData(data);
	return event;
}

/** Append a task server-side (phone quick-add). */
export async function appendTask(t: Omit<TaskInput, 'id' | 'done'>): Promise<TaskInput> {
	const data = (await loadFamilyData()) ?? emptyData();
	const id = data.tasks.reduce((m, x) => Math.max(m, x.id), 0) + 1;
	const task = TaskSchema.parse({ ...t, id, done: false });
	data.tasks.push(task);
	await saveFamilyData(data);
	return task;
}

/** Append an item to a list by id (phone quick-add). Returns false if no list. */
export async function appendListItem(listId: number, text: string): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const list = data.lists.find((l) => l.id === listId);
	if (!list) return false;
	const id = list.items.reduce((m, x) => Math.max(m, x.id), 0) + 1;
	list.items.push({ id, text, completed: false });
	await saveFamilyData(data);
	return true;
}

/** Replace an existing local event's fields (phone companion edit). Returns
 *  false if no such event. */
export async function updateLocalEvent(
	id: number,
	e: Omit<LocalEventInput, 'id'>
): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const i = data.localEvents.findIndex((x) => x.id === id);
	if (i < 0) return false;
	data.localEvents[i] = LocalEventSchema.parse({ ...e, id });
	await saveFamilyData(data);
	return true;
}

/** Remove a local event by id (phone companion). Returns false if no such
 *  event. */
export async function removeLocalEvent(id: number): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const i = data.localEvents.findIndex((x) => x.id === id);
	if (i < 0) return false;
	data.localEvents.splice(i, 1);
	await saveFamilyData(data);
	return true;
}

/** Create a new list (phone companion). Assigns an id. */
export async function addList(
	name: string,
	kind: ListInput['kind'],
	icon: string
): Promise<ListInput> {
	const data = (await loadFamilyData()) ?? emptyData();
	const id = data.lists.reduce((m, x) => Math.max(m, x.id), 0) + 1;
	const list = ListSchema.parse({ id, name, kind, icon, items: [] });
	data.lists.push(list);
	await saveFamilyData(data);
	return list;
}

/** Remove a task by id (phone companion). Returns false if no such task. */
export async function removeTask(id: number): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const i = data.tasks.findIndex((t) => t.id === id);
	if (i < 0) return false;
	data.tasks.splice(i, 1);
	await saveFamilyData(data);
	return true;
}

/** Add stars to a profile's balance (e.g. a completed routine). Creates the
 *  balance row if this is their first. Returns the new total. */
export async function awardStars(profileId: number, amount: number): Promise<number> {
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		let balance = data.stars.find((s) => s.profileId === profileId);
		if (!balance) {
			balance = { profileId, stars: 0 };
			data.stars.push(balance);
		}
		balance.stars += amount;
		await writeFamilyData(data);
		return balance.stars;
	});
}

/** Create or edit a reward on the ladder (phone companion / desktop). */
export async function saveReward(
	r: Omit<RewardInput, 'id'> & { id?: number }
): Promise<RewardInput> {
	const data = (await loadFamilyData()) ?? emptyData();
	if (r.id !== undefined) {
		const i = data.rewards.findIndex((x) => x.id === r.id);
		if (i < 0) throw new Error('reward not found');
		data.rewards[i] = RewardSchema.parse({ ...r, id: r.id });
		await saveFamilyData(data);
		return data.rewards[i];
	}
	const id = data.rewards.reduce((m, x) => Math.max(m, x.id), 0) + 1;
	const reward = RewardSchema.parse({ ...r, id });
	data.rewards.push(reward);
	await saveFamilyData(data);
	return reward;
}

/** Remove a reward from the ladder. Returns false if no such reward. */
export async function removeReward(id: number): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const i = data.rewards.findIndex((r) => r.id === id);
	if (i < 0) return false;
	data.rewards.splice(i, 1);
	await saveFamilyData(data);
	return true;
}

/** Redeem a reward: deduct stars and record the claim (phone companion —
 *  mirrors family.svelte.ts's claimReward for the desktop). Returns false if
 *  the reward doesn't exist or the balance can't cover it. */
export async function claimReward(rewardId: number, profileId: number): Promise<boolean> {
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		const reward = data.rewards.find((r) => r.id === rewardId);
		if (!reward) return false;
		const balance = data.stars.find((s) => s.profileId === profileId);
		if (!balance || balance.stars < reward.starCost) return false;
		balance.stars -= reward.starCost;
		const id = data.rewardClaims.reduce((m, x) => Math.max(m, x.id), 0) + 1;
		data.rewardClaims.push({
			id,
			rewardId,
			profileId,
			rewardName: reward.name,
			icon: reward.icon,
			starCost: reward.starCost,
			ts: Date.now()
		});
		await writeFamilyData(data);
		return true;
	});
}

/** Toggle a task's done state (phone companion). Returns false if no task. */
export async function toggleTaskDone(taskId: number): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const task = data.tasks.find((t) => t.id === taskId);
	if (!task) return false;
	task.done = !task.done;
	await saveFamilyData(data);
	return true;
}

/** Toggle a list item's completed state (phone companion). Returns false if
 *  no such list/item. */
export async function toggleListItemDone(listId: number, itemId: number): Promise<boolean> {
	const data = (await loadFamilyData()) ?? emptyData();
	const item = data.lists.find((l) => l.id === listId)?.items.find((i) => i.id === itemId);
	if (!item) return false;
	item.completed = !item.completed;
	await saveFamilyData(data);
	return true;
}

/** Set (or clear, if name is blank) the meal planned for a date + meal type
 *  (phone companion) — mirrors the client store's setMeal. */
export async function setMeal(
	date: string,
	mealType: MealInput['mealType'],
	name: string,
	emoji: string,
	recipeId?: number | null
): Promise<void> {
	const data = (await loadFamilyData()) ?? emptyData();
	if (recipeId != null && !data.recipes.some((recipe) => recipe.id === recipeId)) {
		throw new Error('Recipe not found.');
	}
	const existing = data.meals.find((m) => m.date === date && m.mealType === mealType);
	if (!name.trim()) {
		if (existing) data.meals.splice(data.meals.indexOf(existing), 1);
	} else if (existing) {
		existing.name = name.trim();
		existing.emoji = emoji;
		if (recipeId !== undefined) existing.recipeId = recipeId ?? undefined;
	} else {
		const id = data.meals.reduce((m, x) => Math.max(m, x.id), 0) + 1;
		data.meals.push(
			MealSchema.parse({
				id,
				date,
				mealType,
				name: name.trim(),
				emoji,
				recipeId: recipeId ?? undefined
			})
		);
	}
	await saveFamilyData(data);
}

/** Append a recipe (phone companion). Assigns an id. */
export async function appendRecipe(r: Omit<RecipeInput, 'id'>): Promise<RecipeInput> {
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		assertRecipeCategoryExists(data, r.category);
		const existing = r.sourceUrl
			? data.recipes.find((recipe) => recipe.sourceUrl === r.sourceUrl)
			: undefined;
		if (existing) return existing;
		const id = data.recipes.reduce((m, x) => Math.max(m, x.id), 0) + 1;
		const recipe = RecipeSchema.parse({ ...r, id });
		data.recipes.push(recipe);
		await writeFamilyData(data);
		return recipe;
	});
}

export async function updateRecipe(
	id: number,
	fields: Omit<RecipeInput, 'id'>
): Promise<RecipeInput | null> {
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		const index = data.recipes.findIndex((recipe) => recipe.id === id);
		if (index < 0) return null;
		assertRecipeCategoryExists(data, fields.category);
		data.recipes[index] = RecipeSchema.parse({ ...fields, id });
		await writeFamilyData(data);
		return data.recipes[index];
	});
}

/** Remove a recipe by id (phone companion). Returns false if no such recipe. */
export async function removeRecipe(id: number): Promise<boolean> {
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		const i = data.recipes.findIndex((r) => r.id === id);
		if (i < 0) return false;
		data.recipes.splice(i, 1);
		for (const meal of data.meals) {
			if (meal.recipeId === id) meal.recipeId = undefined;
		}
		await writeFamilyData(data);
		return true;
	});
}

export class RecipeCategoryError extends Error {}

function assertRecipeCategoryExists(data: FamilyDataPersist, category?: string): void {
	if (
		category &&
		!data.recipeCategories.some(
			(existing) => existing.toLocaleLowerCase() === category.trim().toLocaleLowerCase()
		)
	) {
		throw new RecipeCategoryError('Recipe category not found.');
	}
}

function normalizeCategoryName(name: string): string {
	const category = RecipeCategorySchema.parse(name);
	if (category.toLocaleLowerCase() === 'uncategorized') {
		throw new RecipeCategoryError('Uncategorized is reserved.');
	}
	return category;
}

export async function createRecipeCategory(name: string): Promise<string> {
	const category = normalizeCategoryName(name);
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		if (
			data.recipeCategories.some(
				(item) => item.toLocaleLowerCase() === category.toLocaleLowerCase()
			)
		) {
			throw new RecipeCategoryError('A category with that name already exists.');
		}
		data.recipeCategories.push(category);
		await writeFamilyData(data);
		return category;
	});
}

export async function renameRecipeCategory(previousName: string, nextName: string): Promise<void> {
	const next = normalizeCategoryName(nextName);
	await withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		const index = data.recipeCategories.findIndex(
			(category) => category.toLocaleLowerCase() === previousName.trim().toLocaleLowerCase()
		);
		if (index < 0) throw new RecipeCategoryError('Recipe category not found.');
		if (
			data.recipeCategories.some(
				(category, categoryIndex) =>
					categoryIndex !== index && category.toLocaleLowerCase() === next.toLocaleLowerCase()
			)
		) {
			throw new RecipeCategoryError('A category with that name already exists.');
		}
		const original = data.recipeCategories[index];
		data.recipeCategories[index] = next;
		for (const recipe of data.recipes) {
			if (recipe.category?.toLocaleLowerCase() === original.toLocaleLowerCase()) {
				recipe.category = next;
			}
		}
		await writeFamilyData(data);
	});
}

export async function deleteRecipeCategory(name: string): Promise<void> {
	await withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		const category = data.recipeCategories.find(
			(item) => item.toLocaleLowerCase() === name.trim().toLocaleLowerCase()
		);
		if (!category) throw new RecipeCategoryError('Recipe category not found.');
		data.recipeCategories = data.recipeCategories.filter((item) => item !== category);
		for (const recipe of data.recipes) {
			if (recipe.category?.toLocaleLowerCase() === category.toLocaleLowerCase()) {
				recipe.category = undefined;
			}
		}
		await writeFamilyData(data);
	});
}

// --- Chores ---

export interface ChoreBoardItem extends ChoreInput {
	deadlineAt?: number;
	overdue: boolean;
	starsOnCompletion: number;
	completionStarsAwarded?: number | null;
}

function resetChoreOccurrence(chore: ChoreInput, periodKey: string): void {
	chore.assignedTo = undefined;
	chore.claimedAt = undefined;
	chore.completed = false;
	chore.completedAt = undefined;
	chore.completedBy = undefined;
	chore.completionRecordId = undefined;
	chore.periodKey = periodKey;
}

function normalizeOccurrences(data: FamilyDataPersist, nowMs: number, timeZone: string): boolean {
	let changed = false;
	for (const chore of data.chores) {
		if (chore.frequency === 'once') continue;
		const period = chorePeriodStart(chore.frequency, chore.dueWeekday, nowMs, timeZone);
		if (!chore.periodKey) {
			const previousTimestamp = chore.completedAt ?? chore.claimedAt;
			const previousPeriod =
				previousTimestamp === undefined
					? period.key
					: chorePeriodStart(chore.frequency, chore.dueWeekday, previousTimestamp * 1000, timeZone)
							.key;
			if (previousPeriod !== period.key) resetChoreOccurrence(chore, period.key);
			else chore.periodKey = period.key;
			changed = true;
		} else if (chore.periodKey !== period.key) {
			resetChoreOccurrence(chore, period.key);
			changed = true;
		}
	}
	return changed;
}

function boardItem(chore: ChoreInput, nowMs: number, timeZone: string): ChoreBoardItem {
	const deadlineAt = choreDeadline(chore, nowMs, timeZone);
	const overdue = deadlineAt !== undefined && Math.floor(nowMs / 1000) > deadlineAt;
	return {
		...chore,
		deadlineAt,
		overdue,
		starsOnCompletion: overdue ? Math.ceil(chore.starReward / 2) : chore.starReward
	};
}

/** Create or update a chore. */
export async function upsertChore(c: ChoreInput): Promise<ChoreInput> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const nowMs = Date.now();
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, nowMs, config.family.timezone);
		if (c.id && c.id > 0) {
			const i = data.chores.findIndex((x) => x.id === c.id);
			if (i >= 0) {
				data.chores[i] = ChoreSchema.parse({
					...c,
					assignedTo: data.chores[i].assignedTo,
					claimedAt: data.chores[i].claimedAt,
					completed: data.chores[i].completed,
					completedAt: data.chores[i].completedAt,
					completedBy: data.chores[i].completedBy,
					completionRecordId: data.chores[i].completionRecordId,
					periodKey: data.chores[i].periodKey
				});
				await writeFamilyData(data);
				return data.chores[i];
			}
		}
		const id = data.chores.reduce((m, x) => Math.max(m, x.id), 0) + 1;
		const periodKey =
			c.frequency === 'once'
				? undefined
				: chorePeriodStart(c.frequency, c.dueWeekday, nowMs, config.family.timezone).key;
		const chore = ChoreSchema.parse({ ...c, id, periodKey });
		data.chores.push(chore);
		await writeFamilyData(data);
		return chore;
	});
}

export class ChoreActionError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 | 409
	) {
		super(message);
	}
}

/** Normalize missed rollovers before returning the chores currently on the board. */
export async function getAllChores(): Promise<ChoreBoardItem[]> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const nowMs = Date.now();
		const data = (await loadFamilyData()) ?? emptyData();
		if (normalizeOccurrences(data, nowMs, config.family.timezone)) await writeFamilyData(data);
		return data.chores
			.filter(
				(chore) =>
					chore.frequency !== 'once' ||
					!chore.completedAt ||
					sameLocalDay(chore.completedAt, nowMs, config.family.timezone)
			)
			.map((chore) => ({
				...boardItem(chore, nowMs, config.family.timezone),
				completionStarsAwarded:
					chore.completionRecordId === undefined
						? undefined
						: data.choreCompletions.find((record) => record.id === chore.completionRecordId)
								?.starsAwarded
			}));
	});
}

/** Get a chore by id. */
export async function getChoreById(id: number): Promise<ChoreInput | null> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, Date.now(), config.family.timezone);
		const chore = data.chores.find((candidate) => candidate.id === id);
		if (chore) await writeFamilyData(data);
		return chore ?? null;
	});
}

/** Claim a chore for a profile. */
export async function claimChore(choreId: number, profileId: number): Promise<ChoreInput | null> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		if (!config.profiles.some((profile) => profile.id === profileId)) {
			throw new ChoreActionError('Choose a valid family member.', 400);
		}
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, Date.now(), config.family.timezone);
		const chore = data.chores.find((c) => c.id === choreId);
		if (!chore) return null;
		if (chore.assignedTo !== undefined || chore.completed) {
			throw new ChoreActionError('This chore has already been claimed or completed.', 409);
		}
		chore.assignedTo = profileId;
		chore.claimedAt = Math.floor(Date.now() / 1000);
		await writeFamilyData(data);
		return chore;
	});
}

/** Unclaim a chore. */
export async function unclaimChore(choreId: number): Promise<ChoreInput | null> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const nowMs = Date.now();
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, nowMs, config.family.timezone);
		const chore = data.chores.find((c) => c.id === choreId);
		if (!chore) return null;
		if (chore.assignedTo === undefined || chore.completed) {
			throw new ChoreActionError('Only a claimed, unfinished chore can be unclaimed.', 409);
		}
		const previousAssigneeId = chore.assignedTo;
		const activityId = data.choreActivity.reduce((max, entry) => Math.max(max, entry.id), 0) + 1;
		data.choreActivity.push({
			id: activityId,
			choreId,
			choreName: chore.name,
			action: 'unclaim',
			previousAssigneeId,
			timestamp: Math.floor(nowMs / 1000),
			authorization: 'parental_pin'
		});
		chore.assignedTo = undefined;
		chore.claimedAt = undefined;
		await writeFamilyData(data);
		return chore;
	});
}

/** Complete a claimed chore and credit its assignee exactly once. */
export async function completeChore(
	choreId: number
): Promise<{ chore: ChoreInput; starsAwarded: number } | null> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const nowMs = Date.now();
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, nowMs, config.family.timezone);
		const chore = data.chores.find((c) => c.id === choreId);
		if (!chore) return null;
		if (chore.assignedTo === undefined) {
			throw new ChoreActionError('Claim this chore before completing it.', 409);
		}
		if (chore.completed) {
			throw new ChoreActionError('This chore is already completed.', 409);
		}
		chore.completed = true;
		chore.completedAt = Math.floor(nowMs / 1000);
		chore.completedBy = chore.assignedTo;
		const deadlineAt = choreDeadline(chore, nowMs, config.family.timezone);
		const starsAwarded =
			deadlineAt === undefined || chore.completedAt <= deadlineAt
				? chore.starReward
				: Math.ceil(chore.starReward / 2);
		let balance = data.stars.find((star) => star.profileId === chore.assignedTo);
		if (!balance) {
			balance = { profileId: chore.assignedTo, stars: 0 };
			data.stars.push(balance);
		}
		balance.stars += starsAwarded;
		const completionRecordId =
			data.choreCompletions.reduce((max, record) => Math.max(max, record.id), 0) + 1;
		data.choreCompletions.push({
			id: completionRecordId,
			choreId,
			choreName: chore.name,
			profileId: chore.assignedTo,
			claimedAt: chore.claimedAt,
			completedAt: chore.completedAt,
			starsAwarded
		});
		chore.completionRecordId = completionRecordId;
		await writeFamilyData(data);
		return { chore, starsAwarded };
	});
}

/** Update only editable fields, preserving assignment and completion state. */
export async function updateChore(
	choreId: number,
	fields: EditableChore
): Promise<ChoreInput | null> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const nowMs = Date.now();
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, nowMs, config.family.timezone);
		const chore = data.chores.find((c) => c.id === choreId);
		if (!chore) return null;
		const updated = EditableChoreSchema.parse(fields);
		Object.assign(chore, {
			...updated,
			dueTime: updated.dueTime || undefined,
			dueDate: updated.dueDate || undefined,
			dueWeekday: updated.frequency === 'weekly' ? updated.dueWeekday : undefined,
			periodKey:
				updated.frequency === 'once'
					? undefined
					: chorePeriodStart(
							updated.frequency,
							updated.frequency === 'weekly' ? updated.dueWeekday : undefined,
							nowMs,
							config.family.timezone
						).key
		});
		await writeFamilyData(data);
		return chore;
	});
}

export async function undoChoreCompletion(
	choreId: number
): Promise<{ chore: ChoreInput; starsReversed: number } | null> {
	return withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const nowMs = Date.now();
		const data = (await loadFamilyData()) ?? emptyData();
		normalizeOccurrences(data, nowMs, config.family.timezone);
		const chore = data.chores.find((candidate) => candidate.id === choreId);
		if (!chore) return null;
		if (!chore.completed) throw new ChoreActionError('This chore is not completed.', 409);
		if (
			chore.frequency === 'once' &&
			chore.completedAt &&
			!sameLocalDay(chore.completedAt, nowMs, config.family.timezone)
		) {
			throw new ChoreActionError('This completion is no longer visible and cannot be undone.', 409);
		}
		if (!chore.completionRecordId) {
			throw new ChoreActionError(
				'This older completion has no saved award amount, so it cannot be safely undone.',
				409
			);
		}
		const completion = data.choreCompletions.find(
			(record) => record.id === chore.completionRecordId && record.choreId === choreId
		);
		if (!completion) {
			throw new ChoreActionError(
				'This older completion has no saved award amount, so it cannot be safely undone.',
				409
			);
		}
		if (completion.starsAwarded === null) {
			throw new ChoreActionError(
				'The original award is unknown, so this completion cannot be safely undone.',
				409
			);
		}
		if (completion.reversedAt !== undefined) {
			throw new ChoreActionError('This completion award was already reversed.', 409);
		}
		let balance = data.stars.find((star) => star.profileId === completion.profileId);
		if (!balance) {
			balance = { profileId: completion.profileId, stars: 0 };
			data.stars.push(balance);
		}

		balance.stars -= completion.starsAwarded;
		completion.reversedAt = Math.floor(nowMs / 1000);
		chore.completed = false;
		chore.completedAt = undefined;
		chore.completedBy = undefined;
		chore.completionRecordId = undefined;
		chore.assignedTo = completion.profileId;
		chore.claimedAt = completion.claimedAt;
		const activityId = data.choreActivity.reduce((max, entry) => Math.max(max, entry.id), 0) + 1;
		data.choreActivity.push({
			id: activityId,
			choreId,
			choreName: completion.choreName,
			action: 'undo_completion',
			completionRecordId: completion.id,
			starsReversed: completion.starsAwarded,
			timestamp: completion.reversedAt,
			authorization: 'parental_pin'
		});
		await writeFamilyData(data);
		return { chore, starsReversed: completion.starsAwarded };
	});
}

/** Delete a chore. */
export async function deleteChore(choreId: number): Promise<boolean> {
	return withFamilyDataWriteLock(async () => {
		const data = (await loadFamilyData()) ?? emptyData();
		const i = data.chores.findIndex((c) => c.id === choreId);
		if (i < 0) return false;
		data.chores.splice(i, 1);
		await writeFamilyData(data);
		return true;
	});
}

// --- Chore History/Completion Tracking ---

export async function getChoreHistory(
	choreId: number,
	days: number = 30
): Promise<ChoreCompletion[]> {
	const data = (await loadFamilyData()) ?? emptyData();
	const now = Math.floor(Date.now() / 1000);
	const cutoff = now - days * 86_400;
	return data.choreCompletions.filter(
		(completion) => completion.choreId === choreId && completion.completedAt >= cutoff
	);
}

export interface ChoreStats {
	totalClaimed: number;
	totalCompleted: number;
	completionRate: number;
	totalStarsEarned: number;
}

/** Pure: stats for one profile from an already-loaded data set. */
export function choreStatsFor(chores: ChoreInput[], profileId: number): ChoreStats {
	let totalClaimed = 0;
	let totalCompleted = 0;
	let totalStarsEarned = 0;
	for (const c of chores) {
		if (c.assignedTo !== profileId) continue;
		totalClaimed++;
		if (c.completed) {
			totalCompleted++;
			totalStarsEarned += c.starReward;
		}
	}
	return {
		totalClaimed,
		totalCompleted,
		completionRate: totalClaimed > 0 ? (totalCompleted / totalClaimed) * 100 : 0,
		totalStarsEarned
	};
}

export async function getProfileChoreStats(profileId: number): Promise<ChoreStats> {
	const data = (await loadFamilyData()) ?? emptyData();
	return choreStatsFor(data.chores, profileId);
}

/**
 * Stats for every profile. Reads the data file ONCE — the previous version
 * awaited getProfileChoreStats() per profile, so a four-person family meant
 * four full reads and four JSON.parse passes over the same file for a single
 * request.
 */
export async function getAllChoreStats(): Promise<Record<number, ChoreStats>> {
	const [cfg, data] = await Promise.all([loadConfig(), loadFamilyData()]);
	const chores = (data ?? emptyData()).chores;
	const stats: Record<number, ChoreStats> = {};
	for (const profile of cfg.profiles) {
		stats[profile.id] = choreStatsFor(chores, profile.id);
	}
	return stats;
}

export async function getChoreLifetimeHistory() {
	const [config, data] = await Promise.all([loadConfig(), loadFamilyData()]);
	const records = (data ?? emptyData()).choreCompletions
		.slice()
		.sort((a, b) => b.completedAt - a.completedAt);
	const totals: Record<number, { completed: number; starsEarned: number }> = {};
	for (const profile of config.profiles) {
		totals[profile.id] = { completed: 0, starsEarned: 0 };
	}
	const household = { completed: 0, starsEarned: 0 };
	for (const record of records) {
		const netStars =
			record.starsAwarded === null || record.reversedAt !== undefined ? 0 : record.starsAwarded;
		const profileTotal = totals[record.profileId] ?? { completed: 0, starsEarned: 0 };
		profileTotal.completed += record.reversedAt === undefined ? 1 : 0;
		profileTotal.starsEarned += netStars;
		totals[record.profileId] = profileTotal;
		household.completed += record.reversedAt === undefined ? 1 : 0;
		household.starsEarned += netStars;
	}
	return {
		records,
		totals: { household, profiles: totals }
	};
}

export async function resetCompletedChores(_frequency: 'daily' | 'weekly'): Promise<void> {
	await withFamilyDataWriteLock(async () => {
		const config = await loadConfig();
		const data = (await loadFamilyData()) ?? emptyData();
		if (normalizeOccurrences(data, Date.now(), config.family.timezone)) await writeFamilyData(data);
	});
}
