# 新增 DSH 版本流程

本手册面向维护 Mothership 工作台的开发者。以 `0.2.2-rc.5` 演练。正式支持版本由 [versions 目录](../../packages/dsh-integration/versions/)中的完整版本目录决定，[default](../../packages/dsh-integration/versions/default) 只指定新装默认值。每套部署只使用一个版本。这里没有存量迁移、跨版本回退或自动淘汰策略。

## 1. 确认候选和工作目录

在独立分支和干净工作树内操作。使用经核实的 npm 精确发行版，记录来源、发布时间、完整性值、上游 Node 要求、pnpm、原生适配器及已知不兼容项。核对 npm 安装截点 `before` 覆盖所需包。保留可信旧版本作行为对照。候选未验收前不合入交付分支，不改已有部署的记录。

下列命令从仓库根目录执行。基线使用 Docker、Compose、Bun、Node 24.24.0、npm、tar、zip、浏览器工具 agent-browser 和独立 PostgreSQL 测试库。首次安装依赖需网络。确认 Docker 可用，Git 工作树保留符号链接。不同目标分别使用空输出目录和不同镜像标签。

```sh
set -eu
export DSH_VERSION=0.2.2-rc.5
I=packages/dsh-integration
L=packages/local-workbench-launcher
V="$I/versions/$DSH_VERSION"
mkdir -p data/check
OUT=$(mktemp -d "$PWD/data/check/replay.XXXXXX")
TAG="ms-dsh-check-$DSH_VERSION"
bun install --frozen-lockfile
(cd packages/opensandbox-cluster && bun install --frozen-lockfile)
npm ci --prefix "$L" --ignore-scripts --no-audit --no-fund
```

本地源码的 `package.json` 和锁链接对应默认版。以下步骤用目标自己的锁在独立目录安装原生树，不覆盖默认版模块。对照基线时直接使用已有锁及配置，跳过第 2 步的生成动作。

## 2. 新增完整目标

以 [当前配置](../../packages/dsh-integration/versions/0.2.2-rc.5/config.json) 为例，手工创建 `versions/<准确版本>/config.json`。目录名就是 DSH 版本。保留配置的每个字段，不能省略后从其他目标补齐。

```json
{
  "entry": "managed-directory.mjs",
  "node": "24.23.0",
  "localNode": "24.24.0",
  "pnpm": "11.28.5",
  "before": "2026-12-04T08:58:06Z"
}
```

`node` 必须与两份 Dockerfile 的原生阶段一致，`localNode` 同时用于本地和独立模板。变更 Node 时应单独核对基础镜像、[本地 Node 资产与摘要](../../packages/local-workbench-launcher/src/install/node-assets.mjs)、原生依赖及发行说明，现有脚本会拒绝不一致的工具链。不要只改版本字符串。

**首次生成锁。** 只对新候选执行。分别从启动器和模板的包元数据生成临时根包，保留各自的其他依赖。使用批准的 npm 源，核查锁文件的来源、完整性、平台差异和依赖变化。若 npm 快照截点有要求，在临时安装时设置同一 `npm_config_before`，确保所需依赖已发布。评审后把生成结果保存为 `launcher-lock.json` 和 `standalone-lock.json`。

```sh
for kind in launcher standalone; do
  test ! -e "$V/$kind-lock.json"
  dest="$OUT/$kind-lock"
  mkdir "$dest"
  source="$L/package.json"
  if [ "$kind" = standalone ]; then source="$I/image/standalone/package.json"; fi
  node --input-type=module - "$source" "$V/config.json" "$dest" <<'NODE'
import { readFileSync, writeFileSync } from "node:fs"
const [source, config, dest] = process.argv.slice(2)
const pkg = JSON.parse(readFileSync(source))
const { pnpm } = JSON.parse(readFileSync(config))
pkg.dependencies = { ...pkg.dependencies, "@deepseek-ai/dsh": process.env.DSH_VERSION, pnpm }
writeFileSync(dest + "/package.json", JSON.stringify(pkg, null, 2))
NODE
  npm install --prefix "$dest" --package-lock-only --ignore-scripts --no-audit --no-fund
  cp "$dest/package-lock.json" "$V/$kind-lock.json"
done
```

## 3. 生成并复核原生能力

`catalog` 先安装真实 DSH，启动最小 Web，提取原生模块、Peer 依赖、Profile 行和客户端图，加入启动时由受管外观场景提供的模块。它不读取旧清单决定 DSH 版本。随后在最终探针镜像用真实客户端再次提取并比对。清单是检查投稿、安装和导出的环境依据，无需为每个企业插件维护兼容表。

```sh
docker build --build-arg DSH_VERSION --target catalog -f "$I/image/Dockerfile" -t "$TAG:catalog" .
docker run --rm --network none --entrypoint cat "$TAG:catalog" /tmp/catalog.json > "$OUT/catalog.json"
bun run dsh:catalog
cmp "$I/dist/plugin-image-catalog.json" "$OUT/catalog.json"
```

两条构建路径在同一目标架构上应得到相同结果。分别验证 Linux AMD64 和 ARM64，保留各自的输出用于验收，清单不提交到版本目录。升级时与同架构旧镜像的输出核对入口变化，检查安装树、原生加载顺序和提供方。控制层和底座同时发生的依赖漂移不会触发两者间的差异检查。

## 4. 选择实现与注入方式

[build.mjs](../../packages/dsh-integration/build.mjs) 从 `image/build/` 直接加载 `entry`。没有母版和补丁继承链。

| 差异 | 处理 |
| --- | --- |
| 行为一致 | 直接使用 [managed-directory.mjs](../../packages/dsh-integration/image/build/managed-directory.mjs)，不复制代码 |
| 部分变化 | 为差异补失败用例，在所属 Host、Client 或构建模块替换原生调用。通过独立入口组合仍可共用的模块 |
| 接近全部重写 | 在 `image/build/` 增加独立入口，导出 `buildManagedDirectory(output, installedModules)` 及 `buildManagedClients(output)`。可以完全重写这两个函数。保留已有业务契约，核对底座启动、探针和本地 CLI 是否也需改造。入口不能引用另一目标目录 |

[注入定义](../../packages/dsh-integration/image/injection.json) 的数组顺序用于云端。`when` 区分外观和资源，`config` 决定只注入控制台来源、临时目录或不附加配置。`client` 参与插件保留名和产物检查，`marker` 表示就绪条件。`localOrder` 保留本地独立顺序，本地目录选择器排在受管扩展前，部分旧包按实际文件装配。`standalone` 只许可纯外观。不要把资源凭据写入补丁。新增扩展要同步验证 ID、文件、禁用项、就绪条件、权限拒绝、双语、卸载和连接换代。

逐项复核[基线的 L3、L4 依赖](dsh-0.2.2-rc.5-validation.md)。例如原生入口移动时用 `bin.dsh` 定位，若不再导出 `runCli` 则需另行改造本地进程入口。模型内部路径改变时应对照真实模型能力及重试行为。新版本若更改连接或 UI 插槽，须复验重连、原会话状态、菜单和浮层。只有等价替代通过、旧路径无引用且旧制品行为兼容后才能删除旧适配。

## 5. 构建云端和控制层

在没有其他版本部署配置的工作树中执行。`scripts/stack` 会检查现有部署记录。遇到冲突应更换隔离工作树，保留已有记录。

```sh
for stage in cloud-base probes; do
  docker build --build-arg DSH_VERSION --target "$stage" -t "$TAG:$stage" -f "$I/image/Dockerfile" .
done
docker build --build-arg DSH_VERSION --target server -t "$TAG:server" .
scripts/verify-dsh-image "$TAG:cloud-base" "$TAG:server"
scripts/stack build-dsh-release "$OUT/cloud"
docker run --pull=never --rm --network none --read-only --cap-drop ALL --entrypoint bun \
  -v "$PWD/$I:/review:ro" -e DSH_VERSION "$TAG:server" /review/image/build/verify-server.mjs
docker run --rm --network none --entrypoint cat "$TAG:server" \
  /app/releases/cloud-dsh/current/release.json > "$OUT/server-release.json"
cmp "$OUT/server-release.json" "$OUT/cloud/release.json"
```

服务镜像 `/opt/dsh-target.json` 绑定版本、配置、两份依赖锁、能力清单及注入定义。复核命令同时验证运行包的长度、摘要、独立模板版本及锁。若有差异，先检查版本参数、构建上下文和缓存，重新构建并复核。记录镜像 ID、目标摘要和 `release.json`。不要在不同目标间共用可变部署标签。

## 6. 本地签名发行和独立导出

先从候选控制层镜像导出完整清单及构建记录，再用所选版本的锁构建受管目录。即使打包机架构不同，本地运行包的检查器也应按该控制层清单判定原生入口。验证同版本不同架构的清单和构建记录混用时构建失败。

```sh
scripts/export-dsh-catalog "$TAG:server" "$OUT/server"
export DSH_BUILD_CATALOG="$OUT/server/plugin-image-catalog.json"
mkdir "$OUT/native"
cp "$V/launcher-lock.json" "$OUT/native/package-lock.json"
node --input-type=module - "$OUT/native" <<'NODE'
import { readFileSync, writeFileSync } from "node:fs"
const dir = process.argv[2]
const pkg = JSON.parse(readFileSync(dir + "/package-lock.json")).packages[""]
writeFileSync(dir + "/package.json", JSON.stringify({ ...pkg, private: true }))
NODE
npm ci --prefix "$OUT/native" --ignore-scripts --no-fund --no-audit
node "$I/image/build/local.mjs" "$OUT/managed" "$OUT/native/node_modules"
```

下例只用一次性测试密钥。正式发行按[本地启动器说明](../../packages/local-workbench-launcher/README.md)管理密钥、单调递增的序号及不可变发行编号。真实密钥不得进入工作树、日志或发行包。

```sh
(
  export MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE=$(mktemp)
  trap 'unlink "$MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE"' EXIT
  export MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE=1
  node -e 'require("fs").writeFileSync(process.env.MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE, require("crypto").generateKeyPairSync("ed25519").privateKey.export({type:"pkcs8",format:"pem"}))'
  node "$L/src/install/build-release.mjs" "$OUT/local" review-1 "$OUT/managed"
  cp "$OUT/managed/injection.json" "$OUT/good.json"
  echo '{}' > "$OUT/managed/injection.json"
  if node "$L/src/install/build-release.mjs" "$OUT/bad" review-bad "$OUT/managed"; then exit 1; fi
  cp "$OUT/good.json" "$OUT/managed/injection.json"
  node "$L/src/install/build-release.mjs" "$OUT/repaired" review-1 "$OUT/managed"
  cmp "$OUT/repaired/releases/review-1/runtime.json.gz" "$OUT/local/releases/review-1/runtime.json.gz"
)
mkdir "$OUT/device"
tar -xzf "$OUT/local/releases/review-1/launcher.tar.gz" -C "$OUT/device"
cp "$OUT/local/releases/review-1/package-lock.json" "$OUT/device/"
npm ci --prefix "$OUT/device" --ignore-scripts --no-fund --no-audit
node "$L/src/__tests__/runtime-native.mjs" "$OUT/device"
shasum -a 256 "$OUT/cloud/managed.tar.gz" "$OUT/managed/app-export/standalone.json" "$OUT/local/releases/review-1/runtime.json.gz" "$OUT/catalog.json"
```

错误描述应触发 `LAUNCHER_RELEASE_MANAGED_TREE_INVALID`。恢复后两份运行包应逐字节相同。探针校验签名、文件、真实 Web 与就绪标记、目录选择器和父进程断开后的端口释放。再按[合同助手 Linux 探针](../../packages/dsh-integration/README.md#合同助手-linux-探针)从实际导出包验证原生脚本和 Compose 启动。检查导出模板、纯外观、插件顺序、本地工具和资源隔离。

## 7. 回归与发布

按[开发测试说明](development.md)准备有建库权限的独立 PostgreSQL 测试库，先迁移，再运行全量测试。不要使用业务数据库。逐项记录[验收矩阵](dsh-0.2.2-rc.5-validation.md)中的正反例、未验项和差异。浏览器使用合成账号、独立端口和专用截图目录。

```sh
bun run lint
bun run typecheck
bun run test --timeout=30000
sh "$I/__tests__/verify-runtime.sh" "$TAG:probes"
CLOUD_DSH_TEST_IMAGE="$TAG:probes" bun "$I/__tests__/runtime-workbench-recovery.mjs" "$OUT/managed" "$OUT/recovery"
bun "$I/__tests__/runtime-plugin-recovery.mjs" "$OUT/plugin-recovery"
```

真实恢复测试包括 180 秒截止时间。页面夹具及交互检查步骤见[验收记录](dsh-0.2.2-rc.5-validation.md)。初次适配须同步更新版本限定的测试样本，尤其核对 `runtime-plugin-manager.mjs` 和 `cloud-release-build.test.mjs` 中的基线断言。对每个保留目标分别运行。模拟目录测试只验证选版算法。真实制品和交互未通过时不要发布候选。

1. 在候选分支删除任一无关目标目录并重新构建保留版。检查无跨目录依赖。缺少入口、错误清单、错误镜像和旧设备错版均应拒绝，不能退回默认版。
2. 将已验收的完整目标目录、实现、测试和记录一起纳入发布。现有部署保留原版本。新装显式选版及核对方式见[生产部署](../operations/deployment.md#dsh-version)。
3. 单独决定是否调整默认值。改 `versions/default` 时同步更新 `packages/local-workbench-launcher/package-lock.json` 的符号链接，以及启动器开发用 `package.json` 的依赖。重新运行 `bun run dsh:catalog` 刷新开发清单。重跑默认构建和旧版显式构建。
4. 撤下版本前列出仍使用该版本的部署。删除目标目录、专属适配和测试任务，保留共用实现。若撤下默认版，先完成上一步。旧部署可继续使用原 Mothership 发布，升级到已撤下该目标的新发布会被拒绝。
