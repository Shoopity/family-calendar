<script lang="ts">
	import { family } from '$lib/stores/family.svelte';
	import type { CalendarBackgroundImage } from '$lib/config';
	import {
		getCalendarBackgroundForMonth,
		getCalendarBackgroundImageUrl
	} from '$lib/calendarBackground';
	import { X } from 'lucide-svelte';

	let { onChange }: { onChange: () => void } = $props();

	const months = Array.from({ length: 12 }, (_, index) => ({
		key: String(index + 1),
		name: new Date(2024, index, 1).toLocaleDateString(undefined, { month: 'long' })
	}));
	let defaultUrlDraft = $state('');
	let monthUrlDrafts = $state<Record<string, string>>({});
	let urlError = $state('');
	let photoTarget = $state<string | null>(null);
	const defaultImageUrl = $derived(
		getCalendarBackgroundImageUrl(family.config.calendarBackground.defaultImage, family.photoIds)
	);

	$effect(() => {
		const prefs = family.config.calendarBackground;
		defaultUrlDraft = prefs.defaultImage?.type === 'url' ? prefs.defaultImage.url : '';
		monthUrlDrafts = Object.fromEntries(
			months.map(({ key }) => [
				key,
				prefs.monthlyImages[key]?.type === 'url' ? prefs.monthlyImages[key].url : ''
			])
		);
	});

	function monthImageUrl(key: string): string | null {
		const monthNumber = Number(key);
		const image = getCalendarBackgroundForMonth(
			family.config.calendarBackground,
			monthNumber,
			family.photoIds
		);
		return getCalendarBackgroundImageUrl(image, family.photoIds);
	}

	function usePhoto(target: string, photoId: number) {
		const image: CalendarBackgroundImage = { type: 'photo', photoId };
		if (target === 'default') {
			family.config.calendarBackground.defaultImage = image;
		} else {
			family.config.calendarBackground.monthlyImages[target] = image;
		}
		urlError = '';
		photoTarget = null;
		onChange();
	}

	function useUrl(target: string) {
		const draft = target === 'default' ? defaultUrlDraft : (monthUrlDrafts[target] ?? '');
		let url: URL;
		try {
			url = new URL(draft.trim());
		} catch {
			urlError = 'Enter a direct HTTPS image URL.';
			return;
		}
		if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
			urlError = 'Enter a direct HTTPS image URL.';
			return;
		}
		const image: CalendarBackgroundImage = { type: 'url', url: url.href };
		if (target === 'default') {
			family.config.calendarBackground.defaultImage = image;
		} else {
			family.config.calendarBackground.monthlyImages[target] = image;
		}
		urlError = '';
		onChange();
	}

	function useDefault(key: string) {
		delete family.config.calendarBackground.monthlyImages[key];
		monthUrlDrafts[key] = '';
		urlError = '';
		onChange();
	}

	function clearDefault() {
		family.config.calendarBackground.defaultImage = null;
		defaultUrlDraft = '';
		urlError = '';
		onChange();
	}
</script>

<div class="background-settings">
	<div class="default-setting">
		<div class="preview default-preview">
			{#if defaultImageUrl}
				<img src={defaultImageUrl} alt="Default calendar background preview" />
			{:else}
				<span>No default photo</span>
			{/if}
		</div>
		<div class="image-controls">
			<h3 class="type-label">Default photo</h3>
			<p class="type-caption sub">Used for months without their own photo.</p>
			<div class="actions">
				<button type="button" class="btn" onclick={() => (photoTarget = 'default')}>
					Choose uploaded photo
				</button>
				<button type="button" class="btn secondary" onclick={clearDefault}>Clear default</button>
			</div>
			<label class="url-control">
				<span class="type-caption">Or paste a direct HTTPS image URL</span>
				<div class="url-row">
					<input
						type="url"
						placeholder="https://example.com/photo.jpg"
						bind:value={defaultUrlDraft}
					/>
					<button type="button" class="btn" onclick={() => useUrl('default')}>Use URL</button>
				</div>
			</label>
		</div>
	</div>

	{#if urlError}<p class="type-caption error">{urlError}</p>{/if}

	<div class="month-list">
		{#each months as month (month.key)}
			{@const assigned = family.config.calendarBackground.monthlyImages[month.key]}
			{@const previewUrl = monthImageUrl(month.key)}
			<div class="month-setting">
				<div class="month-heading">
					<h3 class="type-label">{month.name}</h3>
					<span class="type-caption sub">{assigned ? 'Custom photo' : 'Using default'}</span>
				</div>
				<div class="preview month-preview">
					{#if previewUrl}
						<img src={previewUrl} alt="{month.name} calendar background preview" />
					{:else}
						<span>No photo</span>
					{/if}
				</div>
				<div class="month-controls">
					<div class="actions">
						<button type="button" class="btn" onclick={() => (photoTarget = month.key)}
							>Choose photo</button
						>
						<button
							type="button"
							class="btn secondary"
							disabled={!assigned}
							onclick={() => useDefault(month.key)}>Use default</button
						>
					</div>
					<label class="url-control">
						<span class="type-caption">Or direct HTTPS image URL</span>
						<div class="url-row">
							<input
								type="url"
								placeholder="https://example.com/photo.jpg"
								bind:value={monthUrlDrafts[month.key]}
							/>
							<button type="button" class="btn" onclick={() => useUrl(month.key)}>Use URL</button>
						</div>
					</label>
				</div>
			</div>
		{/each}
	</div>

	{#if photoTarget !== null}
		<div
			class="picker-scrim"
			role="button"
			tabindex="-1"
			aria-label="Close photo picker"
			onclick={() => (photoTarget = null)}
			onkeydown={(event) => event.key === 'Escape' && (photoTarget = null)}
		></div>
		<div class="picker" role="dialog" aria-modal="true" aria-label="Choose an uploaded photo">
			<header>
				<h2 class="type-heading">Choose an uploaded photo</h2>
				<button type="button" class="close" aria-label="Close" onclick={() => (photoTarget = null)}>
					<X size={20} />
				</button>
			</header>
			{#if family.photoIds.length}
				<div class="photo-grid">
					{#each family.photoIds as id (id)}
						<button
							type="button"
							class="photo-choice"
							aria-label="Use uploaded photo {id}"
							onclick={() => usePhoto(photoTarget!, id)}
						>
							<img src="/media/photo/{id}" alt="" />
						</button>
					{/each}
				</div>
			{:else}
				<p class="type-body sub">
					No uploaded photos yet. Add photos in <a href="/photos">Photos</a>, then choose one here.
				</p>
			{/if}
		</div>
	{/if}
</div>

<style>
	.background-settings {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.default-setting,
	.month-setting {
		display: grid;
		grid-template-columns: minmax(140px, 220px) minmax(0, 1fr);
		gap: var(--space-4);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--color-border-hairline);
	}
	.default-setting {
		padding-top: 0;
	}
	.month-list {
		display: flex;
		flex-direction: column;
	}
	.month-heading {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-2);
		grid-column: 1 / -1;
	}
	.month-setting {
		grid-template-columns: minmax(140px, 220px) minmax(0, 1fr);
	}
	.month-setting .month-heading {
		grid-column: 1 / -1;
	}
	.preview {
		display: grid;
		place-items: center;
		min-height: 100px;
		overflow: hidden;
		border-radius: var(--radius-md);
		background:
			linear-gradient(135deg, var(--color-surface-elevated), var(--color-surface)),
			var(--color-surface);
		color: var(--color-text-tertiary);
		font-size: var(--text-sm);
	}
	.default-preview {
		min-height: 150px;
	}
	.preview img {
		display: block;
		width: 100%;
		height: 100%;
		min-height: inherit;
		max-height: 180px;
		object-fit: cover;
	}
	.image-controls,
	.month-controls {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		min-width: 0;
	}
	.sub {
		color: var(--color-text-secondary);
	}
	.actions,
	.url-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}
	.btn {
		padding: 9px 13px;
		border-radius: var(--radius-pill);
		background: var(--color-text-primary);
		color: var(--color-surface);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.btn.secondary {
		background: var(--color-surface-elevated);
		color: var(--color-text-primary);
	}
	.btn:disabled {
		opacity: 0.45;
	}
	.url-control {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.url-row input {
		flex: 1;
		min-width: 180px;
		padding: 9px 12px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text-primary);
	}
	.error {
		color: var(--color-accent-warning);
	}
	.picker-scrim {
		position: fixed;
		inset: 0;
		z-index: 300;
		background: rgba(0, 0, 0, 0.45);
	}
	.picker {
		position: fixed;
		z-index: 301;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		width: min(760px, calc(100vw - 32px));
		max-height: min(80vh, 720px);
		overflow-y: auto;
		padding: var(--space-5);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		box-shadow: var(--shadow-float);
	}
	.picker header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}
	.close {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: var(--radius-pill);
	}
	.photo-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
		gap: var(--space-3);
	}
	.photo-choice {
		aspect-ratio: 1;
		overflow: hidden;
		border: 3px solid transparent;
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
	}
	.photo-choice:focus-visible {
		border-color: var(--color-text-primary);
	}
	.photo-choice img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	@media (max-width: 600px) {
		.default-setting,
		.month-setting {
			grid-template-columns: minmax(0, 1fr);
		}
		.month-heading {
			grid-column: auto;
		}
	}
</style>
