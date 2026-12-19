import { describe, expect, it } from "vitest"
import { parseYtl, YtlParseError } from "./ytl-parser"

type ExpectedElement = {
  row: number
  column: number
  value: string
}

function sortElements<T extends { placement: { row: number; column: number } }>(
  elements: readonly T[],
): T[] {
  return [...elements].sort(
    (a, b) =>
      a.placement.row - b.placement.row ||
      a.placement.column - b.placement.column,
  )
}

function expectElements(
  result: ReturnType<typeof parseYtl>,
  expected: readonly ExpectedElement[],
): void {
  const normalizedExpected = sortElements(
    expected.map(({ row, column, value }) => ({
      value,
      attributes: {},
      placement: { row, column },
    })),
  )
  const normalizedActual = sortElements(result.elements)
  expect(normalizedActual).toEqual(normalizedExpected)
}

function expectParseError(
  input: string,
  expectedLine?: number | { min: number; max: number },
): YtlParseError {
  let caught: unknown
  try {
    parseYtl(input)
  } catch (error) {
    caught = error
  }

  expect(caught).toBeInstanceOf(YtlParseError)
  const err = caught as YtlParseError
  expect(err).toBeInstanceOf(Error)
  expect(err.name).toBe("YtlParseError")
  expect(err.reason.trim().length).toBeGreaterThan(0)
  expect(Number.isInteger(err.line)).toBe(true)
  expect(err.line).toBeGreaterThanOrEqual(1)
  expect(err.message.trim().length).toBeGreaterThan(0)

  if (typeof expectedLine === "number") {
    expect(err.line).toBe(expectedLine)
  } else if (expectedLine !== undefined) {
    expect(err.line).toBeGreaterThanOrEqual(expectedLine.min)
    expect(err.line).toBeLessThanOrEqual(expectedLine.max)
  }

  return err
}

describe("Yellowtail Format v0 読み込み仕様", () => {
  describe("物理行と制御構文の境界", () => {
    it.each([
      ["表", "@A1\r\n|A|B|\r|C|D|", 2],
      ["ブロック本文", "@A1\n```\nA\rB\n```", 3],
      ["バージョン", "@ver\r0", 1],
    ] as const)("%sの単独CRは行番号と対処方法を返す", (_, input, line) => {
      expect(expectParseError(input, line).reason).toContain("LFまたはCRLF")
    })

    it.each(["@ver 0", "@ver 1", "|A|B|"])("先頭の未処理BOMを拒否する (%s)", (line) => {
      expect(expectParseError("\uFEFF" + line, 1).reason).toContain("BOM")
    })

    it("セル内のU+FEFFとブロック本文のUnicode区切り文字を保持する", () => {
      const text = "|\uFEFF値|\r\n```\nA\u2028B\u2029C\r\n```"
      expectElements(parseYtl(text), [
        { row: 0, column: 0, value: "\uFEFF値" },
        { row: 1, column: 0, value: "A\u2028B\u2029C" },
      ])
    })

    it.each(["\u2028", "\u2029"])("開始行の不明なブロック種別を拒否する (%j)", (sep) => {
      expect(expectParseError("@A1\n```crlf" + sep + "\n本文", 2).reason).toContain("ブロック種別")
    })

    it.each(["\u3000", "\u00A0", "\u2028", "\u2029"])("@verの区切りに %j を認めない", (sep) => {
      expectParseError("@ver" + sep + "0", 1)
    })

    it("@verの区切りに半角空白とタブを混在できる", () => {
      expectElements(parseYtl("@ver \t 0\n値"), [{ row: 0, column: 0, value: "値" }])
    })

    it("バージョン指定の重複と余分な引数を拒否する", () => {
      expect(expectParseError("@ver 0\n@ver 0", 2).reason).toContain("重複")
      expect(expectParseError("@ver", 1).reason).toContain("@ver")
      expect(expectParseError("@ver 12", 1).reason).toContain("未知の形式番号")
      expectParseError("@ver 0 extra", 1)
      expectParseError("@ver 0 @ver 0", 1)
      expectParseError("@A1\n@ver 0", 2)
    })

    it("行途中の命令や座標を行頭の指定として解釈しない", () => {
      expect(expectParseError("@unknown", 1).reason).toContain("未知の命令")
      expect(expectParseError("@A-1", 1).reason).toContain("座標")
      expect(expectParseError("@A1@word", 1).reason).toContain("座標")
      expect(expectParseError("@@ver 0", 1).reason).toContain("座標")
      expectParseError("@@B2\n値", 1)
    })

    it.each(["x---", "---y"])("区切りに文字を含む %s はデータとして扱う", (value) => {
      expectElements(parseYtl("|A|\n|" + value + "|"), [
        { row: 0, column: 0, value: "A" },
        { row: 1, column: 0, value },
      ])
    })

    it("行頭以外や2文字のバッククォートをブロック開始とみなさない", () => {
      expectElements(parseYtl("文中```\n``\n|"), [
        { row: 0, column: 0, value: "文中```" },
        { row: 1, column: 0, value: "``" },
        { row: 2, column: 0, value: "|" },
      ])
    })

    it("末尾の縦棒がエスケープされていたら、表を途中で確定しない", () => {
      expectParseError("|A|B\\|", 1)
    })

    it("区切り行に似た文字列や空セルの行を詰めない", () => {
      expectElements(parseYtl("|A|B|\n|x---|---y|\n||\n|---|---|"), [
        { row: 0, column: 0, value: "A" },
        { row: 0, column: 1, value: "B" },
        { row: 1, column: 0, value: "x---" },
        { row: 1, column: 1, value: "---y" },
        { row: 3, column: 0, value: "---" },
        { row: 3, column: 1, value: "---" },
      ])
    })
  })

  it("空見出しの下も、全角空白とWindowsパスを元の列に保持する", () => {
    const input = String.raw`|項目||項目|
|---|---|---|
|${"\u3000001\u3000"}|C:\\new\\test| OK |`
    expectElements(parseYtl(input), [
      { row: 0, column: 0, value: "項目" },
      { row: 0, column: 2, value: "項目" },
      { row: 1, column: 0, value: "　001　" },
      { row: 1, column: 1, value: String.raw`C:\new\test` },
      { row: 1, column: 2, value: " OK " },
    ])
  })

  it("座標が整数として正確に表現できない場合は値を配置しない", () => {
    expectParseError("@A9007199254740993\n値", 1)
    expectParseError("@A9007199254740991\n値\n次の行", 3)
    expectParseError("@BKTXHSOGHKKE1\n|値|次の列|", 2)
    expectParseError("@ZZZZZZZZZZZZZZ1\n値", 1)
  })

  describe("仕様の代表例とスパース配置", () => {
    it("仕様書記載の例を正しく読み込み、空セルを生成せずスパースに配置する", () => {
      const input = [
        "@ver 0",
        "",
        "@A1",
        "ログイン試験",
        "",
        "@A4",
        "|ID|操作|期待結果|",
        "|---|---|---|",
        "|001||成功|",
        "",
        "@B5",
        "```crlf",
        "IDを入力",
        "ログインを押す",
        "```",
        "",
        "@Z10000",
        "備考",
      ].join("\n")

      const result = parseYtl(input)

      expect(result.elements).toHaveLength(8)
      expectElements(result, [
        { row: 0, column: 0, value: "ログイン試験" },
        { row: 3, column: 0, value: "ID" },
        { row: 3, column: 1, value: "操作" },
        { row: 3, column: 2, value: "期待結果" },
        { row: 4, column: 0, value: "001" },
        { row: 4, column: 1, value: "IDを入力\r\nログインを押す" },
        { row: 4, column: 2, value: "成功" },
        { row: 9999, column: 25, value: "備考" },
      ])
    })

    it("空入力および空行のみの入力では要素が空になる", () => {
      expectElements(parseYtl(""), [])
      expectElements(parseYtl("\n\n\r\n\n"), [])
    })
  })

  describe("形式番号 (@ver)", () => {
    it("先頭の @ver 0 を受け付ける", () => {
      const result = parseYtl("@ver 0\nhello")
      expectElements(result, [{ row: 0, column: 0, value: "hello" }])
    })

    it("冒頭の空行の直後にある @ver 0 を受け付ける", () => {
      const result = parseYtl("\n\n@ver 0\n\nhello")
      expectElements(result, [{ row: 0, column: 0, value: "hello" }])
    })

    it("@ver 省略時は v0 として読み込む", () => {
      const result = parseYtl("hello")
      expectElements(result, [{ row: 0, column: 0, value: "hello" }])
    })

    it("未知の形式番号はエラーになる", () => {
      expectParseError("@ver 1\nhello", 1)
      expectParseError("\n@ver 99\nhello", 2)
      expectParseError("@ver v0\nhello", 1)
      expectParseError("@ver\nhello", 1)
    })

    it("@ver の重複指定はエラーになる", () => {
      const input = ["@ver 0", "@ver 0", "hello"].join("\n")
      expectParseError(input, 2)
    })

    it("値や座標指定の後に現れた @ver はエラーになる", () => {
      expectParseError("hello\n@ver 0", 2)
      expectParseError("@A1\n@ver 0\nhello", 2)
    })
  })

  describe("座標指定とカーソル移動", () => {
    it("座標省略時は A1 から開始し、値の行ごとに同じ開始列の次の行へ進む", () => {
      const input = ["1行目", "2行目", "3行目"].join("\n")
      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "1行目" },
        { row: 1, column: 0, value: "2行目" },
        { row: 2, column: 0, value: "3行目" },
      ])
    })

    it("ブロック外の空行は配置位置を進めない", () => {
      const input = ["@B2", "", "1行目", "", "", "2行目", ""].join("\n")
      expectElements(parseYtl(input), [
        { row: 1, column: 1, value: "1行目" },
        { row: 2, column: 1, value: "2行目" },
      ])
    })

    it("複数文字の列と小文字・大文字混在の列を受け付ける", () => {
      const input = [
        "@a1",
        "A1セル",
        "@Z1",
        "Z1セル",
        "@aa1",
        "AA1セル",
        "@aB3",
        "AB3セル",
        "@BA2",
        "BA2セル",
        "@ZZ1",
        "ZZ1セル",
        "@AAA1",
        "AAA1セル",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "A1セル" },
        { row: 0, column: 25, value: "Z1セル" },
        { row: 0, column: 26, value: "AA1セル" },
        { row: 2, column: 27, value: "AB3セル" },
        { row: 1, column: 52, value: "BA2セル" },
        { row: 0, column: 701, value: "ZZ1セル" },
        { row: 0, column: 702, value: "AAA1セル" },
      ])
    })

    it("冗長な座標指定を許容する", () => {
      const input = [
        "@A1",
        "@C3",
        "最初",
        "@C4",
        "次",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 2, column: 2, value: "最初" },
        { row: 3, column: 2, value: "次" },
      ])
    })

    it("不正な座標指定は位置と理由を返してエラーになる", () => {
      expectParseError("@A0\n値", 1)
      expectParseError("@A-1\n値", 1)
      expectParseError("@1A\n値", 1)
      expectParseError("@1\n値", 1)
      expectParseError("@\n値", 1)
      expectParseError("@A1 extra\n値", 1)
      expectParseError("@A1.5\n値", 1)
    })
  })

  describe("文字列値・空白保持・非正規化", () => {
    it("数値化・数式評価・トリム・Unicode正規化を行わずに文字列として保持する", () => {
      const nfd = "か\u3099"
      const input = [
        "001",
        "42",
        "=SUM(A1:A2)",
        "  前後に空白  ",
        "\tタブ囲み\t",
        nfd,
        "Ａ１",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "001" },
        { row: 1, column: 0, value: "42" },
        { row: 2, column: 0, value: "=SUM(A1:A2)" },
        { row: 3, column: 0, value: "  前後に空白  " },
        { row: 4, column: 0, value: "\tタブ囲み\t" },
        { row: 5, column: 0, value: nfd },
        { row: 6, column: 0, value: "Ａ１" },
      ])
    })

    it("空白だけの単独行を空行ではなく値として保持する", () => {
      const input = [" ", "   ", "\t"].join("\n")
      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: " " },
        { row: 1, column: 0, value: "   " },
        { row: 2, column: 0, value: "\t" },
      ])
    })
  })

  describe("表形式とエスケープ・区切り行", () => {
    it("両端が縦棒の行を左からセルに分割し、空セルと空白セルを区別する", () => {
      const input = "@B2\n|A|| |  |\t||Z|"
      expectElements(parseYtl(input), [
        { row: 1, column: 1, value: "A" },
        { row: 1, column: 3, value: " " },
        { row: 1, column: 4, value: "  " },
        { row: 1, column: 5, value: "\t" },
        { row: 1, column: 7, value: "Z" },
      ])
    })

    it("表内の空セルには後から別指定で値を書き込める", () => {
      const input = [
        "@A1",
        "|a||c|",
        "@B1",
        "埋めた値",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "a" },
        { row: 0, column: 1, value: "埋めた値" },
        { row: 0, column: 2, value: "c" },
      ])
    })

    it("表内で \\| と \\\\ をエスケープ解除し、\\\\| はバックスラッシュの後にセル区切りとして扱う", () => {
      const input = "|a\\|b|c\\\\d|e\\\\|f|"
      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "a|b" },
        { row: 0, column: 1, value: "c\\d" },
        { row: 0, column: 2, value: "e\\" },
        { row: 0, column: 3, value: "f" },
      ])
    })

    it("表内の未知のエスケープはエラーになる", () => {
      expectParseError("|a\\nb|", 1)
      expectParseError("|a\\tb|", 1)
      expectParseError("先頭行\n|a\\xb|", 2)
    })

    it("両端を縦棒で囲まない行は単独行の文字列として扱い、表エスケープを適用しない", () => {
      const input = [
        "|片側だけ",
        "右側だけ|",
        "a\\|b\\\\c\\n",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "|片側だけ" },
        { row: 1, column: 0, value: "右側だけ|" },
        { row: 2, column: 0, value: "a\\|b\\\\c\\n" },
      ])
    })

    it("連続した表の2行目が列数一致のMarkdown区切り行なら配置せず、同名見出しも保持する", () => {
      const input = [
        "@A1",
        "|項目|項目|左寄せ|右寄せ|中央|",
        "| --- |:---|---:|:---:| ----- |",
        "|v1|v2|v3|v4|v5|",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "項目" },
        { row: 0, column: 1, value: "項目" },
        { row: 0, column: 2, value: "左寄せ" },
        { row: 0, column: 3, value: "右寄せ" },
        { row: 0, column: 4, value: "中央" },
        { row: 1, column: 0, value: "v1" },
        { row: 1, column: 1, value: "v2" },
        { row: 1, column: 2, value: "v3" },
        { row: 1, column: 3, value: "v4" },
        { row: 1, column: 4, value: "v5" },
      ])
    })

    it("区切り行の条件を満たさない場合は通常セルとして配置する", () => {
      const mismatchCols = [
        "|A|B|",
        "|---|---|---|",
      ].join("\n")
      expectElements(parseYtl(mismatchCols), [
        { row: 0, column: 0, value: "A" },
        { row: 0, column: 1, value: "B" },
        { row: 1, column: 0, value: "---" },
        { row: 1, column: 1, value: "---" },
        { row: 1, column: 2, value: "---" },
      ])

      const tooFewHyphens = [
        "|A|B|",
        "|--|---|",
      ].join("\n")
      expectElements(parseYtl(tooFewHyphens), [
        { row: 0, column: 0, value: "A" },
        { row: 0, column: 1, value: "B" },
        { row: 1, column: 0, value: "--" },
        { row: 1, column: 1, value: "---" },
      ])

      const thirdRowSeparator = [
        "|A|B|",
        "|---|---|",
        "|---|---|",
      ].join("\n")
      expectElements(parseYtl(thirdRowSeparator), [
        { row: 0, column: 0, value: "A" },
        { row: 0, column: 1, value: "B" },
        { row: 1, column: 0, value: "---" },
        { row: 1, column: 1, value: "---" },
      ])

      const nonConsecutiveSeparator = [
        "|A|B|",
        "",
        "|---|---|",
      ].join("\n")
      expectElements(parseYtl(nonConsecutiveSeparator), [
        { row: 0, column: 0, value: "A" },
        { row: 0, column: 1, value: "B" },
        { row: 1, column: 0, value: "---" },
        { row: 1, column: 1, value: "---" },
      ])
    })
  })

  describe("1セルのブロック", () => {
    it("無指定ブロックは内容行をLFで結合し、表や命令を解釈しない", () => {
      const input = [
        "```",
        "@ver 1",
        "@A1",
        "|a|b|",
        "---",
        "```",
        "次の行",
      ].join("\r\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "@ver 1\n@A1\n|a|b|\n---" },
        { row: 1, column: 0, value: "次の行" },
      ])
    })

    it("crlf ブロックは入力がLFでも内容行をCRLFで結合する", () => {
      const input = [
        "```crlf",
        "1行目",
        "2行目",
        "3行目",
        "```",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "1行目\r\n2行目\r\n3行目" },
      ])
    })

    it("先頭・末尾の空の内容行を保持し、空文字になるブロックは未配置とする", () => {
      const withOuterBlankLines = [
        "@A1",
        "```",
        "",
        "本文",
        "",
        "```",
        "@A2",
        "```",
        "",
        "",
        "```",
        "@A3",
        "```crlf",
        "",
        "",
        "```",
      ].join("\n")

      expectElements(parseYtl(withOuterBlankLines), [
        { row: 0, column: 0, value: "\n本文\n" },
        { row: 1, column: 0, value: "\n" },
        { row: 2, column: 0, value: "\r\n" },
      ])

      const emptyBlockThenWrite = [
        "@A1",
        "```",
        "```",
        "@A1",
        "上書き可能",
      ].join("\n")

      expectElements(parseYtl(emptyBlockThenWrite), [
        { row: 0, column: 0, value: "上書き可能" },
      ])

      const singleEmptyLineBlockThenWrite = [
        "@A1",
        "```",
        "",
        "```",
        "@A1",
        "再配置可能",
      ].join("\n")

      expectElements(parseYtl(singleEmptyLineBlockThenWrite), [
        { row: 0, column: 0, value: "再配置可能" },
      ])
    })

    it("4個以上のバッククォートで開始したブロックは同数のみの行で閉じる", () => {
      const input = [
        "````",
        "```",
        "````not-closing",
        "`````",
        "````",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "```\n````not-closing\n`````" },
      ])
    })

    it("json-string ブロックはJSON文字列1個を復号し、混在改行や単独CRを表せる", () => {
      const input = [
        "@A1",
        "```json-string",
        "\"line1\\nline2\\r\\nline3\\rline4\"",
        "```",
        "@A2",
        "```json-string",
        "\"\"",
        "```",
        "@A2",
        "空文字の後は配置可能",
      ].join("\n")

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "line1\nline2\r\nline3\rline4" },
        { row: 1, column: 0, value: "空文字の後は配置可能" },
      ])
    })

    it("不正な json-string ブロックはエラーになる", () => {
      const split = expectParseError('```json-string\n"改\n行"\n```', 1)
      expect(split.reason).toContain("不正")
      expectParseError(["```json-string", "123", "```"].join("\n"), {
        min: 1,
        max: 3,
      })
      expectParseError(["```json-string", "{\"a\":1}", "```"].join("\n"), {
        min: 1,
        max: 3,
      })
      expectParseError(["```json-string", "\"unterminated", "```"].join("\n"), {
        min: 1,
        max: 3,
      })
    })

    it("未知のブロック種別はエラーになる", () => {
      const input = ["@A1", "```unknown", "内容", "```"].join("\n")
      expectParseError(input, 2)
    })

    it("未閉鎖ブロックはエラーになる", () => {
      const input = ["@A1", "```", "閉じない内容"].join("\n")
      expectParseError(input, { min: 2, max: 3 })
    })
  })

  describe("混在改行の入力", () => {
    it("LF と CRLF が混在する入力を正しく読み込む", () => {
      const input =
        "@ver 0\r\n\n@A1\r\nタイトル\n|H1|H2|\r\n|---|---|\n|1|2|\r\n"

      expectElements(parseYtl(input), [
        { row: 0, column: 0, value: "タイトル" },
        { row: 1, column: 0, value: "H1" },
        { row: 1, column: 1, value: "H2" },
        { row: 2, column: 0, value: "1" },
        { row: 2, column: 1, value: "2" },
      ])
    })
  })

  describe("その他の構文エラーと二重割り当て", () => {
    it("未知の制御命令はエラーになる", () => {
      expectParseError("@unknown\n値", 1)
      expectParseError("@ver 0\n@meta foo", 2)
    })

    it("同じ座標への値の二重割り当てはエラーになる", () => {
      const duplicateSingle = ["@A1", "最初の値", "@A1", "衝突する値"].join(
        "\n",
      )
      expectParseError(duplicateSingle, 4)

      const duplicateTableAndCell = [
        "@A1",
        "|左|右|",
        "@B1",
        "衝突",
      ].join("\n")
      expectParseError(duplicateTableAndCell, 4)

      const duplicateTableAndBlock = [
        "@A1",
        "|左|右|",
        "@B1",
        "```",
        "衝突ブロック",
        "```",
      ].join("\n")
      expectParseError(duplicateTableAndBlock, { min: 4, max: 6 })
    })
  })
})
