// 测试用的假后台（lineReader.test.mjs 用）：按 backend.ts 的约定读标准输入里一行一条的 JSON，往标准输出写响应。
//   huge         回一条 70 MB 的响应（超过主进程一行的上限）
//   huge.event   先推一条 70 MB 的事件，再回一条正常的响应
//   echo         回 { method: 'echo' }
//   app.ping     回 { pong: true }（Backend 启动时靠它判断后台就绪）
const NL = String.fromCharCode(10)
const MEGABYTE = Buffer.alloc(1024 * 1024, 0x78)

let rest = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (text) => {
  rest += text
  let nl = rest.indexOf(NL)
  while (nl !== -1) {
    reply(JSON.parse(rest.slice(0, nl)))
    rest = rest.slice(nl + 1)
    nl = rest.indexOf(NL)
  }
})
process.stdin.on('end', () => process.exit(0))

function reply(request) {
  if (request.method === 'app.ping') return write({ id: request.id, result: { pong: true } })
  if (request.method === 'echo') return write({ id: request.id, result: { method: 'echo' } })
  if (request.method === 'huge.event') {
    process.stdout.write('{"event":"notice","params":{"text":"' + 'x'.repeat(70 * 1024 * 1024) + '"}}' + NL)
    return write({ id: request.id, result: { method: 'huge.event' } })
  }
  if (request.method === 'huge') {
    process.stdout.write('{"id":' + request.id + ',"result":"')
    for (let i = 0; i < 70; i += 1) process.stdout.write(MEGABYTE)
    process.stdout.write('"}' + NL)
    return
  }
  write({ id: request.id, error: { code: -32601, message: 'unknown method' } })
}

function write(message) {
  process.stdout.write(JSON.stringify(message) + NL)
}
