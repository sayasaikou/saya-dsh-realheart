/**
 * 文风档位（2026-12-02）
 *
 * 两组测试：纯函数（档位渲染）+ 注入（真启插件，看它在不在、选 off 时有没有偷偷漏进去）。
 *
 * 为什么注入这一层必须测：`renderStylePack` 对而注入没接上，是很常见的一类空转 ——
 * 配置写了、设置页也显示了，输出一个字没变。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderStylePack, PACKS, PACK_NAMES } from '../lib/stylepacks.mjs';

test('三档都存在，且每档都同时管住结构、文采、事实三件事', () => {
  assert.deepEqual(PACK_NAMES.sort(), ['answer', 'chat', 'creative', 'human', 'off'].sort());
  for (const name of ['answer', 'creative', 'chat', 'human']) {
    const t = PACKS[name].text;
    assert.ok(t.length > 60, name + ' 太短了，压不住');
    assert.match(t, /文风/, name + ' 缺标题');
    // 每档都要有可执行的约束：要么有禁令（不/别），要么有明确的动作要求（照这个做）
    assert.match(t, /[不别]|照用|另说|写/g, name + ' 没有可执行的约束');
  }
  // answer 必须堵编造 —— 这是四组实验里最危险的一条（C 组就是这么翻的）
  assert.match(PACKS.answer.text, /编造|不编/, 'answer 档没堵编造');
  // creative 必须关掉"我不确定"那套，改成可感细节
  assert.match(PACKS.creative.text, /可感|材质|声音/, 'creative 档没给正向要求');
  assert.ok(!PACKS.creative.text.includes('我不确定'), 'creative 档不该要求说不确定（描写题会溢）');
  // chat 要治的是记账称重腔
  assert.match(PACKS.chat.text, /记账|称重|物证/, 'chat 档没治记账腔');
  // human 档：许可 + 边界都要有（只给许可不给边界，就会演成夸张）
  assert.match(PACKS.human.text, /反应|情绪/, 'human 档没给"可以有反应"的许可');
  assert.match(PACKS.human.text, /信息一条不能少|信息.{0,4}不能少/, 'human 档缺"信息不能少"的边界');
  assert.match(PACKS.human.text, /别为显情绪而夸张|刻意夸张/, 'human 档缺"别演"的边界');
  // 与人格规格的兼容性：人格要求多用语尾，这里不能把它读成"禁语气词"
  assert.match(PACKS.human.text, /语气词照用/, 'human 档没写明"语气词照用"（会被读成禁语尾）');
  assert.match(PACKS.human.text, /写景、?写戏另说/, 'human 档的比喻限制没给创作场景开口子');
});

test('渲染：off 不注入、选了档位给文本、自定义整段覆盖', () => {
  assert.equal(renderStylePack('off'), '');
  assert.equal(renderStylePack(''), '');
  assert.equal(renderStylePack(undefined), '');
  assert.equal(renderStylePack('不存在的档'), '');
  assert.match(renderStylePack('answer'), /答题/);
  assert.match(renderStylePack('chat'), /闲聊/);
  // 自定义覆盖优先于档位
  assert.equal(renderStylePack('answer', '  用文言文回答  '), '用文言文回答');
  assert.equal(renderStylePack('off', '只写三句话'), '只写三句话');
});

const HOME = await mkdtemp(join(tmpdir(), 'rh-sp-'));
process.env.DSH_HOME = HOME;
const { apply } = await import('../index.mjs');
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

async function boot(extra = {}) {
  const root = await mkdtemp(join(tmpdir(), 'rh-sp-s-'));
  const stateDir = join(root, 'state');
  await mkdir(stateDir, { recursive: true });
  const handlers = [];
  const tools = new Map();
  apply({
    logger: { info: () => {}, error: () => {} },
    get: (n) => (n === 'tools' ? { register: (d) => tools.set(d.name, d) } : undefined),
    on: (name, fn, opts) => handlers.push({ name, fn, opts }),
  }, { stateDir, servePage: false, freeTime: false, announceOnInstall: false, ...extra });
  await settle();
  const inj = handlers.find((x) => x.name === 'system-prompt/assemble');
  const out = await inj.fn({ sections: [] }, {}, async () => ({ sections: [] }));
  return { root, out };
}

test('注入：选 answer 档，段真的出现了；默认 off 时一个字都没有', async () => {
  const on = await boot({ stylePack: 'answer' });
  try {
    const sec = on.out.sections.find((s) => s.name === 'realheart:style-pack');
    assert.ok(sec, '选了档位但注入里没有这一段');
    assert.match(sec.text, /答题/, sec.text);
    assert.match(sec.text, /单句成段|单独成段/, '核心禁令没进去');
  } finally {
    await rm(on.root, { recursive: true, force: true });
  }

  const off = await boot();
  try {
    const sec = off.out.sections.find((s) => s.name === 'realheart:style-pack');
    assert.equal(sec, undefined, '没选档位却注入了 —— 默认必须是 off');
  } finally {
    await rm(off.root, { recursive: true, force: true });
  }
});

test('注入：自定义文本能覆盖档位，且不会被别的内容稀释', async () => {
  const h = await boot({ stylePack: 'chat', stylePackText: '只写三句话，不要比喻。' });
  try {
    const sec = h.out.sections.find((s) => s.name === 'realheart:style-pack');
    assert.ok(sec);
    assert.match(sec.text, /只写三句话/);
    assert.ok(!sec.text.includes('记账'), '自定义文本应整段覆盖档位，不该和档位混在一起');
  } finally {
    await rm(h.root, { recursive: true, force: true });
  }
});
