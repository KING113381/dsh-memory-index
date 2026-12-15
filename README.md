# dsh-memory-index · 跨工作区总记忆索引（只读）

给 DeepSeek Harness 补上一个小而明确的缺口：多个工作区的记忆各记各的，A 区搜不到 B 区的历史。

这个插件不改动任何记忆文件。它把两份现成的记忆放在同一个只读检索入口后面：

- `dsh-memory` 仓库：`memory/`、`soul/`、`handoff/`、`projects/`、`log/` 下的 Markdown
- DS Bot 的 `~/.dsh/bot/memory`：每个 bot 的 own memory、group memory、team memory 下的 Markdown

每次工具调用时在内存里重建索引（约 20 份小文件，毫秒级）。不落盘、不缓存到磁盘、不联网。

## 三个只读工具

- `memory_index_search`：关键词搜索，返回来源、标题、id、行号和命中上下文
- `memory_index_read`：按搜索结果里的 id 读原文，支持 offset 分段读长文
- `memory_index_status`：显示覆盖的目录、各来源文档数、根目录是否可达

插件还会注入一小段系统提示，告诉所有工作区的智能体：查旧事、旧决定或上次做法时先调 `memory_index_search`；会话自己的记忆工具搜不到，不代表总记忆里没有。

## 边界

- 只读：代码只调用 `readFileSync` / `readdirSync` / `statSync`，没有写文件、删除、改名、复制或网络请求
- 不扫描 `env/`、账本、密钥、附件、`snapshots/`、`journal.jsonl`、归档目录，也不跟随符号链接
- 跳过 `state.json` 里标为 private / privacy 的 bot 的记忆目录，也不读归档
- 第一阶段不注册任何写记忆的工具；写权限留给用户把关

## 配置

默认不需要任何配置：`mainRoot` 未设置时，插件会从 `DSH_HOME`（或默认工作区）推导 dsh-memory 仓库的位置；
DS Bot 的两个路径默认从 `DSH_HOME` 推导（`$DSH_HOME/bot/memory`、`$DSH_HOME/bot/state.json`）。

需要覆盖时，在 `cordis.patch.yml` 的 `config` 里写 `mainRoot` / `botMemoryRoot` / `botStateFile`，
或者设置环境变量 `DSH_MEMORY_INDEX_MAIN_ROOT` 作为 `mainRoot` 的兜底。

## 测试

```sh
node --test test/memory-index.test.mjs
```

测试用临时目录搭出两套记忆，检查跨区搜索、原文读取、分段、隐私跳过、路径穿越拒绝和「搜索/读取前后原文件字节不变」。
