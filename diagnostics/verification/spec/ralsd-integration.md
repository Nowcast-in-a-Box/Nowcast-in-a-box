# 谱检验（RALSD / PSD 视图 / SSIM）集成说明

> 本文档描述"谱距离指标（RALSD）+ 功率谱视图（PSD）+ 结构相似性（SSIM）"
> 如何接入检验模块：存储、口径、指标注册、谱图接口与前端行为。
> 只写最终接口说明，不写讨论过程。
>
> 状态：设计稿（待上游实现；接口标准以本文为准）
>
> 已确认决策：
> - **D1**：谱指标折入 `moments` 无键块（封闭名单保持 4 个），**显示并入 Spatial 行**，界面无 "Spectral" 字样 ✓
> - **D2**：`q_moments (value column)` 时间聚合取 **AVG（均值）**，非 SUM ✓
> - **D3**：谱字段获取统一走 access 层（http / mock / stored），代码不写死 provider ✓
> - **D4**：SSIM 注册进 `moments` 族（复用 corr 的六和，SUM 聚合，L=70 dBZ）✓
> - **D5**：显示行决策 —— RALSD / PSD / SSIM / CORR 都显示在 **Spatial 行**（存储族各异，前端行映射）✓
> - **D6**：统一时效控件 —— 评分默认全选、谱图默认第 1 个；select all / clear all ✓
> - 谱图视图方法名：`spectrum` → **`psd`**（Power spectral density）✓

---

## 1. 概述

| 能力 | 形态 | 存储 |
|---|---|---|
| RALSD 评分 | 标量指标，每 (member, init, lead) 一行 | 落库（方案 A：只存标量） |
| PSD 功率谱视图 | 曲线视图（双对数），单时刻实时计算 | 不落库 |
| SSIM 评分 | 标量指标，每 (member, init, lead) 一行 | 落库（moments 六和） |

显示上全部并入 **Spatial 行**（与 FSS 并列）：

```
Spatial 行显示（存储族各不相同）：
  FSS        ← spatial  族（level + half_window 键）
  RALSD      ← spectral 族（无键，标量）
  PSD        ← spectral 族（view，不落库）
  SSIM       ← moments  族（无键，六和）
  CORR       ← moments  族（无键，六和）
```

```
存储族（封闭名单 3 → 4）：
  continuous / yes_or_no / spatial / moments
  + spectral（新增，标量存储块）
```

- `ralsd`：谱距离评分，无 level / half_window 参数（行为等同 RMSE）。
- `psd`：谱图视图方法，无参数；前端点击后切换到谱图模式。
- `ssim`：结构相似性评分，无参数（行为等同 RMSE；口径见 §3.2）。

## 2. 存储

### 2.1 表 `q_moments (value column)`（RALSD）

```sql
-- 每 (member, init, lead) 一行；聚合方式 = AVG（标量取平均，非 SUM）
CREATE TABLE q_moments (value column) (
    group_id    TEXT NOT NULL,
    member      TEXT NOT NULL,
    init_time   TEXT NOT NULL,     -- ISO UTC
    lead_minutes INTEGER NOT NULL,
    value       REAL NOT NULL,     -- RALSD (dB)
    n_valid     REAL NOT NULL,     -- 有效格点覆盖数（筛空帧用）
    PRIMARY KEY (group_id, member, init_time, lead_minutes)
);
```

- `value` 是最终值，**不是可加量** → 时间聚合取 `AVG(value)`（任意时段均值），
  与"存中间统计量、任意时段重算"的其它族不同，这是本族的明确语义。
- 空帧（覆盖低于 `min_coverage`）不写行（或写 `n_valid=0` 由查询过滤）。

### 2.2 SSIM —— 复用 moments 六和，无新表

SSIM 公式可全部改写成"和"的形式，与 corr 共用同一组可加量：

```
SSIM = (2·mx·my + C1)(2·cov + C2) / (mx² + my² + C1)(vx + vy + C2)

  mx  = MX / T        my  = MY / T
  vx  = SX / T − mx²  vy  = SY / T − my²
  cov = SXY / T − mx·my

可加量（moments 族现成列）：
  T  有效点数 · MX 实况和 · MY 预报和
  SX 实况平方和 · SY 预报平方和 · SXY 交叉和
```

- **多时刻融合 = 现成 SUM 聚合**：任意时段把 T/MX/MY/SX/SY/SXY 相加，
  用合成统计量重算 SSIM（与 continuous 族同款机制，无 AVG 特例）。
- 口径固定：`C1=(0.01·L)²`、`C2=(0.03·L)²`、`L=70`（dBZ 动态范围）。
- 值域 [−1, 1]，1 = 完全一致。与 corr 的关系：SSIM 的三项分解中结构项
  即相关系数，亮度/对比度项在均值方差相近时 ≈ 1 → 两者数值接近；
  差异体现在预报存在系统性强度/方差失配时（SSIM 更严格）。

### 2.3 RALSD 口径（不落库，查询时推导）

```
derive_caliber(ruler, version) -> {
  "version": 1,
  "k_max_pixels": 0.75 * nyquist,   # nyquist = 0.5 / dx（ruler 网格）
  "ruler": "<ruler 指纹>",          # config 的 ruler 标识
}
```

- 三元组（version + k_max + ruler 指纹）完整确定口径：
  k_max 与指纹确定网格，版本确定代码常量（k-cap 比例、覆盖率下限、去均值）。
- 常量集中一处：`CALIBER_VERSION = 1`。
- 查询响应（`/api/spectrum` 的响应）携带 `caliber` 字段。
- 口径随批次不可变；将来改口径 → 版本号 +1，新旧值不做直接对比。

## 3. 指标注册

```python
# core/quantities.py：新增族（无 level/window 键；value 列走 AVG 聚合）
Family("spectral", "Spectral", ("value", "n_valid"), ("n_valid",), mean_columns=("value",))

# core/metrics.py：REGISTRY 新增
"ralsd": MetricSpec("ralsd", "spectral", _SPE, ralsd, "Ratio of abs. Laplacian spectral density"),
"psd":   MetricSpec("psd", "spectral", _SPE, none_fn, "Power spectral density", view=True),
"ssim":  MetricSpec("ssim", "moments", _MOM, ssim, "Structural similarity"),
```

- `ralsd.fn`：`sqrt(mean((10*log10(pt/pf))**2))`（原始谱逐波数口径，见 §4）。
- `psd.fn = None` 并标记为 view：不进 `query_scores`，前端收到该方法是
  切换到谱图模式（调用 `/api/spectrum`），其它族/方法行为不变。
- `ssim.fn`：moments 六和 → SSIM（§2.2）。
- `needs_level` / `needs_window` 读块 → `spectral`、`moments` 块无键 →
  前端参数行为自动为"无等级、无窗口"（等同 RMSE），无需前端特判。
- 前端显示（行映射，存储族 → 显示行）：
  `ROW_OF = { spectral: "spatial" }` + 方法级 `METHOD_ROW_OF = { ssim: "spatial", corr: "spatial" }`
  → Spatial 行 = FSS / RALSD / PSD / SSIM / CORR；"no parameters" 文案显示为 Spatial。

## 4. RALSD 计算口径（逐波数，无抽样）

```
1. 取实况/预报场（同一 ruler 网格；尺子 = 实况网格）
2. 各场扣自身有效区均值
3. 二维 FFT → 功率谱 |F(u,v)|²
4. 径向平均：整数波数 k = 1..k_max 环带平均 → P(k)
5. RALSD = sqrt( mean_k (10·log10(P_true,k / P_fcst,k))² )   # dB
```

- 无带数、无加权 —— 原始谱逐波数口径，每个整数 k 等权。
- `k_max` 由 ruler 推导（§2.3）。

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
`/capabilities.retrospective` 声明数据源保留深度，决定"任意历史时刻可算"。

### 5.1 `GET /api/spectrum`

```
GET /api/spectrum?time_type=valid|init&time=<ISO>&group_by=member|lead&config=<group_id>&lead=<list>
```

| 参数 | 取值 | 含义 |
|---|---|---|
| `time_type` | `valid`（默认）/ `init` | 时间控件的语义：实况时刻 / 起报时刻 |
| `time` | ISO UTC（必填） | 单选的一个时刻 |
| `group_by` | `lead`（默认）/ `member` | 子图分组维度 |
| `config` | group_id | 决定可用成员与时效列表 |
| `lead` | 逗号分隔整数（可选） | 只画这些时效；缺省 = 全部 |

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

lead=<list>（可选）：两个分组模式都只处理选中的时效。
```

### 5.3 返回

```json
{
  "time_type": "valid", "time": "2026-08-31T13:00:00Z",
  "group_by": "lead", "config": "<group_id>",
  "caliber": { "version": 1, "k_max_pixels": 48, "ruler": "<fingerprint>" },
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
| `lead` 含未知值 / 为空 | 400 `QueryError("unknown lead(s) ... / pick at least one lead")` |
| 该时刻无可用成员/时效 | 400 `QueryError("no forecasts at this time")` |
| 源数据不可得（run 产物缺失 / 数据源离线） | 503 或 400 `data unavailable for <time>` |
| 覆盖率不足的曲线 | 该曲线标记 `"empty": true`，不返回谱点 |

### 5.5 最小示例

```
GET /api/spectrum?time_type=valid&time=2026-08-31T13:00:00Z&group_by=lead
→ 6 个子图（leads 10..60），每子图 1 条实况 + 3 条成员谱线
GET /api/spectrum?time_type=init&time=2026-07-01T00:00:00Z&group_by=lead&lead=6,60
→ 2 个子图（lead 6、lead 60）
```

## 6. 前端行为

```
Spatial 行显示：FSS / RALSD / PSD / SSIM / CORR

· 点击 RALSD / SSIM / CORR → 与 RMSE 完全一致：时间范围多选、分组任意、
  曲线/图例同款（SSIM 与 CORR 数值接近是数学性质，见 §2.2）
· 点击 PSD → 切换到谱图模式：
     时间控件变【单选】
     时间控件旁出现【时间类型】分段控件（init_time / valid_time），默认 valid
     分组选项收敛为【预报 / 时效】，默认 时效
     渲染：每子图多线双对数谱（服务端 SVG），实况线灰色虚线
· 点击其它指标 → 时间控件恢复范围选择，时间类型控件隐藏

统一时效控件（评分与谱图共用一套）：
· 平铺 chips（每时效一个，小号紧凑），右侧 select all / clear all
· 评分默认全选；谱图默认只选第 1 个时效（子图少而清晰）
· 空选择（clear all 后不选任何时效）→ 查询拒绝并提示 "Pick at least one lead"
```

## 7. 分工边界

```
我们定义（本文档）：
  · q_moments (value column) 表结构 · AVG 聚合语义
  · SSIM 复用 moments 六和 + L=70 口径
  · derive_caliber / CALIBER_VERSION
  · /api/spectrum 契约（§5）
  · 前端行为规格（§6）

上游实现：
  · 谱计算（FFT/径向平均/k_max）与 /api/spectrum 端点
  · 前端控件与谱图渲染
```

## 8. 兼容性

```
· 新族只增不改：老库无 q_moments (value column) 表 → 按需迁移（同 arrival 表模式）
· REGISTRY 增加 ralsd/psd/ssim，不动既有指标 → 既有查询/前端零影响
· 显示行映射是前端约定（服务端族名不变）→ 老页面不受影响
· 老配置的 metrics[] 不含新指标 → 不强制启用，配置侧"只增不改"原则不变
· 统一时效控件替换 lead from/to 文本框 → 查询参数由 lead_from/lead_to 变为
  lead=<list>（IN 语义），上游查询层已支持
```
