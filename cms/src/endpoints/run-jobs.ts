import type { JWTVerifyGetKey } from 'jose'
import type { Endpoint, PayloadHandler } from 'payload'

import { createSchedulerTokenVerifier, type SchedulerTokenVerifier } from '../auth/scheduler-token'
import { optionalEnv } from '../env'
import { recoverStale, runJobs } from '../jobs/runner'

export function runJobsHandler(keys?: JWTVerifyGetKey): PayloadHandler {
  // Google の公開鍵のキャッシュは検証器が持つため、作り直さず使い回す
  let verify: SchedulerTokenVerifier | undefined
  return async (req) => {
    const invokerEmail = optionalEnv('CMS_JOBS_INVOKER')
    const publicUrl = optionalEnv('CMS_PUBLIC_URL')
    if (!invokerEmail || !publicUrl)
      return Response.json({ error: 'not_configured' }, { status: 503 })

    verify ??= createSchedulerTokenVerifier({
      audience: `${publicUrl.replace(/\/+$/, '')}/api/jobs/run`,
      invokerEmail,
      keys,
    })
    if (!(await verify(req.headers.get('authorization')))) {
      return Response.json({ error: 'unauthorized' }, { status: 401 })
    }

    const { recovered } = await recoverStale(req.payload)
    const summary = await runJobs(req.payload, { deadline: Date.now() + 60_000 })
    return Response.json({ recovered, ...summary })
  }
}

export const runJobsEndpoint: Endpoint = {
  path: '/jobs/run',
  method: 'post',
  handler: runJobsHandler(),
}
