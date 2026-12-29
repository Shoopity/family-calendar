import { describe, expect, it } from 'vitest';
import { publishLive } from '$lib/server/live';
import { GET } from './+server';

describe('/api/live', () => {
	it('notifies an already-open dashboard when saved data changes', async () => {
		const response = await GET({} as Parameters<typeof GET>[0]);
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();

		expect(decoder.decode((await reader.read()).value)).toContain('data: hello');
		publishLive();
		expect(decoder.decode((await reader.read()).value)).toContain('data: refresh');

		await reader.cancel();
	});
});
