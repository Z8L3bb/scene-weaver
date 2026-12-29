# 模型服务配置

当前对话讨论、提示词英文编译、创作内容审核、入场视角分析、首页封面动态规划与实时 3D 导览，统一通过 OpenAI 兼容的 `/chat/completions` 接口调用同一个支持视觉理解的多模态大语言模型。

默认接入 **阿里云百炼（DashScope）** 托管的 DeepSeek 4.1 Flash（模型 ID：`deepseek-v4.1-flash`）：

```dotenv
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
DASHSCOPE_MODEL=deepseek-v4.1-flash
DASHSCOPE_API_KEY=<请填写你自己的百炼 API Key，仅保存在服务端 .env>
```

## 工作机制

1. **按请求动态读取**：`api/agent.py` 中的 `ai_env()` 在每次请求时读取项目根目录的 `.env`（已导出的进程环境变量优先级更高），轮换密钥后无需重启服务即可生效。
2. **仅服务端保管**：API Key 严格保留在后端，前端代码与公开接口均不暴露凭证。
3. **非思考模式与结构化校验**：请求体默认携带 `"enable_thinking": false`，要求模型返回严格 JSON；所有回复与导览动作均经由服务端程序校验与独立审核后才生效。
4. **兼容切换其他模型**：只要目标服务兼容 OpenAI `/chat/completions`（支持图文多模态输入用于 3D 导览），即可通过修改 `DASHSCOPE_BASE_URL` 和 `DASHSCOPE_MODEL` 切换至其他百炼模型（如 `qwen-vl-max` / `qwen3-vl-plus`）或其它兼容提供商。

## 连通性探测

配置完 `.env` 后，可运行探针脚本验证接口连通性（该命令会真实发起模型请求）：

```bash
python3 scripts/probe_scene_ai.py
```

## 导览限制说明

- 实时视觉导览最长约 120 秒，目标耗尽或无法做出可靠判断时会提前结束并交还自由控制。
- 当未配置 `DASHSCOPE_API_KEY` 或外部服务限流/不可用时，3D 浏览与本地降级路线仍可继续工作。
