const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CATEGORY_DEFS,
  readSessionTelemetry,
  resetTelemetryState,
} = require('../capsule-telemetry.js');

const SESSION_ID = '11111111-2222-3333-4444-555555555555';

function tmpRoot(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `capsule-tel-${name}-`));
}

/** 写一个 projects/<项目>/<id>.jsonl，返回 dataRoot。 */
function writeSession(dataRoot, lines, project = 'proj-a', sessionId = SESSION_ID) {
  const dir = path.join(dataRoot, 'projects', project);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return file;
}

function usageMessage(ts, input, output, cacheRead) {
  return {
    type: 'message',
    role: 'assistant',
    timestamp: ts,
    message: {
      model: 'test-model',
      usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead },
    },
  };
}

test.beforeEach(() => resetTelemetryState());

test('无 sessionId / 无 dataRoot 时返回完整降级结构且不抛错', () => {
  for (const args of [[null, {}], ['', { dataRoot: '/nope' }], [SESSION_ID, {}], [SESSION_ID, null]]) {
    const t = readSessionTelemetry(args[0], args[1]);
    assert.equal(t.hasData, false);
    assert.equal(t.usedTokens, 0);
    assert.equal(t.categories, null);
    assert.equal(t.lastCachePct, null);
    assert.equal(t.maxTokens, 300000);
    assert.equal(t.remainingTokens, 300000);
    assert.equal(typeof t.now, 'number');
  }
});

test('dataRoot 不存在（刚装的客户端）时优雅降级', () => {
  const t = readSessionTelemetry(SESSION_ID, { dataRoot: path.join(os.tmpdir(), 'definitely-missing-xyz') });
  assert.equal(t.hasData, false);
  assert.equal(t.requestCount, 0);
  assert.equal(t.creditsTotal, null);
});

test('解析 5 类构成、缓存命中率与速率', () => {
  const root = tmpRoot('full');
  const t0 = 1_700_000_000_000;
  writeSession(root, [
    { type: 'message', role: 'user', timestamp: t0 },
    usageMessage(t0 + 2000, 10000, 200, 9000),
    {
      type: 'context-usage',
      timestamp: t0 + 2100,
      contextTokens: 50000,
      usageByCategory: { systemPrompt: 1000, conversation: 20000, tools: 5000, mcp: 3000, skills: 500, version: 1 },
    },
    usageMessage(t0 + 5000, 50000, 300, 40000),
  ]);

  const t = readSessionTelemetry(SESSION_ID, { dataRoot: root, fallbackMaxTokens: 300000 });
  assert.equal(t.hasData, true);
  assert.equal(t.usedTokens, 50000);
  assert.equal(t.maxTokens, 300000);
  assert.equal(t.remainingTokens, 250000);
  assert.equal(t.usedPct, 16.7);
  assert.equal(t.requestCount, 2);
  assert.equal(t.model, 'test-model');

  // 5 类构成：按固定顺序，version 等非定义字段被忽略
  assert.equal(t.categories.length, 5);
  assert.deepEqual(t.categories.map((c) => c.key), CATEGORY_DEFS.map((c) => c.key));
  assert.equal(t.categories[0].tokens, 1000);
  assert.equal(t.categories[1].pctOfWindow, 6.7);

  // 本次缓存：最后一次 input 50000 / cacheRead 40000 = 80%
  assert.equal(t.lastCachePct, 80);
  // 累计：(9000 + 40000) / (10000 + 50000) = 81.7%
  assert.equal(t.totalCachePct, 81.7);
  assert.equal(t.totalInput, 60000);
  assert.equal(t.totalOutput, 500);
  // 首个请求 input 10000 >= 2000 且命中率 90% >= 0.1，不计未命中
  assert.equal(t.cacheMissCount, 0);
  assert.equal(typeof t.lastTps, 'number');
  assert.ok(t.lastTps > 0);
});

test('大请求几乎未命中缓存时计入 cacheMissCount', () => {
  const root = tmpRoot('miss');
  const t0 = 1_700_000_000_000;
  writeSession(root, [
    { type: 'message', role: 'user', timestamp: t0 },
    usageMessage(t0 + 3000, 20000, 100, 0),
  ]);
  const t = readSessionTelemetry(SESSION_ID, { dataRoot: root });
  assert.equal(t.cacheMissCount, 1);
  assert.equal(t.lastCachePct, 0);
});

test('仅 context-usage 无 message.usage 时仍给出构成与已用量', () => {
  const root = tmpRoot('ctxonly');
  writeSession(root, [
    { type: 'context-usage', timestamp: 1_700_000_000_000, contextTokens: 12000, usageByCategory: { systemPrompt: 500, mcp: 200 } },
  ]);
  const t = readSessionTelemetry(SESSION_ID, { dataRoot: root });
  assert.equal(t.usedTokens, 12000);
  assert.equal(t.requestCount, 0);
  assert.equal(t.lastCachePct, null);
  assert.equal(t.categories.length, 2);
});

test('多 profile 的索引互不串扰', () => {
  const rootA = tmpRoot('a');
  const rootB = tmpRoot('b');
  const idB = '99999999-8888-7777-6666-555555555555';
  writeSession(rootA, [usageMessage(1_700_000_000_000, 1000, 10, 500)]);
  writeSession(rootB, [usageMessage(1_700_000_000_000, 7777, 10, 0)], 'proj-b', idB);

  const a = readSessionTelemetry(SESSION_ID, { dataRoot: rootA });
  const b = readSessionTelemetry(idB, { dataRoot: rootB });
  const aAgain = readSessionTelemetry(SESSION_ID, { dataRoot: rootA });

  assert.equal(a.usedTokens, 1000);
  assert.equal(b.usedTokens, 7777);
  assert.equal(aAgain.usedTokens, 1000, '同一 sessionId 在不同 dataRoot 下不能互相覆盖');
});

test('CodeBuddy profile 不查 sessions 表（该表不存在）且只用 jsonl', () => {
  const root = tmpRoot('cb');
  // 造一个只有 conversations 表的 db，验证不会因缺 sessions 表而抛错
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(root, 'codebuddy.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE conversations (id TEXT, title TEXT)');
  db.close();

  writeSession(root, [usageMessage(1_700_000_000_000, 3000, 50, 2000)]);
  const t = readSessionTelemetry(SESSION_ID, { dataRoot: root, sessionDb: dbPath, kind: 'codebuddy' });
  assert.equal(t.hasData, true);
  assert.equal(t.usedTokens, 3000);
  assert.equal(t.creditsTotal, null);
  assert.equal(t.title, '', 'CodeBuddy 无 sessions 表，标题留空而不是抛错');
});

test('同一文件内容变化后重新解析（缓存按 ino/size/mtime 失效）', () => {
  const root = tmpRoot('cache');
  const file = writeSession(root, [usageMessage(1_700_000_000_000, 1000, 10, 500)]);
  const first = readSessionTelemetry(SESSION_ID, { dataRoot: root });
  assert.equal(first.usedTokens, 1000);

  fs.writeFileSync(file, [
    JSON.stringify(usageMessage(1_700_000_000_000, 1000, 10, 500)),
    JSON.stringify(usageMessage(1_700_000_010_000, 9000, 20, 100)),
  ].join('\n') + '\n', 'utf8');

  const second = readSessionTelemetry(SESSION_ID, { dataRoot: root });
  assert.equal(second.usedTokens, 9000);
  assert.equal(second.requestCount, 2);
});

test('畸形行与空文件不影响解析', () => {
  const root = tmpRoot('bad');
  const dir = path.join(root, 'projects', 'p');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SESSION_ID}.jsonl`);
  fs.writeFileSync(file, 'not-json\n{"broken":\n\n' + JSON.stringify(usageMessage(1_700_000_000_000, 500, 5, 100)) + '\n', 'utf8');
  const t = readSessionTelemetry(SESSION_ID, { dataRoot: root });
  assert.equal(t.hasData, true);
  assert.equal(t.requestCount, 1);
});

test('sessionDb 指向不存在的文件时降级为纯 jsonl', () => {
  const root = tmpRoot('nodb');
  writeSession(root, [usageMessage(1_700_000_000_000, 4000, 30, 3000)]);
  const t = readSessionTelemetry(SESSION_ID, {
    dataRoot: root,
    sessionDb: path.join(root, 'missing.db'),
    kind: 'workbuddy',
  });
  assert.equal(t.hasData, true);
  assert.equal(t.usedTokens, 4000);
  assert.equal(t.maxTokens, 300000);
});
