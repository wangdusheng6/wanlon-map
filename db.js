// ============================================================================
// db.js —— 数据层（服务端版）
// ----------------------------------------------------------------------------
// 所有数据存储在 Render 后端（https://worldmap-api.onrender.com），
// 不再使用浏览器 IndexedDB。函数签名与旧版完全一致，
// 因此 map.html / home.html / text.html 的调用代码无需改动。
//
// 架构要点：
//   · 账号：以「邮箱」为账号（统一小写），scrypt 加盐哈希、HMAC token
//   · 数据：按邮箱（accountId 字段）隔离，键为 邮箱::store::key
//   · canvas 大图：单独存 drafts，带本地缓存避免重复上传
// ============================================================================

// ---------- 配置 ----------
const DEFAULT_API_BASE = 'https://worldmap-api.onrender.com';

function getApiBase() {
    // 优先读 config.js，其次全局变量，最后用默认地址
    if (typeof window !== 'undefined') {
        if (window.APP_CONFIG && window.APP_CONFIG.API_BASE) return window.APP_CONFIG.API_BASE;
        if (window.WM_API_BASE) return window.WM_API_BASE;
    }
    return DEFAULT_API_BASE;
}

const TOKEN_KEY = 'wm_token';
const USER_KEY = 'currentUser';

// ---------- token ----------
function getToken() {
    try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; }
}
function setToken(t) {
    try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); }
    catch (e) { /* ignore */ }
}

// ---------- HTTP ----------
async function api(method, path, body, opts = {}) {
    const base = getApiBase();
    const url = base + path;
    const headers = { 'Content-Type': 'application/json' };
    const token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;

    // Render 免费实例冷启动/国内网络抖动会让首个请求直接失败，
    // 所以网络层失败时自动重试，避免用户看到「无法连接服务器」。
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const attempts = 3;
    let res = null;
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
        const controller = new AbortController();
        const timeoutMs = opts.timeout || 60000;   // 大图上传给足时间
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            res = await fetch(url, { method, headers, body: payload, signal: controller.signal });
            clearTimeout(timer);
            break;
        } catch (e) {
            clearTimeout(timer);
            lastErr = e;
            if (e.name === 'AbortError') {
                throw new Error('请求超时（服务端可能正在冷启动，请稍后重试）');
            }
            if (i < attempts - 1) await new Promise(r => setTimeout(r, 1200 * (i + 1)));
        }
    }
    if (!res) {
        throw new Error('无法连接服务器（已重试 ' + attempts + ' 次）：' +
            (lastErr && lastErr.message ? lastErr.message : '网络不可达'));
    }

    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { ok: false, error: text || ('HTTP ' + res.status) }; }

    if (!res.ok || data.ok === false) {
        const err = new Error(data.error || ('HTTP ' + res.status));
        err.status = res.status;
        // token 失效时清掉，让页面跳回登录
        if (res.status === 401) {
            setToken(null);
            try { localStorage.removeItem(USER_KEY); localStorage.removeItem('currentAccountId'); } catch (e) { }
        }
        throw err;
    }
    return data;
}

// ---------- 连接检查（保持旧接口兼容） ----------
let __opened = false;
async function openDB() {
    // 旧接口名保留：现在只是做一次健康检查 + token 校验
    try {
        await api('GET', '/api/health', undefined, { timeout: 20000 });
        __opened = true;
    } catch (e) {
        throw new Error('后端不可用：' + e.message);
    }
    return true;
}
function getDB() { return __opened ? { remote: true } : null; }

// ---------- 账号（邮箱 + 密码） ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

function normalizeEmail(v) {
    return String(v == null ? '' : v).trim().toLowerCase();
}

function assertEmail(email) {
    if (!EMAIL_RE.test(email)) throw new Error('请输入有效的邮箱地址');
}

/** 发送邮箱验证码：purpose = 'register' | 'reset' */
async function sendEmailCode(email, purpose = 'register') {
    const mail = normalizeEmail(email);
    assertEmail(mail);
    const d = await api('POST', '/api/auth/send-code', { email: mail, purpose });
    return { ok: true, ttl: d.ttl || 300 };
}

/** 注册：邮箱 + 邮箱验证码 + 密码（昵称、微信号可选） */
async function registerUser(email, code, nickname, password, wechat) {
    const mail = normalizeEmail(email);
    assertEmail(mail);
    if (!code) throw new Error('请填写邮箱验证码');
    if (!password) throw new Error('请填写密码');
    if (String(password).length < 4) throw new Error('密码长度至少4位');
    const d = await api('POST', '/api/auth/register', {
        email: mail,
        code: String(code).trim(),
        nickname: String(nickname || '').trim(),
        wechat: String(wechat || '').trim(),
        password,
    });
    if (d.token) setToken(d.token);
    return { accountId: d.user.accountId, email: mail, username: d.user.nickname || nickname || mail, wechat: d.user.wechat };
}

/** 用邮箱验证码重置密码 */
async function resetPassword(email, code, newPassword) {
    const mail = normalizeEmail(email);
    assertEmail(mail);
    if (!code) throw new Error('请填写邮箱验证码');
    if (!newPassword || String(newPassword).length < 4) throw new Error('新密码长度至少4位');
    await api('POST', '/api/auth/reset-password', { email: mail, code: String(code).trim(), newPassword });
    return true;
}

/** 登录：邮箱 + 密码 */
async function loginByEmail(email, password) {
    const mail = normalizeEmail(email);
    assertEmail(mail);
    const d = await api('POST', '/api/auth/login', { email: mail, password });
    if (d.token) setToken(d.token);
    return { accountId: d.user.accountId, email: mail, username: d.user.nickname || d.user.email || mail };
}

// 旧名字保留，内部就是邮箱登录（其他页面还在用这个名字）
const loginByUsername = loginByEmail;

async function recoverPassword(wechat) {
    const d = await api('POST', '/api/auth/recover', { wechat: String(wechat).trim() });
    // 服务端只存哈希，无法返回原密码；这里返回「重置后的新密码」
    return d.password;
}

async function changePassword(accountId, oldPassword, newPassword) {
    await api('POST', '/api/auth/change-password', { accountId, oldPassword, newPassword });
    return true;
}

async function deleteAccount(accountId, password) {
    await api('POST', '/api/auth/delete-account', { accountId, password });
    setToken(null);
    try { localStorage.removeItem(USER_KEY); localStorage.removeItem('currentAccountId'); } catch (e) { }
    return true;
}

// ---------- 通用数据读写 ----------
async function putData(store, key, value) {
    const d = await api('PUT', `/api/data/${store}/${encodeURIComponent(key)}`, value);
    return d.data;
}
async function getData(store, key) {
    try {
        const d = await api('GET', `/api/data/${store}/${encodeURIComponent(key)}`);
        return d.data;
    } catch (e) {
        if (e.status === 404) return null;
        throw e;
    }
}
async function listData(store) {
    const d = await api('GET', `/api/data/${store}`);
    return d.data || {};
}
async function delData(store, key) {
    try { await api('DELETE', `/api/data/${store}/${encodeURIComponent(key)}`); return true; }
    catch (e) { if (e.status === 404) return false; throw e; }
}

// ---------- 绘图草稿（canvas base64，体积大） ----------
// 加一层本地缓存：内容没变就不重复上传，显著减少流量与等待
const DRAFT_CACHE_PREFIX = 'draft_cache:';

async function saveDraft(accountId, imageDataUrl) {
    // 相同内容跳过上传
    try {
        const cached = localStorage.getItem(DRAFT_CACHE_PREFIX + accountId);
        if (cached && cached === imageDataUrl) return;
    } catch (e) { /* ignore */ }

    await putData('drafts', accountId, { accountId, imageDataUrl, updatedAt: Date.now() });
    try {
        localStorage.setItem(DRAFT_CACHE_PREFIX + accountId, imageDataUrl);
    } catch (e) {
        // 图片过大超出 localStorage 配额，忽略缓存即可
    }
}

async function loadDraft(accountId) {
    const v = await getData('drafts', accountId);
    return v ? (v.imageDataUrl || null) : null;
}

// ---------- 标注 / 文本框 ----------
async function saveTextMarkers(accountId, markers) {
    await putData('textmarkers', accountId, { accountId, markers: markers || [] });
}
async function loadTextMarkers(accountId) {
    const v = await getData('textmarkers', accountId);
    return v ? (v.markers || v.textMarkers || []) : [];
}

async function saveMarkers(accountId, markers) {
    await putData('markers', accountId, { accountId, markers: markers || [] });
}
async function loadMarkers(accountId) {
    const v = await getData('markers', accountId);
    return v ? (v.markers || []) : [];
}

// ---------- 存档 ----------
function generateArchiveId() {
    return 'archive_' + Math.random().toString(36).slice(2, 11) + Date.now().toString(36);
}

async function saveArchive(accountId, name, iconDataUrl, mapDataUrl, markers, textMarkers) {
    const archiveId = generateArchiveId();
    const now = Date.now();
    const markersArr = markers || [];
    const textMarkersArr = textMarkers || [];
    const archive = {
        archiveId, accountId, name,
        iconDataUrl: iconDataUrl || null,
        mapDataUrl,
        markers: markersArr,
        textMarkers: textMarkersArr,
        markersData: markersArr,
        textMarkersData: textMarkersArr,
        createdAt: now,
        updatedAt: now,
    };
    await putData('archives', archiveId, archive);
    return archive;
}

async function getUserArchives(accountId) {
    const all = await listData('archives');
    const list = Object.values(all).filter(a => a && a.accountId === accountId);
    return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function getArchive(archiveId) {
    return await getData('archives', archiveId);
}

async function updateArchive(archiveId, updates) {
    const archive = await getArchive(archiveId);
    if (!archive) throw new Error('存档不存在');

    const patch = Object.assign({}, updates);
    if ('markersData' in patch || 'markers' in patch) {
        const m = patch.markersData || patch.markers || [];
        patch.markers = m; patch.markersData = m;
    }
    if ('textMarkersData' in patch || 'textMarkers' in patch) {
        const t = patch.textMarkersData || patch.textMarkers || [];
        patch.textMarkers = t; patch.textMarkersData = t;
    }
    const merged = Object.assign({}, archive, patch, { updatedAt: Date.now() });
    await putData('archives', archiveId, merged);
    return merged;
}

async function deleteArchive(archiveId) {
    await delData('archives', archiveId);
}

async function duplicateArchive(archiveId, newName) {
    const archive = await getArchive(archiveId);
    if (!archive) throw new Error('存档不存在');

    const markers = JSON.parse(JSON.stringify(archive.markersData || archive.markers || []));
    const textMarkers = JSON.parse(JSON.stringify(archive.textMarkersData || archive.textMarkers || []));
    const now = Date.now();
    const newArchive = {
        archiveId: generateArchiveId(),
        accountId: archive.accountId,
        name: newName || ((archive.name || '未命名存档') + ' 副本'),
        mapDataUrl: archive.mapDataUrl,
        markers, textMarkers,
        markersData: markers,
        textMarkersData: textMarkers,
        createdAt: now, updatedAt: now,
        iconDataUrl: archive.iconDataUrl,
    };
    await putData('archives', newArchive.archiveId, newArchive);
    return newArchive;
}

// ========== 导出（签名与旧版完全一致） ==========
export {
    openDB,
    getDB,
    registerUser,
    sendEmailCode,
    resetPassword,
    loginByEmail,
    loginByUsername,
    recoverPassword,
    changePassword,
    deleteAccount,
    saveDraft,
    loadDraft,
    saveTextMarkers,
    loadTextMarkers,
    saveMarkers,
    loadMarkers,
    saveArchive,
    getUserArchives,
    getArchive,
    updateArchive,
    deleteArchive,
    duplicateArchive,
};
