# NiB Data Reader · 六种观测数据

[App 接入说明与端到端示例](APP_INTEGRATION.md) · [雷达读取命令](../radar-exchange/reader-integration.md) · [预报下载命名](../radar-exchange/forecast.md)

本地试用版。六种数据都输出合并元数据的 Zarr v2，输入为已下载的文件。雷达配置见 [Radar readers](../radar-exchange/reader-integration.md)。当前仅测试读取、格式校验和回读，未在卫星数据上测试推理。

|产品|本地输入|输出变量|已核对的样本|
|---|---|---|---|
|CMA CREF|Binary|reflectivity / dBZ|6 × 201 × 201，360 s|
|DPC SRI|GeoTIFF|rain_rate / mm h-1|6 × 256 × 256，300 s|
|DMI fullRange|ODIM HDF5|dbz / dBZ|3 × 896 × 655，600 s|
|ArcoDataHub OPERA + Italy DPC VMI|本地 Zarr v2 / v3|vmi / dBZ|3 帧，300 s|
|GPM IMERG Final|bkr 镜像的本地 Zarr v3|rain_rate / mm h-1|6 × 150 × 200，1800 s|
|GOES-19 ABI L1b RadM1|M6 NetCDF|radiance_C02、radiance_C13、radiance_C15|1 次扫描，500 m 和 2 km 两套网格|

DMI、IMERG 和 GOES 是本地预览读取器，使用同一条 `python -m adapters` 命令。可用 `adapter_ids(include_local=True)` 查看，尚未注册到 Atlas，也不会显示在应用的公开目录。DMI 配置见 [dmi.yaml](dmi.yaml)。CMA 和 DPC 沿用原有入口，按雷达说明启用 Zarr 导出。

## ArcoDataHub VMI · [示例配置](arco.yaml)

在仓库根目录运行。使用已下载的 OPERA + Italy DPC VMI 数据及 [读取器依赖](../../../adapters/mlcast_opera_plus_it_vmi/requirements.txt)。将示例路径、末帧 UTC 时间、帧数和经纬度范围改为实际值。输入为合并元数据的 Zarr，包含 vmi(time,y,x)、米制坐标和带 crs_wkt 的 crs。示例每 5 分钟一帧，不联网、不调用模型。

```sh
python -m adapters --config docs/guides/data-reader/arco.yaml --data-root demo_data
python docs/guides/radar-exchange/validate.py observations runs/arco/observations.zarr
```

输出按所选时间与区域保留原生投影，不插值。矩形裁剪中范围外像元和缺测码 −9999 写为 NaN，覆盖内无回波保留 −9998，并记录 undetect_value。重复运行请用 --output-zarr 指定新目录。只读旧请求时不指定输出，仍返回 DataBundle。

## 卫星样例复现

在仓库根目录运行。使用 Python 3.12 和 [依赖清单](../radar-exchange/requirements.txt)。在数据根目录下放置 gpm_final.zarr 和三份 OR_ABI-L1b-RadM1-M6C*_G19_*.nc 文件。本机测试用的根目录是 runs。每次指定新输出目录。

```powershell
$root = (Resolve-Path runs).Path
$out = "runs/demo-" + [guid]::NewGuid()
foreach ($name in "imerg","goes") {
    $store = "$out/$name/observations.zarr"
    python -m adapters --config "docs/guides/data-reader/$name.yaml" --data-root $root --output-zarr $store
    if ($LASTEXITCODE) { throw "Reader failed" }
    python docs/guides/radar-exchange/validate.py observations $store
    if ($LASTEXITCODE) { throw "Validation failed" }
}
$env:NIB_SAT_ROOT = $root
python -m unittest -v tests.test_satellite_exchange tests.test_radar_observations
```

### IMERG · [示例配置](imerg.yaml)

initial_time 选最后一个区间的起点。00:00 至 02:30 UTC 六个时刻覆盖 00:00 至 03:00。time_bounds(time,nv) 记录每个半小时区间，cell_methods 为 time: mean。半小时雨量等于该帧平均雨强乘以 0.5 小时。保留零雨强。缺少请求的数据块会报错。

仅匹配已测试的 Source Cooperative bkr 镜像布局，包括按帧分块的 precipitation(time,latitude,longitude)。镜像版本及大地基准未核实。示例暂用 WGS 84，并在 crs_status 标注假设。统计方式和时间边界按产品定义补充。NASA 原始 HDF5 需另配读取器。

### GOES-19 · [示例配置](goes.yaml)

initial_time 使用文件名对应的 UTC 扫描开始时间，精确到 0.1 秒。该时刻仅用于分组。每个通道的 observation_time_Cxx 记录原始 t 中点，关联 time_bounds_Cxx(time,nv)，精确到微秒。通道属性含 channel_id、wavelength_um、源单位和 cell_methods。共同的 crs 描述 geostationary 投影。

C02 使用 y_500m、x_500m，C13 和 C15 共用 y_2km、x_2km。经纬度分别保存，每套网格独立，未插值。当前按完整 M1 区域读取，要求所有通道齐全。配置的 60 秒是名义间隔，仅验证了单次扫描。连续扫描存在时间抖动或移动网格时需要另行验证。

## 发布前

确认样例基准和产品版本，补齐 Atlas 注册与公开数据授权核对。脚本和 YAML 可供审查，原始观测、权重及本地生成结果均不加入 Git。
