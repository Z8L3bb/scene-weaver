# FLUX 图像生成与可选扩图

默认图像生成后端为 **FLUX.2 Klein 4B**；初始图片生成后，工作台提供可选的 **FLUX.1 Fill** 左右扩图功能。SHARP 三维重建、版本历史与用户确认流程统一复用现有资产结构。

## 使用流程

1. 通过成景助手多轮讨论场景，或直接提交中文场景描述生成图片。
2. 生成设置支持：
   - **画幅**：方形（`1024×1024`）/ 横向（`1152×864`）/ 宽屏（`1280×720`）
   - **档位**：快速 / 标准 / 细致，分别对应 **2 / 4 / 8 步**（默认标准 4 步）
   - **种子**：随机种子或固定种子（`0`–`4294967295`）
3. 图片生成后，可在「作品工具」中开启「扩展左右视野」，每侧可扩展 **5%–30%**（默认 15%）；也可直接确认当前图片进入 3D 重建。
4. 扩图完成后自动切换至新图片版本，原图与旧场景始终保留在历史版本中；确认新图后才会重建并发布新的三维场景。

Klein 不使用 SDXL 风格的独立负向 CFG 分支：后端会将用户排除内容转为自然语言约束合并写入单一提示词，并在生成记录中保存 `effective_prompt` 与 `negative_prompt_mode`。

## 模型权重与执行策略

| 职责 | 模型与固定修订号 | 执行策略 |
| --- | --- | --- |
| 初始文生图 | `black-forest-labs/FLUX.2-klein-4B` (`e7b7dc27f91deacad38e78976d1f2b499d76a294`) | BF16、模型 CPU Offload，`guidance_scale=1.0` |
| 左右扩图 | `black-forest-labs/FLUX.1-Fill-dev` (`358293da0354175698b67ec8299acf928313a78a`) | 30 步、`guidance_scale=30.0` |
| Fill 量化组件 | `diffusers/FLUX.1-Fill-dev-nf4` (`affe813a66938ecfcf20d0ba96007c14ee328537`) | Transformer 与 T5 使用 NF4 量化 + CPU Offload |

模型参考页面：[FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) 与 [FLUX.1-Fill-dev](https://huggingface.co/black-forest-labs/FLUX.1-Fill-dev)。运行时仅读取 `FLUX_CACHE_DIR` 中已缓存的固定版本，不在推理时在线下载。

通过 `.env` 可配置 `FLUX_PYTHON`、`FLUX_CACHE_DIR`、`FLUX_WIDTH`、`FLUX_HEIGHT`、`FLUX_STEPS`、`FLUX_SEED`、`FLUX_TIMEOUT_SEC`（默认 900 秒）。

## 扩图与相机契约

- `POST /jobs/{job_id}/expand` 接收 `image_version`、`expansion: {"percent": 15}`、可选 `seed` 与 `request_id`，返回 HTTP 202 后台任务。
- 扩图不缩放原图，完整保护中央原图区域，在 24px 接缝带采用余弦平滑混合；最大输出限制为 280 万像素。
- `image_camera.json` 与源图 SHA-256 绑定：初始图按 30mm 等效焦距估计像素焦距；左右扩图严格保持 `fx/fy` 不变，仅按左右补边平移主点。
- 确认重建时将源图与对应像素焦距一并传递给 `ML-SHARP` 的 `predict_image`，确保扩图后的透视几何与视角一致。
- Klein 与 Fill 的输入均执行 512 token 预算检查（Klein 使用其内置 Qwen chat template 分词器），防止提示词被静默截断。
