import { describe, it, expect } from 'vitest';
import {
	centeredScrollTop,
	formatEventDateTime,
	isWithinWindow,
	navigationActivity,
	shouldShowTouchScreensaver,
	timeSlots
} from './time';
import { choreStatsFor } from './server/familydata';
import { normalizeIcsUrl } from './server/ical';

const at = (h: number, m = 0) => new Date(2026, 0, 15, h, m);

describe('formatEventDateTime', () => {
	it('shows a timed event date and time range', () => {
		const start = new Date(2026, 11, 3, 9);
		const end = new Date(2026, 11, 3, 10, 30);

		expect(formatEventDateTime(start, end, false)).toEqual({
			date: start.toLocaleDateString(undefined, {
				weekday: 'long',
				year: 'numeric',
				month: 'long',
				day: 'numeric'
			}),
			time: '9 - 10:30 AM'
		});
	});

	it('shows an all-day event date without a time range', () => {
		const start = new Date(2026, 11, 3);
		const end = new Date(2026, 11, 4);

		const result = formatEventDateTime(start, end, true);

		expect(result.date).toBe(
			start.toLocaleDateString(undefined, {
				weekday: 'long',
				year: 'numeric',
				month: 'long',
				day: 'numeric'
			})
		);
		expect(result.time).toBe('All day');
	});
});

describe('full-day timeline slots', () => {
	it('includes midnight and the following midnight', () => {
		const slots = timeSlots(0, 24);

		expect(slots[0].hour).toBe(0);
		expect(slots.at(-1)?.hour).toBe(24);
		expect(slots).toHaveLength(49);
	});
});

describe('centered calendar scroll position', () => {
	it('centers the requested time without exceeding the scrollable range', () => {
		expect(centeredScrollTop(12, 64, 720, 1536)).toBe(408);
		expect(centeredScrollTop(1, 64, 720, 1536)).toBe(0);
		expect(centeredScrollTop(23, 64, 720, 1536)).toBe(816);
	});
});

describe('touch screensaver idle behavior', () => {
	const defaults = {
		now: 600_001,
		lastActivity: 0,
		snoozedUntil: 0,
		idleMinutes: 10,
		enabled: true,
		sleepActive: false,
		forceSleep: false
	};

	it('does not interrupt activity and starts only after the configured idle timeout', () => {
		expect(shouldShowTouchScreensaver({ ...defaults, now: 600_000 })).toBe(false);
		expect(shouldShowTouchScreensaver({ ...defaults, now: 600_001 })).toBe(true);
		expect(shouldShowTouchScreensaver({ ...defaults, now: 600_001, lastActivity: 600_001 })).toBe(
			false
		);
	});

	it('respects disabled idle mode and the wake snooze during scheduled sleep', () => {
		expect(
			shouldShowTouchScreensaver({ ...defaults, enabled: false, idleMinutes: 0, sleepActive: true })
		).toBe(false);
		expect(
			shouldShowTouchScreensaver({ ...defaults, now: 500, sleepActive: true, snoozedUntil: 10_000 })
		).toBe(false);
	});
});

describe('navigation activity tracking', () => {
	it('preserves idle start on same-path data refresh and resets it on navigation', () => {
		const initial = navigationActivity(null, '/sleep', 100, 200);
		expect(initial.lastActivity).toBe(100);

		const refreshed = navigationActivity(initial.pathname, '/sleep', initial.lastActivity, 300);
		expect(refreshed).toEqual({ pathname: '/sleep', lastActivity: 100, changed: false });

		const navigated = navigationActivity(
			refreshed.pathname,
			'/settings',
			refreshed.lastActivity,
			400
		);
		expect(navigated).toEqual({ pathname: '/settings', lastActivity: 400, changed: true });
	});
});

describe('isWithinWindow (sleep schedule)', () => {
	it('handles a window inside one day', () => {
		expect(isWithinWindow(at(13), '09:00', '17:00')).toBe(true);
		expect(isWithinWindow(at(8, 59), '09:00', '17:00')).toBe(false);
		expect(isWithinWindow(at(17), '09:00', '17:00')).toBe(false); // end is exclusive
		expect(isWithinWindow(at(9), '09:00', '17:00')).toBe(true); // start is inclusive
	});

	it('wraps past midnight — the real default is 21:00 to 06:30', () => {
		expect(isWithinWindow(at(22), '21:00', '06:30')).toBe(true);
		expect(isWithinWindow(at(2), '21:00', '06:30')).toBe(true);
		expect(isWithinWindow(at(6, 29), '21:00', '06:30')).toBe(true);
		expect(isWithinWindow(at(6, 30), '21:00', '06:30')).toBe(false);
		expect(isWithinWindow(at(12), '21:00', '06:30')).toBe(false);
		expect(isWithinWindow(at(20, 59), '21:00', '06:30')).toBe(false);
	});

	it('treats an empty window (start === end) as never active', () => {
		expect(isWithinWindow(at(9), '09:00', '09:00')).toBe(false);
		expect(isWithinWindow(at(3), '09:00', '09:00')).toBe(false);
	});
});

describe('choreStatsFor', () => {
	const chore = (o: Partial<Record<string, unknown>>) =>
		({
			id: 1,
			name: 'c',
			icon: '',
			starReward: 0,
			frequency: 'daily',
			completed: false,
			...o
		}) as never;

	it('counts only the requested profile', () => {
		const chores = [
			chore({ id: 1, assignedTo: 1, completed: true, starReward: 5 }),
			chore({ id: 2, assignedTo: 2, completed: true, starReward: 99 }),
			chore({ id: 3, assignedTo: 1, completed: false, starReward: 7 })
		];
		const s = choreStatsFor(chores, 1);
		expect(s.totalClaimed).toBe(2);
		expect(s.totalCompleted).toBe(1);
		expect(s.totalStarsEarned).toBe(5); // only completed chores pay out
		expect(s.completionRate).toBe(50);
	});

	it('does not divide by zero when nothing is claimed', () => {
		const s = choreStatsFor([], 1);
		expect(s).toEqual({
			totalClaimed: 0,
			totalCompleted: 0,
			completionRate: 0,
			totalStarsEarned: 0
		});
	});

	it('ignores unassigned chores', () => {
		const s = choreStatsFor([chore({ assignedTo: undefined, completed: true, starReward: 3 })], 1);
		expect(s.totalClaimed).toBe(0);
		expect(s.totalStarsEarned).toBe(0);
	});
});

describe('normalizeIcsUrl', () => {
	it('rewrites webcal to https', () => {
		expect(normalizeIcsUrl('webcal://example.com/a.ics')).toBe('https://example.com/a.ics');
		expect(normalizeIcsUrl('WEBCAL://example.com/a.ics')).toBe('https://example.com/a.ics');
	});

	it('leaves http/https alone and trims', () => {
		expect(normalizeIcsUrl('  https://example.com/a.ics  ')).toBe('https://example.com/a.ics');
		expect(normalizeIcsUrl('http://example.com/a.ics')).toBe('http://example.com/a.ics');
	});
});
