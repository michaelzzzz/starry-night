'use strict';
// Windows 系统服务模式桥接层（StarryNightService）：
// - 通过控制管道 \\.\pipe\starry-night-helper-v1 查询当前输入桌面（Default / Winlogon / Screen-saver）、
//   启停/动态调整抓屏、转发键鼠输入（支持连续鼠标移动合并 + 跨平台修饰键 + 粘键释放）、发送 SAS（Ctrl+Alt+Del）与唤醒屏幕；
// - 通过帧管道 \\.\pipe\starry-night-frame-v1 接收 PPDR（脏矩形增量帧）与 PPDF（兼容完整帧），
//   交给 host 窗口局部绘制到 <canvas> 并通过 captureStream() 推给 WebRTC；
// - 服务未安装或非 Windows 平台时，自动回退到原有的 desktopCapturer + nut-js 流程。
const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const keymap = require('./keymap');

const CTRL_PIPE = '\\\\.\\pipe\\starry-night-helper-v1';
const FRAME_PIPE = '\\\\.\\pipe\\starry-night-frame-v1';
const FRAME_MAGIC_FULL = Buffer.from('PPDF', 'ascii');
const FRAME_MAGIC_JPEG = Buffer.from('PPDJ', 'ascii');
const FRAME_MAGIC_DELTA = Buffer.from('PPDR', 'ascii');
const FRAME_HEADER_LEN = 16;
const DELTA_HEADER_LEN = 32;

// 完整 Web KeyboardEvent.code → Windows Virtual-Key Code 映射（含 Win 键、多媒体、标点与小键盘）
const CODE_TO_VK = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, NumpadEnter: 0x0d,
  ShiftLeft: 0xa0, ShiftRight: 0xa1, ControlLeft: 0xa2, ControlRight: 0xa3,
  AltLeft: 0xa4, AltRight: 0xa5,
  MetaLeft: 0x5b, MetaRight: 0x5c, OSLeft: 0x5b, OSRight: 0x5c,
  ContextMenu: 0x5d, PrintScreen: 0x2c, ScrollLock: 0x91, Pause: 0x13,
  Escape: 0x1b, Space: 0x20,
  CapsLock: 0x14, NumLock: 0x90, Delete: 0x2e, Insert: 0x2d,
  Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
  Minus: 0xbd, Equal: 0xbb, BracketLeft: 0xdb, BracketRight: 0xdd,
  Backslash: 0xdc, IntlBackslash: 0xe2, Semicolon: 0xba, Quote: 0xde, Backquote: 0xc0,
  Comma: 0xbc, Period: 0xbe, Slash: 0xbf,
  NumpadMultiply: 0x6a, NumpadAdd: 0x6b, NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e, NumpadComma: 0x6e, NumpadDivide: 0x6f,
  AudioVolumeMute: 0xad, AudioVolumeDown: 0xae, AudioVolumeUp: 0xaf,
  MediaTrackNext: 0xb0, MediaTrackPrevious: 0xb1, MediaStop: 0xb2, MediaPlayPause: 0xb3,
};

function codeToVk(code) {
  if (typeof code !== 'string' || !code) return 0;
  if (CODE_TO_VK[code]) return CODE_TO_VK[code];
  const mKey = /^Key([A-Z])$/.exec(code);
  if (mKey) return mKey[1].charCodeAt(0);
  const mDigit = /^Digit([0-9])$/.exec(code);
  if (mDigit) return mDigit[1].charCodeAt(0);
  const mNum = /^Numpad([0-9])$/.exec(code);
  if (mNum) return 0x60 + Number(mNum[1]);
  const mF = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (mF) return 0x70 + (Number(mF[1]) - 1);
  return 0;
}

function isCtrlAltDelKeys(keys) {
  if (!Array.isArray(keys)) return false;
  const set = new Set(keys.map((k) => String(k || '').replace(/(Left|Right)$/, '')));
  return set.has('Control') && set.has('Alt') && (set.has('Delete') || set.has('NumpadDecimal'));
}

/**
 * 将管道数据流解析为帧列表，同时兼容：
 * - PPDR（32 字节头）：脏矩形增量帧 { delta: true, width, height, x, y, w, h, rgba }
 * - PPDJ（16 字节头）：JPEG 压缩帧 { width, height, jpeg }
 * - PPDF（16 字节头）：旧版完整帧 { width, height, bgra }
 * 纯函数，便于单元测试。
 */
function findNextFrameMagic(buffer, from) {
  let best = -1;
  for (const magic of [FRAME_MAGIC_DELTA, FRAME_MAGIC_JPEG, FRAME_MAGIC_FULL]) {
    const idx = buffer.indexOf(magic, from);
    if (idx !== -1 && (best === -1 || idx < best)) best = idx;
  }
  return best;
}

function parseFrames(buffer) {
  const frames = [];
  let offset = 0;
  const maxPayload = 64 * 1024 * 1024;
  while (buffer.length - offset >= FRAME_HEADER_LEN) {
    const tag = buffer.subarray(offset, offset + 4);
    const isDelta = tag.equals(FRAME_MAGIC_DELTA);
    const isJpeg = !isDelta && tag.equals(FRAME_MAGIC_JPEG);
    const isFull = !isDelta && !isJpeg && tag.equals(FRAME_MAGIC_FULL);
    if (!isDelta && !isJpeg && !isFull) {
      const next = findNextFrameMagic(buffer, offset + 1);
      if (next === -1) return { frames, rest: buffer.subarray(Math.max(offset, buffer.length - 3)) };
      offset = next;
      continue;
    }

    if (isDelta) {
      if (buffer.length - offset < DELTA_HEADER_LEN) break;
      const width = buffer.readUInt32LE(offset + 4);
      const height = buffer.readUInt32LE(offset + 8);
      const x = buffer.readUInt32LE(offset + 12);
      const y = buffer.readUInt32LE(offset + 16);
      const w = buffer.readUInt32LE(offset + 20);
      const h = buffer.readUInt32LE(offset + 24);
      const payloadLen = buffer.readUInt32LE(offset + 28);
      if (
        width === 0 || height === 0 || w === 0 || h === 0 ||
        x + w > width || y + h > height ||
        payloadLen !== w * h * 4 || payloadLen > maxPayload
      ) {
        offset += 4;
        continue;
      }
      if (buffer.length - offset < DELTA_HEADER_LEN + payloadLen) break;
      const slice = buffer.subarray(offset + DELTA_HEADER_LEN, offset + DELTA_HEADER_LEN + payloadLen);
      frames.push({ delta: true, width, height, x, y, w, h, rgba: Buffer.from(slice) });
      offset += DELTA_HEADER_LEN + payloadLen;
    } else if (isJpeg) {
      const width = buffer.readUInt32LE(offset + 4);
      const height = buffer.readUInt32LE(offset + 8);
      const payloadLen = buffer.readUInt32LE(offset + 12);
      if (width === 0 || height === 0 || payloadLen === 0 || payloadLen > 8 * 1024 * 1024) {
        offset += 4;
        continue;
      }
      if (buffer.length - offset < FRAME_HEADER_LEN + payloadLen) break;
      const slice = buffer.subarray(offset + FRAME_HEADER_LEN, offset + FRAME_HEADER_LEN + payloadLen);
      frames.push({ width, height, jpeg: Buffer.from(slice) });
      offset += FRAME_HEADER_LEN + payloadLen;
    } else {
      const width = buffer.readUInt32LE(offset + 4);
      const height = buffer.readUInt32LE(offset + 8);
      const payloadLen = buffer.readUInt32LE(offset + 12);
      if (width === 0 || height === 0 || payloadLen !== width * height * 4 || payloadLen > maxPayload) {
        offset += 4;
        continue;
      }
      if (buffer.length - offset < FRAME_HEADER_LEN + payloadLen) break;
      const slice = buffer.subarray(offset + FRAME_HEADER_LEN, offset + FRAME_HEADER_LEN + payloadLen);
      frames.push({ width, height, bgra: Buffer.from(slice) });
      offset += FRAME_HEADER_LEN + payloadLen;
    }
  }
  return { frames, rest: buffer.subarray(offset) };
}

function sendControl(payload, timeoutMs = 1500) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let buf = '';
    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch (_) { /* ignore */ }
      resolve(res);
    };
    const sock = net.createConnection(CTRL_PIPE);
    const timer = setTimeout(() => done(null), timeoutMs);
    sock.on('error', () => done(null));
    sock.on('connect', () => {
      try { sock.write(`${JSON.stringify(payload)}\n`); } catch (_) { done(null); }
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx === -1) return;
      try {
        done(JSON.parse(buf.slice(0, idx)));
      } catch (_) {
        done(null);
      }
    });
    sock.on('close', () => done(null));
  });
}

let cachedInfo = { at: 0, info: null };
async function getDesktopInfo(maxAgeMs = 300) {
  if (process.platform !== 'win32') return null;
  const now = Date.now();
  if (now - cachedInfo.at < maxAgeMs) return cachedInfo.info;
  const res = await sendControl({ cmd: 'ping' }, 800);
  const info = res && res.ok ? res : null;
  if (info && info.cursor === true) cursorUnsupported = false;
  cachedInfo = { at: Date.now(), info };
  return info;
}

function isServiceOnlineSync() {
  return !!(cachedInfo.info && cachedInfo.info.ok && (Date.now() - cachedInfo.at) < 10000);
}

function getCachedDesktopInfo() {
  return cachedInfo.info;
}

async function isAvailable() {
  const info = await getDesktopInfo(500);
  return !!(info && info.ok);
}

async function isLockedDesktop() {
  const info = await getDesktopInfo(400);
  return !!(info && info.locked);
}

// -----------------------------------------------------------------------------
// 后台桌面状态监控：会话期间实时感知 Default ↔ Winlogon 切换，驱动热切换抓屏源
// -----------------------------------------------------------------------------
const desktopWatchers = new Set();
let watchTimer = null;
let watchBusy = false;
let lastWatchedSig = null;

function watchDesktop(cb) {
  if (process.platform !== 'win32' || typeof cb !== 'function') return () => {};
  desktopWatchers.add(cb);
  if (!watchTimer) {
    const tick = async () => {
      if (watchBusy || !desktopWatchers.size) return;
      watchBusy = true;
      try {
        const info = await getDesktopInfo(0);
        const sig = info ? `${info.ok}|${info.locked}|${info.desktop || ''}` : 'offline';
        if (lastWatchedSig !== null && sig !== lastWatchedSig) {
          for (const fn of Array.from(desktopWatchers)) {
            try { fn(info); } catch (_) { /* ignore */ }
          }
        }
        lastWatchedSig = sig;
      } catch (_) { /* ignore */ }
      finally { watchBusy = false; }
    };
    tick();
    watchTimer = setInterval(tick, 600);
    if (watchTimer.unref) watchTimer.unref();
  }
  return () => {
    desktopWatchers.delete(cb);
    if (!desktopWatchers.size && watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
      lastWatchedSig = null;
    }
  };
}

/**
 * O(N) 流式帧解析器：将管道分片攒在数组里，仅在凑齐完整一帧后才执行一次合并解析，
 * 彻底消除 1080p 8.3MB 帧按 64KB 切片每片 Buffer.concat 导致 544MB 内存拷贝抖动的问题。
 */
function createFrameStreamParser(onFrame) {
  let chunks = [];
  let totalLen = 0;
  let needLen = FRAME_HEADER_LEN;
  const maxPayload = 64 * 1024 * 1024;

  function peekHeader(len) {
    if (chunks.length === 1) return chunks[0].subarray(0, len);
    const out = Buffer.allocUnsafe(len);
    let copied = 0;
    for (let i = 0; i < chunks.length && copied < len; i++) {
      const take = Math.min(chunks[i].length, len - copied);
      chunks[i].copy(out, copied, 0, take);
      copied += take;
    }
    return out;
  }

  function computeNeeded() {
    if (totalLen < FRAME_HEADER_LEN) return FRAME_HEADER_LEN;
    const h16 = peekHeader(FRAME_HEADER_LEN);
    const tag = h16.subarray(0, 4);
    if (tag.equals(FRAME_MAGIC_DELTA)) {
      if (totalLen < DELTA_HEADER_LEN) return DELTA_HEADER_LEN;
      const h32 = peekHeader(DELTA_HEADER_LEN);
      const width = h32.readUInt32LE(4);
      const height = h32.readUInt32LE(8);
      const x = h32.readUInt32LE(12);
      const y = h32.readUInt32LE(16);
      const w = h32.readUInt32LE(20);
      const h = h32.readUInt32LE(24);
      const payloadLen = h32.readUInt32LE(28);
      if (width > 0 && height > 0 && w > 0 && h > 0 && x + w <= width && y + h <= height &&
          payloadLen === w * h * 4 && payloadLen <= maxPayload) {
        return DELTA_HEADER_LEN + payloadLen;
      }
      return 0; // 异常头，交由 parseFrames 重新对齐魔数
    }
    if (tag.equals(FRAME_MAGIC_JPEG)) {
      const width = h16.readUInt32LE(4);
      const height = h16.readUInt32LE(8);
      const payloadLen = h16.readUInt32LE(12);
      if (width > 0 && height > 0 && payloadLen > 0 && payloadLen <= 8 * 1024 * 1024) {
        return FRAME_HEADER_LEN + payloadLen;
      }
      return 0;
    }
    if (tag.equals(FRAME_MAGIC_FULL)) {
      const width = h16.readUInt32LE(4);
      const height = h16.readUInt32LE(8);
      const payloadLen = h16.readUInt32LE(12);
      if (width > 0 && height > 0 && payloadLen === width * height * 4 && payloadLen <= maxPayload) {
        return FRAME_HEADER_LEN + payloadLen;
      }
      return 0;
    }
    return 0; // 噪声前缀，立即重同步
  }

  return {
    push(chunk) {
      if (!chunk || !chunk.length) return;
      chunks.push(chunk);
      totalLen += chunk.length;
      if (needLen === FRAME_HEADER_LEN || needLen === DELTA_HEADER_LEN) {
        needLen = computeNeeded();
      }
      if (needLen > 0 && totalLen < needLen) return;
      const merged = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalLen);
      const { frames, rest } = parseFrames(merged);
      if (rest.length) {
        chunks = [Buffer.from(rest)];
        totalLen = rest.length;
        needLen = computeNeeded();
      } else {
        chunks = [];
        totalLen = 0;
        needLen = FRAME_HEADER_LEN;
      }
      for (const f of frames) {
        try { onFrame(f); } catch (_) { /* ignore */ }
      }
    },
    reset() {
      chunks = [];
      totalLen = 0;
      needLen = FRAME_HEADER_LEN;
    },
  };
}

/**
 * 脏矩形合并器（主进程背压用）：当渲染进程正在上传上一帧到 WebGL 时，
 * 将新到达的多个局部增量帧实时合并到单一 RGBA 画布并扩展脏边界框，彻底消除多帧排队导致的慢动作延迟且不丢像素。
 */
function createFrameCoalescer() {
  let width = 0;
  let height = 0;
  let canvas = null;
  let dirty = null; // { x0, y0, x1, y1 }
  let pendingJpeg = null;

  function ensureCanvas(w, h) {
    if (width !== w || height !== h || !canvas || canvas.length !== w * h * 4) {
      width = w;
      height = h;
      canvas = Buffer.alloc(w * h * 4);
      dirty = { x0: 0, y0: 0, x1: w, y1: h };
    }
  }

  return {
    push(frame) {
      if (!frame || !frame.width || !frame.height) return;
      if (frame.jpeg) {
        pendingJpeg = frame;
        return;
      }
      ensureCanvas(frame.width, frame.height);
      if (frame.delta && frame.rgba && frame.w > 0 && frame.h > 0) {
        const rx = Math.max(0, Math.min(width, frame.x || 0));
        const ry = Math.max(0, Math.min(height, frame.y || 0));
        const rw = Math.max(0, Math.min(width - rx, frame.w));
        const rh = Math.max(0, Math.min(height - ry, frame.h));
        if (!rw || !rh) return;
        const srcStride = frame.w * 4;
        const dstStride = width * 4;
        const copyBytes = rw * 4;
        if (rx === 0 && rw === width && srcStride === dstStride) {
          frame.rgba.copy(canvas, ry * dstStride, 0, Math.min(frame.rgba.length, rh * dstStride));
        } else {
          for (let row = 0; row < rh; row++) {
            const sOff = row * srcStride;
            const dOff = (ry + row) * dstStride + rx * 4;
            if (sOff + copyBytes <= frame.rgba.length) {
              frame.rgba.copy(canvas, dOff, sOff, sOff + copyBytes);
            }
          }
        }
        if (!dirty) dirty = { x0: rx, y0: ry, x1: rx + rw, y1: ry + rh };
        else {
          if (rx < dirty.x0) dirty.x0 = rx;
          if (ry < dirty.y0) dirty.y0 = ry;
          if (rx + rw > dirty.x1) dirty.x1 = rx + rw;
          if (ry + rh > dirty.y1) dirty.y1 = ry + rh;
        }
      } else if (frame.bgra) {
        frame.bgra.copy(canvas, 0, 0, Math.min(frame.bgra.length, canvas.length));
        dirty = { x0: 0, y0: 0, x1: width, y1: height };
      }
    },
    hasPending() {
      return !!(pendingJpeg || dirty);
    },
    take() {
      if (pendingJpeg) {
        const j = pendingJpeg;
        pendingJpeg = null;
        return j;
      }
      if (!dirty || !canvas || !width || !height) return null;
      const { x0, y0, x1, y1 } = dirty;
      dirty = null;
      const rw = x1 - x0;
      const rh = y1 - y0;
      if (rw <= 0 || rh <= 0) return null;
      const payloadLen = rw * rh * 4;
      const out = Buffer.allocUnsafe(payloadLen);
      if (x0 === 0 && y0 === 0 && rw === width && rh === height) {
        canvas.copy(out, 0, 0, payloadLen);
      } else {
        const srcStride = width * 4;
        const dstStride = rw * 4;
        for (let row = 0; row < rh; row++) {
          canvas.copy(out, row * dstStride, (y0 + row) * srcStride + x0 * 4, (y0 + row) * srcStride + x1 * 4);
        }
      }
      return { delta: true, width, height, x: x0, y: y0, w: rw, h: rh, rgba: out };
    },
    reset() {
      width = 0;
      height = 0;
      canvas = null;
      dirty = null;
      pendingJpeg = null;
    },
  };
}

// -----------------------------------------------------------------------------
// 帧管道（接收服务推送的增量/完整帧）
// -----------------------------------------------------------------------------
let frameSock = null;
let frameParser = null;
let frameListener = null;

function stopFramePipe() {
  if (frameSock) {
    try { frameSock.destroy(); } catch (_) { /* ignore */ }
    frameSock = null;
  }
  if (frameParser) {
    frameParser.reset();
    frameParser = null;
  }
  frameListener = null;
}

function connectFramePipe(onFrame, retry = 15) {
  stopFramePipe();
  frameListener = onFrame;
  frameParser = createFrameStreamParser((f) => {
    if (frameListener) frameListener(f);
  });
  const tryConnect = (left) => {
    if (!frameListener) return;
    const s = net.createConnection(FRAME_PIPE);
    frameSock = s;
    s.on('error', () => {
      if (frameSock === s) frameSock = null;
      if (left > 0 && frameListener) {
        setTimeout(() => tryConnect(left - 1), 120);
      }
    });
    s.on('data', (chunk) => {
      if (!frameListener || !frameParser) return;
      frameParser.push(chunk);
    });
    s.on('close', () => {
      if (frameSock === s) {
        frameSock = null;
        if (frameParser) frameParser.reset();
        if (isCapturingFlag && frameListener) {
          setTimeout(() => tryConnect(10), 200);
        }
      }
    });
  };
  tryConnect(retry);
}

let isCapturingFlag = false;
function isCapturing() {
  return isCapturingFlag;
}

function buildStartCapturePayload(opts) {
  const { x = 0, y = 0, width = 1920, height = 1080, maxW = 1920, fps = 60, drawCursor = true } = opts || {};
  return { cmd: 'start-capture', x, y, w: width, h: height, maxW, fps, drawCursor: drawCursor !== false };
}

function buildUpdateCapturePayload(opts) {
  const payload = { cmd: 'update-capture' };
  if (opts && Number.isFinite(opts.maxW)) payload.maxW = Math.max(0, Math.round(opts.maxW));
  if (opts && Number.isFinite(opts.fps)) payload.fps = Math.max(5, Math.min(60, Math.round(opts.fps)));
  if (opts && typeof opts.drawCursor === 'boolean') payload.drawCursor = opts.drawCursor;
  return payload;
}

async function startCapture(opts, onFrame) {
  const res = await sendControl(buildStartCapturePayload(opts), 2500);
  if (!res || !res.ok) return { ok: false, err: (res && res.err) || 'service-unavailable' };
  isCapturingFlag = true;
  connectFramePipe(onFrame);
  return { ok: true };
}

async function updateCapture(opts) {
  if (!isCapturingFlag) return { ok: false };
  const res = await sendControl(buildUpdateCapturePayload(opts), 1000);
  return { ok: !!(res && res.ok) };
}

// -----------------------------------------------------------------------------
// 原生 Win32 光标位置与形状查询（独立常驻管道，不与输入队列竞争，零 PowerShell）
// -----------------------------------------------------------------------------
let cursorSock = null;
let cursorBuf = '';
let cursorWaiters = [];
let cursorUnsupported = false;

function resetCursorSock() {
  if (cursorSock) {
    try { cursorSock.destroy(); } catch (_) { /* ignore */ }
    cursorSock = null;
  }
  cursorBuf = '';
  const ws = cursorWaiters;
  cursorWaiters = [];
  for (const w of ws) w(null);
}

function getCursorSock() {
  if (cursorSock && !cursorSock.destroyed) return Promise.resolve(cursorSock);
  return new Promise((resolve) => {
    const s = net.createConnection(CTRL_PIPE);
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { s.destroy(); } catch (_) { /* ignore */ }
      done(null);
    }, 500);
    s.on('connect', () => {
      clearTimeout(timer);
      cursorSock = s;
      done(s);
    });
    s.on('data', (chunk) => {
      cursorBuf += chunk.toString('utf8');
      let idx;
      while ((idx = cursorBuf.indexOf('\n')) !== -1) {
        const line = cursorBuf.slice(0, idx);
        cursorBuf = cursorBuf.slice(idx + 1);
        const w = cursorWaiters.shift();
        if (w) {
          try {
            w(JSON.parse(line));
          } catch (_) {
            w(null);
          }
        }
      }
    });
    s.on('error', () => {
      clearTimeout(timer);
      if (cursorSock === s) resetCursorSock();
      done(null);
    });
    s.on('close', () => {
      if (cursorSock === s) resetCursorSock();
    });
  });
}

async function getCursorInfo() {
  if (process.platform !== 'win32' || cursorUnsupported) return null;
  // 旧版 v3 服务未声明 cursor:true 时不发未知命令，无缝回退到 nut-js + cursor-shape
  if (cachedInfo.info && cachedInfo.info.ok && cachedInfo.info.cursor !== true) return null;
  const s = await getCursorSock();
  if (!s) return null;
  const res = await new Promise((resolve) => {
    const done = (val) => {
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => {
      const i = cursorWaiters.indexOf(done);
      if (i !== -1) cursorWaiters.splice(i, 1);
      resetCursorSock();
      done(null);
    }, 300);
    cursorWaiters.push(done);
    try {
      s.write('{"cmd":"cursor-info"}\n');
    } catch (_) {
      resetCursorSock();
      done(null);
    }
  });
  if (!res) return null;
  if (res.err === 'unknown') {
    cursorUnsupported = true;
    return null;
  }
  if (!res.ok || !Number.isFinite(res.x) || !Number.isFinite(res.y)) return null;
  return { x: res.x, y: res.y, shape: typeof res.shape === 'string' ? res.shape : null };
}

async function stopCapture() {
  isCapturingFlag = false;
  stopFramePipe();
  await sendControl({ cmd: 'stop-capture' }, 1000);
}

async function sendSas() {
  const res = await sendControl({ cmd: 'sas' }, 1500);
  return !!(res && res.ok);
}

async function wakeDisplay() {
  const res = await sendControl({ cmd: 'wake' }, 1000);
  return !!(res && res.ok);
}

// -----------------------------------------------------------------------------
// 输入格式化与低延迟合并队列（合并连续鼠标移动、跟踪按下状态防止粘键）
// -----------------------------------------------------------------------------
function formatInputCommand(evt, opts) {
  if (!evt || typeof evt !== 'object') return null;
  if (evt.t === 'mm') {
    const out = { cmd: 'input', t: 'mm', x: evt.x, y: evt.y };
    if (opts && opts.physPos && Number.isFinite(opts.physPos.x) && Number.isFinite(opts.physPos.y)) {
      out.px = Math.round(opts.physPos.x);
      out.py = Math.round(opts.physPos.y);
    }
    return out;
  }
  if (evt.t === 'md' || evt.t === 'mu') {
    const out = { cmd: 'input', t: evt.t, b: evt.b };
    if (opts && opts.physPos && Number.isFinite(opts.physPos.x) && Number.isFinite(opts.physPos.y)) {
      out.px = Math.round(opts.physPos.x);
      out.py = Math.round(opts.physPos.y);
    }
    return out;
  }
  if (evt.t === 'wh') {
    const scale = (v) => {
      if (!v) return 0;
      const mag = Math.max(1, Math.round(Math.abs(v) * 1.2));
      return v > 0 ? mag : -mag;
    };
    return { cmd: 'input', t: 'wh', dx: scale(evt.dx || 0), dy: scale(evt.dy || 0) };
  }
  if (evt.t === 'kd' || evt.t === 'ku') {
    const fromPlatform = (opts && opts.fromPlatform) || evt.fromPlatform;
    const translated = fromPlatform ? keymap.translateModifier(evt.code, fromPlatform, 'win') : evt.code;
    const vk = codeToVk(translated);
    if (!vk) return null;
    return { cmd: 'input', t: evt.t, vk };
  }
  return null;
}

const inputQueue = [];
let inputRunning = false;
let inputSock = null;
let inputBuf = '';
let inputWaiters = [];
const heldSessions = new Map(); // connId -> { vks: Set<number>, buttons: Set<number> }

function heldFor(connId) {
  const key = String(connId || 'default');
  let h = heldSessions.get(key);
  if (!h) {
    h = { vks: new Set(), buttons: new Set() };
    heldSessions.set(key, h);
  }
  return h;
}

function resetInputSock() {
  if (inputSock) {
    try { inputSock.destroy(); } catch (_) { /* ignore */ }
    inputSock = null;
  }
  inputBuf = '';
  const ws = inputWaiters;
  inputWaiters = [];
  for (const w of ws) w(false);
}

function getInputSock() {
  if (inputSock && !inputSock.destroyed) return Promise.resolve(inputSock);
  return new Promise((resolve) => {
    const s = net.createConnection(CTRL_PIPE);
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { s.destroy(); } catch (_) { /* ignore */ }
      done(null);
    }, 800);
    s.on('connect', () => {
      clearTimeout(timer);
      inputSock = s;
      done(s);
    });
    s.on('data', (chunk) => {
      inputBuf += chunk.toString('utf8');
      let idx;
      while ((idx = inputBuf.indexOf('\n')) !== -1) {
        const line = inputBuf.slice(0, idx);
        inputBuf = inputBuf.slice(idx + 1);
        const w = inputWaiters.shift();
        if (w) {
          try {
            const parsed = JSON.parse(line);
            w(!!(parsed && parsed.ok));
          } catch (_) {
            w(false);
          }
        }
      }
    });
    s.on('error', () => {
      clearTimeout(timer);
      if (inputSock === s) resetInputSock();
      done(null);
    });
    s.on('close', () => {
      if (inputSock === s) resetInputSock();
    });
  });
}

async function writeInputCommand(cmd) {
  const s = await getInputSock();
  if (!s) return false;
  return new Promise((resolve) => {
    const done = (ok) => {
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      const i = inputWaiters.indexOf(done);
      if (i !== -1) inputWaiters.splice(i, 1);
      // 管道卡超时立即重置连接，防止半开管道阻塞后续所有输入
      resetInputSock();
      done(false);
    }, 500);
    inputWaiters.push(done);
    try {
      s.write(`${JSON.stringify(cmd)}\n`);
    } catch (_) {
      resetInputSock();
      done(false);
    }
  });
}

function enqueueInput(cmd, coalesce = false) {
  return new Promise((resolve) => {
    if (coalesce && inputQueue.length) {
      const last = inputQueue[inputQueue.length - 1];
      if (last.coalesce) {
        last.cmd = cmd;
        last.resolvers.push(resolve);
        return;
      }
    }
    inputQueue.push({ cmd, coalesce, resolvers: [resolve] });
    if (!inputRunning) drainInputQueue();
  });
}

async function drainInputQueue() {
  inputRunning = true;
  while (inputQueue.length) {
    const item = inputQueue.shift();
    let ok = false;
    try {
      ok = await writeInputCommand(item.cmd);
    } catch (_) {
      ok = false;
    }
    for (const r of item.resolvers) {
      try { r(ok); } catch (_) { /* ignore */ }
    }
  }
  inputRunning = false;
}

async function sendInput(evt, opts) {
  if (!evt || typeof evt !== 'object') return false;
  const connId = opts && opts.connId;
  if (evt.t === 'combo' && Array.isArray(evt.keys)) {
    if (isCtrlAltDelKeys(evt.keys)) return sendSas();
    const fromPlatform = (opts && opts.fromPlatform) || evt.fromPlatform;
    const vks = evt.keys
      .map((k) => codeToVk(fromPlatform ? keymap.translateModifier(k, fromPlatform, 'win') : k))
      .filter((v) => v > 0);
    if (!vks.length) return false;
    let ok = true;
    for (const vk of vks) ok = (await enqueueInput({ cmd: 'input', t: 'kd', vk })) && ok;
    for (let i = vks.length - 1; i >= 0; i--) ok = (await enqueueInput({ cmd: 'input', t: 'ku', vk: vks[i] })) && ok;
    return ok;
  }
  const cmd = formatInputCommand(evt, opts);
  if (!cmd) return false;
  if (connId) {
    const h = heldFor(connId);
    if (cmd.t === 'kd') h.vks.add(cmd.vk);
    else if (cmd.t === 'ku') h.vks.delete(cmd.vk);
    else if (cmd.t === 'md') h.buttons.add(cmd.b);
    else if (cmd.t === 'mu') h.buttons.delete(cmd.b);
  }
  return enqueueInput(cmd, cmd.t === 'mm');
}

async function releaseAll(connId) {
  const key = String(connId || 'default');
  const h = heldSessions.get(key);
  if (!h) return;
  const vks = Array.from(h.vks);
  const buttons = Array.from(h.buttons);
  h.vks.clear();
  h.buttons.clear();
  heldSessions.delete(key);
  for (let i = vks.length - 1; i >= 0; i--) {
    await enqueueInput({ cmd: 'input', t: 'ku', vk: vks[i] }).catch(() => {});
  }
  for (const b of buttons) {
    await enqueueInput({ cmd: 'input', t: 'mu', b }).catch(() => {});
  }
}

// -----------------------------------------------------------------------------
// 服务二进制查找与一键管理员安装（对标 ToDesk 服务就绪体验）
// -----------------------------------------------------------------------------
function findServiceExe() {
  if (process.platform !== 'win32') return null;
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'starry-night-service.exe'));
  }
  candidates.push(path.join(__dirname, '..', '..', 'native', 'win-service', 'starry-night-service.exe'));
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) { /* ignore */ }
  }
  return null;
}

async function getServiceStatus() {
  if (process.platform !== 'win32') {
    return { supported: false, available: false, installed: false, exeFound: false };
  }
  const exe = findServiceExe();
  const info = await getDesktopInfo(0);
  if (info && info.ok) {
    return {
      supported: true,
      available: true,
      installed: true,
      exeFound: !!exe,
      version: info.version || '1',
      desktop: info.desktop || '',
      locked: !!info.locked,
      sas: !!info.sas,
      delta: !!info.delta,
    };
  }
  // 管道不可用时查询服务是否已注册但停止
  const installed = await new Promise((resolve) => {
    execFile('sc.exe', ['query', 'StarryNightService'], { windowsHide: true, timeout: 2500 }, (err) => {
      resolve(!err);
    });
  });
  return {
    supported: true,
    available: false,
    installed,
    exeFound: !!exe,
  };
}

async function installServiceElevated() {
  if (process.platform !== 'win32') return { ok: false, error: '仅 Windows 支持系统服务模式' };
  const exe = findServiceExe();
  if (!exe) return { ok: false, error: '当前版本未包含服务程序 starry-night-service.exe，请安装完整版客户端' };
  const escapedExe = exe.replace(/'/g, "''");
  const psCmd = `$p = Start-Process -FilePath '${escapedExe}' -ArgumentList '--install' -Verb RunAs -PassThru -Wait; exit $p.ExitCode`;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { windowsHide: true, timeout: 60000 },
      async (err) => {
        if (err) {
          resolve({ ok: false, error: '未获得管理员权限或服务安装失败' });
          return;
        }
        // 等待服务管道就绪（最多 3 秒）
        for (let i = 0; i < 15; i++) {
          const info = await getDesktopInfo(0);
          if (info && info.ok) {
            resolve({ ok: true, status: await getServiceStatus() });
            return;
          }
          await new Promise((r) => setTimeout(r, 200));
        }
        resolve({ ok: false, error: '服务已注册但未能启动，请检查系统服务管理器中的 StarryNightService' });
      }
    );
  });
}

module.exports = {
  CTRL_PIPE,
  FRAME_PIPE,
  FRAME_HEADER_LEN,
  DELTA_HEADER_LEN,
  codeToVk,
  isCtrlAltDelKeys,
  parseFrames,
  createFrameStreamParser,
  createFrameCoalescer,
  formatInputCommand,
  getDesktopInfo,
  getCachedDesktopInfo,
  isServiceOnlineSync,
  isAvailable,
  isLockedDesktop,
  watchDesktop,
  isCapturing,
  buildStartCapturePayload,
  buildUpdateCapturePayload,
  startCapture,
  updateCapture,
  stopCapture,
  getCursorInfo,
  sendSas,
  wakeDisplay,
  sendInput,
  releaseAll,
  findServiceExe,
  getServiceStatus,
  installServiceElevated,
};
