/* ============================================================
 * config.js —— 前端全局配置
 * ------------------------------------------------------------
 * ⚠️ 部署后端后，把 API_BASE 改成你的 Render 地址，例如：
 *      const API_BASE = 'https://worldmap-api.onrender.com';
 *
 * 留空 '' 时表示「前后端同域」（前端也由 server.js 托管）。
 * 纯前端部署（GitHub Pages）时**必须**填上 Render 地址，
 * 否则好友/同步功能会自动降级为仅本机可用。
 * ============================================================ */

window.APP_CONFIG = {
  // ←←← Render 后端地址（已配置）
  API_BASE: 'https://worldmap-api.onrender.com',

  // 协作轮询间隔（毫秒）。数字越小越实时，但请求越频繁。
  SYNC_POLL_MS: 4000,

  // 是否启用后端功能。为 false 时完全走本地 IndexedDB（原有行为）。
  ENABLE_BACKEND: true,
};
