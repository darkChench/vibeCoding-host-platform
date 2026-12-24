// "扩展指令"添加框里的一行怎么拆成指令和备注（lib/extEntry.ts）的单元测试。
// 在 vibe-hmi/desktop 下：npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseEntry } from '../src/renderer/src/lib/extEntry.ts'

test('只写指令：没有备注；长得像十六进制字节的默认按 HEX 发', () => {
  assert.deepEqual(parseEntry('01 03 00 00 00 08 44 0C'), { text: '01 03 00 00 00 08 44 0C', note: '', hex: true })
  assert.deepEqual(parseEntry('A1'), { text: 'A1', note: '', hex: true })
  assert.deepEqual(parseEntry('ab\tcd\nef 01'), { text: 'ab\tcd\nef 01', note: '', hex: true })
})

test('只写指令：不是十六进制字节的按 ASCII 发', () => {
  assert.deepEqual(parseEntry('AT+VER?'), { text: 'AT+VER?', note: '', hex: false })
  assert.deepEqual(parseEntry('01 03 00 00 G0'), { text: '01 03 00 00 G0', note: '', hex: false })
  assert.deepEqual(parseEntry('01 0'), { text: '01 0', note: '', hex: false })
  assert.deepEqual(parseEntry(''), { text: '', note: '', hex: false })
})

test('写成"指令 // 备注"：在 // 处分开，两边的空白去掉', () => {
  assert.deepEqual(parseEntry('AT+VER? // 查固件版本'), { text: 'AT+VER?', note: '查固件版本', hex: false })
  assert.deepEqual(parseEntry('  01 03 00 00 //读保持寄存器  '), { text: '01 03 00 00', note: '读保持寄存器', hex: true })
  assert.deepEqual(parseEntry('AT//没有空格也认'), { text: 'AT', note: '没有空格也认', hex: false })
})

test('备注里还可以有 //：只在第一个 // 处分开', () => {
  assert.deepEqual(parseEntry('AT // http://x//y'), { text: 'AT', note: 'http://x//y', hex: false })
})

test('只写了备注、指令是空的：指令就是空的（面板不加这一条）', () => {
  assert.deepEqual(parseEntry('// 只有备注'), { text: '', note: '只有备注', hex: false })
  assert.deepEqual(parseEntry('  //  '), { text: '', note: '', hex: false })
})
