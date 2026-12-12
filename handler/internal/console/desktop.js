"use strict";

const desktopModelStates = new Map();
const desktopModelPending = new Set();
const desktopForecastAttempts = new Map();
let desktopModelStatusPromise = null;
let forecastFolderGeneration = 0;
let foregroundRun = null;
let resultView = "map";
let resultFrameURL = "";
let resultFrameLoaded = false;
let resultLogGeneration = 0;
let resultLogId = "";
let resultLogSignature = "";
let forecastFolderBusy = false;

function desktopDetails(title, nodes, options = {}) {
  const details = el("details");
  details.className = "workflow-details";
  details.open = Boolean(options.open);
  details.append(el("summary", title));
  if (options.id) details.id = options.id;
  nodes[0].before(details);
  details.append(...nodes);
  return details;
}

function initDesktopWorkflow() {
  initDesktopWorkspace();
  $("orders-intro").hidden = true;
  $("import").querySelector("h2").textContent = "Workflow library";
  $("new-order").textContent = "New workflow";
  $("orders-view").querySelector("h2").textContent = "Saved workflows";
  $("forecast-data-folder").hidden = $("forecast-model-readiness").hidden = false;
  $("desktop-run-summary").hidden = $("run-forecast").hidden = $("desktop-back-results").hidden = false;
  $("editor-action-title").textContent = "Workflow actions";
  $("run-forecast").textContent = "Review & run";
  const actions = $("order-form").querySelector(".editor-footer .editor-actions");
  actions.prepend($("validate-order"), $("save-defaults"), $("preflight-order"));
  const fields = $("order-form").querySelector(".editor-scroll");
  fields.before(actions.parentElement, $("desktop-run-summary"), $("editor-status"), $("editor-error"), $("preflight-status"), $("preflight-checks"));
  $("close-order").textContent = "Close workflow";
  $("save-defaults").classList.replace("primary", "secondary");
  $("save-defaults").textContent = "Save workflow";
  $("save-defaults").type = "button";
  $("save-defaults").addEventListener("click", () => submitOrder(false));
  $("start-selected").classList.add("desktop-legacy");
  $("management-title").textContent = "Local preferences";
  $("management").querySelector(".page-intro p").textContent = "Manage observation folders and the local runtime.";

  desktopDetails("More: import YAML or Hub selection", [$("import-options")]);
  desktopDetails("Model information", [$("model-parameters")]);
  $("forecast-more-host").append(desktopDetails("Advanced settings", [
    $("order-id-field"), $("order-diagnostics-heading"), $("order-diagnostics"),
    $("saved-order-actions"), $("editor-revision")
  ]));
  $("forecast-choose-folder").addEventListener("click", chooseForecastFolder);
  $("order-form").addEventListener("change", syncDesktopForecastSummary);
  $("order-form").addEventListener("input", syncDesktopForecastSummary);
  $("forecast-compare").addEventListener("change", () => {
    if (!$("forecast-compare").checked) {
      const inputs = $("order-models").querySelectorAll('input[name="inference-models"]:checked');
      [...inputs].slice(1).forEach(input => { input.checked = false; });
      syncDiagnosticModels();
    }
  });
  $("order-models").addEventListener("change", event => {
    if (event.target.name !== "inference-models" || $("forecast-compare").checked || !event.target.checked) return;
    for (const input of $("order-models").querySelectorAll('input[name="inference-models"]')) {
      if (input !== event.target) input.checked = false;
    }
    syncDiagnosticModels();
    syncDesktopForecastSummary();
  });

  const systems = desktopDetails("System and troubleshooting", [$("image-settings"), $("handler-controls")], { id: "system-settings" });
  const advanced = el("a", "Scheduled forecasts");
  advanced.className = "secondary";
  advanced.href = "#triggers";
  systems.append(advanced);
  $("management").append(systems);
  desktopDetails("Advanced run details", [
    $("run-meta"), $("repeat-inference"), $("repeat-status"),
    $("run-config").parentElement, $("run-history")
  ]);
  const diagnostics = desktopDetails("Diagnostics settings", [
    $("diagnostic-settings-title"), $("diagnostic-settings-hint"),
    $("run-diagnostics-form"), $("run-diagnostics-status")
  ], { id: "desktop-run-diagnostics-details" });
  $("desktop-result-diagnostics").addEventListener("click", () => {
    diagnostics.open = true;
    diagnostics.querySelector("summary").focus();
    diagnostics.scrollIntoView({ block: "nearest" });
  });
  for (const button of $("desktop-run-result").querySelectorAll("[data-result-view]")) {
    button.addEventListener("click", () => {
      resultView = button.dataset.resultView;
      paintDesktopResult();
    });
  }
  $("desktop-calculate-metrics").addEventListener("click", calculateDesktopMetrics);
  $("desktop-metric-parameters").addEventListener("submit", event => event.preventDefault());
  $("desktop-cycle-select").addEventListener("change", event => {
    const cycle = desktopCycles[Number(event.target.value)];
    if (cycle) void selectDesktopCycle(cycle, currentPage);
  });
  $("desktop-result-frame").addEventListener("load", () => {
    if (!resultFrameURL) return;
    resultFrameLoaded = true;
    paintDesktopResult();
  });
}

const workspaceNavigation = [
  ["Workspace", [
    ["dashboard", "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"],
    ["orders", "M3 3h6v6H3zM15 15h6v6h-6zM6 9v9h9M10 6h8v9"],
    ["history", "M7 3h10v3H7zM5 5H3v16h18V5h-2M7 10h10M7 15h10"],
    ["visualization", "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16"],
    ["verification", "M3 3v18h18M7 15l4-5 4 3 6-7"]
  ]],
  ["Resources", [
    ["data", "M3 7h7l2 2h9v11H3zM3 7V4h8l2 2h7v3"],
    ["models", "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10"]
  ]],
  ["System", [
    ["triggers", "m13 2-10 12h8l-1 8 11-13h-8z"],
    ["settings", "M4 5h16M4 12h16M4 19h16M8 3v4M15 10v4M10 17v4"]
  ]]
];
const desktopRunFilters = ["status", "model", "from", "through"];
let desktopDemo = false;

function initDesktopWorkspace() {
  for (const [heading, pages] of workspaceNavigation) {
    const group = el("div");
    group.className = "nav-section";
    const label = el("p", heading);
    label.className = "nav-section-title";
    group.append(label);
    for (const [page, path] of pages) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.6");
      const stroke = document.createElementNS(svg.namespaceURI, "path");
      stroke.setAttribute("d", path);
      svg.append(stroke);
      const name = desktopTitles[page] || "Settings";
      const link = el("a");
      link.className = "nav-item";
      link.href = "#" + page;
      link.title = name;
      link.setAttribute("aria-label", name);
      const text = el("span", name);
      text.className = "nav-label";
      link.append(svg, text);
      group.append(link);
    }
    $("desktop-nav").append(group);
  }
  const collapse = $("collapse-rail");
  collapse.hidden = false;
  const railState = collapsed => {
    document.body.toggleAttribute("data-rail-collapsed", collapsed);
    collapse.textContent = collapsed ? "»" : "Collapse sidebar";
    collapse.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
    collapse.setAttribute("aria-label", collapse.title);
    collapse.setAttribute("aria-expanded", String(!collapsed));
  };
  railState(false);
  collapse.onclick = () => railState(collapse.getAttribute("aria-expanded") === "true");

  const workspace = el("div");
  workspace.id = "phase-workflows";
  workspace.hidden = true;
  const library = el("div");
  const topology = el("section");
  topology.id = "phase-topology";
  topology.className = "panel";
  const flow = el("ol");
  flow.id = "phase-flow";
  flow.className = "phase-flow";
  topology.append(el("h2", "Workflow topology"), flow);
  const configuration = el("div");
  configuration.id = "phase-config";
  const empty = el("section");
  empty.id = "phase-config-empty";
  empty.className = "panel";
  empty.append(el("h2", "Configuration"), el("p", "Create or open a workflow to configure it."));
  $("import").before(workspace);
  library.append($("import"), $("orders-view"));
  const demoStatus = el("p");
  demoStatus.id = "phase-demo-status";
  demoStatus.className = "muted";
  demoStatus.setAttribute("role", "status");
  demoStatus.hidden = true;
  $("editor-title").parentElement.after(demoStatus);
  configuration.append(empty, $("order-editor"));
  workspace.append(library, topology, configuration);
  $("order-editor").addEventListener("close", () => {
    if (!$("order-editor").open) paintWorkflowTopology();
  });

  const review = $("phase-run-review");
  review.addEventListener("close", () => {
    if (review.returnValue === "run" && currentPage === "orders" && $("order-editor").open) void runDesktopForecast();
  });

  for (const filter of desktopRunFilters) {
    $("phase-run-" + filter).addEventListener("change", () => {
      runOffset = 0;
      void loadRuns();
    });
  }
  const cancelNote = el("p", "Cancellation unavailable in Phase 1. The Handler has no safe per-run cancel API.");
  cancelNote.className = "muted phase-capabilities";
  cancelNote.id = "phase-cancel-note";
  $("run-stage-timeline").after(cancelNote);
}

function routeDesktopWorkspace() {
  $("phase-workflows").hidden = currentPage !== "orders";
  $("phase-run-filters").hidden = currentPage !== "history";
  if (currentPage === "orders") paintWorkflowTopology();
}

function paintWorkflowTopology(data, windows = [], models = []) {
  const open = $("order-editor").open;
  $("phase-config-empty").hidden = open;
  if (!open) {
    const none = el("li", "Create or open a workflow to preview its steps.");
    $("phase-flow").replaceChildren(none);
    return;
  }
  const node = (name, detail) => {
    const box = el("div"); box.className = "phase-node";
    box.append(el("strong", name), el("div", detail));
    return box;
  };
  const branches = el("div");
  branches.className = "phase-models";
  branches.append(...(models.length ? models.map(name => node(name, "Forecast model")) : [node("Forecast models", "Choose a compatible model")]));
  const diagnostics = ["visualization", "verification"].filter(kind => $("defaults-" + kind)?.checked);
  const steps = [
    node("Data", data?.name || "Choose a data source"),
    node("Prepare", windows.length ? windows.length + " selected " + (windows.length === 1 ? "window" : "windows") : "Choose sample windows"),
    branches,
    node("Diagnostics", diagnostics.map(kind => kind === "visualization" ? "Visualise" : "Verification").join(" · ") || "No diagnostics selected")
  ];
  $("phase-flow").replaceChildren(...steps.map(step => {
    const item = el("li");
    item.append(step);
    return item;
  }));
}

function startDesktopDemo() {
  if (!discardDraft()) return;
  const data = orderOptions?.data.find(item => item.id === "cma_radar");
  const model = data?.models.find(item => item.id === "nowcastnet");
  if (!model) {
    showActionError("Demo unavailable. This Handler does not advertise the CMA Radar NowcastNet model.");
    return;
  }
  resumeOrderEditor = false;
  showOrder(null, {data_id: data.id, models: [model.id], visualization: {}}, {demo: true});
  $("forecast-choose-folder").focus();
}

function reviewDesktopForecast() {
  if (editorBusy || forecastFolderBusy) return;
  try {
    if (!readOrder()) return;
    $("editor-error").replaceChildren();
    const review = $("phase-run-review");
    if (review.open) return;
    review.returnValue = "";
    $("phase-review-summary").textContent = $("desktop-run-summary").textContent;
    review.showModal();
  } catch (cause) {
    $("editor-error").replaceChildren(noteBlock(cause.message));
  }
}

async function loadDesktopOverviewResources() {
  const [orders, settings] = await Promise.allSettled([api("/v1/orders"), api("/v1/settings")]);
  if (currentPage !== "dashboard") return;
  const recent = $("recent-workflows");
  const saved = orders.status === "fulfilled" ? (orders.value.orders || []).filter(order => order.source === "saved") : [];
  if (saved.length) {
    const list = el("ul");
    saved.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    for (const workflow of saved.slice(0, 5)) {
      const id = workflow.order_id || workflow.package_id;
      const link = el("a", id);
      link.href = "#orders/edit/" + encodeURIComponent(id);
      const item = el("li"); item.append(link); list.append(item);
    }
    recent.replaceChildren(list);
  } else {
    recent.textContent = orders.status === "fulfilled" ? "No saved workflows." : "Could not read saved workflows.";
  }
  const roots = $("overview-roots");
  if (settings.status !== "fulfilled") {
    roots.textContent = "Could not read observation settings.";
    return;
  }
  const count = Object.values(settings.value.data_roots || {}).filter(Boolean).length;
  roots.textContent = count ? count + (count === 1 ? " local folder configured." : " local folders configured.") : "No observation folders configured.";
}

function paintDesktopLatest(product) {
  const link = $("latest-product-link");
  link.hidden = !product?.run_id;
  if (link.hidden) link.removeAttribute("href");
  else link.href = "#visualization/run/" + encodeURIComponent(product.run_id);
  const valid = product?.valid_time;
  $("latest-product-hint").textContent = valid
    ? product.model + " · valid " + valid.replace("T", " ").replace(/Z$/, " UTC")
    : "No saved forecast product with a recorded valid time.";
}

function paintDesktopModelFilter(data) {
  const select = $("phase-run-model");
  const previous = select.value;
  const models = new Map(data.flatMap(dataset => dataset.models.map(model => [model.id, model.name || model.id])));
  const options = [...models].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => {
    const option = el("option", name);
    option.value = id;
    return option;
  });
  const all = el("option", "Any model");
  all.value = "";
  select.replaceChildren(all, ...options);
  select.value = models.has(previous) ? previous : "";
}

function applyDesktopRunFilters(query) {
  if (currentPage !== "history") return;
  for (const filter of desktopRunFilters) {
    const value = $("phase-run-" + filter).value;
    if (value) query.set(filter, value);
  }
}

function forecastID() {
  return "forecast-" + new Date().toISOString().slice(0, 10) + "-" + crypto.randomUUID().slice(0, 8);
}

function syncDesktopForecastSummary() {
  if (!desktopMode) return;
  const data = orderOptions?.data.find(item => item.id === $("order-data").value);
  const windows = checked("sample-start");
  const models = checked("inference-models");
  const modelNames = models.map(id => data?.models.find(model => model.id === id)?.name || id);
  const region = data?.region ? $("order-lon").value + "°E, " + $("order-lat").value + "°N" : "";
  $("desktop-run-summary").textContent = [
    data?.name, $("order-event").value,
    windows.length ? windows.length + (windows.length === 1 ? " window" : " windows") : "Choose a window",
    modelNames.length ? modelNames.join(", ") : "Choose a model", region
  ].filter(Boolean).join(" · ");
  paintWorkflowTopology(data, windows, modelNames);
}

function paintForecastFolder(path) {
  $("forecast-folder-path").textContent = path || "No folder selected";
  $("forecast-choose-folder").textContent = path ? "Change folder…" : "Choose folder…";
}

async function loadDesktopForecastData(order) {
  const dataId = $("order-data").value;
  const generation = ++forecastFolderGeneration;
  ++sampleWindowsGeneration;
  paintForecastFolder("");
  $("order-event").replaceChildren();
  $("order-starts").replaceChildren();
  $("sample-count").textContent = "";
  $("forecast-folder-status").textContent = "Checking observation folder…";
  try {
    const settings = await api("/v1/settings");
    if (generation !== forecastFolderGeneration || dataId !== $("order-data").value) return;
    const path = settings.data_roots?.[dataId];
    paintForecastFolder(path);
    $("forecast-folder-status").textContent = path ? "" : "Choose a folder to load available dates and windows.";
    if (path || order?.sample_starts?.length) await loadSampleWindows(order);
    else {
      $("event-hint").textContent = "Select an observation folder first.";
      $("sample-hint").textContent = "";
    }
  } catch (cause) {
    if (generation === forecastFolderGeneration) {
      $("forecast-folder-status").textContent = "Could not check the folder: " + cause.message;
    }
  }
  syncDesktopForecastSummary();
}

async function chooseForecastFolder() {
  const dataId = $("order-data").value;
  if (!dataId || forecastFolderBusy || editorBusy) return;
  if (settingsBusy || imageSettingsDirty || dataSettingsDirty) {
    $("forecast-folder-status").textContent = "Finish the pending changes in Settings first.";
    return;
  }
  forecastFolderBusy = true;
  $("forecast-choose-folder").disabled = true;
  try {
    const path = await window.nibDesktop.chooseFolder();
    if (!path || dataId !== $("order-data").value || !$("order-editor").open) return;
    const kept = { event_id: $("order-event").value, sample_starts: checked("sample-start") };
    $("forecast-folder-status").textContent = "Saving observation folder…";
    const settings = await api("/v1/settings", jsonRequest("PATCH", { data_id: dataId, data_root: path }));
    settingsCache = null;
    if (dataId !== $("order-data").value || !$("order-editor").open) return;
    ++forecastFolderGeneration;
    paintForecastFolder(settings.data_roots?.[dataId] || path);
    $("forecast-folder-status").textContent = "Folder saved.";
    markOrderDirty();
    await loadSampleWindows(kept);
  } catch (cause) {
    $("forecast-folder-status").textContent = "Could not use this folder: " + cause.message;
  } finally {
    forecastFolderBusy = false;
    $("forecast-choose-folder").disabled = false;
    syncDesktopForecastSummary();
  }
}

function configureDesktopModel(data, model) {
  if (!discardDraft()) return;
  resumeOrderEditor = false;
  modelDraft = { data_id: data.id, models: [model.id], visualization: {} };
  location.hash = "#orders/new";
}

function modelKey(dataId, id) {
  return dataId + "/" + id;
}

function modelControls(dataId, id, name) {
  const line = el("div");
  line.className = "model-line";
  line.dataset.modelKey = modelKey(dataId, id);
  if (name) line.append(el("strong", name));
  const badge = el("span", "Checking…");
  badge.className = "badge badge--neutral model-badge";
  const action = el("button", "Prepare model");
  action.className = "secondary table-button";
  action.type = "button";
  action.hidden = true;
  action.addEventListener("click", () => {
    const state = desktopModelStates.get(line.dataset.modelKey);
    if (state?.state === "needs_weights") chooseModelWeight(dataId, id);
    else void prepareDesktopModel(dataId, id);
  });
  const message = el("p");
  message.className = "muted";
  message.hidden = true;
  line.append(badge, action, message);
  return line;
}

function paintModelStates() {
  for (const row of document.querySelectorAll("[data-model-key]")) {
    const key = row.dataset.modelKey;
    const item = desktopModelStates.get(key);
    const active = desktopModelPending.has(key);
    const [badge, action, message] = [row.querySelector(".model-badge"), row.querySelector("button"), row.querySelector("p")];
    const state = active ? "preparing" : item?.state || "unknown";
    const labels = { unknown: "Status unknown", unavailable: "Docker unavailable", installable: "Available to install",
      preparing: "Preparing…", ready: "Ready", needs_weights: "Weight file needed" };
    badge.textContent = labels[state];
    badge.className = "badge model-badge badge--" + (state === "ready" ? "success" : state === "needs_weights" ? "warning" : "neutral");
    action.hidden = !["installable", "needs_weights"].includes(state);
    action.disabled = desktopModelPending.size > 0 || (state === "installable" && dockerReady === false);
    action.textContent = state === "needs_weights" ? "Import weight…" : "Prepare model";
    message.textContent = item?.message || "";
    message.hidden = !message.textContent || (state === "preparing" && !item?.message);
  }
  const total = orderOptions?.data.reduce((count, data) => count + data.models.length, 0);
  if (total !== undefined) {
    const ready = [...desktopModelStates.values()].filter(item => item.state === "ready").length;
    $("desktop-model-count").textContent = desktopModelStates.size ? ready + " ready / " + total + " in catalog" : total + " in catalog";
  }
}

function loadDesktopModelStatus() {
  if (desktopModelStatusPromise) return desktopModelStatusPromise;
  desktopModelStatusPromise = api("/v1/models/status", { signal: AbortSignal.timeout(15000) }).then(response => {
    desktopModelStates.clear();
    for (const model of response.models || []) desktopModelStates.set(modelKey(model.data_id, model.id), model);
  }).catch(cause => {
    if (currentPage === "models") $("model-hub-status").textContent = "Could not check local model status: " + cause.message;
    for (const model of desktopModelStates.values()) Object.assign(model, { state: "unknown" });
  }).finally(() => {
    desktopModelStatusPromise = null;
    paintModelStates();
  });
  return desktopModelStatusPromise;
}

function renderModelCatalog() {
  if (!orderOptions) return;
  $("model-hub-title").textContent = "Models by data source";
  $("model-hub-help").textContent = "Prepare models for local use, or open one in a new forecast.";
  const groups = [];
  for (const data of orderOptions.data) {
    if (!data.models.length) continue;
    const group = el("section");
    group.className = "catalog-group";
    group.append(el("h3", data.name || data.id));
    for (const model of data.models) {
      const row = modelControls(data.id, model.id, model.name || model.id);
      const configure = el("button", "Use in forecast");
      configure.type = "button";
      configure.className = "secondary table-button";
      configure.addEventListener("click", () => configureDesktopModel(data, model));
      row.querySelector("p").before(configure);
      group.append(row);
    }
    groups.push(group);
  }
  for (const model of orderOptions.desktop_unavailable_models || []) {
    const group = el("section");
    group.className = "catalog-group";
    group.append(el("h3", model.dataset));
    const row = el("div");
    row.className = "model-line";
    const badge = el("span", "Workflow unavailable");
    badge.className = "badge badge--warning model-badge";
    const reason = el("p", model.reason);
    reason.className = "muted";
    row.append(el("strong", model.name), badge, reason);
    group.append(row);
    groups.push(group);
  }
  $("model-hub-status").textContent = groups.length ? "" : "No compatible models are available.";
  $("model-catalog").replaceChildren(...groups);
  paintModelStates();
}

function showDesktopForecastModels(data, selected) {
  const holder = $("forecast-model-readiness");
  const choices = [...$("order-models").querySelector(".choice-list").querySelectorAll('input[name="inference-models"]')];
  holder.replaceChildren(...data.models.map(model => {
    const line = modelControls(data.id, model.id);
    const label = choices.find(input => input.value === model.id)?.closest(".check-field");
    if (label) line.prepend(label);
    return line;
  }));
  $("forecast-compare-control").hidden = data.models.length < 2;
  $("forecast-compare").checked = selected.length > 1;
  paintModelStates();
  void loadDesktopModelStatus();
}

async function prepareDesktopModel(dataId, id) {
  const key = modelKey(dataId, id);
  if (desktopModelPending.size) return;
  desktopModelPending.add(key);
  paintModelStates();
  try {
    let snapshot = await api("/v1/resources/prepare", jsonRequest("POST", { data_id: dataId, models: [id], skip_diagnostics: true }));
    const endpoint = "/v1/resources?data_id=" + encodeURIComponent(dataId);
    while (snapshot.execution?.items?.some(item => item.status === "preparing")) {
      await new Promise(resolve => setTimeout(resolve, 1100));
      snapshot = await api(endpoint, { signal: AbortSignal.timeout(10000) });
    }
    const failure = snapshot.execution?.items?.find(item => item.status === "failed");
    await loadDesktopModelStatus();
    if (failure) {
      const state = desktopModelStates.get(key);
      desktopModelStates.set(key, { ...state, message: failure.message });
    } else if (!snapshot.execution?.items?.some(item => item.kind === "weight" && item.id === id)) {
      const state = desktopModelStates.get(key);
      desktopModelStates.set(key, { ...state, message: "Another preparation finished. Check this model and try again." });
    }
  } catch (cause) {
    const state = desktopModelStates.get(key);
    desktopModelStates.set(key, { ...state, message: "Could not prepare this model: " + cause.message });
  } finally {
    desktopModelPending.delete(key);
    paintModelStates();
  }
}

function chooseModelWeight(dataId, id) {
  const key = modelKey(dataId, id);
  if (desktopModelPending.size) return;
  const input = el("input");
  input.type = "file";
  input.hidden = true;
  // Keep the file input inside the active modal so native focus is permitted.
  ($("order-editor").open ? $("order-editor") : document.body).append(input);
  input.addEventListener("cancel", () => input.remove(), { once: true });
  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.remove();
    if (!file || desktopModelPending.size) return;
    desktopModelPending.add(key);
    const state = desktopModelStates.get(key);
    desktopModelStates.set(key, { ...state, message: "Importing and verifying " + file.name + "…" });
    paintModelStates();
    try {
      await api("/v1/models/" + encodeURIComponent(dataId) + "/" + encodeURIComponent(id) + "/weights", {
        method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file
      });
      await loadDesktopModelStatus();
    } catch (cause) {
      desktopModelStates.set(key, { ...state, message: "Could not import weight: " + cause.message });
    } finally {
      desktopModelPending.delete(key);
      paintModelStates();
    }
  }, { once: true });
  input.click();
}

async function runDesktopForecast() {
  if (editorBusy || forecastFolderBusy) return;
  const error = $("editor-error");
  error.replaceChildren();
  let payload;
  try {
    if (settingsBusy || imageSettingsDirty || dataSettingsDirty) throw new Error("Finish pending changes in Settings first.");
    if (desktopModelPending.size) throw new Error("Wait for model preparation to finish, then run the forecast.");
    if (dockerReady === false) throw new Error("Start Docker, then click Run forecast again.");
    const order = readOrder();
    if (!order) return;
    payload = JSON.stringify({ order });
    if (!desktopForecastAttempts.has(payload)) desktopForecastAttempts.set(payload, "desktop:" + crypto.randomUUID());
    editorBusy = true;
    syncEditorActions();
    $("run-forecast").textContent = "Submitting…";
    const job = await api("/v1/jobs", {
      method: "POST", body: payload,
      headers: { "Content-Type": "application/json", "Idempotency-Key": desktopForecastAttempts.get(payload) },
      signal: AbortSignal.timeout(30000)
    });
    if (!job?.id) throw new Error("The Handler did not return a run ID.");
    desktopForecastAttempts.delete(payload);
    editorDirty = false;
    resumeOrderEditor = false;
    runOrderFilter = "";
    runOffset = 0;
    $("order-editor").close();
    location.hash = "#history/run/" + encodeURIComponent(job.id);
  } catch (cause) {
    error.replaceChildren(noteBlock(cause.message + " Your forecast settings are still here."));
    $("run-forecast").focus();
  } finally {
    $("run-forecast").textContent = "Review & run";
    editorBusy = false;
    syncEditorActions();
  }
}

let desktopCycles = [];
let desktopCycle = null;
let desktopCycleGeneration = 0;

function isDesktopCyclePage(page) {
  return page === "visualization" || page === "verification";
}

function resetDesktopCycles() {
  ++desktopCycleGeneration;
  desktopCycles = [];
  desktopCycle = null;
  $("desktop-cycle-select").replaceChildren();
  $("desktop-cycle-select").disabled = true;
  $("desktop-cycle-status").textContent = "Loading available issue times…";
  $("desktop-metric-controls").hidden = true;
}

function sameDesktopCycle(a, b) {
  return a?.run_id === b?.run_id && a?.sample_id === b?.sample_id && a?.init_time === b?.init_time;
}

async function selectDesktopCycle(cycle, page) {
  desktopCycle = cycle;
  $("desktop-metric-controls").hidden = true;
  const previousView = resultView;
  const view = page === "verification" ? "metrics" : previousView === "comparison" ? "comparison" : "map";
  await openRun(cycle.run_id, view);
}

async function loadDesktopCycles(page) {
  const generation = ++desktopCycleGeneration;
  const view = page === "verification" ? "metrics" : "map";
  const status = $("desktop-cycle-status");
  const select = $("desktop-cycle-select");
  try {
    const cycles = await api("/v1/result-cycles?view=" + view + (view === "metrics" ? "&include_pending=1" : ""), {signal: AbortSignal.timeout(9000)});
    if (generation !== desktopCycleGeneration || currentPage !== page) return;
    desktopCycles = cycles;
    const preferredRun = location.hash.match(/\/run\/([A-Za-z0-9_-]+)/)?.[1];
    const chosen = cycles.find(cycle => sameDesktopCycle(cycle, desktopCycle))
      || cycles.find(cycle => cycle.run_id === preferredRun)
      || (view === "metrics" ? cycles.find(cycle => cycle.has_metrics) : null) || cycles[0];
    select.replaceChildren(...cycles.map((cycle, index) => {
      const option = el("option", cycle.init_time.replace("T"," ").replace(/Z$/, "") + " UTC · " + cycle.run_id + (view === "metrics" && !cycle.has_metrics ? " · Not calculated" : ""));
      option.value = String(index);
      return option;
    }));
    select.disabled = !chosen;
    if (!chosen) {
      status.textContent = view === "map" ? "No saved forecast maps are available." :
        "No saved verification is available. Open Runs and use Configure diagnostics on a run with stored forecasts to generate metrics.";
      $("run-inspector").hidden = true;
      return;
    }
    select.value = String(cycles.indexOf(chosen));
    status.textContent = "";
    if (!sameDesktopCycle(chosen, desktopCycle)) await selectDesktopCycle(chosen, page);
    else {
      desktopCycle = chosen;
      await loadRunDetail(chosen.run_id);
    }
  } catch (cause) {
    if (generation === desktopCycleGeneration && currentPage === page) {
      status.textContent = "Could not load saved issue times. " + cause.message;
    }
  }
}

const desktopMetricJobs = new Map();
let desktopMetricParametersRun = "";

function paintDesktopMetricControls(run) {
  const controls = $("desktop-metric-controls");
  controls.hidden = currentPage !== "verification";
  if (controls.hidden) return;
  const button = $("desktop-calculate-metrics");
  const status = $("desktop-metric-status");
  const methods = orderOptions?.methods || [];
  const data = orderOptions?.data.find(item => item.id === run.order?.data_id);
  const models = Object.keys(run.forecasts || {});
  const previous = desktopMetricJobs.get(run.id);
  const operation = (run.operations || []).find(item => item.id === previous?.id);
  const busy = previous?.submitting || (previous?.id && !operation) || runInFlight;
  const count = methods.length ? " " + methods.length : "";
  button.textContent = busy ? "Calculating metrics…" : "Calculate all" + count + " metrics";
  button.disabled = Boolean(busy || !data || !models.length || !methods.length);
  if (data && desktopMetricParametersRun !== run.id) {
    desktopMetricParametersRun = run.id;
    const current = run.order.verification;
    const {level_min: min, level_max: max, unit} = data.verification;
    $("desktop-metric-parameters").replaceChildren(
      tokenField({id: "desktop-metric-levels", title: "Thresholds (" + unit + ")",
        values: current?.levels?.length ? current.levels : defaultLevels(data),
        min, max, integers: false, hint: "Used for categorical metrics and FSS."}),
      tokenField({id: "desktop-metric-windows", title: "FSS half-window sizes (cells)",
        values: current?.half_windows?.length ? current.half_windows : [0, 2],
        min: 0, max: 16, integers: true, hint: "Used for Fractions Skill Score."})
    );
  }
  $("desktop-metric-settings").hidden = !data;
  status.textContent = previous?.error || operation?.error ||
    (busy ? "NiB is verifying the saved forecasts for this run." :
      !data || !models.length ? "Calculation requires saved forecasts and a supported frozen order." :
      operation?.status === "succeeded" ? "Verification finished." :
      "Calculate the full NiB metric set from saved forecasts and observations. For a batch run, this calculates metrics for every saved cycle in that run.");
  if (operation && !busy && !previous?.refreshed) {
    previous.refreshed = true;
    if (["succeeded", "partial"].includes(operation.status)) setTimeout(refresh, 0);
  }
}

async function calculateDesktopMetrics() {
  const run = foregroundRun;
  const button = $("desktop-calculate-metrics");
  if (!run || currentPage !== "verification" || button.disabled) return;
  const job = {submitting: true};
  desktopMetricJobs.set(run.id, job);
  try {
    const levels = numberList("desktop-metric-levels", false);
    const halfWindows = numberList("desktop-metric-windows", true);
    if (!levels?.length || !halfWindows?.length) throw new Error("Choose at least one threshold and one FSS half-window size.");
    paintDesktopMetricControls(run);
    const operation = await api("/v1/runs/" + encodeURIComponent(run.id) + "/diagnostics", jsonRequest("POST", {
      verification: {models: Object.keys(run.forecasts), methods: orderOptions.methods, levels, half_windows: halfWindows}
    }));
    job.id = operation.id;
  } catch (error) {
    job.error = error.message;
  } finally {
    job.submitting = false;
    if (selectedRunId === run.id && currentPage === "verification") {
      paintDesktopMetricControls(run);
      void loadRunDetail(run.id);
    }
  }
}

let comparisonRequest;
let comparisonRun = "";
let disposeComparison;

function closeDesktopComparison() {
  comparisonRequest?.abort();
  comparisonRequest = undefined;
  disposeComparison?.();
  disposeComparison = undefined;
  comparisonRun = "";
  $("desktop-comparison").hidden = true;
}

async function openDesktopComparison(runID) {
  if (comparisonRun === runID) return;
  closeDesktopComparison();
  comparisonRun = runID;
  $("desktop-comparison").hidden = false;
  const status = $("desktop-comparison-status");
  const retry = $("desktop-comparison-retry");
  retry.hidden = true;
  retry.onclick = () => { comparisonRun = ""; void openDesktopComparison(runID); };
  status.textContent = "Loading saved products…";
  const request = new AbortController();
  comparisonRequest = request;
  try {
    const [{ mountComparison }, products] = await Promise.all([
      import("/console/map-module.js"),
      api("/v1/map-products?basemap_run=" + encodeURIComponent(runID), { signal: request.signal })
    ]);
    if (request.signal.aborted) return;
    status.textContent = "";
    disposeComparison = mountComparison($("desktop-comparison-map"), products, runID, desktopCycle?.sample_id);
  } catch (cause) {
    if (request.signal.aborted) return;
    status.textContent = "Could not open forecast comparison. " + cause.message;
    retry.hidden = false;
  }
}

function clearDesktopResult(view) {
  closeDesktopComparison();
  foregroundRun = null;
  resultView = view || "map";
  resultFrameLoaded = false;
  resultFrameURL = "";
  ++resultLogGeneration;
  resultLogId = resultLogSignature = "";
  $("desktop-result-frame").removeAttribute("src");
  $("desktop-result-log").textContent = "";
  $("desktop-result-external").hidden = true;
  $("desktop-result-status").textContent = "Loading result…";
  $("desktop-run-result").hidden = true;
}

async function loadDesktopResultLog(run) {
  const generation = ++resultLogGeneration;
  resultLogId = run.id;
  try {
    const result = await api("/v1/jobs/" + encodeURIComponent(run.id) + "/log", { signal: AbortSignal.timeout(8000) });
    if (generation === resultLogGeneration) {
      $("desktop-result-log").textContent = result.tail || "No execution log has been written.";
    }
  } catch (cause) {
    if (generation === resultLogGeneration) {
      $("desktop-result-log").textContent = "Could not load logs: " + cause.message;
      resultLogSignature = "";
    }
  }
}

function paintDesktopResult() {
  const run = foregroundRun;
  if (!run || run.id !== selectedRunId) return;
  $("desktop-run-result").hidden = false;
  paintDesktopMetricControls(run);
  for (const button of $("desktop-run-result").querySelectorAll("[data-result-view]")) {
    button.setAttribute("aria-pressed", String(resultView === button.dataset.resultView));
  }
  const frame = $("desktop-result-frame");
  const status = $("desktop-result-status");
  $("desktop-result-log").hidden = resultView !== "logs";
  $("desktop-result-external").hidden = $("desktop-result-diagnostics").hidden = true;
  frame.hidden = true;
  if (resultView === "comparison") {
    status.textContent = "";
    void openDesktopComparison(run.id);
    return;
  }
  if (comparisonRun) closeDesktopComparison();
  if (resultView === "logs") {
    status.textContent = "";
    const signature = [run.id, run.status, run.job?.stage, run.job?.updated_at, run.operation?.status, run.operation?.id].join("/");
    if (resultLogId !== run.id || resultLogSignature !== signature) {
      resultLogSignature = signature;
      if (resultLogId !== run.id) $("desktop-result-log").textContent = "Loading logs…";
      void loadDesktopResultLog(run);
    }
    return;
  }
  const report = reportEntry(run);
  const cycle = isDesktopCyclePage(currentPage) ? desktopCycle : null;
  const diagnosticKind = resultView === "metrics" ? "verification" : "visualization";
  const ready = (resultView !== "metrics" || !cycle || cycle.has_metrics) && (run.diagnostics || []).some(item => item?.kind === diagnosticKind && ["succeeded", "partial"].includes(item.status));
  if ((!report && !cycle) || !ready) {
    status.textContent = runInFlight ? "This result will appear when processing finishes." :
      resultView === "metrics" ? "Metrics have not been calculated for this issue time." : "No map is available for this run.";
    $("desktop-result-diagnostics").hidden = currentPage === "verification" || runInFlight || !Object.keys(run.forecasts || {}).length || !run.order;
    return;
  }
  const plainURL = "/v1/runs/" + encodeURIComponent(run.id) + "/files/" + (report || "diagnostics/report/desktop/index.html").split("/").map(encodeURIComponent).join("/");
  const params = new URLSearchParams({embed: "desktop", view: resultView === "metrics" ? "metrics" : "visualization"});
  if (cycle) {
    params.set("sample", cycle.sample_id);
    params.set("init", cycle.init_time);
  }
  const embeddedURL = plainURL + "?" + params;
  $("desktop-result-external").href = embeddedURL;
  $("desktop-result-external").hidden = false;
  if (resultFrameURL !== embeddedURL) {
    resultFrameURL = embeddedURL;
    resultFrameLoaded = false;
    frame.src = embeddedURL;
  }
  frame.hidden = false;
  status.textContent = resultFrameLoaded ? "" : "Opening results…";
  if (resultFrameLoaded && frame.contentDocument?.documentElement.dataset.desktopResult !== params.get("view")) {
    frame.hidden = true;
    status.textContent = "The result viewer did not load. Open it in a separate window to see the error.";
  }
}
