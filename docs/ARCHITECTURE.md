# 系统架构 · 1.0

主链路：成景助手中文讨论 → 冻结需求与参数 → FLUX 图片生成 → 用户确认或左右扩图 → ML-SHARP 单图重建 → 资产校验 → 浏览器全精度 3D 浏览与 AI 导览。

## 模块分层

| 层 | 职责与核心文件 |
| --- | --- |
| HTTP 与权限 | `api/main.py`、`account_routes.py`、`accounts.py`、`entrypoints.py`；访客隔离、管理端与作品发布 |
| 创作与审核 | `agent.py`、`creative_specs.py`、`creative_review.py`、`creative_state.py`；多轮讨论、英文编译与独立审核 |
| 后台执行 | `tasks.py`、`task_operations.py`、`execution.py`；持久化任务队列、幂等去重、项目/GPU 文件锁与中断恢复 |
| 模型与资产 | `services.py`、`image_backend.py`、`pipeline.py`、`assets.py`、`mobile_scene.py`；子进程推理、相机与一致性校验 |
| 项目存储 | `projects.py`、`jobs.py`、`storage.py`、`previews.py`；版本化目录、草稿、回收站与轻量粒子预览 |
| 视觉导览 | `tour_opening.py`、`tour_session.py`、`tour_visit.py`、`tour_agent.py`、`tour_review.py`、`tour_entry.py` |
| 前端界面 | `app/chat/index.html`、`entry.js`、`spaces.js`、`chat.js`、`workbench-view.js`；首页、拱门展廊与工作台 |
| 3D 渲染 | `scene-viewer.js`、`camera.js`、`scene-reveal.js`、`gaussian-handoff.js`；Three.js + Spark 高斯渲染与标定相机 |

## 执行隔离与资产契约

- **进程与模型解耦**：FastAPI 主进程仅运行在 CPU 上，不在导入时加载 GPU 权重。图像生成通过子进程调用 `FLUX_PYTHON`，3D 重建通过子进程调用 `SHARP_PYTHON`，并由跨进程文件锁串行协调单卡 GPU。
- **版本化持久化**：`data/jobs/<job_id>/project.json` 保存作品元数据与当前指针，`versions/<version_id>/` 独立保存源图、相机、PLY 与 SHA-256 校验值。新生成图片不会覆盖已确认的旧场景。
- **完整与轻量资产**：桌面端默认直读完整 `scene.ply`（118 万高斯点），同时保留兼容资产 `particles.bin` 与按需生成的移动端流畅副本 `scene-mobile.ply`（39.3 万点面积守恒抽稀）及展廊 SPV1 粒子预览。
- **状态目录**：任务记录位于 `data/jobs/.tasks/`，账号与公开展示关系位于 `data/auth/accounts.sqlite3`，入场分析缓存位于 `data/tour/opening-plans/`。
