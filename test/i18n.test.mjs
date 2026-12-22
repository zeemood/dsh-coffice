import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DICT } from '../src/i18n.js'
import { localizeHostError, localizeHostPayload } from '../src/host-i18n.js'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const clientSource = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
const placeholders = (text) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort()

test('Chinese and English dictionaries expose the same populated keys', () => {
  assert.deepEqual(Object.keys(DICT.en).sort(), Object.keys(DICT.zh).sort())
  for (const [key, text] of Object.entries(DICT.zh)) {
    assert.ok(typeof text === 'string' && text.trim(), `empty zh copy: ${key}`)
    assert.ok(typeof DICT.en[key] === 'string' && DICT.en[key].trim(), `empty en copy: ${key}`)
    assert.doesNotMatch(DICT.en[key], /[\u3400-\u9fff]/, `Chinese left in English copy: ${key}`)
    assert.deepEqual(placeholders(DICT.en[key]), placeholders(text), `placeholder mismatch: ${key}`)
  }
})

test('every literal t(key) call in the settings client has both translations', () => {
  const keys = [...clientSource.matchAll(/\bt\(\s*['"]([a-zA-Z][\w.]*)['"]/g)].map((match) => match[1])
  assert.ok(keys.length > 100, 'client copy should mostly use translation keys')
  for (const key of keys.filter((key) => !key.endsWith('.'))) {
    assert.ok(key in DICT.zh, `missing zh key referenced by client: ${key}`)
    assert.ok(key in DICT.en, `missing en key referenced by client: ${key}`)
  }
  const categories = ['working', 'after', 'returnSession', 'basic', 'switchOn']
  for (const group of categories) {
    assert.ok(`rules.${group}` in DICT.zh, `missing zh rule group: ${group}`)
    assert.ok(`rules.${group}` in DICT.en, `missing en rule group: ${group}`)
  }
})

test('dynamically selected URL validation messages have translations', () => {
  for (const key of ['urlEmpty', 'urlInvalid', 'urlProtocol', 'urlLocal']) {
    const id = `settings.${key}`
    assert.ok(DICT.zh[id], `missing zh copy: ${id}`)
    assert.ok(DICT.en[id], `missing en copy: ${id}`)
  }
})

test('every rule group has short help copy in both languages', () => {
  for (const group of ['working', 'after', 'returnSession', 'basic', 'switchOn']) {
    for (const locale of ['zh', 'en']) {
      const id = `rules.help.${group}`
      assert.ok(DICT[locale][id], `missing ${locale} help copy: ${id}`)
    }
  }
  assert.match(DICT.zh['rules.help.returnSession'], /审批/)
  assert.match(DICT.en['rules.help.returnSession'], /approval/i)
})

test('the English interface calls a 伴工室 a Coffice', () => {
  assert.equal(DICT.zh['panel.title'], '伴工室')
  assert.equal(DICT.en['panel.title'], 'Coffice')
  for (const [key, text] of Object.entries(DICT.en)) assert.doesNotMatch(text, /伴工室|方案|方案设计/, key)
})

test('Host error text is localized only for English requests', () => {
  assert.equal(localizeHostError('不允许从本机或内网地址加载资源', 'en'), 'Local and private-network addresses are not allowed')
  assert.equal(localizeHostError('伴工室不存在', 'zh-CN'), '伴工室不存在')
  assert.equal(localizeHostError('远程资源加载失败：HTTP 403', 'en-US'), 'Could not load remote resource: HTTP 403')
  assert.equal(
    localizeHostError('远程资源加载失败：资源超过 512KB 上限', 'en'),
    'Could not load remote resource: Resource exceeds the 512 KB limit',
  )
  assert.equal(
    localizeHostError('远程资源加载失败：不允许从本机或内网地址加载资源', 'en'),
    'Could not load remote resource: Local and private-network addresses are not allowed',
  )
  const payload = { ok: false, error: '房间标识无效', task: { error: '插件已停用' }, tasks: [{ error: '此命令已经在运行' }] }
  assert.deepEqual(localizeHostPayload(payload, 'en'), {
    ok: false,
    error: 'Invalid room ID',
    task: { error: 'Plugin is disabled' },
    tasks: [{ error: 'This command is already running' }],
  })
  assert.equal(localizeHostPayload(payload, 'zh').error, '房间标识无效')
})
