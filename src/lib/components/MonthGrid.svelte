<script lang="ts">
	import { familyEventKey, type FamilyEvent, type ProfileColor } from '$lib/types';
	import { family } from '$lib/stores/family.svelte';
	import { profileColorVar } from '$lib/design/colors';
	import { formatClock, startOfWeek } from '$lib/time';

	let {
		month,
		events,
		weekStartsOn,
		onEventClick,
		onDayClick
	}: {
		month: Date;
		events: FamilyEvent[];
		weekStartsOn: 0 | 1;
		onEventClick?: (e: FamilyEvent) => void;
		onDayClick?: (date: Date) => void;
	} = $props();

	const days = $derived.by(() => {
		const first = new Date(month.getFullYear(), month.getMonth(), 1);
		const start = startOfWeek(first, weekStartsOn);
		return Array.from({ length: 42 }, (_, i) => {
			const date = new Date(start);
			date.setDate(date.getDate() + i);
			return date;
		});
	});

	const weekdays = $derived(
		days.slice(0, 7).map((date) => date.toLocaleDateString(undefined, { weekday: 'short' }))
	);

	let now = $state(new Date());
	$effect(() => {
		const id = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(id);
	});

	function eventsForDay(date: Date): FamilyEvent[] {
		const start = new Date(date);
		start.setHours(0, 0, 0, 0);
		const end = new Date(start);
		end.setDate(end.getDate() + 1);
		return events
			.filter((event) => event.start < end && event.end > start)
			.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime());
	}

	function tint(color: ProfileColor): string {
		return `color-mix(in srgb, ${profileColorVar(color)} 74%, var(--color-surface))`;
	}

	function eventColor(event: FamilyEvent): string {
		const profile = event.profileIds.map((id) => family.profile(id)).find((p) => p !== undefined);
		return profile ? tint(profile.color) : 'var(--color-accent-allday)';
	}

	const dayPointers = new Map<number, { x: number; y: number; button: HTMLButtonElement }>();
	let suppressedDayButton: HTMLButtonElement | null = null;

	function onDayPointerDown(event: PointerEvent, button: HTMLButtonElement) {
		dayPointers.set(event.pointerId, { x: event.clientX, y: event.clientY, button });
	}

	function onDayPointerEnd(event: PointerEvent, cancelled = false) {
		const start = dayPointers.get(event.pointerId);
		if (!start) return;
		dayPointers.delete(event.pointerId);
		if (cancelled || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 8) {
			suppressedDayButton = start.button;
			setTimeout(() => {
				if (suppressedDayButton === start.button) suppressedDayButton = null;
			}, 0);
		}
	}

	function openWeek(date: Date, button: HTMLButtonElement) {
		if (suppressedDayButton === button) {
			suppressedDayButton = null;
			return;
		}
		onDayClick?.(date);
	}
</script>

<svelte:window
	onpointerup={onDayPointerEnd}
	onpointercancel={(event) => onDayPointerEnd(event, true)}
/>

<div class="month-grid">
	<div class="weekday-row">
		{#each weekdays as weekday, i (`${weekday}-${i}`)}
			<div class="weekday type-caption">{weekday}</div>
		{/each}
	</div>
	<div class="days">
		{#each days as date (date.getTime())}
			{@const dateEvents = eventsForDay(date)}
			{@const isCurrentMonth = date.getMonth() === month.getMonth()}
			{@const isToday = date.toDateString() === now.toDateString()}
			<div class="day" class:outside={!isCurrentMonth} class:today={isToday}>
				<button
					class="day-tap"
					type="button"
					aria-label="Show week containing {date.toLocaleDateString()}"
					onpointerdown={(event) => onDayPointerDown(event, event.currentTarget)}
					onclick={(event) => openWeek(date, event.currentTarget)}
				></button>
				<span class="day-number type-caption">{date.getDate()}</span>
				<div class="event-list">
					{#each dateEvents.slice(0, 4) as event (familyEventKey(event))}
						<button
							class="event-chip type-caption"
							type="button"
							disabled={!onEventClick}
							title={`${event.title} — ${event.allDay ? 'All day' : formatClock(event.start, family.config.view.clock24h)}`}
							aria-label={`${event.title}, ${event.allDay ? 'all day' : formatClock(event.start, family.config.view.clock24h)}`}
							style:background={eventColor(event)}
							onclick={(clickEvent) => {
								clickEvent.stopPropagation();
								onEventClick?.(event);
							}}
						>
							{#if !event.allDay}<span class="event-time"
									>{formatClock(event.start, family.config.view.clock24h)}</span
								>{/if}
							<span class="event-title">{event.title}</span>
						</button>
					{/each}
					{#if dateEvents.length > 4}
						<span class="more type-caption">+{dateEvents.length - 4} more</span>
					{/if}
				</div>
			</div>
		{/each}
	</div>
</div>

<style>
	.month-grid {
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		min-height: 0;
	}
	.weekday-row,
	.days {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
	}
	.weekday-row {
		flex: none;
	}
	.weekday {
		padding: 4px 0 8px;
		text-align: center;
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.days {
		flex: 1;
		min-height: 0;
		grid-template-rows: repeat(6, minmax(0, 1fr));
		border-top: 1px solid var(--color-border-subtle);
		border-left: 1px solid var(--color-border-hairline);
	}
	.day {
		position: relative;
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		padding: 3px;
		border-right: 1px solid var(--color-border-hairline);
		border-bottom: 1px solid var(--color-border-hairline);
	}
	.day-tap {
		position: absolute;
		inset: 0;
		z-index: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		cursor: pointer;
		touch-action: pan-y;
	}
	.day-tap:focus-visible {
		outline: 2px solid var(--color-text-primary);
		outline-offset: -2px;
	}
	.day.outside {
		background: color-mix(in srgb, var(--color-canvas) 62%, var(--color-surface));
	}
	.day-number {
		position: relative;
		z-index: 1;
		align-self: flex-start;
		display: grid;
		place-items: center;
		width: 1.8em;
		height: 1.8em;
		flex: none;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
		pointer-events: none;
	}
	.day.today .day-number {
		background: var(--color-text-primary);
		color: var(--color-surface);
	}
	.day.outside .day-number {
		color: var(--color-text-tertiary);
		opacity: 0.65;
	}
	.event-list {
		position: relative;
		z-index: 1;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-height: 0;
		overflow: hidden;
		pointer-events: none;
	}
	.event-chip {
		pointer-events: auto;
		display: flex;
		gap: 4px;
		align-items: baseline;
		width: 100%;
		min-width: 0;
		padding: 2px 4px;
		border-radius: 4px;
		color: var(--color-text-primary);
		text-align: left;
		line-height: 1.25;
		overflow: hidden;
		white-space: nowrap;
	}
	.event-chip:disabled {
		opacity: 1;
	}
	.event-time {
		flex: none;
		font-weight: var(--weight-semibold);
	}
	.event-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.more {
		padding-left: 4px;
		color: var(--color-text-tertiary);
	}
</style>
