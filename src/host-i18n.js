// English messages for errors the Host sends to the settings UI.
// Host helpers keep short internal Chinese messages; the HTTP boundary localizes them
// from the Accept-Language header sent by the client.
const ENGLISH = new Map([
  ['链接格式无效', 'Invalid URL'],
  ['只支持 http/https 链接', 'Only http and https URLs are supported'],
  ['链接不能包含账号密码', 'URL must not include a username or password'],
  ['不允许从本机或内网地址加载资源', 'Local and private-network addresses are not allowed'],
  ['资源超过 512KB 上限', 'Resource exceeds the 512 KB limit'],
  ['当前环境不支持下载远程资源', 'Remote downloads are not supported in this environment'],
  ['重定向次数过多', 'Too many redirects'],
  ['重定向缺少 Location', 'Redirect has no Location header'],
  ['此命令已经在运行', 'This command is already running'],
  ['插件已停用', 'Plugin is disabled'],
  ['伴工室或规则标识无效', 'Invalid Coffice or rule ID'],
  ['存储操作无效', 'Invalid storage operation'],
  ['存储键无效', 'Invalid storage key'],
  ['存储值必须是 JSON 数据', 'Stored value must be JSON data'],
  ['单个存储值超过 100KB 上限', 'A stored value exceeds the 100 KB limit'],
  ['存储值无法序列化', 'Could not serialize the stored value'],
  ['该规则的 GM 存储总量超过 300KB 上限', 'This rule exceeds the 300 KB GM storage limit'],
  ['请求格式不受支持', 'Unsupported request format'],
  ['请求体无效', 'Invalid request body'],
  ['房间标识无效', 'Invalid room ID'],
  ['伴工室不存在', 'Coffice not found'],
  ['命令或规则标识无效', 'Invalid command or rule ID'],
  ['规则标识无效', 'Invalid rule ID'],
  ['zip too small', 'ZIP file is too small'],
  ['zip end not found', 'ZIP end record not found'],
  ['zip directory invalid', 'Invalid ZIP directory'],
  ['zip entry invalid', 'Invalid ZIP entry'],
  ['zip archive too large', 'ZIP archive is too large'],
  ['zip local header invalid', 'Invalid ZIP local header'],
  ['zip data truncated', 'ZIP data is truncated'],
  ['unsupported zip method', 'Unsupported ZIP compression method'],
  ['zip checksum failed', 'ZIP checksum failed'],
  ['archive must contain one room.json or one room directory', 'ZIP must contain one room.json (optionally inside a single folder)'],
  ['archive room.json is invalid', 'room.json in the ZIP is invalid'],
])

const ENGLISH_PREFIXES = [
  ['远程资源加载失败：', 'Could not load remote resource: '],
]

export function localizeHostError(message, locale) {
  if (!/^en\b/i.test(String(locale || ''))) return message
  const text = String(message || '')
  if (ENGLISH.has(text)) return ENGLISH.get(text)
  for (const [prefix, english] of ENGLISH_PREFIXES) {
    if (text.startsWith(prefix)) return english + localizeHostError(text.slice(prefix.length), locale)
  }
  return text
}

function localizeTask(task, locale) {
  if (!task || typeof task !== 'object' || typeof task.error !== 'string') return task
  return { ...task, error: localizeHostError(task.error, locale) }
}

export function localizeHostPayload(payload, locale) {
  if (!payload || typeof payload !== 'object' || !/^en\b/i.test(String(locale || ''))) return payload
  const next = { ...payload }
  if (typeof next.error === 'string') next.error = localizeHostError(next.error, locale)
  if (next.task) next.task = localizeTask(next.task, locale)
  if (Array.isArray(next.tasks)) next.tasks = next.tasks.map((task) => localizeTask(task, locale))
  return next
}
