import { json } from '@sveltejs/kit';
import { getChoreLifetimeHistory } from '$lib/server/familydata';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => json(await getChoreLifetimeHistory());
