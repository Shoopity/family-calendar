<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { familyEventKey, type FamilyEvent, type ProfileColor } from '$lib/types';
	import { family } from '$lib/stores/family.svelte';
	import { profileColorVar } from '$lib/design/colors';
	import { centeredScrollTop, fractionalHour, timeSlots, weekColumns } from '$lib/time';
	import EventCard from './EventCard.svelte';
	import { Minus, Plus } from 'lucide-svelte';

	let {
		weekStart,
		events,
		days = 7,
		onEventClick,
		centerRequest = 0,
		zoomLevel = $bindable(2)
	}: {
		weekStart: Date;
		events: FamilyEvent[];
		days?: number;
		onEventClick?: (e: FamilyEvent) => void;
		centerRequest?: number;
		zoomLevel?: number;
	} = $props();

	const columns = $derived(weekColumns(weekStart, days));
	const startHour = 0;
	const endHour = 24;
	const span = endHour - startHour;
	const slots = $derived(timeSlots(startHour, endHour, family.config.view.clock24h));

	let timeScroll: HTMLDivElement;
	let fitHourHeight = $state(32);
	const hourHeight = $derived(fitHourHeight * zoomLevel);
	let previousCenterRequest = untrack(() => centerRequest);
	let userScrolled = false;
	const pointers = new Map<number, { x: number; y: number }>();
	let pinchStartDistance = 0;
	let pinchStartZoom = 1;

	$effect(() => {
		if (!timeScroll || span <= 0) return;
		const measure = () => {
			fitHourHeight = Math.max(1, (timeScroll.clientHeight - 2) / span);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(timeScroll);
		measure();
		return () => observer.disconnect();
	});

	function pointerDown(e: PointerEvent) {
		if (e.pointerType !== 'touch') return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pointers.size === 2) {
			const [a, b] = [...pointers.values()];
			pinchStartDistance = Math.hypot(a.x - b.x, a.y - b.y);
			pinchStartZoom = zoomLevel;
		}
	}

	function pointerMove(e: PointerEvent) {
		if (!pointers.has(e.pointerId)) return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pointers.size < 2 || pinchStartDistance <= 0) return;
		const [a, b] = [...pointers.values()];
		setZoom(pinchStartZoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinchStartDistance));
	}

	function pointerUp(e: PointerEvent) {
		pointers.delete(e.pointerId);
		if (pointers.size < 2) pinchStartDistance = 0;
	}

	function changeZoom(amount: number) {
		setZoom(zoomLevel + amount);
	}

	function setZoom(value: number) {
		zoomLevel = Math.min(4, Math.max(1, value));
	}

	function dayIndex(d: Date): number {
		const day = new Date(d);
		day.setHours(0, 0, 0, 0);
		return Math.round((day.getTime() - weekStart.getTime()) / 86_400_000);
	}

	const allDayEvents = $derived(events.filter((e) => e.allDay));
	const timedEvents = $derived(events.filter((e) => !e.allDay));

	// Ticks once a minute so the current-time line stays accurate.
	let now = $state(new Date());
	$effect(() => {
		const id = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(id);
	});

	const todayColIndex = $derived(columns.findIndex((c) => c.isToday));
	const showingToday = $derived(todayColIndex >= 0);

	function centerCurrentTime(force = false) {
		if (!timeScroll || !showingToday) return;
		if (!force && userScrolled) return;
		timeScroll.scrollTop = centeredScrollTop(
			fractionalHour(now),
			hourHeight,
			timeScroll.clientHeight,
			timeScroll.scrollHeight
		);
	}

	onMount(() => {
		let firstFrame = 0;
		let secondFrame = 0;
		firstFrame = requestAnimationFrame(() => {
			secondFrame = requestAnimationFrame(() => centerCurrentTime());
		});
		return () => {
			cancelAnimationFrame(firstFrame);
			cancelAnimationFrame(secondFrame);
		};
	});

	$effect(() => {
		const request = centerRequest;
		if (request === previousCenterRequest) return;
		previousCenterRequest = request;
		requestAnimationFrame(() => centerCurrentTime(true));
	});

	const nowLinePct = $derived(
		showingToday && fractionalHour(now) >= startHour && fractionalHour(now) <= endHour
			? ((fractionalHour(now) - startHour) / span) * 100
			: null
	);

	// Mixed toward the theme's surface color, not hardcoded white — the same
	// dark-mode text-visibility bug as EventCard's tint(): a hardcoded-white
	// mix stayed light while the text flipped to near-white on top of it.
	function tint(color: ProfileColor, pct = 74) {
		return `color-mix(in srgb, ${profileColorVar(color)} ${pct}%, var(--color-surface))`;
	}

	function barBackground(e: FamilyEvent): string {
		const ppl = e.profileIds.map((id) => family.profile(id)).filter((p) => p !== undefined);
		if (ppl.length === 0) return 'var(--color-accent-allday)';
		if (ppl.length >= 2)
			return 'color-mix(in srgb, var(--color-profile-blue) 74%, var(--color-surface))';
		return tint(ppl[0].color);
	}

	function clamp(h: number): number {
		return Math.min(Math.max(h, startHour), endHour);
	}

	function pct(h: number): number {
		return ((clamp(h) - startHour) / span) * 100;
	}

	interface Placed {
		event: FamilyEvent;
		topPct: number;
		heightPct: number;
		leftPct: number;
		widthPct: number;
	}

	/** Position + lane-split the timed events for one day column. */
	function layoutDay(colIndex: number): Placed[] {
		const dayEvents = timedEvents
			.filter((e) => dayIndex(e.start) === colIndex)
			.sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime());

		const placed: Placed[] = [];
		let cluster: FamilyEvent[] = [];
		let clusterEnd = -Infinity;

		const flush = () => {
			if (!cluster.length) return;
			const laneEnds: number[] = [];
			const lanes = new Map<string, number>();
			for (const e of cluster) {
				const s = e.start.getTime();
				let lane = laneEnds.findIndex((end) => end <= s);
				if (lane === -1) {
					lane = laneEnds.length;
					laneEnds.push(0);
				}
				laneEnds[lane] = e.end.getTime();
				lanes.set(familyEventKey(e), lane);
			}
			const cols = laneEnds.length;
			for (const e of cluster) {
				const topPct = pct(fractionalHour(e.start));
				const bottomPct = pct(fractionalHour(e.end));
				const lane = lanes.get(familyEventKey(e))!;
				placed.push({
					event: e,
					topPct,
					heightPct: bottomPct - topPct,
					leftPct: (lane / cols) * 100,
					widthPct: (1 / cols) * 100
				});
			}
			cluster = [];
			clusterEnd = -Infinity;
		};

		for (const e of dayEvents) {
			if (cluster.length && e.start.getTime() >= clusterEnd) flush();
			cluster.push(e);
			clusterEnd = Math.max(clusterEnd, e.end.getTime());
		}
		flush();
		return placed;
	}

	function barSpan(e: FamilyEvent): { start: number; end: number } | null {
		const s = Math.max(0, dayIndex(e.start));
		const en = Math.min(days - 1, dayIndex(e.end));
		if (en < 0 || s > days - 1) return null;
		return { start: s, end: en };
	}
</script>

<div class="grid">
	<!-- Header row -->
	<div class="row header">
		<div class="rail zoom-controls">
			<button
				class="zoom-btn"
				type="button"
				aria-label="Zoom out"
				disabled={zoomLevel <= 1}
				onclick={() => changeZoom(-0.25)}><Minus size={14} /></button
			>
			<button
				class="zoom-btn"
				type="button"
				aria-label="Zoom in"
				disabled={zoomLevel >= 4}
				onclick={() => changeZoom(0.25)}><Plus size={14} /></button
			>
		</div>
		<div class="cols" style:--cols={days}>
			{#each columns as col (col.date.getTime())}
				<div class="dayhead" class:today={col.isToday}>
					<span class="dow type-caption">{col.label}</span>
					<span class="dnum type-heading">{col.dayNum}</span>
				</div>
			{/each}
		</div>
	</div>

	<!-- All-day / multi-day lane -->
	{#if allDayEvents.length}
		<div class="row allday">
			<div class="rail"><span class="type-caption rail-lbl">all-day</span></div>
			<div class="alldaycols">
				{#each allDayEvents as e (familyEventKey(e))}
					{@const s = barSpan(e)}
					{#if s}
						<button
							class="allday-bar type-caption"
							type="button"
							disabled={!onEventClick}
							aria-label={`${e.title}, all day`}
							style:left="{(s.start / days) * 100}%"
							style:width="{((s.end - s.start + 1) / days) * 100}%"
							style:background={barBackground(e)}
							onclick={() => onEventClick?.(e)}
						>
							{e.title}
						</button>
					{/if}
				{/each}
			</div>
		</div>
	{/if}

	<!-- The day fits by default; zooming in makes this body taller and scrollable. -->
	<div
		class="time-scroll"
		role="region"
		aria-label="Calendar timeline"
		bind:this={timeScroll}
		onpointerdown={pointerDown}
		onpointermove={pointerMove}
		onpointerup={pointerUp}
		onpointercancel={pointerUp}
		onscroll={() => (userScrolled = true)}
		style:--body-height="{span * hourHeight}px"
	>
		<div class="row body">
			<div class="rail">
				{#each slots as s (s.hour)}
					<span
						class="hourlabel type-caption"
						class:minor={!s.major}
						class:first={s.hour === startHour}
						class:last={s.hour === endHour}
						style:top="{((s.hour - startHour) / span) * 100}%"
					>
						{s.label}
					</span>
				{/each}
			</div>
			<div class="cols bodycols" style:--cols={days}>
				{#each columns as col, i (col.date.getTime())}
					<div class="daycol" class:today={col.isToday}>
						{#each slots as s (s.hour)}
							<div
								class="hourline"
								class:minor={!s.major}
								style:top="{((s.hour - startHour) / span) * 100}%"
							></div>
						{/each}
						{#each layoutDay(i) as p (familyEventKey(p.event))}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<div
								class="event-pos"
								class:clickable={!!onEventClick}
								style:top="{p.topPct}%"
								style:height="{p.heightPct}%"
								style:left="calc({p.leftPct}% + 3px)"
								style:width="calc({p.widthPct}% - 6px)"
								role={onEventClick ? 'button' : undefined}
								tabindex={onEventClick ? 0 : undefined}
								onclick={() => onEventClick?.(p.event)}
								onkeydown={(e) => {
									if (e.key === 'Enter' || e.key === ' ') {
										e.preventDefault();
										onEventClick?.(p.event);
									}
								}}
							>
								<EventCard event={p.event} />
							</div>
						{/each}
						{#if col.isToday && nowLinePct !== null}
							<div class="nowline" style:top="{nowLinePct}%">
								<span class="nowdot"></span>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	</div>
</div>

<style>
	.grid {
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		min-height: 0;
	}
	.row {
		display: flex;
		align-items: stretch;
	}
	.body {
		flex: none;
		min-height: max(100%, var(--body-height));
	}
	.rail {
		width: 56px;
		flex: none;
		position: relative;
	}
	.rail-lbl {
		position: absolute;
		right: 8px;
		top: 50%;
		transform: translateY(-50%);
		color: var(--color-text-tertiary);
	}
	.cols {
		flex: 1;
		display: grid;
		grid-template-columns: repeat(var(--cols, 7), 1fr);
	}
	.zoom-controls {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 2px;
	}
	.zoom-btn {
		display: grid;
		place-items: center;
		width: 25px;
		height: 25px;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
	}
	.zoom-btn:disabled {
		opacity: 0.35;
	}

	/* Header */
	.dayhead {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 4px 0 8px;
	}
	.dow {
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.dnum {
		color: var(--color-text-primary);
		width: 1.9em;
		height: 1.9em;
		display: grid;
		place-items: center;
		border-radius: var(--radius-pill);
	}
	.dayhead.today .dnum {
		background: var(--color-text-primary);
		color: var(--color-surface);
	}
	.dayhead.today .dow {
		color: var(--color-text-primary);
	}

	/* All-day lane */
	.allday {
		border-top: 1px solid var(--color-border-subtle);
	}
	.alldaycols {
		flex: 1;
		position: relative;
		min-height: 34px;
		padding: 5px 0;
	}
	.allday-bar {
		position: absolute;
		top: 5px;
		height: 24px;
		border: 0;
		display: flex;
		align-items: center;
		padding: 0 12px;
		margin: 0 3px;
		border-radius: var(--radius-pill);
		color: var(--color-text-primary);
		font-weight: var(--weight-semibold);
		white-space: nowrap;
		overflow: hidden;
		box-shadow: var(--shadow-card);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.allday-bar:disabled {
		cursor: default;
	}

	/* Body */
	.time-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		touch-action: pan-y;
	}
	.body {
		border-top: 1px solid var(--color-border-subtle);
	}
	.hourlabel {
		position: absolute;
		right: 8px;
		transform: translateY(-50%);
		color: var(--color-text-tertiary);
		font-variant-numeric: tabular-nums;
	}
	.hourlabel.first {
		transform: none;
	}
	.hourlabel.last {
		transform: translateY(-100%);
	}
	.hourlabel.minor {
		font-size: 0.8em;
		opacity: 0.6;
	}
	.bodycols {
		position: relative;
	}
	.daycol {
		position: relative;
		border-left: 1px solid var(--color-border-hairline);
	}
	.daycol:last-child {
		border-right: 1px solid var(--color-border-hairline);
	}
	.daycol.today {
		background: color-mix(in srgb, var(--color-accent-gold) 8%, transparent);
	}
	.hourline {
		position: absolute;
		left: 0;
		right: 0;
		height: 1px;
		background: var(--color-border-hairline);
	}
	.hourline.minor {
		opacity: 0.5;
	}
	.event-pos {
		position: absolute;
		min-height: 30px;
	}
	.event-pos.clickable {
		cursor: pointer;
	}
	.nowline {
		position: absolute;
		left: 0;
		right: 0;
		height: 2px;
		background: var(--color-accent-warning);
		z-index: 5;
		pointer-events: none;
	}
	.nowdot {
		position: absolute;
		left: -4px;
		top: 50%;
		transform: translateY(-50%);
		width: 8px;
		height: 8px;
		border-radius: var(--radius-pill);
		background: var(--color-accent-warning);
	}
</style>
