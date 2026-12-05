<script lang="ts">
	/**
	 * Always-available "control this screen from your phone" QR.
	 *
	 * A device with no touch at all keeps the code on screen permanently —
	 * there's no other input method, so the QR must be scannable at any moment
	 * without someone first finding a button to reveal it. Every touch-capable
	 * device collapses it to a small icon instead, tapped open when wanted.
	 *
	 * Keyed off the household's `displayMode` setting when it's been set —
	 * that's a deliberate choice describing the one fixed kiosk, and it's
	 * authoritative once configured. Live browser touch-detection is only a
	 * fallback for the unconfigured case (mid first-run setup, or a family
	 * member's own phone before any `displayMode` exists), because it's
	 * proven unreliable in practice: confirmed on-device, a TV kiosk with no
	 * physical touchscreen had its GPU/DRM stack register a phantom touch
	 * input convincing enough to satisfy every signal checked, permanently
	 * hiding the one QR this component exists to show.
	 */
	import { onMount } from 'svelte';
	import { family } from '$lib/stores/family.svelte';
	import { mirror } from '$lib/stores/mirror.svelte';
	import { QrCode, X, Smartphone } from 'lucide-svelte';

	let expanded = $state(false);

	// Only the display side shows a QR; a phone acting as controller must not.
	const show = $derived(mirror.role !== 'controller');
	// Raw signal only — measured once on mount, never itself the answer.
	// `family.displayMode` is populated by the layout's own effect, which (as
	// a *child* of that layout) can run before or after this component's
	// onMount depending on Svelte's scheduling — confirmed on-device as a
	// real race: displayMode was still null at the exact moment this used to
	// read it in onMount, silently falling through to the unreliable
	// detection path every single time despite the value being correct
	// moments later. Deriving noTouch below instead of freezing it in
	// onMount means it re-evaluates automatically whenever displayMode
	// actually arrives, whichever order things settle in.
	let touchDetected = $state(false);
	onMount(() => {
		touchDetected = !!(
			typeof matchMedia === 'function' &&
			matchMedia('(pointer: coarse)').matches &&
			navigator.maxTouchPoints > 0
		);
	});
	// An explicitly configured screen type wins outright — see the module
	// comment above for why runtime detection isn't trusted once a real
	// answer exists. Falls back to live detection only while displayMode is
	// still unknown (mid first-run setup, or a phone visiting before any
	// household config exists) — defaulting to "no touch" (the fixed-kiosk
	// common case) until that detection actually runs.
	const noTouch = $derived(family.displayMode ? family.displayMode !== 'touch' : !touchDetected);

	$effect(() => {
		if (show) mirror.ensureQr();
	});
</script>

{#if show}
	{#if noTouch}
		<!-- No touch at all: the QR is the only way in, so it's permanent and
		     un-dismissable — but once a phone has actually paired, showing it is
		     pointless (and confusing, since scanning it again does nothing
		     useful). The TopBar's "Phone paired" badge covers the status while
		     paired; this panel just goes quiet until that phone disconnects,
		     when the QR reappears automatically. -->
		{#if !mirror.controllerConnected && mirror.qrSvg}
			<aside class="tvqr" aria-label="Control from your phone">
				<div class="qr">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html mirror.qrSvg}
				</div>
				<div class="cap">
					<span class="type-label"><Smartphone size={14} /> Control from your phone</span>
					<span class="type-caption sub">Scan to add events, lists and more</span>
				</div>
			</aside>
		{/if}
	{:else}
		<!-- Has touch: out of the way until asked for, on this device only. -->
		<button
			type="button"
			class="fab"
			class:actions-visible={!family.readOnly}
			aria-label="Control from your phone"
			title="Control from your phone"
			onclick={() => (expanded = true)}
		>
			<QrCode size={22} />
		</button>

		{#if expanded}
			<div
				class="scrim"
				role="button"
				tabindex="-1"
				aria-label="Close"
				onclick={() => (expanded = false)}
				onkeydown={(e) => e.key === 'Escape' && (expanded = false)}
			></div>
			<div class="modal" role="dialog" aria-modal="true">
				<header class="mhead">
					<h2 class="type-title"><Smartphone size={20} /> Control from your phone</h2>
					<button type="button" class="close" aria-label="Close" onclick={() => (expanded = false)}
						><X size={20} /></button
					>
				</header>
				{#if mirror.qrSvg}
					<div class="qr big">
						<!-- eslint-disable-next-line svelte/no-at-html-tags -->
						{@html mirror.qrSvg}
					</div>
					<p class="type-body sub">
						Scan with your phone camera to add events — they show up here right away.
					</p>
					<code class="url">{mirror.qrUrl}</code>
				{:else}
					<p class="type-body sub">Preparing…</p>
				{/if}
			</div>
		{/if}
	{/if}
{/if}

<style>
	.tvqr {
		position: fixed;
		right: var(--space-4);
		bottom: var(--space-4);
		z-index: 90;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		box-shadow: var(--shadow-float);
	}
	.qr {
		width: clamp(96px, 11vmin, 150px);
		height: clamp(96px, 11vmin, 150px);
		flex: none;
	}
	.qr :global(svg) {
		width: 100%;
		height: 100%;
		display: block;
	}
	.cap {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-width: 190px;
	}
	.cap .type-label {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--color-text-primary);
	}
	.sub {
		color: var(--color-text-secondary);
	}
	.fab {
		position: fixed;
		right: var(--space-5);
		bottom: calc(
			var(--space-5) + var(--bottom-nav-clearance, 0px) + env(safe-area-inset-bottom, 0px)
		);
		z-index: 90;
		display: grid;
		place-items: center;
		width: 52px;
		height: 52px;
		min-width: 44px;
		min-height: 44px;
		border-radius: 50%;
		background: var(--color-surface);
		color: var(--color-text-secondary);
		box-shadow: var(--shadow-float);
	}
	.fab.actions-visible {
		right: calc(var(--space-5) + 52px + 132px + var(--space-3) + var(--space-3) + var(--space-3));
	}
	.fab:active {
		transform: translateY(1px);
	}
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 150;
		background: rgba(20, 20, 20, 0.4);
		backdrop-filter: blur(2px);
	}
	.modal {
		position: fixed;
		z-index: 151;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		width: min(420px, calc(100vw - 32px));
		padding: var(--space-5);
		border-radius: var(--radius-xl);
		background: var(--color-surface);
		box-shadow: var(--shadow-float);
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-3);
		text-align: center;
	}
	.mhead {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
	}
	.mhead h2 {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--color-text-primary);
	}
	.close {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: var(--radius-pill);
		color: var(--color-text-secondary);
	}
	.qr.big {
		width: min(300px, 68vw);
		height: min(300px, 68vw);
	}
	.url {
		font-family: ui-monospace, monospace;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		word-break: break-all;
	}
</style>
