export type MembershipResult =
  | { kind: 'member' }
  | { kind: 'not_member' }
  | { kind: 'unavailable'; reason: 'token' | 'timeout' | 'http'; status?: number };

export interface CommitteeMembership {
  check(email: string): Promise<MembershipResult>;
}

type Deps = {
  group: string;
  logger: { warn(obj: object, msg: string): void };
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

const TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token' +
  '?scopes=https://www.googleapis.com/auth/admin.directory.group.member.readonly';

/**
 * hasMember は外部ドメインのメンバーに 400 InvalidInput:memberKey を返すため使わず、
 * members.get の直接メンバー判定を使う。非メンバーには 400 か 404 が返る。
 * ログインのたびに判定するため結果はキャッシュしない。
 */
export function createCommitteeMembership({
  group,
  logger,
  fetchFn = fetch,
  timeoutMs = 5000,
}: Deps): CommitteeMembership {
  return {
    async check(email) {
      const signal = AbortSignal.timeout(timeoutMs);
      const unavailable = (
        reason: 'token' | 'timeout' | 'http',
        status?: number,
      ): MembershipResult => {
        logger.warn({ reason, ...(status !== undefined && { status }) }, '委員グループの所属を判定できない');
        return { kind: 'unavailable', reason, ...(status !== undefined && { status }) };
      };
      const isTimeout = (e: unknown) => signal.aborted || (e as Error)?.name === 'TimeoutError';

      let token: string;
      try {
        const res = await fetchFn(TOKEN_URL, { headers: { 'Metadata-Flavor': 'Google' }, signal });
        if (!res.ok) return unavailable('token', res.status);
        const body = (await res.json()) as { access_token?: unknown };
        if (typeof body.access_token !== 'string') return unavailable('token');
        token = body.access_token;
      } catch (e) {
        return unavailable(isTimeout(e) ? 'timeout' : 'token');
      }

      try {
        const url =
          'https://admin.googleapis.com/admin/directory/v1/groups/' +
          `${encodeURIComponent(group)}/members/${encodeURIComponent(email)}`;
        const res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` }, signal });
        if (res.status === 200) return { kind: 'member' };
        if (res.status === 400 || res.status === 404) return { kind: 'not_member' };
        return unavailable('http', res.status);
      } catch (e) {
        return unavailable(isTimeout(e) ? 'timeout' : 'http');
      }
    },
  };
}
