import { describe, expect, it } from 'vitest';
import { PersistedConfigSchema } from './schema';

describe('screensaver view configuration', () => {
	it('maps legacy single-view settings to the equivalent screensaver selection', () => {
		const config = PersistedConfigSchema.parse({
			family: { name: 'Family', timezone: 'UTC', weekStartsOn: 1 },
			app: { screensaver: { mode: 'photos' } }
		});

		expect(config.app.screensaver.views).toEqual(['photos']);
	});

	it('accepts multiple screensaver views and rejects an empty selection', () => {
		const base = {
			family: { name: 'Family', timezone: 'UTC', weekStartsOn: 1 },
			app: { screensaver: { views: ['clock', 'board', 'calendar'] } }
		};

		expect(PersistedConfigSchema.parse(base).app.screensaver.views).toEqual([
			'clock',
			'board',
			'calendar'
		]);
		expect(
			PersistedConfigSchema.safeParse({
				...base,
				app: { screensaver: { views: [] } }
			}).success
		).toBe(false);
	});
});
