"use strict";

// The Handler supplies supported routes. Installed images and local paths
// remain runtime state, never catalog entries.
function createCatalog(options) {
  if (!Array.isArray(options?.data) || !options.data.length) throw new Error("No supported data resources are configured.");
  const sources = new Map(), models = new Map();
  for (const data of options.data) {
    if (!data.id || sources.has(data.id) || !Array.isArray(data.models)) throw new Error("Invalid catalog resource.");
    sources.set(data.id, data);
    for (const model of data.models) {
      if (!model.id) throw new Error("Missing model ID.");
      if (!models.has(model.id)) models.set(model.id, []);
      models.get(model.id).push({data, model});
    }
  }
  for (const routes of models.values()) {
    routes.sort((a,b) => Number(Boolean(a.model.profile)) - Number(Boolean(b.model.profile)));
  }
  return {
    options, models, sources,
    check(order) {
      const data = sources.get(order.data_id);
      if (!data) throw new Error("Unknown data resource: " + order.data_id);
      for (const id of order.models) {
        if (!models.get(id)?.some(route => route.data === data)) throw new Error(id + " is unavailable for " + data.id + ".");
      }
    }
  };
}

async function loadLocalCatalog(request) {
  return createCatalog(await request("/v1/order-options?catalog=1", {signal:AbortSignal.timeout(10000)}));
}

// Keep the v1 order wire format behind the pipeline operations.
function pipelineStore(request) {
  const root = "/v1/orders";
  const path = id => root + "/" + encodeURIComponent(id);
  return {
    list: () => request(root),
    get: id => request(path(id)),
    remove: id => request(path(id), {method:"DELETE"}),
    save(order, selected, validateOnly) {
      const body = {order};
      if (selected) body.revision = selected.revision;
      const url = validateOnly ? root + "/validate" : selected ? path(selected.order_id) : root;
      return request(url, {method:validateOnly || !selected ? "POST" : "PATCH",
        headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
    }
  };
}

// A review captures one execution. Retry an uncertain submission with the same key.
function executionQueue(request) {
  const attempts = new Map();
  let reviewed;
  return {
    review(order, catalog) {
      catalog.check(order);
      reviewed = JSON.stringify({order});
    },
    async submit(order, catalog) {
      catalog.check(order);
      const payload = JSON.stringify({order});
      if (payload !== reviewed) throw new Error("Pipeline changed. Review the updated settings before running.");
      if (!attempts.has(payload)) attempts.set(payload, "desktop:" + crypto.randomUUID());
      const job = await request("/v1/jobs", {
        method:"POST", body:payload, signal:AbortSignal.timeout(30000),
        headers:{"Content-Type":"application/json", "Idempotency-Key":attempts.get(payload)}
      });
      if (!job?.id) throw new Error("The Handler did not return a run ID.");
      attempts.delete(payload);
      reviewed = undefined;
      return job;
    }
  };
}

// Cache only the Handler's public order options, never machine settings or jobs.
const catalogKey = "nib.catalog.v1";
function catalogSnapshot(catalog, timestamp) {
  const {options} = catalog;
  if (!Number.isFinite(timestamp) || timestamp <= 0 ||
      !Array.isArray(options.methods) || !Number.isInteger(options.max_batch_samples) ||
      options.max_batch_samples < 1 || options.data.some(d => !d.fixed || !d.verification || typeof d.name !== "string" ||
        d.models.some(m => typeof m.name !== "string"))) {
    throw new Error("Incomplete local catalog.");
  }
  return {...catalog, timestamp};
}

async function refreshCatalog(request, storage, now = Date.now) {
  let snapshot;
  try {
    snapshot = catalogSnapshot(await loadLocalCatalog(request), now());
  } catch (error) {
    let cached;
    try {
      const entry = JSON.parse(storage().getItem(catalogKey));
      cached = catalogSnapshot(createCatalog(entry.options), entry.timestamp);
    } catch {
      throw new Error("No usable catalog cache. " + error.message);
    }
    return {...cached, fallback:true, warning:error.message};
  }
  try {
    storage().setItem(catalogKey, JSON.stringify({timestamp:snapshot.timestamp, options:snapshot.options}));
  } catch {
    snapshot.warning = "Could not save this catalog locally.";
  }
  return snapshot;
}

function copyPipeline(order, ids) {
  const draft = structuredClone(order);
  const base = order.order_id.slice(0, 48);
  let name = base + "-copy";
  for (let i=2; ids.has(name); i++) name = base + "-copy-" + i;
  draft.order_id = name;
  return draft;
}
