<script lang="ts">
	import { family } from '$lib/stores/family.svelte';
	import { admin } from '$lib/stores/admin.svelte';
	import { routinesOn } from '$lib/types';
	import type { FeatureFlags } from '$lib/config';
	import { FEATURE_LABELS, FEATURE_KEYS } from '$lib/features';
	import ProfileEditor from '$lib/components/ProfileEditor.svelte';
	import GoogleConnect from '$lib/components/GoogleConnect.svelte';
	import CalendarLinks from '$lib/components/CalendarLinks.svelte';
	import CalendarBackgroundSettings from '$lib/components/CalendarBackgroundSettings.svelte';
	import StoragePanel from '$lib/components/StoragePanel.svelte';
	import PinPad from '$lib/components/PinPad.svelte';
	import WifiPicker from '$lib/components/WifiPicker.svelte';
	import DevicePasswordPrompt from '$lib/components/DevicePasswordPrompt.svelte';
	import Spinner from '$lib/components/Spinner.svelte';
	import { uiLog } from '$lib/debug';
	import { QrCode, Check, RefreshCw, Wifi } from 'lucide-svelte';

	// Wi-Fi status + "change network" panel.
	let wifiStatus = $state<{ online: boolean; ssid: string | null; signal: number | null } | null>(
		null
	);
	let changingWifi = $state(false);
	async function loadWifiStatus() {
		try {
			const r = await fetch('/api/net/status');
			if (r.ok) wifiStatus = await r.json();
		} catch {
			/* keep last known state */
		}
	}
	$effect(() => {
		loadWifiStatus();
		const id = setInterval(loadWifiStatus, 15000);
		return () => clearInterval(id);
	});

	// Parental lock.
	let pinSet = $state(false);
	$effect(() => {
		fetch('/api/pin')
			.then((r) => (r.ok ? r.json() : null))
			.then((v) => (pinSet = v?.pinSet ?? false))
			.catch(() => {});
	});
	const locked = $derived(family.config.kiosk.parentalLock && pinSet && !admin.unlocked);

	async function tryUnlock(pin: string): Promise<boolean> {
		const r = await fetch('/api/pin/verify', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ pin })
		});
		const ok = r.ok && (await r.json()).ok;
		if (ok) admin.unlocked = true;
		return ok;
	}

	// PIN setup form.
	let showPinForm = $state(false);
	let newPin = $state('');
	let currentPin = $state('');
	let pinMsg = $state('');
	async function savePin() {
		pinMsg = '';
		const r = await fetch('/api/pin', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ pin: newPin, current: currentPin || undefined })
		});
		if (r.ok) {
			pinSet = true;
			admin.unlocked = true;
			showPinForm = false;
			newPin = '';
			currentPin = '';
			pinMsg = 'PIN saved.';
		} else {
			pinMsg = (await r.json().catch(() => ({})))?.message ?? 'Could not save PIN.';
		}
	}
	function toggleParentalLock() {
		if (!family.config.kiosk.parentalLock && !pinSet) {
			// Must set a PIN before enabling.
			showPinForm = true;
			pinMsg = 'Set a PIN first to enable the lock.';
			return;
		}
		family.config.kiosk.parentalLock = !family.config.kiosk.parentalLock;
		persist();
	}

	// --- Update status (two-step: check, then an explicit install) ---
	interface UpdateState {
		status: 'idle' | 'available' | 'installing' | 'failed';
		currentCommit?: string;
		targetCommit?: string;
		notes?: string[];
		error?: string;
		progress?: number;
		installedAt?: number;
	}
	let version = $state<{ commit: string; dirty: boolean; update: UpdateState | null } | null>(null);
	let checking = $state(false);
	let checkMsg = $state('');
	let installing = $state(false);
	let pollTimer: ReturnType<typeof setInterval>;

	async function loadVersion() {
		try {
			const r = await fetch('/api/update');
			if (r.ok) version = await r.json();
		} catch {
			/* offline; next poll retries */
		}
	}
	$effect(() => {
		loadVersion();
		// Keep polling always (not just while installing) — a weekly automatic
		// check can flip status to "available" in the background with no one
		// having clicked anything, and this is how that gets noticed.
		pollTimer = setInterval(loadVersion, 5000);
		return () => clearInterval(pollTimer);
	});

	async function checkUpdates() {
		checking = true;
		checkMsg = '';
		try {
			const r = await fetch('/api/update', { method: 'POST' });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			// The systemd unit runs a git fetch; hold `checking` until it has
			// finished and the re-read state is in hand, so the spinner is
			// visible for the whole check rather than a single frame.
			await new Promise((res) => setTimeout(res, 2500));
			await loadVersion();
			const u = version?.update;
			if (u?.status === 'available') checkMsg = '';
			else if (u?.status === 'failed') checkMsg = `Check failed: ${u.error ?? 'unknown error'}`;
			else
				checkMsg = version?.update?.installedAt
					? `You're on the latest version — last updated ${lastUpdatedLabel}`
					: "You're on the latest version";
		} catch {
			checkMsg = 'Could not run the update check.';
		} finally {
			checking = false;
		}
	}

	let pwPrompt = $state<DevicePasswordPrompt | null>(null);

	/**
	 * Run a request that the server may gate behind the device password. On a
	 * 401 asking for it, prompt (on screen or on the phone, whichever is being
	 * used) and replay the request once.
	 */
	async function privileged(run: () => Promise<Response>): Promise<Response> {
		const first = await run();
		if (first.status !== 401) return first;
		const body = await first
			.clone()
			.json()
			.catch(() => null);
		if (!body?.needsDevicePassword) return first;
		const ok = await pwPrompt?.request();
		return ok ? run() : first;
	}

	async function installUpdate() {
		installing = true;
		try {
			await privileged(() => fetch('/api/update/install', { method: 'POST' }));
			await loadVersion();
		} finally {
			installing = false;
		}
	}

	// "Later" only quiets the banner for this specific pending version, this
	// session — the update itself stays recorded server-side and the banner
	// comes back the moment a genuinely different check result shows up
	// (still polling means a background weekly check finding something
	// wouldn't otherwise ever surface).
	let dismissedTarget = $state<string | null>(null);
	function dismissUpdate() {
		dismissedTarget = version?.update?.targetCommit ?? null;
	}
	const showAvailable = $derived(
		version?.update?.status === 'available' && version.update.targetCommit !== dismissedTarget
	);
	// An install that finished within this session's memory is worth
	// confirming on screen; older ones are just the "Last updated" row.
	const justInstalled = $derived.by(() => {
		const t = version?.update?.installedAt;
		return !!t && version?.update?.status === 'idle' && Date.now() - t < 10 * 60_000;
	});
	const lastUpdatedLabel = $derived.by(() => {
		const t = version?.update?.installedAt;
		if (!t) return 'never (still on the version this device was built with)';
		return new Date(t).toLocaleString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		});
	});

	// Persist store snapshot to config.json (debounced) on any change.
	let saveTimer: ReturnType<typeof setTimeout>;
	let savedFlash = $state(false);
	/** Diffed rather than logged per-control: instrumenting each switch means
	 *  the next one added is silently missing from the log. */
	let lastSaved = '';
	function changedTopLevel(next: Record<string, unknown>): string[] {
		let prev: Record<string, unknown> = {};
		try {
			prev = lastSaved ? JSON.parse(lastSaved) : {};
		} catch {
			/* first save */
		}
		const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
		return [...keys].filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
	}

	function persist() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(async () => {
			try {
				const payload = family.toPersisted();
				const app = (payload as unknown as { app: Record<string, unknown> }).app ?? {};
				uiLog('settings.saved', { changed: changedTopLevel(app) });
				lastSaved = JSON.stringify(app);
				await fetch('/api/config', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload)
				});
				savedFlash = true;
				setTimeout(() => (savedFlash = false), 1400);
			} catch {
				/* offline; will re-save on next change */
			}
		}, 400);
	}

	// --- Location & time zone ---
	// Powers the sunrise/sunset auto theme (lat/long) AND the device's actual
	// system clock offset (timezone — applied server-side in /api/config when
	// it changes). Both were only ever set once, during the wizard, with no
	// way back into them afterwards.
	let locQuery = $state('');
	let locResults = $state<
		{
			name: string;
			admin1?: string;
			country?: string;
			latitude: number;
			longitude: number;
			timezone: string;
		}[]
	>([]);
	let locSearching = $state(false);
	let locErr = $state('');
	let locSearchTimer: ReturnType<typeof setTimeout>;

	function searchLocation() {
		clearTimeout(locSearchTimer);
		locErr = '';
		if (locQuery.trim().length < 2) {
			locResults = [];
			return;
		}
		locSearchTimer = setTimeout(async () => {
			locSearching = true;
			try {
				const r = await fetch(`/api/location-search?q=${encodeURIComponent(locQuery.trim())}`);
				if (!r.ok) throw new Error();
				locResults = (await r.json()).results ?? [];
			} catch {
				locErr = "Couldn't search — check the device is online.";
				locResults = [];
			} finally {
				locSearching = false;
			}
		}, 400);
	}

	function pickLocation(r: (typeof locResults)[number]) {
		family.latitude = r.latitude;
		family.longitude = r.longitude;
		family.locationName = [r.name, r.admin1 || r.country].filter(Boolean).join(', ');
		family.data.timezone = r.timezone;
		locQuery = '';
		locResults = [];
		uiLog('settings.location', { timezone: r.timezone });
		persist();
	}

	let timezones = $state<string[]>([]);
	$effect(() => {
		try {
			const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] })
				.supportedValuesOf;
			if (fn) timezones = fn('timeZone');
		} catch {
			/* manual picker just won't offer the full list */
		}
	});

	// --- Restart ---
	let restarting = $state(false);
	async function restartDevice() {
		if (!confirm('Restart the calendar now? It will be back in about a minute.')) return;
		restarting = true;
		try {
			const r = await privileged(() => fetch('/api/system/reboot', { method: 'POST' }));
			if (!r.ok) {
				restarting = false;
				const body = await r.json().catch(() => null);
				alert(body?.message ?? 'Could not restart the device.');
			}
			// On success the server is about to go away; leave the button in its
			// "restarting" state rather than resetting it.
		} catch {
			restarting = false;
		}
	}

	const featureLabels = FEATURE_LABELS;
	const featureKeys = FEATURE_KEYS;

	function toggleFeature(k: keyof FeatureFlags) {
		family.config.features[k] = !family.config.features[k];
		uiLog('settings.feature', { key: k, on: family.config.features[k] });
		persist();
	}

	// Factory reset
	let showResetConfirm = $state(false);
	let resetting = $state(false);
	let resetMsg = $state('');
	let resetErr = $state('');

	async function performFactoryReset() {
		resetting = true;
		resetMsg = '';
		resetErr = '';
		try {
			const r = await privileged(() =>
				fetch('/api/factory-reset', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ confirm: 'FACTORY_RESET_CONFIRM' })
				})
			);
			if (r.ok) {
				resetMsg =
					'Factory reset complete. The device is forgetting its Wi-Fi and restarting — it will come back up asking to be set up from scratch.';
			} else {
				resetErr = `Failed: ${r.status}`;
			}
		} catch (err) {
			resetErr = `Error: ${err instanceof Error ? err.message : 'Unknown error'}`;
		} finally {
			resetting = false;
		}
	}
</script>

<DevicePasswordPrompt bind:this={pwPrompt} />

<div class="settings">
	<div class="pagehead">
		<h1 class="type-title">Settings</h1>
		<span class="saved" class:on={savedFlash}><Check size={14} /> Saved</span>
	</div>

	{#if locked}
		<PinPad title="Settings locked" subtitle="Enter the parental PIN" onComplete={tryUnlock} />
	{:else}
		<!-- Wi-Fi -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Wi-Fi</h2>
				<p class="type-caption sub">
					{#if wifiStatus === null}
						Checking…
					{:else if wifiStatus.online}
						Connected{wifiStatus.ssid ? ` to “${wifiStatus.ssid}”` : ''}.
					{:else}
						Not connected.
					{/if}
				</p>
			</div>
			{#if changingWifi}
				<WifiPicker
					onjoined={() => {
						changingWifi = false;
						loadWifiStatus();
					}}
				/>
				<button type="button" class="wifichange" onclick={() => (changingWifi = false)}
					>Cancel</button
				>
			{:else}
				<button type="button" class="wifichange pressable" onclick={() => (changingWifi = true)}>
					<Wifi size={16} />
					{wifiStatus?.online ? 'Change network' : 'Connect to Wi-Fi'}
				</button>
			{/if}
		</section>

		<!-- Screen type (chosen on first boot; changeable here as promised there) -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Screen type</h2>
				<p class="type-caption sub">
					Touchscreens get on-screen input; TVs show a permanent QR to control this screen from a
					phone.
				</p>
			</div>
			<div class="orient">
				{#each [{ v: 'tv', label: 'TV / Monitor' }, { v: 'touch', label: 'Touchscreen' }] as opt (opt.v)}
					<button
						type="button"
						class="orientbtn pressable"
						class:on={(family.displayMode ?? 'tv') === opt.v}
						onclick={async () => {
							family.displayMode = opt.v as 'tv' | 'touch';
							await fetch('/api/display-mode', {
								method: 'POST',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({ displayMode: opt.v })
							}).catch(() => {});
						}}
					>
						<span class="type-label">{opt.label}</span>
					</button>
				{/each}
			</div>
		</section>

		<!-- Orientation -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Display orientation</h2>
				<p class="type-caption sub">
					Auto detects how your screen is mounted. Only force landscape or portrait if that's wrong
					for your hardware.
				</p>
			</div>
			<div class="orient">
				{#each [{ v: 'auto', label: 'Auto' }, { v: 'landscape', label: 'Landscape' }, { v: 'portrait', label: 'Portrait' }] as opt (opt.v)}
					<button
						type="button"
						class="orientbtn pressable"
						class:on={family.config.view.orientation === opt.v}
						onclick={() => {
							family.config.view.orientation = opt.v as 'auto' | 'landscape' | 'portrait';
							persist();
						}}
					>
						{#if opt.v === 'auto'}
							<span class="frame auto"><RefreshCw size={20} /></span>
						{:else}
							<span class="frame {opt.v}"></span>
						{/if}
						<span class="type-label">{opt.label}</span>
					</button>
				{/each}
			</div>
		</section>

		<!-- Family -->
		<section class="card">
			<div class="cardhead"><h2 class="type-heading">Family</h2></div>
			<label class="field">
				<span class="type-label lbl">Family name</span>
				<input
					class="input"
					type="text"
					bind:value={family.data.familyName}
					oninput={persist}
					maxlength="60"
				/>
			</label>
			<label class="field">
				<span class="type-label lbl">Family email(s)</span>
				<p class="type-caption sub">
					A shared address (e.g. a household inbox) — a calendar invite sent to one of these tags
					the whole family, not any one person.
				</p>
				<input
					class="input"
					type="text"
					placeholder="Comma separated"
					value={family.sharedEmails.join(', ')}
					oninput={(e) => {
						family.sharedEmails = (e.currentTarget as HTMLInputElement).value
							.split(',')
							.map((s) => s.trim().toLowerCase())
							.filter(Boolean);
						persist();
					}}
				/>
			</label>
			<div class="field">
				<span class="type-label lbl">People</span>
				<p class="type-caption sub">
					Tap a photo to upload one. Photos are encrypted on the device.
				</p>
				<ProfileEditor onChange={persist} />
			</div>
		</section>

		<!-- Location & time zone -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Location &amp; time zone</h2>
				<p class="type-caption sub">
					Sets the device's clock and drives sunrise/sunset for the auto light/dark theme.
				</p>
			</div>
			<label class="field">
				<span class="type-label lbl">Search for a city</span>
				<input
					class="input"
					type="text"
					placeholder="e.g. Austin, Texas"
					bind:value={locQuery}
					oninput={searchLocation}
				/>
			</label>
			{#if locSearching}
				<p class="type-caption sub"><Spinner size={13} /> Searching…</p>
			{:else if locErr}
				<p class="type-caption err">{locErr}</p>
			{:else if locResults.length}
				<ul class="locresults">
					{#each locResults as r (r.name + r.latitude)}
						<li>
							<button type="button" class="locresult" onclick={() => pickLocation(r)}>
								<span class="type-body">{r.name}</span>
								<span class="type-caption sub"
									>{[r.admin1, r.country].filter(Boolean).join(', ')} · {r.timezone}</span
								>
							</button>
						</li>
					{/each}
				</ul>
			{/if}

			<label class="field">
				<span class="type-label lbl">Time zone</span>
				<select
					class="input"
					value={family.data.timezone}
					onchange={(e) => {
						family.data.timezone = (e.currentTarget as HTMLSelectElement).value;
						uiLog('settings.timezoneManual', { timezone: family.data.timezone });
						persist();
					}}
				>
					{#if !timezones.includes(family.data.timezone)}
						<option value={family.data.timezone}>{family.data.timezone}</option>
					{/if}
					{#each timezones as tz (tz)}
						<option value={tz}>{tz}</option>
					{/each}
				</select>
			</label>
			<p class="type-caption sub">
				Current: {family.locationName ?? 'not set'} — {family.data.timezone}
			</p>
		</section>

		<!-- Routines -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Routines</h2>
				<p class="type-caption sub">
					Age-appropriate morning &amp; evening routines. Kids get them by default — turn off for
					anyone who shouldn't see them.
				</p>
			</div>
			<div class="rowset">
				{#each family.profiles as p (p.id)}
					{@const on = routinesOn(p)}
					<div class="row">
						<span class="type-body">{p.name}</span>
						<button
							type="button"
							class="switch"
							class:on
							role="switch"
							aria-checked={on}
							aria-label="Routines for {p.name}"
							onclick={() => {
								family.setRoutinesEnabled(p.id, !on);
								persist();
							}}><span class="knob"></span></button
						>
					</div>
				{/each}
				{#if family.profiles.length === 0}
					<p class="type-caption sub">Add people above first.</p>
				{/if}
			</div>
		</section>

		<!-- Display prefs -->
		<section class="card">
			<div class="cardhead"><h2 class="type-heading">Display</h2></div>
			<div class="rowset">
				<div class="row">
					<span class="type-label">Clock</span>
					<div class="segmented">
						<button
							type="button"
							class="seg"
							class:on={!family.config.view.clock24h}
							onclick={() => {
								family.config.view.clock24h = false;
								persist();
							}}>12-hour</button
						>
						<button
							type="button"
							class="seg"
							class:on={family.config.view.clock24h}
							onclick={() => {
								family.config.view.clock24h = true;
								persist();
							}}>24-hour</button
						>
					</div>
				</div>
				<div class="row">
					<span class="type-label">Week starts on</span>
					<div class="segmented">
						<button
							type="button"
							class="seg"
							class:on={family.config.view.weekStartsOn === 1}
							onclick={() => {
								family.config.view.weekStartsOn = 1;
								persist();
							}}>Monday</button
						>
						<button
							type="button"
							class="seg"
							class:on={family.config.view.weekStartsOn === 0}
							onclick={() => {
								family.config.view.weekStartsOn = 0;
								persist();
							}}>Sunday</button
						>
					</div>
				</div>
				<div class="row">
					<span class="type-label">Celebrations</span>
					<button
						type="button"
						class="switch"
						class:on={family.config.celebrations}
						role="switch"
						aria-checked={family.config.celebrations}
						aria-label="Celebrations"
						onclick={() => {
							family.config.celebrations = !family.config.celebrations;
							persist();
						}}
					>
						<span class="knob"></span>
					</button>
				</div>
				<div class="row">
					<span class="type-label"
						>Read-only display <span class="hint type-caption">edits from a phone only</span></span
					>
					<button
						type="button"
						class="switch"
						class:on={family.config.kiosk.readOnly}
						role="switch"
						aria-checked={family.config.kiosk.readOnly}
						aria-label="Read-only display"
						onclick={() => {
							family.config.kiosk.readOnly = !family.config.kiosk.readOnly;
							persist();
						}}
					>
						<span class="knob"></span>
					</button>
				</div>
			</div>
		</section>

		<!-- Sleep & screensaver settings live on the Sleep tab. -->

		<!-- Features -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Features</h2>
				<p class="type-caption sub">Turn a feature off to hide its tab entirely.</p>
			</div>
			<div class="rowset">
				{#each featureKeys as k (k)}
					<div class="row">
						<span class="type-label">{featureLabels[k]}</span>
						<button
							type="button"
							class="switch"
							class:on={family.config.features[k]}
							role="switch"
							aria-checked={family.config.features[k]}
							aria-label={featureLabels[k]}
							onclick={() => toggleFeature(k)}
						>
							<span class="knob"></span>
						</button>
					</div>
				{/each}
			</div>
		</section>

		<!-- Shared Google account and linked calendar sources. -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Calendars</h2>
				<p class="type-caption sub">
					Connect the Google account used for creating and editing events on this dashboard. Linked
					calendars and calendars shared with that account stay view-only.
				</p>
			</div>
			<CalendarLinks />
			<div class="divider"></div>
			<GoogleConnect />
		</section>

		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Calendar background</h2>
				<p class="type-caption sub">
					Choose a default photo and optional photos for individual months. Uploaded photos are
					available offline; direct image links need an internet connection.
				</p>
			</div>
			<CalendarBackgroundSettings onChange={persist} />
		</section>

		<!-- Software updates -->
		<section class="card">
			<div class="cardhead"><h2 class="type-heading">Software updates</h2></div>
			<div class="rowset">
				<div class="row">
					<span class="type-label"
						>Version <span class="hint type-caption"
							>{version ? version.commit + (version.dirty ? ' (modified)' : '') : '…'}</span
						></span
					>
					<button type="button" class="pairbtn small" disabled={checking} onclick={checkUpdates}>
						{#if checking}<Spinner size={15} label="Checking for updates" />{:else}<RefreshCw
								size={15}
							/>{/if}
						{checking ? 'Checking…' : 'Check now'}
					</button>
				</div>
				{#if checkMsg}
					<p class="type-caption hint">{checkMsg}</p>
				{/if}
				<div class="row">
					<span class="type-label"
						>Last updated <span class="hint type-caption">{lastUpdatedLabel}</span></span
					>
				</div>
				<div class="row">
					<span class="type-label"
						>Automatic checks <span class="hint type-caption">weekly — installing is separate</span
						></span
					>
					<button
						type="button"
						class="switch"
						class:on={!family.config.updates.paused}
						role="switch"
						aria-checked={!family.config.updates.paused}
						aria-label="Automatic checks"
						onclick={() => {
							family.config.updates.paused = !family.config.updates.paused;
							persist();
						}}
					>
						<span class="knob"></span>
					</button>
				</div>
				<div class="row">
					<span class="type-label"
						>Restart device <span class="hint type-caption">takes about a minute</span></span
					>
					<button type="button" class="pairbtn small" disabled={restarting} onclick={restartDevice}>
						{#if restarting}<Spinner size={15} label="Restarting" />{/if}
						{restarting ? 'Restarting…' : 'Restart'}
					</button>
				</div>
			</div>

			<!-- Right under the settings above, as its own block: install progress. -->
			{#if version?.update?.status === 'installing'}
				<div class="updateblock installing">
					<p class="type-label installing-head">
						<Spinner size={16} label="Installing update" /> Installing update…
					</p>
					<div class="progressbar">
						<div class="progressfill" style:width="{version.update.progress ?? 0}%"></div>
					</div>
					<p class="type-caption hint">
						{version.update.progress ?? 0}% — the display will restart itself when it's done.
					</p>
				</div>
			{:else if showAvailable && version?.update}
				<div class="updateblock available">
					<p class="type-label">Update available</p>
					{#if version.update.notes?.length}
						<ul class="releasenotes">
							{#each version.update.notes as n (n)}<li class="type-caption">{n}</li>{/each}
						</ul>
					{/if}
					<div class="row">
						<button
							type="button"
							class="pairbtn small"
							disabled={installing}
							onclick={installUpdate}
						>
							{#if installing}<Spinner size={14} />{/if}
							{installing ? 'Starting…' : 'Install now'}
						</button>
						<button type="button" class="laterbtn" onclick={dismissUpdate}>Later</button>
					</div>
				</div>
			{:else if justInstalled}
				<p class="type-caption hint success">Updated successfully — {lastUpdatedLabel}</p>
			{:else if version?.update?.status === 'failed'}
				<div class="updateblock failed">
					<p class="type-label">Update failed</p>
					<p class="type-caption hint">{version.update.error ?? 'Something went wrong.'}</p>
					<button type="button" class="pairbtn small" disabled={checking} onclick={checkUpdates}>
						<RefreshCw size={15} /> Try again
					</button>
				</div>
			{/if}
		</section>

		<!-- Storage -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Data storage</h2>
				<p class="type-caption sub">Keep personal data local on this device, or on a NAS folder.</p>
			</div>
			<StoragePanel />
		</section>

		<!-- Parental lock -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Parental lock</h2>
				<p class="type-caption sub">Require a PIN to open Settings.</p>
			</div>
			<div class="rowset">
				<div class="row">
					<span class="type-label"
						>Lock Settings <span class="hint type-caption"
							>{pinSet ? 'PIN is set' : 'no PIN yet'}</span
						></span
					>
					<button
						type="button"
						class="switch"
						class:on={family.config.kiosk.parentalLock}
						role="switch"
						aria-checked={family.config.kiosk.parentalLock}
						aria-label="Lock Settings"
						onclick={toggleParentalLock}
					>
						<span class="knob"></span>
					</button>
				</div>
				<div class="row">
					<span class="type-label">{pinSet ? 'Change PIN' : 'Set a PIN'}</span>
					<button type="button" class="pairbtn small" onclick={() => (showPinForm = !showPinForm)}
						>{showPinForm ? 'Cancel' : pinSet ? 'Change' : 'Set PIN'}</button
					>
				</div>
				{#if showPinForm}
					<div class="pinform">
						{#if pinSet}
							<input
								class="input"
								type="password"
								inputmode="numeric"
								placeholder="Current PIN"
								bind:value={currentPin}
							/>
						{/if}
						<input
							class="input"
							type="password"
							inputmode="numeric"
							placeholder="New PIN (4–8 digits)"
							bind:value={newPin}
						/>
						<button type="button" class="pairbtn" onclick={savePin}>Save PIN</button>
					</div>
				{/if}
				{#if pinMsg}<p class="type-caption hint">{pinMsg}</p>{/if}
			</div>
		</section>

		<!-- Pairing -->
		<section class="card">
			<div class="cardhead"><h2 class="type-heading">Pair a phone</h2></div>
			<p class="type-body sub">Open the setup wizard to reconfigure from your phone.</p>
			<a class="pairbtn pressable" href="/setup"><QrCode size={18} /> Show pairing code</a>
		</section>

		<!-- Diagnostics -->
		<section class="card">
			<div class="cardhead">
				<h2 class="type-heading">Diagnostics</h2>
				<p class="type-caption sub">
					Records what the device does — wizard steps, settings changes, which tab is open, Wi-Fi
					and Google attempts — so a problem can be diagnosed after the fact. Passwords, secrets and
					tokens are never written.
				</p>
			</div>
			<div class="rowset">
				<div class="row">
					<span class="type-label"
						>Debug logging <span class="hint type-caption">data/debug.log · fetch over SSH</span
						></span
					>
					<button
						type="button"
						class="switch"
						class:on={family.config.debugLogging}
						role="switch"
						aria-checked={family.config.debugLogging}
						aria-label="Debug logging"
						onclick={() => {
							family.config.debugLogging = !family.config.debugLogging;
							uiLog('settings.debugLogging', { on: family.config.debugLogging });
							persist();
						}}
					>
						<span class="knob"></span>
					</button>
				</div>
			</div>
		</section>

		<!-- Factory Reset -->
		<section class="card danger">
			<div class="cardhead"><h2 class="type-heading">Factory Reset</h2></div>
			<p class="type-body sub">
				Returns the device to its just-flashed state — forgetting the Wi-Fi network and resetting
				the device password — then restarts it. You'll be asked for the current password first.
				<strong>This cannot be undone.</strong>
			</p>
			{#if !showResetConfirm}
				<button type="button" class="resetbtn" onclick={() => (showResetConfirm = true)}>
					⚠️ Factory Reset
				</button>
			{:else}
				<div class="resetconfirm">
					<p class="type-body">Are you absolutely sure? This will:</p>
					<ul class="type-body sub resetlist">
						<li>❌ Delete all family profiles and settings</li>
						<li>❌ Clear calendar events and meals</li>
						<li>❌ Remove all photos</li>
						<li>❌ Reset Google Calendar connections</li>
						<li>❌ Clear all chores and rewards</li>
						<li>❌ Forget the Wi-Fi network and restart the device</li>
						<li>❌ Reset the device password back to its factory default</li>
					</ul>
					<div class="resetbtns">
						<button type="button" class="cancelbtn" onclick={() => (showResetConfirm = false)}>
							Cancel
						</button>
						<button
							type="button"
							class="confirmbtn"
							disabled={resetting}
							onclick={performFactoryReset}
						>
							{#if resetting}
								<Spinner size={14} /> Resetting…
							{:else}
								Yes, Delete Everything
							{/if}
						</button>
					</div>
				</div>
			{/if}
			{#if resetMsg}<p class="type-caption hint success">{resetMsg}</p>{/if}
			{#if resetErr}<p class="type-caption hint error">{resetErr}</p>{/if}
		</section>
	{/if}
</div>

<style>
	.settings {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding-top: var(--space-2);
		max-width: 720px;
	}
	.pagehead {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.saved {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		color: var(--color-accent-success);
		opacity: 0;
		transition: opacity var(--dur-quick) var(--ease-out);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}
	.saved.on {
		opacity: 1;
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
	.cardhead {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.divider {
		height: 1px;
		background: var(--color-border-subtle);
		margin: var(--space-1) 0;
	}
	.sub {
		color: var(--color-text-tertiary);
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.lbl {
		color: var(--color-text-secondary);
	}
	.hint {
		display: block;
		color: var(--color-text-tertiary);
		font-weight: var(--weight-regular);
	}
	.updateblock {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-4);
		margin-top: var(--space-2);
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
	}
	.updateblock.failed {
		background: color-mix(in srgb, var(--color-accent-warning) 12%, var(--color-surface));
	}
	.progressbar {
		height: 8px;
		border-radius: var(--radius-pill);
		background: var(--color-border-subtle);
		overflow: hidden;
	}
	.progressfill {
		height: 100%;
		border-radius: var(--radius-pill);
		background: var(--color-accent-success);
		transition: width 0.6s ease;
	}
	.releasenotes {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.releasenotes li {
		padding-left: 14px;
		position: relative;
		color: var(--color-text-secondary);
	}
	.releasenotes li::before {
		content: '›';
		position: absolute;
		left: 0;
		color: var(--color-text-tertiary);
	}
	.laterbtn {
		padding: 8px 14px;
		border-radius: var(--radius-pill);
		color: var(--color-text-tertiary);
		font-weight: var(--weight-medium);
		font-size: var(--text-sm);
	}
	.pinform {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
		padding-top: var(--space-2);
	}
	.pinform .input {
		flex: 1;
		min-width: 140px;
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
	.input {
		width: 100%;
		padding: 12px 14px;
		font-size: var(--text-lg);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface);
		color: var(--color-text-primary);
	}

	/* Orientation picker */
	.orient {
		display: flex;
		gap: var(--space-3);
	}
	.wifichange {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		align-self: flex-start;
		padding: 10px 18px;
		border-radius: var(--radius-pill);
		background: var(--color-surface-elevated);
		color: var(--color-text-primary);
		font-weight: var(--weight-medium);
	}
	.orientbtn {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-4);
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
		flex: 1;
		max-width: 160px;
	}
	.orientbtn.on {
		background: var(--color-surface);
		box-shadow: 0 0 0 2px var(--color-text-primary);
	}
	.frame {
		border: 2px solid var(--color-text-secondary);
		border-radius: 4px;
		background: color-mix(in srgb, var(--color-profile-blue) 30%, white);
	}
	.frame.landscape {
		width: 72px;
		height: 46px;
	}
	.frame.portrait {
		width: 46px;
		height: 72px;
	}
	.frame.auto {
		width: 60px;
		height: 60px;
		display: grid;
		place-items: center;
		color: var(--color-text-secondary);
	}

	/* Rows + switches */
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
	.switch {
		width: 48px;
		height: 28px;
		border-radius: var(--radius-pill);
		background: var(--color-border-subtle);
		padding: 3px;
		display: flex;
		transition: background var(--dur-quick) var(--ease-out);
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
	.pairbtn {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		align-self: flex-start;
		padding: 12px 18px;
		border-radius: var(--radius-pill);
		background: var(--color-text-primary);
		color: var(--color-surface);
		font-weight: var(--weight-semibold);
	}
	.pairbtn.small {
		padding: 7px 14px;
		gap: 6px;
		font-size: var(--text-sm);
	}
	.pairbtn:disabled {
		opacity: 0.5;
	}

	/* Factory reset section */
	.card.danger {
		border-color: color-mix(in srgb, var(--color-accent-warning) 40%, var(--color-border-subtle));
		background: color-mix(in srgb, var(--color-accent-warning) 8%, var(--color-surface));
	}

	.resetbtn {
		display: inline-block;
		padding: 10px 18px;
		background: color-mix(in srgb, var(--color-accent-warning) 60%, var(--color-surface));
		color: var(--color-text-primary);
		border-radius: var(--radius-md);
		font-weight: var(--weight-semibold);
		border: 1px solid
			color-mix(in srgb, var(--color-accent-warning) 40%, var(--color-border-subtle));
		cursor: pointer;
		transition: all 0.2s;
	}

	.resetbtn:hover {
		background: color-mix(in srgb, var(--color-accent-warning) 70%, var(--color-surface));
	}

	.resetconfirm {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-3);
		background: var(--color-surface-elevated);
		border-radius: var(--radius-md);
		border: 1px solid
			color-mix(in srgb, var(--color-accent-warning) 30%, var(--color-border-subtle));
	}

	.resetlist {
		list-style: none;
		padding-left: var(--space-2);
		gap: var(--space-2);
		display: flex;
		flex-direction: column;
	}

	.resetlist li {
		margin: 0;
		padding: 0;
	}

	.resetbtns {
		display: flex;
		gap: var(--space-2);
		justify-content: flex-end;
	}

	.cancelbtn {
		padding: 10px 18px;
		background: var(--color-surface);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-weight: var(--weight-medium);
		cursor: pointer;
		transition: all 0.2s;
	}

	.cancelbtn:hover {
		background: var(--color-surface-elevated);
	}

	.confirmbtn {
		padding: 10px 18px;
		background: color-mix(in srgb, var(--color-accent-warning) 80%, red);
		color: white;
		border: none;
		border-radius: var(--radius-md);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition: all 0.2s;
	}

	.confirmbtn:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-accent-warning) 90%, red);
	}

	.confirmbtn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.hint {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		display: inline-block;
		margin-top: var(--space-2);
	}

	.hint.success {
		background: color-mix(in srgb, var(--color-accent-success) 15%, var(--color-surface));
		color: var(--color-accent-success);
		border: 1px solid
			color-mix(in srgb, var(--color-accent-success) 30%, var(--color-border-subtle));
	}

	.hint.error {
		background: color-mix(in srgb, var(--color-accent-warning) 15%, var(--color-surface));
		color: var(--color-accent-warning);
		border: 1px solid
			color-mix(in srgb, var(--color-accent-warning) 30%, var(--color-border-subtle));
	}

	.installing-head {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.err {
		color: var(--color-accent-warning);
	}
	.locresults {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: 220px;
		overflow-y: auto;
	}
	.locresult {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		width: 100%;
		padding: 10px 12px;
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
		text-align: left;
	}
	.locresult:hover {
		background: color-mix(in srgb, var(--color-text-primary) 6%, var(--color-surface-elevated));
	}
</style>
