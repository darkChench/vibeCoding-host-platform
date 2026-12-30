/**
 * 设备寄存器页里字节串读数的文字（2026-12-29）：后台给的字节串读数有两种样子（src/protocol/modbus_protocol.py 的
 * format_bytes_value）——去掉末尾补的 0 之后全是可打印字符的当文字、只给文字（"RDM"）；别的给"HEX（ASCII：文字）"。
 * 这里只管怎么拆、怎么显示。纯计算，单元测试在 test/devregsText.test.mjs
 */

/** 后台给的字节串读数："HEX（ASCII：文字）"。拆成两段；没附 ASCII 的 hex 是原文、ascii 是空串 */
export function splitAscii(text: string): { hex: string; ascii: string } {
  const mark = '（ASCII：'
  const cut = text.indexOf(mark)
  if (cut < 0 || !text.endsWith('）')) return { hex: text, ascii: '' }
  return { hex: text.slice(0, cut), ascii: text.slice(cut + mark.length, -1) }
}

/**
 * 一段读数是不是后台给的 HEX："52 44 4D 00"（大写、字节之间一个空格）。像文字的读数没有这个样子（"RDM"、"2601Y0001"、
 * "V1.2"）。分不出来的只有一两个字符正好是十六进制字母数字的（"AB"）——那种照 HEX 算，显示出来一样，只是不往写入框里填
 */
export function isHexText(text: string): boolean {
  return /^[0-9A-F]{2}( [0-9A-F]{2})*$/.test(text)
}

/**
 * char 寄存器的当前值：只显示文字（2026-12-29 用户定的"char类型直接展示ASCII就行，不需要显示HEX"）。
 * 后台附了 ASCII 就是它；后台只给了文字的也是原文。没附的两种情况：全是 0（或者什么都没有）是空串，显示 --；
 * 一个看得见的字符都没有（不是文字）照旧给 HEX，免得这一格什么都没有。后台把不可打印的字节写成一个点，
 * 文字里真的有点（V1.2）时分不出来，所以带点的也照文字显示——整段 HEX 在鼠标停上去的提示里
 */
export function charTextOf(text: string): string {
  const { hex, ascii } = splitAscii(text)
  if (ascii) return ascii
  return /^(00\s*)*$/.test(hex) ? '--' : hex
}

/**
 * 文字（ASCII）转成写入框要的 HEX，不够长的末尾补 0：uint8 的读数后台只给了文字（"ABCD"）、用户点一下要填进写入框时用
 * （uint8 的写入框照旧写 HEX）。超出长度的不截，由后台报"太长"
 */
export function hexOfText(text: string, length: number): string {
  const bytes = Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase())
  return bytes.concat(Array(Math.max(0, length - bytes.length)).fill('00')).join('')
}
