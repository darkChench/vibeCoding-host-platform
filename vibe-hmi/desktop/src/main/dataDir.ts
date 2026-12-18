/**
 * 数据目录放在哪、怎么搬到别处（2026-12-17 用户定的"数据目录可选"）。
 *
 * 数据目录是 config/ save/ history/ 所在的文件夹。默认位置：安装版在用户数据目录下的 data/，便携版在程序旁边，
 * 开发模式在 vibe-hmi/（怎么定见 index.ts 的 dataDirConfig）。安装版能改到别处：改过的位置记在一个小文件里
 * （下面叫"记录文件"），每次启动先找它——上次的目录还在就用它；找不到（移动硬盘没接上、文件夹被删了）先用默认位置，
 * 并把找不到的那个告诉界面。
 *
 * 搬家：目标文件夹里没有上位机的数据 → 把三样复制过去，原来的先留着；已经有了 → 什么都不复制，直接改用那里的。
 * 复制先进目标文件夹里的一个暂存文件夹，每个文件核对过大小才挪到正式的位置、才写记录文件——复制到一半关了程序，
 * 不会留下一个"看起来有数据、其实不全"的文件夹（下次选到同一个文件夹，先把暂存的清掉重来）。
 *
 * 这里只依赖 Node，不碰窗口和对话框（那部分在 ipc.ts），单元测试直接跑这个文件（test/dataDir.test.mjs）。
 * 所以本文件不 import 别的源码，只 import type（跑测试时类型是擦掉的）。
 */
import { createReadStream, createWriteStream, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  DataDirInfo,
  DataDirProgress,
  DataUsage,
  FolderUsage,
  Refusal,
  TargetCheck
} from '../shared/protocol'

/** 数据目录里跟着搬的三样 */
export const DATA_FOLDERS = ['config', 'save', 'history'] as const
/** 复制时在目标文件夹里先放进这个暂存文件夹，核对过再挪到正式的位置 */
export const STAGING_FOLDER = '.vibe-hmi-copy'
/** 目标所在的盘至少要比要复制的多出这么多，才认为空间够（搬过去之后后台还要往里写） */
export const SPACE_MARGIN = 64 * 1024 * 1024
/** 进度多久报一次：每复制这么多字节报一次，最后再报一次到头的 */
const PROGRESS_STEP = 1024 * 1024

/** 不许选的文件夹 */
export interface ForbiddenDir {
  dir: string
  code: 'install'
}

/** 数据目录的默认位置、记录文件在哪、哪些文件夹不能选。由 index.ts 按运行的方式定 */
export interface DataDirConfig {
  /** 没改过（或者上一次改到的找不到）时用的位置 */
  defaultDir: string
  /** 记着"用户改到了哪"的文件。null 表示不提供"更改"（便携版） */
  pointerFile: string | null
  forbidden: ForbiddenDir[]
}

/** 核对时要去问系统的两件事；单元测试可以换成假的（磁盘满、没有权限这两种情况造不出来） */
export interface CheckDeps {
  /** 这个文件夹写得进去吗（默认：试着写一个空文件再删掉） */
  writable?: (dir: string) => Promise<boolean>
  /** 这个盘还剩多少字节（默认问文件系统） */
  freeBytes?: (dir: string) => Promise<number>
}

/** 两个路径是不是同一个地方：分隔符、结尾的斜杠、末尾的句点都不算，Windows 上盘符和大小写不分 */
export function samePath(a: string, b: string): boolean {
  const normalize = (path: string): string => resolve(path).replace(/[\\/]+$/, '')
  const x = normalize(a)
  const y = normalize(b)
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

/** child 是不是在 parent 里面（或者就是它自己） */
export function isWithin(child: string, parent: string): boolean {
  if (samePath(child, parent)) return true
  const base = resolve(parent).replace(/[\\/]+$/, '') + sep
  const target = resolve(child)
  return process.platform === 'win32'
    ? target.toLowerCase().startsWith(base.toLowerCase())
    : target.startsWith(base)
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** 读记录文件：里面记着上一次改到了哪个目录。没有、读不了、内容不对都是 null */
export function readPointer(file: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf-8'))
    return typeof parsed === 'object' && parsed !== null && typeof (parsed as { dir?: unknown }).dir === 'string'
      ? (parsed as { dir: string }).dir
      : null
  } catch {
    return null
  }
}

/** 写记录文件：先写成 .tmp 再改名，不会留下写了一半的 */
export function writePointer(file: string, dir: string): void {
  const temporary = `${file}.tmp`
  writeFileSync(temporary, JSON.stringify({ dir }, null, 2), 'utf-8')
  renameSync(temporary, file)
}

function emptyUsage(): DataUsage {
  return { config: { files: 0, bytes: 0 }, save: { files: 0, bytes: 0 }, history: { files: 0, bytes: 0 } }
}

/** 三样一共多少字节 */
export function totalBytes(usage: DataUsage): number {
  return DATA_FOLDERS.reduce((sum, name) => sum + usage[name].bytes, 0)
}

/** 把 folder 里的文件（连子文件夹）数一遍、加起来大小，记到 usage 里 */
async function collect(folder: string, prefix: string, entries: { rel: string; size: number }[], usage: FolderUsage): Promise<void> {
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, item.name)
    const rel = `${prefix}/${item.name}`
    if (item.isDirectory()) await collect(path, rel, entries, usage)
    else if (item.isFile()) {
      const size = (await stat(path)).size
      entries.push({ rel, size })
      usage.files += 1
      usage.bytes += size
    }
  }
}

/** 数据目录里三样各有多少个文件、多少字节（没有的文件夹是 0） */
export async function measureUsage(dir: string): Promise<DataUsage> {
  const usage = emptyUsage()
  for (const name of DATA_FOLDERS) {
    const folder = join(dir, name)
    if (await isDirectory(folder)) await collect(folder, name, [], usage[name])
  }
  return usage
}

async function isWritable(dir: string): Promise<boolean> {
  const probe = join(dir, '.vibe-hmi-write-test')
  try {
    await writeFile(probe, '')
    await rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

async function freeBytes(dir: string): Promise<number> {
  try {
    const { bsize, bavail } = await statfs(dir)
    return bsize * bavail
  } catch {
    // 问不出来就不拿它拦人：真写不进去的话复制的时候会报错
    return Number.POSITIVE_INFINITY
  }
}

/**
 * 这个文件夹能不能当数据目录用。顺序：存在 → 不在不能选的地方 → 不是现在的位置 → 不在现在的数据目录里面 →
 * 写得进去 → 里面有没有上位机的数据 → 有没有同名的文件挡着 → 空间够不够
 */
export async function checkTarget(
  options: { target: string; current: string; forbidden: ForbiddenDir[] },
  deps: CheckDeps = {}
): Promise<TargetCheck> {
  const { target, current } = options
  if (!(await isDirectory(target))) return { ok: false, refusal: { code: 'missing' } }
  const forbidden = options.forbidden.find((item) => isWithin(target, item.dir))
  if (forbidden) return { ok: false, refusal: { code: forbidden.code } }
  if (samePath(target, current)) return { ok: true, same: true }
  if (isWithin(target, current)) return { ok: false, refusal: { code: 'inside' } }
  if (!(await (deps.writable ?? isWritable)(target))) return { ok: false, refusal: { code: 'readonly' } }
  const hasData = (await isDirectory(join(target, 'config'))) || (await isDirectory(join(target, 'save')))
  // 目标里有个叫 config / save / history 的**文件**：Windows 上把文件夹改名过去会不声不响地把那个文件顶掉，必须先拦住
  if (!hasData) {
    for (const name of DATA_FOLDERS) {
      if (await exists(join(target, name))) return { ok: false, refusal: { code: 'blocked', name } }
    }
  }
  const usage = await measureUsage(hasData ? target : current)
  if (!hasData) {
    const need = totalBytes(usage)
    const free = await (deps.freeBytes ?? freeBytes)(target)
    if (free < need + SPACE_MARGIN) return { ok: false, refusal: { code: 'space', need, free } }
  }
  return { ok: true, same: false, hasData, usage }
}

/** 清掉目标文件夹里没复制完的暂存文件夹（没有就算了） */
export async function removeStaging(target: string): Promise<void> {
  await rm(join(target, STAGING_FOLDER), { recursive: true, force: true })
}

async function copyFile(source: string, destination: string, size: number, onBytes: (copied: number) => void): Promise<void> {
  if (size === 0) {
    await writeFile(destination, '')
    return
  }
  let copied = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      copied += chunk.length
      onBytes(copied)
      callback(null, chunk)
    },
  })
  await pipeline(createReadStream(source), counter, createWriteStream(destination))
}

/** 把 from 里的文件挪进 to（连子文件夹）；to 里已经有同名的就留着不动 */
async function mergeInto(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true })
  for (const item of await readdir(from, { withFileTypes: true })) {
    const source = join(from, item.name)
    const destination = join(to, item.name)
    if (item.isDirectory()) await mergeInto(source, destination)
    else if (item.isFile() && !(await exists(destination))) await rename(source, destination)
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * 把 from 里的三样复制到 to。先放进暂存文件夹，每个文件核对过大小才挪到正式的位置；目标里已经有 history
 * （没有 config、save）时，日志文件挪进去、同名的留着不动。onProgress 在复制期间被调用。
 * 出错时暂存文件夹留给调用方清（removeStaging）。
 */
export async function copyData(
  from: string,
  to: string,
  onProgress: (progress: DataDirProgress) => void
): Promise<DataUsage> {
  await removeStaging(to)
  const staging = join(to, STAGING_FOLDER)
  const entries: { rel: string; size: number }[] = []
  const usage = emptyUsage()
  for (const name of DATA_FOLDERS) {
    const source = join(from, name)
    if (!(await isDirectory(source))) continue
    // 空的文件夹也照着建一个
    await mkdir(join(staging, name), { recursive: true })
    await collect(source, name, entries, usage[name])
  }
  const total = entries.reduce((sum, entry) => sum + entry.size, 0)
  let done = 0
  let reported = 0
  const report = (file: string, copied: number): void => {
    if (copied - reported < PROGRESS_STEP) return
    reported = copied
    onProgress({ file, done: copied, total })
  }
  for (const entry of entries) {
    const destination = join(staging, entry.rel)
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(join(from, entry.rel), destination, entry.size, (copied) => report(entry.rel, done + copied))
    if ((await stat(destination)).size !== entry.size) throw new Error(`复制之后大小对不上：${entry.rel}`)
    done += entry.size
    report(entry.rel, done)
  }
  for (const name of DATA_FOLDERS) {
    const staged = join(staging, name)
    if (!(await isDirectory(staged))) continue
    const destination = join(to, name)
    // 目标里已经有这个文件夹（没有 config、save 却有一个 history）：里面的文件挪进去，同名的留着不动。
    // 是个同名**文件**的话不能改名过去：Windows 上会不声不响地把它顶掉（checkTarget 已经拦了一道，这里再拦一道）
    if (await exists(destination)) {
      if (!(await isDirectory(destination))) throw new Error(`目标里已经有一个叫 ${name} 的文件，挡着了`)
      await mergeInto(staged, destination)
    } else await rename(staged, destination)
  }
  await removeStaging(to)
  onProgress({ file: entries.length ? entries[entries.length - 1].rel : '', done: total, total })
  return usage
}

/** 现在的数据目录放在哪。启动时定一次；搬过之后跟着变 */
export class DataLocation {
  private readonly config: DataDirConfig
  private currentDir: string
  private missingDir: string | null

  private constructor(config: DataDirConfig, currentDir: string, missingDir: string | null) {
    this.config = config
    this.currentDir = currentDir
    this.missingDir = missingDir
  }

  /** 启动时定：记录文件里的目录还在就用它，找不到先用默认位置、记下找不到的是哪个 */
  static async load(config: DataDirConfig): Promise<DataLocation> {
    const saved = config.pointerFile ? readPointer(config.pointerFile) : null
    if (saved && (await isDirectory(saved))) return new DataLocation(config, saved, null)
    return new DataLocation(config, config.defaultDir, saved)
  }

  get current(): string {
    return this.currentDir
  }

  /** 上一次改到的位置现在找不到了（没有就是 null） */
  get missing(): string | null {
    return this.missingDir
  }

  info(): DataDirInfo {
    return {
      current: this.currentDir,
      defaultDir: this.config.defaultDir,
      canChange: this.config.pointerFile !== null,
      missing: this.missingDir
    }
  }

  check(target: string, deps: CheckDeps = {}): Promise<TargetCheck> {
    return checkTarget(
      { target, current: this.currentDir, forbidden: this.config.forbidden },
      deps
    )
  }

  /** 搬完之后记下来：写记录文件，从现在起用的就是新的位置 */
  commit(target: string): void {
    if (this.config.pointerFile) writePointer(this.config.pointerFile, target)
    this.currentDir = target
    this.missingDir = null
  }
}

/** 搬家时要停掉、再拉起后台。Backend 满足这个形状；单元测试用假的 */
export interface RelocateBackend {
  stop(): Promise<void>
  start(): Promise<void>
  /** 后台报告的数据目录（app.info 的 root） */
  root(): Promise<string>
}

export interface MoveResult {
  from: string
  to: string
  /** true = 复制过去了；false = 目标里已经有数据，直接改用 */
  copied: boolean
}

/** 目标文件夹不能用了（确认框弹出来之后情况变了） */
export class RefusedError extends Error {
  readonly refusal: Refusal

  constructor(refusal: Refusal) {
    super(`目标文件夹不能用了：${refusal.code}`)
    this.name = 'RefusedError'
    this.refusal = refusal
  }
}

/**
 * 更改数据目录：停后台 → 复制（目标里没有数据时）→ 写记录文件 → 拉起后台 → 核对后台用的就是新的位置。
 * 复制没成功的话什么都不变：暂存的清掉，后台照旧从原来的目录起来。
 * isQuitting 为 true（程序正在退出）时不再拉起后台，免得留下一个占着串口的孤儿进程。
 */
export async function relocate(
  location: DataLocation,
  backend: RelocateBackend,
  target: string,
  hooks: { isQuitting: () => boolean; onProgress?: (progress: DataDirProgress) => void }
): Promise<MoveResult> {
  // 确认框弹出来之后可能过了一会儿：动手之前再核对一次
  const check = await location.check(target)
  if (!check.ok) throw new RefusedError(check.refusal)
  const from = location.current
  if (check.same) return { from, to: target, copied: false }
  await backend.stop()
  try {
    if (!check.hasData) await copyData(from, target, (progress) => hooks.onProgress?.(progress))
  } catch (error) {
    await removeStaging(target).catch(() => {})
    if (!hooks.isQuitting()) await backend.start()
    throw error
  }
  location.commit(target)
  if (hooks.isQuitting()) return { from, to: target, copied: !check.hasData }
  try {
    await backend.start()
    const root = await backend.root()
    if (!samePath(root, target)) throw new Error(`后台用的数据目录不对：${root}（应该是 ${target}）`)
  } catch (error) {
    throw new Error(`数据目录已改为 ${target}，但后台没能从那里启动：${error instanceof Error ? error.message : String(error)}`)
  }
  return { from, to: target, copied: !check.hasData }
}
