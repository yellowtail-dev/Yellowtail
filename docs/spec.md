# Project: YellowTail
"Excel地獄から、QAエンジニアを解放する。"

## 1. プロジェクトの目的
QAエンジニアが現在直面している「Excelベースの仕様管理・テスト管理」の苦痛（差分が追えない、Box管理による先祖返り、重い動作）を、モダンな技術スタックで解決する。

## 2. コア・コンセプト
- **Docs as Code**: 仕様書はGitで管理し、差分を明確にする。
- **DB-less Architecture**: 手元のファイルを正本とする。
- **Excel-like UI**: 編集体験はExcelのように直感的（react-data-grid）に行える。
- **ファイル形式**は [YellowTail Format v0](ytl-format.md) に従う。既存の `.spec` は試作時の形式。0.x 系では互換性のない変更があり得る。

## 3. 技術スタック
- **Frontend**: React (TypeScript), Vite
- **UI Library**: react-data-grid (メインの編集グリッド)
- **Styling**: Tailwind CSS, Shadcn/ui (オプション)
- **Engine**: セルの座標と文字列を扱い、ファイルの構文と表示を分離する。
- **Protocol**: MCP (Model Context Protocol) 連携を想定した設計

## 4. 期待する動作フロー
1. Web版で新規作成するか、手元の `.ytl` ファイルを開く。
2. 構文を検証し、セルの位置と値をメモリに保持する。
3. `react-data-grid` で1行目も含めて編集できるようにする。
4. 保存時に書式を整え、出力予定のバイト列から元のデータを復元できることを確認してダウンロードする。
5. Git（またはSVN）で変更差分を管理する。

## 5. コアの設計制約
`src/core`（または engine 層）には React を含む UI 依存を持ち込まない。

コアロジックは、DOMやNode.js固有のAPIに依存させず、純粋なJavaScriptランタイム（ブラウザ環境、Node環境、Web Worker環境）のどこでも動く『Universal TypeScript』として実装せよ。
