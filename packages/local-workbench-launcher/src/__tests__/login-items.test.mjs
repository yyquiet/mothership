import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { existsSync } from "node:fs";
import test from "node:test";
import { instancePath } from "../instance/identity.mjs";
import { loginItem } from "../instance/login-items.mjs";

async function fixture(t, os) {
  const home = await mkdtemp(join(tmpdir(), "ms-login-"));
  t.after(() => rm(home, { force: true, recursive: true }));
  const config = join(home, "custom config");
  const directory = os === "linux" ? join(config, "systemd", "user") : join(home, "Library", "LaunchAgents");
  const platform = "https://example.test:9443", workbench = randomUUID();
  const root = join(home, '工作 & <data> $HOME %h "test" \\');
  const options = { root, platform, workbench, instanceId: randomUUID(), path: instancePath(root, platform, workbench),
    executable: join(home, 'node "24" %u $HOME'), program: join(home, 'cli %s "test" $HOME.mjs'), privateKey: "never-copy-this" };
  const calls = [];
  const system = { os, home, config, uid: process.getuid?.() ?? 0, state: "",
    async execute(file, args, params) {
      calls.push({ file, args, params });
      if (system.error) throw new Error("private diagnostic");
      if (os === "linux") {
        assert.equal(file, "systemctl");
        assert.equal(args[0], "--user");
        const unit = args.at(-1);
        if (args[1] === "list-unit-files") {
          // Some systemctl releases exit nonzero when no file matches a filter.
          const service = existsSync(join(directory, unit)) ? unit + " " + (system.state || "disabled") + " disabled\n" : "";
          const listing = (args.includes("basic.target") ? "basic.target static -\n" : "") + service;
          if (!listing) throw new Error("no matching units");
          return { stdout: listing };
        }
        if (system.denyWrite) throw new Error("write denied");
        if (args[1] === "enable") system.state = "enabled";
        else if (args[1] === "disable") system.state = "disabled";
        else assert.fail(args);
      } else if (os === "darwin") {
        assert.equal(file, "/bin/launchctl");
        if (args[0] === "print-disabled") {
          assert.equal(args[1], "gui/" + system.uid);
          return { stdout: "disabled services = {\n" + system.state + "\n}" };
        }
        assert.equal(args[0], "enable");
        system.state = "";
      } else {
        return { stdout: system.state };
      }
      return { stdout: "" };
    },
  };
  const item = loginItem(options, system);
  const file = async () => {
    const files = await readdir(directory);
    assert.equal(files.length, 1);
    return join(directory, files[0]);
  };
  return { options, system, calls, item, directory, file };
}

test("Linux only enables a user unit for the next login and preserves literal arguments", async t => {
  const { item, system, file, options, calls } = await fixture(t, "linux");
  assert.equal(await item.enabled(), false);
  await item.set(true);
  assert.equal(await item.enabled(), true);
  const unit = await readFile(await file(), "utf8");
  assert.match(unit, /Type=oneshot\nRemainAfterExit=yes/);
  assert.match(unit, /WantedBy=default.target/);
  assert.match(unit, /^ExecStart=:\/usr\/bin\/env /m);
  const argv = unit.match(/^ExecStart=(.*)$/m)[1].match(/"(?:[^"\\]|\\.)*"/g).map(arg => JSON.parse(arg.replaceAll("%%", "%")));
  assert.deepEqual(argv, [options.executable, options.program, "login", "--platform", options.platform,
    "--workbench", options.workbench, "--instance", options.instanceId, "--root", options.root]);
  assert.match(unit, /%%u/);
  assert.match(unit, /%%h/);
  if (process.platform !== "win32") {
    // Exercise the actual command with a harmless CLI in the temporary tree.
    await symlink(process.execPath, options.executable);
    await writeFile(options.program, "console.log(JSON.stringify(process.argv.slice(2)));");
    assert.deepEqual(JSON.parse(execFileSync("/usr/bin/env", argv, { encoding: "utf8" })), argv.slice(2));
  }
  assert.doesNotMatch(unit, /never-copy-this|Restart=/);
  system.state = "disabled";
  assert.equal(await item.enabled(), false);
  await item.set(true);
  await item.set(false);
  assert.equal(system.state, "disabled");
  assert.equal(await item.enabled(), false);
  assert.ok(calls.every(({ args }) => !args.includes("--now")));
});

test("LaunchAgent uses an argument array and respects the GUI domain override", async t => {
  const { item, system, file, calls } = await fixture(t, "darwin");
  assert.equal(await item.enabled(), false);
  await item.set(true);
  assert.equal(await item.enabled(), true);
  const plist = await readFile(await file(), "utf8");
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
  assert.match(plist, /<key>ProgramArguments<\/key>\s*<array>/);
  assert.match(plist, /工作 &amp; &lt;data&gt;/);
  assert.doesNotMatch(plist, /never-copy-this|KeepAlive/);
  const label = plist.match(/<key>Label<\/key>\s*<string>([^<]+)/)[1];
  for (const value of ["disabled", "true"]) {
    system.state = '    "' + label + '" => ' + value;
    assert.equal(await item.enabled(), false);
  }
  await item.set(true);
  assert.deepEqual(calls.at(-1).args, ["enable", "gui/" + system.uid + "/" + label]);
  await item.set(false);
  assert.equal(await item.enabled(), false);
});

for (const os of ["linux", "darwin"]) {
  test(os + " refreshes an existing login item without losing the instance fence", async t => {
    const { item, file, system, options } = await fixture(t, os);
    await item.set(true);
    const next = { ...options, instanceId: randomUUID(), program: "/opt/new cli.mjs", executable: "/opt/new node" };
    await loginItem(next, system).set(true);
    const contents = await readFile(await file(), "utf8");
    for (const arg of [next.program, next.executable, next.instanceId]) assert.ok(contents.includes(arg));
    assert.ok(!contents.includes(options.instanceId));
  });

  test(os + " refuses a conflicting file and a symlink even to an owned file", async t => {
    const { item, file } = await fixture(t, os);
    await item.set(true);
    const path = await file();
    const original = await readFile(path);
    await writeFile(path, "unrelated");
    await assert.rejects(item.enabled());
    await assert.rejects(item.set(true));
    await assert.rejects(item.set(false));
    assert.equal(await readFile(path, "utf8"), "unrelated");
    await writeFile(path + ".other", original);
    await rm(path);
    if (process.platform === "win32") return; // Windows developer mode is optional.
    await symlink(path + ".other", path);
    await assert.rejects(item.set(true));
    await assert.rejects(item.set(false));
  });

  test(os + " does not overwrite an item when external state is ambiguous", async t => {
    const { item, system, file } = await fixture(t, os);
    await item.set(true);
    const path = await file();
    system.state = os === "linux" ? "masked" : '"' + basename(path, ".plist") + '" => ???';
    await assert.rejects(item.enabled());
    await assert.rejects(item.set(false));
    assert.ok(await readFile(path));
  });
}

test("Windows task is restricted to this account, battery-safe and runs the launcher hidden", async t => {
  const { options, system, calls } = await fixture(t, "win32");
  const root = "C:\\用户 $HOME ' & %PATH%\\";
  const item = loginItem({ ...options, root, program: root + "cli.mjs", executable: "C:\\Program Files\\node.exe" }, system);
  system.state = "disabled";
  assert.equal(await item.enabled(), false);
  await item.set(true);
  const { file, args, params } = calls.at(-1);
  assert.equal(file, "powershell.exe");
  assert.equal(params.windowsHide, true);
  const script = args.at(-1);
  assert.match(script, /WindowsIdentity.*GetCurrent/);
  assert.match(script, /Principal.UserId/);
  assert.match(script, /Triggers.Create\(9\)/);
  assert.match(script, /trigger.UserId = \$sid/);
  assert.match(script, /DisallowStartIfOnBatteries = \$false/);
  assert.match(script, /StopIfGoingOnBatteries = \$false/);
  assert.match(script, /-WindowStyle Hidden/);
  assert.doesNotMatch(script, /Start-ScheduledTask|\.Run\(|never-copy-this/);
  const command = Buffer.from(params.env.MS_LOGIN_COMMAND, "base64").toString("utf16le");
  assert.match(command, /CreateNoWindow = \$true/);
  const data = JSON.parse(Buffer.from(command.match(/FromBase64String\('([^']+)'\)/)[1], "base64").toString());
  assert.equal(data.executable, "C:\\Program Files\\node.exe");
  assert.ok(data.args.includes(root + "cli.mjs"));
  assert.ok(data.args.includes(options.instanceId));
  assert.ok(!data.args.includes(options.privateKey));
  system.state = "enabled";
  assert.equal(await item.enabled(), true);
  await item.set(false);
});

for (const os of ["linux", "darwin", "win32"]) {
  test(os + " never treats a denied query as disabled or exposes raw errors", async t => {
    const { item, system } = await fixture(t, os);
    system.error = true;
    await assert.rejects(item.enabled(), error => !error.message.includes("private diagnostic"));
    await assert.rejects(item.set(true), error => !error.message.includes("private diagnostic"));
  });
}

test("Linux can retry a rejected enable without assuming a written unit is enabled", async t => {
  const { item, system } = await fixture(t, "linux");
  system.denyWrite = true;
  await assert.rejects(item.set(true));
  assert.equal(await item.enabled(), false);
  system.denyWrite = false;
  await item.set(true);
  assert.equal(await item.enabled(), true);
});

for (const os of ["linux", "darwin"]) {
  test(os + " keeps independent platform registrations for the same workbench UUID", async t => {
    const { options, item, system, directory } = await fixture(t, os);
    const platform = "https://other.test";
    const other = loginItem({ ...options, platform, path: instancePath(options.root, platform, options.workbench) }, system);
    await item.set(true);
    await other.set(true);
    assert.equal((await readdir(directory)).length, 2);
    await other.set(false);
    const [file] = await readdir(directory);
    assert.ok((await readFile(join(directory, file), "utf8")).includes(options.platform));
  });
}

test("Linux rejects a Node path that env would interpret as an assignment", async t => {
  const { options, system, directory } = await fixture(t, "linux");
  const item = loginItem({ ...options, executable: "/opt/node=24/bin/node" }, system);
  await assert.rejects(item.set(true));
  assert.equal(existsSync(directory), false);
});
