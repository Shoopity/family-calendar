<script lang="ts">
	/** Profile-specific sign-in is started from the Pi because OAuth returns to its loopback URL. */
	import { onMount } from 'svelte';
	import { X, Check } from 'lucide-svelte';
	import Spinner from './Spinner.svelte';

	let {
		profileId,
		setupToken,
		draftProfileId
	}: { profileId?: number; setupToken?: string; draftProfileId?: string } = $props();

	const wizardMode = $derived(!!setupToken && !!draftProfileId);

	let connected = $state(false);
	let accountEmail = $state<string | null>(null);
	let needsReconnect = $state(false);
	let openingGoogle = $state(false);
	let error = $state<string | null>(null);

	onMount(async () => {
		// Nothing to look up mid-wizard: the profile does not exist yet.
		if (wizardMode || profileId === undefined) return;
		try {
			const res = await fetch(`/api/google/status?profileId=${profileId}`);
			const data = await res.json();
			const conn = data.allConnections?.find(
				(c: { profileId: number | null }) => c.profileId === profileId
			);
			// A connection existing at all is what matters — accountEmail is
			// label-only. Requiring it here used to mean every account ever
			// connected mid-wizard (before email was fetched at all) showed a
			// "Connect Google Calendar" button forever despite actively syncing,
			// because the thing gating "connected" was never populated.
			if (conn) {
				connected = true;
				accountEmail = conn.accountEmail ?? null;
				needsReconnect = conn.needsReconnect ?? false;
			}
		} catch {
			/* status is advisory; connecting still works */
		}
	});

	async function startConnect() {
		error = null;
		if (wizardMode) {
			error =
				'Complete setup first, then connect Google from Settings in the Raspberry Pi browser.';
			return;
		}
		openingGoogle = true;
		try {
			const qs = profileId === undefined ? '' : `?profileId=${profileId}`;
			const res = await fetch(`/api/google/connect${qs}`, { method: 'POST' });
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(body?.message || 'Could not start Google sign-in');
			}
			const { authorizationUrl } = await res.json();
			window.location.assign(authorizationUrl);
		} catch (e) {
			error = e instanceof Error ? e.message : 'Failed to start Google sign-in';
			openingGoogle = false;
		}
	}

	async function disconnect() {
		// Mid-wizard there is nothing persisted to disconnect from yet.
		if (wizardMode || profileId === undefined) {
			connected = false;
			accountEmail = null;
			return;
		}
		if (!confirm('Disconnect Google Calendar?')) return;
		try {
			await fetch(`/api/google/disconnect?profileId=${profileId}`, { method: 'POST' });
			connected = false;
			accountEmail = null;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Failed to disconnect';
		}
	}
</script>

<div class="google-connect">
	{#if connected}
		<div class="connected">
			<div class="status" class:needs-reconnect={needsReconnect}>
				{#if needsReconnect}<X size={16} />{:else}<Check size={16} />{/if}
				<span>
					{needsReconnect
						? `Reconnect required${accountEmail ? `: ${accountEmail}` : ''}`
						: accountEmail
							? `Connected: ${accountEmail}`
							: 'Connected'}
				</span>
			</div>
			{#if needsReconnect}
				<button type="button" class="connect" disabled={openingGoogle} onclick={startConnect}>
					{openingGoogle ? 'Opening Google…' : 'Reconnect Google Calendar'}
				</button>
			{/if}
			<button
				type="button"
				class="disconnect"
				onclick={disconnect}
				title="Disconnect Google Calendar"
			>
				<X size={14} />
			</button>
		</div>
	{:else if wizardMode}
		<p class="type-caption instructions">
			After setup, connect Google from Calendar accounts in Settings using the Raspberry Pi browser.
		</p>
	{:else}
		<button type="button" class="connect" disabled={openingGoogle} onclick={startConnect}>
			{#if openingGoogle}
				<Spinner size={14} />
				Opening Google…
			{:else}
				Connect Google Calendar
			{/if}
		</button>
		{#if error}
			<p class="error">{error}</p>
		{/if}
	{/if}
</div>

<style>
	.google-connect {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 12px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface);
	}

	.connected {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
		gap: 8px;
	}

	.status {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		flex: 1;
		min-width: 0;
	}

	.status :global(svg) {
		color: var(--color-success, #10b981);
		flex: none;
	}
	.status.needs-reconnect :global(svg) {
		color: var(--color-accent-warning);
	}

	.disconnect {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border-radius: var(--radius-sm);
		background: var(--color-surface-elevated);
		color: var(--color-text-tertiary);
		border: none;
		cursor: pointer;
		flex: none;
	}

	.disconnect:hover {
		background: var(--color-surface-hover);
	}

	.connect {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 8px 12px;
		border-radius: var(--radius-sm);
		border: none;
		background: var(--color-text-primary);
		color: var(--color-surface);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		cursor: pointer;
		width: 100%;
		justify-content: center;
	}
	.connected .connect {
		width: auto;
	}

	.connect:hover {
		opacity: 0.9;
	}

	.connect :global(svg) {
		animation: spin 1s linear infinite;
	}

	@keyframes spin {
		from {
			transform: rotate(0deg);
		}
		to {
			transform: rotate(360deg);
		}
	}

	.instructions {
		color: var(--color-text-secondary);
	}
	.connect:disabled {
		opacity: 0.6;
	}
	.error {
		margin-top: 8px;
		padding: 8px;
		border-radius: var(--radius-sm);
		background: rgba(255, 59, 48, 0.1);
		color: #ff3b30;
		font-size: var(--text-sm);
	}
</style>
