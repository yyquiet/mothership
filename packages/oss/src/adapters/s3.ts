import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

import { ObjectStoreError, type ObjectHead, type ObjectStore, type S3Config } from '../types';

type S3Command = PutObjectCommand | GetObjectCommand | HeadObjectCommand | DeleteObjectCommand | ListObjectsV2Command;
type Transport = {
  send(command: object, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
};

const controls = /\p{Cc}/u;

function validateKey(key: string): void {
  if (!key || key.startsWith('/') || controls.test(key) || key.split('/').includes('..')) {
    throw new ObjectStoreError('invalid', 'Invalid object key');
  }
}

function isSize(size: unknown): size is number {
  return typeof size === 'number' && Number.isSafeInteger(size) && size >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canceled(): ObjectStoreError {
  return new ObjectStoreError('unavailable', 'Object store operation canceled');
}

function classifyFailure(command: S3Command, error: unknown): ObjectStoreError {
  if (isRecord(error) && isRecord(error.$metadata)) {
    const status = error.$metadata.httpStatusCode;
    if (status === 403 || status === 401) return new ObjectStoreError('denied', 'Object store access denied');
    if (status === 404 && !(command instanceof PutObjectCommand)) {
      const serviceCode = error.Code ?? error.code;
      const objectMissing = (serviceCode ?? error.name) === 'NoSuchKey' || serviceCode === 'NotFound';
      // The SDK synthesizes NotFound for bare 404s. Only HEAD expects an empty error response.
      const bareHead = command instanceof HeadObjectCommand && serviceCode === undefined
        && (error.name === undefined || error.name === 'NotFound' || error.name === '404' || error.name === 'Error');
      if (objectMissing || bareHead) return new ObjectStoreError('missing', 'Object not found');
    }
  }
  return new ObjectStoreError('unavailable', 'Object store request failed');
}

/** Metadata validation can fail before checkedBody takes ownership of the response. */
async function discardBody(body: unknown) {
  if (body instanceof Readable) {
    const closed = finished(body, { cleanup: true, writable: false });
    body.destroy();
    await closed.catch(() => {});
  } else if (body instanceof ReadableStream) await body.cancel().catch(() => {});
}

async function responseObject(result: unknown): Promise<Record<string, unknown>> {
  if (isRecord(result)) {
    const status = isRecord(result.$metadata) ? result.$metadata.httpStatusCode : undefined;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 200 && status < 300) return result;
    await discardBody(result.Body);
  }
  throw new ObjectStoreError('unavailable', 'Invalid object store response');
}

function responseEtag(result: Record<string, unknown>): { etag?: string } {
  const { ETag } = result;
  if (ETag === undefined) return {};
  if (typeof ETag === 'string') return { etag: ETag };
  throw new ObjectStoreError('unavailable', 'Invalid object store ETag');
}

function responseHead(result: Record<string, unknown>): ObjectHead {
  const { ContentLength, ContentType } = result;
  if (!isSize(ContentLength) || (ContentType !== undefined && typeof ContentType !== 'string')) {
    throw new ObjectStoreError('unavailable', 'Invalid object store metadata');
  }
  return {
    size: ContentLength,
    contentType: ContentType || 'application/octet-stream',
    ...responseEtag(result),
  };
}

function responseStream(body: unknown): ReadableStream<Uint8Array> {
  const stream: unknown = body instanceof Readable
    ? Readable.toWeb(body, { strategy: { highWaterMark: 1 } })
    : body;
  if (stream instanceof ReadableStream) return stream;
  throw new ObjectStoreError('unavailable', 'Invalid object store response body');
}

/** Counts bytes while keeping at most the final chunk pending for end-of-stream validation. */
function checkedBody(source: ReadableStream<Uint8Array>, size: number, signal: AbortSignal | undefined,
  mode: 'upload' | 'download', upstream?: Readable) {
  const lengthError = () => new ObjectStoreError(
    mode === 'upload' ? 'invalid' : 'unavailable',
    mode === 'upload' ? 'Upload length differs from its declared size' : 'Object length differs from its metadata',
  );
  if (source.locked) {
    throw new ObjectStoreError(mode === 'upload' ? 'invalid' : 'unavailable', 'Object stream is already locked');
  }
  const reader = source.getReader();
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let active = true;
  let complete = false;
  let failure: ObjectStoreError | undefined;
  let sent = 0;
  let last: Uint8Array | undefined;

  const released = Promise.withResolvers<void>();
  function release(cancel: boolean): void {
    active = false;
    signal?.removeEventListener('abort', abort);
    // Readable.toWeb may finish cancel() before the Node stream completes destroy().
    if (cancel) {
      const closed = upstream && finished(upstream, { cleanup: true, writable: false });
      released.resolve(Promise.allSettled([reader.cancel(), closed]).then(() => {}));
    } else released.resolve();
    reader.releaseLock();
  }

  function fail(error: ObjectStoreError): void {
    failure = error;
    controller.error(error);
    release(true);
  }

  function abort(): void {
    fail(canceled());
  }

  const stream = new ReadableStream<Uint8Array>({
    start(output) {
      controller = output;
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    },

    async pull() {
      while (active) {
        let result: Awaited<ReturnType<typeof reader.read>>;
        try {
          result = await reader.read();
        } catch {
          if (active) fail(new ObjectStoreError('unavailable', 'Object stream could not be read'));
          return;
        }
        if (!active) return;
        if (result.done) {
          if (sent !== size) {
            fail(lengthError());
            return;
          }
          complete = true;
          if (last) controller.enqueue(last);
          controller.close();
          release(false);
          return;
        }
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array) || chunk.byteLength > size - sent) {
          fail(lengthError());
          return;
        }
        if (chunk.byteLength === 0) continue;
        sent += chunk.byteLength;
        // Holding the final upload chunk keeps S3 from committing a Content-Length prefix.
        if (mode === 'upload' && sent === size) {
          last = chunk;
          continue;
        }
        controller.enqueue(chunk);
        return;
      }
    },

    cancel() {
      if (active) release(true);
      return released.promise;
    },
  }, { highWaterMark: 0 });

  return {
    stream,
    released: released.promise,
    get complete() { return complete; },
    get failure() { return failure; },
    stop() {
      if (!active) return;
      controller.close();
      release(true);
    },
  };
}

/** Creates a server-side S3 store. A transport may be supplied for command adapter tests. */
export function createS3ObjectStore(config: S3Config, transport?: Transport): ObjectStore {
  const client = transport ? undefined : new S3Client({
    endpoint: config.endpoint.toString(),
    region: config.region,
    credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
    forcePathStyle: config.forcePathStyle,
    // Keep raw SDK request diagnostics inside the transport boundary.
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    // Preserve the standard Content-Length upload instead of using a checksum trailer.
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });

  async function send(command: S3Command, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw canceled();
    let result: unknown;
    try {
      const options = { abortSignal: signal };
      // 列举命令只有 Prefix，没有单对象命令要求的 Key，需分别推断 SDK 重载。
      if (!client) result = await transport!.send(command, options);
      else if (command instanceof ListObjectsV2Command) result = await client.send(command, options);
      else result = await client.send(command, options);
    } catch (error) {
      throw signal?.aborted ? canceled() : classifyFailure(command, error);
    }
    return responseObject(result);
  }

  async function putBytes(key: string, body: Uint8Array | Readable, size: number, contentType: string,
    signal?: AbortSignal): Promise<ObjectHead> {
    const result = await send(new PutObjectCommand({
      Bucket: config.bucket, Key: key, Body: body, ContentLength: size, ContentType: contentType,
    }), signal);
    return { size, contentType, ...responseEtag(result) };
  }

  return {
    async put(key, body, { size, contentType, signal }) {
      validateKey(key);
      if (!isSize(size) || !contentType.trim() || controls.test(contentType)) {
        throw new ObjectStoreError('invalid', 'Invalid object size or content type');
      }
      if (body instanceof Uint8Array) {
        if (body.byteLength !== size) throw new ObjectStoreError('invalid', 'Upload length differs from its declared size');
        return putBytes(key, body, size, contentType, signal);
      }

      const checked = checkedBody(body, size, signal, 'upload');
      if (size === 0) {
        // A zero-length request can be committed as soon as its headers arrive.
        const reader = checked.stream.getReader();
        try {
          await reader.read();
        } finally {
          reader.releaseLock();
        }
        return putBytes(key, new Uint8Array(), size, contentType, signal);
      }

      const input = Readable.from(checked.stream, { objectMode: false });
      const requestAbort = new AbortController();
      // The SDK pipes the readable into HTTP; a readable error alone does not stop that request.
      input.once('error', () => requestAbort.abort());
      try {
        const requestSignal = signal ? AbortSignal.any([signal, requestAbort.signal]) : requestAbort.signal;
        const result = await putBytes(key, input, size, contentType, requestSignal);
        if (!checked.complete) throw new ObjectStoreError('unavailable', 'Object store did not consume the complete upload');
        return result;
      } catch (error) {
        throw checked.failure ?? error;
      } finally {
        checked.stop();
        input.destroy();
      }
    },

    async read(key, signal) {
      validateKey(key);
      const result = await send(new GetObjectCommand({ Bucket: config.bucket, Key: key }), signal);
      try {
        const metadata = responseHead(result);
        const body = responseStream(result.Body);
        const checked = checkedBody(body, metadata.size, signal, 'download', result.Body instanceof Readable ? result.Body : undefined);
        return { body: checked.stream, metadata, released: checked.released };
      } catch (error) {
        await discardBody(result.Body);
        throw error;
      }
    },

    async head(key, signal) {
      validateKey(key);
      try {
        return responseHead(await send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }), signal));
      } catch (error) {
        if (error instanceof ObjectStoreError && error.code === 'missing') return null;
        throw error;
      }
    },

    async *list(prefix, signal) {
      validateKey(prefix);
      let token: string | undefined;
      do {
        const page = await send(new ListObjectsV2Command({
          Bucket: config.bucket, Prefix: prefix, ContinuationToken: token,
        }), signal);
        const entries = page.Contents ?? [];
        if (!Array.isArray(entries) || typeof page.IsTruncated !== 'boolean') {
          throw new ObjectStoreError('unavailable', 'Invalid object listing');
        }
        for (const entry of entries) {
          if (!isRecord(entry) || typeof entry.Key !== 'string' || !entry.Key.startsWith(prefix)) {
            throw new ObjectStoreError('unavailable', 'Invalid object listing');
          }
          yield entry.Key;
        }
        if (!page.IsTruncated) return;
        const next = page.NextContinuationToken;
        if (typeof next !== 'string' || !next || next === token) {
          throw new ObjectStoreError('unavailable', 'Invalid object listing cursor');
        }
        token = next;
      } while (token);
    },

    async delete(key, signal) {
      validateKey(key);
      try {
        await send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }), signal);
      } catch (error) {
        if (!(error instanceof ObjectStoreError && error.code === 'missing')) throw error;
      }
    },

    close() {
      client?.destroy();
    },
  };
}
