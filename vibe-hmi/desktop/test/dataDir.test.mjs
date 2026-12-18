// 数据目录放在哪、怎么搬到别处（main/dataDir.ts）的单元测试：只在临时目录里折腾，不碰真实的数据目录。
// 在 vibe-hmi/desktop 下：npm test
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DataLocation,
  RefusedError,
  SPACE_MARGIN,
  STAGING_FOLDER,
  checkTarget,
  copyData,
  isWithin,
  measureUsage,
  readPointer,
  relocate,
  samePath,
  writePointer
} from '../src/main/dataDir.ts'

const base = mkdtempSync(join(tmpdir(), 'vibe-hmi-datadir-'))
after(() => rmSync(base, { recursive: true, force: true }))

const folder = (name) => {
  const path = join(base, name)
  mkdirSync(path, { recursive: true })
  return path
}
const put = (path, content) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}
/** 造一个像样的数据目录：配置两个文件、历史库 3000 字节、串口日志一个，另外放一个不在三样里的文件 */
const seed = (path) => {
  put(join(path, 'config', 'devices.json'), '{"devices": []}')
  put(join(path, 'config', 'serial_log.json'), '{"auto_save": true}')
  put(join(path, 'save', 'history.db'), Buffer.alloc(3000, 1))
  put(join(path, 'history', 'serial_log_2026-12-17_120000.txt'), 'line\n')
  put(join(path, 'README.txt'), '不在三样里')
  return path
}
const fakeBackend = (rootOf) => ({
  calls: [],
  async stop() {
    this.calls.push('stop')
  },
  async start() {
    this.calls.push('start')
  },
  async root() {
    return rootOf()
  }
})

test('两个路径是不是同一个地方、是不是在里面：Windows 上不分大小写、不分斜杠的方向，只看整段文件夹', () => {
  if (process.platform !== 'win32') return
  assert.equal(samePath('C:\\a\\b', 'c:/a/b/'), true)
  assert.equal(samePath('C:\\a\\b', 'C:\\a\\bc'), false)
  assert.equal(isWithin('C:\\a\\b\\c', 'C:\\a'), true)
  assert.equal(isWithin('C:\\a', 'C:\\a'), true)
  assert.equal(isWithin('C:\\ab', 'C:\\a'), false)
  assert.equal(isWithin('D:\\a\\b', 'C:\\a'), false)
})

test('记录文件：写了读得回来；没有的、内容不对的都是 null', () => {
  const file = join(base, 'pointer.json')
  assert.equal(readPointer(file), null)
  writeFileSync(file, 'not json', 'utf-8')
  assert.equal(readPointer(file), null)
  writeFileSync(file, '{"something": 1}', 'utf-8')
  assert.equal(readPointer(file), null)
  writePointer(file, 'D:\\vibe-hmi-data')
  assert.equal(readPointer(file), 'D:\\vibe-hmi-data')
  // 先写成 .tmp 再改名：不会留下临时的那个
  assert.equal(existsSync(`${file}.tmp`), false)
})

test('启动时定位置：没有记录文件用默认的、不提供更改；记录的目录还在就用它；找不到了先用默认的、记下找不到的是哪个', async () => {
  const plain = await DataLocation.load({ defaultDir: base, pointerFile: null, forbidden: [] })
  assert.equal(plain.current, base)
  assert.deepEqual(plain.info(), { current: base, defaultDir: base, canChange: false, missing: null })

  const saved = folder('saved')
  const file = join(base, 'pointer.json')
  writePointer(file, saved)
  const found = await DataLocation.load({ defaultDir: base, pointerFile: file, forbidden: [] })
  assert.equal(found.current, saved)
  assert.equal(found.info().canChange, true)
  assert.equal(found.info().missing, null)

  const gone = join(base, 'not-there-anymore')
  writePointer(file, gone)
  const fallback = await DataLocation.load({ defaultDir: base, pointerFile: file, forbidden: [] })
  assert.equal(fallback.current, base)
  assert.equal(fallback.info().missing, gone)

  // 搬完之后记下来：记录文件写了，从现在起用的就是新的位置，找不到的提示也没有了
  const target = folder('after-commit')
  fallback.commit(target)
  assert.equal(readPointer(file), target)
  assert.equal(fallback.current, target)
  assert.deepEqual(fallback.info(), { current: target, defaultDir: base, canChange: true, missing: null })
  // 不提供更改的（没有记录文件）也能记下现在的位置，只是不落盘
  plain.commit(target)
  assert.equal(plain.current, target)
  assert.equal(existsSync(join(base, 'nothing')), false)
})

test('三样各有多少：连子文件夹一起数；没有的文件夹是 0', async () => {
  const root = folder('usage')
  seed(root)
  put(join(root, 'history', 'old', 'serial_log_2026-11-01_090000.txt'), 'x')
  const usage = await measureUsage(root)
  assert.deepEqual(usage, {
    config: { files: 2, bytes: '{"devices": []}'.length + '{"auto_save": true}'.length },
    save: { files: 1, bytes: 3000 },
    history: { files: 2, bytes: 'line\n'.length + 1 }
  })
  assert.deepEqual(await measureUsage(folder('usage-empty')), {
    config: { files: 0, bytes: 0 },
    save: { files: 0, bytes: 0 },
    history: { files: 0, bytes: 0 }
  })
})

test('核对一个文件夹：不存在的、不能选的地方、现在的位置、在现在的数据目录里面、写不进去', async () => {
  const current = seed(folder('current'))
  const install = folder('install')
  const installInside = folder('install/data')
  const opts = { current, forbidden: [{ dir: install, code: 'install' }] }
  assert.deepEqual(await checkTarget({ ...opts, target: join(base, 'nope') }), { ok: false, refusal: { code: 'missing' } })
  assert.deepEqual(await checkTarget({ ...opts, target: installInside }), { ok: false, refusal: { code: 'install' } })
  assert.deepEqual(await checkTarget({ ...opts, target: current }), { ok: true, same: true })
  assert.deepEqual(await checkTarget({ ...opts, target: folder('current/somewhere') }), { ok: false, refusal: { code: 'inside' } })
  assert.deepEqual(await checkTarget({ ...opts, target: folder('readonly') }, { writable: async () => false }), {
    ok: false,
    refusal: { code: 'readonly' }
  })
})

test('核对一个文件夹：空的 → 要把现在这三样复制过去，数量是现在这个目录里的；空间不够时带着要多少、剩多少', async () => {
  const current = seed(folder('current-2'))
  const empty = folder('empty-target')
  const opts = { current, forbidden: [], target: empty }
  const check = await checkTarget(opts)
  assert.equal(check.ok, true)
  assert.equal(check.same, false)
  assert.equal(check.hasData, false)
  assert.equal(check.usage.save.bytes, 3000)
  assert.equal(check.usage.config.files, 2)
  const need = check.usage.config.bytes + check.usage.save.bytes + check.usage.history.bytes
  assert.deepEqual(await checkTarget(opts, { freeBytes: async () => need + SPACE_MARGIN - 1 }), {
    ok: false,
    refusal: { code: 'space', need, free: need + SPACE_MARGIN - 1 }
  })
  assert.deepEqual(await checkTarget(opts, { freeBytes: async () => need + SPACE_MARGIN }), check)
})

test('核对一个文件夹：里面已经有数据（有 config 或 save）→ 直接改用，数量算的是它里面的，也不看空间', async () => {
  const current = seed(folder('current-3'))
  const target = folder('has-data')
  put(join(target, 'save', 'history.db'), Buffer.alloc(500, 2))
  const check = await checkTarget(
    { current, forbidden: [], target },
    { freeBytes: async () => 0 }
  )
  assert.equal(check.ok, true)
  assert.equal(check.hasData, true)
  assert.deepEqual(check.usage, { config: { files: 0, bytes: 0 }, save: { files: 1, bytes: 500 }, history: { files: 0, bytes: 0 } })
})

test('复制三样：子文件夹照着建，三样以外的不带；进度报到头；上次没复制完的暂存文件夹先清掉', async () => {
  const from = seed(folder('copy-from'))
  // 历史库放大到 2.5 MB：复制的中途也要报进度
  put(join(from, 'save', 'history.db'), Buffer.alloc(2.5 * 1024 * 1024, 1))
  put(join(from, 'save', 'wal', 'history.db-wal'), 'ab')
  const to = folder('copy-to')
  put(join(to, STAGING_FOLDER, 'save', 'half.db'), 'x')
  put(join(to, 'notes.txt'), '目标里原来的东西')
  const progress = []
  const usage = await copyData(from, to, (item) => progress.push(item))
  assert.deepEqual(usage, await measureUsage(from))
  for (const name of ['config/devices.json', 'config/serial_log.json', 'save/history.db', 'save/wal/history.db-wal', 'history/serial_log_2026-12-17_120000.txt']) {
    assert.ok(existsSync(join(to, name)), name)
    assert.deepEqual(readFileSync(join(to, name)), readFileSync(join(from, name)))
  }
  assert.equal(existsSync(join(to, 'README.txt')), false)
  assert.equal(existsSync(join(to, STAGING_FOLDER)), false)
  assert.equal(readFileSync(join(to, 'notes.txt'), 'utf-8'), '目标里原来的东西')
  assert.equal(existsSync(join(from, 'config', 'devices.json')), true)
  // 每报一次都是往前走的，最后一条到头
  assert.ok(progress.length >= 3, `只报了 ${progress.length} 次`)
  assert.equal(progress[0].file, 'save/history.db')
  assert.ok(progress.every((item, index) => index === 0 || item.done > progress[index - 1].done))
  assert.equal(progress.at(-1).done, progress.at(-1).total)
  assert.equal(progress.at(-1).total, usage.config.bytes + usage.save.bytes + usage.history.bytes)
})

test('核对一个文件夹：目标里有个叫 config / save / history 的**文件** → 不让选（Windows 上改名过去会把它顶掉）', async () => {
  const current = seed(folder('current-blocked'))
  const target = folder('blocked-target')
  put(join(target, 'save'), '这是个文件，不是文件夹')
  assert.deepEqual(await checkTarget({ current, forbidden: [], target }), { ok: false, refusal: { code: 'blocked', name: 'save' } })
  const location = await DataLocation.load({ defaultDir: current, pointerFile: join(base, 'pointer-blocked.json'), forbidden: [] })
  const untouched = fakeBackend(() => current)
  await assert.rejects(relocate(location, untouched, target, { isQuitting: () => false }), RefusedError)
  assert.deepEqual(untouched.calls, [])
  assert.equal(readFileSync(join(target, 'save'), 'utf-8'), '这是个文件，不是文件夹')
})

test('复制三样：目标里已经有一个 history（没有 config、save）：日志挪进去，同名的留着不动', async () => {
  const from = seed(folder('copy-from-2'))
  put(join(from, 'history', 'serial_log_2026-12-18_080000.txt'), 'new\n')
  const to = folder('copy-to-2')
  put(join(to, 'history', 'serial_log_2026-12-17_120000.txt'), '已经在那里的\n')
  put(join(to, 'history', 'serial_log_2026-10-01_000000.txt'), 'old\n')
  await copyData(from, to, () => {})
  assert.equal(readFileSync(join(to, 'history', 'serial_log_2026-12-17_120000.txt'), 'utf-8'), '已经在那里的\n')
  assert.equal(readFileSync(join(to, 'history', 'serial_log_2026-12-18_080000.txt'), 'utf-8'), 'new\n')
  assert.equal(readFileSync(join(to, 'history', 'serial_log_2026-10-01_000000.txt'), 'utf-8'), 'old\n')
  assert.equal(existsSync(join(to, 'config', 'devices.json')), true)
  assert.equal(existsSync(join(to, STAGING_FOLDER)), false)
})

test('搬家（目标里没有数据）：停后台 → 复制 → 写记录文件 → 拉起后台 → 核对后台用的就是新的位置；原来的都还在', async () => {
  const file = join(base, 'pointer-relocate.json')
  writePointer(file, join(base, 'gone'))
  const location = await DataLocation.load({ defaultDir: seed(folder('relocate-from')), pointerFile: file, forbidden: [] })
  assert.equal(location.missing, join(base, 'gone'))
  const to = folder('relocate-to')
  const backend = fakeBackend(() => to)
  const progress = []
  const result = await relocate(location, backend, to, { isQuitting: () => false, onProgress: (item) => progress.push(item) })
  assert.deepEqual(result, { from: location.info().defaultDir, to, copied: true })
  assert.deepEqual(backend.calls, ['stop', 'start'])
  assert.equal(location.current, to)
  assert.equal(location.missing, null)
  assert.equal(readPointer(file), to)
  assert.equal(existsSync(join(to, 'save', 'history.db')), true)
  assert.equal(existsSync(join(result.from, 'save', 'history.db')), true)
  assert.ok(progress.length >= 1)
})

test('搬家（目标里已经有数据）：什么都不复制，只停、改记录、再拉起', async () => {
  const from = seed(folder('relocate-from-2'))
  const location = await DataLocation.load({ defaultDir: from, pointerFile: join(base, 'pointer-2.json'), forbidden: [] })
  const to = folder('relocate-to-2')
  put(join(to, 'config', 'devices.json'), '{"devices": [1]}')
  const backend = fakeBackend(() => to)
  const progress = []
  const result = await relocate(location, backend, to, { isQuitting: () => false, onProgress: (item) => progress.push(item) })
  assert.deepEqual(result, { from, to, copied: false })
  assert.deepEqual(backend.calls, ['stop', 'start'])
  assert.equal(existsSync(join(to, 'save')), false)
  assert.equal(existsSync(join(to, 'history')), false)
  assert.equal(progress.length, 0)
  assert.equal(readPointer(join(base, 'pointer-2.json')), to)
})

test('搬家没搬成（复制到一半出错）：暂存的清掉、后台照旧从原来的目录起来、记录文件和现在的位置都不变、目标里不留东西', async () => {
  const from = seed(folder('relocate-from-3'))
  put(join(from, 'save', 'history.db'), Buffer.alloc(2.5 * 1024 * 1024, 1))
  const file = join(base, 'pointer-3.json')
  writePointer(file, from)
  const location = await DataLocation.load({ defaultDir: from, pointerFile: file, forbidden: [] })
  const to = folder('relocate-to-3')
  const backend = fakeBackend(() => to)
  // 复制的中途进度送不出去（比如界面那边出了问题）
  await assert.rejects(
    relocate(location, backend, to, { isQuitting: () => false, onProgress: () => { throw new Error('进度送不出去') } }),
    /进度送不出去/
  )
  assert.deepEqual(backend.calls, ['stop', 'start'])
  assert.equal(existsSync(join(to, STAGING_FOLDER)), false)
  assert.deepEqual(readdirSync(to), [])
  assert.equal(location.current, from)
  assert.equal(readPointer(file), from)
  assert.equal(existsSync(join(from, 'save', 'history.db')), true)
})

test('搬家：选的就是现在的位置时什么都不做；选的不能用了报 RefusedError、后台不动；后台报告的目录不对也算没搬成', async () => {
  const from = seed(folder('relocate-from-4'))
  const location = await DataLocation.load({ defaultDir: from, pointerFile: join(base, 'pointer-4.json'), forbidden: [] })
  const untouched = fakeBackend(() => from)
  assert.deepEqual(await relocate(location, untouched, from, { isQuitting: () => false }), { from, to: from, copied: false })
  assert.deepEqual(untouched.calls, [])
  const inside = folder('relocate-from-4/inside')
  await assert.rejects(relocate(location, untouched, inside, { isQuitting: () => false }), RefusedError)
  assert.deepEqual(untouched.calls, [])
  const to = folder('relocate-to-4')
  await assert.rejects(
    relocate(location, fakeBackend(() => from), to, { isQuitting: () => false }),
    /数据目录已改为.*但后台没能从那里启动/
  )
})

test('搬家时程序正在退出：复制完照样记下来，但不再拉起后台（不留占着串口的孤儿进程）', async () => {
  const from = seed(folder('relocate-from-5'))
  const file = join(base, 'pointer-5.json')
  const location = await DataLocation.load({ defaultDir: from, pointerFile: file, forbidden: [] })
  const to = folder('relocate-to-5')
  const backend = fakeBackend(() => to)
  const result = await relocate(location, backend, to, { isQuitting: () => true })
  assert.deepEqual(result, { from, to, copied: true })
  assert.deepEqual(backend.calls, ['stop'])
  assert.equal(readPointer(file), to)
  assert.equal(existsSync(join(to, 'save', 'history.db')), true)
})

test('DataLocation.check 用的是它自己的配置：安装目录里面的文件夹在这里就是不能选', async () => {
  const install = folder('loc-install')
  const location = await DataLocation.load({
    defaultDir: seed(folder('loc-current')),
    pointerFile: null,
    forbidden: [{ dir: install, code: 'install' }]
  })
  assert.deepEqual(await location.check(folder('loc-install/data')), { ok: false, refusal: { code: 'install' } })
  const ok = await location.check(folder('loc-elsewhere'))
  assert.equal(ok.ok && ok.same, false)
})
