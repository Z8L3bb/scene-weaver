# 用户端、管理端与账号权限

## 启动与双入口隔离

通过 `./scripts/start.sh`（内部调用 `scripts/start_server.py`）在单个进程中同时提供两个隔离入口：

| 入口 | 默认监听地址 | 用途 |
| --- | --- | --- |
| 用户端 | `http://127.0.0.1:8000/chat` | 默认免登录访客创作，浏览公开展示作品，管理当前浏览器的个人作品 |
| 管理端 | `http://127.0.0.1:8001/admin` | 仅限本机回环访问；管理员登录，管理全部作品、公共展示上架/排序、用户与任务 |

- 管理端固定绑定 `127.0.0.1`，不应直接暴露到公网。
- 用户端屏蔽所有管理接口（返回 404），且用户端与管理端使用独立的 Cookie（`scene_user_session` / `scene_admin_session`），无法跨端混用。
- 两个端口共享同一套 FastAPI 实例、任务队列与 GPU 锁，避免重复启动工作线程。

## 访客模式与作品隔离

- 默认配置 `SCENE_USER_LOGIN_REQUIRED=0`（同时保持 `SCENE_AUTH_REQUIRED=1`）：访客首次打开 `/chat` 时自动签发隔离的访客会话（有效期 1 年，HttpOnly + SameSite=Lax，HTTPS 下自动加 Secure）。
- 不同浏览器的访客作品完全隔离；公共展示作品只读，修改前可通过「复制后创作」克隆为当前访客自己的副本。
- 若希望所有用户必须先登录才能进入 `/chat`，可将 `.env` 中 `SCENE_USER_LOGIN_REQUIRED` 设为 `1`。

## 账号数据库与初始化

账号、会话、作品归属与公开展示配置保存在 SQLite 数据库 `data/auth/accounts.sqlite3`（可通过 `SCENE_AUTH_DB` 指定），密码采用随机盐 + PBKDF2-SHA256（600,000 次迭代）哈希保存。

首次部署时通过命令行交互式创建账号（密码需 12–128 位）：

```bash
python3 scripts/manage_accounts.py admin --role admin
python3 scripts/manage_accounts.py reviewer
```

## 自动化 Bearer 凭证

如需通过脚本或自动化客户端调用用户端 REST API，可为普通用户签发独立的 Bearer 凭证（有效期 1–90 天，默认 30 天，不开放管理权限）：

```bash
# 签发凭证（输出文件权限受限）
python3 scripts/manage_automation.py issue reviewer --output .runtime/automation-credential.json

# 使用凭证调用接口
python3 scripts/automation_api.py /jobs
python3 scripts/automation_api.py /projects --method POST

# 撤销凭证
python3 scripts/manage_automation.py revoke <CREDENTIAL_ID>
```
