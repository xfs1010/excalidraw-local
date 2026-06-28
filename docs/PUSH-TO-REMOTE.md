# 推送到远端需要包含什么

本文说明把 `excalidraw-local` 推到你自己的远端仓库时，哪些内容必须提交，哪些内容不要提交，以及其他机器拉取后还需要准备什么。

## 结论

必须推送的是 `excalidraw-local/` 这个 fork 的完整源码变更；运行 Docker 还需要目标机器旁边有 `excalidraw-room/`，但 `excalidraw-room/` 没有被本次改造修改，可以在目标机器单独 clone 官方仓库。

推荐目录结构：

```text
workspace/
  excalidraw-local/   # 推送你的 fork，必须包含本次所有改动
  excalidraw-room/    # 目标机器单独 clone 官方 room 服务
```

## 必须提交到 `excalidraw-local` 远端的内容

从 `excalidraw-local/` 目录执行：

```bash
git status --short
```

下面几类内容必须进入 commit：

### 1. Docker 本地栈

- `Dockerfile`
- `docker-compose.local.yml`
- `.env.local.example`
- `package.json`

这些文件负责构建前端、启动 `app` / `local-store` / `room` 三个服务，并设置本地模式需要的 Vite 构建参数。

### 2. 本地存储后端

- `services/local-store/server.mjs`
- `services/local-store/package.json`
- `services/local-store/README.md`
- `services/local-store/server.node-test.mjs`

`services/local-store` 提供匿名本地存储能力：分享链接、协作房间快照、图片/文件 payload。

### 3. 前端本地模式和多画布改造

- `excalidraw-app/data/remoteStorage.ts`
- `excalidraw-app/data/localCanvasStorage.ts`
- `excalidraw-app/components/LocalCanvases.tsx`
- `excalidraw-app/App.tsx`
- `excalidraw-app/app_constants.ts`
- `excalidraw-app/components/AppSidebar.tsx`
- `excalidraw-app/components/AppSidebar.scss`
- `excalidraw-app/data/firebase.ts`
- `excalidraw-app/data/index.ts`
- `excalidraw-app/vite-env.d.ts`
- `packages/excalidraw/components/Sidebar/Sidebar.tsx`
- `packages/excalidraw/components/Sidebar/common.ts`

这些文件包含本地画布、中文按钮、自定义弹窗、本地保存、切换画布、图片保留、协作/分享后端路由等核心逻辑。

### 4. 回归测试和本地补丁说明

- `excalidraw-app/tests/LocalCanvases.test.tsx`
- `excalidraw-app/tests/local-canvas-active-source.node-test.mjs`
- `excalidraw-app/tests/local-stack-config.node-test.mjs`
- `excalidraw-app/tests/localCanvasStorage.test.ts`
- `packages/excalidraw/components/Sidebar/Sidebar.test.tsx`
- `docs/LOCAL-BACKEND.md`
- `docs/PATCH-STACK.md`
- `docs/VERIFICATION.md`
- `docs/UPSTREAM-SYNC.md`
- `docs/PUSH-TO-REMOTE.md`
- `docs/BUILD-FROM-SCRATCH.md`
- `README.md`

测试文件不是运行容器的必需项，但它们是后续升级、回归和交接的依据，应该一起推送。

## 不要推送的内容

不要提交这些运行时或本机私有内容：

- `node_modules/`
- `.env`
- `.env.local`
- `services/local-store/data/`
- Docker volume 数据
- 临时日志、构建缓存、浏览器缓存
- 任何真实密钥、token、OAuth secret、私有证书

当前本地栈是匿名本地栈，正常情况下不需要提交任何真实环境密钥。

## 推荐提交命令

```bash
cd excalidraw-local

git status --short
git add .

git commit -m "Support local self-hosted Excalidraw stack" \
  -m "Adds the anonymous local-store backend, browser local-canvas storage, Chinese local-canvas controls, custom dialogs, and the Docker Compose local stack.\n\nConfidence: medium\nScope-risk: moderate\nTested: focused local patch tests, focused UI tests, typecheck, Compose build/recreate before final Esc handler change\nNot-tested: full test:code was intentionally not rerun to completion after the final small Esc handler change"

git push -u origin local/self-hosted
```

如果还没有远端 fork：

```bash
git remote add origin <你的 excalidraw-local fork 地址>
git push -u origin local/self-hosted
```

如果当前 `origin` 不对：

```bash
git remote -v
git remote set-url origin <你的 excalidraw-local fork 地址>
git push -u origin local/self-hosted
```

## `excalidraw-room` 要不要推送

本次没有修改 `excalidraw-room/`，所以一般不需要把它推到你的 fork。

但是当前 `docker-compose.local.yml` 使用相邻目录构建 room：

```yaml
room:
  build:
    context: ../excalidraw-room
```

因此其他机器运行时必须满足二选一：

1. 在 `excalidraw-local/` 的同级目录 clone 官方 `excalidraw-room/`；推荐。
2. 自己把 compose 改成使用预构建 room 镜像；这会改变当前部署形态，需要另行记录。

推荐目标机器命令：

```bash
mkdir -p /opt/excalidraw-local-stack
cd /opt/excalidraw-local-stack

git clone -b local/self-hosted <你的 excalidraw-local fork 地址> excalidraw-local
git clone https://github.com/excalidraw/excalidraw-room.git excalidraw-room
```

## 根工作区文档要不要推送

根目录 `/mnt/d/Code/exceildraw` 不是运行容器的必需项。真正用于 Docker 构建和运行的是 `excalidraw-local/`，以及相邻的 `excalidraw-room/`。

如果你想保留完整研究记录，可以单独把根工作区文档也纳入一个仓库；但其他机器只想运行当前本地栈时，不需要根工作区。

## 推送前检查清单

- [ ] `git status --short` 中的新增文件都已经 `git add`。
- [ ] 没有提交 `.env`、数据目录、Docker volume、密钥。
- [ ] `docker-compose.local.yml` 中的 URL 符合目标运行方式：本机访问用 `localhost`，远程访问要改成服务器 IP/域名并重新 build。
- [ ] 目标机器会准备同级 `excalidraw-room/`。
- [ ] README 或 docs 中记录了最后一次没有完整重跑的验证缺口。
