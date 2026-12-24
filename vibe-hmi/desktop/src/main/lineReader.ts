/**
 * 按行读后台的标准输出，一行有上限。
 *
 * 原来用 node:readline：它把一行攒成一个字符串，攒到 V8 的上限（2^29 - 24 ≈ 5.37 亿个字符）就抛
 * RangeError: Invalid string length——主进程里没人接，整个程序就卡死在"A JavaScript error occurred in the
 * main process"的弹窗上。2026-12-22 用户在另一台电脑上碰到的就是这个：历史库里的采样多了以后查历史，
 * history.query 一条消息有 2 GB。
 *
 * 现在一行最多收 maxChars 个字符：超长的只留开头 headChars 个（响应的开头有它的 id），后面的丢掉，
 * 换行来了发一条 overflow；之后的消息照常处理。
 *
 * 只按 \n 分行：协议是一行一条 JSON（rpc.py 的 _write），换行固定写 \n，JSON 里的控制字符都是转义过的。
 */
import { StringDecoder } from 'node:string_decoder'

export class LineReader {
  private readonly decoder = new StringDecoder('utf8')
  /** 还没读到换行的部分 */
  private rest = ''
  /** 这一行已经超长：后面的不要了，只等换行 */
  private dropping = false
  /** 超长那一行留下的开头 */
  private head = ''
  private readonly onLine: (line: string) => void
  private readonly onOverflow: (head: string) => void
  private readonly maxChars: number
  private readonly headChars: number

  constructor(onLine: (line: string) => void, onOverflow: (head: string) => void, maxChars: number, headChars: number) {
    this.onLine = onLine
    this.onOverflow = onOverflow
    this.maxChars = maxChars
    this.headChars = headChars
  }

  /** 喂一段字节（流上的 data 事件）。一行里的字符可以分在好几段里到达 */
  push(chunk: Buffer): void {
    const text = this.decoder.write(chunk)
    let start = 0
    for (let nl = text.indexOf('\n', start); nl !== -1; nl = text.indexOf('\n', start)) {
      this.take(text.slice(start, nl))
      start = nl + 1
      if (this.dropping) {
        this.dropping = false
        const head = this.head
        this.head = ''
        this.onOverflow(head)
      } else {
        const line = this.rest
        this.rest = ''
        this.onLine(line)
      }
    }
    this.take(text.slice(start))
  }

  /** 流结束了：还剩着的半行是没写完的消息，不要 */
  end(): void {
    this.decoder.end()
    this.rest = ''
    this.dropping = false
    this.head = ''
  }

  /** 收下两个换行之间的一段 */
  private take(piece: string): void {
    if (this.dropping) return
    if (this.rest.length + piece.length <= this.maxChars) {
      this.rest += piece
      return
    }
    // 这一行超长了：记住开头，后面的不要了（rest 可能很大，只切要留的那一点）
    this.head =
      this.rest.length >= this.headChars
        ? this.rest.slice(0, this.headChars)
        : this.rest + piece.slice(0, this.headChars - this.rest.length)
    this.rest = ''
    this.dropping = true
  }
}
