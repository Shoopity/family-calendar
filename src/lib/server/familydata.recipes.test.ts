import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECIPE_CATALOG, RECIPE_CATEGORIES } from '$lib/recipeCatalog';

let dataDir: string;
let familyData: typeof import('./familydata');

beforeEach(async () => {
	dataDir = mkdtempSync(path.join(os.tmpdir(), 'family-calendar-recipes-'));
	vi.stubEnv('DATA_DIR', dataDir);
	vi.resetModules();
	familyData = await import('./familydata');
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

describe('recipe catalog migration', () => {
	it('seeds starters into a fresh data directory once', async () => {
		const data = await familyData.loadFamilyData();

		expect(data?.recipes).toHaveLength(18);
		expect(data?.recipeCategories).toEqual(expect.arrayContaining([...RECIPE_CATEGORIES]));
		expect(data?.recipeCatalogSeeded).toBe(true);

		await familyData.removeRecipe(data!.recipes[0].id);
		expect((await familyData.loadFamilyData())?.recipes).toHaveLength(17);
	});

	it('matches by source URL while preserving existing IDs, edits, and meal links', async () => {
		const catalogRecipe = RECIPE_CATALOG[0];
		writeFileSync(
			path.join(dataDir, 'family-data.json'),
			JSON.stringify({
				...familyData.emptyData(),
				recipeCatalogSeeded: false,
				recipes: [
					{
						id: 42,
						name: 'My edited paneer',
						emoji: '🧀',
						ingredients: ['My ingredient'],
						steps: ['My step'],
						sourceUrl: catalogRecipe.sourceUrl,
						category: 'Family'
					},
					{
						id: 77,
						name: 'Uncategorized favorite',
						emoji: '🍲',
						ingredients: [],
						steps: []
					}
				],
				meals: [
					{
						id: 5,
						date: '2026-02-01',
						mealType: 'dinner',
						name: 'My edited paneer',
						emoji: '🧀',
						recipeId: 42
					}
				]
			})
		);

		const data = await familyData.loadFamilyData();
		expect(data?.recipes).toHaveLength(19);
		expect(data?.recipes.find((recipe) => recipe.id === 42)).toMatchObject({
			name: 'My edited paneer',
			sourceUrl: catalogRecipe.sourceUrl,
			category: 'Family',
			ingredients: ['My ingredient']
		});
		expect(data?.meals[0].recipeId).toBe(42);
		expect(data?.recipes.find((recipe) => recipe.id === 77)?.category).toBeUndefined();
		expect(data?.recipeCategories).toContain('Family');

		await familyData.loadFamilyData();
		const persisted = JSON.parse(readFileSync(path.join(dataDir, 'family-data.json'), 'utf8'));
		expect(
			persisted.recipes.filter(
				(recipe: { sourceUrl?: string }) => recipe.sourceUrl === catalogRecipe.sourceUrl
			)
		).toHaveLength(1);
	});

	it('does not restore a deleted starter after loading persisted data again', async () => {
		const seeded = await familyData.loadFamilyData();
		const deletedId = seeded!.recipes[0].id;
		await familyData.removeRecipe(deletedId);

		const reloaded = await familyData.loadFamilyData();
		expect(reloaded?.recipes.some((recipe) => recipe.id === deletedId)).toBe(false);
		expect(reloaded?.recipes).toHaveLength(17);
	});
});

describe('recipe categories and meal links', () => {
	it('renames recipes with a category, moves deleted-category recipes to uncategorized, and rejects case duplicates', async () => {
		const data = await familyData.loadFamilyData();
		const recipe = data!.recipes[0];
		await familyData.createRecipeCategory('Family favorites');
		await familyData.updateRecipe(recipe.id, {
			...recipe,
			category: 'Family favorites'
		});

		await expect(familyData.createRecipeCategory(' family FAVORITES ')).rejects.toThrow(
			'already exists'
		);
		await familyData.renameRecipeCategory('Family favorites', 'Weeknight');
		expect((await familyData.loadFamilyData())?.recipes[0].category).toBe('Weeknight');

		await familyData.deleteRecipeCategory('Weeknight');
		expect((await familyData.loadFamilyData())?.recipes[0].category).toBeUndefined();
	});

	it('preserves a recipe link when omitted and clears it only when explicitly passed null', async () => {
		const data = await familyData.loadFamilyData();
		const recipe = data!.recipes[0];
		await familyData.setMeal('2026-02-01', 'dinner', recipe.name, recipe.emoji, recipe.id);
		await familyData.setMeal('2026-02-01', 'dinner', 'Renamed meal', '🥘');
		expect((await familyData.loadFamilyData())?.meals[0]).toMatchObject({
			name: 'Renamed meal',
			recipeId: recipe.id
		});

		await familyData.setMeal('2026-02-01', 'dinner', 'Manual meal', '🍲', null);
		expect((await familyData.loadFamilyData())?.meals[0].recipeId).toBeUndefined();
	});

	it('keeps a planned meal name and clears its recipe link when that recipe is deleted', async () => {
		const data = await familyData.loadFamilyData();
		const recipe = data!.recipes[0];
		await familyData.setMeal('2026-02-01', 'dinner', recipe.name, recipe.emoji, recipe.id);

		await familyData.removeRecipe(recipe.id);

		const meal = (await familyData.loadFamilyData())?.meals[0];
		expect(meal?.name).toBe(recipe.name);
		expect(meal?.recipeId).toBeUndefined();
	});
});
