# YellowTail

[![CI](https://github.com/yellowtail-dev/Yellowtail/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yellowtail-dev/Yellowtail/actions/workflows/ci.yml)
[![License Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Releases](https://img.shields.io/badge/releases-GitHub-181717?logo=github)](https://github.com/yellowtail-dev/Yellowtail/releases)

表計算ソフトで管理されがちな仕様書やテスト仕様書を、表形式のまま編集し、差分を確認しやすいテキスト形式（`.ytl`）で Git 管理するための Web エディタです。

- **Web 版**: https://yellowtail-nine.vercel.app/
- **サンプル仕様書**: [public/sample.ytl](public/sample.ytl)
- **ファイル形式仕様**: [YellowTail Format v0](docs/ytl-format.md)
- **ライセンス**: [Apache License 2.0](LICENSE)（第三者表記: [public/NOTICE.md](public/NOTICE.md)）

> [!WARNING]
> **0.x 系は開発版です。** 1.0 の正式リリースまでは、同じ `@ver 0` でもファイル形式や動作に互換性のない変更が入ることがあります。更新前に原本を Git などで保管し、リリースノートを確認してください。更新後はコピーで読み込みと再保存を試し、差分を確認してから原本を更新してください。

## 対応環境

- **Web 版の利用**: デスクトップブラウザー（Windows 版 Microsoft Edge で動作確認済み）
- **ローカル起動**: Node.js `^20.19.0` または `>=22.12.0`、npm
- **差分管理**: Git（`.ytl` はプレーンテキストのため、任意の差分ツールや SVN でも確認可能）

## ローカル起動手順

リポジトリを手元で起動する場合は、次を実行してブラウザーで `http://localhost:5173/` を開きます。

```bash
npm ci
npm run dev
```

ローカル起動中は `http://localhost:5173/sample.ytl` からもサンプル仕様書を取得できます。

## はじめての使い方（開く → 編集 → ダウンロード → 再読み込み → `git diff`）

架空のテスト仕様書データ（`ID`・`テスト項目`・`操作手順`・`期待結果`）を収めた [public/sample.ytl](public/sample.ytl) を使って、編集から Git 差分確認までの流れを試せます。

### 1. サンプルを用意する

リポジトリをクローンしている場合は `public/sample.ytl` をそのまま使い、手順 2 に進みます。

Web 版だけを試す場合は [public/sample.ytl](public/sample.ytl) を開き、GitHub の「Download raw file」で保存します。Git で差分を確認するには、保存した `sample.ytl` を新しい作業用フォルダに置き、そのフォルダで次のコマンドを実行します。

```bash
git init
git add sample.ytl
git commit -m "Add sample.ytl"
```

### 2. Web 版で開く

Web 版（https://yellowtail-nine.vercel.app/ またはローカル起動先）を開き、ツールバーの「**開く**」から `sample.ytl` を選択します。ツールバーのファイル名が `sample.ytl`、編集状態が `変更なし` になり、表が表示されます。改行表示は手元のファイルに応じて `LF` または `CRLF` になります。

![sample.ytl を開いた画面](docs/images/demo-1-open.png)

> 新しく仕様書を作り始めたい場合は、ツールバーの「**新規作成**」を押すと `ID`・`テスト項目`・`操作手順`・`期待結果` の見出し行が入った空の `.ytl` が作成されます。

### 3. 編集してダウンロードする

変更したいセルをダブルクリックして編集し、`Enter` で確定します（セル内改行は `Alt+Enter`、編集の取り消しは `Esc`、履歴の操作は「**元に戻す** (`Ctrl+Z`)」「**やり直す** (`Ctrl+Y`)」）。

例として、`D3`（`TC-002` の期待結果）を「`エラーが表示される`」から「`認証エラーが表示される`」に変更すると、状態表示が `未保存の変更あり` に変わります。ファイル名欄が `sample.ytl` になっていることを確認して「**ダウンロード**」を押すと、出力内容を検証したうえでダウンロードが開始されます。

![セルを編集してダウンロードした画面](docs/images/demo-2-edit-download.png)

### 4. 元ファイルを置き換えて再読み込みする

ダウンロードが完了したことを確認し、出力したファイルで作業用の `sample.ytl` を置き換えます。ブラウザーが `sample (1).ytl` などの別名を付ける場合があります。ページを再読み込み（または新しいタブで Web 版を開く）したあと、もう一度「**開く**」から上書きした `sample.ytl` を選択すると、編集内容がそのまま復元され、`変更なし` の状態になることを確認できます。

![ダウンロードした sample.ytl を再読み込みした画面](docs/images/demo-3-reload.png)

### 5. `git diff` で差分を確認する

ターミナルで `git diff`（リポジトリ内の `public/sample.ytl` を置き換えた場合は `git diff public/sample.ytl`）を実行すると、変更したセルの行だけがテキスト差分として表示されます。以下は差分の抜粋です。

```diff
 |ID|テスト項目|操作手順|期待結果|
 |TC-001|通常ログイン||ホーム画面が開く|
-|TC-002|パスワード誤り|誤ったパスワードを入力してログインを押す|エラーが表示される|
+|TC-002|パスワード誤り|誤ったパスワードを入力してログインを押す|認証エラーが表示される|
 |TC-003|メモの新規作成|タイトルと本文を入力して保存を押す|一覧の先頭に追加される|
```

## ブラウザー内の下書きとファイル保存の違い

YellowTail の Web 版では、**ブラウザー内の下書き**と **`.ytl` ファイルの保存（ダウンロード）** は役割が異なります。

| 項目 | ブラウザー内の下書き | `.ytl` ファイル保存（ダウンロード） |
| --- | --- | --- |
| 対象の状態 | Web 版を開いた直後（ツールバーに `ブラウザーの下書き` と表示） | 「開く」または「新規作成」で `.ytl` を編集中（ツールバーにファイル名を表示） |
| 保存先 | 現在使用しているブラウザーの `localStorage` | 手元のダウンロードフォルダ（出力後に元ファイルへ上書き） |
| リロード時の挙動 | 「**ブラウザーに下書き保存**」を押した内容が同じブラウザーで復元される | 自動保存されないため、ダウンロードせずに再読み込みすると変更は破棄される |
| Git 管理・共有 | 不可（同じブラウザー内の一時作業向け） | 可能（文字コード・改行コード・末尾改行を維持した `.ytl` を出力） |

- `.ytl` を編集している間は「ブラウザーに下書き保存」ボタンは表示されません。変更を残すには必ず「**ダウンロード**」を実行し、手元のファイルを更新してください。
- ブラウザー内の下書きは旧下書き形式の制約により、セル内改行を含む表などは保存できません。改行を含む仕様書は `.ytl` としてダウンロードしてください。
- 編集内容に未保存の変更がある状態でページを閉じようとすると、ブラウザーの離脱確認が表示されます。
- 保存処理で万が一エラーが起きた場合も編集内容は保持され、ツールバーの「**復旧JSON**」から退避・復元（`開く` で `.json` を選択）ができます。

## ライセンス

Copyright 2026 tk-adachi

YellowTail 本体には [Apache License 2.0](LICENSE) が適用されます。第三者のコードと素材については [権利表記](public/NOTICE.md) を参照してください。

## 開発・作業時の資料

[設計仕様](docs/spec.md)・[ファイル形式](docs/ytl-format.md)・[設計判断の記録](docs/adr/README.md)・[コミット規約](docs/commitrule.md)

検証は `npm test`、`npm run lint`、`npm run build` で行います。

`npm run test:coverage` で分岐網羅率（C1）を測定できます。表の `% Branch` 列で全体とファイル別の値を確認し、`reports/coverage/index.html` から各ファイルの未通過分岐を辿れます。対象はテスト・型宣言を除く `src` 配下の TypeScript（TSX を含む）で、テストから読み込まれないファイルも含みます。

## 継続的インテグレーションとリリース確認

main 向けの PR と main への push で Ubuntu と Windows の Node.js 24 を使い、lint、テスト、ビルド、配布ファイルを検証します。分岐網羅率に合格ラインは設けていません。カバレッジの HTML レポートは各実行から14日間ダウンロードできます。

ローカルでは `npm ci` と `npm run build` の後に `node .github/scripts/verify-release.mjs` を実行します。個人情報の検査はメール形式やローカルパスなどのパターンに限られます。公開前には画像や履歴も目視で確認してください。

リリース前に GitHub Actions の **Release Check** で予定タグ（例 `v0.1.0`）を入力します。Ubuntu の Node.js 22 で再検証し、タグとパッケージのバージョンが一致することを確認します。`0.0.0` は開発用の仮バージョンです。`v` で始まるタグを push したときも実行します。タグ作成と GitHub Releases への公開は手動です。
