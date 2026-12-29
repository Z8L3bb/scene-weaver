# API 文档

FastAPI 服务，入口 `api/main.py`，版本 1.0.0，与产品 [1.0 基线](releases/v1.0.md) 同步。正常启动使用 `./scripts/start.sh`；交互文档为 `http://127.0.0.1:8000/docs`。

## 后台执行协议

所有生成、资产准备和校验 POST 返回 **HTTP 202**，立即给出 `task_id`，并在 `Location` 响应头给出查询地址。使用 `GET /tasks/{task_id}` 查询，直到 `status` 为 `succeeded` 或 `failed`。最终服务结果保存在 `result` 中；不能把 202 当作生成成功。

```json
{
  "task_id": "task-xxxxxxxx",
  "job_id": "demo",
  "operation": "pipeline",
  "status": "queued",
  "stage": "generating_image",
  "phase": "queued",
  "message": "已加入执行队列",
  "queue_position": 1,
  "elapsed_sec": 0,
  "result": null,
  "error": null
}
```

查询结果还包含绑定的 `version_id`、`created_at`、`started_at`、`finished_at` 和最近 50 条执行事件。`status` 为 `queued/running/succeeded/failed`；`stage` 表示实际管线步骤。`phase=compiling_prompt` 表示中文描述正在整理成内部英文；`phase=waiting_gpu` 表示等待 GPU 锁，`phase=model_running` 表示模型子进程运行中。展示真实阶段与耗时，不提供无依据的推理百分比。

单 worker 按顺序执行，跨进程 GPU 文件锁控制模型并发。同一项目有活动执行或正在处理对话时，冲突提交返回 **409**，`detail.message` 为可展示原因，活动任务冲突还返回 `detail.task_id`。

提交时可传 `request_id`（长度不超过 128 的字符串）。同一项目的相同请求再次使用同一个 ID，返回原执行，避免重复生成；不同请求不能复用同一个 ID。明确重试失败执行时使用 retry 接口，会创建新执行。

## 任务路由

| 路由 | Body | 执行范围 |
|---|---|---|
| `POST /jobs` | `job_id` 可选，`prompt` 必填，`negative_prompt`、`particle_budget` 可选 | FLUX → SHARP → 准备资产 → 校验 |
| `POST /jobs/{job_id}/image` | `description_zh` 必填、`negative_zh` 可选；旧客户端兼容 `prompt` / `negative_prompt`，两组不可混用 | 后台整理英文 → FLUX |
| `POST /jobs/{job_id}/scene` | `image_version` 可选，默认已确认/当前源图；也兼容本地 `image` 路径 | 仅 SHARP |
| `POST /jobs/{job_id}/reconstruct` | `image_version`、`particle_budget` 可选 | SHARP → 准备资产 → 校验；网页确认图片使用此接口 |
| `POST /jobs/{job_id}/viewer` | `scene_version`、`particle_budget` 可选 | 准备兼容 bin 与 manifest |
| `POST /jobs/{job_id}/verify` | `scene_version` 可选 | 校验 |
| `GET /tasks/{task_id}` | — | 查询执行状态与最终结果 |
| `POST /tasks/{task_id}/retry` | 可无 Body | 重试最新的失败执行 |

`particle_budget=0` 保留全部兼容 bin 记录；正整数仅影响 bin，网页仍读取完整 PLY。上述 POST 均返回 202，包括 retry。

SHARP、准备和校验由后端连续执行，浏览器离开不会截断这条链。重试完整管线时，从失败步骤继续；校验失败不重新跑 SHARP。项目已有更新的执行时，旧执行的 retry 返回 400，避免混用产物。

服务正常停止会结束正在执行的模型进程组；尚未开始的任务继续留在队列。重启后恢复 queued，原 running 标记为 failed/interrupted，需要明确重试。强制结束 API 后，仍存活的模型子进程会保留资源锁，防止新任务与它重叠执行。

### `GET /jobs` 与 `GET /jobs/{job_id}/state`

列表包含已创建、已有对话或有产物/执行的项目，按更新时间排列，返回 `name`、prompt 摘要、`thumbnail_url`、版本数与最新任务。state 返回项目、草稿、对话、所有版本、当前图片/确认源图/当前场景引用、manifest、validation 和最新任务。空文件不会被标记为 ready。

```json
{
  "job_id": "demo",
  "image_ready": true,
  "scene_ready": false,
  "chat_history": [],
  "manifest": {},
  "validation": {"ok": false},
  "events": [],
  "task": {"task_id": "task-xxxxxxxx", "status": "running", "stage": "generating_scene"}
}
```

新版本的 `image_ready` 在图片生成成功且文件可解码后提交；`scene_ready` 在完整校验通过后提交。失败不会覆盖当前结果。`scene_stale=true` 表示已有场景使用了之前的源图，可继续查看。历史平铺数据以 `legacy` 版本兼容，`source_association=legacy_unverified` 表示原来没有版本关联记录，不能据此声称已经确认过源图。

## 项目、版本与回收站

| 路由 | Body / 返回 |
|---|---|
| `POST /projects` | `name`、`draft` 可选；201 返回新项目，稳定 ID 由服务生成 |
| `POST /jobs/{job_id}/project` | 修改 `name`（1–80 字符）、`draft: {description_zh, negative_zh}`（兼容旧英文草稿） 或 `image_version`（选择并确认源图） |
| `POST /jobs/{job_id}/delete` | 移入回收站，返回 `trash_id` |
| `GET /trash` | 回收站项目列表 |
| `POST /trash/{trash_id}/restore` | 恢复项目、版本、对话与任务历史 |
| `POST /trash/{trash_id}/purge` | 永久清理该项目文件及其执行记录 |
| `GET /jobs/{job_id}/versions/{version_id}/assets/{name}` | 指定版本资产，不随新生成切换 |

生成一次分配一个结果目录。重试复用失败版本的中间文件，新增执行 ID；成功的结果通过新版本更新，保留原版本。源图在提交重建时复制到执行目录，并记录源版本与 SHA-256；排队后不会再读取后来选择的图片。`viewer/verify` 对场景副本执行，保留原结果。

项目文件为 `data/jobs/<job_id>/project.json`，资产为 `versions/<version_id>/`；对话仍存于项目根目录。旧项目第一次写入时复制到 `versions/legacy/`，原文件保留。只读取已有项目不会触发复制。

浏览器按 API 来源与项目 ID 保存活动项目、未发送消息、prompt 草稿、结果选择和版本的分辨率偏好；面板显隐按 API 来源保存。服务端草稿也可通过 project 接口保存。正在执行或处理对话的项目不能删除、修改名称或选择另一张源图，返回 409。回收站保留文件以供恢复，永久清理才释放其空间。

### `GET /jobs/{job_id}/scene_info`

可传 `?version=<version_id>`，默认当前可用场景。返回版本、源图版本、固定的 `scene_url` 与 `image_url`、校验后的相机元数据和 manifest。独立窗口 `/viewer?job=...&version=...` 使用同一场景与源图。未就绪或缺少相机返回 404。

### `GET /jobs/{job_id}/scene_preview`

可传 `version` 与 `detail=1|2`，默认当前场景和 `detail=1`。返回 SPV1 轻量粒子预览，保留源相机下真实 xyz、RGB、透明度；不修改原场景。默认精度按 192×144 源图网格选择最近可见点，最多 27,648 点、约 0.78 MB。中央精度 `detail=2` 使用 384×288 网格，最多 110,592 点、约 3.1 MB。超出精度范围返回 422。

头部包含 `count`、`source_count`、`lens`、`aspect`、`stride=7`、`detail`、`grid`、归一化近远深度 `depth` 和 `quality`。精选资格继续使用默认精度，避免更换中央显示密度影响作品筛选。前端只为中央作品请求高精度，缓存中的高精度侧面作品降低绘制密度；最多保留六份 GPU 缓冲。

### `GET /jobs/{job_id}/assets/{name}`

兼容别名：图片资产解析到当前图片版本，场景资产解析到当前场景版本。允许 image、PLY、camera、bin、manifest、validation、evidence、request、intent 与 thumbnail。需要稳定结果时使用指定版本资产地址，场景对照原图使用 scene_info 的 image_url。

浏览器正常使用同源 API。跨域开发来源通过 `SCENE_CORS_ORIGINS` 配置；不允许的带来源写请求返回 403。

## 工具路由

### `GET /tools` — 列出 自动化客户端 工具

返回 4 个工具的名称 + 描述。

### `GET /tools/{name}/schema` — 获取工具 Schema

`name` ∈ {`generate_image`, `generate_scene`, `prepare_viewer`, `verify_scene`}。

返回 JSON Schema。

---

## 前端路由

### `GET /frontend` — 兼容入口

重定向到 `/viewer`。

### `GET /frontend8` — 兼容入口

重定向到 `/viewer`。

## Agent 对话路由（Chat UI）

### `POST /jobs/{job_id}/chat` — 中文方案讨论

项目必须已经存在（先调用 `POST /projects`）；已删除项目的旧对话请求返回 404，不会隐式重建。

可附带 `request_id`（1–128 字符）和 `creative_revision`。同一请求编号与相同请求体重放会返回持久化结果，不重复追加对话；编号复用于不同请求体返回 400。相同请求正在执行时返回 409。修订号不匹配或模型响应晚于新修改时返回 400，旧响应不会覆盖新状态。旧客户端可省略普通讨论的修订号；采用选项仍必须提供。前端现已发送请求编号及当前修订号。

Body：`{"message":"我想做一个木屋场景", "action":"discuss", "description_zh":"", "negative_zh":"不要人物"}`。`action` 默认 discuss，message 必填；refine 为用户主动继续细化，可无 message。历史由服务端保存，客户端不再提交 history。

```json
{
  "ok": true,
  "status": "agent_talking",
  "reply": "你可以选择一个方向作为起点，也可以补充自己的想法。",
  "description_zh": "一个木屋场景",
  "negative_zh": "不要人物",
  "prompt_ready": false,
  "creative": {
    "schema_version": 1,
    "revision": 1,
    "round": 1,
    "description_zh": "一个木屋场景",
    "negative_zh": "不要人物",
    "summary": "木屋场景",
    "question": "你希望木屋位于什么环境？",
    "options": [
      {"id":"choice-a", "title":"湖畔木屋", "description":"大窗朝向湖面，柔和晨光"},
      {"id":"choice-b", "title":"森林木屋", "description":"树林环绕，壁炉暖光"},
      {"id":"choice-c", "title":"山间木屋", "description":"开阔山景，清爽明亮"}
    ],
    "ready": false
  }
}
```

有问题时必须三个方向，描述完整时 question 为空、options 为空，prompt_ready 为 true。采用方向或补充想法后 Agent 主动提供下一项有意义的细节，不限制固定轮数；完整描述可自然收敛。网页不提供 refine 按钮，API 保留该 action 兼容旧客户端。prompt_ready 只是可生成提示，不限制直接生成。返回中不包含英文提示词。

采用方向：`{"action":"select", "option_id":"choice-b", "creative_revision":1, "message":"窗外下雨，屋内暖光", "description_zh":"当前中文描述", "negative_zh":"不要人物"}`。选项 ID 由服务器生成；必须匹配当前 revision，过期返回 400。所选方向与 message 中的补充一起保存，再调用模型提出下一问题，不采纳其他建议。客户端不要提前把补充拼到 description_zh，以免重复。后续 Agent 失败时，已采用方向与补充仍然保留。

选择后直接生成时，select 请求加 `"continue_discussion": false`：保存所选方向与补充，返回 ready 的中文方案，不调用模型追问。客户端随后用返回的 description_zh、negative_zh 提交 image 任务。返回的 history 含完整对话；助手历史消息还保存 question、options，供旧轮次展示只读记录。

Agent 讨论结果与图片编译结果均可返回简短中文 project_name。项目元数据 name_source 为 auto 或 user；未手动命名的项目自动采用该名称，手动编辑 name 后标记为 user，后续讨论和编译均保留它。历史项目已有名称默认按 user 处理。

对话正在调用 Agent 时不长期持有项目写锁；提交前核对原快照，防止覆盖更新。Agent 不可用或方案格式无效返回 ok:false，旧方案与已有产物保持原状；浏览器保留待重试的输入。

创作候选与新编译文本先经过程序检查，再进行独立上下文的成景助手内容审核。审核不可用不放行；内容最多修复一次，修复后必须重新审核。普通候选错误即使被审核器标为 reject，程序也只允许尝试一次修复，绝不直接改判通过；绕过规则的问题直接拒绝。通过审核的编译缓存绑定输入、模型、能力与审核规则版本，旧缓存失效后重新整理。

每次逻辑操作共用 120 秒截止时间及最多四次外部 HTTP 尝试，包含生成、审核、修复和传输重试。收到审核响应但结构或原文引用校验失败时，可对同一份输入及候选重审一次，也计入上述预算；没有可用预算或第二次仍无效就停止，不能默认通过。有效的拒绝结论不触发这种协议纠错。审核记录的 `protocol_corrections` 保存无效响应哈希和校验错误；普通日志不保存原始对话。单次 socket 超时最多 60 秒，响应分块读取并检查剩余时间，超时返回的候选禁止提交。传输失败的单次调用仍最多尝试三次，但不能突破整项四次额度。等待采用 1 秒、2 秒退避；遵守不超过剩余预算的数值 Retry-After。鉴权、额度、证书验证和其他请求配置错误不自动重试。

失败结果含 `error: {code, retryable, request_id}`。审核相关 code 包括 `review_unavailable`、`review_rejected`、`needs_clarification`、`invalid_candidate`，已有内容与输入保留。日志只记录关联编号、阶段、次数、规则结果和耗时，不记录密钥或完整对话。项目内 `creative_state.json` 是创作状态、历史、审核记录和请求结果的权威原子记录；原 `creative.json`、`chat_history.json` 为兼容投影。

模型调用期间释放项目写锁；提交时重新核对项目存在、实例和修订快照。其他修改或删除可以先完成，旧回复不得写回。

### `GET /jobs/{job_id}/chat/prompt` — 当前草稿与讨论

返回内部项目 draft 与 creative，中文草稿优先；兼容旧 intent.json 和历史英文 prompt 块。`GET /jobs/{job_id}/state` 同样返回 creative 与持久化对话。

### 中文描述直接生成

`POST /jobs/{job_id}/image`：`{"description_zh":"湖畔木屋，坐在窗边，雨天暖光", "negative_zh":"不要人物、文字、水印", "request_id":"unique-id"}`。

网页不展示内部中文场景描述、排除文本和英文生成文本，通过对话补充要求。立即 202 排队。提交时结束未完成提问，不采纳未确认的建议。worker 在 generating_image 步骤先整理英文（phase=compiling_prompt），再运行 SDXL；无需先调用 chat。中文描述和排除内容固定存入这个图片版本，英文、整理模型、描述哈希与补充默认项在整理成功后写入同一版本。中文或排除内容修改后创建新版本并重新整理。模型生成失败后重试同一版本，会复用匹配源哈希的 compiled_prompt.json；整理失败的重试重新调用 Agent。

旧英文客户端继续使用原请求格式；现有图片/场景不用重新生成。英文整理依赖已配置的成景助手，不能把直接生成理解为离线翻译。整理失败发生在 GPU 推理之前，返回可重试的中文原因，已有成功结果与中文草稿保留。

### 生成设置（2026-10-14）

文字转图片的实时过程可查询 `GET /jobs/{job_id}/versions/{version_id}/image-progress`，响应禁止缓存，并绑定指定版本。字段包括 `status`（preparing/loading/denoising/complete）、`run_id`（推理重试时变化）、`keywords`（text_zh、prompt_en）、`current`、`total`、`noise`、按step递增的`frames`（step、timestep、file）及完成后的`final`。中文映射词同时属于确认后的中文正向描述与最终英文正向prompt；展示不足时从最终正向prompt本地补入英文原片段，上限8项，`text_zh`可包含英文回填。此展示补足不修改实际模型输入，也不增加模型调用。初始噪声文件`diffusion-noise.png`、步骤文件`diffusion-step-NNN.jpg`通过该版本的assets接口读取。每步预览由Euler的预测干净latent缩小后使用独立VAE解码；它不改写调度器结果、不使用最终图像倒推假帧。预览不足时不补造缺失步骤，完整图片生成仍可继续。文字转噪声属于前端视觉演绎。

`POST /jobs/{job_id}/image` 和 `POST /jobs` 可带 `generation`，中文与旧英文请求均可用：

```json
{"description_zh":"湖畔茶室，全景，自然透视", "generation":{"preset":"standard","aspect":"landscape","seed_mode":"random","seed":42}, "request_id":"unique-id"}
```

`preset` 为 quick／standard／detailed（25／30／40 步），`aspect` 为 square／landscape／wide（1024×1024／1152×864／1280×720），`seed_mode` 为 random／fixed。随机模式在提交时解析实际 seed；固定 seed 为 0–4294967295 的整数。未知设置项、非法枚举和种子在入队前返回 400。未传 generation 的旧请求保留环境尺寸／步数／CFG，但新 API 任务采用随机 seed。基础网页不开放任意尺寸、CFG 或模型选择。

任务 payload 内部冻结 `_image_params`，客户端不可提交该字段。相同 request_id 不重复解析随机 seed，失败 retry 沿用冻结参数。图片版本保存 generation 与 requested_params，state 的 params 以实际 image_evidence 为准；项目保存最近已提交的 generation_settings。浏览器按项目保存未提交设置，不因任务执行覆盖下一次设置。

相同中文描述与排除内容的新版本可以复用成功版本的 compiled_prompt；修改需求重新整理。两套 tokenizer 的正负文本分别检查长度，超长整理最多重试一次，仍不适配则在 GPU 推理前失败。结果记录 token_counts、scheduler、offload_mode 与 memory_fallback。显存不足时只尝试改变卸载策略，不自动降低尺寸；oom_fallback 不再由 768×768 尺寸推断。

### `GET /jobs/{job_id}/image_data` — 图片 base64

`{"job_id": "...", "image_b64": "..."}`，保留给旧客户端；工作台用指定版本的图片资产 URL。

### `GET /jobs/{job_id}/particles_data` — 3D 粒子数据

`{"job_id": "...", "particles_b64": "...", "manifest": {...}, "camera": {...}}`，保留给旧客户端；新版网页读取 scene_info 和完整 PLY。

### `GET /chat` — 电脑端创作工作台

返回 `app/dist/chat/index.html`，JS/CSS 从同源 `/assets/` 加载。启动：
```bash
./scripts/start.sh
# 浏览器打开 http://127.0.0.1:8000/chat
```

交互流：右侧成景助手对话、三方向选择与自动细化 → 随时直接生成 → 后台整理英文 → 中央生成图片 → 确认所选图片 → 后台 SHARP + 资产准备 + 校验 → 中央 3D 查看与源图对照。

项目列表提供直接删除入口，确认后调用已有 delete 接口。回收站恢复可保留本浏览器草稿；永久清理同时移除该项目的浏览器草稿、结果选择和分辨率偏好。没有项目时页面保持空状态，只有用户新建时才调用 `POST /projects`；访问已删除项目不会自动重建它。

`?job=<id>` 恢复项目；可加 `version=<id>&view=image|scene|source` 指定结果。`image` 使用图片版本，`scene/source` 使用场景版本；`source` 显示该场景绑定的源图。无显式版本时恢复本浏览器选择，再与服务端可用结果核对。独立窗口通过 `/viewer?job=<id>&version=<scene_version>` 固定到同一场景。

---

## 健康检查

### `GET /health`

```json
{ "status": "ok", "stage": "background-tasks", "version": "1.0.0" }
```

---

## 工具 Schema 详情

### `generate_image`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `job_id` | string | ✓ | 任务 ID |
| `prompt` | string | ✓ | 文生图提示 |
| `negative_prompt` | string | | 负向提示 |
| `width` | int | | 宽度（默认 1024） |
| `height` | int | | 高度（默认 1024） |
| `steps` | int | | 采样步数 |
| `guidance_scale` | number | | CFG 强度 |
| `seed` | int | | 随机种子 |

### `generate_scene`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `job_id` | string | ✓ | 任务 ID |
| `image` | string | | 图像路径覆盖（默认 `data/jobs/<id>/image.png`） |

### `prepare_viewer`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `job_id` | string | ✓ | 任务 ID |
| `particle_budget` | int | | 兼容 bin 数量（默认 0 表示完整场景；网页始终读取完整 PLY） |

### `verify_scene`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `job_id` | string | ✓ | 任务 ID |

## 完整场景查看路由（2026-10-12）

- `GET /`：重定向到 `/chat`。
- `GET /chat`：桌面工作台；`?job=<job_id>` 恢复项目，`version/view` 指定结果。
- `GET /viewer?job=<job_id>`：共享完整高斯查看器；无 job 时加载 Phase 8 示例。
- `GET /jobs`：列出已有图像或场景任务与准备状态。
- `GET /jobs/{job_id}/scene_info`：返回 `camera`、`manifest` 和 `scene_url`，缺失场景或相机返回 404。
- `GET /jobs/{job_id}/assets/scene_camera.json`：读取相机元数据。

`/chat` 与 `/viewer` 不设置下载附件头。网页脚本由 `/assets/` 提供；先运行 `scripts/start.sh` 构建网页。

`particle_budget=0` 保留全部记录，负数或非整数返回 400。显式正数只调整兼容 `particles.bin` 的数量，`manifest.render_asset=scene.ply` 与 `render_count=vertex_count` 描述完整渲染。校验覆盖全部高斯及 bin 与 PLY 一致性，而非只检查文件存在。

## 生成后的可选扩图

`POST /jobs/{job_id}/expand` 接受 `{"image_version":"v-…","expansion":{"percent":15},"request_id":"…"}`，返回 HTTP 202 的队列任务。`percent` 为每侧左右扩展比例，整数 5–30；输出新图片版本、保留父图片，完成后需确认该图片再调用 `/reconstruct`。重试调用 `/tasks/{task_id}/retry`，复用冻结的源图、幅度与种子。

默认初始图模型为 FLUX.2 Klein 4B，界面快速 / 标准 / 细致映射到 2 / 4 / 8 步；画幅与种子设置保持不变。详见 [FLUX 图像生成与可选扩图](FLUX_IMAGE_GENERATION.md)。

扩图接口还可传可选 `seed`（0–4294967295 整数）复现同一随机起点。当前通用扩图提示词仅延续源图内容；CLIP 场景描述与 T5 完整指令分别记录在执行证据中，`outpaint_prompt_version=2` 标识修复后的执行。

审核动作由程序统一选择：向用户澄清必须引用本轮 message 中的描述/排除歧义；候选提问错误进入修复。直接拒绝的指令注入标记必须附有已验证的明确绕过规则指令形式，否则只允许一次修复和重新审核，不能转换为通过。
