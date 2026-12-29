# 启动、依赖与部署指南

## 一、运行依赖概览

| 组件 | 所需环境 | 说明 |
| --- | --- | --- |
| **Web API 与任务队列** | Python 3.11+（`requirements.txt`） | 纯 CPU 运行，负责网页托管、账号鉴权、对话调用与任务编排 |
| **前端构建** | Node.js 18+、npm | 依赖锁定在 `app/package-lock.json`，构建输出至 `app/dist/` |
| **对话与视觉导览 API** | 阿里云百炼（DashScope）API Key | 通过 `.env` 中 `DASHSCOPE_*` 配置，服务端调用 |
| **本地文生图 / 扩图（需 GPU）** | 独立 Python 环境 `.envs/flux` + `models/flux-cache` | `FLUX.2-klein-4B` 与 `FLUX.1-Fill-dev`（NF4 量化） |
| **本地 3D 重建（需 GPU）** | 独立 Python 环境 `.envs/sharp` + `models/sharp/sharp_2572gikvuh.pt` | Apple `ML-SHARP` |
| **客户端浏览器** | 支持 WebGL2 的现代浏览器 | 完整高斯场景建议开启硬件加速 |

---

## 二、本地完整启动（含 GPU 创作与重建）

```bash
# 1. 准备配置并填入 DASHSCOPE_API_KEY
cp .env.example .env

# 2. 创建管理员账号（首次运行）
python3 scripts/manage_accounts.py admin --role admin

# 3. 构建前端并启动双入口服务
./scripts/start.sh
```

默认监听两个端口：
- **用户端**：`http://127.0.0.1:8000/chat`（默认免登录访客隔离，见 [账号说明](ACCOUNTS.md)）
- **管理端**：`http://127.0.0.1:8001/admin`（固定仅监听 `127.0.0.1`，禁止对外网暴露）

> 同一数据目录必须只启动一个应用进程（不使用 uvicorn 多 worker），以确保后台任务队列、SQLite 与单卡 GPU 文件锁一致。

---

## 三、阿里云服务器部署方案

根据你的阿里云 ECS 规格（是否有 GPU、公网带宽大小），推荐以下两种部署方式：

### 方案 A：阿里云无 GPU 服务器（2C2G / 2C4G）—— 在线展示与对话体验站

无 GPU 服务器可以完整运行 **首页、拱门 3D 粒子展廊、已有 3D 课文场景自由浏览、成景助手多轮中文对话、AI 实时视觉导览**（仅不可在云端直接触发本地 FLUX 生图和 SHARP 3D 重建）。

1. **准备系统环境（Ubuntu / Debian 示例）**：
   ```bash
   sudo apt update && sudo apt install -y python3-venv python3-pip nginx git
   # 安装 Node.js 18+（例如通过 NodeSource 或 nvm）
   ```
2. **拉取代码并安装依赖**：
   ```bash
   git clone <your-repo-url> /opt/scene-weaver
   cd /opt/scene-weaver
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   npm --prefix app ci
   npm --prefix app run build
   ```
3. **配置 `.env`**：
   ```bash
   cp .env.example .env
   # 编辑 .env，填写 DASHSCOPE_API_KEY、DASHSCOPE_BASE_URL、DASHSCOPE_MODEL
   # 确认 DATA_DIR=./data/jobs、SCENE_USER_LOGIN_REQUIRED=0、COVER_DESIGN_ENABLED=0
   ```
4. **上传预重建的展示作品数据**：
   - 将本地已重建好的精品展示作品目录（`data/jobs/<job_id>/`）与 `data/auth/accounts.sqlite3`（或新建账号库后在管理端勾选上架）同步到服务器 `/opt/scene-weaver/data/`。
   - **带宽优化提示**：每个完整场景 `scene.ply` 约 63 MB，低带宽服务器（如 3–5 Mbps）建议：
     - 仅同步最核心的 4–8 个展示场景，且不上传未使用的冗余中间目录（如 `scene_ply/`、`particles.bin` 若无需兼容旧客户端可按需精简，或将静态大文件挂载到阿里云 OSS + CDN）；
     - 同步前在本地预生成 `scene-mobile.ply` 移动端副本，或为 Nginx 开启长缓存与 `sendfile on`。
5. **配置 systemd 守护进程**（`/etc/systemd/system/scene-weaver.service`）：
   ```ini
   [Unit]
   Description=Scene Weaver v1.0 Web Service
   After=network.target

   [Service]
   Type=simple
   User=www-data
   WorkingDirectory=/opt/scene-weaver
   Environment="SCENE_PYTHON=/opt/scene-weaver/.venv/bin/python"
   ExecStart=/opt/scene-weaver/.venv/bin/python scripts/start_server.py --host 127.0.0.1 --port 8000 --admin-port 8001
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=multi-user.target
   ```
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now scene-weaver
   ```
6. **配置 Nginx 反向代理（含 HTTPS 与大资产超时）**：
   ```nginx
   server {
       listen 80;
       server_name your-domain.example;

       client_max_body_size 20m;

       location / {
           proxy_pass http://127.0.0.1:8000;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_read_timeout 600s;
           proxy_send_timeout 600s;
       }
   }
   ```
   - 使用 Certbot 申请免费 HTTPS 证书：`sudo certbot --nginx -d your-domain.example`
   - **安全红线**：阿里云安全组仅放行 `80/443`（以及管理用 SSH），**严禁对外网开放 `8001` 管理端端口**；需要登录管理端时使用 SSH 端口转发：
     `ssh -L 8001:127.0.0.1:8001 user@your-server-ip`，然后本机访问 `http://127.0.0.1:8001/admin`。

### 方案 B：阿里云服务器作公网入口 + 本机 GPU 跑完整生图与 3D 重建（推荐演示方案）

如果你想让评委在公网通过固定域名/IP 体验**完整的实时文生图 + 扩图 + 3D 重建**，而阿里云服务器本身没有 GPU：

1. 在本地带 GPU 的机器上正常启动 `./scripts/start.sh`（监听本机 `127.0.0.1:8000`）。
2. 通过 **frp** 或 **SSH 反向隧道** 将本地 `127.0.0.1:8000` 映射到阿里云服务器的 `127.0.0.1:18000`（如 `autossh -M 0 -N -R 127.0.0.1:18000:127.0.0.1:8000 user@aliyun-ip`）。
3. 阿里云 Nginx 将公网 HTTPS 流量反代至 `http://127.0.0.1:18000`（同时放宽 `proxy_read_timeout 600s;`）。
4. 这样公网拥有稳定 HTTPS 体验链接，且所有 FLUX/SHARP 推理均零云端 GPU 费用地在本地 GPU 执行。

### 方案 C：阿里云 GPU 实例（如 GN6i / GN7i）—— 云端全栈独立运行

若使用带 NVIDIA GPU 的阿里云实例，除方案 A 步骤外，额外配置 `.envs/flux`、`.envs/sharp` 与模型权重路径（通过 `.env` 中 `FLUX_*`、`SHARP_*` 指定），即可在云端独立完成全部创作、扩图与三维重建流程。

---

## 四、关键环境变量说明

以 `.env.example` 为模板；进程显式导出的环境变量优先于 `.env`：

- `DASHSCOPE_BASE_URL`、`DASHSCOPE_MODEL`、`DASHSCOPE_API_KEY`：模型服务配置，每次请求动态读取，更新密钥无需重启后端。
- `DATA_DIR`：作品、版本与任务队列根目录，默认 `./data/jobs`。
- `SCENE_AUTH_DB`：账号与公开展示数据库，默认 `./data/auth/accounts.sqlite3`。
- `SCENE_USER_LOGIN_REQUIRED`：`0` 表示用户端免登录自动分配访客身份；`1` 表示要求先登录。
- `SCENE_GPU_LOCK`：跨进程 GPU 文件锁路径。
- `FLUX_PYTHON`、`FLUX_CACHE_DIR`、`SHARP_PYTHON`、`SHARP_CLI`、`SHARP_CHECKPOINT`：本地 GPU 推理环境与模型路径。
- `SCENE_CORS_ORIGINS`：开发期跨域白名单；同源生产部署无需额外配置。
