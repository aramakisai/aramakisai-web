import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { queueRequestJob, withRequestJobs } from './request-jobs';
import { requestJobStore, runJobs } from './runner';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

// CSS は vitest が node_modules から読み込めない
vi.mock('@payloadcms/next/css', () => ({}));

describe.skipIf(!hasDatabase)('リクエストが積んだジョブの実行', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
  let calls: number[] = [];
  const restore: (() => void)[] = [];
  /** ハンドラの中で行う追加の処理 */
  let inJob: (userId: number) => Promise<void> = async () => {};

  const req = () => ({ payload }) as never;
  const queue = (userId: number) => queueRequestJob(req(), { task: 'sendInvitation', input: { userId } });
  const send = (handler: () => Promise<Response>) =>
    withRequestJobs(handler)(new Request('http://localhost/api/test', { method: 'POST' }), {
      params: Promise.resolve({ slug: ['test'] }),
    });
  const rows = async () =>
    (await query('select total_tried::int as total_tried, processing from payload_jobs order by id')).rows;

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    const { pool } = payload.db as unknown as { pool: { query: typeof query } };
    query = (text) => pool.query(text);

    for (const task of payload.config.jobs.tasks!) {
      const { handler } = task;
      restore.push(() => void (task.handler = handler));
      task.handler = async ({ input }) => {
        const { userId } = input as { userId: number };
        calls.push(userId);
        await inJob(userId);
        return { output: {} };
      };
    }
  });

  // Payload のインスタンスは後続の describe と共有される
  afterAll(() => restore.forEach((fn) => fn()));

  beforeEach(async () => {
    await query('delete from payload_jobs');
    calls = [];
    inJob = async () => {};
  });

  afterEach(() => vi.restoreAllMocks());

  it('積んだジョブを応答を返す前に実行し、応答はそのまま返す', async () => {
    const original = new Response('ok', { status: 201 });
    let ranBeforeReturn = true;
    const response = await send(async () => {
      await queue(1);
      ranBeforeReturn = calls.length > 0;
      return original;
    });
    expect(ranBeforeReturn).toBe(false);
    expect(response).toBe(original);
    expect(calls).toEqual([1]);
    expect(await rows()).toEqual([]);
  });

  it('記録領域の無い文脈ではキューに入れるだけにする', async () => {
    await queue(1);
    expect(calls).toEqual([]);
    expect(await rows()).toEqual([{ total_tried: 0, processing: false }]);
  });

  it('リクエストが積んでいないジョブは実行しない', async () => {
    await queue(1);
    await send(async () => new Response());
    expect(calls).toEqual([]);
  });

  it('ジョブの処理中に積まれたジョブは記録せず、キューに残す', async () => {
    inJob = async (userId) => {
      if (userId === 1) await queue(2);
    };
    const id = (await payload.jobs.queue({ task: 'sendInvitation', input: { userId: 1 } })).id as number;
    const store = { ids: [] as number[] };
    await requestJobStore.run(store, () => runJobs(payload, { ids: [id], deadline: Date.now() + 30_000 }));
    expect(calls).toEqual([1]);
    expect(store.ids).toEqual([]);
    expect(await rows()).toEqual([{ total_tried: 0, processing: false }]);
  });

  it('ジョブが失敗しても応答を変えず、ジョブは残る', async () => {
    inJob = async () => {
      throw new Error('失敗させるテスト');
    };
    const response = await send(async () => {
      await queue(1);
      return new Response('ok', { status: 200 });
    });
    expect(response.status).toBe(200);
    expect(await rows()).toEqual([{ total_tried: 1, processing: false }]);
  });

  it('JobRunner が例外を投げても応答を返し、ログに出す', async () => {
    const error = vi.spyOn(payload.logger, 'error');
    const original = new Response('ok');
    const response = await send(async () => {
      await queue(1);
      vi.spyOn(payload.db.drizzle, 'execute').mockRejectedValueOnce(new Error('接続できません'));
      return original;
    });
    expect(response).toBe(original);
    expect(calls).toEqual([]);
    expect(error).toHaveBeenCalled();
  });

  it('開始から 30 秒を過ぎたら新たに実行しない', async () => {
    await send(async () => {
      await queue(1);
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
      return new Response();
    });
    vi.restoreAllMocks();
    expect(calls).toEqual([]);
    expect(await rows()).toEqual([{ total_tried: 0, processing: false }]);
  });
});

describe.skipIf(!hasDatabase)('REST の保存で積まれたジョブの実行', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let route: typeof import('../app/(payload)/api/[...slug]/route');
  let token: string;
  const suffix = `${process.pid}-${Date.now()}`;
  const emails: string[] = [];
  const nextEmail = () => {
    const email = `request-jobs-${suffix}-${emails.length}@test.local`;
    emails.push(email);
    return email;
  };

  function rest(method: 'POST' | 'DELETE', path: string, body?: unknown) {
    const request = new Request(`http://localhost:3000/api/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `JWT ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return route[method](request, { params: Promise.resolve({ slug: path.split('/') }) });
  }
  const invite = (email: string) =>
    rest('POST', 'users', { email, role: 'student_exhibitor', resend_invite: true });
  const jobs = async () =>
    (await payload.find({ collection: 'payload-jobs', limit: 0, depth: 0, overrideAccess: true })).docs;
  const clearJobs = () =>
    payload.delete({ collection: 'payload-jobs', where: { id: { exists: true } }, overrideAccess: true });

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    route = await import('../app/(payload)/api/[...slug]/route');

    const email = nextEmail();
    const password = 'executive-Passw0rd!';
    await payload.create({ collection: 'users', data: { email, password, role: 'executive' }, overrideAccess: true });
    token = '';
    token = ((await (await rest('POST', 'users/login', { email, password })).json()) as { token: string }).token;
  });

  beforeEach(async () => {
    await clearJobs();
    // 本番の SMTP には接続しない
    vi.spyOn(payload, 'sendEmail').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await clearJobs();
    await payload.delete({ collection: 'users', where: { email: { in: emails } }, overrideAccess: true });
  });

  it('招待を指定した作成は、応答を返す前にメールを送る', async () => {
    const email = nextEmail();
    const response = await invite(email);

    expect(response.status).toBe(201);
    expect(payload.sendEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(payload.sendEmail).mock.calls[0]![0]).toMatchObject({ to: email });
    expect(await jobs()).toEqual([]);
  });

  it('ジョブを積んだ後に保存が失敗すると、ジョブは残らず何も実行されない', async () => {
    const email = nextEmail();
    let queued = 0;
    const hooks = payload.collections.users.config.hooks.afterChange!;
    hooks.push(async ({ doc, req }) => {
      // 未確定の行は同じトランザクション (req) からだけ見える
      queued = (await payload.find({ collection: 'payload-jobs', limit: 0, req, overrideAccess: true })).totalDocs;
      if (doc.email === email) throw new Error('保存を失敗させるテスト');
      return doc;
    });
    try {
      const run = vi.spyOn(payload.jobs, 'runByID');
      const response = await invite(email);

      expect(response.status).toBe(500);
      expect(queued).toBe(1);
      expect(run).not.toHaveBeenCalled();
      expect(payload.sendEmail).not.toHaveBeenCalled();
      expect(await jobs()).toEqual([]);
    } finally {
      hooks.pop();
    }
  });

  it('ジョブが失敗しても保存の応答は成功のままで、ジョブは再試行の対象に残る', async () => {
    const task = payload.config.jobs.tasks!.find((t) => t.slug === 'sendInvitation')!;
    const handler = task.handler;
    task.handler = async () => {
      throw new Error('失敗させるテスト');
    };
    try {
      const response = await invite(nextEmail());

      expect(response.status).toBe(201);
      expect(await jobs()).toMatchObject([{ totalTried: 1, processing: false, hasError: false }]);
    } finally {
      task.handler = handler;
    }
  });

  it('待ち時間付きの purge は実行せずに残す', async () => {
    const sharp = (await import('sharp')).default;
    const data = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'request-jobs' },
      file: { data, mimetype: 'image/png', name: `request-jobs-${suffix}.png`, size: data.length },
      overrideAccess: true,
    });
    vi.stubEnv('CLOUDFLARE_ZONE_ID', 'zone-int');
    vi.stubEnv('CLOUDFLARE_PURGE_TOKEN', 'token-int');
    vi.stubEnv('CMS_PUBLIC_URL', 'https://cms.example.invalid');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await rest('DELETE', `media/${media.id}`);

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    const remaining = await jobs();
    expect(remaining).toMatchObject([{ taskSlug: 'purgeMediaEdgeCache', totalTried: 0, processing: false }]);
    expect(Date.parse(remaining[0]!.waitUntil!)).toBeGreaterThan(Date.now());
  });
});
