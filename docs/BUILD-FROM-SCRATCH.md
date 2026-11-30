# 其他服务器从零开始构建

本文说明如何在一台新服务器上从零拉取源码、构建并运行当前 `excalidraw-local` Docker 栈。

## 适用场景

适用于把当前本地 fork 部署到另一台 Docker 服务器，例如：

- 一台新的 Linux 服务器
- 一台局域网内的 NAS / mini PC
- 一台云服务器的临时测试环境

当前栈是匿名本地栈，没有登录、用户、权限和多租户隔离。不要在未加反向代理、HTTPS、访问控制和备份策略前直接暴露到公网。

## 服务组成

当前 Compose 栈包含三个服务：

| 服务          | 默认地址                | 说明                               |
| ------------- | ----------------------- | ---------------------------------- |
| `app`         | `http://localhost:3000` | 构建后的 Excalidraw 前端。         |
| `local-store` | `http://localhost:8081` | 本地分享、房间快照和文件存储后端。 |
| `room`        | `http://localhost:3002` | 官方 Socket.IO 协作房间服务。      |

数据保存在 Docker 命名卷 `local-store-data` 中。删除该卷会删除分享、房间快照和文件 payload。

## 前置条件

服务器需要准备：

- Git
- Docker Engine
- Docker Compose v2 插件，即 `docker compose` 命令
- 能访问你的 `excalidraw-local` fork
- 能访问官方 `excalidraw-room` 仓库，或你自己的镜像/备份仓库

检查命令：

```bash
git --version
docker --version
docker compose version
```

如果服务器在国内网络，Dockerfile 已经默认使用 `https://registry.npmmirror.com` 作为 npm/yarn 安装 registry。Docker 镜像源、GitHub 访问和基础镜像拉取仍取决于服务器网络环境。

## 目录结构

推荐在服务器上使用下面结构：

```text
/opt/excalidraw-local-stack/
  excalidraw-local/
  excalidraw-room/
```

创建目录并拉取源码：

```bash
sudo mkdir -p /opt/excalidraw-local-stack
sudo chown "$USER":"$USER" /opt/excalidraw-local-stack
cd /opt/excalidraw-local-stack

git clone -b local/self-hosted <你的 excalidraw-local fork 地址> excalidraw-local
git clone https://github.com/excalidraw/excalidraw-room.git excalidraw-room
```

如果你不使用官方 GitHub 地址，可以把第二条换成自己的 `excalidraw-room` 镜像仓库。

## 方式一：只在服务器本机访问

如果浏览器就在服务器本机，或者通过 SSH 隧道访问，可以直接使用默认 `localhost` 配置：

```bash
cd /opt/excalidraw-local-stack/excalidraw-local

timeout --kill-after=30s 900s docker compose -f docker-compose.local.yml build
timeout --kill-after=30s 300s docker compose -f docker-compose.local.yml up -d

docker compose -f docker-compose.local.yml ps
```

打开：

```text
http://localhost:3000
```

## 方式二：从其他电脑浏览器访问服务器

如果浏览器在另一台电脑上，不能继续使用默认的 `localhost` 构建参数。因为前端静态文件是在 build 时写入后端地址的，浏览器里的 `localhost` 会指向浏览器所在机器，而不是服务器。

假设服务器地址是：

```text
http://192.168.1.50
```

在服务器的 `excalidraw-local/` 目录创建一个覆盖文件，例如 `docker-compose.server.override.yml`：

```yaml
services:
  app:
    build:
      args:
        VITE_APP_LOCAL_STORAGE_BACKEND_URL: http://192.168.1.50:8081
        VITE_APP_WS_SERVER_URL: http://192.168.1.50:3002
    ports:
      - "3000:80"

  local-store:
    environment:
      LOCAL_STORE_ALLOWED_ORIGINS: http://192.168.1.50:3000
    ports:
      - "8081:8081"

  room:
    environment:
      CORS_ORIGIN: http://192.168.1.50:3000
    ports:
      - "3002:80"
```

然后用两个 compose 文件一起构建和启动：

```bash
cd /opt/excalidraw-local-stack/excalidraw-local

timeout --kill-after=30s 900s docker compose \
  -f docker-compose.local.yml \
  -f docker-compose.server.override.yml \
  build

timeout --kill-after=30s 300s docker compose \
  -f docker-compose.local.yml \
  -f docker-compose.server.override.yml \
  up -d

docker compose \
  -f docker-compose.local.yml \
  -f docker-compose.server.override.yml \
  ps
```

从其他电脑打开：

```text
http://192.168.1.50:3000
```

如果使用域名，把 `192.168.1.50` 全部替换为域名。生产或公网环境应使用 HTTPS，并在反向代理中正确代理 `/socket.io/` WebSocket。

## 健康检查

本机检查：

```bash
curl -fsSI http://localhost:3000/
curl -fsS http://localhost:8081/healthz
curl -fsSI http://localhost:3002/
```

远程访问模式下，把 `localhost` 替换成服务器 IP 或域名：

```bash
curl -fsSI http://192.168.1.50:3000/
curl -fsS http://192.168.1.50:8081/healthz
curl -fsSI http://192.168.1.50:3002/
```

容器日志：

```bash
docker compose -f docker-compose.local.yml logs --tail=100 app local-store room
```

如果用了 override 文件，日志命令也带上两个 `-f`：

```bash
docker compose \
  -f docker-compose.local.yml \
  -f docker-compose.server.override.yml \
  logs --tail=100 app local-store room
```

## 浏览器冒烟检查

打开前端后检查：

1. 本地画布按钮显示中文：`新建`、`保存`、`另存为`。
2. 点击 `新建` 后出现自定义弹窗，不是浏览器 prompt。
3. 点击弹窗遮罩会取消操作，原画布保持完整。
4. 创建两个画布，分别绘制内容；切换时内容和图片不丢失。
5. 点击画布不会改变列表排序。
6. 删除最后一个画布后，不会自动生成 `Untitled`。
7. 创建分享链接后可以重新打开。
8. 两个浏览器标签进入同一个协作房间，可以互相看到更新。

如果仍显示旧英文按钮，先用临时浏览器配置打开同一地址，确认服务器提供的是新版。原浏览器里可在开发者工具的「应用」中注销该站点的 Service Worker，删除「缓存存储」中的应用缓存，再刷新。保留 IndexedDB 和本地存储，里面有本地画布及其恢复信息。

## 停止、重启和删除数据

停止容器但保留数据：

```bash
docker compose -f docker-compose.local.yml down
```

重新启动：

```bash
docker compose -f docker-compose.local.yml up -d
```

删除数据卷，只有确认要清空本地存储时才执行：

```bash
docker compose -f docker-compose.local.yml down -v
```

## 备份本地存储数据

`local-store` 的持久数据在 Docker volume `local-store-data` 中。可以用临时容器打包备份：

```bash
docker run --rm \
  -v excalidraw-local_local-store-data:/data:ro \
  -v "$PWD":/backup \
  alpine \
  tar czf /backup/local-store-data-backup.tgz -C /data .
```

如果 compose 项目名不同，volume 名称可能不是 `excalidraw-local_local-store-data`。先用下面命令确认：

```bash
docker volume ls | grep local-store-data
```

## 更新版本

拉取新代码后重新构建：

```bash
cd /opt/excalidraw-local-stack/excalidraw-local

git pull --ff-only

docker compose -f docker-compose.local.yml build
docker compose -f docker-compose.local.yml up -d --force-recreate
```

如果用了服务器 override 文件，更新时也要带上：

```bash
docker compose -f docker-compose.local.yml -f docker-compose.server.override.yml build
docker compose -f docker-compose.local.yml -f docker-compose.server.override.yml up -d --force-recreate
```

## 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 其他电脑打不开 `3000` | 默认 compose 只绑定 `127.0.0.1` | 使用 server override，把端口改为 `3000:80` 等，并检查防火墙。 |
| 页面打开但分享/协作失败 | 前端 build 时仍写入 `localhost` | 把 Vite 构建参数改成服务器 IP/域名后重新 build。 |
| local-store CORS 报错 | `LOCAL_STORE_ALLOWED_ORIGINS` 不包含前端地址 | 在 override 里设置正确 origin。 |
| 协作 WebSocket 失败 | `CORS_ORIGIN` 或反向代理 WebSocket 配置错误 | 设置 room 的 `CORS_ORIGIN`，代理 `/socket.io/` 并开启 upgrade。 |
| 按钮仍是英文 | 浏览器可能仍在使用旧应用缓存 | 按[浏览器冒烟检查](#浏览器冒烟检查)核对版本并刷新缓存。 |
| 数据重启后丢失 | 执行过 `down -v` 或 volume 名不一致 | 不要用 `down -v`；检查并备份 `local-store-data` volume。 |
