import type { ExtCommandItem } from '../../../shared/protocol'

/** 一串两位的十六进制字节（"01 03 00 00"）：这样的指令默认按 HEX 发 */
const LOOKS_LIKE_HEX = /^([0-9a-f]{2}\s*)+$/i

/**
 * "扩展指令"的添加框里的一行拆成一条（用户定的写法"指令 // 备注"）：在第一个 // 处分开，两边的空白去掉；
 * 没写 // 备注就是空的。指令自己带 // 的少见——真遇到了，加进去之后双击把备注并回指令里。
 * 指令长得像一串十六进制字节就默认按 HEX 发（同旧版）
 */
export function parseEntry(input: string): ExtCommandItem {
  const cut = input.indexOf('//')
  const text = (cut < 0 ? input : input.slice(0, cut)).trim()
  return { text, note: cut < 0 ? '' : input.slice(cut + 2).trim(), hex: LOOKS_LIKE_HEX.test(text) }
}
