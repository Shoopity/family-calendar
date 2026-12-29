<script lang="ts">
	import { onMount } from 'svelte';
	import { Pencil, Plus, Settings, Trash2, X } from 'lucide-svelte';
	import { family } from '$lib/stores/family.svelte';
	import PinPad from './PinPad.svelte';

	let {
		profileList,
		timezone
	}: { profileList?: Array<{ id: number; name: string }>; timezone?: string } = $props();

	interface Chore {
		id: number;
		name: string;
		icon: string;
		starReward: number;
		frequency: 'once' | 'daily' | 'weekly';
		dueTime?: string;
		dueWeekday?: number;
		dueDate?: string;
		assignedTo?: number;
		claimedAt?: number;
		completed: boolean;
		completedAt?: number;
		completedBy?: number;
		deadlineAt?: number;
		overdue: boolean;
		starsOnCompletion: number;
		completionStarsAwarded?: number | null;
		completionRecordId?: number;
	}

	type ChoreFields = Pick<
		Chore,
		'name' | 'icon' | 'starReward' | 'frequency' | 'dueTime' | 'dueWeekday' | 'dueDate'
	>;

	const emptyChore = (): ChoreFields => ({
		name: '',
		icon: '🎯',
		starReward: 10,
		frequency: 'daily',
		dueTime: '',
		dueWeekday: 0,
		dueDate: ''
	});

	let chores = $state<Chore[]>([]);
	let loading = $state(true);
	let saving = $state(false);
	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let showSettings = $state(false);
	let editingId = $state<number | null>(null);
	let choreForm = $state<ChoreFields>(emptyChore());
	let claimSelections = $state<Record<number, number | ''>>({});
	let unclaimTarget = $state<number | null>(null);
	let undoTarget = $state<number | null>(null);
	let pinLoading = $state(false);
	let pinConfigured = $state(false);
	let pinError = $state('Incorrect parental PIN. Try again.');
	let historyOpen = $state(false);
	let historyLoading = $state(false);
	let historyData = $state<{
		records: Array<{
			id: number;
			choreId: number;
			choreName: string;
			profileId: number;
			completedAt: number;
			starsAwarded: number | null;
			reversedAt?: number;
		}>;
		totals: {
			household: { completed: number; starsEarned: number };
			profiles: Record<number, { completed: number; starsEarned: number }>;
		};
	} | null>(null);

	const profiles = $derived(profileList ?? family.data.profiles ?? []);
	const homeTimezone = $derived(timezone ?? family.data.timezone ?? 'UTC');
	const availableChores = $derived(
		chores.filter((chore) => !chore.completed && chore.assignedTo === undefined)
	);
	const claimedChores = $derived(
		chores.filter((chore) => !chore.completed && chore.assignedTo !== undefined)
	);
	const completedChores = $derived(chores.filter((chore) => chore.completed));

	function profileName(profileId: number | undefined): string {
		return profiles.find((profile) => profile.id === profileId)?.name ?? 'Unknown family member';
	}

	async function responseMessage(response: Response, fallback: string): Promise<string> {
		const body = await response.json().catch(() => null);
		return typeof body?.message === 'string' ? body.message : fallback;
	}

	onMount(() => {
		void loadChores();
		const timer = setInterval(() => void loadChores(), 30_000);
		return () => clearInterval(timer);
	});

	async function loadChores() {
		loading = true;
		try {
			const response = await fetch('/api/chores');
			if (!response.ok) throw new Error(await responseMessage(response, 'Could not load chores.'));
			chores = await response.json();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not load chores.';
		} finally {
			loading = false;
		}
	}

	function startAdd() {
		editingId = null;
		choreForm = emptyChore();
		error = null;
		showSettings = true;
	}

	function startEdit(chore: Chore) {
		editingId = chore.id;
		choreForm = {
			name: chore.name,
			icon: chore.icon,
			starReward: chore.starReward,
			frequency: chore.frequency,
			dueTime: chore.dueTime ?? '',
			dueWeekday: chore.dueWeekday ?? 0,
			dueDate: chore.dueDate ?? ''
		};
		error = null;
		showSettings = true;
	}

	async function saveChore() {
		if (!choreForm.name.trim() || saving) return;
		saving = true;
		error = null;
		try {
			const response = await fetch(
				editingId === null ? '/api/chores' : `/api/chores/${editingId}`,
				{
					method: editingId === null ? 'POST' : 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(choreForm)
				}
			);
			if (!response.ok) throw new Error(await responseMessage(response, 'Could not save chore.'));
			showSettings = false;
			notice = editingId === null ? 'Chore added.' : 'Chore updated.';
			await loadChores();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not save chore.';
		} finally {
			saving = false;
		}
	}

	async function claimChore(choreId: number) {
		const profileId = claimSelections[choreId];
		if (typeof profileId !== 'number') {
			error = 'Choose a family member before claiming this chore.';
			return;
		}
		error = null;
		try {
			const response = await fetch(`/api/chores/${choreId}/claim`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ profileId })
			});
			if (!response.ok) throw new Error(await responseMessage(response, 'Could not claim chore.'));
			notice = `${profileName(profileId)} claimed the chore.`;
			await loadChores();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not claim chore.';
			await loadChores();
		}
	}

	async function beginUnclaim(choreId: number) {
		await beginPinAction('unclaim', choreId);
	}

	async function beginUndo(choreId: number) {
		await beginPinAction('undo', choreId);
	}

	async function beginPinAction(action: 'unclaim' | 'undo', choreId: number) {
		unclaimTarget = action === 'unclaim' ? choreId : null;
		undoTarget = action === 'undo' ? choreId : null;
		pinLoading = true;
		error = null;
		pinError = 'Incorrect parental PIN. Try again.';
		try {
			const response = await fetch('/api/pin');
			if (!response.ok)
				throw new Error(await responseMessage(response, 'Could not check parental PIN.'));
			pinConfigured = (await response.json()).pinSet === true;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not check parental PIN.';
			unclaimTarget = null;
			undoTarget = null;
		} finally {
			pinLoading = false;
		}
	}

	async function confirmUnclaim(pin: string): Promise<boolean> {
		if (unclaimTarget === null) return false;
		try {
			const response = await fetch(`/api/chores/${unclaimTarget}/unclaim`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ pin })
			});
			if (!response.ok) {
				pinError = await responseMessage(response, 'Could not unclaim chore.');
				return false;
			}
			unclaimTarget = null;
			notice = 'Chore unclaimed with parental approval.';
			await loadChores();
			return true;
		} catch (cause) {
			pinError = cause instanceof Error ? cause.message : 'Could not unclaim chore.';
			return false;
		}
	}

	async function confirmUndo(pin: string): Promise<boolean> {
		if (undoTarget === null) return false;
		try {
			const response = await fetch(`/api/chores/${undoTarget}/undo`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ pin })
			});
			if (!response.ok) {
				pinError = await responseMessage(response, 'Could not undo completion.');
				return false;
			}
			undoTarget = null;
			notice = 'Completion reversed and the original claim restored.';
			await loadChores();
			if (historyOpen) await loadHistory();
			return true;
		} catch (cause) {
			pinError = cause instanceof Error ? cause.message : 'Could not undo completion.';
			return false;
		}
	}

	async function loadHistory() {
		historyLoading = true;
		try {
			const response = await fetch('/api/chores/history');
			if (!response.ok)
				throw new Error(await responseMessage(response, 'Could not load chore history.'));
			historyData = await response.json();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not load chore history.';
		} finally {
			historyLoading = false;
		}
	}

	async function toggleHistory() {
		historyOpen = !historyOpen;
		if (historyOpen) await loadHistory();
	}

	function formatDeadline(timestamp: number | undefined): string {
		if (timestamp === undefined) return 'No deadline';
		return new Intl.DateTimeFormat(undefined, {
			timeZone: homeTimezone,
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		}).format(timestamp * 1000);
	}

	function formatHistoryTime(timestamp: number): string {
		return new Intl.DateTimeFormat(undefined, {
			timeZone: homeTimezone,
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		}).format(timestamp * 1000);
	}

	function dueScheduleLabel(chore: Chore): string | undefined {
		if (chore.frequency === 'weekly' && chore.dueWeekday !== undefined) {
			const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
			return `Every ${days[chore.dueWeekday]}${chore.dueTime ? ` at ${chore.dueTime}` : ''}`;
		}
		if (chore.frequency === 'once' && chore.dueDate) {
			return `Due ${chore.dueDate}${chore.dueTime ? ` at ${chore.dueTime}` : ''}`;
		}
		if (chore.frequency === 'daily' && chore.dueTime) return `Due daily at ${chore.dueTime}`;
		return undefined;
	}

	async function completeChore(choreId: number) {
		error = null;
		try {
			const response = await fetch(`/api/chores/${choreId}/complete`, { method: 'POST' });
			if (!response.ok)
				throw new Error(await responseMessage(response, 'Could not complete chore.'));
			const result = await response.json();
			notice = `Completed! +${result.starsAwarded} stars for ${profileName(result.chore.completedBy)}.`;
			await loadChores();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not complete chore.';
			await loadChores();
		}
	}

	async function deleteChore(choreId: number) {
		if (!confirm('Delete this chore?')) return;
		error = null;
		try {
			const response = await fetch(`/api/chores/${choreId}`, { method: 'DELETE' });
			if (!response.ok) throw new Error(await responseMessage(response, 'Could not delete chore.'));
			await loadChores();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not delete chore.';
		}
	}
</script>

<div class="board">
	<div class="header">
		<div>
			<h2>📋 Chores</h2>
			<p class="subtitle">Claim a chore for a family member, then mark it done.</p>
		</div>
		<div class="header-actions">
			<button class="secondary-btn history-btn" type="button" onclick={toggleHistory}>
				{historyOpen ? 'Hide history' : 'Chore history'}
			</button>
			<button class="secondary-btn add-chore-btn" type="button" onclick={startAdd}
				><Plus size={18} /> Add chore</button
			>
			<button class="settings-btn" type="button" aria-label="Add chore" onclick={startAdd}>
				<Settings size={20} />
			</button>
		</div>
	</div>

	{#if showSettings}
		<form
			class="settings-panel"
			onsubmit={(event) => {
				event.preventDefault();
				saveChore();
			}}
		>
			<div class="form-heading">
				<h3>{editingId === null ? 'Add chore' : 'Edit chore'}</h3>
				<button
					class="icon-btn"
					type="button"
					aria-label="Close form"
					onclick={() => (showSettings = false)}
				>
					<X size={18} />
				</button>
			</div>
			<label>
				<span>Chore name</span>
				<input type="text" bind:value={choreForm.name} maxlength="120" required />
			</label>
			<div class="form-row">
				<label>
					<span>Icon</span>
					<input type="text" bind:value={choreForm.icon} maxlength="8" />
				</label>
				<label>
					<span>Star reward</span>
					<input type="number" bind:value={choreForm.starReward} min="1" max="100" required />
				</label>
			</div>
			<div class="form-row">
				<label>
					<span>Frequency</span>
					<select bind:value={choreForm.frequency}>
						<option value="once">Once</option>
						<option value="daily">Daily</option>
						<option value="weekly">Weekly</option>
					</select>
				</label>
				<label>
					<span>Due time (optional)</span>
					<input type="time" bind:value={choreForm.dueTime} />
				</label>
			</div>
			{#if choreForm.frequency === 'weekly'}
				<label>
					<span>Due weekday</span>
					<select bind:value={choreForm.dueWeekday}>
						<option value={0}>Sunday</option>
						<option value={1}>Monday</option>
						<option value={2}>Tuesday</option>
						<option value={3}>Wednesday</option>
						<option value={4}>Thursday</option>
						<option value={5}>Friday</option>
						<option value={6}>Saturday</option>
					</select>
				</label>
			{/if}
			{#if choreForm.frequency === 'once'}
				<label>
					<span>Due date (optional)</span>
					<input type="date" bind:value={choreForm.dueDate} required={!!choreForm.dueTime} />
				</label>
			{/if}
			<div class="form-actions">
				<button class="primary-btn" type="submit" disabled={saving}>
					{saving ? 'Saving…' : editingId === null ? 'Add chore' : 'Save changes'}
				</button>
				<button class="text-btn" type="button" onclick={() => (showSettings = false)}>Cancel</button
				>
			</div>
		</form>
	{/if}

	{#if error}<p class="message error" role="alert">{error}</p>{/if}
	{#if notice}<p class="message notice" role="status">{notice}</p>{/if}
	{#if loading}<p class="loading">Loading chores…</p>{/if}

	<div class="sections">
		<section class="chore-section">
			<h3>Available <span>{availableChores.length}</span></h3>
			{#if availableChores.length === 0}<p class="empty">No available chores.</p>{/if}
			<div class="chores-grid">
				{#each availableChores as chore (chore.id)}
					<article class="chore-card">
						<div class="chore-info">
							<span class="icon">{chore.icon}</span>
							<div class="name-block">
								<strong>{chore.name}</strong>
								<span class="meta">⭐ {chore.starReward} · {chore.frequency}</span>
								{#if dueScheduleLabel(chore)}
									<span class="meta">{dueScheduleLabel(chore)}</span>
								{/if}
								{#if chore.deadlineAt}<span class="meta"
										>Due {formatDeadline(chore.deadlineAt)}</span
									>{/if}
							</div>
							<button
								class="icon-btn"
								type="button"
								aria-label="Edit {chore.name}"
								onclick={() => startEdit(chore)}
							>
								<Pencil size={17} />
							</button>
						</div>
						<div class="chore-actions">
							<select
								aria-label="Choose who will claim {chore.name}"
								value={claimSelections[chore.id] ?? ''}
								onchange={(event) =>
									(claimSelections[chore.id] = event.currentTarget.value
										? Number(event.currentTarget.value)
										: '')}
							>
								<option value="">Choose family member…</option>
								{#each profiles as profile (profile.id)}
									<option value={profile.id}>{profile.name}</option>
								{/each}
							</select>
							<button
								class="primary-btn"
								type="button"
								disabled={typeof claimSelections[chore.id] !== 'number'}
								onclick={() => claimChore(chore.id)}
							>
								Claim
							</button>
							<button
								class="delete-btn"
								type="button"
								aria-label="Delete {chore.name}"
								onclick={() => deleteChore(chore.id)}
							>
								<Trash2 size={18} />
							</button>
						</div>
					</article>
				{/each}
			</div>
		</section>

		<section class="chore-section">
			<h3>Claimed <span>{claimedChores.length}</span></h3>
			{#if claimedChores.length === 0}<p class="empty">No chores are currently claimed.</p>{/if}
			<div class="chores-grid">
				{#each claimedChores as chore (chore.id)}
					<article class="chore-card claimed">
						<div class="chore-info">
							<span class="icon">{chore.icon}</span>
							<div class="name-block">
								<strong>{chore.name}</strong>
								<span class="meta"
									>Claimed by {profileName(chore.assignedTo)} · ⭐ {chore.starsOnCompletion}{chore.overdue
										? ' overdue reward'
										: ''}</span
								>
								{#if dueScheduleLabel(chore)}
									<span class="meta">{dueScheduleLabel(chore)}</span>
								{/if}
								{#if chore.deadlineAt}
									<span class:overdue={chore.overdue} class="meta">
										{chore.overdue ? 'Overdue · ' : 'Due '}{formatDeadline(chore.deadlineAt)}
									</span>
								{/if}
							</div>
							<button
								class="icon-btn"
								type="button"
								aria-label="Edit {chore.name}"
								onclick={() => startEdit(chore)}
							>
								<Pencil size={17} />
							</button>
						</div>
						<div class="chore-actions">
							<button
								class="primary-btn complete-btn"
								type="button"
								onclick={() => completeChore(chore.id)}>Mark done</button
							>
							<button
								class="secondary-btn unclaim-btn"
								type="button"
								onclick={() => beginUnclaim(chore.id)}>Unclaim</button
							>
							<button
								class="delete-btn"
								type="button"
								aria-label="Delete {chore.name}"
								onclick={() => deleteChore(chore.id)}
							>
								<Trash2 size={18} />
							</button>
						</div>
					</article>
				{/each}
			</div>
		</section>

		<section class="chore-section">
			<h3>Completed <span>{completedChores.length}</span></h3>
			{#if completedChores.length === 0}<p class="empty">No completed chores yet.</p>{/if}
			<div class="chores-grid">
				{#each completedChores as chore (chore.id)}
					<article class="chore-card completed">
						<div class="chore-info">
							<span class="icon">{chore.icon}</span>
							<div class="name-block">
								<strong>{chore.name}</strong>
								<span class="meta"
									>Completed by {profileName(chore.completedBy ?? chore.assignedTo)} ·
									{#if chore.completionStarsAwarded === null}
										award unknown
									{:else}
										⭐ {chore.completionStarsAwarded ?? chore.starReward}
									{/if}
								</span>
							</div>
							<button
								class="icon-btn"
								type="button"
								aria-label="Edit {chore.name}"
								onclick={() => startEdit(chore)}
							>
								<Pencil size={17} />
							</button>
							<button
								class="delete-btn"
								type="button"
								aria-label="Delete {chore.name}"
								onclick={() => deleteChore(chore.id)}
							>
								<Trash2 size={18} />
							</button>
						</div>
						<div class="chore-actions">
							<button
								class="secondary-btn undo-btn"
								type="button"
								onclick={() => beginUndo(chore.id)}
							>
								Undo completion
							</button>
						</div>
					</article>
				{/each}
			</div>
		</section>
	</div>
	{#if historyOpen}
		<section class="history-panel" aria-label="Chore history">
			<div class="form-heading">
				<h3>Lifetime chore history</h3>
				<button class="text-btn" type="button" onclick={loadHistory}>Refresh</button>
			</div>
			{#if historyLoading}
				<p class="empty">Loading history…</p>
			{:else if historyData}
				<p class="history-total">
					Household: {historyData.totals.household.completed} completions · ⭐ {historyData.totals
						.household.starsEarned} net stars
				</p>
				<div class="history-profiles">
					{#each profiles as profile (profile.id)}
						<p>
							{profile.name}: {historyData.totals.profiles[profile.id]?.completed ?? 0} completions ·
							⭐ {historyData.totals.profiles[profile.id]?.starsEarned ?? 0}
						</p>
					{/each}
				</div>
				{#if historyData.records.length === 0}<p class="empty">
						No saved completion history yet.
					</p>{/if}
				<ul class="history-list">
					{#each historyData.records as record (record.id)}
						<li>
							<span
								><strong>{record.choreName}</strong> · {profileName(record.profileId)} · {formatHistoryTime(
									record.completedAt
								)}</span
							>
							<span>
								{#if record.starsAwarded === null}
									Award unknown
								{:else}
									{record.reversedAt ? 'Undone' : `+${record.starsAwarded} stars`}
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
</div>

{#if unclaimTarget !== null || undoTarget !== null}
	<div
		class="modal-backdrop"
		role="presentation"
		onclick={(event) => {
			if (event.target === event.currentTarget) {
				unclaimTarget = null;
				undoTarget = null;
			}
		}}
	>
		<dialog open class="pin-modal" aria-modal="true" aria-labelledby="unclaim-title">
			<button
				class="icon-btn modal-close"
				type="button"
				aria-label="Cancel unclaim"
				onclick={() => {
					unclaimTarget = null;
					undoTarget = null;
				}}
			>
				<X size={18} />
			</button>
			{#if pinLoading}
				<p class="loading">Checking parental PIN…</p>
			{:else if !pinConfigured}
				<h2 id="unclaim-title">Parental PIN required</h2>
				<p>Set a parental PIN in Settings &gt; Parental lock before unclaiming chores.</p>
				<a class="primary-btn" href="/settings">Open Settings</a>
			{:else}
				<h2 id="unclaim-title">
					{undoTarget !== null ? 'Confirm undo completion' : 'Confirm unclaim'}
				</h2>
				<p>
					This {undoTarget !== null ? 'correction' : 'release'} will be recorded in chore activity.
				</p>
				<PinPad
					title="Parental approval"
					subtitle={undoTarget !== null
						? 'Enter the parental PIN to reverse the award'
						: 'Enter the parental PIN to release this chore'}
					errorMessage={pinError}
					onComplete={undoTarget !== null ? confirmUndo : confirmUnclaim}
				/>
			{/if}
		</dialog>
	</div>
{/if}

<style>
	.board {
		padding: var(--space-4);
		background: white;
		border-radius: var(--radius-lg);
	}

	.header,
	.header-actions,
	.form-heading,
	.form-actions,
	.chore-info,
	.chore-actions {
		display: flex;
		align-items: center;
	}

	.header,
	.form-heading {
		justify-content: space-between;
		gap: var(--space-3);
	}

	.header {
		margin-bottom: var(--space-4);
	}

	h2,
	h3,
	p {
		margin-top: 0;
	}

	.header h2 {
		margin-bottom: 4px;
		font-size: var(--text-xl);
		text-transform: uppercase;
	}

	.subtitle,
	.meta,
	.empty {
		margin-bottom: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}

	.header-actions {
		gap: var(--space-2);
	}

	.settings-btn {
		display: none;
	}

	.settings-panel {
		margin-bottom: var(--space-4);
		padding: var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.settings-panel h3 {
		margin: 0;
	}

	label {
		display: flex;
		flex-direction: column;
		gap: 6px;
		flex: 1;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}

	input,
	select {
		min-width: 0;
		min-height: 46px;
		padding: 8px 12px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		background: white;
		color: var(--color-text-primary);
		font: inherit;
	}

	.form-row {
		display: flex;
		gap: var(--space-3);
	}

	.form-actions {
		gap: var(--space-2);
	}

	.primary-btn,
	.secondary-btn,
	.text-btn,
	.delete-btn,
	.icon-btn {
		min-height: 48px;
		border: 0;
		border-radius: var(--radius-sm);
		cursor: pointer;
		font: inherit;
		font-weight: var(--weight-semibold);
	}

	.primary-btn,
	.secondary-btn,
	.text-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 10px 16px;
		text-decoration: none;
	}

	.primary-btn {
		background: var(--color-text-primary);
		color: white;
	}

	.primary-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.secondary-btn,
	.text-btn {
		background: var(--color-surface-elevated);
		color: var(--color-text-primary);
	}

	.complete-btn {
		background: #2e7d32;
	}

	.unclaim-btn {
		background: #fff3e0;
		color: #8a4b08;
	}

	.icon-btn,
	.delete-btn {
		display: grid;
		flex: none;
		place-items: center;
		width: 48px;
		padding: 0;
		background: transparent;
		color: var(--color-text-secondary);
	}

	.loading,
	.message,
	.empty {
		padding: var(--space-3);
		text-align: center;
	}

	.message {
		border-radius: var(--radius-sm);
	}

	.error {
		background: rgba(255, 59, 48, 0.1);
		color: #b42318;
	}

	.notice {
		background: #e8f5e9;
		color: #27632a;
	}

	.sections {
		display: grid;
		gap: var(--space-5);
	}

	.history-panel {
		margin-top: var(--space-5);
		padding: var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
	}

	.history-panel h3 {
		margin: 0;
	}

	.history-total {
		font-weight: var(--weight-semibold);
	}

	.history-profiles {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-4);
		color: var(--color-text-secondary);
	}

	.history-profiles p {
		margin: 0 0 var(--space-2);
	}

	.history-list {
		display: grid;
		gap: 8px;
		padding-left: 20px;
	}

	.history-list li {
		display: flex;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.overdue {
		color: #b42318;
		font-weight: var(--weight-semibold);
	}

	.undo-btn {
		width: 100%;
	}

	.chore-section > h3 {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: var(--space-2);
		font-size: var(--text-base);
	}

	.chore-section > h3 span {
		display: inline-grid;
		place-items: center;
		min-width: 28px;
		height: 28px;
		padding: 0 7px;
		border-radius: var(--radius-pill);
		background: var(--color-surface-elevated);
		font-size: var(--text-sm);
	}

	.chores-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr));
		gap: var(--space-2);
	}

	.chore-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: #fff;
	}

	.chore-card.claimed {
		background: #fffaf0;
	}

	.chore-card.completed {
		background: #f0f7f0;
	}

	.chore-info {
		gap: var(--space-2);
		min-width: 0;
	}

	.icon {
		flex: none;
		font-size: 26px;
	}

	.name-block {
		display: flex;
		flex: 1;
		min-width: 0;
		flex-direction: column;
		gap: 4px;
	}

	.name-block strong {
		overflow-wrap: anywhere;
		color: var(--color-text-primary);
	}

	.chore-actions {
		gap: 8px;
	}

	.chore-actions select {
		flex: 1;
		width: 1px;
	}

	.chore-actions .primary-btn,
	.chore-actions .secondary-btn {
		flex: 1;
	}

	.delete-btn {
		color: #9c3935;
	}

	.modal-backdrop {
		position: fixed;
		inset: 0;
		z-index: 10000;
		display: grid;
		place-items: center;
		overflow-y: auto;
		padding: 16px;
		background: rgba(0, 0, 0, 0.55);
	}

	.pin-modal {
		position: relative;
		width: min(100%, 420px);
		padding: var(--space-5);
		border-radius: var(--radius-lg);
		background: white;
		text-align: center;
	}

	.pin-modal h2 {
		margin: 0 40px var(--space-2);
		font-size: var(--text-lg);
	}

	.pin-modal p {
		color: var(--color-text-secondary);
	}

	.modal-close {
		position: absolute;
		top: 8px;
		right: 8px;
	}

	@media (max-width: 520px) {
		.board {
			padding: var(--space-3);
		}

		.header-actions > .add-chore-btn {
			display: none;
		}

		.history-btn {
			padding: 8px;
			font-size: var(--text-sm);
		}

		.settings-btn {
			display: grid;
		}

		.chore-actions {
			flex-wrap: wrap;
		}

		.chore-actions select {
			flex-basis: 100%;
		}

		.form-row {
			flex-direction: column;
		}
	}
</style>
