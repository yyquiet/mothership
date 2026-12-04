import { expect, test } from 'bun:test';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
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

const missingResponse = { name: 'NotFound', $metadata: { httpStatusCode: 404 } };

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

test('only a real object 404 yields a null head, missing read, and idempotent delete', async () => {
  const store = createS3ObjectStore(config, {
    async send() { throw missingResponse; },
  });
  await expect(store.head(key)).resolves.toBeNull();
  await expect(store.read(key)).rejects.toMatchObject({ code: 'missing' });
  await expect(store.delete(key)).resolves.toBeUndefined();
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
