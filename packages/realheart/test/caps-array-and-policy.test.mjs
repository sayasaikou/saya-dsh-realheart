/**
 * 生图链路那三个缺陷的回归测试（2026-12-01）
 *
 * 起点是云端那份汇报：`image` 传数组被静默拼成逗号串 → ENOENT。
 * 这里的每一条都对着「不该再发生的那件事」，不是对着实现细节。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// fill 是内部函数，不导出 —— 通过 public 的 runCapability 走一遍不现实（会真的发请求）。
// 所以这条测试直接读源码里的实现来跑：复制函数体在本地求值。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'lib', 'caps.mjs'), 'utf8');

/** 从源码里抠出一个函数（连同它依赖的 briefArr），在本文件里求值。 */
function extract(name) {
  const i = SRC.indexOf(`function ${name}(`);
  assert.ok(i > 0, `源码里找不到 ${name}`);
  const j = SRC.indexOf('\n}', i);
  return SRC.slice(i, j + 2);
}

const sandbox = {};
new Function('sandbox', `${extract('briefArr')}\n${extract('fill')}\nsandbox.fill = fill;`)(sandbox);
const { fill } = sandbox;

test('整值替换保留类型：数组还是数组（多参考图靠这条活下来）', () => {
  const arr = ['file:/a/立绘.jpeg', 'file:/b/三视图.png'];
  assert.deepEqual(fill('{{image}}', { image: arr }), arr, '整值替换把数组拍成了字符串');
  assert.deepEqual(fill('  {{image}}  ', { image: arr }), arr, '前后有空格也该按整值处理');
  assert.equal(fill('{{image}}', { image: 'file:/a.png' }), 'file:/a.png');
  assert.equal(fill('{{image}}', { image: null }), '');
});

test('夹在文字里的数组：明确报错，而不是拼成逗号串', () => {
  const vars = { image: ['file:/a/立绘.jpeg', 'file:/b/三视图.png'] };
  assert.throws(
    () => fill('参考这张：{{image}}', vars),
    (e) => {
      assert.match(e.message, /只接受一个值/, '没说清是形状问题：' + e.message);
      assert.match(e.message, /2 个/, '没报个数：' + e.message);
      assert.match(e.message, /ENOENT/, '没解释那个误导性报错从哪来：' + e.message);
      assert.match(e.message, /分两次调用|bodyTemplate/, '没给出路：' + e.message);
      // 关键：不能把逗号拼起来的假路径当成"路径"抛出去
      assert.ok(!/file:\/a\/立绘\.jpeg,file:/.test(e.message), '还是把拼接结果当路径了');
      return true;
    },
  );
});

test('单值照常填；空值照常变空串（不许把正常路径搞坏）', () => {
  assert.equal(fill('{{image}}', { image: 'file:/a/b.png' }), 'file:/a/b.png');
  assert.equal(fill('{{image}}', { image: undefined }), '');
  assert.equal(fill('{{image}}', { image: null }), '');
  assert.equal(fill('{{size}}', { size: '1024x1024' }), '1024x1024');
  // 非字符串模板原样返回
  assert.deepEqual(fill({ a: 1 }, {}), { a: 1 });
});

test('数组报错信息要截短：不能把整条 data URI 甩进对话', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(5000);
  try {
    fill('{{image}}', { image: [big, big] });
    assert.fail('该报错没报');
  } catch (e) {
    assert.ok(e.message.length < 400, '报错太长（' + e.message.length + ' 字），会灌进对话');
  }
});

test('BODY_SKIP 的注释与实现对齐（image 不在里面）', () => {
  // 这条钉的是汇报里指出的"注释说排除、代码放行" ——
  const m = /const BODY_SKIP = new Set\(\[([^\]]*)\]\)/.exec(SRC);
  assert.ok(m, '找不到 BODY_SKIP 定义');
  assert.ok(!/'image'/.test(m[1]), 'BODY_SKIP 里不该有 image（那是 bodyExtra 要用的占位符）');
  assert.ok(/'image_url'/.test(m[1]), 'BODY_SKIP 里该有 image_url');
  const chat = /const BODY_SKIP_CHAT = new Set\(\[([^\]]*)\]\)/.exec(SRC);
  assert.ok(chat && /'image'/.test(chat[1]), 'chat 那条路才该排掉 image');
});

test('失败信息：内容审核要给出中文解释，别让 agent 当网络问题重试', () => {
  const fn = {};
  new Function('sandbox', `${extract('httpFail')}\nsandbox.httpFail = httpFail;`)(fn);
  const { httpFail } = fn;

  const policy = httpFail({ id: 'ark-image-ref' }, {
    status: 400,
    text: '{"error":{"code":"OutputImageSensitiveContentDetected.PolicyViolation","message":"...copyright restrictions"}}',
  });
  assert.match(policy, /出图后/, '没说清是出图之后拦的：' + policy);
  assert.match(policy, /不是网络问题/, '没排除网络误判：' + policy);
  assert.match(policy, /原创角色设定/, '没给可行绕法：' + policy);
  assert.match(policy, /caps-calls\.jsonl/, '没指向证据：' + policy);

  // 普通 500 不该被这段污染
  const plain = httpFail({}, { status: 500, text: 'internal error' });
  assert.ok(!plain.includes('出图后'), '普通错误被塞了审核解释：' + plain);
  assert.match(plain, /HTTP 500/);

  // 401 有自己的一句
  assert.match(httpFail({}, { status: 401, text: '' }), /鉴权/);
});

test('数组参考图会逐个内联成 data URI 数组（0.7.15 起这是功能不是错误）', async () => {
  // inlineFileDeep 是内部函数，同样从源码里抠出来求值：数组要保持数组，元素各自内联
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const HERE = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(HERE, '..', 'lib', 'caps.mjs'), 'utf8');
  const i = src.indexOf('async function inlineFileDeep(');
  const j = src.indexOf('\n}', i);
  const body = src.slice(i, j + 2);

  // 造一个假的 inlineFileAsDataUri：只认 file: 前缀，返回可辨认的串
  const sandbox = { inlineFileAsDataUri: async (p) => 'data:image/x;base64,' + p };
  new Function('sandbox', `const inlineFileAsDataUri = sandbox.inlineFileAsDataUri;\n${body}\nsandbox.inlineFileDeep = inlineFileDeep;`)(sandbox);
  const { inlineFileDeep } = sandbox;

  assert.deepEqual(
    await inlineFileDeep(['file:/a.jpeg', 'file:/b.png']),
    ['data:image/x;base64,/a.jpeg', 'data:image/x;base64,/b.png'],
    '数组没有逐个内联',
  );
  assert.equal(await inlineFileDeep('file:/a.jpeg'), 'data:image/x;base64,/a.jpeg', '单值行为变了');
  assert.equal(await inlineFileDeep('https://x/y.png'), 'https://x/y.png', 'http 地址不该被动');
  assert.deepEqual(await inlineFileDeep({ k: ['file:/a'] }), { k: ['data:image/x;base64,/a'] }, '嵌套结构没处理');
});
