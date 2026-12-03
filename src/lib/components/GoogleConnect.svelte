<script lang="ts">
	import { page } from '$app/state';
	/** The dashboard's active Google account; switching replaces its cached Google calendars. */
	import { RefreshCw, Link2, Link2Off } from 'lucide-svelte';
	import GoogleCredentialsForm from './GoogleCredentialsForm.svelte';

	type Status = {
		configured: boolean;
		connected: boolean;
		account: string | null;
	};

	let status = $state<Status | null>(null);
	let connecting = $state(false);
	let message = $state('');
	let syncing = $state(false);
	// Credentials can be present but wrong, so this has to be reachable when
	// configured — not only when nothing is set at all.
	let showCreds = $state(false);

	async function loadStatus() {
		try {
			const res = await fetch('/api/google/status');
			if (!res.ok) throw new Error('Could not load Google account status.');
			status = await res.json();
			if (status?.connected && !status.account) {
				const calendarsRes = await fetch('/api/google/calendars');
				if (!calendarsRes.ok) throw new Error('Could not load the connected Google account.');
				const calendars = await calendarsRes.json();
				if (calendars.accountEmail) status.account = calendars.accountEmail;
			}
		} catch (e) {
			message = e instanceof Error ? e.message : 'Could not load Google account status.';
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

	async function connect() {
		message = '';
		connecting = true;
		try {
			const res = await fetch('/api/google/connect', { method: 'POST' });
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
		} finally {
			syncing = false;
		}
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

	{#if !status}
		<p class="type-body sub">Checking…</p>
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
				<button type="button" class="btn" disabled={syncing} onclick={syncNow}>
					<RefreshCw size={16} />
					{syncing ? 'Syncing…' : 'Sync now'}
				</button>
				<button type="button" class="btn primary" disabled={connecting} onclick={connect}>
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
			<button type="button" class="btn primary" disabled={connecting} onclick={connect}>
				<Link2 size={16} />
				{connecting ? 'Opening Google…' : 'Connect a shared account'}
			</button>
		</div>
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
</style>
