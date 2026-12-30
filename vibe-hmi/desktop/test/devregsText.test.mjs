// 设备寄存器页字节串读数的拆分、char 只显示文字（lib/devregsText.ts）的单元测试。在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { charTextOf, hexOfText, isHexText, splitAscii } from '../src/renderer/src/lib/devregsText.ts'

test('char 的读数只显示文字，不显示 HEX', () => {
  assert.equal(charTextOf('52 44 4D 00 00 00（ASCII：RDM）'), 'RDM')
  assert.equal(charTextOf('43 31 43 34（ASCII：C1C4）'), 'C1C4')
  // 中间有补 0 的：后台写成一个点，照文字显示
  assert.equal(charTextOf('52 44 00 4D 00 00（ASCII：RD.M）'), 'RD.M')
  // 文字里真的有点（V1.2）：和不可打印的字节分不出来，也照文字显示
  assert.equal(charTextOf('56 31 2E 32（ASCII：V1.2）'), 'V1.2')
})

test('后台只给了文字的（2026-12-29 下午改的：像文字的字节串不再附 HEX）：原文就是显示的文字', () => {
  assert.equal(charTextOf('RDM'), 'RDM')
  assert.equal(charTextOf('2601Y0001'), '2601Y0001')
  assert.equal(charTextOf('6RY.019.108 V1.0'), '6RY.019.108 V1.0')
})

test('char 的读数没附 ASCII：全是 0 是空串，显示 --；一个看得见的字符都没有的照旧给 HEX', () => {
  assert.equal(charTextOf('00 00 00 00 00 00'), '--')
  assert.equal(charTextOf(''), '--')
  assert.equal(charTextOf('C1 C4 08 20'), 'C1 C4 08 20')
  assert.equal(charTextOf('01 02 03'), '01 02 03')
})

test('splitAscii：拆成 HEX 和文字两段；没附 ASCII 的 hex 是原文、ascii 是空串', () => {
  assert.deepEqual(splitAscii('52 44 4D 00（ASCII：RDM）'), { hex: '52 44 4D 00', ascii: 'RDM' })
  assert.deepEqual(splitAscii('41 42 43 44 00 00 00 00（ASCII：ABCD）'), { hex: '41 42 43 44 00 00 00 00', ascii: 'ABCD' })
  assert.deepEqual(splitAscii('C1 C4 08 20'), { hex: 'C1 C4 08 20', ascii: '' })
})

test('isHexText：后台给的 HEX（大写、字节之间一个空格）才算；像文字的不算', () => {
  assert.equal(isHexText('52 44 4D 00'), true)
  assert.equal(isHexText('C1 C4 08 20 00 00 00 00'), true)
  assert.equal(isHexText('41'), true)
  assert.equal(isHexText('RDM'), false)
  assert.equal(isHexText('2601Y0001'), false)
  assert.equal(isHexText('6RY.019.108 V1.0'), false)
  assert.equal(isHexText('ab cd'), false) // 小写的不是后台给的 HEX
  assert.equal(isHexText(''), false)
})

test('hexOfText：文字转成字节的 HEX，不够长的末尾补 0；比长度长的照实转、不截（后台报"太长"）', () => {
  assert.equal(hexOfText('ABCD', 8), '4142434400000000')
  assert.equal(hexOfText('2601Y0001', 10), '32363031593030303100')
  assert.equal(hexOfText('RDM', 6), '52444D000000')
  assert.equal(hexOfText('ABCDE', 3), '4142434445')
})
