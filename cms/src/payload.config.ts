import path from 'path'
import { fileURLToPath } from 'url'

import { postgresAdapter } from '@payloadcms/db-postgres'
import { nodemailerAdapter } from '@payloadcms/email-nodemailer'
import { s3Storage } from '@payloadcms/storage-s3'
import { ja } from '@payloadcms/translations/languages/ja'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { buildConfig } from 'payload'

import { isExecutive, toCmsUser } from './access/roles'
import { authentikEndpoints } from './auth/authentik-endpoints'
import { sendInvitation } from './auth/invitation'
import { collections } from './collections'
import { resolvePoolConfig } from './db/connection'
import { createPgWithPoolErrorHandler, resolveReadReplicaUrl } from './db/read-replica'
import { isOidcEnabled, optionalEnv, requireEnv } from './env'
import { opsParkingHealthEndpoints } from './endpoints/ops-parking-health'
import { parkingIngestEndpoints } from './endpoints/parking-ingest'
import { runJobsEndpoint } from './endpoints/run-jobs'
import { signageQuakeEndpoints } from './endpoints/signage-quake'
import { globals } from './globals'
import { shouldAutoRun } from './lib/jobs-autorun'
import { purgeEdgeCache, readPurgeConfig, warnIfPurgeUnconfigured } from './lib/edge-purge'
import { checkParkingCameras, warnIfWatchUnconfigured } from './lib/parking-camera-watch'
import { createJudge, runJudgeParkingSnapshot, warnIfJudgeUnconfigured } from './lib/parking-judge-task'
import type { ParkingDb } from './lib/parking-db'
import { runIngestParkingSnapshot } from './lib/parking-ingest-task'
import { limitedSharp } from './lib/image-limits'
import { richTextEditorFeatures } from './lib/rich-text-editor'

// S3 未設定のローカル開発ではディスク保存にフォールバックする。本番/staging は Cloud Run のサービス設定が必ず与える。
const s3Bucket = optionalEnv('S3_BUCKET')
// docker-mailserver への接続先。infisical run --env=prod には入らないため、ローカルは常にコンソール出力になる。
const smtpHost = optionalEnv('SMTP_HOST')

const poolConfig = await resolvePoolConfig()
const readReplicaUrl = await resolveReadReplicaUrl()

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfig({
  admin: {
    user: 'users',
    importMap: { baseDir: path.resolve(dirname) },
    // components: undefined を明示的に渡すと Payload が admin.components.views を読めず
    // 管理画面全体が落ちるため、beforeDashboard を常に持つオブジェクトにする。
    components: {
      beforeDashboard: ['./components/StudentExhibitorRedirect.tsx'],
      ...(isOidcEnabled() ? { afterLogin: ['./components/ZitadelLoginButton.tsx'] } : {}),
    },
  },
  collections,
  globals,
  onInit: (payload) => {
    warnIfPurgeUnconfigured((message) => payload.logger.warn(message))
    warnIfJudgeUnconfigured((message) => payload.logger.warn(message))
    warnIfWatchUnconfigured((message) => payload.logger.warn(message))
  },
  // Authentik OIDC を認証の一次経路とする。ローカル認証は実行委員の緊急用として残す
  endpoints: [
    ...(isOidcEnabled() ? authentikEndpoints : []),
    ...signageQuakeEndpoints,
    ...parkingIngestEndpoints,
    ...opsParkingHealthEndpoints,
    runJobsEndpoint,
  ],
  editor: lexicalEditor({ features: richTextEditorFeatures }),
  // 利用者は実行委員のみで英語需要がないため、言語切替を出さず ja に固定する
  i18n: {
    supportedLanguages: { ja },
    fallbackLanguage: 'ja',
  },
  // 未設定だと forgotPassword のメールが相対 URL になる (Host が CORS allowlist に無いと Origin が空になるため)
  serverURL: optionalEnv('CMS_PUBLIC_URL')?.replace(/\/+$/, ''),
  cors: optionalEnv('CMS_CORS_ORIGINS')?.split(',') ?? ['*'],
  // フロントエンドは REST しか使わないため GraphQL は公開しない
  graphQL: { disable: true },
  email: smtpHost
    ? nodemailerAdapter({
        defaultFromAddress: 'noreply@aramakisai.com',
        defaultFromName: '荒牧祭実行委員会広報部',
        transportOptions: {
          host: smtpHost,
          port: 587,
          requireTLS: true,
          auth: { user: 'noreply@aramakisai.com', pass: requireEnv('NOREPLY_SMTP_PASSWORD') },
          // 証明書のホスト名は Service 名 (smtpHost) と別のため明示する
          tls: { servername: 'mail.aramakisai.com' },
          // 1 通ごとの AUTH を避け、接続を使い回す。直列で足りる量なので 1 接続にする
          pool: true,
          maxConnections: 1,
          // 未設定だと greeting 前に切断するサーバーへ無制限に再接続し、送信が終わらない
          maxRequeues: 2,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 10_000,
        },
      })
    : undefined,
  jobs: {
    tasks: [
      {
        slug: 'sendInvitation',
        retries: 2,
        inputSchema: [{ name: 'userId', type: 'number', required: true }],
        handler: async ({ input, job, req }) => {
          await sendInvitation({ req, userId: input.userId, jobId: job.id })
          return { output: {} }
        },
      },
      {
        slug: 'purgeMediaEdgeCache',
        // Free プランのプレフィックス purge は 1 分 5 リクエストのため、429 でも立ち直れるよう長めに待つ
        retries: { attempts: 8, backoff: { type: 'fixed', delay: 60_000 } },
        inputSchema: [
          { name: 'files', type: 'json', required: true },
          { name: 'prefixes', type: 'json', required: true },
        ],
        handler: async ({ input }) => {
          const config = readPurgeConfig()
          if (config) await purgeEdgeCache(config, input as { files: string[]; prefixes: string[] })
          return { output: {} }
        },
      },
      {
        slug: 'ingestParkingSnapshot',
        retries: 0,
        inputSchema: [
          { name: 'cameraId', type: 'number', required: true },
          { name: 'lot', type: 'number' },
          { name: 'exposure', type: 'number', required: true },
          { name: 'capturedAt', type: 'text', required: true },
          { name: 'window', type: 'number', required: true },
          { name: 'image', type: 'text', required: true },
        ],
        handler: async ({ input, req }) => {
          await runIngestParkingSnapshot({
            payload: req.payload as unknown as ParkingDb,
            cameraId: input.cameraId,
            lot: input.lot ?? null,
            exposure: input.exposure,
            capturedAt: input.capturedAt,
            window: input.window,
            image: input.image,
          })
          return { output: {} }
        },
      },
      {
        slug: 'judgeParkingSnapshot',
        // Gemini の失敗は結果として画像に記録するため、ジョブとしては再試行しない
        retries: 0,
        inputSchema: [
          { name: 'snapshotId', type: 'number', required: true },
          { name: 'image', type: 'text', required: true },
        ],
        handler: async ({ input, req }) => {
          const apiKey = optionalEnv('GEMINI_API_KEY')
          await runJudgeParkingSnapshot({
            payload: req.payload as unknown as ParkingDb,
            snapshotId: input.snapshotId,
            image: input.image,
            judge: apiKey ? createJudge(apiKey) : null,
          })
          return { output: {} }
        },
      },
      {
        slug: 'checkParkingCameras',
        retries: 0,
        // 送信に失敗した通知は印を書かないため、次の分の実行で送り直される
        schedule: [{ cron: '0 * * * * *', queue: 'default' }],
        handler: async ({ req }) => {
          await checkParkingCameras({
            payload: req.payload as unknown as ParkingDb,
            now: new Date(),
            webhookUrl: optionalEnv('PARKING_CAMERA_DISCORD_WEBHOOK_URL'),
            fetchImpl: fetch,
          })
          return { output: {} }
        },
      },
    ],
    autoRun: [{ cron: '*/10 * * * * *' }],
    // 既定は全員 (匿名含む) に開いており、GET で誰でもジョブを実行・スケジュール処理できてしまう。
    // 実行は worker の autoRun (Local API) だけが担う
    access: { run: () => false },
    // vitest はプロセス全体に VITEST=true を設定する。テストは payload.jobs.run() を明示的に呼ぶ
    shouldAutoRun,
    jobsCollectionOverrides: ({ defaultJobsCollection }) => ({
      ...defaultJobsCollection,
      access: {
        read: ({ req }) => isExecutive(toCmsUser(req.user)),
        create: ({ req }) => isExecutive(toCmsUser(req.user)),
        update: ({ req }) => isExecutive(toCmsUser(req.user)),
        delete: ({ req }) => isExecutive(toCmsUser(req.user)),
      },
    }),
  },
  secret: requireEnv('PAYLOAD_SECRET'),
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
    // 自動生成は dev/test/build のプロセスをそのまま引き継いで走るため、S3 を無効にした
    // ローカル環境では s3Storage が注入する media.prefix を欠いた型を書き戻してしまう。
    // 生成は常にダミーの S3 設定を与える pnpm generate:types からのみ行う
    autoGenerate: false,
  },
  db: postgresAdapter({
    pg: createPgWithPoolErrorHandler(readReplicaUrl),
    pool: poolConfig,
    migrationDir: path.resolve(dirname, 'migrations'),
    // dev push はコレクション定義に無い制約を DROP する。手書きマイグレーションが入れた
    // CHECK と複合 UNIQUE が接続のたびに消えるため、スキーマ変更は常に migrate 経由にする
    push: false,
    ...(readReplicaUrl ? { readReplicas: [readReplicaUrl] } : {}),
  }),
  sharp: limitedSharp,
  plugins: s3Bucket
    ? [
        s3Storage({
          collections: {
            // Directus が使う directus-uploads と衝突しないキー空間に置く
            media: { prefix: optionalEnv('S3_PREFIX') ?? 'payload-uploads' },
            parking_snapshots: { prefix: `${optionalEnv('S3_PREFIX') ?? 'payload-uploads'}/parking-snapshots` },
          },
          bucket: s3Bucket,
          config: {
            endpoint: requireEnv('S3_ENDPOINT'),
            region: requireEnv('S3_REGION'),
            credentials: {
              accessKeyId: requireEnv('S3_ACCESS_KEY_ID'),
              secretAccessKey: requireEnv('S3_SECRET_ACCESS_KEY'),
            },
          },
        }),
      ]
    : [],
})
