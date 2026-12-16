# MAGI から Tsuki を使う

Tsuki は SmallTide への会話を記録し、夜間に学習できます。MAGI 側の CLI は設定生成、状態確認、スキル一覧の取り込みを行います。学習は初期設定で停止しています。会話の記録は別機能なので、秘密情報を送らないでください。

## Windows での準備

NVIDIA CUDA 対応 GPU（VRAM 16 GB 以上）、RAM 32 GB 以上、MAGI 用の Node.js を用意します。[SmallTide](https://github.com/raspy135/SmallTide) の手順でモデルを取得し、GPU に合うプリセットで 127.0.0.1:8001 での推論を確認してから停止します。[Tsuki](https://github.com/raspy135/Tsuki) の要件に従い Rust と CUDA のビルド環境を準備します。

```powershell
git clone https://github.com/raspy135/Tsuki.git C:\src\Tsuki
Set-Location C:\src\Tsuki
.\install.ps1 -SmallTideDir C:\src\SmallTide -NoSchedule
```

パスは実際の配置に合わせます。インストーラーは SmallTide のプリセットに学習結果の読み込み設定を追加するため、事前にバックアップしてください。

MAGI リポジトリのルートで次を実行します。

```powershell
node magi/tsuki/cli.mjs --help
node magi/tsuki/cli.mjs init-env --out tsuki.env.example.local --listen 127.0.0.1:8000 --server http://127.0.0.1:8001
```

出力の4項目を Tsuki 側の `tsuki.env` に反映し、既存のモデル名やモデル保存先は残します。出力先の既定は作業ディレクトリの `tsuki.env` で、既存ファイルは上書きしません。両サービスとも **127.0.0.1 限定** とし、LAN 公開やポート転送は避けてください。

SmallTide のディレクトリで `.\target\release\smalltide-cli.exe serve <確認済みのプリセット名>` を実行し、別端末で Tsuki のディレクトリから `.\tsuki-proxy.cmd` を起動します。

## 接続と状態確認

```powershell
node magi/tsuki/cli.mjs status --url http://127.0.0.1:8000 --json
node magi/tsuki/cli.mjs fx-config --model "<models に表示された ID>"
```

- `online` は統計とモデル一覧の両方を取得できた状態です。`degraded` は片方、`offline` は両方が失敗しています。`errors` と各端末のログを確認します。統計は上流の応答をそのまま表示します。
- fx のカスタム OpenAI 互換バックエンドに、出力の `fx` にある名前、baseUrl、モデル ID を登録し、MAGI の fx モデル選択で選びます。モデル省略時の smalltide は仮の ID です。
- OpenCode は出力の `opencode.provider.tsuki` を既存の opencode.json の `provider` 配下に `tsuki` として追加し、再起動後に該当モデルを選びます。どちらも接続先は `http://127.0.0.1:8000/v1` です。

夜間学習には `init-env --enable-dream` で生成した `TSUKI_DREAM_AT=00:00` と `TSUKI_IDLE_MINS=20` を反映し、プロキシを再起動して常駐させます。VRAM の空きが少ない場合、学習中は推論サーバーが一時停止します。停止設定に戻すには `TSUKI_DREAM_AT=off` を反映して再起動します。

## 学習済みスキルの確認

Tsuki のディレクトリで `.\target\release\tsuki.exe skills show` の出力を確認し、UTF-8 で保存します。MAGI ルートで次のいずれかを実行します。

```powershell
node magi/tsuki/cli.mjs sync-skills --from-file C:\src\Tsuki\skills.txt --target-dir ./review-skills
Get-Content -Raw -Encoding utf8 C:\src\Tsuki\skills.txt | node magi/tsuki/cli.mjs sync-skills --stdin
```

最初の例は確認用です。2番目は `MAGI_LIBRARY_ROOT`（既定はホームの MAGI-library）の skills 配下にある `tsuki-learned/SKILL.md` を更新します。取り込むのは名前・分類・件数・使用ツールの一覧です。モデルの重みや実行手順は含みません。内容を確認後、エージェントにも配布する場合は `node magi/library/cli.ts skills sync --apply` を実行します。
