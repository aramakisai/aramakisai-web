import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { PayloadRequest } from 'payload';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { runJobsHandler } from '../endpoints/run-jobs';
import { queueRequestJob, withRequestJobs } from './request-jobs';
import { requestJobStore } from './runner';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

const INVOKER = 'scheduler@example.com';
const PUBLIC_URL = 'https://cms.example.invalid';

describe.skipIf(!hasDatabase)('リクエスト内の実行と入口が重なる場合', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
  let callEndpoint: () => Promise<Record<string, number>>;
  let executive: object;
  const userIds: number[] = [];
  const mediaIds: number[] = [];
  const jobIds: number[] = [];
  const suffix = `${process.pid}-${Date.now()}`;

  const send = (handler: () => Promise<void>) =>
    withRequestJobs(async () => {
      await handler();
      return new Response();
    })(new Request('http://localhost/api/test', { method: 'POST' }), {
      params: Promise.resolve({ slug: ['test'] }),
    });

  async function createInvitee() {
    const user = await payload.create({
      collection: 'users',
      data: { email: `overlap-${suffix}-${userIds.length}@test.local`, role: 'student_exhibitor', resend_invite: true },
      user: executive as never,
      overrideAccess: true,
    });
    userIds.push(user.id as number);
    return user.id as number;
  }

  const inviteStatus = async (id: number) =>
    (await payload.findByID({ collection: 'users', id, overrideAccess: true })).invite_status;

  const jobsOf = async (task: string) =>
    (await query(`select id, total_tried::int as total_tried, processing from payload_jobs where task_slug = '${task}'`))
      .rows;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] });
    const token = await new SignJWT({
      iss: 'https://accounts.google.com',
      aud: `${PUBLIC_URL}/api/jobs/run`,
      email: INVOKER,
      email_verified: true,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setExpirationTime('5m')
      .sign(pair.privateKey);

    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    const { pool } = payload.db as unknown as { pool: { query: typeof query } };
    query = (text) => pool.query(text);

    // 「招待メールを送信」の指定は実行委員の操作でだけ効く
    const created = await payload.create({
      collection: 'users',
      data: { email: `overlap-executive-${suffix}@test.local`, role: 'executive', password: 'executive-Passw0rd!' },
      overrideAccess: true,
    });
    userIds.push(created.id as number);
    executive = { ...created, collection: 'users' };

    const handler = runJobsHandler(keys);
    callEndpoint = async () => {
      const response = (await handler({
        payload,
        headers: new Headers({ authorization: `Bearer ${token}` }),
      } as unknown as PayloadRequest)) as Response;
      expect(response.status).toBe(200);
      return (await response.json()) as Record<string, number>;
    };
  });

  beforeEach(async () => {
    // 入口は残っている行をすべて拾うため、件数を確かめる前に空にする
    await query('delete from payload_jobs');
    vi.stubEnv('CMS_JOBS_INVOKER', INVOKER);
    vi.stubEnv('CMS_PUBLIC_URL', PUBLIC_URL);
    // 本番の SMTP と Cloudflare には接続しない
    vi.spyOn(payload, 'sendEmail').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (jobIds.length) await query(`delete from payload_jobs where id in (${jobIds.splice(0).join(',')})`);
  });

  afterAll(async () => {
    if (!payload) return;
    await query('delete from payload_jobs');
    for (const [collection, ids] of [['media', mediaIds], ['users', userIds]] as const) {
      for (const id of ids) await payload.delete({ collection, id, overrideAccess: true }).catch(() => null);
    }
  });

  it('入口の送信中にリクエスト内の実行が重なっても、招待メールは 1 通', async () => {
    let started!: () => void;
    let release!: () => void;
    const sending = new Promise<void>((resolve) => (started = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(payload.sendEmail).mockImplementation(async () => {
      started();
      await released;
    });
    const run = vi.spyOn(payload.jobs, 'runByID');
    let userId!: number;
    let endpoint!: Promise<Record<string, number>>;

    await send(async () => {
      userId = await createInvitee();
      endpoint = callEndpoint();
      await sending;
    });
    // ここまでで、リクエスト内の実行は入口が送信中のジョブを対象にして終わっている
    release();

    expect(await endpoint).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(payload.sendEmail).toHaveBeenCalledTimes(1);
    expect(await inviteStatus(userId)).toBe('sent');
    expect(await jobsOf('sendInvitation')).toEqual([]);
  });

  it('リクエスト内の送信中に入口が重なっても、招待メールは 1 通', async () => {
    let endpoint: Record<string, number> | undefined;
    vi.mocked(payload.sendEmail).mockImplementation(async () => {
      endpoint ??= await callEndpoint();
    });
    const run = vi.spyOn(payload.jobs, 'runByID');
    let userId!: number;

    await send(async () => {
      userId = await createInvitee();
    });

    expect(endpoint).toMatchObject({ recovered: 0, claimed: 0 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(payload.sendEmail).toHaveBeenCalledTimes(1);
    expect(await inviteStatus(userId)).toBe('sent');
    expect(await jobsOf('sendInvitation')).toEqual([]);
  });

  it('待ち時間付きの purge は、待ち時間の経過後に入口から実行される', async () => {
    const sharp = (await import('sharp')).default;
    const data = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'overlap' },
      file: { data, mimetype: 'image/png', name: `overlap-${suffix}.png`, size: data.length },
      overrideAccess: true,
    });
    mediaIds.push(media.id as number);
    vi.stubEnv('CLOUDFLARE_ZONE_ID', 'zone-int');
    vi.stubEnv('CLOUDFLARE_PURGE_TOKEN', 'token-int');
    const fetchMock = vi.fn(async () => new Response('{"success":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await send(async () => {
      await payload.delete({ collection: 'media', id: media.id, overrideAccess: true });
    });
    await expect(callEndpoint()).resolves.toMatchObject({ claimed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await jobsOf('purgeMediaEdgeCache')).toMatchObject([{ total_tried: 0, processing: false }]);

    // 実時間では待たず、実行予定時刻を過去にする
    await query("update payload_jobs set wait_until = now() - interval '1 second'");
    await expect(callEndpoint()).resolves.toMatchObject({ claimed: 1, succeeded: 1 });

    const bodies = fetchMock.mock.calls.map((call) =>
      JSON.parse((call as unknown as [string, RequestInit])[1].body as string),
    );
    expect(bodies).toContainEqual({ prefixes: [`cms.example.invalid/api/media/serve/${media.id}/`] });
    expect(await jobsOf('purgeMediaEdgeCache')).toEqual([]);
  });

  it('対象外タスクの行は、どちらの経路でも実行も変更もされない', async () => {
    const insert = async (processing: boolean) => {
      const job = await payload.jobs.queue({ task: 'sendInvitation', input: { userId: 1 } });
      jobIds.push(job.id as number);
      await query(
        `update payload_jobs set task_slug = 'inline', processing = ${processing},
         updated_at = now() - interval '11 minutes' where id = ${job.id}`,
      );
      return job.id as number;
    };
    // 実行待ちの行と、回収の条件を満たす処理中の行
    const others = [await insert(false), await insert(true)];
    const snapshot = async () =>
      (await query(`select * from payload_jobs where id in (${others.join(',')}) order by id`)).rows;
    const before = await snapshot();
    const run = vi.spyOn(payload.jobs, 'runByID');

    let userId!: number;
    await send(async () => {
      userId = await createInvitee();
      // 型の上では積めないため、リクエストの記録に直接混ぜる
      requestJobStore.getStore()!.ids.push(...others);
    });
    await expect(callEndpoint()).resolves.toMatchObject({ recovered: 0, claimed: 0 });

    // 対象のジョブは実行されている (経路が動いたうえで対象外が残ったことの確認)
    expect(await inviteStatus(userId)).toBe('sent');
    expect(run).toHaveBeenCalledTimes(1);
    expect(await snapshot()).toEqual(before);
  });
});
