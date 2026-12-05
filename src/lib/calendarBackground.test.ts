import { describe, expect, it } from 'vitest';
import { getCalendarBackgroundForMonth, getCalendarBackgroundImageUrl } from './calendarBackground';

describe('calendar background selection', () => {
	it('uses the default when a month has no override and selects an override at month boundaries', () => {
		const prefs = {
			defaultImage: { type: 'url' as const, url: 'https://example.com/default.jpg' },
			monthlyImages: {
				'1': { type: 'url' as const, url: 'https://example.com/january.jpg' }
			}
		};

		expect(getCalendarBackgroundForMonth(prefs, 12, [])).toEqual(prefs.defaultImage);
		expect(getCalendarBackgroundForMonth(prefs, 1, [])).toEqual(prefs.monthlyImages['1']);
	});

	it('falls back to the default when a monthly uploaded photo is no longer available', () => {
		const prefs = {
			defaultImage: { type: 'photo' as const, photoId: 7 },
			monthlyImages: {
				'2': { type: 'photo' as const, photoId: 99 }
			}
		};

		expect(getCalendarBackgroundForMonth(prefs, 2, [7])).toEqual(prefs.defaultImage);
		expect(getCalendarBackgroundImageUrl(prefs.defaultImage, [7])).toBe('/media/photo/7');
	});

	it('does not return non-HTTPS image URLs', () => {
		expect(
			getCalendarBackgroundImageUrl({ type: 'url', url: 'http://example.com/image.jpg' }, [])
		).toBeNull();
	});
});
