import { expect, spyOn, test } from 'bun:test';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { createS3ObjectStore, ObjectStoreError, type ObjectStore, type S3Config } from '@mothership/oss';
import { storageConfig } from '../config';
import { withRustfs } from './rustfs-fixture';

const external = {
  MOTHERSHIP_S3_ENDPOINT: process.env.MOTHERSHIP_TEST_S3_ENDPOINT,
  MOTHERSHIP_S3_BUCKET: process.env.MOTHERSHIP_TEST_S3_BUCKET,
  MOTHERSHIP_S3_ACCESS_KEY: process.env.MOTHERSHIP_TEST_S3_ACCESS_KEY,
  MOTHERSHIP_S3_SECRET_KEY: process.env.MOTHERSHIP_TEST_S3_SECRET_KEY,
};
const contentType = 'application/octet-stream';
const binary = new Uint8Array([0, 255, 128, 13, 10, 0, 254]);
const streamed = Uint8Array.from({ length: 768 * 1024 }, (_, i) => i % 251);

function sha256(body: Uint8Array): string {
  return Bun.CryptoHasher.hash('sha256', body, 'hex');
}

function chunks(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) {
        controller.close();
        return;
      }
      const chunk = bytes.subarray(offset, offset + 32 * 1024);
      controller.enqueue(chunk);
      offset += chunk.length;
    },
  });
}

async function expectStored(store: ObjectStore, key: string, bytes: Uint8Array) {
  const expected = { size: bytes.length, contentType };
  expect(await store.head(key)).toMatchObject(expected);
  const { body, metadata } = await store.read(key);
  const received = await Bun.readableStreamToBytes(body);
  expect(metadata).toMatchObject(expected);
  expect(received.length).toBe(bytes.length);
  expect(sha256(received)).toBe(sha256(bytes));
}

/** Keep the original verification failure when an unavailable store also prevents cleanup. */
async function withStorageCleanup(run: () => Promise<void>, cleanup: () => Promise<void>) {
  try {
    await run();
  } catch (primary) {
    try { await cleanup(); } catch { console.warn("Could not clean up the S3 test fixture"); }
    throw primary;
  }
  await cleanup();
}

test("storage cleanup keeps the primary error and only logs a public cleanup diagnosis", async () => {
  using warning = spyOn(console, "warn").mockImplementation(() => {});
  const primary = new Error("verification failed");
  const cleanup = async () => { throw Error("private backend response"); };
  await expect(withStorageCleanup(async () => { throw primary; }, cleanup)).rejects.toBe(primary);
  expect(warning.mock.calls).toEqual([["Could not clean up the S3 test fixture"]]);
});

/** Removes only keys this case could have written, including any interrupted upload. */
async function deleteOwnedKeys(store: ObjectStore, keys: readonly string[]) {
  const cleanup = await Promise.allSettled(keys.map(key => store.delete(key, AbortSignal.timeout(5_000))));
  if (cleanup.some(result => result.status === 'rejected')) throw new Error('Could not remove S3 test objects');
}

async function expectUnavailable(pending: Promise<unknown>) {
  await expect(pending).rejects.toBeInstanceOf(ObjectStoreError);
  await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
}

/** Exercises the shared byte-store contract against either an external or fixture-owned bucket. */
async function verifyPrivateStorage(config: S3Config) {
  const store = createS3ObjectStore(config);
  const prefix = `mothership-s3-test/${crypto.randomUUID()}`;
  const [bytesKey, streamKey, canceledKey, missingKey] = ['bytes', 'stream', 'canceled', 'missing']
    .map(suffix => `${prefix}/${suffix}`);
  await withStorageCleanup(async () => {
    const expected = { size: binary.length, contentType };
    expect(await store.put(bytesKey, binary, expected)).toMatchObject(expected);
    await expectStored(store, bytesKey, binary);

    const streamOptions = { size: streamed.length, contentType };
    expect(await store.put(streamKey, chunks(streamed), streamOptions)).toMatchObject(streamOptions);
    await expectStored(store, streamKey, streamed);

    const objectUrl = new URL(config.endpoint);
    objectUrl.pathname = `${objectUrl.pathname.replace(/\/$/, '')}/${config.bucket}/${bytesKey}`;
    const anonymous = await fetch(objectUrl, { redirect: 'manual', signal: AbortSignal.timeout(5_000) }).catch(() => {
      throw new Error('Could not check anonymous S3 access');
    });
    await anonymous.body?.cancel();
    expect(anonymous.status).toBe(403);

    const downloadAbort = new AbortController();
    const download = (await store.read(streamKey, downloadAbort.signal)).body.getReader();
    try {
      expect((await download.read()).done).toBe(false);
      downloadAbort.abort();
      await expectUnavailable(download.read());
    } finally {
      downloadAbort.abort();
      download.releaseLock();
    }
    await expectStored(store, streamKey, streamed);

    const uploadAbort = new AbortController();
    let pulls = 0;
    const upload = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulls === 1) controller.enqueue(streamed.subarray(0, 32 * 1024));
        else uploadAbort.abort();
      },
    }, { highWaterMark: 0 });
    await expectUnavailable(store.put(canceledKey, upload, { ...streamOptions, signal: uploadAbort.signal }));
    expect(pulls).toBe(2);
    expect(await store.head(canceledKey)).toBeNull();

    expect(await store.head(missingKey)).toBeNull();
    await expect(store.read(missingKey)).rejects.toMatchObject({ code: 'missing' });
    await store.delete(bytesKey);
    await store.delete(bytesKey);
    expect(await store.head(bytesKey)).toBeNull();
  }, async () => {
    try {
      await deleteOwnedKeys(store, [bytesKey, streamKey, canceledKey]);
    } finally {
      store.close();
    }
  });
}

/** Checks a representative artifact with only per-chunk allocations in the test. */
async function verifyLargeStream(config: S3Config) {
  const store = createS3ObjectStore(config);
  const key = `mothership-s3-test/${crypto.randomUUID()}/large-stream`;
  const size = 64 * 1024 * 1024;
  const chunkSize = 256 * 1024;
  const expectedHash = new Bun.CryptoHasher('sha256');
  let produced = 0;
  let uploadChunks = 0;
  const upload = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (produced === size) {
        controller.close();
        return;
      }
      const chunk = new Uint8Array(Math.min(chunkSize, size - produced));
      for (let i = 0; i < chunk.length; i++) chunk[i] = (produced + i) % 251;
      expectedHash.update(chunk);
      produced += chunk.length;
      uploadChunks++;
      controller.enqueue(chunk);
    },
  }, { highWaterMark: 0 });

  await withStorageCleanup(async () => {
    const options = { size, contentType };
    expect(await store.put(key, upload, options)).toMatchObject(options);
    expect(produced).toBe(size);
    expect(uploadChunks).toBe(size / chunkSize);
    expect(await store.head(key)).toMatchObject(options);

    const { body, metadata } = await store.read(key);
    const receivedHash = new Bun.CryptoHasher('sha256');
    let received = 0;
    let downloadChunks = 0;
    for await (const chunk of body) {
      receivedHash.update(chunk);
      received += chunk.length;
      downloadChunks++;
    }
    expect(metadata).toMatchObject(options);
    expect(received).toBe(size);
    expect(downloadChunks).toBeGreaterThan(1);
    expect(receivedHash.digest('hex')).toBe(expectedHash.digest('hex'));
  }, async () => {
    try {
      await deleteOwnedKeys(store, [key]);
    } finally {
      store.close();
    }
  });
}

test.skipIf(!Object.values(external).every(Boolean))('external S3 keeps UUID-scoped objects private', async () => {
  const config = storageConfig(external);
  if (!config) throw new Error('Missing external S3 test configuration');
  await verifyPrivateStorage(config);
}, 45_000);

test.skipIf(process.env.MOTHERSHIP_TEST_RUSTFS_LIVE !== '1')(
  'configured RustFS persists private object bytes across recreation and distinguishes outages from absence', async () => {
    await withRustfs(async fixture => {
      expect((await fixture.runInit()).code).toBe(0);
      const config = await fixture.appConfig();
      await verifyPrivateStorage(config);
      await verifyLargeStream(config);

      const outsideBucket = `outside-${crypto.randomUUID()}`;
      const admin = new S3Client({
        endpoint: config.endpoint.toString(), region: config.region, forcePathStyle: config.forcePathStyle,
        credentials: { accessKeyId: fixture.rootAccess, secretAccessKey: fixture.rootSecret },
      });
      try {
        await admin.send(new CreateBucketCommand({ Bucket: outsideBucket })).catch(() => {
          throw new Error('Could not create the separate S3 test bucket');
        });
      } finally {
        admin.destroy();
      }

      const key = `mothership-s3-test/${crypto.randomUUID()}/retained`;
      const rootConfig = { ...config, bucket: outsideBucket, accessKey: fixture.rootAccess, secretKey: fixture.rootSecret };
      const root = createS3ObjectStore(rootConfig);
      const limited = createS3ObjectStore({ ...config, bucket: outsideBucket });
      const store = createS3ObjectStore(config);
      const options = { size: binary.length, contentType };
      await withStorageCleanup(async () => {
        await root.put(key, binary, options);
        await expect(limited.read(key)).rejects.toMatchObject({ code: 'denied' });
        await expect(limited.put(key, new Uint8Array(binary.length), options)).rejects.toMatchObject({ code: 'denied' });
        await expect(limited.delete(key)).rejects.toMatchObject({ code: 'denied' });
        await expectStored(root, key, binary);
        await root.delete(key);

        await store.put(key, binary, options);
        await fixture.recreate();
        const rebuilt = createS3ObjectStore(await fixture.appConfig());
        try {
          await expectStored(rebuilt, key, binary);
          await fixture.stop();
          await expectUnavailable(rebuilt.read(key));
          await expectUnavailable(rebuilt.head(key));
        } finally {
          rebuilt.close();
        }
      }, async () => {
        try {
          // Restart only this fixture so cleanup can reach the original named volume.
          await fixture.start();
          const current = await fixture.appConfig();
          const restored = createS3ObjectStore(current);
          const restoredRoot = createS3ObjectStore({ ...rootConfig, endpoint: current.endpoint });
          try {
            await Promise.all([deleteOwnedKeys(restored, [key]), deleteOwnedKeys(restoredRoot, [key])]);
          } finally {
            restored.close();
            restoredRoot.close();
          }
        } finally {
          root.close();
          limited.close();
          store.close();
        }
      });
    });
  }, 180_000,
);
