# 业务管理端工作台查询优化（2026-12-18）

本机 macOS、Node v26.12.1、本地 PostgreSQL（环回，测试库由 `localCaseDatabase` 临时创建并删除），合成数据：1 个流程、50 名审核员，每张工单 5 条历史事件，各审核员约出现在 4% 的工单中。默认 4 连接池。数字只代表本机合成数据，不代表生产。

## 改动

`workbenchCte` 原先对范围内**全部**工单展开 `history`。改为只展开当前操作人出现过的工单：`assignee` 为本人，或历史中有本人作为 `actor`、`assignee`、`previous` 的事件。`activity` 与 `ownership` 只使用这些行，因此结果不变；待我处理、可领取的计数仍对全部可见工单计算。受影响接口：`work-orders/workbench`、`workbench/trend`、`notices`、`notices/read`。

## 结果

`tests/bench-workbench.local.ts`，每项取 5 次中位数；两版输出的计数、消息、趋势与昨日数据完全一致（脚本打印 checksum 比对）。

| 场景（20,000 张工单） | 优化前 | 优化后 |
| --- | ---: | ---: |
| 工作台（管理者视角） | 736 ms | 84–94 ms |
| 工作台（审核员视角） | 1,245 ms | 116–128 ms |
| 消息列表一页 | 101 ms | 35 ms |
| 队列计数（未改） | 84 ms | 73–97 ms |
| 20 人同时打开工作台 p50 / p95 | 2,862 / 4,892 ms | 409 / 659 ms |

2,000 张工单时工作台由 42–78 ms 降至 8–9 ms。

## 复跑

```sh
cd services/xinyuzhou-api
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" USER="$USER" LANG="$LANG" XYUNO_CASE_TEST_LOOPBACK=1 ORDERS=20000 node --import tsx tests/bench-workbench.local.ts
```

回归：`workflows.integration`、`workload`、`workflow-credit-request`、`workflow-actions`、`case-archive` 均通过。

## 仍存在

- 工作台仍对全部可见工单做一次扫描（计算待处理、可领取与标题），成本随工单总量线性增长，只是常数小了约 9 倍。
- 20 人并发时 p95 仍有 0.66 s，主要是 4 连接池排队；连接池大小写死在 `src/data/database.ts`，调整需按连接预算单独决策。
