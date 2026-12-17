import {
  CreateBucketCommand, GetBucketAclCommand, GetBucketPolicyCommand, HeadBucketCommand,
  S3Client, S3ServiceException,
} from '@aws-sdk/client-s3';
import { Hash } from '@smithy/core/serde';
import { HttpRequest } from '@smithy/core/transport';
import { SignatureV4 } from '@smithy/signature-v4';

type Credentials = { accessKeyId: string; secretAccessKey: string };
type Settings = { endpoint: URL; region: string; bucket: string; root: Credentials; app: Credentials };

// This entry is copied and bundled alone by the initializer image.
class BootstrapError extends Error {
  constructor(readonly zh: string, readonly en: string) { super(en); }
}

function readSettings(env: NodeJS.ProcessEnv): Settings {
  const required = (name: string) => {
    const value = env[name];
    if (!value || value.trim() !== value || /\p{Cc}/u.test(value)) {
      throw new BootstrapError(`请设置 ${name} 并移除首尾空白和控制字符。`, `Missing or invalid ${name}`);
    }
    return value;
  };
  const endpoint = URL.parse(required('S3_ENDPOINT'));
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
      || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new BootstrapError('请将 S3_ENDPOINT 设为仅含协议、主机和可选端口的 HTTP(S) 源。', 'S3_ENDPOINT must be an HTTP(S) origin');
  }
  const bucket = env.S3_BUCKET ?? 'mothership';
  if (bucket.length < 3 || bucket.length > 63 || /^\d+\.\d+\.\d+\.\d+$/.test(bucket)
      || !bucket.split('.').every(label => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label))) {
    throw new BootstrapError('请检查 S3_BUCKET 是否为有效的存储桶名。', 'Invalid S3_BUCKET');
  }
  const region = env.S3_REGION ?? 'us-east-1';
  if (!/^[a-z\d]+(?:-[a-z\d]+)*$/.test(region))
    throw new BootstrapError(
      '请为 S3_REGION 使用小写字母、数字和分隔用的短横线。',
      'Invalid S3_REGION',
    );
  const root = { accessKeyId: required('RUSTFS_ROOT_ACCESS_KEY'), secretAccessKey: required('RUSTFS_ROOT_SECRET_KEY') };
  const app = { accessKeyId: required('S3_ACCESS_KEY'), secretAccessKey: required('S3_SECRET_KEY') };
  if (root.accessKeyId === app.accessKeyId || root.secretAccessKey === app.secretAccessKey) {
    throw new BootstrapError('RustFS 根账号与应用账号必须使用不同的凭据。', 'RustFS root and application credentials must differ');
  }
  return { endpoint, region, bucket, root, app };
}

/** Limits the application service account to the operations used by the object store. */
export function applicationPolicy(bucket: string) {
  return { Version: '2012-10-17', Statement: [
    { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: [`arn:aws:s3:::${bucket}`] },
    { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: [`arn:aws:s3:::${bucket}/*`] },
  ] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameSet(value: unknown, expected: string[]): boolean {
  const entries = typeof value === 'string' ? [value] : value;
  return Array.isArray(entries) && entries.length === expected.length && expected.every(item => entries.includes(item));
}

function matchesPolicy(value: unknown, expected: ReturnType<typeof applicationPolicy>): boolean {
  if (!isRecord(value) || value.Version !== expected.Version
      || Object.keys(value).some(key => !['Id', 'Version', 'Statement'].includes(key))) return false;
  const statements = value.Statement;
  if (!Array.isArray(statements) || statements.length !== expected.Statement.length) return false;
  return expected.Statement.every(rule => statements.some(statement =>
    isRecord(statement) && statement.Effect === rule.Effect
    && Object.keys(statement).every(key => ['Sid', 'Effect', 'Action', 'Resource'].includes(key))
    && sameSet(statement.Action, rule.Action) && sameSet(statement.Resource, rule.Resource)));
}

function parseJSON(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new BootstrapError('RustFS 服务账号响应无效，请核对服务版本。', 'Invalid RustFS service account response');
  }
}

function adminClient(settings: Settings) {
  const { endpoint, root, region } = settings;
  const signer = new SignatureV4({ credentials: root, region, service: 's3', sha256: Hash.bind(null, 'sha256') });
  return async (method: 'GET' | 'PUT', operation: string, query: Record<string, string>, body?: string) => {
    const url = new URL(`/rustfs/admin/v3/${operation}`, endpoint);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const headers: Record<string, string> = { host: url.host };
    if (body !== undefined) headers['content-type'] = 'application/json';
    try {
      const signed = await signer.sign(new HttpRequest({
        method, protocol: url.protocol, hostname: url.hostname, port: url.port ? Number(url.port) : undefined,
        path: url.pathname, query, headers, body,
      }));
      return await fetch(url, {
        method, headers: signed.headers, body, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new BootstrapError('RustFS 管理请求失败，请检查服务地址和网络。', 'RustFS admin request failed');
    }
  };
}

async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  const input = { Bucket: bucket };
  try {
    await client.send(new HeadBucketCommand(input), { abortSignal: AbortSignal.timeout(10_000) });
  } catch (error) {
    if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404) {
      throw new BootstrapError('无法检查 RustFS 存储桶，请核对服务地址和根账号凭据。', 'Cannot check RustFS bucket with root credentials');
    }
    try {
      await client.send(new CreateBucketCommand(input), { abortSignal: AbortSignal.timeout(10_000) });
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.name !== 'BucketAlreadyOwnedByYou') {
        throw new BootstrapError('无法创建 RustFS 存储桶，请核对桶名和创建权限。', 'Cannot create RustFS bucket');
      }
    }
  }
}

/** Accepts bucket policies whose statements cannot grant access. */
function isDenyOnlyBucketPolicy(policy: unknown): boolean {
  if (typeof policy !== 'string') return false;
  let document: unknown;
  try {
    document = JSON.parse(policy);
  } catch {
    return false;
  }
  return isRecord(document) && Array.isArray(document.Statement) && document.Statement.length > 0
    && document.Statement.every(statement => isRecord(statement) && statement.Effect === 'Deny');
}

async function requirePrivateBucket(client: S3Client, bucket: string): Promise<void> {
  const input = { Bucket: bucket };
  try {
    // RustFS 1.0.7 can report a policy that grants anonymous object reads as private.
    const { Policy } = await client.send(new GetBucketPolicyCommand(input), { abortSignal: AbortSignal.timeout(10_000) });
    if (!isDenyOnlyBucketPolicy(Policy)) {
      throw new BootstrapError(
        '请将 RustFS 存储桶设为私有，桶策略仅可包含拒绝规则。',
        'RustFS bucket must be private and its bucket policy may only deny access',
      );
    }
  } catch (error) {
    if (error instanceof BootstrapError) throw error;
    if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404
        || error.name !== 'NoSuchBucketPolicy') {
      throw new BootstrapError('无法核验 RustFS 存储桶策略，请检查策略读取权限。', 'Cannot verify RustFS bucket policy');
    }
  }
  const { Owner, Grants } = await client.send(
    new GetBucketAclCommand(input), { abortSignal: AbortSignal.timeout(10_000) },
  ).catch(() => { throw new BootstrapError('无法核验 RustFS 存储桶 ACL，请检查 ACL 读取权限。', 'Cannot verify RustFS bucket ACL'); });
  if (!Owner?.ID || !Grants?.length
      || Grants.some(grant => grant.Grantee?.Type !== 'CanonicalUser' || grant.Grantee.ID !== Owner.ID)) {
    throw new BootstrapError('请将 RustFS 存储桶 ACL 限制为仅所有者可访问。', 'RustFS bucket ACL must be private');
  }
}

async function ensureServiceAccount(settings: Settings): Promise<void> {
  const request = adminClient(settings);
  const { accessKeyId: accessKey, secretAccessKey: secretKey } = settings.app;
  const policy = applicationPolicy(settings.bucket);
  const info = async () => {
    const response = await request('GET', 'info-service-account', { accessKey });
    const body = await response.text();
    if (response.status === 404 && body.includes('<Code>NoSuchResource</Code>')) return null;
    if (!response.ok)
      throw new BootstrapError(
        `无法查询 RustFS 服务账号（HTTP ${response.status}），请检查管理权限。`,
        `Cannot inspect RustFS service account (HTTP ${response.status})`,
      );
    const result = parseJSON(body);
    if (!isRecord(result)) throw new BootstrapError('RustFS 服务账号响应无效，请核对服务版本。', 'Invalid RustFS service account response');
    return result;
  };

  let account = await info();
  if (!account) {
    const response = await request('PUT', 'add-service-account', {}, JSON.stringify({
      accessKey, secretKey, name: 'Mothership', description: 'Private application object storage', policy,
    }));
    await response.body?.cancel();
    // RustFS reports a duplicate key as 400. Re-read to handle another initializer creating it.
    if (!response.ok && response.status !== 400) {
      throw new BootstrapError(
        `无法创建 RustFS 服务账号（HTTP ${response.status}），请检查管理权限。`,
        `Cannot create RustFS service account (HTTP ${response.status})`,
      );
    }
    account = await info();
    if (!account) throw new BootstrapError('未确认创建 RustFS 服务账号，请核对账号状态和密钥冲突。', 'RustFS service account was not created');
  }
  if (account.parentUser !== settings.root.accessKeyId || account.impliedPolicy !== false
      || typeof account.policy !== 'string' || !matchesPolicy(parseJSON(account.policy), policy)) {
    throw new BootstrapError('请核对 RustFS 服务账号的所属用户和访问策略。', 'RustFS service account parent or policy does not match');
  }
}

async function initialize(settings: Settings): Promise<void> {
  const { endpoint, region, bucket } = settings;
  const config = { endpoint: endpoint.href, region, forcePathStyle: true };
  const root = new S3Client({ ...config, credentials: settings.root });
  const app = new S3Client({ ...config, credentials: settings.app });
  try {
    await ensureBucket(root, bucket);
    await requirePrivateBucket(root, bucket);
    await ensureServiceAccount(settings);
    try {
      await app.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(10_000) });
    } catch {
      throw new BootstrapError(
        '无法使用应用凭据访问 RustFS 存储桶，请检查应用密钥和授权。',
        'Cannot access RustFS bucket with application credentials',
      );
    }
  } finally {
    root.destroy();
    app.destroy();
  }
}

if (import.meta.main) {
  try {
    await initialize(readSettings(process.env));
    console.info('RustFS bucket and application service account are ready.');
  } catch (error) {
    const { LC_ALL, LC_MESSAGES, LANG } = process.env;
    const english = /^en(?:$|[-_.@])/i.test(LC_ALL || LC_MESSAGES || LANG || 'en');
    const failure = error instanceof BootstrapError ? error : new BootstrapError(
      'RustFS 初始化失败，请检查服务状态和存储配置。', 'RustFS initialization failed. Check service health and storage settings.',
    );
    console.error('[RUSTFS_INIT]', english ? failure.en : failure.zh);
    process.exitCode = 1;
  }
}
