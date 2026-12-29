import { beforeEach, describe, expect, it } from 'vitest';
import { family } from './family.svelte';
import { familyEventKey } from '$lib/types';

const syncedEvent = {
	id: 4_118_188,
	sourceCalendarId: 31,
	sourceEventId: 4_118_188,
	sourceProvider: 'google',
	profileIds: [2],
	startTs: 1_800_000_000,
	endTs: 1_800_003_600,
	allDay: false,
	title: 'Synced event'
};

describe('FamilyStore event identity', () => {
	beforeEach(() => {
		family.data.events = [];
		family.localEvents = [];
		family.applyFamilyData({ meals: [], lists: [], localEvents: [] });
	});

	describe('FamilyStore recipe planning', () => {
		const recipe = {
			id: 93,
			name: 'Tomato soup',
			emoji: '🍅',
			ingredients: ['Tomatoes'],
			steps: ['Cook']
		};

		beforeEach(() => {
			family.data.recipes = [recipe];
			family.applyFamilyData({ meals: [], lists: [], localEvents: [] });
		});

		it('links a saved recipe when planning from recipe details', () => {
			family.planRecipe('2026-02-01', 'dinner', recipe);

			expect(family.data.meals).toMatchObject([
				{ date: '2026-02-01', mealType: 'dinner', name: recipe.name, recipeId: recipe.id }
			]);
		});

		it('links recipes from the meal editor and preserves the link when the existing meal is edited', () => {
			family.setMeal('2026-02-01', 'breakfast', recipe.name, recipe.emoji, recipe.id);
			family.setMeal('2026-02-01', 'breakfast', 'Soup for breakfast', recipe.emoji);

			expect(family.data.meals[0]).toMatchObject({
				name: 'Soup for breakfast',
				recipeId: recipe.id
			});

			family.setMeal('2026-02-01', 'breakfast', 'Manual meal', '🥣', null);
			expect(family.data.meals[0].recipeId).toBeUndefined();
		});

		it('renames and deletes categories without losing the recipe or moving it outside Uncategorized', () => {
			family.data.recipeCategories = ['Dinner'];
			family.data.recipes = [{ ...recipe, category: 'Dinner' }];

			expect(family.renameRecipeCategory('Dinner', 'Evening')).toBe(true);
			expect(family.data.recipes[0].category).toBe('Evening');

			family.removeRecipeCategory('Evening');
			expect(family.data.recipeCategories).toEqual([]);
			expect(family.data.recipes[0].category).toBeUndefined();
		});
	});

	it('replaces an identical synced snapshot instead of duplicating high-ID rows', () => {
		family.applySyncedEvents([syncedEvent]);
		family.applySyncedEvents([syncedEvent]);

		expect(
			family.data.events.filter(
				(event) => event.sourceProvider === 'google' && event.sourceEventId === 4_118_188
			)
		).toHaveLength(1);
	});

	it('distinguishes local and synced events even when their legacy numeric IDs collide', () => {
		family.applyFamilyData({
			meals: [],
			lists: [],
			localEvents: [
				{
					id: 1,
					title: 'Local event',
					startTs: 1_800_000_000,
					endTs: 1_800_003_600,
					allDay: false,
					profileIds: [],
					calendarId: 1
				}
			]
		});
		family.applySyncedEvents([{ ...syncedEvent, id: 1_000_001, sourceEventId: 1_000_001 }]);

		const local = family.data.events.find((event) => family.isLocalEvent(event));
		const synced = family.data.events.find((event) => event.sourceProvider === 'google');

		expect(local).toBeDefined();
		expect(synced).toBeDefined();
		expect(local!.id).toBe(synced!.id);
		expect(familyEventKey(local!)).toBe('local:1');
		expect(familyEventKey(synced!)).toBe('google:31:1000001');
		expect(family.isLocalEvent(synced!)).toBe(false);
	});
});
