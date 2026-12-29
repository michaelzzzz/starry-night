/* 繁星 主窗口渲染进程脚本（精简对标 ToDesk 三栏架构）
 * 只通过 window.starryNight（app-preload）与主进程通信。
 * 在普通浏览器中直接打开 index.html 时，注入内存 mock 便于预览。
 */
(function () {
  'use strict';

  /* ======================= 图标（内联 SVG） ======================= */
  const S = (body, extra) => '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"' + (extra || '') + '>' + body + '</svg>';
  const F = (body) => '<svg class="ic" viewBox="0 0 24 24" fill="currentColor">' + body + '</svg>';
  const ICONS = {
    logo: '<svg class="ic" viewBox="0 0 64 64"><defs><linearGradient id="snBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0B132B"/><stop offset="100%" stop-color="#1A2B5F"/></linearGradient><linearGradient id="snArc" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#5CE1E6"/><stop offset="50%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="#FFD166"/></linearGradient></defs><rect x="2" y="2" width="60" height="60" rx="15" fill="url(#snBg)" stroke="#5CE1E6" stroke-opacity="0.35" stroke-width="1.5"/><path d="M 12 44 Q 32 23 52 44" fill="none" stroke="url(#snArc)" stroke-width="3.2" stroke-linecap="round"/><path d="M 21 18 L 22.5 23 L 27.5 24.5 L 22.5 26 L 21 31 L 19.5 26 L 14.5 24.5 L 19.5 23 Z" fill="#5CE1E6"/><path d="M 43 17 L 44.3 21.3 L 48.6 22.6 L 44.3 23.9 L 43 28.2 L 41.7 23.9 L 37.4 22.6 L 41.7 21.3 Z" fill="#FFD166"/><circle cx="32" cy="33.5" r="2.2" fill="#FFFFFF"/></svg>',
    updown: S('<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>'),
    devices: S('<rect x="2.5" y="4" width="13" height="10" rx="1.8"/><path d="M6 18h6"/><rect x="17" y="8" width="4.5" height="11" rx="1.2"/>'),
    assist: S('<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M8 20h8M12 16.5V20"/><path d="M9.5 10.2l1.8 1.8 3.4-3.6"/>'),
    star: S('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>'),
    starFill: '<svg class="ic" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
    sessions: S('<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M10.5 8.3v4.4l3.8-2.2z" fill="currentColor"/>'),
    menu: S('<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>'),
    eye: S('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>'),
    eyeOff: S('<path d="M10.6 5.6c.5-.1.9-.1 1.4-.1 6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.6 6.6C4 8.3 2.5 12 2.5 12S6 18.5 12 18.5c1.8 0 3.3-.5 4.6-1.3"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3.5 3.5l17 17"/>'),
    gear: S('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
    timer: S('<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5M9.5 2.5h5"/>'),
    refresh: S('<path d="M20 11a8 8 0 0 0-14.7-4.3L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.7 4.3l1.3-1.8"/><path d="M20 20v-4.5h-4.5"/>'),
    lock: S('<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'),
    shield: S('<path d="M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6z"/><path d="M9 12l2.2 2.2L15.5 10"/>'),
    check: S('<path d="M5 12.5l4.5 4.5L19 7.5"/>', ' stroke-width="2.2"'),
    checkCircle: S('<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.2 9.6"/>'),
    errorCircle: S('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.3v.2"/>'),
    info: S('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.7v.2"/>'),
    warn: S('<path d="M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4.5M12 17.2v.2"/>'),
    more: F('<circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/>'),
    search: S('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/>'),
    close: S('<path d="M6 6l12 12M18 6L6 18"/>'),
    winMin: S('<path d="M5 12h14"/>'),
    winMax: S('<rect x="5" y="5" width="14" height="14" rx="1.5"/>'),
    winRestore: S('<rect x="5" y="8" width="11" height="11" rx="1.5"/><path d="M8 8V6a1.5 1.5 0 0 1 1.5-1.5H18A1.5 1.5 0 0 1 19.5 6v8.5A1.5 1.5 0 0 1 18 16h-2"/>'),
    winClose: S('<path d="M6 6l12 12M18 6L6 18"/>'),
    download: S('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>'),
    edit: S('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
    trash: S('<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10 11v5.5M14 11v5.5"/>'),
    copy: S('<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>'),
    link: S('<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>'),
    power: S('<path d="M12 3.5v8"/><path d="M6.6 6.8a7.5 7.5 0 1 0 10.8 0"/>'),
    settings: S('<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"/><circle cx="15" cy="6.5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17.5" r="2"/>'),
    arrowIn: S('<path d="M14 4h4.5a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5H14"/><path d="M4 12h11M11 8l4 4-4 4"/>'),
    arrowOut: S('<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M10 12.5l4-4M10.5 8.5H14V12"/>'),
    mac: F('<path d="M16.37 12.6c-.02-2.1 1.72-3.12 1.8-3.17-.98-1.43-2.5-1.63-3.04-1.65-1.29-.13-2.52.76-3.18.76-.66 0-1.67-.74-2.75-.72-1.41.02-2.72.82-3.45 2.09-1.47 2.55-.38 6.33 1.06 8.4.7 1.01 1.53 2.15 2.63 2.11 1.06-.04 1.46-.68 2.73-.68 1.28 0 1.64.68 2.75.66 1.14-.02 1.86-1.03 2.55-2.05.8-1.17 1.13-2.31 1.15-2.37-.03-.01-2.21-.85-2.25-3.38zM14.3 6.43c.58-.71.98-1.69.87-2.67-.84.03-1.86.56-2.46 1.27-.54.62-1.01 1.62-.89 2.58.94.07 1.9-.48 2.48-1.18z"/>'),
    win: F('<path d="M3 5.4l7.4-1v7.1H3zM11.3 4.3L21 3v8.5h-9.7zM3 12.4h7.4v7.2L3 18.6zM11.3 12.4H21V21l-9.7-1.3z"/>'),
    linux: S('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M7 9l2.5 2L7 13M12 13h4M9 20h6"/>'),
    emptyDevices: '<svg viewBox="0 0 120 96" fill="none"><ellipse cx="60" cy="86" rx="44" ry="5" fill="rgba(92,225,230,0.08)"/><rect x="18" y="14" width="62" height="44" rx="6" fill="rgba(15,23,48,0.85)" stroke="rgba(92,225,230,0.3)" stroke-width="2"/><rect x="24" y="20" width="50" height="32" rx="3" fill="rgba(7,12,28,0.9)"/><path d="M38 66h22M49 58v8" stroke="rgba(92,225,230,0.3)" stroke-width="2" stroke-linecap="round"/><rect x="66" y="34" width="38" height="28" rx="5" fill="rgba(56,189,248,0.16)" stroke="#38bdf8" stroke-width="2"/><path d="M78 72h14M85 62v10" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/><path d="M78 48h14" stroke="#5ce1e6" stroke-width="2" stroke-linecap="round" stroke-dasharray="2 4"/></svg>',
    emptyStar: '<svg viewBox="0 0 120 96" fill="none"><ellipse cx="60" cy="86" rx="40" ry="5" fill="rgba(255,209,102,0.08)"/><path d="M60 12l11 22.3 24.6 3.6-17.8 17.3 4.2 24.5L60 68.1 38 79.7l4.2-24.5-17.8-17.3L49 34.3z" fill="rgba(255,209,102,0.14)" stroke="#ffd166" stroke-width="2.4" stroke-linejoin="round"/><circle cx="96" cy="18" r="3" fill="#ffd166"/><circle cx="22" cy="26" r="2" fill="#5ce1e6"/></svg>',
    emptySearch: '<svg viewBox="0 0 120 96" fill="none"><ellipse cx="60" cy="86" rx="40" ry="5" fill="rgba(92,225,230,0.08)"/><circle cx="54" cy="42" r="24" fill="rgba(15,23,48,0.85)" stroke="rgba(92,225,230,0.35)" stroke-width="2.4"/><path d="M71 59l16 16" stroke="rgba(92,225,230,0.35)" stroke-width="5" stroke-linecap="round"/><path d="M46 42h16" stroke="#8fa3c8" stroke-width="2.4" stroke-linecap="round"/></svg>'
  };

  function ic(name) { return ICONS[name] || ''; }
  function platIcon(p) { return p === 'mac' ? ICONS.mac : p === 'win' ? ICONS.win : ICONS.linux; }
  function platName(p) { return p === 'mac' ? 'macOS' : p === 'win' ? 'Windows' : p === 'linux' ? 'Linux' : '未知系统'; }

  /* ======================= 浏览器预览 mock ======================= */
  function createMock() {
    const qs = new URLSearchParams(location.search);
    const ua = navigator.userAgent || '';
    const platform = qs.get('platform') || (/Mac/i.test(ua) ? 'mac' : /Win/i.test(ua) ? 'win' : 'linux');
    const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const genCode = () => { let s = ''; for (let i = 0; i < 8; i++) s += CHARS[Math.floor(Math.random() * CHARS.length)]; return s; };
    const now = Date.now();
    const H = 3600e3;
    let fixedPassword = '';
    let screenPerm = qs.get('perm') === 'denied' ? 'denied' : 'granted';
    let accessPerm = qs.get('perm') !== 'denied';
    const state = {
      deviceId: null,
      deviceName: platform === 'mac' ? 'MacBook Pro' : platform === 'win' ? 'DESKTOP-WIN' : 'linux-pc',
      platform,
      online: false,
      serverUrl: 'wss://desk.prompt2app.dev',
      serverSecure: true,
      allowRemote: qs.get('allow') !== '0',
      verifyMode: 'temp',
      tempCode: 'LR7BWUPQ',
      hasFixedPassword: false,
      refreshAfterSession: true,
      requireConfirm: false,
      launchAtLogin: false,
      defaultQuality: 'balanced',
      overlayShow: true,
      updateAutoCheck: true,
      activeSessions: qs.get('sessions') === '1' ? [
        { connId: 'mock-1', role: 'controller', peerId: '612408337', peerName: '办公室台式机', startedAt: now - 754e3 }
      ] : [],
      version: '1.0.0'
    };
    let devices = qs.get('empty') === '1' ? [] : [
      { id: '612408337', name: 'DESKTOP-WORK', platform: 'win', remark: '办公室台式机', favorite: true, lastConnectedAt: now - 2 * H, online: true },
      { id: '508113920', name: 'MacBook Air', platform: 'mac', remark: '', favorite: true, lastConnectedAt: now - 26 * H, online: true },
      { id: '730256481', name: 'MEETING-3F', platform: 'win', remark: '三楼会议室', favorite: false, lastConnectedAt: now - 3 * 24 * H, online: false }
    ];
    const listeners = new Set();
    const updateListeners = new Set();
    let skippedVersion = '';
    const emit = () => { const s = JSON.parse(JSON.stringify(state)); listeners.forEach((cb) => cb(s)); };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms || 40));
    if (qs.get('offline') !== '1') setTimeout(() => { state.deviceId = '835948575'; state.online = true; emit(); }, 250);
    else state.deviceId = '835948575';

    return {
      platform,
      __mock: true,
      async getState() { await wait(20); return JSON.parse(JSON.stringify(state)); },
      onState(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      async setAllowRemote(v) { await wait(); state.allowRemote = !!v; emit(); },
      async setVerifyMode(m) { await wait(); if (['temp', 'fixed', 'both'].includes(m)) state.verifyMode = m; emit(); },
      async refreshTempCode() { await wait(); state.tempCode = genCode(); emit(); },
      async setFixedPassword(pw) {
        await wait();
        if (typeof pw !== 'string') return { ok: false, error: '参数无效' };
        if (pw === '') { fixedPassword = ''; state.hasFixedPassword = false; emit(); return { ok: true }; }
        if (pw.length < 6 || pw.length > 32) return { ok: false, error: '固定密码需为 6-32 位' };
        fixedPassword = pw; state.hasFixedPassword = true; emit();
        return { ok: true };
      },
      async setSettings(p) {
        await wait();
        ['deviceName', 'refreshAfterSession', 'requireConfirm', 'serverUrl', 'launchAtLogin', 'defaultQuality', 'overlayShow', 'updateAutoCheck'].forEach((k) => { if (p && k in p) state[k] = p[k]; });
        emit();
      },
      async connect(targetId) {
        await wait(120);
        const id = String(targetId || '').replace(/\s+/g, '');
        if (!/^\d{9}$/.test(id)) return { ok: false, error: '设备代码应为 9 位数字' };
        if (id === state.deviceId) return { ok: false, error: '不能连接本机' };
        return { ok: true };
      },
      async getDevices() { await wait(20); return JSON.parse(JSON.stringify(devices)); },
      async setDeviceFavorite(id, v) { await wait(); const d = devices.find((x) => x.id === id); if (d) d.favorite = !!v; },
      async setDeviceRemark(id, r) { await wait(); const d = devices.find((x) => x.id === id); if (d) d.remark = String(r || ''); },
      async removeDevice(id) { await wait(); devices = devices.filter((x) => x.id !== id); },
      async clearDevicePassword(id) { await wait(); const d = devices.find((x) => x.id === id); if (d) d.savedPassword = false; },
      async copyText(t) { try { await navigator.clipboard.writeText(t); } catch (e) { /* ignore */ } },
      async openExternal(url) { if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener'); },
      async checkPermissions() {
        await wait();
        if (platform !== 'mac') return { screen: 'granted', accessibility: true, captureOk: true };
        return { screen: screenPerm, accessibility: accessPerm };
      },
      async openPermissionSettings(kind) {
        await wait();
        if (kind === 'screen') screenPerm = 'granted';
        if (kind === 'accessibility') accessPerm = true;
      },
      async getServiceStatus() {
        await wait();
        return { supported: platform === 'win', available: false, installed: false, exeFound: true };
      },
      async installService() {
        await wait(250);
        return { ok: true, status: { supported: true, available: true, installed: true, exeFound: true, version: '3', sas: true } };
      },
      async getUpdate() { return null; },
      async checkUpdate() {
        await wait(300);
        const res = { status: 'latest', info: null, current: state.version, manual: true };
        updateListeners.forEach((cb) => cb(res));
        return res;
      },
      async skipUpdate(v) { skippedVersion = String(v); },
      async openUpdate() {},
      onUpdate(cb) { updateListeners.add(cb); return () => updateListeners.delete(cb); }
    };
  }

  if (!window.starryNight) window.starryNight = createMock();
  const api = window.starryNight;
  const QS = new URLSearchParams(location.search);

  /* ======================= 工具函数 ======================= */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
  function fmtId(id) {
    const d = String(id || '').replace(/\D/g, '');
    return d.replace(/(\d{3})(?=\d)/g, '$1 ');
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function relTime(ts) {
    if (!ts) return '从未连接';
    const diff = Date.now() - ts;
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
    if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
    if (diff < 2 * 86400e3) return '昨天';
    if (diff < 30 * 86400e3) return Math.floor(diff / 86400e3) + ' 天前';
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function duration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return pad2(Math.floor(s / 3600)) + ':' + pad2(Math.floor((s % 3600) / 60)) + ':' + pad2(s % 60);
  }
  function deviceTitle(d) { return d.remark || d.name || ('设备 ' + fmtId(d.id)); }
  function errText(r, fallback) { return (r && r.error) ? String(r.error) : fallback; }
  const FAIL = { failed: true };
  async function safe(promise, failMsg) {
    try { return await promise; } catch (e) { console.error(e); toast(failMsg || ('操作失败：' + (e && e.message ? e.message : e)), 'err'); return FAIL; }
  }
  function fillIcons(root) {
    $$('[data-icon]', root).forEach((n) => { if (!n.firstElementChild) n.innerHTML = ic(n.getAttribute('data-icon')); });
  }

  /* ======================= Toast ======================= */
  function toast(msg, type) {
    type = type || 'ok';
    const iconName = type === 'err' ? 'errorCircle' : type === 'info' ? 'info' : 'checkCircle';
    const t = el('<div class="toast ' + type + '">' + ic(iconName) + '<span>' + esc(msg) + '</span></div>');
    const layer = $('#toast-layer');
    layer.appendChild(t);
    while (layer.children.length > 3) layer.removeChild(layer.firstChild);
    setTimeout(() => { t.classList.add('leave'); setTimeout(() => t.remove(), 220); }, type === 'err' ? 3200 : 2000);
    return t;
  }

  /* ======================= 弹出层 ======================= */
  let currentPop = null;
  function closePopover() {
    if (!currentPop) return;
    const p = currentPop;
    currentPop = null;
    if (p.anchor) p.anchor.classList.remove('open');
    if (p.timer) clearInterval(p.timer);
    p.node.remove();
    if (p.onClose) p.onClose();
  }
  function openPopover(anchor, node, opts) {
    opts = opts || {};
    if (currentPop && currentPop.anchor === anchor) { closePopover(); return null; }
    closePopover();
    node.classList.add('popover');
    $('#popover-layer').appendChild(node);
    const r = anchor.getBoundingClientRect();
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    let left = opts.align === 'right' ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    node.style.left = left + 'px';
    node.style.top = top + 'px';
    anchor.classList.add('open');
    currentPop = { node, anchor, onClose: opts.onClose, timer: null };
    return currentPop;
  }
  document.addEventListener('mousedown', (e) => {
    if (!currentPop) return;
    if (currentPop.node.contains(e.target) || currentPop.anchor.contains(e.target)) return;
    closePopover();
  }, true);
  window.addEventListener('resize', closePopover);

  function buildMenu(items, extraClass) {
    const root = el('<div class="menu ' + (extraClass || '') + '"></div>');
    items.forEach((it) => {
      if (it.sep) { root.appendChild(el('<div class="menu-sep"></div>')); return; }
      if (it.title) { root.appendChild(el('<div class="menu-title">' + esc(it.title) + '</div>')); return; }
      if (it.note) { root.appendChild(el('<div class="menu-note">' + esc(it.note) + '</div>')); return; }
      if (it.toggle) {
        const row = el('<label class="menu-item toggle"><span class="mi-icon">' + ic(it.icon) + '</span><span class="mi-text">' + esc(it.text) +
          '</span><span class="switch small"><input type="checkbox"' + (it.toggle.value ? ' checked' : '') + '><span class="slider"></span></span></label>');
        const cb = $('input', row);
        cb.addEventListener('change', () => it.toggle.onChange(cb.checked));
        root.appendChild(row);
        return;
      }
      const b = el('<button class="menu-item' + (it.danger ? ' danger' : '') + '" type="button">' +
        (it.icon !== undefined ? '<span class="mi-icon">' + ic(it.icon) + '</span>' : '') +
        '<span class="mi-text">' + esc(it.text) + '</span>' +
        (it.checked !== undefined ? '<span class="mi-check">' + (it.checked ? ic('check') : '') + '</span>' : '') + '</button>');
      b.addEventListener('click', () => { if (!it.keepOpen) closePopover(); it.onClick && it.onClick(); });
      root.appendChild(b);
    });
    return root;
  }

  /* ======================= 对话框 ======================= */
  const modalStack = [];
  function openModal(opts) {
    closePopover();
    const mask = el('<div class="modal-mask"><div class="modal' + (opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><h3>' + esc(opts.title || '') + '</h3><button class="icon-btn modal-x" type="button" title="关闭">' + ic('close') + '</button></div>' +
      '<div class="modal-body"></div><div class="modal-foot"></div></div></div>');
    const body = $('.modal-body', mask);
    if (typeof opts.body === 'string') body.innerHTML = opts.body; else if (opts.body) body.appendChild(opts.body);
    const foot = $('.modal-foot', mask);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      const i = modalStack.indexOf(close);
      if (i >= 0) modalStack.splice(i, 1);
      mask.remove();
      if (opts.onClose) opts.onClose();
    };
    const left = (opts.actions || []).filter((a) => a.left);
    const right = (opts.actions || []).filter((a) => !a.left);
    left.concat([{ spacer: true }]).concat(right).forEach((a) => {
      if (a.spacer) { foot.appendChild(el('<span class="spacer"></span>')); return; }
      const cls = a.kind === 'primary' ? 'btn btn-primary' : a.kind === 'danger' ? 'btn btn-danger-fill' : a.kind === 'link-danger' ? 'btn btn-danger' : 'btn';
      const b = el('<button class="' + cls + '" type="button">' + esc(a.text) + '</button>');
      if (a.id) b.id = a.id;
      b.addEventListener('click', async () => {
        if (!a.onClick) { close(); return; }
        b.disabled = true;
        try {
          const keep = await a.onClick(close);
          if (keep !== false) close();
        } finally { b.disabled = false; }
      });
      foot.appendChild(b);
    });
    $('.modal-x', mask).addEventListener('click', close);
    mask.addEventListener('mousedown', (e) => { if (e.target === mask) mask.dataset.down = '1'; });
    mask.addEventListener('mouseup', (e) => { if (e.target === mask && mask.dataset.down === '1') close(); mask.dataset.down = ''; });
    $('#modal-layer').appendChild(mask);
    modalStack.push(close);
    const first = $('input', body);
    if (first) setTimeout(() => { first.focus(); first.select && first.select(); }, 30);
    return { close, root: mask, body };
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (currentPop) { closePopover(); return; }
    if (modalStack.length) modalStack[modalStack.length - 1]();
  });

  /* ======================= 状态 ======================= */
  let state = null;
  let devices = [];
  let perms = null;
  let svcStatus = null;
  let page = 'assist';
  let deviceFilter = 'all'; // 'all' | 'fav'
  let deviceQuery = '';
  let codeVisible = true;
  let pendingVerifyMode = null;
  let editingName = false;
  let editingServer = false;
  let lastSessionIds = null;

  const VERIFY_LABEL = { temp: '仅使用临时验证码', fixed: '仅使用固定密码', both: '临时验证码和固定密码' };
  const QUALITY_LABEL = { smooth: '流畅', balanced: '高清', hd: '超清', original: '原画' };
  const PAGE_TITLE = { assist: '远程控制', devices: '设备列表', settings: '高级设置' };

  /* ======================= 页面切换 ======================= */
  function setPage(p) {
    if (p === 'all') { p = 'devices'; deviceFilter = 'all'; }
    else if (p === 'fav') { p = 'devices'; deviceFilter = 'fav'; }
    else if (p === 'local') { p = 'settings'; }
    if (!PAGE_TITLE[p]) p = 'assist';
    page = p;
    closePopover();
    $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.page === p));
    $$('.page').forEach((n) => n.classList.toggle('active', n.id === 'page-' + p));
    $('#page-title').textContent = PAGE_TITLE[p];
    $('#content').scrollTop = 0;
    if (p === 'devices') { updateFilterUi(); loadDevices(); }
    if (p === 'settings') { checkServiceStatus(); if (((state && state.platform) || api.platform) === 'mac') checkPerms(); renderSettings(); }
    if (p === 'assist') renderRecent();
  }

  /* ======================= 数据加载 ======================= */
  async function loadDevices() {
    try {
      const list = await api.getDevices();
      devices = Array.isArray(list) ? list : [];
    } catch (e) { console.error(e); devices = []; }
    renderDevicePage();
    renderRecent();
  }

  async function checkPerms(opts) {
    try { perms = await api.checkPermissions(opts); } catch (e) { console.error(e); perms = null; }
    renderPermBanner();
    renderNavAlert();
    if (page === 'settings') renderSettings();
    return perms;
  }

  async function checkServiceStatus() {
    if (typeof api.getServiceStatus !== 'function') return null;
    try { svcStatus = await api.getServiceStatus(); } catch (e) { console.error(e); svcStatus = null; }
    renderServiceBanner();
    renderNavAlert();
    if (page === 'settings') renderSettings();
    return svcStatus;
  }

  async function enableServiceMode(btn) {
    if (typeof api.installService !== 'function') return;
    if (btn) { btn.disabled = true; btn.textContent = '正在启用…'; }
    toast('请在弹出的系统授权框中点击「是」以启用系统服务', 'info');
    try {
      const r = await api.installService();
      if (r && r.ok) {
        svcStatus = r.status || await checkServiceStatus();
        renderServiceBanner();
        renderNavAlert();
        if (page === 'settings') renderSettings();
        toast('系统服务已启动，现已支持锁屏/UAC 远控与 Ctrl+Alt+Del');
      } else {
        toast(errText(r, '启用系统服务失败，请以管理员身份运行安装程序'), 'err');
        await checkServiceStatus();
      }
    } catch (e) {
      toast('启用系统服务失败：' + ((e && e.message) || e), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '一键启用服务模式'; }
    }
  }

  function needsAttention() {
    const platform = (state && state.platform) || api.platform;
    if (!state || !state.allowRemote) return false;
    if (platform === 'mac' && perms && (perms.screen !== 'granted' || !perms.accessibility)) return true;
    if (platform === 'win' && svcStatus && svcStatus.supported && !svcStatus.available) return true;
    return false;
  }

  function renderNavAlert() {
    const dot = $('#nav-settings-dot');
    if (dot) dot.classList.toggle('hidden', !needsAttention());
  }

  function renderServiceBanner() {
    const b = $('#service-banner');
    if (!b) return;
    const platform = (state && state.platform) || api.platform;
    const need = platform === 'win' && state && state.allowRemote && svcStatus && svcStatus.supported && !svcStatus.available;
    b.classList.toggle('hidden', !need);
    if (!need) return;
    const btn = $('#service-btn-install');
    if (btn) btn.classList.toggle('hidden', !svcStatus.exeFound);
    const desc = $('#service-banner-desc');
    if (desc) {
      desc.textContent = svcStatus.exeFound
        ? '启用系统服务后，对方在锁屏界面、UAC 授权框及管理员窗口下均可正常操作键盘鼠标，并支持发送 Ctrl+Alt+Del 与 DXGI 高速采集。'
        : '当前安装包未附带系统服务程序，锁屏/UAC 下无法远程操作。请下载安装最新完整版繁星客户端。';
    }
  }

  function onState(s) {
    if (!s) return;
    const prev = state;
    state = s;
    trackSessions(prev, s);
    renderAll();
    if (prev && prev.allowRemote !== s.allowRemote && s.allowRemote) {
      const platform = s.platform || api.platform;
      if (platform === 'mac') checkPerms();
      else if (platform === 'win') checkServiceStatus();
    }
  }

  function trackSessions(prev, s) {
    const list = Array.isArray(s.activeSessions) ? s.activeSessions : [];
    const ids = new Set(list.map((x) => x.connId));
    if (lastSessionIds === null) { lastSessionIds = new Map(list.map((x) => [x.connId, x])); return; }
    let needRefreshDevices = false;
    list.forEach((x) => {
      if (lastSessionIds.has(x.connId)) return;
      const who = (x.peerName ? x.peerName + '（' + fmtId(x.peerId) + '）' : fmtId(x.peerId));
      if (x.role === 'host') toast('设备 ' + who + ' 正在远程控制本机', 'info');
      else needRefreshDevices = true;
    });
    lastSessionIds.forEach((x, id) => {
      if (ids.has(id)) return;
      if (x.role === 'controller') needRefreshDevices = true;
    });
    lastSessionIds = new Map(list.map((x) => [x.connId, x]));
    if (needRefreshDevices) loadDevices();
  }

  /* ======================= 渲染 ======================= */
  function renderAll() {
    if (!state) return;
    renderSidebar();
    renderAssist();
    renderSessionPill();
    renderPermBanner();
    renderServiceBanner();
    renderNavAlert();
    if (page === 'settings' && !editingName && !editingServer) renderSettings();
  }

  function renderSidebar() {
    const dot = $('#foot-dot');
    dot.className = 'status-dot' + (state.online ? ' on' : '');
    const foot = $('#foot-status');
    const enc = state.serverSecure ? ' · 加密' : state.serverInsecure ? ' · 明文' : '';
    foot.textContent = (state.online ? '已连接服务器' : '连接服务器中…') + enc;
    foot.title = state.serverSecure ? '信令经 wss://（TLS）加密传输' : state.serverInsecure ? 'ws:// 是明文连接，建议改用 wss://' : '';
    $('#foot-version').textContent = state.version ? 'v' + state.version : '';
  }

  function renderSessionPill() {
    const list = state && Array.isArray(state.activeSessions) ? state.activeSessions : [];
    const pill = $('#btn-sessions');
    if (!pill) return;
    pill.classList.toggle('hidden', list.length === 0);
    if (list.length > 0) {
      $('#session-pill-text').textContent = list.length + ' 个进行中';
    }
  }

  function renderAssist() {
    const s = state;
    $('#sw-allow').checked = !!s.allowRemote;
    $('#self-body').classList.toggle('disabled', !s.allowRemote);
    const chip = $('#self-device-name');
    if (chip) chip.textContent = s.deviceName || '';

    const idEl = $('#self-id');
    const copyBtn = $('#btn-copy-id');
    if (s.online && s.deviceId) {
      idEl.textContent = fmtId(s.deviceId);
      idEl.classList.remove('muted');
      if (copyBtn) copyBtn.disabled = false;
    } else {
      idEl.textContent = '连接服务器中…';
      idEl.classList.add('muted');
      if (copyBtn) copyBtn.disabled = true;
    }

    $('#verify-label').textContent = VERIFY_LABEL[s.verifyMode] || VERIFY_LABEL.temp;

    const codeEl = $('#self-code');
    const eye = $('#btn-eye');
    const usesTemp = s.verifyMode !== 'fixed';
    eye.classList.toggle('hidden', !usesTemp);
    if (usesTemp) {
      codeEl.textContent = codeVisible ? (s.tempCode || '--------') : '••••••••';
      codeEl.classList.toggle('masked', !codeVisible);
      codeEl.classList.remove('muted');
      eye.innerHTML = ic(codeVisible ? 'eye' : 'eyeOff');
      eye.title = codeVisible ? '隐藏验证码' : '显示验证码';
    } else {
      codeEl.textContent = s.hasFixedPassword ? '已设置固定密码' : '未设置固定密码';
      codeEl.classList.add('muted');
      codeEl.classList.remove('masked');
    }

    let hint;
    if (s.verifyMode === 'fixed') hint = s.hasFixedPassword ? '对方需输入你设置的固定密码连接' : '请点击右侧齿轮设置固定密码';
    else {
      hint = s.refreshAfterSession ? '每次远控结束自动刷新' : '验证码不自动刷新，可随时手动刷新';
      if (s.verifyMode === 'both') hint += s.hasFixedPassword ? ' · 支持固定密码' : ' · 尚未设置固定密码';
    }
    if (s.requireConfirm) hint += ' · 需本机确认';
    if (s.hostLockedUntil && s.hostLockedUntil > Date.now()) {
      const t = new Date(s.hostLockedUntil);
      hint = '验证失败过多，暂停连接至 ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ' · ' + hint;
    }
    $('#code-hint').textContent = hint;
    $('#btn-share').disabled = !s.deviceId;
    updateConnectBtn();
  }

  function renderPermBanner() {
    const b = $('#perm-banner');
    const platform = (state && state.platform) || api.platform;
    const need = platform === 'mac' && state && state.allowRemote && perms &&
      (perms.screen !== 'granted' || !perms.accessibility);
    b.classList.toggle('hidden', !need);
    if (!need) return;
    const noScreen = perms.screen !== 'granted';
    const noAccess = !perms.accessibility;
    $('#perm-btn-screen').classList.toggle('hidden', !noScreen);
    $('#perm-btn-access').classList.toggle('hidden', !noAccess);
    const parts = [];
    if (noScreen) parts.push('「屏幕录制」');
    if (noAccess) parts.push('「辅助功能」');
    $('#perm-banner-desc').textContent = '请在系统设置中为繁星开启' + parts.join('和') + '权限，授权后可能需要重启应用。';
  }

  /* ---------- 最近连接 ---------- */
  function sortedRecent() {
    return devices.filter((d) => d.lastConnectedAt).sort((a, b) => b.lastConnectedAt - a.lastConnectedAt).slice(0, 6);
  }
  function renderRecent() {
    const list = $('#recent-list');
    const items = sortedRecent();
    list.innerHTML = '';
    if (!items.length) {
      list.appendChild(el('<div class="recent-empty">暂无历史连接记录，输入对方设备代码即可快速连接</div>'));
      $('#recent-more').classList.add('hidden');
      return;
    }
    $('#recent-more').classList.remove('hidden');
    items.forEach((d) => {
      const b = el('<button class="recent-item" type="button" title="连接 ' + esc(fmtId(d.id)) + '">' +
        '<span class="plat ' + esc(d.platform) + '">' + platIcon(d.platform) + '<span class="dot' + (d.online ? ' on' : '') + '"></span></span>' +
        '<span class="r-text"><div class="r-name">' + esc(deviceTitle(d)) + '</div><div class="r-id">' + esc(fmtId(d.id)) + '</div></span></button>');
      b.addEventListener('click', () => { $('#partner-id').value = fmtId(d.id); updateConnectBtn(); doConnect(d.id); });
      list.appendChild(b);
    });
  }

  /* ---------- 设备列表（合并全部与收藏） ---------- */
  function updateFilterUi() {
    $$('#device-filter button').forEach((b) => b.classList.toggle('on', b.dataset.filter === deviceFilter));
  }

  function matchSearch(d, q) {
    if (!q) return true;
    q = q.toLowerCase().replace(/\s+/g, '');
    return [d.name, d.remark, d.id].some((v) => String(v || '').toLowerCase().replace(/\s+/g, '').includes(q));
  }

  function renderDevicePage() {
    const favCount = devices.filter((d) => d.favorite).length;
    $('#nav-devices-count').textContent = devices.length ? String(devices.length) : '';
    const ffc = $('#filter-fav-count');
    if (ffc) ffc.textContent = favCount ? '(' + favCount + ')' : '';

    const grid = $('#grid-devices');
    if (!grid) return;
    const isFav = deviceFilter === 'fav';
    const base = isFav ? devices.filter((d) => d.favorite) : devices.slice();
    base.sort((a, b) => (Number(!!b.favorite) - Number(!!a.favorite)) || (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0));
    const list = base.filter((d) => matchSearch(d, deviceQuery));
    const online = base.filter((d) => d.online).length;
    $('#count-devices').textContent = base.length ? ('共 ' + base.length + ' 台 · ' + online + ' 台在线') : '';
    grid.innerHTML = '';

    if (!base.length) {
      const empty = el('<div class="empty"><div class="empty-art">' + ic(isFav ? 'emptyStar' : 'emptyDevices') + '</div>' +
        '<div class="empty-title">' + (isFav ? '还没有收藏设备' : '暂无设备记录') + '</div>' +
        '<div class="empty-desc">' + (isFav ? '点击设备卡片上的星标即可收藏常用设备' : '连接过的设备会自动保存在这里') + '</div>' +
        '<button class="btn btn-primary" type="button">' + (isFav ? '查看全部设备' : '去连接设备') + '</button></div>');
      $('button', empty).addEventListener('click', () => {
        if (isFav) { deviceFilter = 'all'; updateFilterUi(); renderDevicePage(); }
        else { setPage('assist'); setTimeout(() => $('#partner-id').focus(), 40); }
      });
      grid.appendChild(empty);
      return;
    }
    if (!list.length) {
      grid.appendChild(el('<div class="empty"><div class="empty-art">' + ic('emptySearch') + '</div><div class="empty-title">没有找到匹配的设备</div><div class="empty-desc">试试搜索设备名、备注或设备代码</div></div>'));
      return;
    }
    list.forEach((d) => grid.appendChild(deviceCard(d)));
  }

  function deviceCard(d) {
    const onlineText = d.online === true ? '在线' : d.online === false ? '离线' : '状态未知';
    const card = el('<div class="device-card">' +
      '<div class="dc-top">' +
      '<span class="plat ' + esc(d.platform) + '">' + platIcon(d.platform) + '</span>' +
      '<div class="dc-main"><div class="dc-name" title="' + esc(deviceTitle(d)) + '">' + esc(deviceTitle(d)) + '</div>' +
      '<div class="dc-id">' + esc(fmtId(d.id)) +
      (d.savedPassword ? ' <span class="dc-saved-pw" title="已记住密码，连接时自动验证">' + ic('lock') + '</span>' : '') + '</div>' +
      (d.remark && d.name ? '<div class="dc-sub">' + esc(d.name) + ' · ' + esc(platName(d.platform)) + '</div>' : '<div class="dc-sub">' + esc(platName(d.platform)) + '</div>') +
      '</div>' +
      '<div class="dc-actions">' +
      '<button class="icon-btn star-btn' + (d.favorite ? ' on' : '') + '" type="button" title="' + (d.favorite ? '取消收藏' : '收藏') + '">' + ic(d.favorite ? 'starFill' : 'star') + '</button>' +
      '<button class="icon-btn more-btn" type="button" title="更多">' + ic('more') + '</button>' +
      '</div></div>' +
      '<div class="dc-bottom"><div class="dc-meta"><span class="status-dot ' + (d.online === true ? 'on' : 'off') + '"></span>' + onlineText + ' · ' + esc(relTime(d.lastConnectedAt)) + '</div>' +
      '<button class="btn btn-small btn-primary" type="button">连接</button></div></div>');
    $('.star-btn', card).addEventListener('click', async () => {
      if (await safe(api.setDeviceFavorite(d.id, !d.favorite)) === FAIL) return;
      toast(d.favorite ? '已取消收藏' : '已加入收藏');
      loadDevices();
    });
    $('.more-btn', card).addEventListener('click', (e) => {
      const menu = buildMenu([
        { icon: 'link', text: '立即连接', onClick: () => doConnect(d.id) },
        { icon: 'edit', text: '修改备注', onClick: () => remarkDialog(d) },
        { icon: 'copy', text: '复制设备代码', onClick: async () => { if (await safe(api.copyText(fmtId(d.id))) === FAIL) return; toast('设备代码已复制'); } },
      ].concat(d.savedPassword ? [
        { icon: 'lock', text: '清除保存的密码', onClick: async () => {
          if (await safe(api.clearDevicePassword(d.id)) === FAIL) return;
          toast('已清除保存的密码');
          loadDevices();
        } },
      ] : []).concat([
        { sep: true },
        { icon: 'trash', text: '删除记录', danger: true, onClick: () => removeDialog(d) }
      ]));
      openPopover(e.currentTarget, menu, { align: 'right' });
    });
    $('.dc-bottom .btn', card).addEventListener('click', () => doConnect(d.id));
    card.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) doConnect(d.id); });
    return card;
  }

  function remarkDialog(d) {
    const body = el('<div><div class="form-row"><label>备注名</label><input class="input" maxlength="40" placeholder="例如：办公室台式机"></div>' +
      '<div class="form-help">设备 ' + esc(fmtId(d.id)) + (d.name ? '（' + esc(d.name) + '）' : '') + '，备注仅保存在本机</div></div>');
    const input = $('input', body);
    input.value = d.remark || '';
    const save = async () => {
      if (await safe(api.setDeviceRemark(d.id, input.value.trim())) === FAIL) return;
      toast('备注已保存');
      loadDevices();
    };
    const m = openModal({ title: '修改备注', body, actions: [{ text: '取消' }, { text: '保存', kind: 'primary', onClick: save }] });
    input.addEventListener('keydown', async (e) => { if (e.key === 'Enter' && !e.isComposing) { await save(); m.close(); } });
  }

  function removeDialog(d) {
    openModal({
      title: '删除设备记录',
      body: '<p class="modal-text">确定删除「' + esc(deviceTitle(d)) + '」（' + esc(fmtId(d.id)) + '）吗？之后仍可通过设备代码重新连接。</p>',
      actions: [{ text: '取消' }, {
        text: '删除', kind: 'danger', onClick: async () => {
          if (await safe(api.removeDevice(d.id)) === FAIL) return;
          toast('已删除设备记录');
          loadDevices();
        }
      }]
    });
  }

  /* ---------- 高级设置页（整合本机信息、系统服务、常规设置与关于） ---------- */
  const SOURCE_URL = 'https://github.com/LakeMint/starry-night';
  const UPSTREAM_URL = 'https://github.com/prompt2app/ppdesk';
  const SCREEN_TEXT = { granted: '已授权', denied: '已拒绝', 'not-determined': '未授权', restricted: '受限制', unknown: '未知' };
  function permTag(ok, unknown) {
    if (unknown) return '<span class="tag">未知</span>';
    return ok ? '<span class="tag ok">' + ic('check').replace('class="ic"', 'class="ic" style="width:12px;height:12px"') + '已授权</span>' : '<span class="tag bad">未授权</span>';
  }

  function renderSettings() {
    const root = $('#settings-root');
    if (!root || !state) return;
    const s = state;
    const platform = s.platform || api.platform;
    const sessions = Array.isArray(s.activeSessions) ? s.activeSessions : [];
    const quality = s.defaultQuality || 'balanced';

    let sysRows = '';
    if (platform === 'mac') {
      const sc = perms ? perms.screen : 'unknown';
      const scOk = sc === 'granted';
      sysRows =
        '<li class="info-row"><span class="info-key">屏幕录制</span><span class="info-val">' +
        (perms ? (scOk ? permTag(true) : '<span class="tag bad">' + esc(SCREEN_TEXT[sc] || '未授权') + '</span>') : permTag(false, true)) +
        (perms && !scOk ? '<button class="btn btn-small btn-primary" data-perm="screen" type="button">去授权</button>' : '') +
        '<span class="sub">对方查看本机画面需要</span></span></li>' +
        '<li class="info-row"><span class="info-key">辅助功能</span><span class="info-val">' +
        (perms ? permTag(!!perms.accessibility) : permTag(false, true)) +
        (perms && !perms.accessibility ? '<button class="btn btn-small btn-primary" data-perm="accessibility" type="button">去授权</button>' : '') +
        '<span class="sub">对方操作鼠标键盘需要</span></span></li>';
    } else if (platform === 'win') {
      const svcOk = !!(svcStatus && svcStatus.available);
      const svcTag = !svcStatus ? '<span class="tag">检测中…</span>'
        : svcOk ? '<span class="tag ok">' + ic('check').replace('class="ic"', 'class="ic" style="width:12px;height:12px"') + '已运行（v' + esc(svcStatus.version || '3') + '）</span>'
        : '<span class="tag warn">未启用</span>';
      sysRows =
        '<li class="info-row"><span class="info-key">系统服务模式</span><span class="info-val">' + svcTag +
        (svcStatus && !svcOk && svcStatus.exeFound ? '<button class="btn btn-small btn-primary" id="set-install-svc" type="button">一键启用服务模式</button>' : '') +
        '<span class="sub">' + (svcOk ? '已支持锁屏键鼠操作、UAC 穿透、Ctrl+Alt+Del 与 DXGI 高速采集' : '启用后可穿透锁屏界面、UAC 弹窗及管理员窗口') + '</span></span></li>';
    } else {
      sysRows = '<li class="info-row"><span class="info-key">系统权限</span><span class="info-val">' + permTag(true) + '<span class="sub">当前系统无需额外授权</span></span></li>';
    }

    const sessionsCard = sessions.length ? (
      '<div class="card"><h3 class="section-title">进行中的远程会话</h3>' +
      sessions.map((x) =>
        '<div class="session-line"><span class="tag ' + (x.role === 'host' ? 'warn' : 'ok') + '">' + (x.role === 'host' ? '被控制' : '控制中') + '</span>' +
        '<span>' + esc(x.peerName || '未知设备') + '</span><span class="sub mono">' + esc(fmtId(x.peerId)) + '</span>' +
        '<span class="sub" data-started="' + esc(x.startedAt || '') + '">' + esc(duration(Date.now() - (x.startedAt || Date.now()))) + '</span></div>'
      ).join('') + '</div>'
    ) : '';

    root.innerHTML =
      // 卡片 1：本机信息与系统权限 / 服务模式
      '<div class="card">' +
      '<div class="card-head" style="margin-bottom:10px"><h3 class="section-title" style="margin:0">本机与系统权限</h3>' +
      '<button class="btn btn-small" id="set-recheck" type="button">' + ic('refresh') + '刷新状态</button></div>' +
      '<ul class="info-list">' +
      '<li class="info-row"><span class="info-key">本机名称</span><span class="info-val">' +
      (editingName
        ? '<input class="input input-sm" id="set-name-input" maxlength="40"><button class="btn btn-small btn-primary" id="set-name-save" type="button">保存</button><button class="btn btn-small" id="set-name-cancel" type="button">取消</button>'
        : '<strong>' + esc(s.deviceName || '未命名设备') + '</strong><button class="icon-btn" id="set-name-edit" type="button" title="修改设备名称">' + ic('edit') + '</button><span class="sub">' + esc(platName(platform)) + ' · ID ' + esc(s.deviceId ? fmtId(s.deviceId) : '分配中…') + '</span>') +
      '</span></li>' +
      sysRows +
      '</ul></div>' +

      sessionsCard +

      // 卡片 2：画质、安全与常规设置
      '<div class="card">' +
      '<h3 class="section-title">远程控制与常规设置</h3>' +
      '<ul class="info-list">' +
      '<li class="info-row"><span class="info-key">默认画质</span><span class="info-val">' +
      '<div class="segmented" id="set-quality">' +
      ['smooth', 'balanced', 'hd', 'original'].map((q) => '<button type="button" class="' + (quality === q ? 'on' : '') + '" data-q="' + q + '">' + QUALITY_LABEL[q] + '</button>').join('') +
      '</div><span class="sub">VP8 60帧优先，兼顾超低延迟与高清像素</span></span></li>' +

      '<li class="info-row"><span class="info-key">固定密码</span><span class="info-val">' +
      (s.hasFixedPassword ? '<span class="tag ok">已设置</span>' : '<span class="tag">未设置</span>') +
      '<button class="btn btn-small" id="set-fixed-pw" type="button">' + (s.hasFixedPassword ? '修改 / 清除' : '设置固定密码') + '</button>' +
      '<span class="sub">适合无人值守远程连接自己的设备</span></span></li>' +

      '<li class="info-row"><span class="info-key">远控后刷新码</span><span class="info-val">' +
      '<span class="switch small"><input type="checkbox" id="set-refresh"' + (s.refreshAfterSession ? ' checked' : '') + '><span class="slider"></span></span>' +
      '<span class="sub">每次远程协助结束后自动更换临时验证码</span></span></li>' +

      '<li class="info-row"><span class="info-key">本机确认</span><span class="info-val">' +
      '<span class="switch small"><input type="checkbox" id="set-confirm"' + (s.requireConfirm ? ' checked' : '') + '><span class="slider"></span></span>' +
      '<span class="sub">验证通过后仍需本机点击「允许」才开始控制</span></span></li>' +

      '<li class="info-row"><span class="info-key">开机自动启动</span><span class="info-val">' +
      '<span class="switch small"><input type="checkbox" id="set-login"' + (s.launchAtLogin ? ' checked' : '') + '><span class="slider"></span></span>' +
      '<span class="sub">登录系统后后台静默运行，随时可被远程连接</span></span></li>' +

      '<li class="info-row"><span class="info-key">远控提示条</span><span class="info-val">' +
      '<span class="switch small"><input type="checkbox" id="set-overlay"' + (s.overlayShow !== false ? ' checked' : '') + '><span class="slider"></span></span>' +
      '<span class="sub">被远程控制时在屏幕顶部显示状态与一键断开条</span></span></li>' +

      '<li class="info-row"><span class="info-key">自动检查更新</span><span class="info-val">' +
      '<span class="switch small"><input type="checkbox" id="set-update"' + (s.updateAutoCheck !== false ? ' checked' : '') + '><span class="slider"></span></span>' +
      (typeof api.checkUpdate === 'function' ? '<button class="btn btn-small" id="set-check-update" type="button">立即检查</button>' : '') +
      '<span class="sub">当前版本 v' + esc(s.version || '1.0.0') + '</span></span></li>' +

      '<li class="info-row"><span class="info-key">信令服务器</span><span class="info-val" style="flex-wrap:wrap">' +
      '<input class="input input-sm" id="set-server" style="width:260px" spellcheck="false" placeholder="wss://..." value="' + esc(s.serverUrl || '') + '"' + (s.serverUrlLocked ? ' disabled' : '') + '>' +
      (s.serverUrlLocked ? '<span class="sub">（环境变量已锁定）</span>' : '<button class="btn btn-small" id="set-server-save" type="button">应用</button>') +
      (s.online ? '<span class="tag ok"><span class="status-dot on"></span>已连接</span>' : '<span class="tag warn"><span class="status-dot"></span>连接中…</span>') +
      (s.serverSecure ? '<span class="tag ok">TLS</span>' : s.serverInsecure ? '<span class="tag warn">明文</span>' : '') +
      '</span></li>' +
      '</ul></div>' +

      // 卡片 3：关于
      '<div class="card"><div class="about-compact">' +
      '<span class="about-logo">' + ic('logo') + '</span>' +
      '<div class="about-meta"><div class="about-name">繁星 Starry Night <span class="sub">v' + esc(s.version || '1.0.0') + '</span></div>' +
      '<div class="about-sub">点对点加密远程桌面 · 开源协议 AGPL-3.0 · 基于 PPDesk 构建</div>' +
      '<div class="about-links"><button type="button" class="link-btn" id="set-link-src">源码仓库</button><span>·</span><button type="button" class="link-btn" id="set-link-up">上游 PPDesk</button></div>' +
      '</div></div></div>';

    // 事件绑定
    if (editingName) {
      const inp = $('#set-name-input', root);
      inp.value = s.deviceName || '';
      inp.focus();
      inp.select();
      const saveName = async () => {
        const v = inp.value.trim();
        if (!v) { inp.classList.add('invalid'); toast('设备名称不能为空', 'err'); return; }
        editingName = false;
        if (await safe(api.setSettings({ deviceName: v })) === FAIL) return;
        toast('设备名称已更新');
        renderSettings();
      };
      $('#set-name-save', root).addEventListener('click', saveName);
      $('#set-name-cancel', root).addEventListener('click', () => { editingName = false; renderSettings(); });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) saveName();
        if (e.key === 'Escape') { e.stopPropagation(); editingName = false; renderSettings(); }
      });
    } else {
      const editBtn = $('#set-name-edit', root);
      if (editBtn) editBtn.addEventListener('click', () => { editingName = true; renderSettings(); });
    }

    $('#set-recheck', root).addEventListener('click', async () => {
      await Promise.all([checkPerms({ deep: true }), checkServiceStatus()]);
      toast('状态已刷新', 'info');
    });
    const instBtn = $('#set-install-svc', root);
    if (instBtn) instBtn.addEventListener('click', () => enableServiceMode(instBtn));
    $$('[data-perm]', root).forEach((b) => b.addEventListener('click', () => openPerm(b.dataset.perm)));

    $('#set-quality', root).addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-q]');
      if (!b || b.dataset.q === s.defaultQuality) return;
      if (await safe(api.setSettings({ defaultQuality: b.dataset.q })) === FAIL) return;
      toast('默认画质已切换为「' + QUALITY_LABEL[b.dataset.q] + '」');
    });
    $('#set-fixed-pw', root).addEventListener('click', () => fixedPasswordDialog(false));
    $('#set-refresh', root).addEventListener('change', (e) => safe(api.setSettings({ refreshAfterSession: e.target.checked })));
    $('#set-confirm', root).addEventListener('change', (e) => safe(api.setSettings({ requireConfirm: e.target.checked })));
    $('#set-login', root).addEventListener('change', (e) => safe(api.setSettings({ launchAtLogin: e.target.checked })));
    $('#set-overlay', root).addEventListener('change', async (e) => {
      const ret = await safe(api.setSettings({ overlayShow: e.target.checked }));
      if (ret === FAIL || (ret && ret.ok === false)) {
        e.target.checked = s.overlayShow !== false;
        if (ret && ret.error) toast(ret.error, 'err');
      }
    });
    $('#set-update', root).addEventListener('change', (e) => safe(api.setSettings({ updateAutoCheck: e.target.checked })));
    const chkUpd = $('#set-check-update', root);
    if (chkUpd) chkUpd.addEventListener('click', checkUpdateAction);

    const srvInput = $('#set-server', root);
    const srvBtn = $('#set-server-save', root);
    if (srvInput && srvBtn) {
      srvInput.addEventListener('focus', () => { editingServer = true; });
      srvInput.addEventListener('blur', () => { editingServer = false; });
      const saveServer = async () => {
        const url = srvInput.value.trim();
        if (!/^wss?:\/\/[^\s/]+/i.test(url)) { srvInput.classList.add('invalid'); toast('服务器地址需以 ws:// 或 wss:// 开头', 'err'); return; }
        srvInput.classList.remove('invalid');
        editingServer = false;
        if (url === s.serverUrl) { toast('地址未变化', 'info'); return; }
        if (await safe(api.setSettings({ serverUrl: url })) === FAIL) return;
        toast('信令服务器已更新，正在重连…');
      };
      srvBtn.addEventListener('click', saveServer);
      srvInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) saveServer(); });
    }
    $('#set-link-src', root).addEventListener('click', () => safe(api.openExternal(SOURCE_URL), '无法打开浏览器'));
    $('#set-link-up', root).addEventListener('click', () => safe(api.openExternal(UPSTREAM_URL), '无法打开浏览器'));
  }

  /* ======================= 交互：远程控制页 ======================= */
  async function setAllow(v) {
    if (await safe(api.setAllowRemote(!!v)) === FAIL) { if (state) renderAssist(); return; }
    if (v) {
      const platform = (state && state.platform) || api.platform;
      if (platform === 'mac') {
        const p = await checkPerms();
        if (p && (p.screen !== 'granted' || !p.accessibility)) toast('已开启远程控制，还需授予系统权限', 'info');
        else toast('已允许他人远程控制本设备');
      } else {
        toast('已允许他人远程控制本设备');
      }
    } else toast('已关闭允许远程控制', 'info');
  }

  async function openPerm(kind) {
    if (await safe(api.openPermissionSettings(kind)) === FAIL) return;
    toast('请在系统设置中勾选「繁星」，完成后回到本窗口', 'info');
    setTimeout(checkPerms, 1500);
  }

  function shareText() {
    const s = state;
    const id = fmtId(s.deviceId);
    if (s.verifyMode === 'fixed') return '我的繁星设备代码：' + id + '，验证方式：固定密码（请向我索取）';
    return '我的繁星设备代码：' + id + '，验证码：' + s.tempCode;
  }

  function verifyMenu(anchor) {
    const choose = async (m) => {
      if ((m === 'fixed' || m === 'both') && !state.hasFixedPassword) {
        pendingVerifyMode = m;
        fixedPasswordDialog(true);
        return;
      }
      if (await safe(api.setVerifyMode(m)) === FAIL) return;
      toast('验证方式已切换为「' + VERIFY_LABEL[m] + '」');
    };
    const menu = buildMenu(['temp', 'fixed', 'both'].map((m) => ({
      text: VERIFY_LABEL[m], checked: state.verifyMode === m, onClick: () => choose(m)
    })));
    menu.style.minWidth = '210px';
    openPopover(anchor, menu);
  }

  function gearMenu(anchor) {
    const menu = buildMenu([
      { icon: 'refresh', text: '立即刷新验证码', onClick: async () => { if (await safe(api.refreshTempCode()) === FAIL) return; codeVisible = true; renderAssist(); toast('验证码已刷新'); } },
      { icon: 'lock', text: state.hasFixedPassword ? '修改固定密码' : '设置固定密码', onClick: () => fixedPasswordDialog(false) },
      { sep: true },
      { icon: 'timer', text: '每次远控结束刷新', toggle: { value: !!state.refreshAfterSession, onChange: (v) => safe(api.setSettings({ refreshAfterSession: v })) } },
      { icon: 'shield', text: '连接前需本机确认', toggle: { value: !!state.requireConfirm, onChange: (v) => safe(api.setSettings({ requireConfirm: v })) } }
    ]);
    menu.style.width = '240px';
    openPopover(anchor, menu);
  }

  function fixedPasswordDialog(fromVerifySwitch) {
    const has = state.hasFixedPassword;
    const body = el('<div>' +
      (fromVerifySwitch ? '<p class="modal-text">切换到该验证方式前，需要先设置一个固定密码。</p>' : '') +
      '<div class="form-row"><label>' + (has ? '新密码' : '固定密码') + '</label><div class="pw-wrap"><input class="input" id="fp-1" type="password" maxlength="32" autocomplete="new-password" placeholder="6-32 位"><button class="icon-btn" type="button" id="fp-eye" title="显示密码">' + ic('eye') + '</button></div></div>' +
      '<div class="form-row"><label>确认密码</label><input class="input" id="fp-2" type="password" maxlength="32" autocomplete="new-password" placeholder="再次输入密码"></div>' +
      '<div class="form-error" id="fp-err"></div>' +
      '<div class="form-help">固定密码长期有效，适合无人值守远程连接自己的设备（区分大小写）。</div></div>');
    const p1 = $('#fp-1', body);
    const p2 = $('#fp-2', body);
    const err = $('#fp-err', body);
    $('#fp-eye', body).addEventListener('click', (e) => {
      const show = p1.type === 'password';
      p1.type = p2.type = show ? 'text' : 'password';
      e.currentTarget.innerHTML = ic(show ? 'eyeOff' : 'eye');
    });
    const submit = async () => {
      const a = p1.value;
      const b = p2.value;
      p1.classList.remove('invalid'); p2.classList.remove('invalid');
      if (a.length < 6 || a.length > 32) { err.textContent = '密码长度需为 6-32 位'; p1.classList.add('invalid'); p1.focus(); return false; }
      if (a !== b) { err.textContent = '两次输入的密码不一致'; p2.classList.add('invalid'); p2.focus(); return false; }
      const r = await safe(api.setFixedPassword(a));
      if (!r || !r.ok) { err.textContent = errText(r, '设置失败，请重试'); return false; }
      if (pendingVerifyMode) {
        const m = pendingVerifyMode;
        pendingVerifyMode = null;
        if (await safe(api.setVerifyMode(m)) === FAIL) return;
        toast('固定密码已设置，已切换为「' + VERIFY_LABEL[m] + '」');
      } else if (state.verifyMode === 'temp') {
        if (await safe(api.setVerifyMode('both')) === FAIL) return;
        toast('固定密码已设置，当前同时支持临时码与固定密码');
      } else toast(has ? '固定密码已修改' : '固定密码已设置');
      return true;
    };
    const actions = [];
    if (has) {
      actions.push({
        text: '清除固定密码', kind: 'link-danger', left: true, onClick: async () => {
          const r = await safe(api.setFixedPassword(''));
          if (!r || !r.ok) { err.textContent = errText(r, '清除失败，请重试'); return false; }
          if (state.verifyMode !== 'temp' && await safe(api.setVerifyMode('temp')) === FAIL) return true;
          toast('固定密码已清除', 'info');
          return true;
        }
      });
    }
    actions.push({ text: '取消' }, { text: '保存', kind: 'primary', onClick: submit });
    const m = openModal({ title: has ? '修改固定密码' : '设置固定密码', body, actions, onClose: () => { pendingVerifyMode = null; } });
    [p1, p2].forEach((inp) => inp.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter' && !e.isComposing) { if (await submit()) m.close(); }
    }));
    p1.addEventListener('input', () => { err.textContent = ''; });
  }

  /* ---------- 伙伴代码输入与极速连接 ---------- */
  function partnerDigits() { return $('#partner-id').value.replace(/\D/g, ''); }
  function updateConnectBtn() {
    const b = $('#btn-connect');
    if (b.dataset.busy === '1') return;
    b.disabled = partnerDigits().length !== 9;
  }
  function formatPartnerInput() {
    const input = $('#partner-id');
    const caret = input.selectionStart == null ? input.value.length : input.selectionStart;
    const digitsBefore = input.value.slice(0, caret).replace(/\D/g, '').length;
    const digits = input.value.replace(/\D/g, '').slice(0, 9);
    const formatted = fmtId(digits);
    input.value = formatted;
    let pos = 0;
    let seen = 0;
    while (pos < formatted.length && seen < digitsBefore) { if (/\d/.test(formatted[pos])) seen++; pos++; }
    try { input.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    input.classList.remove('invalid');
    updateConnectBtn();
  }

  async function doConnect(rawId) {
    const id = String(rawId || '').replace(/\s+/g, '');
    if (!/^\d{9}$/.test(id)) { toast('请输入 9 位数字的设备代码', 'err'); $('#partner-id').classList.add('invalid'); return; }
    if (state && id === state.deviceId) { toast('不能远程连接本机', 'err'); return; }
    const btn = $('#btn-connect');
    btn.dataset.busy = '1';
    btn.disabled = true;
    btn.textContent = '连接中…';
    try {
      const r = await api.connect(id);
      if (!r || !r.ok) toast(errText(r, '连接失败，请稍后重试'), 'err');
    } catch (e) {
      console.error(e);
      toast('连接失败：' + (e && e.message ? e.message : e), 'err');
    } finally {
      btn.dataset.busy = '';
      btn.textContent = '连接';
      updateConnectBtn();
    }
  }

  /* ======================= 顶部弹出层 ======================= */
  function sessionsPanel(anchor) {
    const panel = el('<div class="pop-panel"><div class="pop-head"><strong>进行中的远程会话</strong><span class="sub" style="color:var(--text-2);font-size:12px"></span></div><div class="pop-list"></div></div>');
    const listEl = $('.pop-list', panel);
    const draw = () => {
      const list = (state && state.activeSessions) || [];
      $('.pop-head .sub', panel).textContent = list.length ? list.length + ' 个' : '';
      if (!list.length) { listEl.innerHTML = '<div class="pop-empty">暂无进行中的会话</div>'; return; }
      listEl.innerHTML = list.map((x) =>
        '<div class="pop-item"><span class="pi-icon">' + ic(x.role === 'host' ? 'arrowIn' : 'arrowOut') + '</span><div class="pi-text">' +
        (x.role === 'host' ? esc(x.peerName || '未知设备') + ' 正在控制本机' : '正在控制 ' + esc(x.peerName || '未知设备')) +
        '<div class="pi-time">' + esc(fmtId(x.peerId)) + ' · ' + esc(duration(Date.now() - (x.startedAt || Date.now()))) + '</div></div></div>').join('');
    };
    draw();
    const pop = openPopover(anchor, panel, { align: 'right' });
    if (pop) pop.timer = setInterval(draw, 1000);
  }

  function mainMenu(anchor) {
    const menu = buildMenu([
      { icon: 'settings', text: '高级设置', onClick: () => setPage('settings') },
      typeof api.checkUpdate === 'function' ? { icon: 'download', text: '检查更新', onClick: checkUpdateAction } : null,
      { icon: 'info', text: '关于繁星', onClick: aboutDialog },
      { sep: true },
      { icon: 'power', text: '退出繁星', danger: true, onClick: quitApp }
    ].filter(Boolean));
    menu.style.width = '180px';
    openPopover(anchor, menu, { align: 'right' });
  }

  function aboutDialog() {
    const v = (state && state.version) || '1.0.0';
    const m = openModal({
      title: '关于繁星',
      body: '<div class="about about-center"><span class="about-logo">' + ic('logo') + '</span><div>' +
        '<div class="about-name">繁星 Starry Night</div>' +
        '<div class="about-sub">版本 v' + esc(v) + ' · 点对点加密远程桌面</div></div></div>' +
        '<p class="modal-text about-license">开源协议 AGPL-3.0 · 基于开源项目 PPDesk 构建</p>' +
        '<p class="modal-text about-license"><button type="button" class="link-btn" id="about-source">github.com/LakeMint/starry-night</button> · <button type="button" class="link-btn" id="about-p2a">PPDesk</button></p>',
      actions: [{ text: '好的', kind: 'primary' }]
    });
    $('#about-source', m.body).addEventListener('click', () => safe(api.openExternal(SOURCE_URL), '无法打开浏览器'));
    $('#about-p2a', m.body).addEventListener('click', () => safe(api.openExternal(UPSTREAM_URL), '无法打开浏览器'));
  }

  function quitApp() {
    openModal({
      title: '退出繁星',
      body: '<p class="modal-text">退出后对方将无法远程连接本机' + ((state && state.activeSessions && state.activeSessions.length) ? '，当前进行中的会话也会断开' : '') + '。确定退出吗？</p>',
      actions: [{ text: '取消' }, {
        text: '退出', kind: 'danger', onClick: () => {
          if (typeof api.quit === 'function') api.quit();
          else window.close();
        }
      }]
    });
  }

  /* ======================= 新版本提醒 ======================= */
  const UPDATE_APP_NAME = (api && api.appName) || '繁星';
  let updateInfo = null;
  let updateDismissed = '';
  let updateChecking = false;

  function renderUpdate() {
    const box = $('#update-banner');
    if (!box) return;
    const show = !!(updateInfo && updateInfo.version && updateInfo.version !== updateDismissed);
    box.classList.toggle('hidden', !show);
    if (!show) { box.innerHTML = ''; return; }
    const notes = (Array.isArray(updateInfo.notes) ? updateInfo.notes : []).slice(0, 3);
    box.innerHTML =
      '<span class="update-banner-icon">' + ic('download') + '</span>' +
      '<div class="update-banner-body">' +
        '<div class="update-banner-title"><strong>' + esc(UPDATE_APP_NAME) + ' v' + esc(updateInfo.version) + ' 已发布</strong>' +
        (updateInfo.current ? '<span class="update-banner-cur">当前 v' + esc(updateInfo.current) + '</span>' : '') + '</div>' +
        (notes.length ? '<ul class="update-banner-notes">' + notes.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>' : '') +
        '<div class="update-banner-actions">' +
          '<button class="btn btn-small btn-primary" type="button" data-update="download">下载更新</button>' +
          '<button class="btn btn-small" type="button" data-update="page">更新内容</button>' +
          '<button class="link-btn" type="button" data-update="skip">跳过此版本</button>' +
        '</div>' +
      '</div>' +
      '<button class="icon-btn update-banner-x" type="button" data-update="close" title="暂时关闭">' + ic('close') + '</button>';
  }

  function onUpdateMsg(m) {
    if (!m) return;
    if (m.status === 'available' && m.info) {
      updateInfo = m.info;
      if (m.manual) { updateDismissed = ''; $('#content').scrollTop = 0; }
      renderUpdate();
    } else if (m.manual && m.status === 'latest') {
      updateInfo = null;
      renderUpdate();
      toast('已是最新版本' + (m.current ? '（v' + m.current + '）' : ''));
    } else if (m.manual && m.status === 'error') {
      toast('检查更新失败，请检查网络后再试', 'err');
    }
  }

  async function checkUpdateAction() {
    if (updateChecking) return;
    updateChecking = true;
    const pending = toast('正在检查更新…', 'info');
    try { await api.checkUpdate(); } catch (e) { console.error(e); toast('检查更新失败', 'err'); }
    finally { updateChecking = false; pending.remove(); }
  }

  async function onUpdateAction(act) {
    const info = updateInfo;
    if (!info) return;
    if (act === 'download' || act === 'page') safe(api.openUpdate(act), '无法打开浏览器');
    else if (act === 'skip') {
      if (await safe(api.skipUpdate(info.version)) === FAIL) return;
      updateInfo = null;
      renderUpdate();
      toast('已跳过 v' + info.version, 'info');
    } else if (act === 'close') {
      updateDismissed = info.version;
      renderUpdate();
    }
  }

  /* ======================= 事件绑定 ======================= */
  function bind() {
    fillIcons(document);
    $$('.nav-item').forEach((n) => n.addEventListener('click', () => setPage(n.dataset.page)));

    $('#sw-allow').addEventListener('change', (e) => setAllow(e.target.checked));
    $('#btn-verify').addEventListener('click', (e) => verifyMenu(e.currentTarget));
    $('#btn-eye').addEventListener('click', () => { codeVisible = !codeVisible; renderAssist(); });
    $('#btn-gear').addEventListener('click', (e) => gearMenu(e.currentTarget));
    $('#btn-copy-id').addEventListener('click', async () => {
      if (!state || !state.deviceId) return;
      if (await safe(api.copyText(fmtId(state.deviceId))) === FAIL) return;
      toast('设备代码已复制');
    });
    $('#btn-share').addEventListener('click', async () => {
      if (!state || !state.deviceId) { toast('设备代码尚未分配，请稍候', 'err'); return; }
      if (await safe(api.copyText(shareText())) === FAIL) return;
      toast('已复制设备代码和验证码');
    });

    const input = $('#partner-id');
    input.addEventListener('input', formatPartnerInput);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) doConnect(partnerDigits()); });
    $('#btn-connect').addEventListener('click', () => doConnect(partnerDigits()));
    $('#recent-more').addEventListener('click', () => setPage('devices'));

    $('#device-filter').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-filter]');
      if (!b || b.dataset.filter === deviceFilter) return;
      deviceFilter = b.dataset.filter;
      updateFilterUi();
      renderDevicePage();
    });
    $('#search-devices').addEventListener('input', (e) => { deviceQuery = e.target.value.trim(); renderDevicePage(); });
    $('#btn-refresh-devices').addEventListener('click', async () => { await loadDevices(); toast('在线状态已刷新', 'info'); });

    $('#perm-btn-screen').addEventListener('click', () => openPerm('screen'));
    $('#perm-btn-access').addEventListener('click', () => openPerm('accessibility'));
    $('#perm-btn-recheck').addEventListener('click', async () => {
      const p = await checkPerms();
      if (p && p.screen === 'granted' && p.accessibility) toast('权限已全部授予');
      else toast('仍缺少权限，授权后可能需要重启应用', 'info');
    });

    const svcInstallBtn = $('#service-btn-install');
    if (svcInstallBtn) svcInstallBtn.addEventListener('click', () => enableServiceMode(svcInstallBtn));
    const svcRecheckBtn = $('#service-btn-recheck');
    if (svcRecheckBtn) {
      svcRecheckBtn.addEventListener('click', async () => {
        const st = await checkServiceStatus();
        if (st && st.available) toast('系统服务运行正常');
        else toast('系统服务仍未运行，请点击「一键启用服务模式」', 'info');
      });
    }

    $('#btn-sessions').addEventListener('click', (e) => sessionsPanel(e.currentTarget));
    $('#btn-menu').addEventListener('click', (e) => mainMenu(e.currentTarget));
    $('#update-banner').addEventListener('click', (e) => {
      const b = e.target.closest('[data-update]');
      if (b) onUpdateAction(b.dataset.update);
    });

    // Windows 无边框自定义标题栏：最小化 / 最大化 / 关闭与纯 JS 拖动（彻底避开 Win32 模态循环）
    if (typeof api.winControl === 'function') {
      const bMin = $('#btn-win-min');
      const bMax = $('#btn-win-max');
      const bClose = $('#btn-win-close');
      if (bMin) bMin.addEventListener('click', () => api.winControl('minimize'));
      if (bMax) bMax.addEventListener('click', () => api.winControl('maximize'));
      if (bClose) bClose.addEventListener('click', () => api.winControl('close'));
      if (typeof api.onWinMaximized === 'function' && bMax) {
        api.onWinMaximized((maxed) => {
          bMax.innerHTML = ic(maxed ? 'winRestore' : 'winMax');
          bMax.title = maxed ? '还原窗口' : '最大化';
        });
      }
      if (api.platform !== 'mac' && typeof api.winDragStart === 'function') {
        let draggingWin = false;
        const onWinMove = () => { if (draggingWin) api.winDragMove(); };
        const onWinUp = () => {
          if (!draggingWin) return;
          draggingWin = false;
          api.winDragEnd();
          window.removeEventListener('mousemove', onWinMove);
          window.removeEventListener('mouseup', onWinUp);
        };
        $$('.drag').forEach((bar) => {
          bar.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || e.target.closest('button, input, label, a, .topbar-actions')) return;
            draggingWin = true;
            api.winDragStart();
            window.addEventListener('mousemove', onWinMove);
            window.addEventListener('mouseup', onWinUp);
          });
          bar.addEventListener('dblclick', (e) => {
            if (e.target.closest('button, input, label, a, .topbar-actions')) return;
            api.winControl('maximize');
          });
        });
        window.addEventListener('blur', onWinUp);
      }
    }

    window.addEventListener('focus', () => {
      const platform = (state && state.platform) || api.platform;
      if (platform === 'mac') checkPerms();
    });
  }

  /* ======================= 启动 ======================= */
  async function init() {
    const platform = api.platform || 'win';
    document.body.classList.add('is-' + platform);
    bind();
    if (typeof api.onState === 'function') api.onState(onState);
    try { onState(await api.getState()); } catch (e) { console.error(e); toast('无法读取应用状态', 'err'); }
    if (typeof api.onUpdate === 'function') api.onUpdate(onUpdateMsg);
    if (typeof api.getUpdate === 'function') {
      try { const u = await api.getUpdate(); if (u && !updateInfo) { updateInfo = u; renderUpdate(); } } catch (e) { console.error(e); }
    }
    const initTasks = [loadDevices(), checkServiceStatus()];
    if (platform === 'mac') initTasks.push(checkPerms());
    await Promise.all(initTasks);
    setInterval(() => { if (page === 'devices' || page === 'assist') loadDevices(); }, 30e3);
    setInterval(() => {
      if (page !== 'settings') return;
      $$('[data-started]').forEach((n) => { const t = Number(n.dataset.started); if (t) n.textContent = duration(Date.now() - t); });
    }, 1000);
    const startPage = QS.get('page');
    if (startPage) setPage(startPage);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
