---
name: magi-delegate
description: Use when delegating a small research software task from Hermes to the selected MAGI Codex or Claude CLI.
---

# MAGIへの委任

1. `prepare_delegation` でタイトルと依頼内容を渡し、返された依頼IDをチャットに記録する。
2. `t3_thread_launch` に返された `launch` の設定をそのまま渡す。作業用スレッドは一件とする。T3が返したthreadIdとrunIdは `record_delegation` で保存する。
3. 中断したときは `delegation_status` で状態を照会する。起動が未確認の場合は `read_delegation` に同じ依頼IDを渡し、返された同じ `clientRequestId` で再送する。
4. `t3_thread_wait` で受付済みのrunを待つ。承認待ちや停止の状態をユーザーに伝える。
5. 完了後に `t3_thread_read` で応答を読み、`verify_delegation` に依頼ID・threadId・runIdを渡す。検証ツールがT3から作業ツリーを照会する。結果のハッシュとスレッドのリンクを記録する。
6. 確定した設計や再利用できる手順があれば、対象と出典を明記して `knowledge_propose` に提出する。
7. モデルを切り替えて作業を再開する場合は `handoff_propose` に目的・確定事項・未解決事項・検証根拠・次の操作と元のスレッドやターンを記録する。本人が採用したメモの版を、次のスレッドで共有Libraryから開く。
