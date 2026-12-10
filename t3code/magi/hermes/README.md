# MAGIでHermesを使う

Windowsの専用環境は `MAGIv3/.hermes-magi` にある。通常版と別に、`MAGIv3/start-hermes-local.cmd` で起動し、ブラウザで [127.0.0.1:3774](http://127.0.0.1:3774) を開く。既存の `.magi-t3code` とはデータ領域が分かれる。インストールしたHermesはv0.23.6、固定コミットは `a6d60eda2aa6d0bf59189a79647ca8e35600a141`。

## 初回の接続

1. 初回はサインインするアカウントのデータ設定を確認し、`MAGIv3/sign-in-hermes.cmd` で、専用Hermesに個別ログインする。
2. MAGIのプロバイダー一覧からHermesを選ぶ。Toolsの承認はSupervisedで表示する。実際に選べるモデルはログイン先の一覧で確認する。
3. 外部MCP委任を使う場合は、MAGI起動中に `MAGIv3/sign-in-hermes.cmd mcp` でMAGI側への接続を認可する。作業の起動権限はSupervisedを選ぶ。既定の委任先はサンプルプロジェクトのCodex。
4. Hermesの `magi-delegate` スキルで依頼を開始する。依頼IDはツールが起動前に保存し、起動後はT3のスレッドとrunを紐付ける。T3の応答を失ったときは同じIDを使う。成果物の検証はT3が記録したrunとworktreeを照会し、今回のマーカーとGit差分を照合する。状態の照会では、検証後に成果物や差分が変わった場合も区別できる。

OpenAIの学習利用設定とデータ保持・外部への送信範囲は別に扱う。各案件で許可された資料を専用プロジェクトとLibraryへ配置する。[OpenAIのデータコントロール](https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt)・[HermesのCodex接続](https://hermes-agent.nousresearch.com/docs/integrations/providers)

## 知識とスキル

候補は共有検索の対象外である `proposals/` に保存する。以下は `t3code` フォルダから実行する。利用するプロジェクトごとに専用のルートとMCP設定を指定する。

```powershell
$magiLibrary = Resolve-Path ../.hermes-magi/project-library
node magi/library/cli.ts proposals list --root $magiLibrary
node magi/library/cli.ts proposals approve <候補ID> --root $magiLibrary --reviewer <氏名> --verification <確認した根拠> --apply
node magi/library/cli.ts skills adopt <候補SKILL.md> --root $magiLibrary --reviewer <氏名> --verification <確認した根拠> --apply
node magi/library/cli.ts skills activate <スキル名> <以前のSHA-256> --root $magiLibrary --apply
```

候補を却下する場合は `proposals reject` を使う。採用スキルは `approved-skills/` に置かれ、Hermesの次のセッションで参照できる。採用スキルを他のCLIのスキルフォルダへ配る場合は、共有範囲を確認して `skills sync --approved --target <CLI> --root <ルート> --apply` を使う。現行の版管理は単体の `SKILL.md` を対象とする。補助スクリプトを含むスキルは従来の配布経路を使う。別モデルからの共有知識の参照にはT3が渡すMCPを使える。ファイルツールを使う複数の役割の私有データを隔離する場合は、それぞれの実行ユーザーとファイル権限も分ける。

モデル変更時の引継ぎには `handoff_propose` を使う。目的、確定事項、未解決事項、検証根拠、次の操作と、元のスレッドやターンを指定する。通常の候補と同じ方法で採用してから、次のモデルに採用版のパスを渡す。

## 永続ワークフロー

`magi-hermes-research` は、Hermesの計画、実装とレビューの並列実行、成果物の照合、採用判断をT3 Workflowsに記録する。操作者が許可したCLI候補を、T3が保存した有効化・インストール・認証状態と照合する。利用枠は、10分以内にT3が取得した対象モデルの情報を使う。利用枠が `unknown` の担当は承認を経て起動する。担当の状態は実行前にも照合する。承認後に成果物または差分のハッシュが変われば、そこで処理を止める。Gitへのマージは人が行う。

起動入力の例。絶対パス・プロバイダーのインスタンスID・モデルIDは、現在のMAGI設定から指定する。

```json
{
  "project": "C:/projects/example",
  "projectId": "<MAGIに登録済みのプロジェクトID>",
  "baseRef": "main",
  "brief": "サンプルの仕様を整理し、手順と独立レビューを成果物に残す",
  "hermes": { "instanceId": "hermes", "model": "<Hermesで選べるモデルID>" },
  "preferredWorkers": ["codex"],
  "workers": [
    {
      "instanceId": "codex", "model": "<Codexで選べるモデルID>",
      "authenticated": true, "dataAllowed": true, "toolsAvailable": true,
      "hostOs": "win32", "contract": "cli-subscription", "quota": "unknown"
    }
  ]
}
```

```powershell
$env:T3CODE_PORT = '3774'
$magiState = Resolve-Path ../.hermes-magi
node apps/server/dist/bin.mjs workflow start magi-hermes-research --input (Get-Content -Raw ./input.json) --key <この依頼の一意キー> --base-dir $magiState
```

同じ依頼の再送には同じキーを使う。進捗、承認、再開と取消はMAGIのWorkflowsで行う。
