/**
 * AI OCR 插件开发者统一配置（当前由开发者统一维护）
 *
 * 使用说明：
 * 1. 默认对接 OpenCode Go 的 OpenAI 兼容视觉接口：https://opencode.ai/zen/go/v1
 * 2. 请在此处填入你的 API Key 与实际支持视觉/图片的模型 ID 后再打包上传至 ccTools 后台。
 * 3. 若将来需要切换为「用户自主维护」，只需在 plugin.json 中声明 settingsSchema，
 *    并在 index.html 中将 ALLOW_USER_OVERRIDE 设为 true 即可平滑切换。
 */
window.AI_OCR_DEV_CONFIG = {
  // OpenAI 兼容接口 Base URL（不含末尾斜杠，插件会自动拼接 /chat/completions）
  apiBaseUrl: 'https://opencode.ai/zen/go/v1',

  // 开发者统一维护的 API Key（切勿将真实密钥提交到公开仓库）
  apiKey: '',

  // 支持图片/视觉输入的模型 ID（OpenCode Go 示例：minimax-m3，或改为你订阅池中支持 vision 的型号）
  model: 'minimax-m3',

  // 图片最大边长（像素）：超过该尺寸自动等比压缩为 JPEG 以大幅提速
  maxImageEdge: 1600,

  // 压缩质量（0.5 ~ 0.95）
  jpegQuality: 0.85,

  // 识别完成后是否默认自动复制结果到剪贴板
  autoCopy: true,

  // 请求超时时间（毫秒）
  timeoutMs: 45000,

  // 是否允许用户通过插件设置覆盖上述开发者默认配置（后续切换给用户自主维护时改为 true）
  allowUserOverride: false,
}
