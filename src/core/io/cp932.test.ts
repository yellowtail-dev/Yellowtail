import { describe, expect, it } from 'vitest'
import { canEncodeCp932, decodeCp932, encodeCp932 } from './cp932'

describe('Windows-31J の厳密な変換', () => {
  const samples = [
    ['\x1a\x1c\x7f\x80', [0x1a, 0x1c, 0x7f, 0x80]],
    ['\uf8f0ｱ\uf8f1\uf8f2\uf8f3', [0xa0, 0xb1, 0xfd, 0xfe, 0xff]],
    ['あ～①髙', [0x82, 0xa0, 0x81, 0x60, 0x87, 0x40, 0xfb, 0xfc]],
    ['\ue000纊', [0xf0, 0x40, 0xfa, 0x5c]],
    ['｡ﾟ檗漾髜黑', [0xa1, 0xdf, 0x9f, 0x40, 0xe0, 0x40, 0xfc, 0x40, 0xfc, 0x4b]],
  ] as const

  it('初期化した変換表でWindowsの単バイト・複数バイトを連続して往復できる', () => {
    const value = samples.map(([text]) => text).join('')
    const bytes = Uint8Array.from(samples.flatMap(([, codes]) => [...codes]))
    expect(decodeCp932(bytes)).toBe(value)
    expect(canEncodeCp932(value)).toBe(true)
    expect(encodeCp932(value)).toEqual(bytes)
  })

  it('不正・欠落や、再符号化で別のバイト列になる入力を拒否する', () => {
    for (const bytes of [[0x81], [0x81, 0x30], [0x81, 0x7f], [0xed, 0x40], [0xee, 0x40],
      [0x87, 0x90], [0x81, 0xad], [0x82, 0x40], [0xfc, 0x4c]]) {
      expect(() => decodeCp932(Uint8Array.from(bytes))).toThrow(/CP932/)
    }
  })

  it('代替文字や近似する文字への変換を行わない', () => {
    for (const value of ['😀', '\u301c', '¥', '\ud800', '\ufffd']) {
      expect(() => encodeCp932(value)).toThrow(/CP932/)
      expect(canEncodeCp932('あ' + value)).toBe(false)
    }
  })
})
