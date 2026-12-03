<script lang="ts">
	import { family } from '$lib/stores/family.svelte';
	import { screensaver } from '$lib/stores/screensaver.svelte';
	import type { ScreensaverView } from '$lib/config';
	import { isWithinWindow } from '$lib/time';
	import { Moon, Sun } from 'lucide-svelte';

	const screensaverChoices: { id: ScreensaverView; label: string }[] = [
		{ id: 'clock', label: 'Clock' },
		{ id: 'photos', label: 'Photos' },
		{ id: 'board', label: 'Board' },
		{ id: 'calendar', label: 'Calendar' }
	];
	const selectedViews = $derived(
		family.config.screensaver.views.length
			? family.config.screensaver.views
			: [family.config.screensaver.mode]
	);

	function toggleScreensaverView(view: ScreensaverView, checked: boolean) {
		if (!checked && selectedViews.length === 1) return;
		family.config.screensaver.views = checked
			? [...selectedViews, view]
			: selectedViews.filter((item) => item !== view);
		persist();
	}

	// Persist config changes (debounced).
	let saveTimer: ReturnType<typeof setTimeout>;
	function persist() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			fetch('/api/config', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(family.toPersisted())
			}).catch(() => {});
		}, 400);
	}

	let now = $state(new Date());
	$effect(() => {
		const id = setInterval(() => (now = new Date()), 30000);
		return () => clearInterval(id);
	});
	const sleeping = $derived(
		family.config.sleep.enabled &&
			isWithinWindow(now, family.config.sleep.start, family.config.sleep.end)
	);
</script>

<div class="sleep-page">
	<h1 class="type-title page-title">Sleep</h1>

	<section class="card status" class:asleep={sleeping || screensaver.forceSleep}>
		<div class="icon">
			{#if sleeping || screensaver.forceSleep}<Moon size={34} />{:else}<Sun size={34} />{/if}
		</div>
		<div>
			<p class="type-heading">
				{sleeping || screensaver.forceSleep ? 'Screen is sleeping' : 'Screen is awake'}
			</p>
			<p class="type-body sub">
				{#if family.config.sleep.enabled}
					Quiet hours {family.config.sleep.start} – {family.config.sleep.end}
				{:else}
					Scheduled sleep is off
				{/if}
			</p>
		</div>
		<button
			type="button"
			class="sleepnow"
			onclick={() => (screensaver.forceSleep = !screensaver.forceSleep)}
		>
			{screensaver.forceSleep ? 'Wake now' : 'Sleep now'}
		</button>
	</section>

	<section class="card">
		<div class="cardhead"><h2 class="type-heading">Sleep schedule</h2></div>
		<div class="rowset">
			<div class="row">
				<span class="type-label">Sleep on a schedule</span>
				<button
					type="button"
					class="switch"
					class:on={family.config.sleep.enabled}
					role="switch"
					aria-checked={family.config.sleep.enabled}
					aria-label="Scheduled sleep"
					onclick={() => {
						family.config.sleep.enabled = !family.config.sleep.enabled;
						persist();
					}}><span class="knob"></span></button
				>
			</div>
			{#if family.config.sleep.enabled}
				<div class="row">
					<span class="type-label">From — to</span>
					<div class="times">
						<input
							class="timeinput"
							type="time"
							bind:value={family.config.sleep.start}
							onchange={persist}
						/>
						<span class="dash">–</span>
						<input
							class="timeinput"
							type="time"
							bind:value={family.config.sleep.end}
							onchange={persist}
						/>
					</div>
				</div>
			{/if}
		</div>
	</section>

	<section class="card">
		<div class="cardhead"><h2 class="type-heading">Screensaver</h2></div>
		<div class="rowset">
			<div class="row">
				<span class="type-label">Show a screensaver</span>
				<button
					type="button"
					class="switch"
					class:on={family.config.screensaver.enabled}
					role="switch"
					aria-checked={family.config.screensaver.enabled}
					aria-label="Screensaver"
					onclick={() => {
						family.config.screensaver.enabled = !family.config.screensaver.enabled;
						persist();
					}}><span class="knob"></span></button
				>
			</div>
			<div class="views-row" class:disabledrow={family.isTv}>
				<span class="type-label">Views to include</span>
				<div class="view-options">
					{#each screensaverChoices as view (view.id)}
						<label class="view-option">
							<input
								type="checkbox"
								checked={selectedViews.includes(view.id)}
								disabled={family.isTv ||
									(selectedViews.length === 1 && selectedViews[0] === view.id)}
								onchange={(e) => toggleScreensaverView(view.id, e.currentTarget.checked)}
							/>
							<span>{view.label}</span>
						</label>
					{/each}
				</div>
			</div>
			{#if family.isTv}
				<p class="type-caption sub tvnote">
					TV mode shows a QR to control it from a phone, with the date and time.
				</p>
			{/if}
			<div class="row">
				<span class="type-label">Show after idle</span>
				<div class="segmented">
					{#each [0, 5, 10, 30] as m (m)}
						<button
							type="button"
							class="seg"
							class:on={family.config.screensaver.idleMinutes === m}
							onclick={() => {
								family.config.screensaver.idleMinutes = m;
								persist();
							}}>{m === 0 ? 'Off' : m + 'm'}</button
						>
					{/each}
				</div>
			</div>
		</div>
	</section>
</div>

<style>
	.sleep-page {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding-top: var(--space-2);
		max-width: 680px;
	}
	.page-title {
		color: var(--color-text-primary);
	}
	.card {
		background: var(--color-surface);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-card);
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.status {
		flex-direction: row;
		align-items: center;
		gap: var(--space-4);
	}
	.status .icon {
		display: grid;
		place-items: center;
		width: 60px;
		height: 60px;
		border-radius: var(--radius-pill);
		background: var(--color-accent-gold);
		color: #5a4200;
		flex: none;
	}
	.status.asleep .icon {
		background: #1a1a2e;
		color: #cfd8ff;
	}
	.status > div:nth-child(2) {
		flex: 1;
	}
	.sub {
		color: var(--color-text-secondary);
	}
	.sleepnow {
		padding: 11px 18px;
		border-radius: var(--radius-pill);
		background: var(--color-text-primary);
		color: var(--color-surface);
		font-weight: var(--weight-semibold);
	}
	.cardhead {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.rowset {
		display: flex;
		flex-direction: column;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 0;
		border-bottom: 1px solid var(--color-border-hairline);
	}
	.row:last-child {
		border-bottom: none;
	}
	.views-row {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: 12px 0;
		border-bottom: 1px solid var(--color-border-hairline);
	}
	.view-options {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
		gap: var(--space-2);
	}
	.view-option {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: 10px 12px;
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
		color: var(--color-text-primary);
	}
	.view-option input {
		width: 18px;
		height: 18px;
		accent-color: var(--color-text-primary);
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
	.segmented {
		display: flex;
		gap: 4px;
		padding: 3px;
		background: var(--color-surface-elevated);
		border-radius: var(--radius-pill);
	}
	.seg {
		padding: 6px 14px;
		border-radius: var(--radius-pill);
		font-weight: var(--weight-medium);
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}
	.seg.on {
		background: var(--color-surface);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-card);
	}
	.times {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	.timeinput {
		padding: 6px 10px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface);
		color: var(--color-text-primary);
		font-variant-numeric: tabular-nums;
	}
	.dash {
		color: var(--color-text-tertiary);
	}
	.disabledrow {
		opacity: 0.45;
	}
	.tvnote {
		margin-top: calc(-1 * var(--space-2));
	}
</style>
