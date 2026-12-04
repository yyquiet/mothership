import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

async function command(args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn(args, {
    cwd: repo, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe',
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

test('RustFS bootstrap rejects root credentials as the application identity', async () => {
  const secret = crypto.randomUUID();
  const result = await command([process.execPath, 'deploy/rustfs-init.ts'], {
    S3_ENDPOINT: 'http://127.0.0.1:1', S3_BUCKET: 'mothership', S3_REGION: 'us-east-1',
    RUSTFS_ROOT_ACCESS_KEY: 'same-identity', RUSTFS_ROOT_SECRET_KEY: secret,
    S3_ACCESS_KEY: 'same-identity', S3_SECRET_KEY: secret,
  });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain('must differ');
  expect((result.stderr + result.stdout).includes(secret)).toBe(false);
});

test.skipIf(process.env.MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP !== '1')(
  'RustFS Compose bootstraps private storage and preserves existing accounts and bucket policy on drift', async () => {
    const id = crypto.randomUUID().slice(0, 12);
    const project = `rustfs-bootstrap-${id}`;
    const directory = await mkdtemp(join(tmpdir(), `${project}-`));
    const envFile = join(directory, 'compose.env');
    const rootAccess = `root-${id}`;
    const rootSecret = crypto.randomUUID();
    const appAccess = `app-${id}`;
    const appSecret = crypto.randomUUID();
    const bucket = 'mothership';
    const key = 'plugins/artifacts/test/package.tgz';
    const otherBucket = 'outside-mothership';
    const broadAccess = `broad-${id}`;
    const broadSecret = crypto.randomUUID();
    const env = {
      POSTGRES_PASSWORD: 'test-only', CLUSTER_KEY: 'test-only', CLUSTER_ENCRYPTION_KEY: 'test-only',
      FRP_TOKEN: 'test-only', LITELLM_DB_PASSWORD: 'test-only', LITELLM_API_KEY: 'test-only',
      LITELLM_SALT_KEY: 'test-only', NODE_KEY: 'test-only', TOOL_NODE_KEY: 'test-only',
      EXTERNAL_VOLUMES: 'false', LITELLM_DB_EXTERNAL_VOLUME: 'false',
      RUSTFS_IMAGE: 'rustfs/rustfs:1.0.7', RUSTFS_INIT_IMAGE: `${project}:init`,
      RUSTFS_PORT: '0', RUSTFS_CONSOLE_PORT: '0',
      RUSTFS_DATA_VOLUME: `${project}_rustfs`, RUSTFS_DATA_EXTERNAL_VOLUME: 'false',
      RUSTFS_ROOT_ACCESS_KEY: rootAccess, RUSTFS_ROOT_SECRET_KEY: rootSecret,
      S3_BUCKET: bucket, S3_REGION: 'us-east-1', S3_ACCESS_KEY: appAccess, S3_SECRET_KEY: appSecret,
    };
    const fixtureEnv: Record<string, string> = { ...env, COMPOSE_PROJECT_NAME: project };
    for (const name of ['POSTGRES', 'CLUSTER', 'DOCKER', 'OPENSANDBOX', 'WORKSPACE',
      'TOOL_DOCKER', 'TOOL_OPENSANDBOX', 'TOOL_WORKSPACE', 'LITELLM_DB']) {
      fixtureEnv[`${name}_VOLUME`] = `${project}-${name.toLowerCase().replaceAll('_', '-')}`;
    }
    const compose = (...args: string[]) => command([
      'docker', 'compose', '-p', project, '--env-file', envFile, '-f', 'compose.dependencies.yaml', ...args,
    ], fixtureEnv);
    const composeOk = async (step: string, ...args: string[]) => {
      const result = await compose(...args);
      if (result.code !== 0) throw new Error(`RustFS Compose failed to ${step} (exit ${result.code})`);
      return result.stdout.trim();
    };
    // rc runs inside the test container and only receives credentials for this temporary project.
    const rc = (step: string, ...args: string[]) => composeOk(step, 'exec', '-T',
      '-e', `RC_HOST_bootstrap=http://${rootAccess}:${rootSecret}@127.0.0.1:9000`, 'rustfs', 'rc', ...args);
    const runInit = (...args: string[]) => compose('run', '--rm', '--no-TTY', ...args, 'rustfs-init');
    try {
      await writeFile(envFile, Object.entries(fixtureEnv).map(([name, value]) => `${name}=${value}\n`).join(''), { mode: 0o600 });
      await composeOk('validate configuration', 'config', '--quiet');
      await composeOk('start storage and wait for health', 'up', '-d', '--wait', '--wait-timeout', '45', 'rustfs');
      expect(await composeOk('check data ownership', 'exec', '-T', 'rustfs', 'stat', '-c', '%u:%g', '/data')).toBe('10001:10001');
      await composeOk('build initializer', 'build', 'rustfs-init');
      expect(await composeOk('check initializer user', 'run', '--rm', '--no-TTY', '--entrypoint',
        'id', 'rustfs-init', '-un')).toBe('bun');
      expect((await runInit()).code).toBe(0);

      const {
        CreateBucketCommand, DeleteBucketPolicyCommand, DeleteObjectCommand, GetBucketPolicyCommand, GetObjectCommand,
        HeadBucketCommand, HeadObjectCommand, PutBucketPolicyCommand, PutObjectCommand, S3Client,
      } = await import('@aws-sdk/client-s3');
      const endpoint = `http://${await composeOk('find S3 port', 'port', 'rustfs', '9000')}`;
      const client = (accessKeyId: string, secretAccessKey: string) => new S3Client({
        endpoint, region: env.S3_REGION, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
      });
      const root = client(rootAccess, rootSecret);
      const app = client(appAccess, appSecret);
      const broad = client(broadAccess, broadSecret);
      const object = { Bucket: bucket, Key: key };
      const external = { Bucket: otherBucket, Key: key };
      const payload = 'RustFS bootstrap smoke test';
      try {
        expect((await app.send(new HeadBucketCommand({ Bucket: bucket }))).$metadata.httpStatusCode).toBe(200);
        await app.send(new PutObjectCommand({ ...object, Body: payload }));
        expect(await (await app.send(new GetObjectCommand(object))).Body?.transformToString()).toBe(payload);
        expect((await fetch(`${endpoint}/${bucket}/${key}`)).status).toBe(403);

        await root.send(new CreateBucketCommand({ Bucket: otherBucket }));
        await root.send(new PutObjectCommand({ ...external, Body: payload }));
        await expect(app.send(new GetObjectCommand(external))).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
        await expect(app.send(new PutObjectCommand({ ...external, Body: payload }))).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
        await expect(app.send(new DeleteObjectCommand(external))).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
        await expect(app.send(new CreateBucketCommand({ Bucket: 'forbidden-bucket-creation' }))).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });

        expect((await runInit()).code).toBe(0);
        expect((await app.send(new HeadObjectCommand(object))).ContentLength).toBe(payload.length);
        const wrongSecret = crypto.randomUUID();
        const invalid = await runInit('-e', `S3_SECRET_KEY=${wrongSecret}`);
        expect(invalid.code).toBe(1);
        expect(invalid.stderr).toContain('application credentials');
        expect((invalid.stdout + invalid.stderr).includes(wrongSecret)).toBe(false);
        expect((await app.send(new HeadObjectCommand(object))).ContentLength).toBe(payload.length);

        const broadPolicy = {
          Version: '2012-10-17',
          Statement: [
            { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: [`arn:aws:s3:::${bucket}`] },
            { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: ['arn:aws:s3:::*/*'] },
          ],
        };
        await rc('create out-of-scope account', 'admin', 'service-account', 'create', 'bootstrap',
          broadAccess, broadSecret, '--policy-json', JSON.stringify(broadPolicy));
        expect((await broad.send(new HeadBucketCommand({ Bucket: bucket }))).$metadata.httpStatusCode).toBe(200);
        const scope = await runInit('-e', `S3_ACCESS_KEY=${broadAccess}`, '-e', `S3_SECRET_KEY=${broadSecret}`);
        expect(scope.code).toBe(1);
        expect(scope.stderr).toContain('policy');
        expect(await (await broad.send(new GetObjectCommand(external))).Body?.transformToString()).toBe(payload);

        const bucketInput = { Bucket: bucket };
        const getPolicy = async () => (await root.send(new GetBucketPolicyCommand(bucketInput))).Policy;
        const putPolicy = (Statement: object[]) => root.send(new PutBucketPolicyCommand({
          ...bucketInput, Policy: JSON.stringify({ Version: '2012-10-17', Statement }),
        }));
        await putPolicy([{
          Effect: 'Deny', Principal: { AWS: ['*'] }, Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/reserved`],
        }]);
        const privatePolicy = await getPolicy();
        expect(privatePolicy).toBeDefined();
        expect((await runInit()).code).toBe(0);
        expect(await getPolicy()).toBe(privatePolicy);

        await putPolicy([{
          Effect: 'Allow', Principal: { AWS: ['*'] }, Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/${key}`],
        }]);
        const publicPolicy = await getPolicy();
        expect(publicPolicy).toBeDefined();
        const anonymous = await fetch(`${endpoint}/${bucket}/${key}`);
        expect(anonymous.status).toBe(200);
        expect(await anonymous.text()).toBe(payload);
        const listing = await fetch(`${endpoint}/${bucket}?list-type=2`);
        expect(listing.status).toBe(403);
        await listing.body?.cancel();
        const publicBucket = await runInit();
        expect(publicBucket.code).toBe(1);
        expect(publicBucket.stderr).toContain('private');
        expect(await getPolicy()).toBe(publicPolicy);
        await root.send(new DeleteBucketPolicyCommand(bucketInput));
        await app.send(new DeleteObjectCommand(object));
        await expect(app.send(new HeadObjectCommand(object))).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
      } finally {
        root.destroy();
        app.destroy();
        broad.destroy();
      }
    } finally {
      try {
        await composeOk('remove the test containers, network and volumes', 'down', '--volumes', '--timeout', '5');
        await command(['docker', 'image', 'rm', env.RUSTFS_INIT_IMAGE]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }, 180_000,
);
