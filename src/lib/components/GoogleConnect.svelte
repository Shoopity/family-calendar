<script lang="ts">
	import { page } from '$app/state';
	/** The dashboard's active Google account; switching replaces its cached Google calendars. */
	import { RefreshCw, Link2, Link2Off } from 'lucide-svelte';
	import GoogleCredentialsForm from './GoogleCredentialsForm.svelte';

	type Status = {
		configured: boolean;
		connected: boolean;
		account: string | null;
		allConnections?: Array<{
			profileId: number | null;
			accountEmail: string | null;
			needsReconnect?: boolean;
		}>;
	};
	type GoogleCalendarOption = {
		id: number;
		googleId: string;
		name: string;
		primary: boolean;
		selected: boolean;
		writable: boolean;
	};
	type CalendarSelectionGroup = {
		profileId: number | null;
		accountEmail: string | null;
		calendars: GoogleCalendarOption[];
		error?: string;
		needsReconnect?: boolean;
	};

	let status = $state<Status | null>(null);
	let calendarSelectionGroups = $state<CalendarSelectionGroup[]>([]);
	let connecting = $state(false);
	let loadingCalendars = $state(false);
	let savingSelections = $state(false);
	let message = $state('');
	let syncing = $state(false);
	let selectionSaveQueue: Promise<void> = Promise.resolve();
	let pendingSelectionSaves = 0;
	let statusLoadGeneration = 0;
	// Credentials can be present but wrong, so this has to be reachable when
	// configured — not only when nothing is set at all.
	let showCreds = $state(false);

	async function fetchWithTimeout(url: string, timeoutMs = 12_000): Promise<Response> {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), timeoutMs);
		try {
			return await fetch(url, { signal: controller.signal });
		} finally {
			clearTimeout(timeout);
		}
	}

	async function loadStatus() {
		const generation = ++statusLoadGeneration;
		message = '';
		try {
			const res = await fetchWithTimeout('/api/google/status');
			if (!res.ok) throw new Error('Could not load Google account status.');
			const loadedStatus = (await res.json()) as Status;
			if (generation !== statusLoadGeneration) return;
			status = loadedStatus;
			const connections =
				loadedStatus.allConnections ??
				(loadedStatus.connected ? [{ profileId: null, accountEmail: loadedStatus.account }] : []);
			loadingCalendars = connections.length > 0;
			const groups = await Promise.all(
				connections.map(async (connection) => {
					const query = connection.profileId === null ? '' : `?profileId=${connection.profileId}`;
					try {
						const calendarsRes = await fetchWithTimeout(`/api/google/calendars${query}`);
						if (!calendarsRes.ok) {
							const result = await calendarsRes.json().catch(() => ({}));
							return {
								profileId: connection.profileId,
								accountEmail: connection.accountEmail,
								calendars: [],
								error: result.message ?? 'Could not load the connected Google account.',
								needsReconnect: calendarsRes.status === 401
							};
						}
						const result = await calendarsRes.json();
						return {
							profileId: connection.profileId,
							accountEmail: result.accountEmail ?? connection.accountEmail,
							calendars: result.calendars ?? [],
							needsReconnect: false
						};
					} catch (e) {
						return {
							profileId: connection.profileId,
							accountEmail: connection.accountEmail,
							calendars: [],
							error:
								e instanceof Error ? e.message : 'Could not load the connected Google account.',
							needsReconnect: connection.needsReconnect
						};
					}
				})
			);
			if (generation !== statusLoadGeneration) return;
			calendarSelectionGroups = groups;
			if (loadedStatus.connected) {
				loadedStatus.account =
					groups.find((group) => group.profileId === null)?.accountEmail ?? loadedStatus.account;
				status = loadedStatus;
			}
		} catch (e) {
			if (generation === statusLoadGeneration) {
				message = e instanceof Error ? e.message : 'Could not load Google account status.';
				calendarSelectionGroups = [];
			}
		} finally {
			if (generation === statusLoadGeneration) loadingCalendars = false;
		}
	}
	$effect(() => {
		loadStatus();
	});
	$effect(() => {
		if (page.url.searchParams.get('googleConnected') === '1') {
			message = 'Google Calendar connected successfully.';
		} else if (page.url.searchParams.get('googleError') === 'denied') {
			message = 'Google sign-in was cancelled. Try again when you are ready.';
		}
	});

	async function connect(profileId?: number | null) {
		message = '';
		connecting = true;
		try {
			const query = profileId == null ? '' : `?profileId=${profileId}`;
			const res = await fetch(`/api/google/connect${query}`, { method: 'POST' });
			if (!res.ok) {
				message = (await res.json().catch(() => ({})))?.message ?? 'Could not start sign-in.';
				connecting = false;
				return;
			}
			const { authorizationUrl } = await res.json();
			window.location.assign(authorizationUrl);
		} catch (e) {
			message = e instanceof Error ? e.message : 'Could not start Google sign-in.';
			connecting = false;
		}
	}

	async function syncNow() {
		syncing = true;
		message = '';
		try {
			const res = await fetch('/api/google/sync', { method: 'POST' });
			const r = await res.json().catch(() => ({}));
			message = res.ok ? `Synced ${r.count} events.` : (r.message ?? 'Sync failed.');
		} catch (e) {
			message = e instanceof Error ? e.message : 'Sync failed.';
		} finally {
			syncing = false;
		}
	}

	function saveCalendarSelection(
		group: CalendarSelectionGroup,
		calendar: GoogleCalendarOption,
		previousSelection: boolean
	) {
		const selectedCalendarIds = group.calendars
			.filter((calendar) => calendar.selected)
			.map((calendar) => calendar.googleId);
		pendingSelectionSaves++;
		savingSelections = true;
		message = '';
		const save = selectionSaveQueue.then(async () => {
			const res = await fetch('/api/google/calendars', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ selectedCalendarIds, profileId: group.profileId })
			});
			if (!res.ok) {
				const result = await res.json().catch(() => ({}));
				throw new Error(result.message ?? 'Could not save calendar choices.');
			}
			message = 'Calendar choices saved. Hidden events were removed from the dashboard.';
		});
		selectionSaveQueue = save
			.catch((e: unknown) => {
				calendar.selected = previousSelection;
				message = e instanceof Error ? e.message : 'Could not save calendar choices.';
			})
			.finally(() => {
				pendingSelectionSaves--;
				savingSelections = pendingSelectionSaves > 0;
			});
	}

	async function disconnect() {
		message = '';
		try {
			const res = await fetch('/api/google/disconnect', { method: 'POST' });
			if (!res.ok) {
				const result = await res.json().catch(() => ({}));
				throw new Error(result.message ?? 'Could not disconnect Google Calendar.');
			}
			await loadStatus();
		} catch (e) {
			message = e instanceof Error ? e.message : 'Could not disconnect Google Calendar.';
		}
	}
</script>

<div class="gc">
	<p class="type-label head"><Link2 size={16} /> Connected Google account</p>

	{#if !status && !message}
		<p class="type-body sub">Checking…</p>
	{:else if !status}
		<p class="type-caption error">{message}</p>
	{/if}

	{#if status && !status.configured}
		<p class="type-body sub">Google Calendar isn't set up on this device yet.</p>
		<GoogleCredentialsForm onsaved={loadStatus} />
	{:else if status?.connected}
		<div class="connected">
			<span class="badge ok"
				><Link2 size={16} /> {status.account ?? 'Google account connected'}</span
			>
			<div class="actions">
				<button type="button" class="btn primary" disabled={connecting} onclick={() => connect()}>
					<Link2 size={16} />
					{connecting ? 'Opening Google…' : 'Switch account'}
				</button>
				<button type="button" class="btn ghost" onclick={disconnect}>
					<Link2Off size={16} /> Disconnect
				</button>
			</div>
		</div>
	{:else if status?.configured}
		<div class="connect-prompt">
			<p class="type-caption sub">
				Sign in once in the Raspberry Pi's browser; Google returns here after approval.
			</p>
			<button type="button" class="btn primary" disabled={connecting} onclick={() => connect()}>
				<Link2 size={16} />
				{connecting ? 'Opening Google…' : 'Connect a shared account'}
			</button>
		</div>
	{/if}

	{#if status?.allConnections?.length}
		<div class="sync-action">
			<button type="button" class="btn" disabled={syncing} onclick={syncNow}>
				<RefreshCw size={16} />
				{syncing ? 'Syncing…' : 'Sync now'}
			</button>
		</div>
	{/if}

	{#if loadingCalendars}
		<p class="type-caption sub">Loading connected Google calendars…</p>
	{:else if calendarSelectionGroups.length > 0}
		{#each calendarSelectionGroups as group (group.profileId ?? 'shared')}
			<div class="calendar-selection">
				<h3 class="type-label">
					Calendars to show{#if calendarSelectionGroups.length > 1 || group.profileId !== null}
						<span class="account-label">
							— {group.accountEmail ?? `Profile ${group.profileId}`}</span
						>
					{/if}
				</h3>
				{#if group.needsReconnect}
					<p class="type-caption error">
						Google authorization expired for this profile. Reconnect Google Calendar.
					</p>
					<button
						type="button"
						class="btn primary"
						disabled={connecting}
						onclick={() => connect(group.profileId)}
					>
						<Link2 size={16} />
						{connecting ? 'Opening Google…' : 'Reconnect Google Calendar'}
					</button>
				{/if}
				{#if group.calendars.length === 0}
					{#if group.error && !group.needsReconnect}
						<p class="type-caption error">{group.error}</p>
					{:else if !group.needsReconnect}
						<p class="type-caption sub">No calendars are available for this account.</p>
					{/if}
				{:else}
					<div class="calendar-list">
						{#each group.calendars as calendar (calendar.googleId)}
							<label class="calendar-option">
								<input
									type="checkbox"
									checked={calendar.selected}
									disabled={savingSelections}
									onchange={(e) => {
										const previousSelection = calendar.selected;
										calendar.selected = e.currentTarget.checked;
										saveCalendarSelection(group, calendar, previousSelection);
									}}
								/>
								<span>{calendar.name}{calendar.primary ? ' (primary)' : ''}</span>
							</label>
						{/each}
					</div>
				{/if}
			</div>
		{/each}
	{/if}

	{#if message}<p class="type-caption msg">{message}</p>{/if}

	{#if status?.configured}
		<div class="credsrow">
			<button type="button" class="linkbtn" onclick={() => (showCreds = !showCreds)}>
				{showCreds ? 'Cancel' : 'Change Google credentials'}
			</button>
		</div>
		{#if showCreds}
			<GoogleCredentialsForm
				onsaved={() => {
					showCreds = false;
					loadStatus();
				}}
			/>
		{/if}
	{/if}
</div>

<style>
	.credsrow {
		margin-top: var(--space-2);
	}
	.linkbtn {
		background: none;
		color: var(--color-text-secondary);
		text-decoration: underline;
		font-size: var(--text-sm);
	}

	.gc {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.sub {
		color: var(--color-text-secondary);
	}
	.head {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--color-text-primary);
	}
	.connected {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.calendar-selection {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.calendar-selection h3 {
		color: var(--color-text-primary);
	}
	.account-label {
		color: var(--color-text-secondary);
		font-weight: var(--weight-regular);
	}
	.calendar-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.calendar-option {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--color-text-primary);
	}
	.calendar-option input {
		width: 18px;
		height: 18px;
		accent-color: var(--color-text-primary);
	}
	.badge {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-weight: var(--weight-semibold);
	}
	.badge.ok {
		color: var(--color-accent-success);
	}
	.actions {
		display: flex;
		gap: var(--space-2);
	}
	.sync-action {
		display: flex;
	}
	.btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 9px 14px;
		border-radius: var(--radius-pill);
		background: var(--color-surface-elevated);
		color: var(--color-text-primary);
		font-weight: var(--weight-semibold);
		font-size: var(--text-sm);
	}
	.btn.primary {
		background: var(--color-text-primary);
		color: var(--color-surface);
	}
	.btn.ghost {
		background: transparent;
		box-shadow: inset 0 0 0 1px var(--color-border-subtle);
	}
	.btn:disabled {
		opacity: 0.5;
	}
	.connect-prompt {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		align-items: flex-start;
	}
	.msg {
		color: var(--color-text-secondary);
	}
	.error {
		color: var(--color-accent-warning);
	}
</style>
