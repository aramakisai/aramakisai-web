import { describe, expect, it, vi } from 'vitest';

// route.ts は Payload が再生成しうるため、包みが外れたことをここで検知する
vi.mock('@payload-config', () => ({ default: {} }));
vi.mock('@payloadcms/next/css', () => ({}));
vi.mock('@payloadcms/next/routes', () => {
  const rest = () => () => async () => new Response();
  return { REST_GET: rest(), REST_POST: rest(), REST_PATCH: rest(), REST_PUT: rest(), REST_DELETE: rest(), REST_OPTIONS: rest() };
});
const wrapped = new WeakSet<object>();
vi.mock('./request-jobs', () => ({
  withRequestJobs: (handler: () => Promise<Response>) => {
    const wrapper = async () => handler();
    wrapped.add(wrapper);
    return wrapper;
  },
}));

describe('REST の route', () => {
  it('OPTIONS 以外のメソッドはリクエストのジョブ実行で包まれる', async () => {
    const route = await import('../app/(payload)/api/[...slug]/route');
    for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const) {
      expect(wrapped.has(route[method]), method).toBe(true);
    }
    expect(wrapped.has(route.OPTIONS)).toBe(false);
  });
});
