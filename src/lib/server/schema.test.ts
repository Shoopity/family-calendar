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

describe('calendar background configuration', () => {
	it('defaults to no background and accepts sparse monthly overrides', () => {
		const defaults = PersistedConfigSchema.parse({});
		expect(defaults.app.calendarBackground).toEqual({ defaultImage: null, monthlyImages: {} });

		const config = PersistedConfigSchema.parse({
			app: {
				calendarBackground: {
					defaultImage: { type: 'photo', photoId: 7 },
					monthlyImages: {
						'2': { type: 'url', url: 'https://example.com/february.jpg' },
						'11': { type: 'photo', photoId: 12 }
					}
				}
			}
		});
		expect(config.app.calendarBackground.monthlyImages['2']).toEqual({
			type: 'url',
			url: 'https://example.com/february.jpg'
		});
	});

	it('rejects insecure URLs, credentials, and invalid month keys', () => {
		for (const url of ['http://example.com/photo.jpg', 'https://user:pass@example.com/photo.jpg']) {
			expect(
				PersistedConfigSchema.safeParse({
					app: { calendarBackground: { defaultImage: { type: 'url', url } } }
				}).success
			).toBe(false);
		}

		expect(
			PersistedConfigSchema.safeParse({
				app: {
					calendarBackground: {
						monthlyImages: { '13': { type: 'photo', photoId: 1 } }
					}
				}
			}).success
		).toBe(false);
	});
});
