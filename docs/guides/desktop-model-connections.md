# Desktop model connections v1

Local proposal for NiB Hub maintainers. Public Atlas registration is separate.

## Model identity and routes

Group the catalog by stable model ID. Keep the primary runtime.yaml, container and weight digest in the original model directory. Declare optional connections there. See adapters/dpc_sri_geotiff/irene/runtime.yaml. Each entry requires data_id, profile, product_id, unit, image and notice. A local build may specify context and dockerfile. The loader rejects unknown readers, duplicate routes and verification unit mismatches. Each route inherits the model weights and mount policy. It supplies its own image entrypoint. A match on units alone never enables a new dataset.

## Container contract

Use the registered RuntimeDataAdapter and NiB StoredFields. Read only the context for inference. Validate variable, units, grid CRS and axis order, cadence, masks, shape and issue time. Reject unsupported inputs. Use read-only inputs and verified weights, disabled networking during prediction and a writable run directory. Publish a Forecast with explicit UTC valid times, positive leads, grid, masks, units and optional ensemble axis through add_forecast. Record the conversion profile, limitations and provenance. Never create missing future observations.

## CMA echo profile

Select CMA Radar and IRENE ConvGRU. The Desktop v3 reader maps the geographic 0.01 degree CREF mosaic directly to a 384 by 384 LAEA grid with 1 km spacing. Six scans end at issue time. Positive reflectivity is mapped to a rain-rate proxy using Z = 200 R^1.6. Zero is treated as no echo. The bridge interpolates the past 25 minutes to five-minute samples and calls the pinned upstream CPU runtime with its original weights and a regional grid. It interpolates rain rates back to six-minute intervals through 60 minutes and applies the inverse relation. Four members are retained. The existing deterministic diagnostics use member zero. A mixed run retains a separate 1 km context for IRENE and returns area-averaged rain rate on the common 3 km grid before conversion to dBZ. No extrapolation beyond one hour.

This is an experimental proxy for composite reflectivity. Verify on held-out local events and calibrate or fine-tune before operational use. The native DPC route remains available.

## Release checks

Build the reader and bridge from the same revision. Exercise native and adapted routes, missing inputs, offline weight validation, UTC alignment, masks, map rendering and verification. A new grid profile or platform may require reader and Handler support. Register validated product IDs and contracts in Atlas through the existing contribution process before any public Hub release.
