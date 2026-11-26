/** Runs only in the trusted Linux maintenance image. A delayed create is inert until explicitly addressed. */
export const workspaceCleanerProgram = String.raw`
const fs = require('node:fs');
const http = require('node:http');
const [workspace, attempt] = process.argv.slice(1);
const mount = '/mnt/workspace';
const root = '/mnt/workspace-root';
let verified = false;
http.createServer((request, response) => {
  if (request.method !== 'POST' || request.url !== '/verified-root/' + attempt) {
    response.writeHead(404).end(); return;
  }
  try {
    const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => line.split(' '));
    function checkBind(path, mode) {
      const bindings = mounts.filter(parts => parts[4] === path);
      if (bindings.length !== 1 || !bindings[0][5].split(',').includes(mode) ||
          mounts.some(parts => parts[4].startsWith(path + '/'))) throw Error();
    }
    checkBind(root, 'ro');
    checkBind(mount, 'rw');
    // Resolve each directory entry beneath the operator-owned root without accepting symlinks.
    const base = root + '/mothership';
    if (!fs.lstatSync(base).isDirectory()) throw Error();
    const expected = fs.lstatSync(base + '/' + workspace, { bigint: true });
    const actual = fs.lstatSync(mount, { bigint: true });
    if (!expected.isDirectory() || !actual.isDirectory() ||
        expected.dev !== actual.dev || expected.ino !== actual.ino) throw Error();
    for (const name of verified ? [] : fs.readdirSync(mount, { encoding: 'buffer' })) {
      fs.rmSync(Buffer.concat([Buffer.from(mount + '/'), name]), { recursive: true, force: false });
    }
    if (fs.readdirSync(mount).length !== 0) throw Error();
    verified = true;
    response.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({ attempt_id: attempt, empty: true }));
  } catch {
    response.writeHead(409).end();
  }
}).listen(3080, '0.0.0.0');`;
