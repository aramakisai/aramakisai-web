import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const WORKFLOW_PATH = path.resolve(
  __dirname,
  '../.github/workflows/cms-ci.yml',
);

type Step = {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  'working-directory'?: string;
};

type Job = {
  name?: string;
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  services?: Record<string, unknown>;
  env?: Record<string, unknown>;
  strategy?: { matrix?: { include?: Record<string, unknown>[] } };
  steps: Step[];
};

type Workflow = {
  on: Record<string, { paths?: string[]; branches?: string[] } | null>;
  permissions?: Record<string, string>;
  concurrency?: unknown;
  jobs: Record<string, Job>;
};

function loadWorkflow(): Workflow {
  return parse(readFileSync(WORKFLOW_PATH, 'utf8')) as Workflow;
}

function stepsOf(job: Job): Step[] {
  return job.steps ?? [];
}

function findStep(job: Job, predicate: (step: Step) => boolean): Step {
  const step = stepsOf(job).find(predicate);
  expect(step, 'step not found').toBeDefined();
  return step as Step;
}

describe('cms-ci workflow', () => {
  const workflow = loadWorkflow();

  it('cms/** の変更でのみ発火する', () => {
    expect(workflow.on.pull_request?.paths).toContain('cms/**');
    expect(workflow.on.push?.paths).toEqual(['cms/**']);
    expect(workflow.on.push?.branches).toEqual(['main']);
  });

  it('イメージの push は verify の後。PR は同一リポジトリのブランチだけ', () => {
    const releaseImages = workflow.jobs['release-images'];
    expect(releaseImages.if).toContain("github.event_name == 'push'");
    expect(releaseImages.if).toContain(
      "github.event_name == 'workflow_dispatch'",
    );
    expect(releaseImages.if).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository',
    );
    expect(releaseImages.needs).toBe('verify');
  });

  it('デプロイは release-images の後に 1 件ずつ実行し、取り消さない', () => {
    const deploy = workflow.jobs.deploy;
    expect(deploy.needs).toBe('release-images');
    expect(deploy.concurrency?.['cancel-in-progress']).toBe(false);
    expect(deploy.concurrency?.group).toContain('cms-deploy-');
    expect(deploy.concurrency?.group).toContain("'staging'");
    expect(deploy.concurrency?.group).toContain("'prod'");
    expect(deploy.permissions?.['id-token']).toBe('write');
    expect(workflow.concurrency).toBeUndefined();
    expect(workflow.jobs.verify.concurrency?.['cancel-in-progress']).toBe(true);
  });

  it('本番は main の push・dispatch、ステージングは PR の WIF プールを使う', () => {
    const deploy = workflow.jobs.deploy;
    expect(deploy.if).toContain("github.ref == 'refs/heads/main'");
    const text = JSON.stringify(deploy.env);
    expect(text).toContain('cms-prod-deploy');
    expect(text).toContain('cms-staging-deploy');
    expect(text).toContain('cms-prod-deployer');
    expect(text).toContain('cms-staging-deployer');
    expect(text).toContain('cms-prod-migrate');
    expect(text).toContain('cms-staging-migrate');
  });

  it('migrate ジョブの更新・実行 (--wait)・サービスのデプロイを digest 指定でこの順に行う', () => {
    const runs = stepsOf(workflow.jobs.deploy).map((step) => step.run ?? '');
    const idx = (needle: string) => runs.findIndex((r) => r.includes(needle));
    const update = idx('gcloud run jobs update');
    const execute = idx('gcloud run jobs execute');
    const deploy = idx('gcloud run deploy');
    expect(update).toBeGreaterThanOrEqual(0);
    expect(execute).toBeGreaterThan(update);
    expect(deploy).toBeGreaterThan(execute);
    expect(runs[execute]).toContain('--wait');
    expect(runs[update]).toContain('--image "$MIGRATE_IMAGE"');
    expect(runs.join('\n')).toContain(
      'aramakisai-cms-migrate@$(cat digests/digest-migrator)',
    );
    expect(runs[deploy]).toContain('--image "$RUNNER_IMAGE"');
    expect(runs.join('\n')).toContain(
      'aramakisai-cms@$(cat digests/digest-runner)',
    );
    expect(runs[deploy]).toContain('--labels commit-sha=${{ github.sha }}');
    const steps = stepsOf(workflow.jobs.deploy);
    expect(steps[deploy].if).toBeUndefined();
  });

  it('infra へタグ更新 PR を作るジョブを持たない (新イメージは K3s の env で動かないため止めている)', () => {
    expect(workflow.jobs.release).toBeUndefined();
    const text = readFileSync(WORKFLOW_PATH, 'utf8');
    expect(text).not.toContain('aramakisai-infra');
    expect(text).not.toContain('gh pr create');
  });

  it('検証は type-check・テスト・ビルドを含む', () => {
    const verify = workflow.jobs.verify;
    const runs = stepsOf(verify).map((step) => step.run ?? '');
    expect(runs.some((run) => run.includes('pnpm type-check'))).toBe(true);
    expect(runs.some((run) => run.includes('pnpm test'))).toBe(true);
    expect(runs.some((run) => run.includes('pnpm build'))).toBe(true);
  });

  it('検証は使い捨ての Postgres に対してマイグレーションを適用する', () => {
    const verify = workflow.jobs.verify;
    expect(Object.keys(verify.services ?? {})).toContain('postgres');
    expect(String(verify.env?.DATABASE_URL)).toContain('localhost:5432');
    findStep(verify, (step) => (step.run ?? '').includes('pnpm migrate'));
  });

  it('生成された型がリポジトリと同期していることを検証する', () => {
    const step = findStep(workflow.jobs.verify, (s) =>
      (s.run ?? '').includes('generate:types'),
    );
    expect(step.run).toContain('git diff --exit-code');
    expect(step.run).toContain('../frontend/src/cms-types.ts');
  });

  it('どのジョブも .env を作らない', () => {
    for (const job of Object.values(workflow.jobs)) {
      expect(
        stepsOf(job).every((step) => !(step.run ?? '').includes('> .env')),
      ).toBe(true);
    }
  });

  it('イメージをレジストリへ push する', () => {
    const releaseImages = workflow.jobs['release-images'];
    const pushStep = findStep(releaseImages, (step) =>
      (step.uses ?? '').startsWith('docker/build-push-action'),
    );
    expect(pushStep.with?.push).toBe(true);
    expect(releaseImages.permissions?.packages).toBe('write');
  });

  it('digest は各 matrix のビルド結果から artifact で残す', () => {
    const releaseImages = workflow.jobs['release-images'];
    const build = findStep(releaseImages, (step) =>
      (step.uses ?? '').startsWith('docker/build-push-action'),
    );
    expect(build.id).toBe('build');
    expect(
      stepsOf(releaseImages).some((step) =>
        (step.run ?? '').includes('steps.build.outputs.digest'),
      ),
    ).toBe(true);
    expect(
      stepsOf(releaseImages).some(
        (step) =>
          (step.uses ?? '').startsWith('actions/upload-artifact') &&
          step.with?.name === 'digest-${{ matrix.image }}',
      ),
    ).toBe(true);
  });

  it('マイグレーションを適用してからテストを走らせる', () => {
    const steps = workflow.jobs.verify.steps ?? [];
    const migrateIndex = steps.findIndex((s) =>
      (s.run ?? '').includes('pnpm migrate'),
    );
    const testIndex = steps.findIndex((s) =>
      (s.run ?? '').includes('pnpm test'),
    );
    expect(migrateIndex).toBeGreaterThanOrEqual(0);
    expect(testIndex).toBeGreaterThan(migrateIndex);
  });

  it('Payload CLI を含むマイグレーション用イメージも同じタグで push する (matrix)', () => {
    const include = workflow.jobs['release-images'].strategy?.matrix?.include;
    expect(include, 'release-images の matrix.include が無い').toBeDefined();
    const migrator = include?.find((entry) => entry.target === 'migrator');
    expect(migrator, 'migrator ステージのビルド設定が無い').toBeDefined();
    expect(String(migrator?.tags)).toContain('-migrate:');
    const runner = include?.find((entry) => entry.image === 'runner');
    expect(runner, 'runner ステージのビルド設定が無い').toBeDefined();
    expect(runner?.target).toBeUndefined();
  });
});
