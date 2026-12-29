'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  codeToVk,
  isCtrlAltDelKeys,
  parseFrames,
  createFrameStreamParser,
  createFrameCoalescer,
  formatInputCommand,
  buildStartCapturePayload,
  buildUpdateCapturePayload,
  FRAME_HEADER_LEN,
  DELTA_HEADER_LEN,
} = require('../../src/main/service-bridge');

function makeFrame(width, height, fillByte) {
  const payload = Buffer.alloc(width * height * 4, fillByte);
  const header = Buffer.alloc(FRAME_HEADER_LEN);
  header.write('PPDF', 0, 'ascii');
  header.writeUInt32LE(width, 4);
  header.writeUInt32LE(height, 8);
  header.writeUInt32LE(payload.length, 12);
  return Buffer.concat([header, payload]);
}

function makeJpegFrame(width, height, payloadBytes) {
  const payload = Buffer.from(payloadBytes);
  const header = Buffer.alloc(FRAME_HEADER_LEN);
  header.write('PPDJ', 0, 'ascii');
  header.writeUInt32LE(width, 4);
  header.writeUInt32LE(height, 8);
  header.writeUInt32LE(payload.length, 12);
  return Buffer.concat([header, payload]);
}

function makeDeltaFrame(fullW, fullH, x, y, w, h, fillByte) {
  const payload = Buffer.alloc(w * h * 4, fillByte);
  const header = Buffer.alloc(DELTA_HEADER_LEN);
  header.write('PPDR', 0, 'ascii');
  header.writeUInt32LE(fullW, 4);
  header.writeUInt32LE(fullH, 8);
  header.writeUInt32LE(x, 12);
  header.writeUInt32LE(y, 16);
  header.writeUInt32LE(w, 20);
  header.writeUInt32LE(h, 24);
  header.writeUInt32LE(payload.length, 28);
  return Buffer.concat([header, payload]);
}

test('codeToVk：常见按键、数字字母、Win 键与功能键映射', () => {
  assert.strictEqual(codeToVk('KeyA'), 0x41);
  assert.strictEqual(codeToVk('Digit5'), 0x35);
  assert.strictEqual(codeToVk('Enter'), 0x0d);
  assert.strictEqual(codeToVk('Backspace'), 0x08);
  assert.strictEqual(codeToVk('MetaLeft'), 0x5b);
  assert.strictEqual(codeToVk('PrintScreen'), 0x2c);
  assert.strictEqual(codeToVk('F12'), 0x7b);
  assert.strictEqual(codeToVk('F24'), 0x87);
  assert.strictEqual(codeToVk('UnknownKey'), 0);
});

test('isCtrlAltDelKeys：识别 Ctrl+Alt+Del 组合键', () => {
  assert.strictEqual(isCtrlAltDelKeys(['ControlLeft', 'AltLeft', 'Delete']), true);
  assert.strictEqual(isCtrlAltDelKeys(['ControlRight', 'AltRight', 'NumpadDecimal']), true);
  assert.strictEqual(isCtrlAltDelKeys(['ControlLeft', 'ShiftLeft', 'Escape']), false);
});

test('parseFrames：兼容 PPDF 完整帧、PPDJ JPEG 帧与 PPDR 脏矩形增量帧（含半包与噪声）', () => {
  const f1 = makeFrame(2, 2, 0x11);
  const j1 = makeJpegFrame(1280, 720, [0xff, 0xd8, 0xff, 0xd9]);
  const d1 = makeDeltaFrame(1920, 1080, 100, 200, 4, 3, 0x33);
  const f2 = makeFrame(1, 2, 0x22);
  const combined = Buffer.concat([Buffer.from('NOISE'), f1, j1, d1, f2.subarray(0, 10)]);
  const r1 = parseFrames(combined);
  assert.strictEqual(r1.frames.length, 3);
  assert.strictEqual(r1.frames[0].width, 2);
  assert.strictEqual(r1.frames[0].height, 2);
  assert.strictEqual(r1.frames[0].bgra[0], 0x11);

  assert.strictEqual(r1.frames[1].width, 1280);
  assert.strictEqual(r1.frames[1].height, 720);
  assert.deepStrictEqual(Array.from(r1.frames[1].jpeg), [0xff, 0xd8, 0xff, 0xd9]);

  assert.strictEqual(r1.frames[2].delta, true);
  assert.strictEqual(r1.frames[2].width, 1920);
  assert.strictEqual(r1.frames[2].height, 1080);
  assert.strictEqual(r1.frames[2].x, 100);
  assert.strictEqual(r1.frames[2].y, 200);
  assert.strictEqual(r1.frames[2].w, 4);
  assert.strictEqual(r1.frames[2].h, 3);
  assert.strictEqual(r1.frames[2].rgba.length, 4 * 3 * 4);
  assert.strictEqual(r1.frames[2].rgba[0], 0x33);

  const r2 = parseFrames(Buffer.concat([r1.rest, f2.subarray(10)]));
  assert.strictEqual(r2.frames.length, 1);
  assert.strictEqual(r2.frames[0].width, 1);
  assert.strictEqual(r2.frames[0].height, 2);
  assert.strictEqual(r2.frames[0].bgra[0], 0x22);
  assert.strictEqual(r2.rest.length, 0);
});

test('formatInputCommand：鼠标物理坐标、滚轮缩放、跨平台修饰键规整', () => {
  assert.deepStrictEqual(formatInputCommand({ t: 'mm', x: 0.5, y: 0.25 }), { cmd: 'input', t: 'mm', x: 0.5, y: 0.25 });
  assert.deepStrictEqual(
    formatInputCommand({ t: 'mm', x: 0.5, y: 0.25 }, { physPos: { x: 960, y: 270 } }),
    { cmd: 'input', t: 'mm', x: 0.5, y: 0.25, px: 960, py: 270 }
  );
  assert.deepStrictEqual(formatInputCommand({ t: 'md', b: 0 }), { cmd: 'input', t: 'md', b: 0 });
  assert.deepStrictEqual(formatInputCommand({ t: 'wh', dx: 0, dy: 100 }), { cmd: 'input', t: 'wh', dx: 0, dy: 120 });
  assert.deepStrictEqual(formatInputCommand({ t: 'kd', code: 'Enter' }), { cmd: 'input', t: 'kd', vk: 0x0d });
  // Mac 控制端按 Command（MetaLeft）映射为 Windows 左 Ctrl（0xa2）
  assert.deepStrictEqual(
    formatInputCommand({ t: 'kd', code: 'MetaLeft' }, { fromPlatform: 'mac' }),
    { cmd: 'input', t: 'kd', vk: 0xa2 }
  );
  assert.strictEqual(formatInputCommand({ t: 'kd', code: 'Unknown' }), null);
});

test('服务抓屏控制指令：支持 drawCursor 开关（配合 0ms 本机指针消除双指针重影）', () => {
  assert.deepStrictEqual(buildStartCapturePayload({ width: 1920, height: 1080 }), {
    cmd: 'start-capture', x: 0, y: 0, w: 1920, h: 1080, maxW: 1920, fps: 60, drawCursor: true,
  });
  assert.deepStrictEqual(buildStartCapturePayload({ x: 10, y: 20, width: 2560, height: 1440, maxW: 0, fps: 60, drawCursor: false }), {
    cmd: 'start-capture', x: 10, y: 20, w: 2560, h: 1440, maxW: 0, fps: 60, drawCursor: false,
  });
  assert.deepStrictEqual(buildUpdateCapturePayload({ maxW: 0, fps: 60, drawCursor: false }), {
    cmd: 'update-capture', maxW: 0, fps: 60, drawCursor: false,
  });
  assert.deepStrictEqual(buildUpdateCapturePayload({ drawCursor: true }), {
    cmd: 'update-capture', drawCursor: true,
  });
});

test('createFrameStreamParser：O(N) 分片重组（含噪声前缀、逐小片拆包与连包）', () => {
  const got = [];
  const parser = createFrameStreamParser((f) => got.push(f));
  const d1 = makeDeltaFrame(64, 64, 4, 8, 10, 6, 0xaa);
  const d2 = makeDeltaFrame(64, 64, 20, 12, 8, 4, 0xbb);
  const stream = Buffer.concat([Buffer.from('XX'), d1, d2]);
  // 按 17 字节碎片喂入，验证跨头、跨负载与连包均准确无丢帧
  for (let i = 0; i < stream.length; i += 17) {
    parser.push(stream.subarray(i, Math.min(stream.length, i + 17)));
  }
  assert.strictEqual(got.length, 2);
  assert.strictEqual(got[0].delta, true);
  assert.strictEqual(got[0].x, 4);
  assert.strictEqual(got[0].y, 8);
  assert.strictEqual(got[0].w, 10);
  assert.strictEqual(got[0].h, 6);
  assert.strictEqual(got[0].rgba[0], 0xaa);
  assert.strictEqual(got[1].x, 20);
  assert.strictEqual(got[1].y, 12);
  assert.strictEqual(got[1].rgba[0], 0xbb);
});

test('createFrameCoalescer：多个脏矩形在渲染忙时自动合并为单一包围盒且保留全部像素', () => {
  const c = createFrameCoalescer();
  // 首帧完整初始化 8x8 白色（0xff）
  c.push({ delta: true, width: 8, height: 8, x: 0, y: 0, w: 8, h: 8, rgba: Buffer.alloc(8 * 8 * 4, 0xff) });
  const init = c.take();
  assert.strictEqual(init.w, 8);
  assert.strictEqual(init.h, 8);
  assert.strictEqual(c.hasPending(), false);

  // 渲染忙期间连续到达两个不相邻脏矩形：(1,1,2x2)=0x11 与 (5,4,2x2)=0x22
  c.push({ delta: true, width: 8, height: 8, x: 1, y: 1, w: 2, h: 2, rgba: Buffer.alloc(2 * 2 * 4, 0x11) });
  c.push({ delta: true, width: 8, height: 8, x: 5, y: 4, w: 2, h: 2, rgba: Buffer.alloc(2 * 2 * 4, 0x22) });
  assert.strictEqual(c.hasPending(), true);
  const merged = c.take();
  assert.strictEqual(merged.x, 1);
  assert.strictEqual(merged.y, 1);
  assert.strictEqual(merged.w, 6); // 1..7
  assert.strictEqual(merged.h, 5); // 1..6
  // 左上角 (1,1) -> 局部 (0,0) 应为 0x11；右下 (5,4) -> 局部 (4,3) 应为 0x22；未改处 (3,2) -> 局部 (2,1) 保持 0xff
  assert.strictEqual(merged.rgba[0], 0x11);
  assert.strictEqual(merged.rgba[(3 * 6 + 4) * 4], 0x22);
  assert.strictEqual(merged.rgba[(1 * 6 + 2) * 4], 0xff);
  assert.strictEqual(c.hasPending(), false);
});
