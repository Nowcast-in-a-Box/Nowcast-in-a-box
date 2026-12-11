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
  $("orders-intro").hidden = false;
  $("import").querySelector("h2").textContent = "Forecast setup";
  $("new-order").textContent = "New forecast";
  $("orders-view").querySelector("h2").textContent = "Saved templates";
  $("forecast-data-folder").hidden = $("forecast-model-readiness").hidden = false;
  $("desktop-run-summary").hidden = $("run-forecast").hidden = $("desktop-back-results").hidden = false;
  $("editor-action-title").textContent = "Forecast actions";
  $("save-defaults").classList.replace("primary", "secondary");
  $("save-defaults").textContent = "Save as template";
  $("start-selected").classList.add("desktop-legacy");
  $("management-title").textContent = "Local preferences";
  $("management").querySelector(".page-intro p").textContent = "Manage observation folders and the local runtime.";

  desktopDetails("More: import YAML or Hub selection", [$("import-options")]);
  desktopDetails("Model information", [$("model-parameters")]);
  $("forecast-more-host").append(desktopDetails("More forecast settings", [
    $("order-id-field"), $("order-diagnostics-heading"), $("order-diagnostics"),
    $("saved-order-actions"), $("editor-revision"), $("validate-order"), $("preflight-order"),
    $("preflight-status"), $("preflight-checks")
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
  $("desktop-result-frame").addEventListener("load", () => {
    if (!resultFrameURL) return;
    resultFrameLoaded = true;
    paintDesktopResult();
  });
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
    $("run-forecast").textContent = "Run forecast";
    editorBusy = false;
    syncEditorActions();
  }
}

function clearDesktopResult(view) {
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
  for (const button of $("desktop-run-result").querySelectorAll("[data-result-view]")) {
    button.setAttribute("aria-pressed", String(resultView === button.dataset.resultView));
  }
  const frame = $("desktop-result-frame");
  const status = $("desktop-result-status");
  $("desktop-result-log").hidden = resultView !== "logs";
  $("desktop-result-external").hidden = $("desktop-result-diagnostics").hidden = true;
  frame.hidden = true;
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
  const diagnosticKind = resultView === "metrics" ? "verification" : "visualization";
  const ready = (run.diagnostics || []).some(item => item?.kind === diagnosticKind && ["succeeded", "partial"].includes(item.status));
  if (!report || !ready) {
    status.textContent = runInFlight ? "This result will appear when processing finishes." :
      resultView === "metrics" ? "No verification is available for this run." : "No map is available for this run.";
    $("desktop-result-diagnostics").hidden = runInFlight || !Object.keys(run.forecasts || {}).length || !run.order;
    return;
  }
  const plainURL = "/v1/runs/" + encodeURIComponent(run.id) + "/files/" + report.split("/").map(encodeURIComponent).join("/");
  const embeddedURL = plainURL + "?embed=desktop";
  $("desktop-result-external").href = plainURL;
  $("desktop-result-external").hidden = false;
  if (resultFrameURL !== embeddedURL) {
    resultFrameURL = embeddedURL;
    resultFrameLoaded = false;
    frame.src = embeddedURL;
  }
  frame.hidden = false;
  status.textContent = resultFrameLoaded ? "" : "Opening results…";
  if (resultFrameLoaded) {
    const requested = resultView === "metrics" ? "metrics" : "visualization";
    const tab = frame.contentDocument?.querySelector('button[role="tab"][data-view="' + requested + '"]');
    if (tab && tab.getAttribute("aria-selected") !== "true") tab.click();
    if (!tab) {
      frame.hidden = true;
      status.textContent = "Could not show this result here. Use Open in separate window to retry.";
    }
  }
}
