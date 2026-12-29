export type ChoreFrequency = 'once' | 'daily' | 'weekly';

interface LocalDate {
	year: number;
	month: number;
	day: number;
}

interface LocalDateTime extends LocalDate {
	hour: number;
	minute: number;
	second: number;
}

function localDateTime(timestampMs: number, timeZone: string): LocalDateTime {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	}).formatToParts(timestampMs);
	const value = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((part) => part.type === type)?.value);
	return {
		year: value('year'),
		month: value('month'),
		day: value('day'),
		hour: value('hour'),
		minute: value('minute'),
		second: value('second')
	};
}

export function localDateKey(timestampMs: number, timeZone: string): string {
	const { year, month, day } = localDateTime(timestampMs, timeZone);
	return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addDays(date: LocalDate, days: number): LocalDate {
	const moved = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
	return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

function parseDate(date: string): LocalDate {
	const [year, month, day] = date.split('-').map(Number);
	return { year, month, day };
}

function dateKey(date: LocalDate): string {
	return `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

function weekday(date: LocalDate): number {
	return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

function localTimeToTimestamp(date: LocalDate, time: string, timeZone: string): number {
	const [hour, minute] = time.split(':').map(Number);
	const desired = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
	let timestamp = desired;
	for (let attempt = 0; attempt < 4; attempt += 1) {
		const actual = localDateTime(timestamp, timeZone);
		const observed = Date.UTC(
			actual.year,
			actual.month - 1,
			actual.day,
			actual.hour,
			actual.minute,
			actual.second
		);
		const correction = desired - observed;
		timestamp += correction;
		if (correction === 0) break;
	}
	return Math.floor(timestamp / 1000);
}

export function chorePeriodStart(
	frequency: ChoreFrequency,
	dueWeekday: number | undefined,
	nowMs: number,
	timeZone: string
): { key: string; timestamp: number } {
	const today = localDateTime(nowMs, timeZone);
	const todayDate = { year: today.year, month: today.month, day: today.day };
	const startDate =
		frequency === 'daily'
			? todayDate
			: addDays(todayDate, -((weekday(todayDate) - ((dueWeekday ?? 0) + 1) + 7) % 7));
	return {
		key: dateKey(startDate),
		timestamp: localTimeToTimestamp(startDate, '00:00', timeZone)
	};
}

export function choreDeadline(
	chore: {
		frequency: ChoreFrequency;
		dueDate?: string;
		dueTime?: string;
		dueWeekday?: number;
	},
	nowMs: number,
	timeZone: string
): number | undefined {
	if (chore.frequency === 'once') {
		if (!chore.dueDate) return undefined;
		const date = parseDate(chore.dueDate);
		return localTimeToTimestamp(
			chore.dueTime ? date : addDays(date, 1),
			chore.dueTime ?? '00:00',
			timeZone
		);
	}
	if (!chore.dueTime) return undefined;

	const start = chorePeriodStart(chore.frequency, chore.dueWeekday, nowMs, timeZone);
	let dueDate = parseDate(start.key);
	if (chore.frequency === 'weekly') {
		const startWeekday = weekday(dueDate);
		dueDate = addDays(dueDate, ((chore.dueWeekday ?? 0) - startWeekday + 7) % 7);
	}
	return localTimeToTimestamp(dueDate, chore.dueTime, timeZone);
}

export function sameLocalDay(timestamp: number, nowMs: number, timeZone: string): boolean {
	return localDateKey(timestamp * 1000, timeZone) === localDateKey(nowMs, timeZone);
}
