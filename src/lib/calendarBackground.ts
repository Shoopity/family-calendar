import type { CalendarBackgroundImage, CalendarBackgroundPrefs } from '$lib/config';

export function getCalendarBackgroundImageUrl(
	image: CalendarBackgroundImage | null | undefined,
	photoIds: number[]
): string | null {
	if (!image) return null;
	if (image.type === 'photo') {
		return photoIds.includes(image.photoId) ? `/media/photo/${image.photoId}` : null;
	}
	try {
		const url = new URL(image.url);
		return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
	} catch {
		return null;
	}
}

export function getCalendarBackgroundForMonth(
	prefs: CalendarBackgroundPrefs,
	month: number,
	photoIds: number[]
): CalendarBackgroundImage | null {
	const monthImage = prefs.monthlyImages[String(month)];
	if (getCalendarBackgroundImageUrl(monthImage, photoIds)) return monthImage ?? null;
	return getCalendarBackgroundImageUrl(prefs.defaultImage, photoIds) ? prefs.defaultImage : null;
}
