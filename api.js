/* ============================================================
 * api.js —— 前端访问 Render 后端预留接口的客户端
 * ------------------------------------------------------------
 * 现在页面仍用 IndexedDB + localStorage（本地模式），本文件不参与。
 * 想切到「数据存 Render」时：
 *   1. 在每个 html 的 <head> 里加：
 *        <script src="api.js"></script>
 *   2. 调用方式与 db.js 一一对应，见文件末尾的「接口对照表」。
 *
 * 部署后把 baseUrl 改成你的 Render 地址，或直接在 html 里设置
 *   window.WM_API_BASE = 'https://your-app.onrender.com'
 * 同一域名下部署（前后端都是这个 Render 服务）时留空即可，走相对路径。
 * ============================================================ */

(function (global) {
  'use strict';

  const BASE = (window.APP_CONFIG && window.APP_CONFIG.API_BASE) || global.WM_API_BASE || '';
  const TOKEN_KEY = 'wm_token';

  const Token = {
    get: () => global.localStorage.getItem(TOKEN_KEY),
    set: (t) => global.localStorage.setItem(TOKEN_KEY, t),
    clear: () => global.localStorage.removeItem(TOKEN_KEY),
  };

  async function request(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    const token = Token.get();
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: false, error: `HTTP ${res.status}` };
    }

    if (!res.ok || data?.ok === false) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ---------------- 健康检查 ---------------- */
  const health = () => request('GET', '/api/health');

  /* ---------------- 账号（对应 db.js 的用户逻辑，账号 = 邮箱） ---------------- */
  const auth = {
    /** 注册（邮箱 + 密码）；成功后自动保存 token */
    async register({ email, accountId, nickname, wechat, password }) {
      const mail = String(email || accountId || '').trim().toLowerCase();
      const d = await request('POST', '/api/auth/register', { email: mail, nickname, wechat, password });
      if (d.token) Token.set(d.token);
      return d.user;
    },

    /** 登录（邮箱 + 密码）；成功后自动保存 token */
    async login({ email, accountId, password }) {
      const mail = String(email || accountId || '').trim().toLowerCase();
      const d = await request('POST', '/api/auth/login', { email: mail, password });
      if (d.token) Token.set(d.token);
      return d.user;
    },

    /** 当前登录用户（页面刷新后恢复登录态用） */
    async me() {
      const d = await request('GET', '/api/auth/me');
      return d.user;
    },

    logout() {
      Token.clear();
    },
  };

  /* ---------------- 数据（对应 db.js 的各个 objectStore） ---------------- *
   * store 可选：users | drafts | markers | textmarkers | texts | saveNames
   * 数据按登录用户自动隔离，前端不用自己拼 accountId 前缀。
   * ------------------------------------------------------------------ */
  const data = {
    /** 列出某集合下当前用户的全部数据 -> { id: value } */
    list: (store) => request('GET', `/api/data/${store}`).then((d) => d.data),

    /** 取单条 -> value | null */
    async get(store, id) {
      try {
        const d = await request('GET', `/api/data/${store}/${encodeURIComponent(id)}`);
        return d.data;
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },

    /** 写入/覆盖 -> 保存后的值 */
    put: (store, id, value) =>
      request('PUT', `/api/data/${store}/${encodeURIComponent(id)}`, value).then((d) => d.data),

    /** 删除 */
    remove: (store, id) =>
      request('DELETE', `/api/data/${store}/${encodeURIComponent(id)}`).then(() => true),
  };

  /* ---------------- 常用语义化封装（可选，改写页面时更省事） ---------------- */
  const helpers = {
    /** 保存绘图 canvas base64 —— 对应原 drafts store */
    saveDraft: (accountId, canvasBase64) => data.put('drafts', accountId, { accountId, canvas: canvasBase64 }),
    loadDraft: (accountId) => data.get('drafts', accountId).then((v) => v?.canvas || null),

    /** 保存地图标注 —— 对应原 markers store */
    saveMarkers: (accountId, markers) => data.put('markers', accountId, { accountId, markers }),
    loadMarkers: (accountId) => data.get('markers', accountId).then((v) => v?.markers || []),

    /** 保存文本标注 —— 对应原 textmarkers store */
    saveTextMarkers: (accountId, list) => data.put('textmarkers', accountId, { accountId, list }),
    loadTextMarkers: (accountId) => data.get('textmarkers', accountId).then((v) => v?.list || []),

    /** 文本明细 —— 对应 text.html 里 localStorage 的 textDetailHTML */
    saveText: (id, title, html) => data.put('texts', id, { id, title, html }),
    loadText: (id) => data.get('texts', id),
  };

  /* ---------------- 好友 / 跨设备查询 ---------------- *
   * 这些接口让「查找好友」真正跨设备生效：
   * 用户数据在服务端，而不是各自浏览器的 IndexedDB 里。
   * -------------------------------------------------- */
  const friends = {
    /** 按微信号或账号ID查人 -> { accountId, nickname, wechat } */
    lookup: ({ wechat, accountId }) => {
      const qs = new URLSearchParams();
      if (wechat) qs.set('wechat', wechat);
      if (accountId) qs.set('accountId', accountId);
      return request('GET', `/api/users/lookup?${qs.toString()}`).then((d) => d.user);
    },

    /** 列出某个账号的全部存档（用于进入好友地图） */
    listArchives: (accountId) =>
      request('GET', `/api/shared/archives/${encodeURIComponent(accountId)}`).then((d) => d.data),

    /** 读取某个账号的指定存档 */
    async getArchive(accountId, archiveId) {
      try {
        const d = await request('GET', `/api/shared/archives/${encodeURIComponent(accountId)}/${encodeURIComponent(archiveId)}`);
        return d.data;
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },

    /** 写入/更新共享存档（协作编辑） */
    saveArchive: (accountId, archiveId, archive) =>
      request('PUT', `/api/shared/archives/${encodeURIComponent(accountId)}/${encodeURIComponent(archiveId)}`, archive).then((d) => d.data),

    /* ---------- 真并发绘制：有序 op 日志 ---------- *
     * 每一笔都是不可变 op，按时间戳 + id 落库，多人同时画互不覆盖。
     * since 为毫秒时间戳，客户端回退 3 秒作重叠窗口以抵消时钟漂移。
     * -------------------------------------------------- */
    getOps: (accountId, archiveId, opts = {}) => {
      const qs = new URLSearchParams();
      qs.set('since', String(opts.since || 0));
      qs.set('limit', String(opts.limit || 400));
      return request('GET', `/api/shared/ops/${encodeURIComponent(accountId)}/${encodeURIComponent(archiveId)}?${qs.toString()}`);
    },

    pushOps: (accountId, archiveId, ops) =>
      request('POST', `/api/shared/ops/${encodeURIComponent(accountId)}/${encodeURIComponent(archiveId)}`, { ops }),

    /** SSE 地址：EventSource 不能带请求头，token 走 query */
    streamUrl: (accountId, archiveId, since) =>
      `${BASE}/api/shared/stream/${encodeURIComponent(accountId)}/${encodeURIComponent(archiveId)}` +
      `?token=${encodeURIComponent(Token.get() || '')}&since=${Number(since) || 0}`,
  };

  global.WM = { base: BASE, health, auth, data, helpers, friends, Token };
})(window);

/* ============================================================
 * 接口对照表（原 IndexedDB / localStorage  ->  新 API）
 * ------------------------------------------------------------
 * db.js addUser(user)             ->  WM.auth.register({accountId, nickname, wechat, password})
 * db.js getUser(accountId)        ->  WM.auth.login({accountId, password})  或  WM.auth.me()
 * localStorage currentUser        ->  WM.auth.me()（token 自动存 localStorage）
 * localStorage 退出               ->  WM.auth.logout()
 *
 * drafts store 保存 canvas        ->  WM.helpers.saveDraft(accountId, base64)
 * drafts store 读取 canvas        ->  WM.helpers.loadDraft(accountId)
 * markers store 保存标注          ->  WM.helpers.saveMarkers(accountId, markers)
 * markers store 读取标注          ->  WM.helpers.loadMarkers(accountId)
 * textmarkers store               ->  WM.helpers.saveTextMarkers / loadTextMarkers
 * localStorage textDetailHTML     ->  WM.helpers.saveText(id, title, html) / loadText(id)
 *
 * 任意键值通用读写：
 *   WM.data.put('markers', 'myKey', {...})
 *   WM.data.get('markers', 'myKey')
 *   WM.data.list('markers')
 *   WM.data.remove('markers', 'myKey')
 * ============================================================ */
