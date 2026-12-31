import net from 'node:net';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('招待メールの送信', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  const createdUserIds: number[] = [];

  const suffix = String(process.pid);
  let emailCounter = 0;
  const nextEmail = () => `invitee-${suffix}-${emailCounter++}@test.local`;

  let executive: { id: number };

  // CI の空 DB には site_settings の行が無く、必須の祭名を欠いた更新は検証で落ちる
  const setContactUrl = async (url: string | null) => {
    const current = await payload.findGlobal({ slug: 'site_settings', overrideAccess: true });
    await payload.updateGlobal({
      slug: 'site_settings',
      data: { name: current.name || 'テスト祭', exhibitor_contact_url: url },
      overrideAccess: true,
    });
  };

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });

    await setContactUrl('https://aramakisai.com/contact');

    executive = (await payload.create({
      collection: 'users',
      data: {
        email: `executive-${suffix}@test.local`,
        role: 'executive',
        password: 'executive-Passw0rd!',
      },
      overrideAccess: true,
    })) as { id: number };
    createdUserIds.push(executive.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await setContactUrl('https://aramakisai.com/contact');
  });

  afterAll(async () => {
    if (!payload) return;
    for (const id of createdUserIds) {
      await payload.delete({ collection: 'users', id, overrideAccess: true }).catch(() => null);
    }
  });

  /** send を付けると実行委員が「招待メールを送信」にチェックして作成した状態になる */
  async function createExhibitor(email: string, send = true) {
    const user = (await payload.create({
      collection: 'users',
      data: { email, role: 'student_exhibitor', ...(send && { resend_invite: true }) },
      user: executive,
      overrideAccess: true,
    })) as { id: number };
    createdUserIds.push(user.id);
    return user;
  }

  /** REST 相当: access 評価を通す (executive の canCreate 経由) */
  async function createExhibitorViaRest(email: string) {
    const user = (await payload.create({
      collection: 'users',
      data: { email, role: 'student_exhibitor', resend_invite: true },
      user: executive,
      overrideAccess: false,
    })) as { id: number };
    createdUserIds.push(user.id);
    return user;
  }

  async function resetPasswordToken(id: number): Promise<{ token: string | null; expiration: string | null }> {
    const raw = (await payload.db.findOne({
      collection: 'users',
      where: { id: { equals: id } },
    })) as { resetPasswordToken?: string | null; resetPasswordExpiration?: string | null } | null;
    return {
      token: raw?.resetPasswordToken ?? null,
      expiration: raw?.resetPasswordExpiration ?? null,
    };
  }

  // 同じ DB を他 agent の結合テストが並行して使うため、payload.jobs.run() が拾う
  // 既定 10 件の中に自分のジョブが入らないことがある。userId で対象のジョブを
  // 名指しして runByID することで、キューの混雑と無関係に確認できるようにする。
  async function runInvitationJob(userId: number): Promise<void> {
    const { docs } = await payload.find({
      collection: 'payload-jobs',
      where: {
        and: [{ taskSlug: { equals: 'sendInvitation' } }, { 'input.userId': { equals: userId } }],
      },
      sort: '-createdAt',
      limit: 1,
      overrideAccess: true,
    });
    const job = docs[0] as { id: number } | undefined;
    if (!job) throw new Error(`userId=${userId} 宛の sendInvitation ジョブが見つからない`);
    await payload.jobs.runByID({ id: job.id, overrideAccess: true });
  }

  it('送信を指定して作成すると招待メールが 1 通送られ、送信済みと記録される', async () => {
    const email = nextEmail();
    const sendEmail = vi.spyOn(payload, 'sendEmail');
    const user = await createExhibitor(email);

    await runInvitationJob(user.id);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [message] = sendEmail.mock.calls[0];
    expect(message.to).toBe(email);
    expect(message.subject).toBe('【荒牧祭】HP企画ページの入稿用アカウントのご案内');
    expect(message.html).toContain('/admin/reset/');
    expect(message.html).toContain('https://aramakisai.com/contact');
    expect(message.html).not.toContain('パスワード:');

    const updated = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
    expect(updated.invite_status).toBe('sent');
    expect(updated.invite_sent_at).toBeTruthy();
    expect(updated.invite_error).toBeFalsy();
  });

  async function queuedInvitationJobs(userId: number) {
    const { docs } = await payload.find({
      collection: 'payload-jobs',
      where: {
        and: [{ taskSlug: { equals: 'sendInvitation' } }, { 'input.userId': { equals: userId } }],
      },
      overrideAccess: true,
    });
    return docs;
  }

  it('送信を指定せず作成しただけでは招待ジョブが積まれず、編集画面のチェックで初めて積まれる', async () => {
    const user = await createExhibitor(nextEmail(), false);
    expect(await queuedInvitationJobs(user.id)).toHaveLength(0);
    const created = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
    expect(created.invite_status).toBeFalsy();

    await payload.update({
      collection: 'users',
      id: user.id,
      data: { resend_invite: true },
      user: executive,
      overrideAccess: true,
    });
    expect(await queuedInvitationJobs(user.id)).toHaveLength(1);
  });

  it('問い合わせ先URLが未設定でも送信され、本文に問い合わせ先が含まれず送信済みと記録される', async () => {
    await setContactUrl(null);
    const sendEmail = vi.spyOn(payload, 'sendEmail');
    const user = await createExhibitor(nextEmail());

    await runInvitationJob(user.id);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [message] = sendEmail.mock.calls[0];
    expect(message.html).not.toContain('ご不明な点は、下記のフォームからお問い合わせください。');

    const updated = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
    expect(updated.invite_status).toBe('sent');
    expect(updated.invite_error).toBeFalsy();
  });

  it('REST相当 (実行委員・access評価あり) で作成しても招待メールが 1 通送られ、本文にパスワードが含まれない', async () => {
    const email = nextEmail();
    const sendEmail = vi.spyOn(payload, 'sendEmail');
    const user = await createExhibitorViaRest(email);

    await runInvitationJob(user.id);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [message] = sendEmail.mock.calls[0];
    expect(message.to).toBe(email);
    expect(message.html).not.toContain('パスワード:');
  });

  it('送信に失敗しても作成は成功し、送信失敗と記録される', async () => {
    const user = await createExhibitor(nextEmail());
    vi.spyOn(payload, 'sendEmail').mockRejectedValueOnce(new Error('smtp down'));

    await runInvitationJob(user.id);

    const updated = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
    expect(updated.invite_status).toBe('failed');
    expect(updated.invite_error).toBe('送信できたか確認できませんでした: smtp down');
  });

  it('production で SMTP_HOST 未設定だと送信されず送信失敗と記録される', async () => {
    const user = await createExhibitor(nextEmail());
    const sendEmail = vi.spyOn(payload, 'sendEmail');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_HOST', '');

    await runInvitationJob(user.id);

    expect(sendEmail).not.toHaveBeenCalled();
    const updated = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
    expect(updated.invite_status).toBe('failed');
    expect(updated.invite_error).toBe('送信に失敗しました: メール送信の設定がありません');
  });

  it('期限切れの招待リンクは M-E06 で拒否される', async () => {
    const user = await createExhibitor(nextEmail());
    await runInvitationJob(user.id);
    const { token } = await resetPasswordToken(user.id);
    expect(token).toBeTruthy();

    await payload.db.updateOne({
      collection: 'users',
      id: user.id,
      data: { resetPasswordExpiration: new Date(Date.now() - 1000).toISOString() },
    });

    await expect(
      payload.resetPassword({
        collection: 'users',
        data: { token: token as string, password: 'new-Passw0rd!' },
        overrideAccess: true,
      }),
    ).rejects.toMatchObject({
      message: 'リンクが無効です。パスワード設定済みの場合はログイン画面の「パスワードをお忘れですか？」から再設定してください。未設定の場合は実行委員に招待メールの再送を依頼してください。',
      status: 403,
    });
  });

  it('再送すると以前のリンクが無効になり、新しいリンクでパスワードを設定してログインできる', async () => {
    const email = nextEmail();
    const user = await createExhibitor(email, false);
    await payload.update({
      collection: 'users',
      id: user.id,
      data: { resend_invite: true },
      user: executive,
      overrideAccess: true,
    });
    await runInvitationJob(user.id);
    const first = await resetPasswordToken(user.id);
    expect(first.token).toBeTruthy();

    await payload.update({
      collection: 'users',
      id: user.id,
      data: { resend_invite: true },
      user: executive,
      overrideAccess: true,
    });
    await runInvitationJob(user.id);
    const second = await resetPasswordToken(user.id);
    expect(second.token).toBeTruthy();
    expect(second.token).not.toBe(first.token);

    await expect(
      payload.resetPassword({
        collection: 'users',
        data: { token: first.token as string, password: 'old-Passw0rd!' },
        overrideAccess: true,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await payload.resetPassword({
      collection: 'users',
      data: { token: second.token as string, password: 'new-Passw0rd!' },
      overrideAccess: true,
    });

    const loginResult = await payload.login({
      collection: 'users',
      data: { email, password: 'new-Passw0rd!' },
      overrideAccess: true,
    });
    expect(loginResult.user?.role).toBe('student_exhibitor');
  });

  it('作成が失敗するとジョブも残らず送信されない', async () => {
    const email = nextEmail();
    // role: executive はジョブを積まないため、後続の失敗だけを観測できる状態を作る
    const blocker = (await payload.create({
      collection: 'users',
      data: { email, role: 'executive', password: 'blocker-Passw0rd!' },
      overrideAccess: true,
    })) as { id: number };
    createdUserIds.push(blocker.id);
    const sendEmail = vi.spyOn(payload, 'sendEmail');

    // 同じメールアドレスでの作成は unique 制約で失敗する。ジョブは作成と同じ
    // トランザクションに入るため、作成が失敗すればジョブも積まれない (キューに
    // 対象ユーザーが存在しないため runInvitationJob は使えない。sendEmail が
    // 一度も呼ばれないことで、ジョブが積まれなかったことを確認する)。
    await expect(
      payload.create({
        collection: 'users',
        data: { email, role: 'student_exhibitor' },
        overrideAccess: true,
      }),
    ).rejects.toThrow();

    expect(sendEmail).not.toHaveBeenCalled();
  });

  describe('同じジョブの重複実行', () => {
    // 複数レプリカが同じジョブを同時に取った状態を、同一 jobId での直接呼び出しで再現する
    async function callSend(userId: number, jobId: number) {
      const { sendInvitation } = await import('./invitation');
      return sendInvitation({ req: { payload } as never, userId, jobId });
    }
    const nextJobId = () => 900_000_000 + Math.floor(Math.random() * 1_000_000);

    it('同時に 2 回実行しても送信は 1 回', async () => {
      const user = await createExhibitor(nextEmail(), false);
      const sendEmail = vi.spyOn(payload, 'sendEmail');
      const jobId = nextJobId();

      const results = await Promise.allSettled([callSend(user.id, jobId), callSend(user.id, jobId)]);

      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(results.filter((r) => r.status === 'fulfilled' && r.value.kind === 'sent')).toHaveLength(1);
    });

    it('成功した後の重複実行が失敗しても sent を failed に上書きしない', async () => {
      const user = await createExhibitor(nextEmail(), false);
      const jobId = nextJobId();
      await callSend(user.id, jobId);
      const sendEmail = vi.spyOn(payload, 'sendEmail').mockRejectedValue(new Error('auth failed'));

      const second = await callSend(user.id, jobId);

      expect(second.kind).toBe('skipped');
      expect(sendEmail).not.toHaveBeenCalled();
      const after = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
      expect(after.invite_status).toBe('sent');
      expect(after.invite_error).toBeFalsy();
    });

    it('別ジョブ (再送・失敗後の再投入) は送信される', async () => {
      const user = await createExhibitor(nextEmail(), false);
      const sendEmail = vi.spyOn(payload, 'sendEmail');
      const first = nextJobId();
      await callSend(user.id, first);

      const resent = await callSend(user.id, first + 1);

      expect(resent.kind).toBe('sent');
      expect(sendEmail).toHaveBeenCalledTimes(2);
    });

    it('送信権を取ったまま落ちたジョブがあっても、別ジョブで送信できる', async () => {
      const user = await createExhibitor(nextEmail(), false);
      const { sql } = await import('@payloadcms/db-postgres');
      const crashed = nextJobId();
      await payload.db.drizzle.execute(
        sql`UPDATE "users" SET "invite_claimed_job" = ${crashed} WHERE "id" = ${user.id}`,
      );
      const sendEmail = vi.spyOn(payload, 'sendEmail');

      expect((await callSend(user.id, crashed + 1)).kind).toBe('sent');
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });
  });

  describe('送信結果の分類 (ダミー SMTP)', () => {
    type Mode = 'ok' | 'reject-auth' | 'close-before-greeting' | 'drop-after-body';

    let transportOptions: Record<string, unknown>;
    let server: net.Server | undefined;
    const sockets = new Set<net.Socket>();
    let delivered = 0;

    // maxRequeues などの本番設定のまま送るため、payload.config が組み立てた値を取り出す
    beforeAll(async () => {
      vi.resetModules();
      vi.stubEnv('SMTP_HOST', '127.0.0.1');
      vi.stubEnv('SMTP_PORT', '587');
      vi.stubEnv('SMTP_USER', 'dummy-user');
      vi.stubEnv('SMTP_PASSWORD', 'dummy');
      vi.doMock('@payloadcms/email-nodemailer', () => ({
        nodemailerAdapter: (args: { transportOptions: Record<string, unknown> }) => {
          transportOptions = args.transportOptions;
        },
      }));
      await (await import('../payload.config')).default;
      vi.doUnmock('@payloadcms/email-nodemailer');
      vi.resetModules();
      vi.unstubAllEnvs();
    });

    afterEach(async () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise((resolve) => (server?.listening ? server.close(resolve) : resolve(null)));
    });

    function serve(socket: net.Socket, mode: Mode) {
      sockets.add(socket);
      socket.on('error', () => {});
      if (mode === 'close-before-greeting') return void socket.end();
      let inBody = false;
      let buffer = '';
      const reply = (line: string) => socket.write(`${line}\r\n`);
      reply('220 dummy ESMTP');
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        let end: number;
        while ((end = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (inBody) {
            if (line !== '.') continue;
            inBody = false;
            if (mode === 'drop-after-body') return void socket.destroy();
            delivered++;
            reply('250 queued');
          } else if (line.startsWith('EHLO')) reply('250-dummy\r\n250 AUTH PLAIN');
          else if (line.startsWith('AUTH')) reply(mode === 'reject-auth' ? '535 denied' : '235 ok');
          else if (line === 'DATA') {
            inBody = true;
            reply('354 go');
          } else reply('250 ok');
        }
      });
    }

    /** mode が 'refused' なら誰も待ち受けていないポートへ送る */
    async function useSmtp(mode: Mode | 'refused') {
      delivered = 0;
      server = net.createServer((socket) => serve(socket, mode as Mode));
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as net.AddressInfo;
      if (mode === 'refused') await new Promise((resolve) => server!.close(resolve));

      const { nodemailerAdapter } = await import('@payloadcms/email-nodemailer');
      const adapter = await nodemailerAdapter({
        defaultFromAddress: 'noreply@example.com',
        defaultFromName: 'test',
        skipVerify: true,
        transportOptions: { ...transportOptions, port, requireTLS: false, ignoreTLS: true },
      });
      const { sendEmail } = adapter({ payload });
      return vi.spyOn(payload, 'sendEmail').mockImplementation(sendEmail);
    }

    const userRecord = async (id: number) => {
      const user = await payload.findByID({ collection: 'users', id, overrideAccess: true });
      return {
        status: user.invite_status ?? null,
        error: user.invite_error ?? null,
        claimed: user.invite_claimed_job ?? null,
      };
    };

    const invitationJob = async (userId: number) =>
      (await queuedInvitationJobs(userId))[0] as unknown as
        | { id: number; totalTried: number; hasError: boolean; error?: { cancelled?: boolean } }
        | undefined;

    it('transportOptions に再キューの上限がある', () => {
      expect(transportOptions.maxRequeues).toBe(2);
    });

    it('受理されれば sent を記録し、ジョブは残らない', async () => {
      await useSmtp('ok');
      const user = await createExhibitor(nextEmail());

      await runInvitationJob(user.id);

      expect(delivered).toBe(1);
      expect(await userRecord(user.id)).toMatchObject({ status: 'sent', error: null });
      expect(await invitationJob(user.id)).toBeUndefined();
    });

    it.each([
      ['reject-auth', /Invalid login/],
      ['refused', /ECONNREFUSED/],
      ['close-before-greeting', /Reached maximum number of retries/],
    ] as const)('%s は失敗を記録して確保を外し、定義の回数まで再試行する', async (mode, reason) => {
      await useSmtp(mode);
      const user = await createExhibitor(nextEmail());

      for (const attempt of [1, 2, 3]) {
        await runInvitationJob(user.id);
        const record = await userRecord(user.id);
        expect(record).toMatchObject({ status: 'failed', claimed: null });
        expect(record.error).toMatch(/^送信に失敗しました: /);
        expect(record.error).toMatch(reason);
        expect(await invitationJob(user.id)).toMatchObject({
          totalTried: attempt,
          hasError: attempt === 3,
        });
      }
      expect((await invitationJob(user.id))?.error?.cancelled).toBeFalsy();
    });

    it('本文送信後の切断は確保を外さず、再試行させずに終える', async () => {
      await useSmtp('drop-after-body');
      const user = await createExhibitor(nextEmail());

      await runInvitationJob(user.id);

      const job = await invitationJob(user.id);
      // Payload はキャンセルしたジョブの totalTried を加算しない
      expect(job).toMatchObject({ totalTried: 0, hasError: true, error: { cancelled: true } });
      const record = await userRecord(user.id);
      expect(record).toMatchObject({ status: 'failed', claimed: job?.id });
      expect(record.error).toMatch(/^送信できたか確認できませんでした/);
    });

    it('結果を記録する前に止まったジョブの再実行は、送らずに失敗として終える', async () => {
      const sendEmail = await useSmtp('ok');
      const user = await createExhibitor(nextEmail());
      const jobId = (await invitationJob(user.id))!.id;
      const { sql } = await import('@payloadcms/db-postgres');
      await payload.db.drizzle.execute(
        sql`UPDATE "users" SET "invite_claimed_job" = ${jobId}, "invite_status" = NULL WHERE "id" = ${user.id}`,
      );

      await runInvitationJob(user.id);

      expect(sendEmail).not.toHaveBeenCalled();
      expect(await invitationJob(user.id)).toMatchObject({
        hasError: true,
        error: { cancelled: true },
      });
      expect(await userRecord(user.id)).toEqual({
        status: 'failed',
        error: '送信できたか確認できませんでした',
        claimed: jobId,
      });
    });

    it('結果を記録済みのジョブの再実行は何もしない', async () => {
      const sendEmail = await useSmtp('ok');
      const user = await createExhibitor(nextEmail());
      const jobId = (await invitationJob(user.id))!.id;
      const { sql } = await import('@payloadcms/db-postgres');
      await payload.db.drizzle.execute(
        sql`UPDATE "users" SET "invite_claimed_job" = ${jobId}, "invite_status" = 'sent' WHERE "id" = ${user.id}`,
      );

      await runInvitationJob(user.id);

      expect(sendEmail).not.toHaveBeenCalled();
      expect(await invitationJob(user.id)).toBeUndefined();
      expect(await userRecord(user.id)).toMatchObject({ status: 'sent', error: null });
    });

    it('再送の確保で前回の招待の状態が空になる', async () => {
      const user = await createExhibitor(nextEmail(), false);
      const { sql } = await import('@payloadcms/db-postgres');
      await payload.db.drizzle.execute(
        sql`UPDATE "users" SET "invite_status" = 'sent' WHERE "id" = ${user.id}`,
      );
      let during: unknown = 'not called';
      vi.spyOn(payload, 'sendEmail').mockImplementation(async () => {
        during = (await userRecord(user.id)).status;
      });
      await payload.update({
        collection: 'users',
        id: user.id,
        data: { resend_invite: true },
        user: executive,
        overrideAccess: true,
      });

      await runInvitationJob(user.id);

      expect(during).toBeNull();
    });
  });

  describe('設定済みアカウント', () => {
    async function activatedExhibitor() {
      const user = await createExhibitor(nextEmail(), false);
      await payload.update({
        collection: 'users',
        id: user.id,
        data: { activated_at: new Date().toISOString() },
        overrideAccess: true,
      });
      return user;
    }

    it('resend_invite を付けて更新してもジョブが積まれない', async () => {
      const user = await activatedExhibitor();
      await payload.update({
        collection: 'users',
        id: user.id,
        data: { resend_invite: true },
        user: executive,
        overrideAccess: true,
      });
      expect(await queuedInvitationJobs(user.id)).toHaveLength(0);
    });

    it('sendInvitation を直接呼んでも送信もトークン発行もされず invite_* も変わらない', async () => {
      const user = await activatedExhibitor();
      const sendEmail = vi.spyOn(payload, 'sendEmail');
      const { sendInvitation } = await import('./invitation');

      const result = await sendInvitation({ req: { payload } as never, userId: user.id, jobId: 1 });

      expect(result.kind).toBe('skipped');
      expect(sendEmail).not.toHaveBeenCalled();
      expect((await resetPasswordToken(user.id)).token).toBeNull();
      const after = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
      expect(after.invite_status).toBeFalsy();
    });

    it('resetPassword に成功すると activated_at が入る', async () => {
      const user = await createExhibitor(nextEmail());
      await runInvitationJob(user.id);
      const { token } = await resetPasswordToken(user.id);
      const before = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
      expect(before.activated_at).toBeFalsy();

      await payload.resetPassword({
        collection: 'users',
        data: { token: token as string, password: 'set-Passw0rd!' },
        overrideAccess: true,
      });

      const after = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
      expect(after.activated_at).toBeTruthy();
    });

    it('学生団体のログイン成功で activated_at が入る', async () => {
      const email = nextEmail();
      const user = (await payload.create({
        collection: 'users',
        data: { email, role: 'student_exhibitor' },
        overrideAccess: true,
      })) as { id: number };
      createdUserIds.push(user.id);
      await payload.update({
        collection: 'users',
        id: user.id,
        data: { password: 'login-Passw0rd!' },
        overrideAccess: true,
      });
      await payload.login({ collection: 'users', data: { email, password: 'login-Passw0rd!' } });

      const after = await payload.findByID({ collection: 'users', id: user.id, overrideAccess: true });
      expect(after.activated_at).toBeTruthy();
    });

    it('バックフィル: 期限が発行値のままなら未済、現在時刻へ更新されていれば済み', async () => {
      const { backfillActivatedAt } = await import('../migrations/20260930_145729_users_activated_at');
      const { sql } = await import('@payloadcms/db-postgres');
      const sentAt = new Date(Date.now() - 24 * 3600 * 1000);
      const seed = async (expiration: Date) => {
        const user = await createExhibitor(nextEmail(), false);
        await payload.db.drizzle.execute(sql`
          UPDATE "users" SET "invite_status" = 'sent', "invite_sent_at" = ${sentAt.toISOString()},
            "reset_password_expiration" = ${expiration.toISOString()}, "activated_at" = NULL
          WHERE "id" = ${user.id}`);
        return user;
      };
      const untouched = await seed(new Date(sentAt.getTime() + 72 * 3600 * 1000 + 30 * 1000));
      const reset = await seed(new Date(sentAt.getTime() + 3600 * 1000));

      await payload.db.drizzle.execute(backfillActivatedAt);

      const get = (id: number) => payload.findByID({ collection: 'users', id, overrideAccess: true });
      expect((await get(untouched.id)).activated_at).toBeFalsy();
      expect((await get(reset.id)).activated_at).toBeTruthy();
    });
  });
});
