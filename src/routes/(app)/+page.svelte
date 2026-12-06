<script lang="ts">
	import { tick } from 'svelte';
	import { family } from '$lib/stores/family.svelte';
	import type { LocalEvent } from '$lib/stores/family.svelte';
	import type { FamilyEvent } from '$lib/types';
	import { startOfWeek } from '$lib/time';
	import ProfilePill from '$lib/components/ProfilePill.svelte';
	import WeekGrid from '$lib/components/WeekGrid.svelte';
	import MonthGrid from '$lib/components/MonthGrid.svelte';
	import EventDetails from '$lib/components/EventDetails.svelte';
	import EventEditor from '$lib/components/EventEditor.svelte';
	import QuickAddQr from '$lib/components/QuickAddQr.svelte';
	import {
		getCalendarBackgroundForMonth,
		getCalendarBackgroundImageUrl
	} from '$lib/calendarBackground';
	import { ChevronLeft, ChevronRight, ChevronDown, Plus } from 'lucide-svelte';

	const initialNow = new Date();
	let viewDate = $state(new Date(initialNow));
	let viewMode = $state<'week' | 'month'>('week');
	let followingToday = $state(true);
	let zoomLevel = $state(2);

	// Which day it is, kept fresh — `weekStart` below decides Sunday's special
	// range from this, and a plain `new Date()` read inside a $derived only
	// evaluates once (nothing reactive changes when the clock ticks past
	// midnight), so a display left open across a day boundary would freeze on
	// whatever week layout was true when it last happened to recompute —
	// e.g. staying on Sunday's Wed-Sun/Mon-Tue view straight through Tuesday.
	// Once a minute is plenty since only the day matters here, not the time.
	let now = $state(initialNow);
	let lastObservedDay = initialNow.toDateString();
	$effect(() => {
		const iv = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(iv);
	});
	$effect(() => {
		const currentDay = now.toDateString();
		if (currentDay === lastObservedDay) return;
		lastObservedDay = currentDay;
		if (followingToday) viewDate = new Date(now);
	});

	// Local and owned-Google event editor + QR quick-add.
	let editorOpen = $state(false);
	let editing = $state<LocalEvent | null>(null);
	let editingGoogle = $state<FamilyEvent | null>(null);
	let selectedEvent = $state<FamilyEvent | null>(null);
	let qrOpen = $state(false);
	let ownedGoogleCalendarIds = $state<number[]>([]);
	let googleCalendarError = $state('');
	let suppressEventClick = false;
	let centerTimeRequest = $state(0);
	let gridWrap: HTMLDivElement;

	$effect(() => {
		let active = true;
		fetch('/api/google/calendars?allAccounts=1', { signal: AbortSignal.timeout(12_000) })
			.then(async (res) => {
				const result = await res.json();
				if (!res.ok) throw new Error(result.message ?? 'Could not load Google calendars.');
				if (active) {
					ownedGoogleCalendarIds = (result.calendars ?? [])
						.filter((calendar: { writable: boolean }) => calendar.writable)
						.map((calendar: { id: number }) => calendar.id);
					googleCalendarError = '';
				}
			})
			.catch((e: unknown) => {
				if (active) {
					googleCalendarError = e instanceof Error ? e.message : 'Could not load Google calendars.';
				}
			});
		return () => {
			active = false;
		};
	});

	function openNew() {
		editing = null;
		editingGoogle = null;
		editorOpen = true;
	}
	function onEventClick(e: FamilyEvent) {
		if (suppressEventClick) {
			suppressEventClick = false;
			return;
		}
		selectedEvent = e;
	}

	function eventCanBeEdited(e: FamilyEvent): boolean {
		if (family.readOnly) return false;
		if (family.isLocalEventId(e.id)) {
			const localId = family.localIdOf(e.id);
			return family.localEvents.some((event) => event.id === localId);
		}
		if (
			e.sourceProvider === 'google' &&
			e.sourceCalendarId !== undefined &&
			e.sourceEventId !== undefined &&
			ownedGoogleCalendarIds.includes(e.sourceCalendarId)
		)
			return true;
		return false;
	}

	function eventCalendarName(e: FamilyEvent): string | undefined {
		if (!family.isLocalEventId(e.id)) return undefined;
		const localId = family.localIdOf(e.id);
		const localEvent = family.localEvents.find((event) => event.id === localId);
		return family.localCalendars.find((calendar) => calendar.id === localEvent?.calendarId)?.name;
	}

	function editSelectedEvent() {
		const e = selectedEvent;
		if (!e || !eventCanBeEdited(e)) return;
		selectedEvent = null;
		if (family.isLocalEventId(e.id)) {
			const localId = family.localIdOf(e.id);
			editing = family.localEvents.find((event) => event.id === localId) ?? null;
			editingGoogle = null;
			if (editing) editorOpen = true;
			return;
		}
		editing = null;
		editingGoogle = e;
		editorOpen = true;
	}
	function closeEditor() {
		editorOpen = false;
		editing = null;
		editingGoogle = null;
	}

	const weekStart = $derived.by(() => {
		const today = now;
		// Sunday, viewing the actual current week: a plain Mon-Sun grid would
		// end on today, showing an entire week almost completely in the past.
		// Shift the 7-day window forward instead — Wed of the week just
		// finishing through Tue of next week — so it still closes out the
		// last few days of this week but also previews what's coming next
		// week, which is the more useful thing to see stood in front of the
		// display on a Sunday. Navigating away shows a plain Mon-Sun.
		if (viewDate.toDateString() === today.toDateString() && today.getDay() === 0) {
			const wed = new Date(today);
			wed.setHours(0, 0, 0, 0);
			wed.setDate(wed.getDate() - 4);
			return wed;
		}
		return startOfWeek(viewDate, family.config.view.weekStartsOn);
	});

	const monthStart = $derived(new Date(viewDate.getFullYear(), viewDate.getMonth(), 1));
	const calendarBackgroundUrl = $derived.by(() => {
		const monthDate = viewMode === 'month' ? monthStart : viewDate;
		const image = getCalendarBackgroundForMonth(
			family.config.calendarBackground,
			monthDate.getMonth() + 1,
			family.photoIds
		);
		return getCalendarBackgroundImageUrl(image, family.photoIds);
	});

	const rangeLabel = $derived.by(() => {
		if (viewMode === 'month') {
			return monthStart.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
		}
		const end = new Date(weekStart);
		end.setDate(end.getDate() + 6);
		const fmt = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		return `${fmt(weekStart)} – ${fmt(end)}`;
	});

	async function movePeriod(amount: number, animateWeekSlide = false) {
		const wasWeekView = viewMode === 'week';
		const next = new Date(viewDate);
		if (viewMode === 'week') next.setDate(next.getDate() + amount * 7);
		else {
			next.setDate(1);
			next.setMonth(next.getMonth() + amount);
		}
		followingToday = false;
		viewDate = next;
		if (!animateWeekSlide || !wasWeekView) return;
		await tick();
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !gridWrap) return;
		for (const animation of gridWrap.getAnimations()) animation.cancel();
		gridWrap.animate(
			[{ transform: `translateX(${amount > 0 ? 36 : -36}px)` }, { transform: 'translateX(0)' }],
			{ duration: 220, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }
		);
	}

	function goToToday() {
		now = new Date();
		lastObservedDay = now.toDateString();
		followingToday = true;
		viewDate = new Date(now);
		centerTimeRequest += 1;
	}

	function openWeekForDate(date: Date) {
		const selectedDate = new Date(date);
		selectedDate.setHours(0, 0, 0, 0);
		followingToday = selectedDate.toDateString() === now.toDateString();
		viewDate = selectedDate;
		viewMode = 'week';
	}

	const activePointers = new Map<number, { x: number; y: number }>();
	let swipeStart: { id: number; x: number; y: number } | null = null;

	function onPointerDown(e: PointerEvent) {
		if (e.pointerType !== 'touch') return;
		activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (activePointers.size === 1) swipeStart = { id: e.pointerId, x: e.clientX, y: e.clientY };
		else swipeStart = null;
	}

	function onPointerUp(e: PointerEvent, cancelled = false) {
		if (!activePointers.has(e.pointerId)) return;
		const start = activePointers.get(e.pointerId)!;
		if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 8) {
			suppressEventClick = true;
			setTimeout(() => (suppressEventClick = false), 0);
		}
		if (!cancelled && swipeStart?.id === e.pointerId && activePointers.size === 1) {
			const dx = e.clientX - swipeStart.x;
			const dy = e.clientY - swipeStart.y;
			if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.3) {
				void movePeriod(dx < 0 ? 1 : -1, true);
			}
		}
		activePointers.delete(e.pointerId);
		if (activePointers.size === 0) swipeStart = null;
	}

	function onPointerCancel(e: PointerEvent) {
		onPointerUp(e, true);
	}
</script>

<svelte:window onpointerup={onPointerUp} onpointercancel={onPointerCancel} />

<div class="week-view">
	{#if calendarBackgroundUrl}
		<div class="calendar-background" aria-hidden="true">
			<img src={calendarBackgroundUrl} alt="" draggable="false" />
			<div class="background-shade"></div>
		</div>
	{/if}
	<div class="cal-header">
		<div class="pills">
			{#each family.profiles as p (p.id)}
				<ProfilePill profile={p} />
			{/each}
		</div>

		<div class="controls">
			<span class="range type-label">{rangeLabel}</span>
			<div class="view-toggle" role="group" aria-label="Calendar view">
				<button
					class="view-button type-label"
					class:active={viewMode === 'week'}
					type="button"
					aria-pressed={viewMode === 'week'}
					onclick={() => (viewMode = 'week')}>Week</button
				>
				<button
					class="view-button type-label"
					class:active={viewMode === 'month'}
					type="button"
					aria-pressed={viewMode === 'month'}
					onclick={() => (viewMode = 'month')}>Month</button
				>
			</div>
			<button class="ctrl pressable type-label" type="button">
				Schedule <ChevronDown size={15} />
			</button>
			<button class="ctrl pressable type-label" type="button">
				Filter <ChevronDown size={15} />
			</button>
			<div class="nav">
				<button
					class="navbtn pressable"
					type="button"
					aria-label={viewMode === 'week' ? 'Previous week' : 'Previous month'}
					onclick={() => movePeriod(-1)}
				>
					<ChevronLeft size={18} />
				</button>
				<button class="today pressable type-label" type="button" onclick={goToToday}>
					Today
				</button>
				<button
					class="navbtn pressable"
					type="button"
					aria-label={viewMode === 'week' ? 'Next week' : 'Next month'}
					onclick={() => movePeriod(1)}
				>
					<ChevronRight size={18} />
				</button>
			</div>
		</div>
	</div>

	<div
		class="grid-wrap"
		bind:this={gridWrap}
		data-native-scroll
		role="region"
		aria-label="Calendar"
		onpointerdown={onPointerDown}
	>
		{#if viewMode === 'week'}
			<WeekGrid
				{weekStart}
				events={family.data.events}
				days={7}
				{onEventClick}
				centerRequest={centerTimeRequest}
				bind:zoomLevel
			/>
		{:else}
			<MonthGrid
				month={monthStart}
				events={family.data.events}
				weekStartsOn={family.config.view.weekStartsOn}
				{onEventClick}
				onDayClick={openWeekForDate}
			/>
		{/if}
	</div>
	{#if googleCalendarError}
		<p class="type-caption calendar-error">{googleCalendarError}</p>
	{/if}
</div>

{#if !family.readOnly}
	<div class="fabs">
		<button
			class="fab qr"
			type="button"
			aria-label="Add from phone"
			title="Add from phone"
			onclick={() => (qrOpen = true)}
		>
			<svg
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<rect x="3" y="3" width="7" height="7" rx="1" /><rect
					x="14"
					y="3"
					width="7"
					height="7"
					rx="1"
				/><rect x="3" y="14" width="7" height="7" rx="1" /><path
					d="M14 14h3v3M20 14v.01M14 20h.01M17 20h.01M20 17v3"
				/>
			</svg>
		</button>
		<button class="fab plus" type="button" aria-label="Add event" onclick={openNew}>
			<Plus size={26} strokeWidth={2.4} />
			<span>Add event</span>
		</button>
	</div>
{/if}

{#if editorOpen}
	<EventEditor
		existing={editing}
		existingGoogle={editingGoogle}
		onClose={closeEditor}
		onSaved={closeEditor}
	/>
{/if}
{#if selectedEvent}
	<EventDetails
		event={selectedEvent}
		calendarName={eventCalendarName(selectedEvent)}
		canEdit={eventCanBeEdited(selectedEvent)}
		onClose={() => (selectedEvent = null)}
		onEdit={editSelectedEvent}
	/>
{/if}
{#if qrOpen}
	<QuickAddQr onClose={() => (qrOpen = false)} />
{/if}

<style>
	.week-view {
		position: relative;
		isolation: isolate;
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}
	.calendar-background {
		position: absolute;
		inset: 0;
		z-index: -1;
		overflow: hidden;
		pointer-events: none;
	}
	.calendar-background img,
	.background-shade {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	.calendar-background img {
		object-fit: cover;
	}
	.background-shade {
		background: color-mix(in srgb, var(--color-canvas) 86%, transparent);
	}
	.fabs {
		position: fixed;
		right: var(--space-5);
		bottom: calc(
			var(--space-5) + var(--bottom-nav-clearance, 0px) + env(safe-area-inset-bottom, 0px)
		);
		z-index: 50;
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: var(--space-3);
	}
	.fab {
		display: grid;
		place-items: center;
		flex: none;
		border-radius: var(--radius-pill);
		box-shadow: var(--shadow-float);
		transition: transform var(--dur-quick) var(--ease-out);
	}
	.fab:active {
		transform: scale(0.94);
	}
	.fab.plus {
		width: 132px;
		height: 60px;
		display: flex;
		justify-content: center;
		gap: var(--space-2);
		padding: 0 14px;
		background: var(--color-text-primary);
		color: var(--color-surface);
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
	}
	.fab.qr {
		width: 52px;
		height: 52px;
		background: var(--color-surface);
		color: var(--color-text-primary);
	}
	.grid-wrap {
		flex: 1;
		min-height: 0;
	}
	.calendar-error {
		color: var(--color-accent-warning);
	}
	.cal-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
		padding: var(--space-2) 0 var(--space-4);
	}
	.pills {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.controls {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.view-toggle {
		display: inline-flex;
		gap: 2px;
		padding: 3px;
		border-radius: var(--radius-pill);
		background: var(--color-surface);
		box-shadow: var(--shadow-card);
	}
	.view-button {
		padding: 5px 10px;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
	}
	.view-button.active {
		background: var(--color-text-primary);
		color: var(--color-surface);
	}
	.range {
		color: var(--color-text-secondary);
		font-variant-numeric: tabular-nums;
		margin-right: var(--space-1);
	}
	.ctrl {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 7px 12px;
		border-radius: var(--radius-pill);
		background: var(--color-surface);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-card);
	}
	.nav {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 3px;
		border-radius: var(--radius-pill);
		background: var(--color-surface);
		box-shadow: var(--shadow-card);
	}
	.navbtn {
		display: grid;
		place-items: center;
		width: 34px;
		height: 30px;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
	}
	.today {
		padding: 5px 14px;
		border-radius: var(--radius-pill);
		color: var(--color-text-primary);
	}
</style>
