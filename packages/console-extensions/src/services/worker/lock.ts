import { dlopen } from "bun:ffi";
import { closeSync, constants, openSync } from "node:fs";

// 同一控制层进程域内，每个安装只允许一个 Worker 持有内核锁。不能靠 IPC 断连通知：
// 扩展的同步死循环会阻塞 JS 事件循环。也不按持久化 PID 杀进程，避免 PID 重用误伤。
function libc() {
  return dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    flock: { args: ["int", "int"], returns: "int" },
  });
}
let library: ReturnType<typeof libc> | undefined;
const exclusiveNonBlocking = 2 | 4; // LOCK_EX | LOCK_NB，Linux 与 macOS 相同。

/** Worker 在导入外部代码之前取得锁，由内核在进程退出时释放。每次必须打开同一 inode。 */
export function lockWorker(id: string) {
  library ??= libc();
  const key = new Bun.CryptoHasher("sha256").update(id).digest("hex");
  const fd = openSync(`/tmp/mothership-worker-${key}.lock`, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  if (library.symbols.flock(fd, exclusiveNonBlocking) !== 0) {
    closeSync(fd);
    throw Error("Worker lock unavailable");
  }
  return fd;
}

/** 无法取得锁（包括权限、文件系统故障）时不确认清理成功。 */
export function workerReleased(id: string) {
  try {
    closeSync(lockWorker(id));
    return true;
  } catch { return false; }
}
