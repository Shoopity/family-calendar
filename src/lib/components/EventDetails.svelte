<script lang="ts">
	import { onMount } from 'svelte';
	import { CalendarDays, Clock3, MapPin, AlignLeft, Pencil, X } from 'lucide-svelte';
	import type { FamilyEvent } from '$lib/types';
	import { formatEventDateTime } from '$lib/time';
	import { family } from '$lib/stores/family.svelte';

	let {
		event,
		calendarName,
		canEdit,
		onClose,
		onEdit
	}: {
		event: FamilyEvent;
		calendarName?: string;
		canEdit: boolean;
		onClose: () => void;
		onEdit: () => void;
	} = $props();

	let syncedDetails = $state<{
		calendarName: string | null;
		description?: string;
	} | null>(null);
	let detailsError = $state('');
	let loadingDetails = $state(false);
	const when = $derived(
		formatEventDateTime(event.start, event.end, event.allDay, family.config.view.clock24h)
	);
	const displayedCalendar = $derived(
		syncedDetails?.calendarName ??
			calendarName ??
			(event.sourceProvider === 'google'
				? 'Google Calendar'
				: event.sourceProvider === 'ical'
					? 'iCal calendar'
					: 'Family')
	);

	onMount(() => {
		if (!event.sourceEventId || !event.sourceProvider) return;
		const controller = new AbortController();
		loadingDetails = true;
		fetch(`/api/calendar-events/${event.sourceEventId}`, { signal: controller.signal })
			.then(async (response) => {
				const result = await response.json().catch(() => ({}));
				if (!response.ok) {
					throw new Error(result.message ?? 'Could not load additional event details.');
				}
				syncedDetails = result;
			})
			.catch((e: unknown) => {
				if (e instanceof Error && e.name !== 'AbortError') {
					detailsError = e.message;
				}
			})
			.finally(() => {
				loadingDetails = false;
			});
		return () => controller.abort();
	});

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') onClose();
	}
</script>

<svelte:window onkeydown={onKeydown} />

<button class="backdrop" type="button" aria-label="Close event details" onclick={onClose}></button>
<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="event-title" tabindex="-1">
	<header class="header">
		<div>
			<p class="type-caption eyebrow">Event details</p>
			<h2 id="event-title" class="type-title">{event.title}</h2>
		</div>
		<button class="icon-btn" type="button" aria-label="Close" onclick={onClose}
			><X size={20} /></button
		>
	</header>

	<div class="details">
		<div class="detail">
			<CalendarDays size={18} />
			<div><span class="label">Calendar</span><span>{displayedCalendar}</span></div>
		</div>
		<div class="detail">
			<Clock3 size={18} />
			<div><span class="label">Date</span><span>{when.date}</span><span>{when.time}</span></div>
		</div>
		{#if event.location}
			<div class="detail">
				<MapPin size={18} />
				<div><span class="label">Location</span><span>{event.location}</span></div>
			</div>
		{/if}
		{#if syncedDetails?.description}
			<div class="detail">
				<AlignLeft size={18} />
				<div>
					<span class="label">Description</span>
					<p class="description">{syncedDetails.description}</p>
				</div>
			</div>
		{:else if detailsError}
			<p class="error">{detailsError}</p>
		{:else if loadingDetails}
			<p class="loading">Loading calendar details…</p>
		{/if}
	</div>

	<footer>
		{#if canEdit}
			<button class="edit-btn" type="button" onclick={onEdit}><Pencil size={16} /> Edit</button>
		{/if}
	</footer>
</div>

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		z-index: 150;
		width: 100%;
		height: 100%;
		background: rgba(20, 20, 20, 0.4);
		backdrop-filter: blur(2px);
	}
	.dialog {
		position: fixed;
		z-index: 151;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		width: min(460px, calc(100vw - 32px));
		max-height: min(90vh, 680px);
		overflow-y: auto;
		padding: var(--space-5);
		border-radius: var(--radius-xl);
		background: var(--color-surface);
		box-shadow: var(--shadow-float);
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}
	.header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
	}
	.eyebrow,
	.label {
		color: var(--color-text-secondary);
	}
	.eyebrow {
		margin-bottom: var(--space-1);
	}
	h2 {
		color: var(--color-text-primary);
		overflow-wrap: anywhere;
	}
	.icon-btn {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		flex: none;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
	}
	.details {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.detail {
		display: grid;
		grid-template-columns: 22px minmax(0, 1fr);
		align-items: start;
		gap: var(--space-3);
		color: var(--color-text-primary);
	}
	.detail > :global(svg) {
		margin-top: 2px;
		color: var(--color-text-secondary);
	}
	.detail > div {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.description {
		white-space: pre-wrap;
	}
	.error {
		color: var(--color-accent-warning);
	}
	.loading {
		color: var(--color-text-secondary);
	}
	footer {
		display: flex;
		justify-content: flex-end;
	}
	.edit-btn {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 10px 18px;
		border-radius: var(--radius-pill);
		background: var(--color-text-primary);
		color: var(--color-surface);
		font-weight: var(--weight-semibold);
	}
</style>
