// 主进程按行读后台输出（src/main/lineReader.ts），以及后台回了一条超长的消息时 Backend 的表现。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import { LineReader } from '../src/main/lineReader.ts'

// backend.ts 引同目录的 lineReader 时不带扩展名（打包器认）；node 自己跑测试时要补上 .ts，所以先挂钩子再引入它
registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromSource = context.parentURL?.endsWith('/backend.ts')
    return fromSource && specifier.startsWith('./') ? nextResolve(`${specifier}.ts`, context) : nextResolve(specifier, context)
  }
})
const { Backend } = await import('../src/main/backend.ts')

/** 喂给 reader 的每一段都记下来时用：lines 是收到的整行，overflows 是超长那一行留下的开头 */
function make(maxChars = 10, headChars = 4) {
  const lines = []
  const overflows = []
  const reader = new LineReader((line) => lines.push(line), (head) => overflows.push(head), maxChars, headChars)
  return { reader, lines, overflows }
}

test('一行可以分在好几段里到达；一段里可以有好几行', () => {
  const { reader, lines, overflows } = make()
  reader.push(Buffer.from('ab'))
  assert.deepEqual(lines, [])
  reader.push(Buffer.from('c\ndef\n'))
  assert.deepEqual(lines, ['abc', 'def'])
  reader.push(Buffer.from('g\nh'))
  assert.deepEqual(lines, ['abc', 'def', 'g'])
  reader.end()
  assert.deepEqual(overflows, [])
})

test('一个汉字被切在两段中间也不会坏', () => {
  const { reader, lines } = make(100, 10)
  const bytes = Buffer.from('压力上限\n')
  reader.push(bytes.subarray(0, 6)) // "压力上" 的最后一个字节被切在后面
  reader.push(bytes.subarray(6))
  assert.deepEqual(lines, ['压力上限'])
})

test('正好到上限的一行照常收下，多一个字符就超长', () => {
  const exact = make(5)
  exact.reader.push(Buffer.from('abcde\n'))
  assert.deepEqual(exact.lines, ['abcde'])
  const over = make(5)
  over.reader.push(Buffer.from('abcdef\n'))
  assert.deepEqual(over.lines, [])
  assert.deepEqual(over.overflows, ['abcd'])
})

test('超长的那一行只留开头、丢掉后面的；同一段和之后的消息照常处理', () => {
  const { reader, lines, overflows } = make(10, 4)
  reader.push(Buffer.from('ab')) // 先到的一截
  reader.push(Buffer.from('cdefghijklmnop\n{"id":1}\n'))
  assert.deepEqual(overflows, ['abcd'])
  assert.deepEqual(lines, ['{"id":1}'])
  reader.push(Buffer.from('next\n'))
  assert.deepEqual(lines, ['{"id":1}', 'next'])
})

test('超长的那一行里已经攒了不少时，开头取自先到的那一截', () => {
  const { reader, lines, overflows } = make(10, 6)
  reader.push(Buffer.from('12345678')) // 8 个字符，还没超
  reader.push(Buffer.from('901234567890\nok\n'))
  assert.deepEqual(overflows, ['123456'])
  assert.deepEqual(lines, ['ok'])
})

test('超长的那一行一直不来换行：什么都不发，之后的行也当作它的尾巴丢掉', () => {
  const { reader, lines, overflows } = make(10, 2)
  reader.push(Buffer.from('abcdefghijkl'))
  assert.deepEqual(lines, [])
  assert.deepEqual(overflows, [])
  reader.push(Buffer.from('\n{"id":9}\n'))
  assert.deepEqual(overflows, ['ab'])
  assert.deepEqual(lines, ['{"id":9}'])
})

test('流结束：剩下的半行不要，状态清干净', () => {
  const first = make(10)
  first.reader.push(Buffer.from('half'))
  first.reader.end()
  assert.deepEqual(first.lines, [])
  const second = make(4, 2)
  second.reader.push(Buffer.from('too long'))
  second.reader.end()
  second.reader.push(Buffer.from('ab\n'))
  assert.deepEqual(second.overflows, [])
  assert.deepEqual(second.lines, ['ab'])
})

// ===== 和真的 Backend 连起来：假后台回一条 70 MB 的响应 =====

const FAKE = fileURLToPath(new URL('./fake-backend-overflow.js', import.meta.url))

test('后台回了一条超过上限的消息：那次调用报 too-large，之后的调用照常', async () => {
  const backend = new Backend(() => ({ command: process.execPath, args: [FAKE] }))
  await backend.start()
  try {
    assert.deepEqual(await backend.call('echo'), { method: 'echo' })
    await assert.rejects(
      backend.call('huge'),
      (error) => error.code === 'too-large' && /64 MB/.test(error.message) && /huge/.test(error.message)
    )
    // 读行的状态没有留在"超长"里：下一条消息照常
    assert.deepEqual(await backend.call('echo'), { method: 'echo' })
  } finally {
    await backend.stop()
  }
})

test('超长的是一条事件：事件丢掉，紧跟在它后面的响应还能对上号', async () => {
  const backend = new Backend(() => ({ command: process.execPath, args: [FAKE] }))
  const events = []
  backend.on('event', (event) => events.push(event))
  await backend.start()
  try {
    assert.deepEqual(await backend.call('huge.event'), { method: 'huge.event' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(events.length, 0)
    assert.deepEqual(await backend.call('echo'), { method: 'echo' })
  } finally {
    await backend.stop()
  }
})
