# 一语成景 · Scene Weaver v1.0

以中文多轮对话驱动的二维场景创作与单图三维高斯（3DGS）实时浏览系统，展示主题为「走进课文世界」。

用户无需手写复杂英文提示词，只需输入一段中文构思或课文意象，与「成景助手」逐步细化画面，经独立内容审核与英文提示词编译后生成高画质场景图，支持左右扩图，确认后一键重建为可在浏览器中自由环绕、漫游与 AI 实时导览的三维高斯空间。

![Scene Weaver 1.0 真实网页截图总览](docs/images/overview.jpg)

---

## 核心特性

- **中文多轮创作与独立审核**：每轮提出 1 个关键构图/光影问题与 3 个具体方向，支持随时补充想法或直接生成；候选方案与编译英文提示词均经过独立上下文审核。
- **本地文生图与扩散过程可视化**：基于 `FLUX.2-klein-4B` 生成场景图（快速/标准/细致对应 2/4/8 步），支持画幅与随机/固定种子控制，并实时展示扩散去噪预览帧。
- **保持相机一致性的左右扩图**：基于 `FLUX.1-Fill-dev`（NF4 量化）实现每侧 5%–30% 左右扩图，保留中央保护区与原图 `fx/fy` 焦距契约。
- **单图 3D 高斯重建与浏览器实时渲染**：基于 Apple `ML-SHARP` 从单张确认源图重建 118 万点三维高斯（`scene.ply`），前端采用 `Three.js` + `@sparkjsdev/spark` 实时渲染，提供拱门 3D 粒子展廊、2D→3D 粒子展开入场演出及移动端轻量流畅副本。
- **AI 视觉入场分析与实时导览**：利用多模态视觉语言模型分析源图与实际 3D 渲染帧，规划入场视角与第一人称自动观察路线，随时支持手动接管。
- **完整作品与双入口权限体系**：支持项目库搜索、版本历史、草稿恢复、回收站、持久化后台队列、跨进程 GPU 文件锁，以及访客隔离的用户端（`8000`）与仅监听本机的管理端（`8001`）。

---

## 系统架构与主链路

```mermaid
flowchart LR
    A[中文构思 / 课文片段] --> B[成景助手多轮讨论]
    B --> C[英文编译 & 独立审核]
    C --> D[FLUX.2 Klein 4B 生图]
    D --> E{检查与确认}
    E -->|继续调整| B
    E -->|左右扩图| F[FLUX.1 Fill 扩图]
    F --> E
    E -->|确认源图| G[ML-SHARP 单图 3DGS 重建]
    G --> H[资产校验 & 移动端副本]
    H --> I[Three.js + Spark 网页 3D 浏览 / AI 导览]
```

### 技术栈与模型配置

| 层级 / 职责 | 实现方案 | 说明 |
| --- | --- | --- |
| **大语言模型 & 视觉导览 API** | 阿里云百炼（DashScope）OpenAI 兼容接口 | 默认模型 `deepseek-v4.1-flash`，可通过 `DASHSCOPE_BASE_URL` / `DASHSCOPE_MODEL` 替换为任意兼容接口 |
| **文生图（本地 GPU）** | `black-forest-labs/FLUX.2-klein-4B` | BF16 + CPU Offload，支持实时去噪步骤预览 |
| **左右扩图（本地 GPU）** | `black-forest-labs/FLUX.1-Fill-dev`（NF4） | 24px 余弦接缝混合，保持相机焦距一致 |
| **单图 3D 重建（本地 GPU）** | Apple `ML-SHARP` | 输出完整 `scene.ply` 与标定 `scene_camera.json` |
| **前端渲染** | 原生 JS + Vite + Three.js `0.186.1` + Spark `2.3.1` | 桌面全精度 PLY 渲染 + 移动端面积守恒抽稀副本 |
| **后端与状态管理** | FastAPI + Uvicorn + SQLite + 持久化任务队列 | 单进程双端口隔离、跨进程 GPU 文件锁 |

---

## 目录结构

```text
scene-weaver/
├── api/                 # FastAPI 后端：路由、权限、创作审核、后台队列、资产校验与导览
├── app/                 # 前端工程：首页、拱门展廊、工作台、独立 3D 查看器与前端单测
├── scripts/             # 启动脚本、账号管理、FLUX/SHARP 子进程执行器、测试与发布检查
├── docs/                # 架构、API、部署、模型服务、账号权限与 1.0 版本档案
├── .env.example         # 环境变量配置模板
├── requirements.txt     # API 服务端核心 Python 依赖
├── DESIGN.md            # 界面与交互设计规范
└── LICENSE              # MIT 开源许可证
```

---

## 快速开始

### 1. 环境要求

- **Python**：3.11+
- **Node.js**：18+（含 npm）
- **可选（如需本地实时生图与 3D 重建）**：NVIDIA CUDA GPU、本地 `FLUX.2-klein-4B` / `FLUX.1-Fill-dev` 与 `ML-SHARP` 环境
- **模型 API**：阿里云百炼（DashScope）API Key（或任何 OpenAI 兼容多模态聊天接口）

### 2. 安装依赖与配置环境变量

```bash
# 安装后端核心依赖
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 安装前端依赖
npm --prefix app ci

# 复制并编辑配置文件（填入 DASHSCOPE_API_KEY）
cp .env.example .env
```

### 3. 初始化管理员账号

双入口模式默认启用账号与访客隔离体系，首次部署前请先创建管理员账号（密码长度 12–128 位）：

```bash
.venv/bin/python scripts/manage_accounts.py admin --role admin
```

### 4. 构建前端并启动服务

```bash
./scripts/start.sh
```

启动后默认提供两个入口：
- **用户端**：`http://127.0.0.1:8000/chat`（默认免登录访客模式，不同浏览器作品隔离）
- **管理端**：`http://127.0.0.1:8001/admin`（仅监听本机回环地址，禁止对外公开）

> 如需在 **无 GPU 的阿里云服务器** 上部署在线体验站（云端轻量展示模式，或云端反代 + 本地 GPU 算力混合模式），请直接查看 [部署与运维指南](docs/DEPLOY.md)。

---

## 测试与检查

所有检查均使用临时隔离目录，不会修改真实作品数据、不会启动网站端口，也不会调用真实生成模型：

```bash
# 前端回归测试（116 项）
npm --prefix app test

# 前端生产构建验证
npm --prefix app run build -- --outDir /tmp/scene-weaver-build-check

# 发布结构与版本一致性检查
python3 scripts/check_release.py --build-dir /tmp/scene-weaver-build-check

# 后端回归测试（提示词 token 预算校验用例需配置本地 FLUX tokenizer 缓存）
python3 scripts/run_checks.py backend
```

---

## 文档索引

- [1.0 版本档案与能力边界](docs/releases/v1.0.md)
- [系统架构说明](docs/ARCHITECTURE.md)
- [HTTP API 与任务协议](docs/API.md)
- [部署指南（含阿里云 ECS 部署方案）](docs/DEPLOY.md)
- [大语言模型与视觉导览配置](docs/MODEL_SERVICE.md)
- [FLUX 图像生成与扩图契约](docs/FLUX_IMAGE_GENERATION.md)
- [双入口账号与权限说明](docs/ACCOUNTS.md)
- [创作与视觉审核机制](docs/CREATIVE_REVIEW_IMPLEMENTATION.md)

---

## 已知边界说明

- **单图三维几何限制**：三维空间由单张源图预测生成，适合源图及附近视角观察；大幅移动后背面与遮挡区域可能出现几何缺口，不包含完整通行碰撞地图。
- **创作与教学边界**：生成的课文场景属于文学意象的视觉创作，不作为课文标准答案；当前 1.0 版本聚焦创作与三维浏览体验，不包含教学效果验证结论。
- **示例文件体积说明**：独立查看器 `/viewer`（无 `?job=` 参数时）默认读取的 63 MB 离线示例 `app/public/phase8/scene.ply` 未纳入 Git 主仓库，可从 GitHub Releases 下载放入 `app/public/phase8/`，或直接通过主站 `/chat` 打开任意重建作品。

## 许可证与第三方致谢

本项目源码采用 [MIT License](LICENSE) 开源。项目依赖或集成了以下开源组件与数据集：

- [Three.js](https://threejs.org/) & [@sparkjsdev/spark](https://sparkjs.dev/)（浏览器端 3D 高斯渲染）
- [Apple ML-SHARP](https://github.com/apple/ml-sharp)（单图 3D 高斯重建）
- [Black Forest Labs FLUX.2-klein-4B / FLUX.1-Fill-dev](https://huggingface.co/black-forest-labs)（本地图像生成与扩图）
- 开场汉字笔画轮廓数据遵循 Arphic Public License，完整许可文本与来源见 `app/public/licenses/intro-strokes/`。
