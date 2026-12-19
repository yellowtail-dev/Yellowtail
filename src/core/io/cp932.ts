// Web標準のデコーダーから、Windows-31Jで往復可能な対応だけを一度構築する。
// TextEncoderはUTF-8専用。Node固有のAPIやブラウザー外への問い合わせは使わない。
function buildTables() {
  const toChar = new Map<number, string>()
  const toCode = new Map<string, number>()
  function add(code: number, char: string) {
    if (toCode.has(char)) return
    toChar.set(code, char)
    toCode.set(char, code)
  }

  // 制御文字とWindows拡張の単バイトには実行環境による差がある。
  for (let code = 0; code <= 0x80; code++) add(code, String.fromCharCode(code))
  for (let code = 0xa1; code <= 0xdf; code++) add(code, String.fromCharCode(0xff61 + code - 0xa1))
  add(0xa0, '\uf8f0')
  add(0xfd, '\uf8f1')
  add(0xfe, '\uf8f2')
  add(0xff, '\uf8f3')

  const decoder = new TextDecoder('shift_jis')
  const pair = new Uint8Array(2)
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (lead >= 0xa0 && lead <= 0xdf) continue
    // NEC選定IBM拡張の重複領域は除外し、Windowsが書き出すIBM拡張を採用する。
    if (lead === 0xed || lead === 0xee) continue
    pair[0] = lead
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (trail === 0x7f) continue
      pair[1] = trail
      const char = decoder.decode(pair)
      if (char.length === 1 && char !== '\ufffd') add(lead * 256 + trail, char)
    }
  }
  return { toChar, toCode }
}

let tables: ReturnType<typeof buildTables> | undefined

export function decodeCp932(bytes: Uint8Array): string {
  const { toChar } = tables ??= buildTables()
  let text = ''
  for (let i = 0; i < bytes.length; i++) {
    const start = i
    let code = bytes[i]
    if (!toChar.has(code)) {
      if (i + 1 === bytes.length) throw new Error('CP932の末尾のバイトが不足しています')
      code = code * 256 + bytes[++i]
    }
    const char = toChar.get(code)
    if (char === undefined) throw new Error('不正または往復できないCP932データです（位置 ' + start + '）')
    text += char
  }
  return text
}

export function canEncodeCp932(text: string): boolean {
  const { toCode } = tables ??= buildTables()
  for (const char of text) {
    if (!toCode.has(char)) return false
  }
  return true
}

export function encodeCp932(text: string): Uint8Array {
  const { toCode } = tables ??= buildTables()
  const bytes = new Uint8Array(text.length * 2)
  let offset = 0
  for (const char of text) {
    const code = toCode.get(char)
    if (code === undefined) throw new Error('CP932で表現できない文字があります')
    if (code > 0xff) bytes[offset++] = code >> 8
    bytes[offset++] = code & 0xff
  }
  return bytes.slice(0, offset)
}
