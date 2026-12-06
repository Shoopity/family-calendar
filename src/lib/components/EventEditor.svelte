<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { family } from '$lib/stores/family.svelte';
	import type { LocalEvent } from '$lib/stores/family.svelte';
	import type { FamilyEvent } from '$lib/types';
	import { profileColorVar, profileTint } from '$lib/design/colors';
	import { dateKey } from '$lib/time';
	import { X, Trash2 } from 'lucide-svelte';

	let {
		existing = null,
		existingGoogle = null,
		onClose,
		onSaved
	}: {
		existing?: LocalEvent | null;
		existingGoogle?: FamilyEvent | null;
		onClose: () => void;
		onSaved: () => void;
	} = $props();

	interface GoogleCalendarOption {
		id: number;
		name: string;
		primary: boolean;
		writable: boolean;
		selected: boolean;
		profileId: number | null;
		accountEmail: string;
	}

	function googleCalendarValue(calendar: GoogleCalendarOption) {
		return `google:${calendar.id}:${calendar.profileId ?? 'shared'}`;
	}

	function toDate(ts: number) {
		return new Date(ts * 1000);
	}
	function hhmm(d: Date) {
		return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	}

	// Seed the form once from `existing` (the editor is re-mounted per open).
	const ex = untrack(() => existing);
	const googleEx = untrack(() => existingGoogle);
	const init = ex ? toDate(ex.startTs) : googleEx ? new Date(googleEx.start) : new Date();
	const initEnd = ex
		? toDate(ex.endTs)
		: googleEx
			? new Date(googleEx.end)
			: new Date(Date.now() + 3_600_000);

	let title = $state(ex?.title ?? '');
	let date = $state(dateKey(init));
	let startTime = $state(hhmm(init));
	let endTime = $state(hhmm(initEnd));
	let allDay = $state(ex?.allDay ?? false);
	let location = $state(ex?.location ?? '');
	let profileIds = $state<number[]>(
		ex?.profileIds ? [...ex.profileIds] : (googleEx?.profileIds ?? [])
	);
	let selectedCalendar = $state(
		googleEx?.sourceCalendarId
			? `google:${googleEx.sourceCalendarId}`
			: `local:${ex?.calendarId ?? 1}`
	);
	let googleCalendars = $state<GoogleCalendarOption[]>([]);
	let googleDestinationStatus = $state<'loading' | 'available' | 'not-connected' | 'no-writable'>(
		'loading'
	);
	let loadingCalendars = $state(true);
	let destinationTouched = false;
	let saving = $state(false);
	let error = $state('');

	onMount(async () => {
		try {
			const res = await fetch('/api/google/calendars?allAccounts=1', {
				signal: AbortSignal.timeout(12_000)
			});
			const result = await res.json();
			if (!res.ok) throw new Error(result.message ?? 'Could not load Google calendars.');
			googleCalendars = (result.calendars ?? []).filter(
				(calendar: GoogleCalendarOption) => calendar.writable
			);
			googleDestinationStatus = !result.connected
				? 'not-connected'
				: googleCalendars.length > 0
					? 'available'
					: 'no-writable';
			if (googleEx?.sourceCalendarId) {
				const matchingCalendars = googleCalendars.filter(
					(calendar) => calendar.id === googleEx.sourceCalendarId
				);
				const preferredCalendar =
					matchingCalendars.find(
						(calendar) =>
							calendar.profileId !== null && googleEx.profileIds.includes(calendar.profileId)
					) ??
					matchingCalendars.find((calendar) => calendar.profileId === null) ??
					matchingCalendars[0];
				if (preferredCalendar) selectedCalendar = googleCalendarValue(preferredCalendar);
			} else if (!ex && !destinationTouched) {
				const primaryCalendars = googleCalendars.filter((calendar) => calendar.primary);
				const defaultCalendar =
					primaryCalendars.find((calendar) => calendar.profileId === null) ??
					(primaryCalendars.length === 1 ? primaryCalendars[0] : undefined);
				if (defaultCalendar) selectedCalendar = googleCalendarValue(defaultCalendar);
			}
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not load Google calendars.';
		} finally {
			loadingCalendars = false;
		}
	});

	const selectedGoogleCalendar = $derived(
		googleCalendars.find((calendar) => selectedCalendar === googleCalendarValue(calendar))
	);
	const selectedGoogleCalendarHidden = $derived(
		selectedGoogleCalendar !== undefined && !selectedGoogleCalendar.selected
	);
	const selectedLocalCalendar = $derived(
		family.localCalendars.find((calendar) => selectedCalendar === `local:${calendar.id}`)
	);

	function selectCalendar(value: string) {
		destinationTouched = true;
		selectedCalendar = value;
	}

	function toggleProfile(id: number) {
		profileIds = profileIds.includes(id) ? profileIds.filter((x) => x !== id) : [...profileIds, id];
	}

	function tsFrom(d: string, t: string): number {
		const [y, m, day] = d.split('-').map(Number);
		const [hh, mm] = t.split(':').map(Number);
		return Math.floor(new Date(y, m - 1, day, hh, mm, 0, 0).getTime() / 1000);
	}

	async function save() {
		if (!title.trim()) {
			error = 'Give the event a title.';
			return;
		}
		let startTs: number;
		let endTs: number;
		if (allDay) {
			const [y, m, day] = date.split('-').map(Number);
			startTs = Math.floor(new Date(y, m - 1, day, 0, 0).getTime() / 1000);
			endTs = Math.floor(new Date(y, m - 1, day, 23, 59).getTime() / 1000);
		} else {
			startTs = tsFrom(date, startTime);
			endTs = tsFrom(date, endTime);
			if (endTs <= startTs) endTs = startTs + 3_600;
		}
		error = '';
		saving = true;
		try {
			if (selectedCalendar.startsWith('google:')) {
				if (!selectedGoogleCalendar) {
					throw new Error('Choose a connected Google calendar that you own.');
				}
				if (selectedGoogleCalendarHidden) {
					throw new Error(
						'This calendar is hidden under Calendars to show. Enable it in Settings before saving.'
					);
				}
				const response = await fetch('/api/google/events', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						calendarId: selectedGoogleCalendar.id,
						profileId: selectedGoogleCalendar.profileId,
						eventId: googleEx?.sourceEventId,
						title: title.trim(),
						startTs,
						endTs,
						allDay,
						location: location.trim() || undefined,
						profileIds
					})
				});
				const result = await response.json().catch(() => ({}));
				if (!response.ok) throw new Error(result.message ?? 'Google Calendar rejected the save.');
				onSaved();
				return;
			}

			if (googleEx) {
				throw new Error('Choose an owned Google Calendar to save this event.');
			}
			const payload = {
				title: title.trim(),
				startTs,
				endTs,
				allDay,
				location: location.trim() || undefined,
				profileIds,
				calendarId: Number(selectedCalendar.slice('local:'.length))
			};
			if (existing) family.removeLocalEvent(existing.id);
			family.addLocalEvent(payload);
			onSaved();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not save the event.';
		} finally {
			saving = false;
		}
	}

	function del() {
		if (existing) family.removeLocalEvent(existing.id);
		onSaved();
	}
</script>

<div
	class="scrim"
	role="button"
	tabindex="-1"
	onclick={onClose}
	onkeydown={(e) => e.key === 'Escape' && onClose()}
></div>
<div class="modal" role="dialog" aria-modal="true" aria-label="New event">
	<header class="mhead">
		<h2 class="type-title">{existing || googleEx ? 'Edit event' : 'New event'}</h2>
		<button type="button" class="close" aria-label="Close" onclick={onClose}><X size={20} /></button
		>
	</header>

	<label class="field">
		<span class="type-label lbl">Title</span>
		<input
			class="in"
			type="text"
			placeholder="e.g. Soccer practice"
			bind:value={title}
			maxlength="120"
		/>
	</label>

	<label class="field">
		<span class="type-label lbl">Calendar</span>
		<select
			class="in"
			value={selectedCalendar}
			disabled={!!googleEx &&
				googleCalendars.filter((calendar) => calendar.id === googleEx.sourceCalendarId).length < 2}
			onchange={(e) => selectCalendar(e.currentTarget.value)}
		>
			{#if !googleEx && !ex}
				{#each googleCalendars as c (`${c.id}:${c.profileId ?? 'shared'}`)}
					<option value={googleCalendarValue(c)}
						>Google Calendar — {c.name}{c.primary ? ' (primary)' : ''} · {c.accountEmail}</option
					>
				{/each}
			{/if}
			{#if googleEx}
				{#each googleCalendars.filter((c) => c.id === googleEx.sourceCalendarId) as c (`${c.id}:${c.profileId ?? 'shared'}`)}
					<option value={googleCalendarValue(c)}
						>Google Calendar — {c.name} · {c.accountEmail}</option
					>
				{/each}
			{:else}
				{#each family.localCalendars as c (c.id)}
					<option value={`local:${c.id}`}
						>{c.name}{c.profileId ? ` (${family.profile(c.profileId)?.name ?? ''})` : ''}</option
					>
				{/each}
			{/if}
		</select>
		{#if selectedGoogleCalendar}
			<p class="type-caption sub">
				Will save to Google Calendar: {selectedGoogleCalendar.name} · {selectedGoogleCalendar.accountEmail}
			</p>
			{#if selectedGoogleCalendarHidden}
				<p class="type-caption err">
					This calendar is hidden under Calendars to show. Enable it in Settings before saving.
				</p>
			{/if}
		{:else if selectedLocalCalendar}
			<p class="type-caption sub">Will save to local calendar: {selectedLocalCalendar.name}</p>
		{/if}
		{#if !ex && !googleEx && googleDestinationStatus === 'not-connected'}
			<p class="type-caption sub">
				Google Calendar isn’t connected. Connect an account in Settings to save events there.
			</p>
		{:else if !ex && !googleEx && googleDestinationStatus === 'no-writable'}
			<p class="type-caption sub">
				No writable Google calendars found. Shared calendars are view-only; a connected account must
				own a calendar.
			</p>
		{/if}
	</label>

	{#if !googleEx}
		<div class="field">
			<span class="type-label lbl">For family members</span>
			<div class="chips">
				{#each family.profiles as p (p.id)}
					<button
						type="button"
						class="chip"
						class:on={profileIds.includes(p.id)}
						style:background={profileIds.includes(p.id) ? profileTint(p.color, 45) : ''}
						style:box-shadow={profileIds.includes(p.id)
							? `inset 0 0 0 2px ${profileColorVar(p.color)}`
							: ''}
						onclick={() => toggleProfile(p.id)}>{p.avatarEmoji} {p.name}</button
					>
				{/each}
			</div>
		</div>
	{/if}

	<div class="row">
		<label class="field grow">
			<span class="type-label lbl">Date</span>
			<input class="in" type="date" bind:value={date} />
		</label>
		<label class="field allday">
			<span class="type-label lbl">All day</span>
			<button
				type="button"
				class="switch"
				class:on={allDay}
				role="switch"
				aria-checked={allDay}
				aria-label="All day"
				onclick={() => (allDay = !allDay)}><span class="knob"></span></button
			>
		</label>
	</div>

	{#if !allDay}
		<div class="row">
			<label class="field grow">
				<span class="type-label lbl">Start</span>
				<input class="in" type="time" bind:value={startTime} />
			</label>
			<label class="field grow">
				<span class="type-label lbl">End</span>
				<input class="in" type="time" bind:value={endTime} />
			</label>
		</div>
	{/if}

	<label class="field">
		<span class="type-label lbl">Location (optional)</span>
		<input class="in" type="text" bind:value={location} maxlength="120" />
	</label>

	{#if error}<p class="type-caption err">{error}</p>{/if}

	<footer class="foot">
		{#if existing && !googleEx}
			<button type="button" class="btn danger" onclick={del}><Trash2 size={16} /> Delete</button>
		{:else}
			<span></span>
		{/if}
		<button
			type="button"
			class="btn primary"
			disabled={saving || loadingCalendars || selectedGoogleCalendarHidden}
			onclick={save}>{saving ? 'Saving…' : existing || googleEx ? 'Save' : 'Add event'}</button
		>
	</footer>
</div>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 150;
		background: rgba(20, 20, 20, 0.35);
		backdrop-filter: blur(2px);
	}
	.modal {
		position: fixed;
		z-index: 151;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		width: min(440px, calc(100vw - 32px));
		max-height: 90vh;
		overflow-y: auto;
		background: var(--color-surface);
		border-radius: var(--radius-xl);
		box-shadow: var(--shadow-float);
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.mhead {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.close {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.lbl {
		color: var(--color-text-secondary);
	}
	.in {
		padding: 11px 13px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface);
		color: var(--color-text-primary);
		font-size: var(--text-base);
	}
	.row {
		display: flex;
		gap: var(--space-3);
		align-items: flex-end;
	}
	.grow {
		flex: 1;
	}
	.allday {
		align-items: flex-start;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.chip {
		padding: 7px 12px;
		border-radius: var(--radius-pill);
		background: var(--color-surface-elevated);
		font-weight: var(--weight-medium);
		font-size: var(--text-sm);
	}
	.switch {
		width: 48px;
		height: 28px;
		border-radius: var(--radius-pill);
		background: var(--color-border-subtle);
		padding: 3px;
		display: flex;
	}
	.switch.on {
		background: var(--color-accent-success);
		justify-content: flex-end;
	}
	.knob {
		width: 22px;
		height: 22px;
		border-radius: var(--radius-pill);
		background: white;
		box-shadow: var(--shadow-card);
	}
	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-top: var(--space-2);
	}
	.btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 11px 20px;
		border-radius: var(--radius-pill);
		font-weight: var(--weight-semibold);
	}
	.btn.primary {
		background: var(--color-text-primary);
		color: var(--color-surface);
	}
	.btn.danger {
		background: color-mix(in srgb, var(--color-accent-warning) 15%, white);
		color: var(--color-accent-warning);
	}
	.err {
		color: var(--color-accent-warning);
	}
</style>
