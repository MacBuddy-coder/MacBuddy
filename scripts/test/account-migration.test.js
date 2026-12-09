'use strict';

// 账号身份迁移（lib.migrateAccountIdentities）回归：
// 1) 旧格式备份（uid 即登录手机号、无独立 accountId）与新登录的同一账号并存时，
//    旧文件应按 昵称/UIN/手机号 认亲后归档为 .legacy.*，面板不再出现重复行；
// 2) 无法认亲的孤立旧记录必须原样保留（宁可多一行也不能错杀唯一登录）；
// 3) 个人账号（accountId 恒等于 uid）不得被通用迁移误归档；
// 4) 企业身份记录（accountId != uid）继续走改名迁移。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const lib = require('../lib.js');

const PHONE_UID = /^\d{8,15}$/;

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workdaddy-account-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeAccount(dir, uid, extraAccount = {}, fileName = null) {
  const record = {
    account: { uid, nickname: uid + '-nick', ...extraAccount },
    auth: { accessToken: 'a.b.c' },
  };
  fs.writeFileSync(path.join(dir, (fileName || uid) + '.info'), JSON.stringify(record));
}

test('旧手机号格式备份与同昵称 uuid 记录并存时归档旧文件', (t) => {
  const dir = path.join(temporaryRoot(t), 'accounts');
  fs.mkdirSync(dir, { recursive: true });
  writeAccount(dir, '15002211140', { nickname: '150****1140' });
  writeAccount(dir, '3207f9d9-0000-4111-8111-000000000000', { nickname: '150****1140', uin: '330115463345' });

  lib.migrateAccountIdentities(path.dirname(dir));

  const names = fs.readdirSync(dir).sort();
  assert.ok(names.includes('3207f9d9-0000-4111-8111-000000000000.info'), 'uuid 记录必须原样保留');
  assert.ok(
    names.some((n) => n.startsWith('15002211140.info.legacy.')),
    '旧手机号文件应改名为 .legacy.* 备份而不是删除'
  );
  assert.equal(PHONE_UID.test('15002211140'), true);
  const listed = lib.listAccounts(path.dirname(dir)).map((a) => a.uid);
  assert.deepEqual(listed, ['3207f9d9-0000-4111-8111-000000000000'], '面板列表只应剩一行');
});

test('账号文件无 phoneNumber 时从 accessToken 载荷推导手机号完成认亲', (t) => {
  // 真实场景：旧格式记录把手机号明文存成昵称（与新记录的脱敏昵称对不上），
  // account 里也没有 phoneNumber，唯一可靠键是从 token 载荷推导的手机号。
  const dir = path.join(temporaryRoot(t), 'accounts');
  fs.mkdirSync(dir, { recursive: true });
  const token = ['hdr', Buffer.from(JSON.stringify({ preferred_username: '15002211140' })).toString('base64url'), 'sig'].join('.');
  fs.writeFileSync(
    path.join(dir, '15002211140.info'),
    JSON.stringify({ account: { uid: '15002211140', nickname: '15002211140' }, auth: { accessToken: token } })
  );
  fs.writeFileSync(
    path.join(dir, '3207f9d9-0000-4111-8111-000000000000.info'),
    JSON.stringify({ account: { uid: '3207f9d9-0000-4111-8111-000000000000', nickname: '150****1140' }, auth: { accessToken: token } })
  );

  lib.migrateAccountIdentities(path.dirname(dir));

  const names = fs.readdirSync(dir).sort();
  assert.ok(names.includes('3207f9d9-0000-4111-8111-000000000000.info'), 'uuid 记录必须原样保留');
  assert.ok(
    names.some((n) => n.startsWith('15002211140.info.legacy.')),
    '旧文件应按 token 手机号认亲后归档'
  );
});

test('无法认亲的孤立旧手机号记录原样保留', (t) => {
  const dir = path.join(temporaryRoot(t), 'accounts');
  fs.mkdirSync(dir, { recursive: true });
  writeAccount(dir, '18900001111', { nickname: '189****1111' });

  lib.migrateAccountIdentities(path.dirname(dir));

  assert.deepEqual(fs.readdirSync(dir), ['18900001111.info'], '没有配对对象时不能动唯一登录');
  assert.equal(lib.listAccounts(path.dirname(dir)).length, 1);
});

test('个人账号（accountId 恒等于 uid）不被通用迁移误归档', (t) => {
  const dir = path.join(temporaryRoot(t), 'accounts');
  fs.mkdirSync(dir, { recursive: true });
  writeAccount(dir, '7254b20c-99f7-43aa-92f9-8f6e7639e145', { nickname: '176****5554' });

  lib.migrateAccountIdentities(path.dirname(dir));

  assert.deepEqual(
    fs.readdirSync(dir),
    ['7254b20c-99f7-43aa-92f9-8f6e7639e145.info'],
    '个人 uuid 记录必须原样保留'
  );
});

test('企业身份记录（accountId != uid）继续走改名迁移', (t) => {
  const dir = path.join(temporaryRoot(t), 'accounts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'legacy-ent-uid.info'),
    JSON.stringify({
      account: { uid: 'legacy-ent-uid', type: 'exclusive', nickname: '企业号' },
      auth: { accessToken: 'a.b.c' },
    })
  );

  lib.migrateAccountIdentities(path.dirname(dir));

  const names = fs.readdirSync(dir);
  assert.equal(names.length, 1, '旧文件应迁移为标准身份文件');
  assert.match(names[0], /^wdent_[0-9a-f]{64}\.info$/, '应改名为 accountIdentity 哈希文件名');
});
