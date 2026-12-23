import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { S3Config } from '@mothership/oss';
import { storageConfig } from '../config';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const dependencyFile = 'compose.dependencies.yaml';
const fullFile = 'compose.yaml';
const stackEnv = 'deploy/private/compose.env';

// Keep Docker connectivity without letting local Compose overrides or deployment keys enter the fixture.
const dockerEnv = Object.fromEntries([
  'PATH', 'HOME', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'SSH_AUTH_SOCK',
].map(name => [name, process.env[name]]));

/** Captures diagnostics for targeted assertions so configuration and credentials stay out of test output. */
export async function rustfsCommand(args: string[], env: NodeJS.ProcessEnv = {}, cwd = repo) {
  const child = Bun.spawn(args, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

type CommandResult = Awaited<ReturnType<typeof rustfsCommand>>;

function checked(result: CommandResult, step: string): string {
  if (result.code !== 0) throw new Error(`RustFS fixture failed to ${step} (exit ${result.code})`);
  return result.stdout.trim();
}

async function readGeneratedEnv(file: string): Promise<Record<string, string>> {
  return Object.fromEntries(Array.from((await Bun.file(file).text()).matchAll(/^([A-Z][A-Z0-9_]*)='([^']*)'$/gm),
    ([, name, value]) => [name, value]));
}

/** Test-only RustFS and initializer controls scoped to one owned Compose project. */
type RustfsFixture = {
  id: string;
  rootAccess: string;
  rootSecret: string;
  appConfig(): Promise<S3Config>;
  composeOk(step: string, ...args: string[]): Promise<string>;
  runInit(...args: string[]): Promise<CommandResult>;
  start(): Promise<void>;
  recreate(): Promise<void>;
  stop(): Promise<void>;
};

/** Uses real configure defaults and removes only the random fixture's containers, image tag, and data volume. */
export async function withRustfs(run: (fixture: RustfsFixture) => Promise<void>) {
  const id = crypto.randomUUID();
  const project = `mothership-rustfs-test-${id}`;
  const directory = await mkdtemp(join(tmpdir(), `${project}-`));
  const envFile = join(directory, stackEnv);
  const volume = `${project}_rustfs`;
  const image = `${project}:init`;
  const volumes = ['POSTGRES', 'CLUSTER', 'DOCKER', 'OPENSANDBOX', 'WORKSPACE', 'TOOL_DOCKER', 'TOOL_OPENSANDBOX',
    'TOOL_WORKSPACE', 'LITELLM_DB', 'SKILL_ARTIFACT', 'RUSTFS_DATA'];
  const names = Object.fromEntries(volumes.map(name => [`${name}_VOLUME`, `${project}-${name.toLowerCase().replaceAll('_', '-')}`]));
  names.RUSTFS_DATA_VOLUME = volume;
  const env = {
    ...dockerEnv, ...names, COMPOSE_PROJECT_NAME: project, RUSTFS_INIT_IMAGE: image,
    RUSTFS_PORT: '0', RUSTFS_CONSOLE_PORT: '0',
  };
  const docker = (...args: string[]) => rustfsCommand(['docker', ...args], dockerEnv);
  const compose = (...args: string[]) => rustfsCommand([
    'docker', 'compose', '-p', project, '--env-file', envFile, '-f', dependencyFile, ...args,
  ], env);
  const composeOk = async (step: string, ...args: string[]) => checked(await compose(...args), step);
  const projectFilter = `label=com.docker.compose.project=${project}`;
  const containers = async () => checked(await docker('ps', '-aq', '--filter', projectFilter), 'inspect project containers');
  const networks = async () => checked(await docker('network', 'ls', '-q', '--filter', projectFilter), 'inspect project networks');
  const volumeNames = async () => checked(await docker('volume', 'ls', '--format', '{{.Name}}'), 'inspect volume names').split('\n');

  async function ownedContainer(): Promise<string> {
    const container = await composeOk('locate fixture storage', 'ps', '--all', '--quiet', 'rustfs');
    if (!/^[a-f0-9]{12,64}$/.test(container)) throw new Error('Cannot identify fixture RustFS container');
    const identity = checked(await docker('inspect', '--type', 'container', '--format',
      '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}'
      + '{{range .Mounts}}{{if eq .Destination "/data"}} {{.Type}} {{.Name}}{{end}}{{end}}', container), 'verify fixture storage ownership');
    if (identity !== `${project} rustfs volume ${volume}`) throw new Error('RustFS container does not belong to this fixture');
    return container;
  }

  const up = (...args: string[]) => composeOk('start fixture storage and wait for health',
    'up', '-d', '--no-deps', '--wait', '--wait-timeout', '45', ...args, 'rustfs');

  try {
    checked(await rustfsCommand([process.execPath, '--no-env-file', join(repo, 'deploy/configure.ts')],
      { STACK_ENV: stackEnv }, directory), 'generate temporary deployment configuration');
    const generated = await readGeneratedEnv(envFile);
    const appEnv = await readGeneratedEnv(join(directory, 'deploy/app.env'));
    const rootAccess = generated.RUSTFS_ROOT_ACCESS_KEY;
    const rootSecret = generated.RUSTFS_ROOT_SECRET_KEY;
    if (!rootAccess || !rootSecret) throw new Error('Fixture root credentials were not generated');
    const appConfig = async () => {
      const port = await composeOk('find fixture S3 port', 'port', 'rustfs', '9000');
      if (!/^127\.0\.0\.1:\d+$/.test(port)) throw new Error('Fixture S3 endpoint must be on loopback');
      const config = storageConfig({ ...appEnv, MOTHERSHIP_S3_ENDPOINT: `http://${port}` });
      if (!config) throw new Error('Fixture application storage configuration was not generated');
      return config;
    };

    await Promise.all([fullFile, dependencyFile].map(file => copyFile(join(repo, file), join(directory, file))));
    await composeOk('validate dependency Compose model', 'config', '--quiet');
    checked(await rustfsCommand([
      'docker', 'compose', '-p', project, '--env-file', envFile, '-f', fullFile, 'config', '--quiet',
    ], env, directory), 'validate full Compose model');

    const fixtureNames = new Set(Object.values(names));
    if (await containers() || await networks() || (await volumeNames()).some(name => fixtureNames.has(name))) {
      throw new Error('RustFS fixture resources already exist');
    }

    let built = false;
    // Preserve the original test failure if disposal also fails.
    await using cleanup = { async [Symbol.asyncDispose]() {
      const existingVolumes = (await volumeNames()).filter(name => fixtureNames.has(name));
      for (const name of existingVolumes) {
        const owner = checked(await docker('volume', 'inspect', '--format', '{{index .Labels "com.docker.compose.project"}}', name),
          'verify fixture volume ownership');
        if (owner !== project) throw new Error('Refusing to remove an unowned RustFS fixture volume');
      }
      await composeOk('remove fixture containers, network and volumes', 'down', '--volumes', '--timeout', '5');
      if (built) checked(await docker('image', 'rm', image), 'remove fixture initializer tag');
      if (await containers() || await networks() || (await volumeNames()).some(name => fixtureNames.has(name))) {
        throw new Error('RustFS fixture resources were not removed');
      }
    } };

    await up();
    await ownedContainer();
    await composeOk('build the fixture initializer', 'build', 'rustfs-init');
    built = true;
    await run({
      id, rootAccess, rootSecret, appConfig, composeOk,
      runInit: (...args) => compose('run', '--rm', '--no-TTY', ...args, 'rustfs-init'),
      async start() {
        await ownedContainer();
        await up();
      },
      async recreate() {
        const previous = await ownedContainer();
        await up('--force-recreate');
        if (await ownedContainer() === previous) throw new Error('Fixture RustFS container was not recreated');
      },
      async stop() {
        await ownedContainer();
        await composeOk('stop fixture storage', 'stop', '--timeout', '5', 'rustfs');
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
