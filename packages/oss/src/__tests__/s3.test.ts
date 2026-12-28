import { expect, test } from 'bun:test';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';

import { createS3ObjectStore, ObjectStoreError } from '../index';

const config = {
  endpoint: new URL('http://127.0.0.1:1?private=fixture-query'),
  region: 'us-east-1',
  bucket: 'mothership-test',
  accessKey: 'fixture-access',
  secretKey: 'fixture-secret',
  forcePathStyle: true,
};
const key = 'plugins/artifacts/fixture/package.tgz';
const bytes = new Uint8Array([0, 7, 255, 2]);
const contentType = 'application/gzip';
const etag = '"fixture-etag"';

function streamBytes(...chunks: Uint8Array<ArrayBuffer>[]) {
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

test('writes and reads identical bytes through the SDK with explicit length and metadata', async () => {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (!request.headers.get('authorization')?.includes('Credential=fixture-access/')) {
        return new Response('missing authorization', { status: 403 });
      }
      switch (request.method) {
        case 'PUT': {
          if (request.headers.get('content-length') !== '4' || request.headers.get('content-type') !== contentType) {
            return new Response('unexpected object headers', { status: 400 });
          }
          const body = await request.arrayBuffer().catch(() => null);
          if (!body) return new Response('incomplete object', { status: 400 });
          objects.set(path, new Uint8Array(body));
          return new Response(null, { headers: { etag } });
        }
        case 'HEAD':
        case 'GET': {
          const body = objects.get(path);
          if (!body) return new Response(null, { status: 404 });
          return new Response(request.method === 'GET' ? body : null, {
            headers: { 'content-length': String(body.byteLength), 'content-type': contentType, etag },
          });
        }
        case 'DELETE':
          objects.delete(path);
          return new Response(null, { status: 204 });
        default:
          return new Response(null, { status: 405 });
      }
    },
  });
  const store = createS3ObjectStore({ ...config, endpoint: server.url });
  const metadata = { size: 4, contentType, etag };
  try {
    await expect(store.put(key, bytes, metadata)).resolves.toEqual(metadata);
    await expect(store.put(key, streamBytes(bytes.subarray(0, 2), bytes.subarray(2)), metadata)).resolves.toEqual(metadata);
    const oversized = streamBytes(Uint8Array.of(8, 6, 5, 4), Uint8Array.of(99));
    await expect(store.put(key, oversized, metadata)).rejects.toMatchObject({ code: 'invalid' });
    const truncated = streamBytes(Uint8Array.of(8, 6, 5));
    await expect(store.put(key, truncated, metadata)).rejects.toMatchObject({ code: 'invalid' });
    expect(objects.get('/mothership-test/plugins/artifacts/fixture/package.tgz')).toEqual(bytes);
    await expect(store.head(key)).resolves.toEqual(metadata);
    const result = await store.read(key);
    expect(result.metadata).toEqual(metadata);
    expect(new Uint8Array(await new Response(result.body).arrayBuffer())).toEqual(bytes);
    await store.delete(key);
    await store.delete(key);
    await expect(store.head(key)).resolves.toBeNull();
  } finally {
    store.close();
  }
});

test.each([
  ['NoSuchKey name', { name: 'NoSuchKey' }],
  ['NotFound Code', { name: 'NotFound', Code: 'NotFound' }],
  ['NotFound code', { name: 'NotFound', code: 'NotFound' }],
] as const)('an object 404 (%s) yields a null head, missing read, and idempotent delete', async (_label, failure) => {
  const store = createS3ObjectStore(config, {
    async send() { throw { ...failure, $metadata: { httpStatusCode: 404 } }; },
  });
  await expect(store.head(key)).resolves.toBeNull();
  await expect(store.read(key)).rejects.toMatchObject({ code: 'missing' });
  await expect(store.delete(key)).resolves.toBeUndefined();
});

test('through the SDK, an empty 404 signals HEAD absence and GET or DELETE unavailability', async () => {
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() { return new Response(null, { status: 404 }); },
  });
  const store = createS3ObjectStore({ ...config, endpoint: server.url });
  try {
    const results = await Promise.allSettled([store.head(key), store.read(key), store.delete(key)]);
    expect(results).toMatchObject([
      { status: 'fulfilled', value: null },
      { status: 'rejected', reason: { code: 'unavailable' } },
      { status: 'rejected', reason: { code: 'unavailable' } },
    ]);
  } finally {
    store.close();
  }
});

test('accepts an empty HEAD 404 but treats an empty PUT 404 as a store failure', async () => {
  const store = createS3ObjectStore(config, {
    async send() { throw { $metadata: { httpStatusCode: 404 } }; },
  });
  await expect(store.head(key)).resolves.toBeNull();
  await expect(store.put(key, bytes, { size: 4, contentType })).rejects.toMatchObject({ code: 'unavailable' });
});

test.each([
  { name: 'NoSuchAccessPoint', $metadata: { httpStatusCode: 404 } },
  { name: 'NotFound', Code: 'NoSuchAccessPoint', $metadata: { httpStatusCode: 404 } },
])('reports an explicit storage resource 404 as unavailable (%p)', async (failure) => {
  const store = createS3ObjectStore(config, {
    async send() { throw failure; },
  });
  await expect(store.read(key)).rejects.toMatchObject({ code: 'unavailable' });
  await expect(store.head(key)).rejects.toMatchObject({ code: 'unavailable' });
  await expect(store.delete(key)).rejects.toMatchObject({ code: 'unavailable' });
});

test.each([
  ['denial', { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }, 'denied'],
  ['service failure', { name: 'ServiceUnavailable', $metadata: { httpStatusCode: 503 } }, 'unavailable'],
  ['missing bucket', { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } }, 'unavailable'],
  ['unconfirmed missing object', { name: 'NotFound' }, 'unavailable'],
  ['timeout', { name: 'TimeoutError', code: 'ETIMEDOUT' }, 'unavailable'],
  ['network failure', new Error('network fixture'), 'unavailable'],
] as const)('classifies %s and returns only sanitized messages', async (_label, failure, code) => {
  const rawMessage = 'fixture-query fixture-access fixture-secret raw-response-body';
  const store = createS3ObjectStore(config, {
    async send() { throw Object.assign(failure, { message: rawMessage }); },
  });
  const error = await store.head(key).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(ObjectStoreError);
  expect(error).toMatchObject({ code });
  for (const secret of rawMessage.split(' ')) expect(String(error)).not.toContain(secret);
  expect(error).not.toHaveProperty('cause');
  await expect(store.delete(key)).rejects.toMatchObject({ code });
});

test.each(['', '/leading', 'a/../b', '../a', 'a/..', 'a\x00b', 'a\x7fb', 'a\x85b'])(
  'rejects invalid keys before sending (%p)', async (invalidKey) => {
    const store = createS3ObjectStore(config, {
      async send() { throw new Error('invalid request reached transport'); },
    });
    await expect(store.put(invalidKey, bytes, { size: 4, contentType })).rejects.toMatchObject({ code: 'invalid' });
    await expect(store.read(invalidKey)).rejects.toMatchObject({ code: 'invalid' });
    await expect(store.head(invalidKey)).rejects.toMatchObject({ code: 'invalid' });
    await expect(store.delete(invalidKey)).rejects.toMatchObject({ code: 'invalid' });
  },
);

test('rejects a byte array with a different size before sending', async () => {
  const store = createS3ObjectStore(config, {
    async send() { throw new Error('invalid request reached transport'); },
  });
  await expect(store.put(key, bytes, { size: 3, contentType })).rejects.toMatchObject({ code: 'invalid' });
});

test.each([0, 3, 5])('rejects a stream whose size differs from %d', async (size) => {
  let sentBytes = 0;
  const store = createS3ObjectStore(config, {
    async send(command) {
      if (!(command instanceof PutObjectCommand) || !(command.input.Body instanceof Readable)) {
        throw new Error('unexpected PUT body');
      }
      for await (const chunk of command.input.Body) sentBytes += chunk.byteLength;
      return { ETag: etag, $metadata: { httpStatusCode: 200 } };
    },
  });
  const input = streamBytes(bytes.subarray(0, 3), bytes.subarray(3));
  await expect(store.put(key, input, { size, contentType })).rejects.toMatchObject({ code: 'invalid' });
  if (size === 3) expect(sentBytes).toBeLessThan(size);
  expect(input.locked).toBe(false);
});

test.each([3, 5])('fails read consumption when response bytes do not match the declared size %d', async (size) => {
  const store = createS3ObjectStore(config, {
    async send() {
      return { Body: Readable.from([bytes], { objectMode: false }), ContentLength: size, ContentType: contentType,
        ETag: etag, $metadata: { httpStatusCode: 200 } };
    },
  });
  const result = await store.read(key);
  await expect(new Response(result.body).arrayBuffer()).rejects.toMatchObject({ code: 'unavailable' });
});

test('rejects a malformed response from the SDK', async () => {
  const store = createS3ObjectStore(config, {
    async send() { return { ContentLength: '4', ContentType: contentType, $metadata: { httpStatusCode: 200 } }; },
  });
  await expect(store.head(key)).rejects.toMatchObject({ code: 'unavailable' });
});

test.each([
  ['an array', []],
  ['missing status metadata', {}],
  ['a non-success status', { $metadata: { httpStatusCode: 503 } }],
] as const)('rejects a fulfilled PUT response with %s', async (_label, result) => {
  const store = createS3ObjectStore(config, { async send() { return result; } });
  await expect(store.put(key, bytes, { size: 4, contentType })).rejects.toMatchObject({ code: 'unavailable' });
});

test.each([
  ['a null payload', null],
  ['a string status', { $metadata: { httpStatusCode: '204' } }],
  ['a non-success status', { $metadata: { httpStatusCode: 503 } }],
  ['a fulfilled 404', { $metadata: { httpStatusCode: 404 } }],
] as const)('rejects a fulfilled DELETE response with %s', async (_label, result) => {
  const store = createS3ObjectStore(config, { async send() { return result; } });
  await expect(store.delete(key)).rejects.toMatchObject({ code: 'unavailable' });
});

test('rejects a fulfilled GET with a failure status and closes its response body', async () => {
  const body = new Readable({ read() { /* keep the transfer open */ } });
  const store = createS3ObjectStore(config, {
    async send() {
      return { Body: body, ContentLength: 4, ContentType: contentType, $metadata: { httpStatusCode: 503 } };
    },
  });
  try {
    await expect(store.read(key)).rejects.toMatchObject({ code: 'unavailable' });
    expect(body.destroyed).toBe(true);
  } finally {
    body.destroy();
  }
});

test.each(['web', 'node'])('invalid GET waits for %s transport cleanup before returning the failure', async kind => {
  for (const httpStatusCode of [200, 503]) {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const Body = kind === 'web'
      ? new ReadableStream({ cancel() { started.resolve(); return release.promise; } })
      : new Readable({ read() {}, destroy(error, callback) {
        started.resolve();
        void release.promise.then(() => callback(error));
      } });
    // A successful status without ContentLength also fails before a readable body is handed off.
    const store = createS3ObjectStore(config, {
      async send() { return { Body, $metadata: { httpStatusCode } }; },
    });
    let settled = false;
    const result = store.read(key).catch(error => error).finally(() => { settled = true; });
    await started.promise;
    try {
      await Bun.sleep(0);
      expect(settled).toBe(false);
    } finally { release.resolve(); }
    expect(await result).toMatchObject({ code: 'unavailable' });
  }
});

test('fails an aborted read and cancels and unlocks its upstream reader', async () => {
  const abort = new AbortController();
  let canceled = false;
  const input = new ReadableStream<Uint8Array>({
    cancel() { canceled = true; },
  });
  const store = createS3ObjectStore(config, {
    async send(command, options) {
      expect(command).toBeInstanceOf(GetObjectCommand);
      expect(options?.abortSignal).toBe(abort.signal);
      return { Body: input, ContentLength: 4, ContentType: contentType, $metadata: { httpStatusCode: 200 } };
    },
  });
  const result = await store.read(key, abort.signal);
  const reader = result.body.getReader();
  const pending = reader.read();
  abort.abort();
  await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
  expect(canceled).toBe(true);
  expect(input.locked).toBe(false);
});

test('canceling a downloaded body destroys the underlying SDK stream', async () => {
  const input = new Readable({ read() { /* keep the transfer open */ } });
  const store = createS3ObjectStore(config, {
    async send() {
      return { Body: input, ContentLength: 4, ContentType: contentType, $metadata: { httpStatusCode: 200 } };
    },
  });
  const result = await store.read(key);
  await result.body.cancel();
  expect(input.destroyed).toBe(true);
});

test('aborting a pending upload stops reading and releases the source lock', async () => {
  const abort = new AbortController();
  let canceled = false;
  let transportSignal: AbortSignal | undefined;
  let pulling!: () => void;
  const started = new Promise<void>((resolve) => { pulling = resolve; });
  const input = new ReadableStream<Uint8Array>({
    pull() { pulling(); },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const store = createS3ObjectStore(config, {
    async send(command, options) {
      transportSignal = options?.abortSignal;
      if (!(command instanceof PutObjectCommand) || !(command.input.Body instanceof Readable)) {
        throw new Error('unexpected PUT body');
      }
      for await (const _chunk of command.input.Body) { /* drain the request */ }
      return { ETag: etag, $metadata: { httpStatusCode: 200 } };
    },
  });
  const result = store.put(key, input, { size: 4, contentType, signal: abort.signal });
  await started;
  abort.abort();
  await expect(result).rejects.toMatchObject({ code: 'unavailable' });
  expect(transportSignal?.aborted).toBe(true);
  expect(canceled).toBe(true);
  expect(input.locked).toBe(false);
});

test('sanitizes SDK errors raised after the response headers', async () => {
  const sourceError = new Error('fixture-query fixture-access fixture-secret raw-response-body');
  const input = new Readable({
    read() {
      this.destroy(sourceError);
    },
  });
  const store = createS3ObjectStore(config, {
    async send() {
      return { Body: input, ContentLength: 4, ContentType: contentType, $metadata: { httpStatusCode: 200 } };
    },
  });
  const result = await store.read(key);
  const error = await new Response(result.body).arrayBuffer().catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(ObjectStoreError);
  expect(error).toMatchObject({ code: 'unavailable' });
  for (const secret of sourceError.message.split(' ')) expect(String(error)).not.toContain(secret);
  expect(error).not.toHaveProperty('cause');
});

test('按原前缀翻页，空目录不返回其他对象', async () => {
  const prefix = 'data/id/docs/';
  const store = createS3ObjectStore(config, {
    async send(command) {
      if (!(command instanceof ListObjectsV2Command)) throw Error('unexpected command');
      const { Prefix, ContinuationToken } = command.input;
      const page = { $metadata: { httpStatusCode: 200 }, IsTruncated: false };
      if (Prefix === 'empty/') return page;
      expect(Prefix).toBe(prefix);
      if (ContinuationToken === 'next') return { ...page, Contents: [{ Key: prefix + 'b.md' }] };
      return { ...page, IsTruncated: true, NextContinuationToken: 'next', Contents: [{ Key: prefix + '指南.md' }] };
    },
  });
  expect(await Array.fromAsync(store.list(prefix))).toEqual([prefix + '指南.md', prefix + 'b.md']);
  expect(await Array.fromAsync(store.list('empty/'))).toEqual([]);
  await expect(Array.fromAsync(store.list(''))).rejects.toMatchObject({ code: 'invalid' });
});

test('拒绝跨前缀返回和截断后缺失的游标', async () => {
  for (const page of [{ IsTruncated: false, Contents: [{ Key: 'data/other/private' }] }, { IsTruncated: true }]) {
    const store = createS3ObjectStore(config, {
      async send() { return { $metadata: { httpStatusCode: 200 }, ...page }; },
    });
    await expect(Array.fromAsync(store.list('data/id/'))).rejects.toMatchObject({ code: 'unavailable' });
  }
});
