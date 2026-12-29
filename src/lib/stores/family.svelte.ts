/**
 * Reactive family store (runes).
 *
 * Starts empty — a real device has no family until setup writes one — and the
 * SSE layer mutates `data` in place (mutate-don't-spread — the home-display
 * pattern) so the whole UI stays reactive without re-assigning the root
 * object. Per ADR-002, demo data (src/lib/fake) is never imported here or by
 * any production code path.
 *
 * This is the single source the UI reads from; components never import
 * src/lib/fake directly.
 */

import {
	defaultConfig,
	type AppConfig,
	type DisplayMode,
	type PersistedConfigShape
} from '$lib/config';
import { emptyProgress, type FeelingEntry, type ProgressData } from '$lib/kid/progress';
import { defaultRoutinesForAge } from '$lib/kid/routineLibrary';
import { mirror } from './mirror.svelte';
import { dateKey } from '$lib/time';
import {
	routinesOn,
	type FamilyData,
	type FamilyEvent,
	type Profile,
	type Recipe,
	type Reward,
	type RewardClaim,
	type Routine
} from '$lib/types';

export interface LocalEvent {
	id: number;
	title: string;
	startTs: number;
	endTs: number;
	allDay: boolean;
	location?: string;
	profileIds: number[];
	/** Which local calendar this is filed under (LocalCalendar.id) — 1 is the
	 *  default shared "Family" calendar. Independent of profileIds: this is
	 *  "where it's filed", profileIds is "who it's for". */
	calendarId: number;
}

export interface LocalCalendar {
	id: number;
	name: string;
	/** undefined = shared/household calendar; set = "belongs to" one profile. */
	profileId?: number;
}

/** Every device starts with one shared calendar so there's always somewhere
 *  to file a local event, even before anyone creates more. */
const DEFAULT_LOCAL_CALENDARS: LocalCalendar[] = [{ id: 1, name: 'Family' }];

/** Nothing configured yet — a fresh device before/without a real family. */
function emptyFamilyData(): FamilyData {
	return {
		familyName: '',
		timezone: 'UTC',
		weekStartsOn: 1,
		profiles: [],
		events: [],
		routines: [],
		rewards: [],
		stars: [],
		rewardClaims: [],
		feelingsToday: [],
		lists: [],
		meals: [],
		tasks: [],
		recipes: [],
		recipeCategories: [],
		// No live weather source is wired up yet — this is a placeholder, not a
		// reading, until a real integration exists.
		weather: { tempF: 0, condition: 'Unavailable', icon: '—' }
	};
}

class FamilyStore {
	data = $state<FamilyData>(emptyFamilyData());
	config = $state<AppConfig>(defaultConfig);
	progress = $state<ProgressData>(emptyProgress());
	localEvents = $state<LocalEvent[]>([]);
	localCalendars = $state<LocalCalendar[]>(DEFAULT_LOCAL_CALENDARS);
	/** Ids of the shared family-album photos (Photos tab) — for the photo
	 *  screensaver, which mixes these in alongside profile avatars. Not part
	 *  of `data`/FamilyData since it's device asset metadata, not editable
	 *  family content. */
	photoIds = $state<number[]>([]);
	/** 'tv' (no touch — drive from a phone) or 'touch'; null before first boot's pick. */
	displayMode = $state<DisplayMode | null>(null);
	/** Family chose to set up Wi-Fi later. */
	wifiSkipped = $state(false);
	/** For the sunrise/sunset-based auto theme; undefined falls back to a
	 *  default location (src/lib/sun.ts). */
	latitude = $state<number | undefined>(undefined);
	longitude = $state<number | undefined>(undefined);
	/** Human-readable "City, Region" from the location picker — display only;
	 *  latitude/longitude remain the source of truth for sunrise/sunset. */
	locationName = $state<string | undefined>(undefined);
	/** Shared/household addresses — an invite sent to one of these tags every
	 *  profile, not any one person (see sync.ts's attendee matching). */
	sharedEmails = $state<string[]>([]);

	/** Touch devices get on-screen input; TV devices are driven from a phone. */
	get isTouch(): boolean {
		return this.displayMode === 'touch';
	}

	/** No touch means no way to dismiss anything shown over the display. */
	get isTv(): boolean {
		return this.displayMode === 'tv';
	}

	get profiles(): Profile[] {
		return this.data.profiles;
	}

	/** Real screen aspect ratio, kept live by `watchOrientation()` (started once
	 *  from the app shell). Used whenever the configured orientation is 'auto' —
	 *  a stored 'landscape'/'portrait' value goes stale the moment someone
	 *  physically rotates the panel, so auto-detecting from the real viewport is
	 *  the only way the layout reliably matches how the screen is mounted. */
	detectedOrientation = $state<'landscape' | 'portrait'>('landscape');

	/** A phone/tablet that scanned in as a mirror controller is never the
	 *  physically-mounted kiosk — it should always use its own real shape,
	 *  regardless of whatever the household's kiosk orientation is set to. */
	get orientation(): 'landscape' | 'portrait' {
		if (mirror.role === 'controller') return this.detectedOrientation;
		const configured = this.config.view.orientation;
		return configured === 'auto' ? this.detectedOrientation : configured;
	}

	/**
	 * Degrees to visually rotate the rendered page to compensate for a panel
	 * that was physically turned 90° without the OS/compositor rotating its
	 * own framebuffer to match — common on a kiosk Pi with no display-rotate
	 * configured. `detectedOrientation` reads the RAW, unrotated viewport
	 * shape; when a forced (non-'auto') orientation disagrees with it, the
	 * layout alone (sidebar left vs bottom) isn't enough — the actual pixels
	 * are still laid out for the old shape, so they need rotating too.
	 * 'auto' never triggers this: it trusts the raw viewport outright, which
	 * is correct whenever the hardware *does* rotate its own framebuffer.
	 */
	get rotationDeg(): 0 | 90 | -90 {
		if (mirror.role === 'controller') return 0;
		const configured = this.config.view.orientation;
		if (configured === 'auto' || configured === this.detectedOrientation) return 0;
		// Turning a landscape panel 90° clockwise to mount it portrait moves
		// its native top-left corner to the new top-right — so content has to
		// be pre-rotated -90° (counter-clockwise) to land upright afterward.
		// If your panel was actually turned the other way, flip this sign.
		return configured === 'portrait' ? -90 : 90;
	}

	/** Track the real viewport aspect ratio via `matchMedia`. Browser-only —
	 *  call once from a client effect; returns the cleanup function. */
	watchOrientation(): () => void {
		if (typeof matchMedia !== 'function') return () => {};
		const mq = matchMedia('(orientation: portrait)');
		const update = () => (this.detectedOrientation = mq.matches ? 'portrait' : 'landscape');
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	}

	/** Read-only TV mode — editing controls are hidden on the display. */
	get readOnly(): boolean {
		return this.config.kiosk.readOnly;
	}

	/**
	 * Apply persisted config (from config.json) onto the store. App config
	 * (features, view prefs, orientation) is applied wholesale; profiles are
	 * fully synced against `cfg.profiles` — updated in place if they already
	 * exist, added (with starter routines) if new, and dropped if removed —
	 * since profiles can arrive here either from the setup wizard or from
	 * in-app editing. No-op until setup is complete.
	 */
	applyConfig(cfg: PersistedConfigShape) {
		this.config = cfg.app;
		this.displayMode = cfg.displayMode ?? null;
		this.wifiSkipped = !!cfg.wifiSkipped;
		this.latitude = cfg.family.latitude;
		this.longitude = cfg.family.longitude;
		this.locationName = cfg.family.locationName;
		this.sharedEmails = cfg.family.sharedEmails ?? [];
		if (!cfg.setupComplete) return;
		if (cfg.family.name) this.data.familyName = cfg.family.name;
		this.data.weekStartsOn = cfg.family.weekStartsOn;
		this.data.timezone = cfg.family.timezone;

		const keep = new Set(cfg.profiles.map((pc) => pc.id));
		this.data.profiles = this.data.profiles.filter((p) => keep.has(p.id));
		for (const pc of cfg.profiles) {
			let p = this.data.profiles.find((x) => x.id === pc.id);
			if (p) {
				p.name = pc.name;
				p.nickname = pc.nickname;
				p.age = pc.age;
				p.role = pc.role;
				p.color = pc.color;
				p.avatarEmoji = pc.avatarEmoji;
				p.emails = pc.emails;
				p.photoUpdatedAt = pc.photoUpdatedAt;
				p.routinesEnabled = pc.routinesEnabled;
			} else {
				p = {
					id: pc.id,
					name: pc.name,
					nickname: pc.nickname,
					age: pc.age,
					role: pc.role,
					color: pc.color,
					avatarEmoji: pc.avatarEmoji,
					emails: pc.emails,
					photoUpdatedAt: pc.photoUpdatedAt,
					routinesEnabled: pc.routinesEnabled,
					tasks: { done: 0, total: 0 }
				};
				this.data.profiles.push(p);
			}
			// Routines have no server persistence of their own — they're
			// regenerated here from `routinesEnabled` every load, which is why
			// that flag (not the routines array) is the thing that's saved.
			const hasRoutines = this.data.routines.some((r) => r.profileId === pc.id);
			if (routinesOn(p) && !hasRoutines) {
				this.seedRoutinesForProfile(pc.id, pc.age);
			} else if (!routinesOn(p) && hasRoutines) {
				this.data.routines = this.data.routines.filter((r) => r.profileId !== pc.id);
			}
		}
	}

	profile(id: number): Profile | undefined {
		return this.data.profiles.find((p) => p.id === id);
	}

	/** Events involving a profile (empty profileIds = household, shown to all). */
	eventsForProfile(id: number): FamilyEvent[] {
		return this.data.events.filter((e) => e.profileIds.length === 0 || e.profileIds.includes(id));
	}

	routinesForProfile(id: number): Routine[] {
		return this.data.routines.filter((r) => r.profileId === id);
	}

	routine(id: number): Routine | undefined {
		return this.data.routines.find((r) => r.id === id);
	}

	starsFor(id: number): number {
		return this.data.stars.find((s) => s.profileId === id)?.stars ?? 0;
	}

	/** Reflect a star award from the server (routine completion) without a
	 *  full reload — sets rather than increments so it can't drift out of
	 *  sync with the persisted total. */
	setStars(profileId: number, stars: number) {
		const existing = this.data.stars.find((s) => s.profileId === profileId);
		if (existing) existing.stars = stars;
		else this.data.stars.push({ profileId, stars });
	}

	feelingFor(id: number) {
		return this.data.feelingsToday.find((f) => f.profileId === id);
	}

	/**
	 * Apply persisted kid progress: today's step completions, streaks, and
	 * today's feelings. Past days remain queryable via feelingHistory().
	 */
	applyProgress(progress: ProgressData) {
		this.progress = progress;
		const today = dateKey();
		for (const r of this.data.routines) {
			const rp = progress.routines[r.id];
			if (rp) {
				r.streak = {
					current: rp.streakCurrent,
					longest: rp.streakLongest,
					lastCompletedDate: rp.lastCompletedDate
				};
				const doneToday = new Set(rp.completions[today] ?? []);
				for (const step of r.steps) step.done = doneToday.has(step.id);
			}
		}
		// Rebuild today's feelings from progress.
		this.data.feelingsToday = [];
		for (const [pid, byDate] of Object.entries(progress.feelings)) {
			const f = byDate[today];
			if (f) {
				this.data.feelingsToday.push({
					profileId: Number(pid),
					emoji: f.emoji,
					label: f.label,
					loggedAt: new Date()
				});
			}
		}
	}

	// Numeric IDs remain for existing selection/editor APIs. Source fields, not
	// numeric ranges, determine event ownership and keyed-list identity.
	static SYNCED_BASE = 1_000_000;
	static LOCAL_BASE = 2_000_000;

	/**
	 * Merge synced calendar events (from SQLite) into the store. Fully replaced
	 * on each apply (idempotent); leaves demo + local events untouched. The
	 * source provider—not the transformed numeric display ID—identifies rows.
	 */
	applySyncedEvents(
		events: Array<{
			id: number;
			profileIds: number[];
			startTs: number;
			endTs: number;
			allDay: boolean;
			title: string;
			location?: string;
			sourceCalendarId: number;
			sourceEventId: number;
			sourceProvider: string;
		}>
	) {
		this.data.events = this.data.events.filter(
			(event) => event.sourceProvider !== 'google' && event.sourceProvider !== 'ical'
		);
		for (const e of events) {
			this.data.events.push({
				id: FamilyStore.SYNCED_BASE + e.id,
				title: e.title,
				start: new Date(e.startTs * 1000),
				end: new Date(e.endTs * 1000),
				allDay: e.allDay,
				location: e.location,
				profileIds: e.profileIds,
				sourceCalendarId: e.sourceCalendarId,
				sourceEventId: e.sourceEventId,
				sourceProvider: e.sourceProvider
			});
		}
	}

	/** Re-materialize local (user-created) events into data.events. */
	private materializeLocalEvents() {
		this.data.events = this.data.events.filter((event) => event.sourceProvider !== 'local');
		for (const e of this.localEvents) {
			this.data.events.push({
				id: FamilyStore.LOCAL_BASE + e.id,
				title: e.title,
				start: new Date(e.startTs * 1000),
				end: new Date(e.endTs * 1000),
				allDay: e.allDay,
				location: e.location,
				profileIds: e.profileIds,
				sourceProvider: 'local',
				sourceLocalEventId: e.id
			});
		}
	}

	/** Last `days` feelings for a profile, newest first. */
	feelingHistory(profileId: number, days = 7): { date: string; feeling: FeelingEntry }[] {
		const byDate = this.progress.feelings[profileId] ?? {};
		const out: { date: string; feeling: FeelingEntry }[] = [];
		const d = new Date();
		for (let i = 0; i < days; i++) {
			const key = dateKey(d);
			if (byDate[key]) out.push({ date: key, feeling: byDate[key] });
			d.setDate(d.getDate() - 1);
		}
		return out;
	}

	/** Seed age-appropriate default routines for a (new) profile. No-op for adults. */
	seedRoutinesForProfile(profileId: number, age: number) {
		const lib = defaultRoutinesForAge(age);
		let rid = this.data.routines.reduce((m, r) => Math.max(m, r.id), 0);
		let sid = this.data.routines.flatMap((r) => r.steps).reduce((m, s) => Math.max(m, s.id), 0);
		for (const lr of lib) {
			rid += 1;
			this.data.routines.push({
				id: rid,
				profileId,
				name: lr.name,
				timeOfDay: lr.timeOfDay,
				active: true,
				streak: { current: 0, longest: 0 },
				steps: lr.steps.map((ls, i) => {
					sid += 1;
					return {
						id: sid,
						icon: ls.icon,
						label: ls.label,
						estimatedMinutes: ls.estimatedMinutes,
						order: i + 1,
						done: false
					};
				})
			});
		}
	}

	/** Turn routines on/off for a profile (Settings). Persist separately via
	 *  `toPersisted()` + a config save — this only updates local state. */
	setRoutinesEnabled(profileId: number, enabled: boolean) {
		const p = this.profile(profileId);
		if (!p) return;
		p.routinesEnabled = enabled;
		const hasRoutines = this.data.routines.some((r) => r.profileId === profileId);
		if (enabled && !hasRoutines) this.seedRoutinesForProfile(profileId, p.age);
		else if (!enabled && hasRoutines) {
			this.data.routines = this.data.routines.filter((r) => r.profileId !== profileId);
		}
	}

	/** Step ids currently marked done for a routine. */
	doneStepIds(routineId: number): number[] {
		return (
			this.routine(routineId)
				?.steps.filter((s) => s.done)
				.map((s) => s.id) ?? []
		);
	}

	/** Update a routine's streak from a server response. */
	setStreak(routineId: number, current: number, longest: number, lastCompletedDate?: string) {
		const r = this.routine(routineId);
		if (r) r.streak = { current, longest, lastCompletedDate };
	}

	/** Reflect a feelings check-in locally (after persisting). */
	setFeelingToday(profileId: number, emoji: string, label: string) {
		const existing = this.data.feelingsToday.find((f) => f.profileId === profileId);
		if (existing) {
			existing.emoji = emoji;
			existing.label = label;
		} else {
			this.data.feelingsToday.push({ profileId, emoji, label, loggedAt: new Date() });
		}
		const today = dateKey();
		if (!this.progress.feelings[profileId]) this.progress.feelings[profileId] = {};
		this.progress.feelings[profileId][today] = { emoji, label };
	}

	/** Toggle a routine step's completion (mutate in place → reactive). */
	toggleStep(routineId: number, stepId: number) {
		const routine = this.routine(routineId);
		const step = routine?.steps.find((s) => s.id === stepId);
		if (step) step.done = !step.done;
	}

	/** Whether every step of a routine is done. */
	routineComplete(routineId: number): boolean {
		const routine = this.routine(routineId);
		return !!routine && routine.steps.length > 0 && routine.steps.every((s) => s.done);
	}

	/** Snapshot the persistable parts of the store as a full config to save. */
	toPersisted(): PersistedConfigShape {
		return {
			setupComplete: true,
			displayMode: this.displayMode,
			wifiSkipped: this.wifiSkipped,
			family: {
				name: this.data.familyName,
				timezone: this.data.timezone,
				weekStartsOn: this.data.weekStartsOn,
				latitude: this.latitude,
				longitude: this.longitude,
				locationName: this.locationName,
				sharedEmails: this.sharedEmails
			},
			profiles: this.data.profiles.map((p) => ({
				id: p.id,
				name: p.name,
				nickname: p.nickname,
				age: p.age,
				role: p.role,
				color: p.color,
				avatarEmoji: p.avatarEmoji,
				emails: p.emails,
				photoUpdatedAt: p.photoUpdatedAt,
				routinesEnabled: p.routinesEnabled
			})),
			app: this.config
		};
	}

	/** Toggle a list item's completion (mutate in place → reactive). */
	toggleListItem(listId: number, itemId: number) {
		const list = this.data.lists.find((l) => l.id === listId);
		const it = list?.items.find((i) => i.id === itemId);
		if (it) it.completed = !it.completed;
	}

	applyPhotoIds(ids: number[]) {
		this.photoIds = ids;
	}

	setWeather(weather: FamilyData['weather']) {
		this.data.weather = weather;
	}

	/** Apply persisted meals + lists + local events + tasks + recipes + rewards. */
	applyFamilyData(
		data: {
			meals: FamilyData['meals'];
			lists: FamilyData['lists'];
			localEvents?: LocalEvent[];
			localCalendars?: LocalCalendar[];
			tasks?: FamilyData['tasks'];
			recipes?: FamilyData['recipes'];
			recipeCategories?: FamilyData['recipeCategories'];
			stars?: FamilyData['stars'];
			rewardClaims?: FamilyData['rewardClaims'];
			rewards?: FamilyData['rewards'];
		} | null
	) {
		if (!data) return;
		this.data.meals = data.meals;
		this.data.lists = data.lists;
		this.data.tasks = data.tasks ?? [];
		this.data.recipes = data.recipes ?? [];
		this.data.recipeCategories = data.recipeCategories ?? [];
		this.data.stars = data.stars ?? [];
		this.data.rewardClaims = data.rewardClaims ?? [];
		this.data.rewards = data.rewards ?? [];
		this.localEvents = data.localEvents ?? [];
		this.localCalendars = data.localCalendars?.length
			? data.localCalendars
			: DEFAULT_LOCAL_CALENDARS;
		this.materializeLocalEvents();
	}

	/** Snapshot the persistable family content. */
	familyDataSnapshot() {
		return {
			meals: this.data.meals,
			lists: this.data.lists,
			localEvents: this.localEvents,
			localCalendars: this.localCalendars,
			tasks: this.data.tasks,
			recipes: this.data.recipes,
			recipeCategories: this.data.recipeCategories,
			stars: this.data.stars,
			rewardClaims: this.data.rewardClaims,
			rewards: this.data.rewards
		};
	}

	/** Create a new local calendar the family can file events under.
	 *  `profileId` (optional) is just the default placement hint — anyone's
	 *  events can still be filed here regardless. */
	addLocalCalendar(name: string, profileId?: number): LocalCalendar {
		const id = this.localCalendars.reduce((m, c) => Math.max(m, c.id), 0) + 1;
		const cal: LocalCalendar = { id, name, profileId };
		this.localCalendars.push(cal);
		this.persistFamilyData();
		return cal;
	}

	/** Remove a local calendar. Refuses to delete the default shared calendar
	 *  or one that still has events filed under it (move them first). */
	removeLocalCalendar(id: number): boolean {
		if (id === 1) return false;
		if (this.localEvents.some((e) => e.calendarId === id)) return false;
		const i = this.localCalendars.findIndex((c) => c.id === id);
		if (i < 0) return false;
		this.localCalendars.splice(i, 1);
		this.persistFamilyData();
		return true;
	}

	// --- Rewards ---
	reward(id: number): Reward | undefined {
		return this.data.rewards.find((r) => r.id === id);
	}
	/** Add a reward to the ladder (Settings). */
	addReward(name: string, icon: string, starCost: number) {
		if (!name.trim() || starCost < 1) return;
		this.data.rewards.push({
			id: this.nextId(this.data.rewards),
			name: name.trim(),
			icon,
			starCost: Math.round(starCost),
			active: true
		});
		this.persistFamilyData();
	}
	removeReward(id: number) {
		const i = this.data.rewards.findIndex((r) => r.id === id);
		if (i >= 0) this.data.rewards.splice(i, 1);
		this.persistFamilyData();
	}
	/** Rewards a child can currently afford, cheapest first. */
	nextReward(profileId: number): Reward | undefined {
		const stars = this.starsFor(profileId);
		return this.data.rewards
			.filter((r) => r.active && r.starCost > stars)
			.sort((a, b) => a.starCost - b.starCost)[0];
	}
	claimsFor(profileId: number): RewardClaim[] {
		return this.data.rewardClaims
			.filter((c) => c.profileId === profileId)
			.sort((a, b) => b.ts - a.ts);
	}
	/** Redeem a reward: deduct stars and record the claim. Returns success. */
	claimReward(rewardId: number, profileId: number): boolean {
		const reward = this.reward(rewardId);
		if (!reward) return false;
		const balance = this.data.stars.find((s) => s.profileId === profileId);
		if (!balance || balance.stars < reward.starCost) return false;
		balance.stars -= reward.starCost;
		this.data.rewardClaims.push({
			id: this.nextId(this.data.rewardClaims),
			rewardId,
			profileId,
			rewardName: reward.name,
			icon: reward.icon,
			starCost: reward.starCost,
			ts: Date.now()
		});
		this.persistFamilyData();
		return true;
	}

	// --- Tasks ---
	tasksFor(profileId?: number): FamilyData['tasks'] {
		return profileId === undefined
			? this.data.tasks
			: this.data.tasks.filter((t) => t.profileId === profileId);
	}
	addTask(text: string, profileId?: number, dueDate?: string) {
		if (!text.trim()) return;
		this.data.tasks.push({
			id: this.nextId(this.data.tasks),
			text: text.trim(),
			done: false,
			profileId,
			dueDate
		});
		this.persistFamilyData();
	}
	toggleTask(id: number) {
		const t = this.data.tasks.find((x) => x.id === id);
		if (t) t.done = !t.done;
		this.persistFamilyData();
	}
	removeTask(id: number) {
		const i = this.data.tasks.findIndex((x) => x.id === id);
		if (i >= 0) this.data.tasks.splice(i, 1);
		this.persistFamilyData();
	}

	// --- Recipes ---
	addRecipe(r: Omit<FamilyData['recipes'][number], 'id'>): Recipe {
		if (r.sourceUrl) {
			const existing = this.recipeByUrl(r.sourceUrl);
			if (existing) return existing;
		}
		const recipe = { ...r, id: this.nextId(this.data.recipes) };
		this.data.recipes.push(recipe);
		this.persistFamilyData();
		return recipe;
	}
	/** Find a saved recipe with the same source URL (avoid re-importing). */
	recipeByUrl(url: string): Recipe | undefined {
		return this.data.recipes.find((r) => r.sourceUrl && r.sourceUrl === url);
	}
	updateRecipe(id: number, r: Omit<FamilyData['recipes'][number], 'id'>) {
		const i = this.data.recipes.findIndex((x) => x.id === id);
		if (i >= 0) this.data.recipes[i] = { ...r, id };
		this.persistFamilyData();
	}
	removeRecipe(id: number) {
		const i = this.data.recipes.findIndex((x) => x.id === id);
		if (i >= 0) this.data.recipes.splice(i, 1);
		for (const meal of this.data.meals) {
			if (meal.recipeId === id) meal.recipeId = undefined;
		}
		this.persistFamilyData();
	}

	addRecipeCategory(name: string): string | null {
		const category = name.trim();
		if (!category || category.length > 40) return null;
		if (
			category.toLocaleLowerCase() === 'uncategorized' ||
			this.data.recipeCategories.some(
				(existing) => existing.trim().toLocaleLowerCase() === category.toLocaleLowerCase()
			)
		) {
			return null;
		}
		this.data.recipeCategories.push(category);
		this.persistFamilyData();
		return category;
	}

	renameRecipeCategory(previousName: string, nextName: string): boolean {
		const next = nextName.trim();
		const index = this.data.recipeCategories.findIndex(
			(c) => c.toLocaleLowerCase() === previousName.trim().toLocaleLowerCase()
		);
		if (
			index < 0 ||
			!next ||
			next.length > 40 ||
			next.toLocaleLowerCase() === 'uncategorized' ||
			this.data.recipeCategories.some(
				(category, categoryIndex) =>
					categoryIndex !== index &&
					category.trim().toLocaleLowerCase() === next.toLocaleLowerCase()
			)
		) {
			return false;
		}
		const oldName = this.data.recipeCategories[index];
		this.data.recipeCategories[index] = next;
		for (const recipe of this.data.recipes) {
			if (recipe.category?.toLocaleLowerCase() === oldName.toLocaleLowerCase()) {
				recipe.category = next;
			}
		}
		this.persistFamilyData();
		return true;
	}

	removeRecipeCategory(name: string) {
		const category = this.data.recipeCategories.find(
			(item) => item.toLocaleLowerCase() === name.trim().toLocaleLowerCase()
		);
		this.data.recipeCategories = this.data.recipeCategories.filter((item) => item !== category);
		for (const recipe of this.data.recipes) {
			if (recipe.category?.toLocaleLowerCase() === category?.toLocaleLowerCase()) {
				recipe.category = undefined;
			}
		}
		this.persistFamilyData();
	}

	/** Create a local (on-device) calendar event. */
	addLocalEvent(e: Omit<LocalEvent, 'id'>): LocalEvent {
		const id = this.localEvents.reduce((m, x) => Math.max(m, x.id), 0) + 1;
		const ev = { ...e, id };
		this.localEvents.push(ev);
		this.materializeLocalEvents();
		this.persistFamilyData();
		return ev;
	}

	removeLocalEvent(localId: number) {
		const i = this.localEvents.findIndex((x) => x.id === localId);
		if (i >= 0) this.localEvents.splice(i, 1);
		this.materializeLocalEvents();
		this.persistFamilyData();
	}

	/** Whether an event came from the user's local calendar. */
	isLocalEvent(event: FamilyEvent): boolean {
		return event.sourceProvider === 'local' && event.sourceLocalEventId !== undefined;
	}
	localIdOf(event: FamilyEvent): number | undefined {
		return event.sourceLocalEventId;
	}

	private fdTimer?: ReturnType<typeof setTimeout>;
	/** Persist meals + lists to the server (debounced). Client-only. */
	persistFamilyData() {
		clearTimeout(this.fdTimer);
		this.fdTimer = setTimeout(() => {
			fetch('/api/family-data', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(this.familyDataSnapshot())
			}).catch(() => {});
		}, 400);
	}

	private nextId(items: { id: number }[]): number {
		return items.reduce((m, x) => Math.max(m, x.id), 0) + 1;
	}

	addListItem(listId: number, text: string) {
		const list = this.data.lists.find((l) => l.id === listId);
		if (!list || !text.trim()) return;
		list.items.push({ id: this.nextId(list.items), text: text.trim(), completed: false });
	}

	removeListItem(listId: number, itemId: number) {
		const list = this.data.lists.find((l) => l.id === listId);
		if (!list) return;
		const i = list.items.findIndex((x) => x.id === itemId);
		if (i >= 0) list.items.splice(i, 1);
	}

	addList(name: string, kind: FamilyData['lists'][number]['kind'] = 'custom', icon = '📝') {
		if (!name.trim()) return;
		this.data.lists.push({
			id: this.nextId(this.data.lists),
			name: name.trim(),
			kind,
			icon,
			items: []
		});
	}

	/** Set (or clear) the meal for a date + type. Optionally link a recipe. */
	setMeal(
		date: string,
		mealType: FamilyData['meals'][number]['mealType'],
		name: string,
		emoji: string,
		recipeId?: number | null
	) {
		const existing = this.data.meals.find((m) => m.date === date && m.mealType === mealType);
		if (!name.trim()) {
			if (existing) this.data.meals.splice(this.data.meals.indexOf(existing), 1);
			return;
		}
		if (existing) {
			existing.name = name.trim();
			existing.emoji = emoji;
			if (recipeId !== undefined) existing.recipeId = recipeId ?? undefined;
		} else {
			this.data.meals.push({
				id: this.nextId(this.data.meals),
				date,
				mealType,
				name: name.trim(),
				emoji,
				recipeId: recipeId ?? undefined
			});
		}
	}

	/** Plan a saved recipe onto a specific day + meal slot. */
	planRecipe(date: string, mealType: FamilyData['meals'][number]['mealType'], recipe: Recipe) {
		this.setMeal(date, mealType, recipe.name, recipe.emoji, recipe.id);
		this.persistFamilyData();
	}
}

export const family = new FamilyStore();
