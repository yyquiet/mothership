import { expect, test } from 'bun:test';
import { rustfsCommand, withRustfs } from './rustfs-fixture';

test('RustFS bootstrap rejects root credentials as the application identity', async () => {
  const secret = crypto.randomUUID();
  const result = await rustfsCommand([process.execPath, '--no-env-file', 'deploy/rustfs-init.ts'], {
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
    await withRustfs(async ({ id, rootAccess, rootSecret, appConfig, composeOk, runInit }) => {
      const { endpoint, region, bucket, accessKey: appAccess, secretKey: appSecret, forcePathStyle } = await appConfig();
      const key = `mothership-s3-test/${id}/package.tgz`;
      const otherBucket = 'outside-mothership';
      const broadAccess = `broad-${id.slice(0, 12)}`;
      const broadSecret = crypto.randomUUID();
      // rc runs inside the test container with credentials for this temporary project.
      const rc = (step: string, ...args: string[]) => composeOk(step, 'exec', '-T',
        '-e', `RC_HOST_bootstrap=http://${rootAccess}:${rootSecret}@127.0.0.1:9000`, 'rustfs', 'rc', ...args);
      expect(await composeOk('check data ownership', 'exec', '-T', 'rustfs', 'stat', '-c', '%u:%g', '/data')).toBe('10001:10001');
      expect(await composeOk('check initializer user', 'run', '--rm', '--no-TTY', '--entrypoint',
        'id', 'rustfs-init', '-un')).toBe('bun');
      expect((await runInit()).code).toBe(0);

      const {
        CreateBucketCommand, DeleteBucketPolicyCommand, DeleteObjectCommand, GetBucketPolicyCommand, GetObjectCommand,
        HeadBucketCommand, HeadObjectCommand, PutBucketPolicyCommand, PutObjectCommand, S3Client,
      } = await import('@aws-sdk/client-s3');
      const client = (accessKeyId: string, secretAccessKey: string) => new S3Client({
        endpoint: endpoint.origin, region, forcePathStyle, credentials: { accessKeyId, secretAccessKey },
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
        expect((await fetch(`${endpoint.origin}/${bucket}/${key}`)).status).toBe(403);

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
        const anonymous = await fetch(`${endpoint.origin}/${bucket}/${key}`);
        expect(anonymous.status).toBe(200);
        expect(await anonymous.text()).toBe(payload);
        const listing = await fetch(`${endpoint.origin}/${bucket}?list-type=2`);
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
    });
  }, 180_000,
);
