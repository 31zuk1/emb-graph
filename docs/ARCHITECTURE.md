# Architecture

## 1. プロセス構成

- Electron Main (`electron/main.ts`)
  - IPC エンドポイント登録
  - フォルダ選択・設定保存・ファイルオープン・グラフ構築を担当
- Renderer (`src/App.tsx`)
  - 設定入力/UI 状態管理
  - sigma.js によるグラフ描画
  - ローカルグラフモーダル表示
- Preload (`electron/preload.ts`)
  - `contextBridge` 経由で安全な `window.graphAPI` を公開

## 2. IPC 契約

### Graph

- `graph:build` -> `BuildGraphResult`
  - グローバルグラフ構築
- `graph:build-local` -> `BuildLocalGraphResult`
  - クラスタ内 `.md` のローカルグラフ構築
- `graph:progress` (event)
  - 進捗通知

### Other

- `folder:choose` -> `string | null`
- `settings:get` / `settings:set`
- `file:open-markdown`

## 3. データフロー

### グローバルグラフ

1. `scanMarkdownDocs(rootDir, maxFiles)`
2. `clusterMarkdownDocsByTitle(docs)`
3. Provider 選択（OpenAI or Local TF-IDF）
4. `embedDocsWithCache(...)`
5. `buildKnnGraph(nodes, vectors, threshold, k)`
6. Renderer へ返却

### ローカルグラフ

1. 選択ノードの `sourcePaths` を受け取る
2. `loadMarkdownDocsByRelativePaths(rootDir, sourcePaths)`
3. `embedDocsWithCache(...)`
4. `buildKnnGraph(...)`
5. モーダル描画

## 4. Embedding Provider 抽象

`EmbeddingProvider` インターフェース:

- `providerName`
- `modelName`
- `requiresCorpusFingerprint`
- `embedDocuments(inputs, onProgress)`

実装:

- `OpenAIProvider`
- `LocalTfidfProvider`

## 5. キャッシュ戦略

- 保存ファイル: `.embedding_cache.json`
- 1エントリは `relpath + mtime + provider + model + corpusHash` をキー化
- Local TF-IDF はコーパス依存のため `corpusHash` を必須で変化追従

## 6. レイアウト戦略

`src/App.tsx` の `buildGraphInstance` で ForceAtlas2 を適用。

- global preset: クラスタ全体を見やすく拡散
- local preset: 会議内文書の関係を読みやすい密度に調整

## 7. 主要型

- `GraphNode`
  - `sourceCount`: マージ件数
  - `sourcePaths`: 元 `.md` 一覧（ローカルグラフ起点）
- `BuildGraphResult`
  - グローバルグラフ
- `BuildLocalGraphResult`
  - ローカルグラフ

## 8. 拡張ガイド

- 新 Provider 追加:
  - `electron/services/providers/` に実装
  - `pipeline.ts` の `createProvider` に分岐を追加
- 新種エッジ（wikilink 等）追加:
  - `markdown.ts` でリンク抽出
  - `knn-graph.ts` で `kind` を拡張
- ノード検索:
  - `App.tsx` 側で `graphData.nodes` フィルタ + 強調表示
