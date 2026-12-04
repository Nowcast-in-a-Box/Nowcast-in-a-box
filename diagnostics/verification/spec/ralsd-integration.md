# RALSD 评分与功率谱视图集成说明

> 本文档描述"RALSD 指标 + 功率谱视图"如何接入检验模块：存储、口径、
> 指标注册、谱图接口与前端行为。只写最终接口说明，不写讨论过程。
>
> 状态：设计稿（待上游实现；接口标准以本文为准）
>
> 已确认决策：
> - **D1**：新增 `spectral` 族（封闭名单 3 → 4，存储块；**显示并入 Spatial 行**，与 FSS 并列，界面无 "Spectral" 字样）✓
> - **D2**：`q_spectral` 时间聚合取 **AVG（均值）**，非 SUM ✓
> - 功率谱视图：时间控件单选（仅点击 spectrum 时）；时间类型控件 init/valid，默认 valid；
>   分组 预报/时效，默认时效；点其它指标恢复范围选择 ✓

---

## 1. 概述

| 能力 | 形态 | 存储 |
|---|---|---|
| RALSD 评分 | 标量指标，每 (member, init, lead) 一行 | 落库（方案 A：只存标量） |
| 功率谱视图 | 曲线视图（双对数），单时刻实时计算 | 不落库 |

两者属于同一显示分组（空间评分）。存储上新增 `spectral` 族（标量块），
**显示上并入 `spatial` 行**（前端 ROW_OF 映射）：界面上只有一个"空间评分"
行，FSS、RALSD、功率谱并列，不出现 "Spectral" 字样。

```
存储族（封闭名单 3 → 4）：
  continuous / yes_or_no / spatial / moments
  + spectral（新增，标量存储块；界面显示并入 Spatial 行）
```

- `ralsd`：谱距离评分，无 level / half_window 参数（行为等同 RMSE）。
- `spectrum`：谱图视图方法，无参数；前端点击后切换到谱图模式。

## 2. 存储

### 2.1 表 `q_spectral`

```sql
-- 每 (member, init, lead) 一行；聚合方式 = AVG（标量取平均，非 SUM）
CREATE TABLE q_spectral (
    group_id    TEXT NOT NULL,
    member      TEXT NOT NULL,
    init_time   TEXT NOT NULL,     -- ISO UTC
    lead_minutes INTEGER NOT NULL,
    value       REAL NOT NULL,     -- RALSD (dB)
    n_valid     REAL NOT NULL,     -- 有效格点覆盖数/占比（筛空帧用）
    PRIMARY KEY (group_id, member, init_time, lead_minutes)
);
```

- `value` 是最终值，**不是可加量** → 时间聚合取 `AVG(value)`（任意时段均值），
  与"存中间统计量、任意时段重算"的其它族不同，这是本族的明确语义。
- 空帧（覆盖低于 `min_coverage`）不写行（或写 `n_valid=0` 由查询过滤）。

### 2.2 口径（不落库，查询时推导）

RALSD 只存标量 → 口径由 ruler + 代码常量**现场推导**，随响应返回：

```
derive_caliber(ruler, version) -> {
  "version": 1,
  "k_max": 0.75 * nyquist,          # nyquist = 0.5 / dx（ruler 网格）
  "detrend": "own-valid-mean",      # 各场扣自身有效区均值
  "min_coverage": 0.05,             # 有效格点占比阈值
  "ruler": "<ruler 指纹>",          # config 的 ruler 标识
}
```

- 常量集中在一处：`RALSD_CALIBER_VERSION = 1`。
- 查询响应（`/api/scores` 的 meta、`/api/spectrum` 的响应）都带 `caliber` 字段。
- 口径随批次不可变；将来改口径 → 版本号 +1，新旧值不做直接对比。

## 3. 指标注册

```python
# core/quantities.py：新增族（显示在 spatial 之后）
Family("spectral", "Spatial", ("value",), ("value",)),   # 无 level/window 键

# core/metrics.py：REGISTRY 新增
"ralsd": MetricSpec("ralsd", "spectral", _SPE, ralsd, "Ratio of abs. Laplacian spectral density"),
"spectrum": MetricSpec("spectrum", "spectral", _SPE, none_fn, "Power spectrum (view)"),
```

- `ralsd.fn`：`sqrt(mean((10*log10(pt/pf))**2))`（原始谱逐波数口径，见 §4）。
- `spectrum.fn = None` 并标记为 view：不进 `query_scores`，前端收到该方法是
  切换到谱图模式（调用 `/api/spectrum`），其它族/方法行为不变。
- `needs_level` / `needs_window` 读块 → `spectral` 块无键 → 前端参数行为自动为
  "无等级、无窗口"（等同 RMSE），无需前端特判。
- 前端显示：`spectral` 族的方法并入 `spatial` 行（`ROW_OF = {spectral: "spatial"}`），
  与 FSS 并列；"no parameters" 文案也显示为 Spatial。

## 4. RALSD 计算口径（逐波数，无抽样）

```
1. 取实况/预报场（同一 ruler 网格；尺子 = 实况网格）
2. 各场扣自身有效区均值
3. 二维 FFT → 功率谱 |F(u,v)|²
4. 径向平均：整数波数 k = 1..k_max 环带平均 → P(k)
5. RALSD = sqrt( mean_k (10·log10(P_true,k / P_fcst,k))² )   # dB
```

- 无带数、无加权 —— 原始谱逐波数口径，每个整数 k 等权。
- `k_max` 由 ruler 推导（§2.2）。

## 5. 功率谱视图接口

### 5.0 字段获取（统一走 access 层）

谱计算需要原始场，统一通过现有的 `FieldAccess` 抽象取得，不直接绑定存储：

```
实况谱  access.get_observation(name, valid_time)    ← http 数据源接口
预报谱  access.get_prediction(model_id, init_time, lead)

启动参数决定 provider：
  --access real --data-url <url>  → 统一走数据源 http（平台实现后）
  --access mock / stored          → 本地数据（演示/回退）
```

契约见 `spec/field-access-http.md`（`/observation`、`/prediction` 均覆盖）。
注意：该契约目前只有参考实现（mockfeed），平台实现待部署；
`/capabilities.retrospective` 声明数据源保留深度，决定“任意历史时刻可算”。

### 5.1 `GET /api/spectrum`

```
GET /api/spectrum?time_type=valid|init&time=<ISO>&group_by=member|lead&config=<group_id>
```

| 参数 | 取值 | 含义 |
|---|---|---|
| `time_type` | `valid`（默认）/ `init` | 时间控件的语义：实况时刻 / 起报时刻 |
| `time` | ISO UTC（必填） | 单选的一个时刻 |
| `group_by` | `lead`（默认）/ `member` | 子图分组维度 |
| `config` | group_id | 决定可用成员与时效列表 |

### 5.2 语义矩阵

```
valid_time（实况时刻固定）：
  按 lead 分组：每个子图 = 一个时效，画 [实况谱] + [各成员在该时效的预报谱]
  按 member 分组：每个子图 = 一个成员，画 [实况谱] + [该成员各时效的预报谱]
  （实况谱唯一 —— init = valid − lead 自动推出）

init_time（起报时刻固定）：
  按 lead 分组：每个子图 = 一个时效，画 [该时效的实况谱] + [各成员预报谱]
  按 member 分组：每个子图 = 一个成员，画 [各时效的预报谱] + [对应各时效的实况谱]
  （实况随时效变化；member 分组下实况为多条，界面以灰色虚线 + valid 标注区分）
```

### 5.3 返回

```json
{
  "time_type": "valid", "time": "2026-08-31T13:00:00Z",
  "group_by": "lead", "config": "<group_id>",
  "caliber": { "version": 1, "k_max": 96, "detrend": "own-valid-mean",
               "min_coverage": 0.05, "ruler": "<指纹>" },
  "subplots": [
    { "label": "lead 60", "curves": [
        { "name": "obs",         "kind": "obs",  "k": [...], "p": [...] },
        { "name": "nowcastnet",  "kind": "fcst", "k": [...], "p": [...] }
    ]}
  ]
}
```

### 5.4 错误

| 情形 | 响应 |
|---|---|
| `time` 缺失/非法 | 400 `QueryError("a spectrum query needs one ISO time")` |
| 该时刻无可用成员/时效 | 400 `QueryError("no forecasts at this time")` |
| 源数据不可得（run 产物缺失 / 数据源离线） | 503 或 400 `data unavailable for <time>` |
| 覆盖率不足的曲线 | 该曲线标记 `"empty": true`，不返回谱点 |

### 5.5 最小示例

```
GET /api/spectrum?time_type=valid&time=2026-08-31T13:00:00Z&group_by=lead
→ 6 个子图（leads 10..60），每子图 1 条实况 + 3 条成员谱线
```

## 6. 前端行为

```
指标族（空间评分）现在显示：FSS（spatial） + RALSD / 功率谱（spectral）

· 点击 RALSD   → 与 RMSE 完全一致：时间范围多选、分组任意、曲线/图例同款
· 点击 功率谱  → 切换到谱图模式：
     时间控件变【单选】
     时间控件旁出现【时间类型】分段控件（init_time / valid_time），默认 valid
     分组选项收敛为【预报 / 时效】，默认 时效
     渲染：每子图多线双对数谱（服务端 SVG），实况线灰色虚线
· 点击其它指标 → 时间控件恢复范围选择，时间类型控件隐藏
```

## 7. 分工边界

```
我们定义（本文档）：
  · q_spectral 表结构 · AVG 聚合语义
  · derive_caliber / RALSD_CALIBER_VERSION
  · /api/spectrum 契约（§5）
  · 前端行为规格（§6）

上游实现：
  · 谱计算（FFT/径向平均/k_max）与 /api/spectrum 端点
  · 前端控件与谱图渲染
```

## 8. 兼容性

```
· 新族只增不改：老库无 q_spectral 表 → 按需迁移（同 arrival 表模式）
· REGISTRY 增加两个方法、不动既有指标 → 既有查询/前端零影响
· 显示顺序：spectral 插在 spatial 之后 —— 前端按 FAMILIES 顺序渲染族行
· 老配置的 metrics[] 不含 ralsd/spectrum → 不强制启用，配置侧"只增不改"原则不变
```
