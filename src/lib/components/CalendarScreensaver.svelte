<script lang="ts">
	import { family } from '$lib/stores/family.svelte';
	import { startOfWeek } from '$lib/time';
	import WeekGrid from './WeekGrid.svelte';

	let now = $state(new Date());
	$effect(() => {
		const id = setInterval(() => (now = new Date()), 60_000);
		return () => clearInterval(id);
	});

	const weekStart = $derived(startOfWeek(now, family.config.view.weekStartsOn));
</script>

<div class="calendar-saver">
	<WeekGrid {weekStart} events={family.data.events} />
</div>

<style>
	.calendar-saver {
		position: fixed;
		inset: 0;
		z-index: 1;
		padding: clamp(12px, 2vw, 32px);
		background: var(--color-canvas);
	}
</style>
