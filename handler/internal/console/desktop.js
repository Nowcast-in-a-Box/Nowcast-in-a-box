"use strict";

const desktopModelStates = new Map();
const desktopModelPending = new Set();
let desktopCatalog = null;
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
  initRunsBoard();
  $("orders-intro").hidden = true;
  $("import").querySelector("h2").textContent = "Pipeline library";
  $("new-order").textContent = "New pipeline";
  const heading = $("orders-view").querySelector("h2");
  heading.textContent = "Saved pipelines";
  const search = el("input");
  search.id = "pipeline-search";
  search.type = "search";
  search.placeholder = "Search pipelines, data or models";
  search.setAttribute("aria-label",search.placeholder);
  search.oninput = filterPipelines;
  const count = el("small");
  count.id = "pipeline-results";
  count.setAttribute("role","status");
  heading.after(search,count);
  $("forecast-data-folder").hidden = $("forecast-model-readiness").hidden = false;
  $("desktop-run-summary").hidden = $("run-forecast").hidden = $("desktop-back-results").hidden = false;
  $("editor-action-title").textContent = "Pipeline actions";
  $("run-forecast").textContent = "Review & run";
  const actions = $("order-form").querySelector(".editor-footer .editor-actions");
  actions.prepend($("validate-order"), $("save-defaults"), $("preflight-order"));
  const fields = $("order-form").querySelector(".editor-scroll");
  fields.before(actions.parentElement, $("desktop-run-summary"), $("editor-status"), $("editor-error"), $("preflight-status"), $("preflight-checks"));
  $("close-order").textContent = "Close pipeline";
  $("save-defaults").classList.replace("primary", "secondary");
  $("save-defaults").textContent = "Save pipeline";
  $("save-defaults").type = "button";
  $("save-defaults").addEventListener("click", () => submitOrder(false));
  $("start-selected").classList.add("desktop-legacy");
  $("management-title").textContent = "Local preferences";
  $("management").querySelector(".page-intro p").textContent = "Manage observation folders and the local runtime.";

  desktopDetails("More: import YAML or Hub selection", [$("import-options")]);
  desktopDetails("Model information", [$("model-parameters")]);
  $("forecast-more-host").before($("order-diagnostics-heading"), $("order-diagnostics"));
  $("forecast-more-host").append(desktopDetails("Advanced settings", [
    $("saved-order-actions"), $("editor-revision")
  ]));
  $("order-id-field").querySelector("label").textContent = "Pipeline ID";
  initWorkflowDesigner();
  $("forecast-choose-folder").addEventListener("click", chooseForecastFolder);
  $("order-form").addEventListener("invalid", event => {
    if (event.target.closest(".board-hidden")) inspectStep("all");
    const details = event.target.closest("details");
    if (details) details.open = true;
  }, true);
  $("order-form").addEventListener("change", event => {
    // Number edits already rendered on input. Rebuilding the palette during
    // blur would detach the button between pointerdown and click.
    if (event.target.type !== "number") syncDesktopForecastSummary();
  });
  $("order-form").addEventListener("input", syncDesktopForecastSummary);
  $("reset-domain").addEventListener("click", () => {
    $("domain-width").value = $("domain-height").value = "384";
    $("domain-width").dispatchEvent(new Event("input", {bubbles:true}));
  });
  $("domain-presets").addEventListener("click", event => {
    if (!event.target.dataset.km) return;
    $("domain-width").value = $("domain-height").value = event.target.dataset.km;
    $("domain-width").dispatchEvent(new Event("input", {bubbles:true}));
  });
  initPreferences();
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
  for (const button of document.querySelectorAll(".desktop-result-toolbar [data-result-view]")) {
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
    ["dashboard", "M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z"],
    ["orders", "M9 2h6v6H9zM2 16h6v6H2zM16 16h6v6h-6zM12 8v4M5 16v-4h14v4"],
    ["history", "M9 7l8 5-8 5z M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0"],
    ["visualization", "M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3ZM9 3v15M15 6v15"],
    ["verification", "M3 3v18h18M7 16v-4M12 16V6M17 16V9"]
  ]],
  ["Resources", [
    ["data", "M3 6A9 3.5 0 1 1 21 6A9 3.5 0 1 1 3 6M3 6v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0"],
    ["models", "M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10"],
    ["tools", "M21 7a6 6 0 0 1-7.7 7.5L6 21.3a2.45 2.45 0 0 1-3.4-3.5L9.5 11A6 6 0 0 1 17 3l-4 4 4 4z"]
  ]],
  ["System", [
    ["settings", "M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7zM13 10h4v4h-4zM7 16h4v4H7z"]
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
  const all = el("button","All settings");
  all.id = "board-all";
  all.type = "button";
  all.className = "secondary";
  all.onclick = () => inspectStep("all");
  topology.append(el("h2", "Pipeline canvas"), flow, all);
  const palette = el("section");
  palette.id = "block-palette";
  palette.className = "panel";
  palette.hidden = true;
  const configuration = el("div");
  configuration.id = "phase-config";
  const empty = el("section");
  empty.id = "phase-config-empty";
  empty.className = "panel";
  empty.append(el("h2", "Configuration"), el("p", "Create or open a pipeline to configure it."));
  $("import").before(workspace);
  library.append($("import"), palette, $("orders-view"));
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

const workspaceCaptions = {
  dashboard: "Your local nowcasting workspace",
  orders: "Connect observations, models and forecast products",
  history: "Monitor runs, logs and forecast products",
  triggers: "Manage scheduled runs and incoming observations",
  visualization: "Explore forecasts and compare them with observations",
  verification: "Assess forecast skill against observations",
  data: "Manage observation sources and check data quality",
  models: "Manage forecast models and their local resources",
  tools: "Explore tools for your nowcasting workflow",
  settings: "Configure your local workspace"
};

function routeDesktopWorkspace() {
  const caption = $("page-caption");
  caption.textContent = workspaceCaptions[currentPage] || "";
  caption.hidden = !caption.textContent;
  const toolbar = document.querySelector(".desktop-result-toolbar");
  if (isDesktopCyclePage(currentPage)) $("desktop-cycle-controls").append(toolbar);
  else $("desktop-run-result").prepend(toolbar);
  toolbar.hidden = true;
  const links = $("execution-links");
  links.hidden = currentPage !== "history" && currentPage !== "triggers";
  for (const link of links.children) {
    if (link.hash === "#" + currentPage) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("phase-workflows").hidden = currentPage !== "orders";
  $("runs-board").hidden = currentPage !== "history";
  $("phase-run-filters").hidden = currentPage !== "history";
  if (currentPage === "orders") paintWorkflowTopology();
  if (location.hash === "#visualization/compare") resultView = "comparison";
  if (location.hash === "#settings/runtime") $("pref-nav").firstElementChild.click();
  if (currentPage === "settings" && !$("disk-check").disabled) $("disk-check").click();
}

function initWorkflowDesigner() {
  const toolbar = el("div");
  toolbar.id = "workflow-toolbar";
  toolbar.className = "history-tools";
  const tabs = el("div");
  tabs.id = "workflow-tabs";
  tabs.setAttribute("role","group");
  tabs.setAttribute("aria-label","Pipeline library");
  for (const [view,label] of [["saved","My pipelines"],["templates","Templates"],["import","Import"]]) {
    const button = el("button",label);
    button.value = view;
    button.onclick = () => workflowLibrary(view);
    tabs.append(button);
  }
  toolbar.append(tabs,$("new-order"));
  $("phase-workflows").before(toolbar);
  const templates = el("section");
  templates.id = "workflow-templates";
  templates.className = "panel";
  $("orders-view").after(templates);
  $("block-palette").before($("orders-view"), templates);
  $("import").querySelector("h2").textContent = "Import pipeline";
  $("import").querySelector("details").open = true;
  $("import").before($("options-error"));
  workflowLibrary("saved");

  const modes = el("div");
  modes.id = "workflow-modes";
  for (const name of ["Basic","Advanced"]) {
    const button = el("button",name);
    button.type = "button";
    button.onclick = () => {
      inspectStep("all");
      workflowMode(name);
      $("order-editor").scrollTop = 0;
      if (name === "Advanced") $("forecast-more-host").scrollIntoView({block:"nearest"});
    };
    modes.append(button);
  }
  const header = el("div");
  header.className = "history-tools";
  header.append(el("h2","Pipeline designer"),modes);
  const identity = el("div");
  identity.id = "workflow-identity";
  $("phase-topology").querySelector("h2").replaceWith(header,identity);
  const actions = el("div");
  actions.id = "workflow-actions";
  actions.className = "history-actions";
  for (const id of ["validate-order","save-defaults","run-forecast"]) {
    $(id).setAttribute("form","order-form");
    actions.append($(id));
  }
  $("phase-topology").append(actions);
  $("close-order").textContent = "Back to pipelines";
  const checks = el("details");
  checks.append(el("summary","Manual checks"),$("validate-order"),$("preflight-order"));
  $("forecast-more-host").append(checks);
  $("validate-order").textContent = "Validate";
  $("order-editor").querySelector(".section-heading").before(el("h2","Configuration"));
  for (const id of ["editor-error","editor-status","preflight-checks"]) {
    new MutationObserver(() => {
      if ($("order-editor").open && $(id).textContent.trim()) $("order-editor").scrollTop = 0;
    }).observe($(id),{childList:true});
  }
  $("order-form").addEventListener("input", updateWorkflowIdentity);
  $("order-form").addEventListener("change", updateWorkflowIdentity);
}

function filterPipelines() {
  const query = $("pipeline-search").value.trim().toLowerCase();
  const cards = $("orders-body").querySelectorAll(".order-card");
  let visible = 0;
  for (const card of cards) {
    card.hidden = ![card.dataset.workflow,card.querySelector("strong").textContent,
      ...Array.from(card.querySelectorAll(".order-meta-item"),item=>item.textContent)]
      .join(" ").toLowerCase().includes(query);
    if (!card.hidden) visible++;
  }
  $("pipeline-results").textContent = query ? visible + " of " + cards.length + " pipelines" : "";
}

function workflowLibrary(view) {
  $("phase-workflows").dataset.library = view;
  for (const tab of $("workflow-tabs").children) tab.setAttribute("aria-pressed",String(tab.value === view));
  if (view === "import") $("import").querySelector("details").open = true;
  if (view !== "templates") return;
  const panel = $("workflow-templates");
  panel.replaceChildren(el("h2","Templates"), el("p","Start a new draft and choose local observation times."));
  for (const data of orderOptions?.data || []) {
    const native = data.models.filter(m => !m.profile);
    if (!native.length) continue;
    const add = (title,models) => {
      const button = el("button");
      button.className = "secondary";
      button.append(el("strong",title),el("small",models.map(m => m.name || m.id).join(" + ")));
      button.onclick = () => {
        if (!discardDraft()) return;
        showOrder(null,{data_id:data.id, models:models.map(m=>m.id),visualization:{}},{lockDraftData:false});
        markOrderDirty();
        inspectStep("prepare");
      };
      panel.append(button);
    };
    add(data.name,native.slice(0,1));
    if (native.length > 1) add(data.name+" · Comparison",native.slice(0,2));
  }
  if (!panel.querySelector("button")) panel.append(el("p","No template is available from the current model catalogue."));
}

function workflowMode(name) {
  const advanced = name === "Advanced";
  for (const b of $("workflow-modes").children) b.setAttribute("aria-pressed",String(b.textContent === name));
  $("forecast-more-host").querySelector("details").open = advanced;
  $("model-parameters").closest("details").open = advanced;
}

function updateWorkflowIdentity() {
  const open = $("order-editor").open;
  $("workflow-actions").hidden = $("workflow-modes").hidden = $("workflow-identity").hidden = !open;
  $("board-all").hidden = !open || boardStep === "all";
  $("workflow-identity").textContent = $("order-id").value + " · " + (editorDirty ? "Unsaved changes" : selectedOrder?.revision ? "Saved · Revision " + selectedOrder.revision.slice(0, 10) : "Draft");
  for (const card of $("orders-body").querySelectorAll(".order-card"))
    card.classList.toggle("workflow-selected",open && !!selectedOrder && card.dataset.workflow === selectedOrder.order_id);
}

let boardStep = "all";

function inspectStep(step) {
  boardStep = step;
  const fields = {
    source: [$("order-data").closest(".field"), $("forecast-data-folder")],
    prepare: [$("order-event").closest(".field"), $("order-starts").closest(".field")],
    domain: [$("order-region")],
    models: [$("order-models"), $("model-parameters").closest("details")],
    outputs: [$("order-diagnostics-heading"), $("order-diagnostics")]
  };
  for (const [key, nodes] of Object.entries(fields)) {
    for (const node of nodes) node.classList.toggle("board-hidden", step !== "all" && step !== key);
  }
  $("order-fields").firstElementChild.textContent = ({
    all: "Inference inputs", source: "Data source", prepare: "Time windows", domain: "Region settings",
    models: "Model settings", outputs: "Output settings"
  })[step];
  $("board-all").hidden = step === "all";
  for (const button of $("phase-flow").querySelectorAll("[data-step]")) {
    button.setAttribute("aria-pressed", String(button.dataset.step === step));
  }
}

function paintWorkflowTopology(data, windows = []) {
  const open = $("order-editor").open;
  const flow = $("phase-flow"), palette = $("block-palette");
  $("phase-config-empty").hidden = open;
  palette.hidden = !open;
  updateWorkflowIdentity();
  if (!open) {
    flow.replaceChildren(...["Data source","Time windows & region","Forecast models","Verification & visualization"].map(title => {
      const row = el("li");
      row.append(el("strong",title));
      row.style.padding = "14px";
      return row;
    }));
    return;
  }
  if (!data && orderOptions) {
    data = orderOptions.data.find(item => item.id === $("order-data").value);
    windows = checked("sample-start");
  }
  const focus = document.activeElement;
  const key = (palette.contains(focus) || flow.contains(focus)) && focus.dataset.block;
  const button = (label, action, id) => {
    const b = el("button", label);
    b.type = "button";
    b.className = "secondary";
    b.dataset.block = id;
    b.onclick = action;
    return b;
  };
  const select = step => {
    inspectStep(step);
    $("order-editor").scrollTop = 0;
    $("order-editor").scrollIntoView({block:"nearest"});
  };
  const sections = new Map();
  const stage = (step, title, detail) => {
    const row = el("li");
    const head = button("", () => select(step), step);
    head.dataset.step = step;
    head.append(el("strong", title), el("span", detail));
    row.append(head);
    sections.set(step, row);
    return row;
  };
  const inputs = [...$("order-models").querySelectorAll('input[name="inference-models"]')];
  const outputs = ["visualization", "verification"].map(kind => $("defaults-" + kind)).filter(Boolean);
  flow.replaceChildren(
    stage("source", "01   Data source", data?.name || "Select data"),
    stage("prepare", "02   Time windows", [ $("order-event").value, windows.length + (windows.length === 1 ? " window" : " windows")].filter(Boolean).join(" · ")),
    ...(data?.region ? [stage("domain", "03   Forecast Domain", domainLabel())] : []),
    stage("models", data?.region ? "04   Forecast" : "03   Forecast", inputs.some(i => i.checked) ? "Run on the same inputs" : "Drop a model here"),
    stage("outputs", data?.region ? "05   Outputs" : "04   Outputs", outputs.some(i => i.checked) ? "After inference" : "Optional · Forecast files only")
  );
  palette.replaceChildren(el("h2","Block palette"), el("p","Drag onto the canvas or click to add. Blocks connect automatically."));
  const actions = new Map();
  for (const [step, group, items] of [["models","Models",inputs],["outputs","Outputs",outputs]]) {
    palette.append(el("strong", group));
    if (!items.length) palette.append(el("p","No compatible blocks available."));
    for (const input of items) {
      const name = step === "models" ? (input.value === "pysteps_lk" ? "pySTEPS LK" : input.labels[0].textContent.split(" · ")[0]) : input.id === "defaults-verification" ? "Verification" : "Visualization";
      const set = enabled => {
        if (input.matches(":disabled") || input.checked === enabled) return;
        input.checked = enabled;
        input.dispatchEvent(new Event("change",{bubbles:true}));
        select(step);
      };
      const add = button((input.checked ? "✓ " : "+ ") + name, () => input.checked ? select(step) : set(true), input.id);
      add.disabled = input.matches(":disabled");
      add.draggable = !input.checked && !add.disabled;
      add.ondragstart = event => {
        event.dataTransfer.setData("application/x-nib-block", input.id);
        event.dataTransfer.effectAllowed = "copy";
        sections.get(step).classList.add("drop-target");
      };
      add.ondragend = () => sections.get(step).classList.remove("drop-target");
      actions.set(input.id, () => set(true));
      palette.append(add);
      if (input.checked) {
        const chip = el("div");
        const remove = button("×", () => set(false), "remove-" + input.id);
        remove.setAttribute("aria-label", "Remove " + name);
        remove.disabled = add.disabled;
        const boxes = step === "outputs" ? document.querySelectorAll('input[name="' + input.id + '-models"]') : [];
        const label = boxes.length ? name + " · " + [...boxes].filter(b => b.checked).length + "/" + inputs.filter(i => i.checked).length : name;
        chip.append(el("span",label),remove);
        sections.get(step).append(chip);
      }
    }
  }
  const board = $("phase-topology");
  board.ondragover = event => {
    if (event.dataTransfer.types.includes("application/x-nib-block")) event.preventDefault();
  };
  board.ondrop = event => {
    event.preventDefault();
    actions.get(event.dataTransfer.getData("application/x-nib-block"))?.();
  };
  inspectStep(boardStep === "domain" && !data?.region ? "all" : boardStep);
  if (key) document.querySelector('[data-block="' + key + '"]')?.focus({preventScroll:true});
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
    const draft = readOrder();
    if (!draft) return;
    $("editor-error").replaceChildren();
    const review = $("phase-run-review");
    if (review.open) return;
    executions.review(draft, desktopCatalog);
    review.returnValue = "";
    const outputs = ["visualization","verification"].filter(k => draft[k])
      .map(k => (k === "verification" ? "Verification" : "Visualization") + ": " + draft[k].models.join(", "));
    $("phase-review-summary").textContent = [$("order-id").value,$("desktop-run-summary").textContent,
      "Input starts (UTC): " + checked("sample-start").join(", "),
      "Outputs: forecast files", ...outputs].join("\n");
    review.showModal();
  } catch (cause) {
    $("editor-error").replaceChildren(noteBlock(cause.message));
  }
}

async function loadDesktopOverviewResources() {
  const [orders, settings] = await Promise.allSettled([pipelines.list(), api("/v1/settings")]);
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
    recent.textContent = orders.status === "fulfilled" ? "No saved pipelines." : "Could not read saved pipelines.";
  }
  const roots = $("overview-roots");
  if (settings.status !== "fulfilled") {
    roots.textContent = "Could not read observation settings.";
    return;
  }
  const count = Object.values(settings.value.data_roots || {}).filter(Boolean).length;
  roots.textContent = count ? count + (count === 1 ? " local folder configured." : " local folders configured.") : "No observation folders configured.";
}

let overviewRequest, overviewKey;
let overviewCycle;
let disposeOverview;

function clearOverviewMap() {
  overviewRequest?.abort();
  overviewRequest = undefined;
  overviewKey = undefined;
  disposeOverview?.();
  disposeOverview = undefined;
  overviewCycle = undefined;
  $("overview-map").hidden = $("overview-open").hidden = true;
}

async function refreshOverviewMap(latest) {
  const key = JSON.stringify([latest?.run_id, latest?.sample_id, latest?.model, latest?.init_time]);
  if (overviewKey !== key) clearOverviewMap();
  overviewKey = key;
  if (overviewRequest) return;
  const request = new AbortController();
  overviewRequest = request;
  const host = $("overview-map");
  const issue = $("overview-issue");
  const link = $("overview-open");
  $("overview-preview").hidden = false;
  if (!overviewCycle) issue.textContent = "Looking for saved visualizations…";
  try {
    if (!latest) {
      issue.textContent = "No saved forecasts yet.";
      return;
    }
    const cycle = latest;
    const run = encodeURIComponent(cycle.run_id);
    const query = new URLSearchParams({overview_run:cycle.run_id, sample:cycle.sample_id, model:cycle.model});
    const [product] = await api("/v1/map-products?" + query, {signal:request.signal});
    if (request.signal.aborted) return;
    if (!product || product.run_id !== cycle.run_id || product.sample !== cycle.sample_id || product.model_id !== cycle.model) {
      clearOverviewMap();
      issue.textContent = "No visualization for " + (cycle.model_name || cycle.model) + " at this issue time. Check the visualization settings for this run.";
      return;
    }
    if (overviewCycle?.forecast === product.forecast) return;
    const viewer = await import("/console/map-module.js");
    if (request.signal.aborted) return;
    disposeOverview?.();
    host.hidden = false;
    disposeOverview = viewer.mountVisualization(host, new URL(product.forecast, location.href).href);
    const style = document.createElement("style");
    style.textContent = `
      /* Home has no toolbar or layer rail. Do not inherit the full viewer's second grid row. */
      :host .workspace {display:block;}
      :host .workspace .map-column {height:100%;}
      :host .toolbar, :host .sidebar, :host .time-caption {display:none;}
      :host .timeline {padding:10px;}
      :host .map-controls {top:10px;right:10px;flex-direction:row;gap:6px;align-items:center;}
      :host .zoom-group {display:flex;}
      :host .zoom-group button, :host .fit-button {width:38px;height:38px;min-height:0;padding:0;}
      :host .zoom-group button+button {border-top:0;border-left:1px solid var(--line);}
      :host .fit-button span {display:none;}
      :host .legend {right:10px;bottom:10px;}
      @container (max-width:680px) {
        :host .legend {width:200px;bottom:34px;}
        :host .time-heading strong {width:auto;}
        :host .playback-row {margin-top:6px;gap:6px;}
      }
      @container (max-width:480px) {
        :host .legend {bottom:62px;width:190px;}
      }
    `;
    host.shadowRoot.append(style);
    overviewCycle = product;
    issue.textContent = product.model + " · Issued " + cycle.init_time.replace("T", " ").replace(/Z$/, " UTC");
    link.href = "#visualization/run/" + run;
    link.hidden = false;
  } catch (error) {
    if (request.signal.aborted) return;
    clearOverviewMap();
    issue.textContent = "Could not load the forecast visualization. " + error.message;
  } finally {
    if (overviewRequest === request) overviewRequest = undefined;
  }
}

function paintDesktopLatest(product) {
  const link = $("latest-product-link");
  link.hidden = !product?.run_id;
  const hint = $("latest-product-hint");
  if (link.hidden) {
    link.removeAttribute("href");
    hint.textContent = "No saved forecasts yet.";
    return;
  }
  link.href = "#history/run/" + encodeURIComponent(product.run_id);
  link.textContent = "View run";
  const created = product.run_id.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  const dataset = orderOptions?.data.find(d => d.id === product.data_id)?.name || product.data_id;
  const lines = [[product.model_name || product.model, dataset].filter(Boolean).join(" · ")];
  if (created) lines.push("Run " + created[1]+"-"+created[2]+"-"+created[3]+" "+created[4]+":"+created[5]+" UTC");
  if (product.init_time && !product.init_time.startsWith("0001")) lines.push("Issued " + formatTime(product.init_time));
  const first = formatTime(product.first_time), last = formatTime(product.valid_time);
  lines.push("Valid " + (first === last ? last : first.slice(0,10) === last.slice(0,10) ? first.slice(0,16)+"–"+last.slice(11) : first+" – "+last));
  hint.textContent = lines.join("\n");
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

function domainLabel() {
  if (!$("domain-conflict").hidden) return "Custom domain incompatible · Review size";
  const size = $("domain-width").disabled ? "384 × 384" : [$("domain-width").value, $("domain-height").value].join(" × ");
  return $("order-lon").value + "°E, " + $("order-lat").value + "°N · " + size + " km";
}

function syncDesktopForecastSummary() {
  if (!desktopMode) return;
  const data = orderOptions?.data.find(item => item.id === $("order-data").value);
  const windows = checked("sample-start");
  const models = checked("inference-models");
  const directEcho = data?.id === "cma_radar" && models.length === 1 && models[0] === "irene";
  $("domain-settings").hidden = !directEcho;
  const [w,h] = ["width","height"].map(k => {
    const input = $("domain-" + k);
    input.disabled = !directEcho;
    input.required = directEcho;
    return Number(input.value);
  });
  $("domain-conflict").hidden = !data?.region || directEcho || !models.length || (w === 384 && h === 384);
  if (data?.region) {
    $("region-hint").textContent = "Centre within 76–132°E, 15–51°N. " + (directEcho ?
      "The entire domain needs radar coverage." : "Fixed at 384 × 384 km. Select IRENE alone to customise the domain.");
  }
  if (directEcho) {
    const valid = [w,h].every(n => n >= 128 && n <= 1024 && n % 32 === 0);
    const shape = $("domain-shape");
    shape.style.visibility = valid ? "visible" : "hidden";
    if (valid) {
      shape.style.width = 100*w/Math.max(w,h) + "%";
      shape.style.height = 100*h/Math.max(w,h) + "%";
    }
    $("domain-info").textContent = valid ? w+" × "+h+" cells · 1 km grid · "+(w*h).toLocaleString("en-US")+" cells per frame" : "Choose dimensions in 32 km steps.";
  }
  for (const key of ["width", "height", "target_frames"]) {
    const field = $("fixed-" + key);
    if (field && data) field.value = directEcho ? (key === "target_frames" ? 10 : key === "width" ? w : h) : data.fixed[key];
  }
  const modelNames = models.map(id => data?.models.find(model => model.id === id)?.name || id);
  const region = data?.region ? domainLabel() : "";
  $("desktop-run-summary").textContent = [
    data?.name, $("order-event").value,
    windows.length ? windows.length + (windows.length === 1 ? " window" : " windows") : "Choose a window",
    modelNames.length ? modelNames.join(", ") : "Choose a model", region
  ].filter(Boolean).join(" · ");
  paintWorkflowTopology(data, windows);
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
  filterModelCards();
  for (const row of document.querySelectorAll("[data-model-key]")) {
    const key = row.dataset.modelKey;
    const item = desktopModelStates.get(key);
    const active = desktopModelPending.has(key);
    const [badge, action, message] = [row.querySelector(".model-badge"), row.querySelector("button"), row.querySelector("p")];
    const state = active ? "preparing" : desktopModelStatusPromise ? "checking" : item?.state || "unknown";
    const labels = { checking: "Checking…", unknown: "Status unknown", unavailable: "Docker unavailable", installable: "Available to install",
      preparing: "Preparing…", ready: "Ready", needs_weights: "Weight file needed" };
    badge.textContent = labels[state];
    badge.className = "badge model-badge badge--" + (state === "ready" ? "success" : state === "needs_weights" ? "warning" : "neutral");
    action.hidden = !["installable", "needs_weights"].includes(state);
    action.disabled = desktopModelPending.size > 0 || (state === "installable" && dockerReady === false);
    action.textContent = state === "needs_weights" ? "Import weight…" : "Prepare model";
    message.textContent = item?.message || (state === "installable" ? "Model image missing. Prepare it before running." : "");
    message.hidden = !message.textContent || (state === "preparing" && !item?.message);
  }
  const total = desktopCatalog?.models.size;
  if (total !== undefined) {
    const ready = new Set([...desktopModelStates.values()].filter(item => item.state === "ready").map(item => item.id)).size;
    $("desktop-model-count").textContent = desktopModelStates.size ? ready + " ready / " + total + " in catalog" : total + " in catalog";
  }
}

function loadDesktopModelStatus() {
  if (desktopModelStatusPromise) return desktopModelStatusPromise;
  desktopModelStatusPromise = api("/v1/models/status", { signal: AbortSignal.timeout(15000) }).then(response => {
    $("model-hub-status").textContent = "";
    desktopModelStates.clear();
    for (const model of response.models || []) desktopModelStates.set(modelKey(model.data_id, model.id), model);
  }).catch(cause => {
    if (currentPage === "models") $("model-hub-status").textContent = "Could not check local model status: " + cause.message;
    for (const model of desktopModelStates.values()) Object.assign(model, { state: "unknown" });
  }).finally(() => {
    desktopModelStatusPromise = null;
    paintModelStates();
  });
  paintModelStates();
  return desktopModelStatusPromise;
}

let hubView = "all";
const hubSelection = new Map();

function renderModelCatalog() {
  if (!orderOptions) return;
  const source = $("hub-source");
  const previous = source.value;
  source.replaceChildren(new Option("All data sources",""), ...orderOptions.data.map(d => new Option(d.name || d.id,d.id)));
  source.value = [...source.options].some(o => o.value === previous) ? previous : "";
  for (const tab of $("hub-tabs").children) tab.onclick = () => {
    hubView = tab.value;
    if (hubView === "compatible" && !source.value) source.selectedIndex = 1;
    if (hubView === "installed") $("hub-state").value = "";
    filterModelCards();
  };
  source.onchange = () => {
    if (!source.value && hubView === "compatible") hubView = "all";
    filterModelCards();
  };
  $("hub-search").oninput = filterModelCards;
  $("hub-reset").onclick = () => {
    hubView = "all";
    source.value = $("hub-task").value = $("hub-state").value = $("hub-search").value = "";
    filterModelCards();
    $("hub-search").focus();
  };
  $("hub-task").onchange = $("hub-state").onchange = filterModelCards;
  $("hub-check").onclick = async () => {
    $("hub-check").disabled = true;
    $("model-hub-status").textContent = "Checking Docker images and weights…";
    await loadDesktopModelStatus();
    $("hub-check").disabled = false;
  };
  $("hub-close").onclick = () => $("hub-dialog").close();
  const groups = [];
  for (const [id,routes] of desktopCatalog.models) {
    const group = el("article");
    group.className = "catalog-group";
    group.dataset.id = id;
    const name = routes[0].model.name || id;
    group.append(el("h3",id === "pysteps_lk" ? "pySTEPS LK" : name.split(" · ")[0]));
    const picker = el("select");
    picker.setAttribute("aria-label","Data source for " + name);
    picker.onchange = () => {hubSelection.set(id,picker.value); filterModelCards();};
    group.append(picker);
    for (const {model,data} of routes) {
      picker.add(new Option(data.name || data.id,data.id));
      group.append(hubRoute(data,model));
    }
    groups.push(group);
  }
  $("model-hub-status").textContent = "";
  $("model-catalog").replaceChildren(...groups);
  paintModelStates();
}

function hubField(parent,label,value) {
  const item = el("div");
  item.className = "history-field";
  item.append(el("span",label),el("b",value));
  parent.append(item);
}

function hubRoute(data,model) {
  const route = el("section");
  route.className = "hub-route";
  route.dataset.source = data.id;
  const product = model.products?.[0];
  const maturity = product?.maturity || (model.profile ? "Experimental" : "Not assessed");
  const blocked = /research|planned|proposed|retired/i.test(maturity);
  const versions = product?.versions?.map(v=>v.id).join(", ");
  const fixed = data.fixed;
  const unit = data.verification?.unit || "";
  const leads = model.profile === "cma-irene-v1" ? 10 : fixed.target_frames;
  const task = model.id === "pysteps_lk" ? "Extrapolation" : "Precipitation nowcast";
  route.dataset.task = task;
  const type = el("div",task + " · " + (model.profile ? "Experimental adapter" : "Adapter present"));
  type.className = "hub-type";
  route.append(type);
  hubField(route,"Input window",fixed.context_frames+" frames · "+fixed.cadence_minutes+" min · "+unit);
  hubField(route,"Output",leads+" leads · "+leads*fixed.cadence_minutes+" min · "+unit);

  hubField(route,"Maturity",maturity);
  const controls = modelControls(data.id,model.id);
  const details = el("button","Details");
  details.className = "secondary";
  details.onclick = () => {
    $("hub-detail-title").textContent = model.name || model.id;
    const content = $("hub-detail");
    content.replaceChildren(el("p",model.notice || product?.description || "No validation evidence supplied."));
    hubField(content,"Data source",data.name);
    hubField(content,"Source",product?.provider || "Local runtime");
    hubField(content,"Atlas versions",versions || "Unlisted");
    hubField(content,"Product",product?.id || model.id);
    hubField(content,"Image",model.image);
    hubField(content,"Weights",model.weight_status === "not_required" ? "Not required" : (model.embedded ? "Embedded · " : "") + (model.weight_file || "Not specified"));
    if (model.weight_sha256) hubField(content,"Expected SHA-256",model.weight_sha256);
    for (const v of product?.versions || []) {
      content.append(el("h3","Atlas · "+v.id));
      hubField(content,"Upstream revision",v.revision || "Unknown");
      hubField(content,"Licence",v.metadata.license || "Not declared");
      hubField(content,"GPU count",String(v.metadata.resources.gpu ?? "Unspecified"));
      if (v.metadata.input) hubField(content,"Model input",v.metadata.input);
      if (v.metadata.horizon) hubField(content,"Horizon",v.metadata.horizon);
    }
    if (!versions) content.append(el("p","No Atlas version, licence or GPU requirement confirmed."));
    content.append(el("p","Atlas versions describe catalogue records. Check the image tag and weight digest for runtime identity. GPU availability is not checked here."));
    $("hub-dialog").showModal();
    $("hub-dialog").scrollTop = 0;
  };
  const use = el("button","Use in forecast");
  use.className = "primary";
  use.onclick = () => configureDesktopModel(data,model);
  const actions = el("div");
  actions.className = "history-actions";
  actions.append(details);
  if (!blocked) actions.append(use);
  if (model.notice) route.append(el("small",model.notice));
  if (blocked) route.append(el("p","Unavailable for forecasts at this maturity level."));
  else route.append(controls);
  route.append(actions);
  return route;
}

function filterModelCards() {
  const catalog = $("model-catalog");
  if (!catalog?.children.length) return;
  $("hub-check").disabled = !!desktopModelStatusPromise || desktopModelPending.size > 0;
  const source = $("hub-source").value, task = $("hub-task").value;
  $("hub-state").disabled = hubView === "installed";
  const state = hubView === "installed" ? "ready" : $("hub-state").value;
  const query = $("hub-search").value.trim().toLowerCase();
  $("hub-reset").disabled = !(source || task || state || $("hub-search").value || hubView !== "all");
  for (const tab of $("hub-tabs").children) tab.setAttribute("aria-pressed",String(tab.value === hubView));
  let shown = 0;
  for (const group of catalog.children) {
    const picker = group.querySelector("select");
    const id = group.dataset.id;
    const routes = [...group.querySelectorAll(".hub-route")];
    const valid = routes.filter((route,i) => {
      const dataId = route.dataset.source;
      const key = modelKey(dataId,id);
      const local = desktopModelPending.has(key) ? "preparing" : desktopModelStates.get(key)?.state || "unknown";
      const match = (!source || dataId === source) && (!task || task === route.dataset.task) && (!state || local === state);
      picker.options[i].disabled = !match;
      return match;
    });
    const name = group.querySelector("h3").textContent;
    group.hidden = !valid.length || !(name + " " + id).toLowerCase().includes(query);
    if (group.hidden) continue;
    shown++;
    const active = valid.find(r=>r.dataset.source === hubSelection.get(id)) || valid[0];
    picker.value = active.dataset.source;
    picker.disabled = valid.length < 2;
    for (const r of routes) r.hidden = r !== active;
  }
  $("hub-count").textContent = desktopModelStatusPromise && !shown ? "Checking local resources…" : shown ? shown+" of "+catalog.children.length+" models" : "No matching models. Try a different name or reset filters.";
}

function showDesktopForecastModels(data, selected) {
  const holder = $("forecast-model-readiness");
  const choices = [...$("order-models").querySelector(".choice-list").querySelectorAll('input[name="inference-models"]')];
  holder.replaceChildren(...data.models.map(model => {
    const line = modelControls(data.id, model.id);
    const label = choices.find(input => input.value === model.id)?.closest(".check-field");
    if (label) line.prepend(label);
    if (model.notice) line.append(el("p", model.notice));
    return line;
  }));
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
  try {
    if (settingsBusy || imageSettingsDirty || dataSettingsDirty) throw new Error("Finish pending changes in Settings first.");
    if (desktopModelPending.size) throw new Error("Wait for model preparation to finish, then run the forecast.");
    if (dockerReady === false) throw new Error("Start Docker, then click Run forecast again.");
    const order = readOrder();
    if (!order) return;
    editorBusy = true;
    syncEditorActions();
    $("run-forecast").textContent = "Submitting…";
    const job = await executions.submit(order, desktopCatalog);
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
  $("score-state").textContent = "";
  $("desktop-cycle-select").title = "";
  $("desktop-cycle-select").replaceChildren();
  $("desktop-cycle-select").disabled = true;
  $("desktop-cycle-status").textContent = "Loading available issue times…";
  $("desktop-metric-controls").hidden = true;
}

function sameDesktopCycle(a, b) {
  return a?.run_id === b?.run_id && a?.sample_id === b?.sample_id && a?.init_time === b?.init_time;
}

async function selectDesktopCycle(cycle, page) {
  $("desktop-cycle-status").textContent = "";
  $("desktop-cycle-select").title = cycle.run_id;
  desktopCycle = cycle;
  $("score-export").disabled = true;
  $("score-state").toggleAttribute("data-waiting", !cycle.has_metrics);
  $("score-state").textContent = cycle.waiting_observations ? "Waiting for observations" : cycle.has_metrics ? "Verified" : "Not calculated";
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
      || (preferredRun ? null : (view === "metrics" && cycles.find(cycle => cycle.has_metrics)) || cycles[0]);
    const counts = new Map();
    for (const c of cycles) counts.set(c.init_time, (counts.get(c.init_time) || 0) + 1);
    select.replaceChildren(...cycles.map((cycle, index) => {
      const option = el("option", cycle.init_time.replace("T"," ").replace(/Z$/, "") + (counts.get(cycle.init_time)>1 ? " · " + cycle.run_id.slice(-8) : "") + (view === "metrics" && !cycle.has_metrics ? (cycle.waiting_observations ? " · Waiting for observations" : " · Not calculated") : ""));
      option.title = cycle.run_id;
      option.value = String(index);
      return option;
    }));
    select.disabled = !cycles.length;
    if (!chosen && preferredRun) {
      select.selectedIndex = -1;
      status.textContent = "No " + (view === "metrics" ? "verification" : "visualization") + " available for this run. ";
      const details = el("a",view === "metrics" ? "Check verification status" : "View run details");
      details.href = "#history/run/" + preferredRun + (view === "metrics" ? "/metrics" : "");
      status.append(details);
      $("run-inspector").hidden = $("desktop-metric-controls").hidden = true;
      document.querySelector(".desktop-result-toolbar").hidden = true;
      return;
    }
    if (!chosen) {
      status.textContent = view === "map" ? "No saved forecast visualizations are available." :
        "No saved verification is available. Open Execution and use Configure diagnostics on a run with stored forecasts to generate metrics.";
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

function needsObservations(run) {
  return Boolean(run.observations?.context && !run.observations.target && run.sample?.init_time &&
    Object.keys(run.forecasts || {}).length && !run.diagnostics?.some(d =>
      d.kind === "verification" && ["succeeded", "partial"].includes(d.status)));
}

async function showVerificationWait(run, status) {
  const times = Object.values(run.forecasts).flatMap(f => f.times || []).sort();
  const note = document.createElement("strong");
  note.textContent = "Verification needs matching observations" +
    (times.length ? " from " + formatTime(times[0]) + " through " + formatTime(times.at(-1)) : "") + ". ";
  status.replaceChildren(note);
  try {
    const {triggers} = await api("/v1/triggers");
    if (!status.contains(note)) return;
    const trigger = triggers?.find(t => t.pending_checks?.some(c => c.run === run.id));
    if (trigger) {
      const link = document.createElement("a");
      link.href = "#triggers";
      link.textContent = "View Automation";
      status.append(trigger.enabled ? "Queued for automatic verification when all scans arrive. " :
        "Automatic verification is paused. ", trigger.verification_error || "", " ", link);
    } else status.append("No automatic verification is queued for this run.");
  } catch {
    if (status.contains(note)) status.append("Could not check the automation queue.");
  }
}

function paintDesktopMetricControls(run) {
  const controls = $("desktop-metric-controls");
  controls.hidden = currentPage !== "verification" || needsObservations(run);
  if (controls.hidden) return;
  $("dpc-member-note").hidden = run.order?.data_id !== dpcID;
  const button = $("desktop-calculate-metrics");
  const status = $("desktop-metric-status");
  const methods = orderOptions?.methods || [];
  const data = orderOptions?.data.find(item => item.id === run.order?.data_id);
  const models = Object.keys(run.forecasts || {});
  const previous = desktopMetricJobs.get(run.id);
  const operation = (run.operations || []).find(item => item.id === previous?.id);
  const busy = previous?.submitting || (previous?.id && !operation) || runInFlight;
  const count = methods.length ? " " + methods.length : "";
  $("score-state").toggleAttribute("data-waiting", Boolean(busy || !desktopCycle?.has_metrics));
  $("score-state").textContent = busy ? "Calculating…" : desktopCycle?.has_metrics ? "Verified" : "Not calculated";
  button.className = desktopCycle?.has_metrics ? "secondary" : "primary";
  button.textContent = busy ? "Calculating metrics…" : (desktopCycle?.has_metrics ? "Recalculate all" : "Calculate all") + count + " metrics";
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
      "");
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
  const key = JSON.stringify([runID, desktopCycle?.sample_id]);
  if (comparisonRun === key) {
    $("desktop-result-external").hidden = false;
    return;
  }
  closeDesktopComparison();
  comparisonRun = key;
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
  document.querySelector(".desktop-result-toolbar").hidden = false;
  paintDesktopMetricControls(run);
  for (const button of document.querySelectorAll(".desktop-result-toolbar [data-result-view]")) {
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
  if (!runInFlight && resultView === "metrics" && needsObservations(run)) {
    void showVerificationWait(run, status);
    return;
  }
  if ((!report && !cycle) || !ready) {
    status.textContent = runInFlight ? "This result will appear when processing finishes." :
      resultView === "metrics" ? "Metrics have not been calculated for this issue time." : "No visualization is available for this run.";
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
  $("desktop-result-external").title = "Open in new window";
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

let expandedStageRun = null;
let focusedHistoryRun = "", historyLogRequest = 0;
function initRunsBoard() {
  $("history-tools").append(document.querySelector("#runs .run-filter"), $("phase-run-filters"));
  const filters = $("history-tools");
  filters.querySelector(".run-filter").firstChild.textContent = "Pipeline ";
  const labelFilters = () => {
    const count = ["order-filter","phase-run-model","phase-run-from","phase-run-through"].filter(id => $(id).value).length;
    filters.querySelector("summary").textContent = count ? "Filters (" + count + " active)" : "Filters";
  };
  filters.addEventListener("change", labelFilters);
  $("history-list").append($("runs-prev").parentElement);
  for (const option of $("phase-run-status").options) {
    const button = el("button", option.value ? option.textContent : "All runs");
    button.value = option.value;
    button.onclick = () => {
      $("phase-run-status").value = option.value;
      $("phase-run-status").dispatchEvent(new Event("change"));
    };
    $("history-tabs").append(button);
  }
  setInterval(() => {
    if (!document.hidden && currentPage === "history" && !selectedRunId && !landing && !repeatBusy) void loadRuns();
  }, 15000);
}

function historyDuration(run) {
  const job = run.job || {};
  const end = run.status === "running" ? Date.now() : Date.parse(job.updated_at);
  const seconds = Math.floor((end - Date.parse(job.created_at))/1000);
  if (!(seconds >= 0) || run.status === "queued") return "—";
  return [Math.floor(seconds/3600), Math.floor(seconds/60)%60, seconds%60].slice(seconds >= 3600 ? 0 : 1)
    .map(n => String(n).padStart(2,"0")).join(":");
}

function historyWorkflow(run) {
  return run.order?.order_id || run.job?.request?.order_id || "—";
}

function paintRunsBoard(page) {
  const runs = page.runs || [];
  const table = $("history-body");
  const focus = table.contains(document.activeElement);
  table.replaceChildren();
  for (const button of $("history-tabs").children)
    button.setAttribute("aria-pressed", String(button.value === $("phase-run-status").value));
  const counts = page.counts || {};
  const bar = el("div");
  bar.className = "history-bar";
  const labels = [];
  for (const [status,count] of Object.entries(counts)) {
    const segment = el("span");
    segment.className = "segment-" + status;
    segment.style.flexGrow = String(count);
    bar.append(segment);
    labels.push(count + " " + status);
  }
  $("history-summary").replaceChildren(el("strong", page.total + (page.total === 1 ? " run" : " runs")), bar, el("div", labels.join(" · ") || "No matching runs"));
  $("history-none").hidden = !!runs.length;
  if (!runs.length) {
    ++historyLogRequest;
    $("history-info").textContent = "No run selected.";
    $("history-products").textContent = "";
    $("history-tail").textContent = "No logs to display.";
    return;
  }
  function select(run) {
    if (focusedHistoryRun !== run.id) expandedStageRun = null;
    focusedHistoryRun = run.id;
    for (const row of table.rows) row.querySelector("button").setAttribute("aria-pressed",String(row.dataset.id === run.id));
    showHistoryRun(run);
  }
  for (const run of runs) {
    const row = table.insertRow();
    row.dataset.id = run.id;
    const button = el("button", run.id.slice(-8));
    button.title = run.id;
    button.setAttribute("aria-label","Inspect run " + run.id);
    row.onclick = () => select(run);
    const workflow = cell(historyWorkflow(run));
    workflow.title = historyWorkflow(run);
    const start = cell(run.job?.created_at ? runHistoryTime(run.job.created_at) : "—");
    row.append(cell(button), workflow, start, cell(statusBadge(run.status)), cell(historyDuration(run)));
  }
  select(runs.find(r => r.id === focusedHistoryRun) || runs[0]);
  if (focus) table.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
}

async function showHistoryRun(run) {
  const info = $("history-info"), job = run.job || {};
  const path = "#history/run/" + encodeURIComponent(run.id);
  const link = (text, suffix = "") => {
    const a = el("a", text);
    a.href = path + suffix;
    a.className = "secondary";
    return a;
  };
  info.replaceChildren(statusBadge(run.status));
  function field(key,value) {
    const row = el("div");
    row.className = "history-field";
    row.append(el("span",key),el("b",value));
    info.append(row);
  }

  field("Pipeline", historyWorkflow(run));
  field("Initial time", run.sample?.init_time ? formatTime(run.sample.init_time) : "—");
  field("Models", (run.order?.models || job.request?.models || Object.keys(run.forecasts || {})).join(", ") || "—");
  field("Elapsed", historyDuration(run));
  const stages = el("details");
  stages.open = expandedStageRun === run.id || (expandedStageRun === null && ["failed","partial","running"].includes(run.status));
  stages.ontoggle = () => { if(stages.isConnected) expandedStageRun = stages.open ? run.id : ""; };
  stages.append(el("summary","Execution stages & run ID"));
  const startIndex = info.children.length;
  field("Run ID", run.id);
  const stage = job.stage;
  if (stage && stage !== "finished") field("Reported stage", humanStage(stage));
  if (job.preflight?.length) field("Preflight",job.preflight.every(c => c.ok) ? "Passed" : "Check details");
  if (run.observations?.context) field("Read observations","Available");
  field("Inference",run.inference_status || "Unknown");
  field("Diagnostics",(run.diagnostics_status || "Unknown").replaceAll("_"," "));
  stages.append(...Array.from(info.children).slice(startIndex));
  if (job.error && run.status !== "succeeded") info.append(noteBlock((run.diagnostics_status === "failed" ? "Diagnostics" : humanStage(stage)) + ": " + job.error));
  const actions = el("div");
  actions.className = "history-actions";
  const products = Object.keys(run.forecasts || {}).filter(key => run.forecasts[key] != null);
  const output = link(products.length ? "Open outputs" : "Run details", products.length ? "/map" : "");
  output.className = "primary";
  const repeat = el("button","Rerun");
  repeat.className = "secondary";
  repeat.disabled = repeatBusy || !job.request?.order_id || ["running","queued"].includes(run.status);
  if (repeat.disabled) repeat.title = "Requires a finished run with a saved pipeline.";
  repeat.onclick = async () => {
    repeat.disabled = true;
    try { await repeatInference(run.id); } finally { repeat.disabled = false; }
  };
  if (products.length) {
    for (const page of ["Visualization","Verification"]) {
      const target = link(page);
      target.href = "#" + page.toLowerCase() + "/run/" + encodeURIComponent(run.id);
      target.className = page === "Visualization" ? "primary" : "secondary";
      actions.append(target);
    }
    actions.append(link("Run details"));
  } else actions.append(output);
  actions.append(link("View logs","/logs"),repeat);
  info.append(actions, stages);
  $("history-products").textContent = products.length ? "Forecasts · " + products.join(", ") : "No saved forecasts";
  const request = ++historyLogRequest;
  const tail = $("history-tail");
  tail.textContent = "Loading logs…";
  try {
    const result = await api("/v1/jobs/" + encodeURIComponent(run.id) + "/log", {signal:AbortSignal.timeout(8000)});
    if (request === historyLogRequest) tail.textContent = result.tail?.replace(/\x1b\[[0-9;]*[A-Za-z]/g,"").trim().split("\n").slice(-5).join("\n") || "No execution log available.";
  } catch (error) {
    if (request === historyLogRequest) tail.textContent = "Could not load logs: " + error.message;
  }
}

let sourceTab = "configured";
const sourceReports = new Map();
function sourceMeta(data) {
  const dpc = data.id === "dpc_sri_geotiff";
  const variables = data.channels?.variables?.map(v => [v.id,v.units].filter(Boolean).join(" / ")).join(", ");
  const cadence = data.native_cadence_minutes || (dpc ? 5 : null);
  return {
    variable: variables || (dpc ? "SRI / mm/h" : data.instrument || "Not specified"),
    cadence: cadence ? cadence + " min" : "Not specified",
    formats: data.formats?.join(" / ").toUpperCase() || (dpc ? "GeoTIFF" : "Not specified")
  };
}

const dpcID="dpc_sri_geotiff", arcoID="mlcast_opera_plus_it_vmi";
const liveSources = {
  [dpcID]: {url:"/v1/dpc-live",panel:"dpc-online",models:["irene"]},
  [arcoID]: {url:"/v1/arco-live",panel:"arco-access",models:["pysteps_lk","persistence"]}
};
let liveTimer, activeSource, liveVersion=0;
async function refreshLive(id, action="status") {
  const source=liveSources[id];
  if (!source || activeSource!==id || currentPage!=="data") return;
  clearTimeout(liveTimer);
  const version=++liveVersion;
  const panel=$(source.panel), status=panel.querySelector(".feed-status");
  const connect=panel.querySelector(".feed-connect");
  const isCurrent=()=>version===liveVersion && currentPage==="data" && activeSource===id;
  connect.disabled=true;
  let delay=15000;
  try {
    if(action==="connect") {
      if(settingsBusy || dataSettingsDirty || imageSettingsDirty) throw new Error("Save or discard pending settings first.");
      const old=settingsCache.data_roots?.[id];
      if(old && old!==source.folder && !confirm("Switch this reader and its pipelines to the live cache? Local files will be kept.")) { connect.disabled=false; return; }
      source.connecting=true;
      source.deadline=Date.now()+360000;
      status.textContent="Connecting…";
    }
    const data=await api(source.url,action==="connect"?{method:"POST"}:undefined);
    if(!isCurrent()) return;
    const feed=data.feed||data, folder=data.scan?.folder||data.folder;
    source.folder=folder;
    let active=data.active;
    if(feed.busy) delay=3000;
    if(source.connecting && Date.now()>source.deadline) throw new Error("Connection timed out. Check the cache and retry.");
    if(source.connecting && !feed.busy) {
      source.connecting=false;
      if(!feed.error && folder && data.start && !active) {
        if(settingsBusy || dataSettingsDirty || imageSettingsDirty) throw new Error("Save pending changes before connecting.");
        const {triggers}=await api("/v1/triggers");
        if(!isCurrent()) return;
        if((triggers||[]).some(t=>t.pending_checks?.some(p=>(id===arcoID?p.arco:p.dpc)&&p.folder!==folder))) throw new Error("Wait for pending verification before switching folders.");
        await api("/v1/settings",jsonRequest("PATCH",{data_id:id,data_root:folder}));
        await loadSettings();
        if(!isCurrent()) return;
        selectSource(id);
        active=true;
      }
    }
    const latest=data.scan?.latest||data.latest;
    status.textContent=[feed.busy?"Downloading…":active?"Live cache selected":"Live data",latest?"Latest scan "+formatTime(latest):"No scans yet",feed.error||(!data.start&&data.count?"Waiting for consecutive scans":"")].filter(Boolean).join(" · ");
    connect.textContent=active?"Refresh data":"Connect live data";
    connect.disabled=feed.busy;
    if(active && !dataSettingsDirty && !source.initialized) $("source-local").open=false;
    source.initialized=true;
  } catch(e) {
    source.connecting=false;
    status.textContent=e.message;
    connect.disabled=false;
  } finally {
    if(isCurrent()) liveTimer=setTimeout(()=>refreshLive(id),delay);
  }
}

function initSourceBoard() {
  if (window.nibDesktop?.arco && $("arco-access")) {
    for (const action of ["import","check"]) $("arco-"+action).onclick = async () => {
      $("arco-import").disabled = $("arco-check").disabled = true;
      $("arco-result").textContent = "Checking access…";
      try { $("arco-result").textContent = await window.nibDesktop.arco(action); }
      catch { $("arco-result").textContent = "Access check unavailable."; }
      finally { $("arco-import").disabled = $("arco-check").disabled = false; }
    };
  }
  for(const [id,source] of Object.entries(liveSources)){
    const panel=$(source.panel);
    $("source-local").before(panel);
    panel.querySelector(".feed-connect").onclick=()=>refreshLive(id,"connect");
  }
  $("source-create").onclick=async()=>{
    const id=activeSource;
    try {
      const options=await api("/v1/order-options");
      if(id!==activeSource || currentPage!=="data") return;
      const data=options.data.find(d=>d.id===id);
      if(!data?.models.length) throw new Error("No compatible forecast model is installed for this reader.");
      const models=liveSources[id]?.models.filter(m=>data.models.some(a=>a.id===m))||[];
      modelDraft={data_id:id,models,visualization:{}};
      if(models.length) modelDraft.verification={models,methods:id===arcoID?options.methods:["mae"],levels:[10,20,30,40,50],half_windows:[1,3,5]};
      location.hash="#orders/new";
    }catch(e){$("source-hint").textContent=e.message;}
  };
  for (const button of $("source-tabs").children) button.onclick = () => {
    sourceTab = button.value;
    paintSources();
    if (button.value === "quality") {
      if (!$("source-scan").disabled) void scanSource();
      $("source-quality").scrollIntoView({block:"center"});
    }
  };
  $("source-add").onclick = () => {
    sourceTab = "readers";
    paintSources();
    $("source-picker").showModal();
  };
  $("source-pick").onclick = () => {
    const id = $("source-reader").value;
    $("source-picker").close();
    selectSource(id);
    if(!liveSources[id]) $("folder-"+id).elements.browse.click();
  };
  $("source-cancel").onclick = () => $("source-picker").close();
  $("source-refresh").onclick = loadSettings;
  $("source-scan").onclick = scanSource;
}

function sourceRoute() {
  const active = currentPage === "data";
  if(!active) { if(liveSources[activeSource]) liveSources[activeSource].connecting=false; clearTimeout(liveTimer); liveVersion++; activeSource=null; }
  if (active && location.hash === "#data/readers") sourceTab = "readers";
  $("source-board").hidden = !active;
  (active ? $("source-editor") : document.querySelector("#data-settings-fields .folder-browser")).append($("dataset-rows"));
  if (active) paintSources();
}

function selectSource(id) {
  const button = [...$("dataset-list").children].find(item => item.value === id);
  if (!button) return;
  button.onclick();
  paintSources();
}

function paintSources() {
  if (currentPage !== "data" || !settingsCache) return;
  const datasets = settingsCache.datasets || [];
  const roots = settingsCache.data_roots || {};
  const configured = datasets.filter(d => roots[d.id] || $("folder-"+d.id)?.hasAttribute("data-dirty"));
  if (!configured.length) sourceTab = "readers";
  const items = sourceTab === "readers" ? datasets : configured;
  const selected = $("dataset-list").querySelector('[aria-pressed=true]')?.value;
  const data = items.find(d => d.id === selected) || items[0];
  if (!data) { $("source-body").replaceChildren(); $("source-add").disabled = true; return; }
  if (selected !== data.id) return selectSource(data.id);
  for (const button of $("source-tabs").children) button.setAttribute("aria-pressed", String(sourceTab === button.value));
  if (!$("source-picker").open) $("source-reader").replaceChildren(...datasets.map(d => new Option(d.title || d.id,d.id)));
  if (!$("source-picker").open) $("source-reader").value = data.id;
  $("source-body").replaceChildren();
  for (const item of items) {
    const row = $("source-body").insertRow();
    const meta = sourceMeta(item);
    const button = el("button",item.title || item.id);
    button.setAttribute("aria-pressed",String(data.id === item.id));
    row.onclick = () => selectSource(item.id);
    const dirty = $("folder-"+item.id).hasAttribute("data-dirty");
    const state = el("span",dirty ? "Unsaved" : roots[item.id] ? "Configured" : "Reader only");
    state.className = "badge " + (dirty ? "badge--warning" : roots[item.id] ? "badge--success" : "badge--neutral");
    row.append(cell(button),cell(meta.variable),cell(meta.cadence),cell(state));
  }
  $("source-list-title").textContent = sourceTab === "readers" ? "Available readers" : "Data sources";
  const meta = sourceMeta(data);
  const panel = $("folder-"+data.id);
  const saved = roots[data.id] && !panel.hasAttribute("data-dirty");
  const changed=activeSource!==data.id;
  if(changed && liveSources[activeSource]) liveSources[activeSource].connecting=false;
  activeSource=data.id;
  for (const [id,source] of Object.entries(liveSources)) $(source.panel).hidden=id!==data.id;
  if(changed){
    clearTimeout(liveTimer);
    liveVersion++;
    $("source-local").open=!liveSources[data.id] || !!roots[data.id];
    if(liveSources[data.id]) void refreshLive(data.id);
  }
  $("source-create").disabled=!saved;
  $("source-editor-title").textContent = (data.title || data.id) + " · details";
  $("source-meta").replaceChildren();
  for (const [label,value] of [["Format",meta.formats],["Variable",meta.variable],["Cadence",meta.cadence],["Data scope",!saved?"Not configured":roots[data.id]===liveSources[data.id]?.folder?"Live cache":"Local files"]]) sourceField("source-meta",label,value);
  $("source-scan").disabled = !saved || !!sourceReports.get(data.id)?.busy;
  $("source-hint").textContent = !saved ? (liveSources[data.id]?"Connect live data or choose a local folder.":"Choose a folder and select Save folder.") :
    [dpcID,arcoID].includes(data.id) ? "Check forecast windows with Docker. This checks timestamps only." : "Test reader mounts the folder read-only in Docker. First use may build an image and take up to 3 minutes.";
  const report = saved && sourceReports.get(data.id);
  const current = $("source-current");
  current.replaceChildren(el("b","Saved folder"),code(roots[data.id] || "No folder configured"));
  if (report?.last) current.append(el("span","Latest observation · " + formatTime(report.last)));
  showSourceReport(report,data.id);
}

function sourceField(id,label,value) {
  const row = el("div");
  row.className = "history-field";
  row.append(el("span",label),el("b",String(value)));
  $(id).append(row);
}

async function scanSource() {
  const id = $("dataset-list").querySelector('[aria-pressed=true]')?.value;
  if (!id || !settingsCache?.data_roots?.[id]) return;
  const report = {busy:true};
  sourceReports.set(id,report);
  paintSources();
  try {
    Object.assign(report,await api("/v1/datasets/"+encodeURIComponent(id)+"/scan",{method:"POST",signal:AbortSignal.timeout(60000)}));
  } catch (error) { report.error = error.message; }
  finally {report.busy = false; paintSources();}
}

function showSourceReport(report,id) {
  const preview = $("source-preview"), quality = $("source-checks");
  preview.replaceChildren(); quality.replaceChildren();
  if (!report || report.busy || report.error) {
    preview.textContent = report?.busy ? "Scanning folder…" : "No sample loaded.";
    quality.textContent = report?.error || (report?.busy ? "Checking file timestamps…" : "Scan a saved folder to check availability.");
    return;
  }
  const {grid,frames,expected} = report;
  if (grid) {
    const canvas = el("canvas");
    canvas.width = grid.width; canvas.height = grid.height;
    canvas.setAttribute("aria-label","Latest CREF reflectivity · north up");
    const ctx = canvas.getContext("2d"), pixels = atob(grid.pixels);
    const colors = ["#dae7ef","#edf5fa","#91d7ff","#3996df","#19b670","#08773f","#f4cd34","#fa8131","#ce3541","#8a309e"];
    for (let i=0;i<pixels.length;i++) {
      const v = pixels.charCodeAt(i);
      ctx.fillStyle = colors[v ? Math.min(9,1+Math.floor((v-1)/10)) : 0];
      ctx.fillRect(i%grid.width,Math.floor(i/grid.width),1,1);
    }
    const key = el("div"); key.className="source-key";
    colors.slice(1).forEach((color,index) => {
      const tick = el("span",String(index*10));tick.style.borderTop="6px solid "+color;key.append(tick);
    });
    preview.append(canvas,key,el("small","Block maximum · dBZ · north up · grey indicates negative or flagged cells"),el("div",report.sample));
  } else preview.textContent = report.warning || "Raster preview requires a timestamped CMA CREF BIN file.";
  if (expected) {
    const meter = el("progress"); meter.max=expected;meter.value=frames;
    quality.append(el("b","Timestamp coverage · "+frames+" / "+expected+" ("+(100*frames/expected).toFixed(1)+"%)"),meter);
  }
  sourceField("source-checks","Files scanned",report.files);
  if (frames) {
    sourceField("source-checks","First observation",formatTime(report.first));
    sourceField("source-checks","Latest observation",formatTime(report.last));
    sourceField("source-checks","Missing frames",expected ? expected-frames : "Irregular cadence");
    sourceField("source-checks","Duplicate timestamps",report.duplicates);
    sourceField("source-checks","Invalid timestamps",report.invalid);
    if (grid) sourceField("source-checks","Decoded grid",grid.cols+" × "+grid.rows);
    quality.append(el("small","Based on filenames between first and last observations. Coverage does not establish file readability."));
  } else quality.append(el("p",["cma_radar",dpcID,arcoID].includes(id) ? "No matching radar timestamps found." : "Timestamp checks are unavailable for this reader. Use Test reader to inspect a sample."));
}

let displaySettings = {time:"UTC",theme:"light"};
let hostGPU = "Not checked", settingsOnline = false, displayDirty = false;
function applyDisplaySettings() {
  $("pref-time").value = displaySettings.time;
  $("pref-theme").value = displaySettings.theme;
  document.body.toggleAttribute("data-contrast",displaySettings.theme === "contrast");
  $("history-list").querySelectorAll("th")[2].textContent = displaySettings.time === "local" ? "Start (local)" : "Start (UTC)";
  displayDirty = false;
}
function runHistoryTime(value) {
  if (displaySettings.time !== "local") return formatTime(value);
  return new Date(value).toLocaleString("en-GB",{year:"numeric",month:"short",day:"2-digit",hour:"2-digit",minute:"2-digit",timeZoneName:"short"});
}
function preferencesMessage(text,error=false) {
  $("pref-message").textContent = text;
  $("pref-message").dataset.error = String(error);
}
function settingsLoaded(config) {
  $("pref-weights").value = config.weight_source || "";
  $("pref-clear").disabled = !config.weight_source;
  $("pref-save").disabled = false;
  $("pref-choose").disabled = false;
  paintPreferences();
}
function paintPreferences() {
  const s = settingsOnline ? lastStatus : null;
  const health = $("pref-health");
  health.replaceChildren();
  hubField(health,"Handler",s?.handler_state || (lifecycle === "stopped" ? "Stopped" : "Unavailable"));
  hubField(health,"Docker engine",s ? (s.docker?.ok ? "Ready" : "Not ready") : "Unknown");
  hubField(health,"Host GPU",hostGPU);
  hubField(health,"Compute", "Model dependent · container GPU untested");
  hubField(health,"Active jobs",String(s?.active_jobs ?? "Unknown"));
  hubField(health,"Execution","Local · network needed for downloads");
  $("pref-recovery").textContent = !s ? "Reconnect with Refresh or relaunch Desktop to start the local Handler." :
    !s.docker?.ok ? "Start Docker Desktop, then run the system check again." :
    s.resources_error ? "Resource configuration failed. Inspect Handler controls below." : "Handler and Docker are reachable. Use Pipeline readiness checks for individual models.";
  const paths = $("pref-paths");
  paths.replaceChildren();
  for (const [label,key] of [["Pipelines","orders"],["Model cache","artifacts"],["Outputs & logs","runs"]])
    hubField(paths,label,lastStatus?.paths?.[key] || "Unavailable");
  const n = Object.values(settingsCache?.data_roots || {}).filter(Boolean).length;
  hubField(paths,"Observation folders",settingsCache ? String(n) : "Unknown");
  const build = $("pref-build");
  build.replaceChildren();
  hubField(build,"Desktop UI",lastStatus?.desktop_ui || "Unknown");
  hubField(build,"Handler version",lastStatus?.version || "Unknown");
}

async function savePreferences() {
  if (settingsBusy) return;
  const button = $("pref-save");
  button.disabled = true;
  settingsBusy = true;
  $("image-settings-fields").disabled = true;
  $("pref-choose").disabled = $("pref-clear").disabled = true;
  try {
    if (imageSettingsDirty) {
      const patch = {};
      const source = $("image-source").value, override = $("image-override").value.trim();
      if (source !== settingsCache.image_source) patch.image_source = source;
      if (override !== (settingsCache.image_override || "")) patch.image_override = override;
      if ($("pref-weights").value !== (settingsCache.weight_source || "")) patch.weight_source = $("pref-weights").value;
      if (Object.keys(patch).length) settingsCache = await api("/v1/settings?check_weight_folder=1",jsonRequest("PATCH",patch));
      $("image-override").value = settingsCache.image_override || "";
      previewImagePriority();
      imageSettingsDirty = false;
      invalidatePreflight();
      desktopModelStates.clear();
    }
    const next = {time:$("pref-time").value, theme:$("pref-theme").value};
    localStorage.setItem("nib.display.v1",JSON.stringify(next));
    displaySettings = next;
    applyDisplaySettings();
    preferencesMessage("Settings saved. No restart required.");
    paintPreferences();
  } catch (err) { preferencesMessage("Could not save all settings. " + err.message,true); }
  finally {
    settingsBusy = false;
    button.disabled = false;
    $("image-settings-fields").disabled = !settingsCache;
    $("pref-choose").disabled = false;
    $("pref-clear").disabled = !$("pref-weights").value;
  }
}
function paintCatalogInfo() {
  const info = $("catalog-info");
  info.replaceChildren();
  const c = desktopCatalog;
  const date = new Date(c.timestamp).toISOString().slice(0,19).replace("T"," ") + " UTC";
  hubField(info,"Source",c.fallback ? "Cached snapshot" : "Local Handler");
  hubField(info,"Last successful check",date);
  hubField(info,"Data resources",String(c.sources.size));
  hubField(info,"Unique models",String(c.models.size));
  const status = c.fallback ? "Refresh failed. Using cache from " + date + ". " + c.warning :
    c.warning || "Catalog refreshed and cached.";
  $("catalog-status").textContent = status;
  $("catalog-banner").textContent = c.fallback || c.warning ? status : "";
}

function initPreferences() {
  $("catalog-refresh").onclick = () => {
    if (resumeOrderEditor || $("order-editor").open) {
      $("catalog-status").textContent = "Close the pipeline editor before refreshing the catalog.";
      return;
    }
    void loadOrderOptions();
  };
  $("catalog-clear").onclick = () => {
    try {
      localStorage.removeItem(catalogKey);
      $("catalog-status").textContent = "Cache cleared. Refresh to save a new snapshot.";
    } catch { $("catalog-status").textContent = "Could not clear the catalog cache."; }
  };
  for (const [button,action] of [["open-orders","orders"],["open-artifacts","artifacts"],["disk-check","space"]]) {
    const control = $(button);
    control.disabled = !window.nibDesktop.storage;
    control.onclick = async () => {
      control.disabled = true;
      try {
        const disk = await window.nibDesktop.storage(action);
        if (disk) {
          const size = bytes => (bytes / 2**30).toFixed(1) + " GiB";
          $("disk-status").textContent = "Workspace disk · " + size(disk.free) + " free of " + size(disk.total);
        }
      } catch (error) { $("disk-status").textContent = error.message; }
      finally { control.disabled = false; }
    };
  }
  $("preferences").hidden = false;
  $("pref-registry").append($("image-settings"));
  $("pref-maintenance").append($("handler-controls"));
  $("image-settings-form").addEventListener("submit",e=>{e.preventDefault();e.stopImmediatePropagation();void savePreferences();});
  try {
    const saved = JSON.parse(localStorage.getItem("nib.display.v1"));
    if (saved?.time === "local") displaySettings.time = "local";
    if (saved?.theme === "contrast") displaySettings.theme = "contrast";
  } catch {}
  applyDisplaySettings();
  $("pref-time").lastElementChild.textContent = "Local · "+Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tabs = $("pref-nav").children;
  for (const button of tabs) button.onclick = () => {
    for (const item of tabs) {
      item.setAttribute("aria-pressed",String(item===button));
      $("pref-"+item.value).hidden = item !== button;
    }
  };
  tabs[0].click();
  const displayChange = () => {displayDirty=true;preferencesMessage("Unsaved display changes.");};
  $("pref-appearance").onchange = displayChange;
  $("pref-reset").onclick = () => {
    if (!confirm("Restore UTC and the light theme? Select Save settings to apply.")) return;
    $("pref-time").value = "UTC";
    $("pref-theme").value = "light";
    displayChange();
  };
  $("pref-save").onclick = savePreferences;
  $("image-settings-form").addEventListener("input",()=>preferencesMessage("Unsaved registry changes."));
  const setWeightPath = value => {
    $("pref-weights").value = value;
    $("pref-clear").disabled = !value;
    imageSettingsDirty = true;
    invalidatePreflight();
    preferencesMessage("Weight source changed. Save settings to apply.");
  };
  $("pref-choose").disabled = $("pref-clear").disabled = true;
  $("pref-choose").onclick = async () => {
    try {
      const path = await window.nibDesktop.chooseFolder();
      if (path) setWeightPath(path);
    } catch (err) {preferencesMessage(err.message,true);}
  };
  $("pref-clear").onclick = () => setWeightPath("");
  $("pref-runs").disabled = !window.nibDesktop.openRuns;
  $("pref-runs").onclick = async () => {
    try {await window.nibDesktop.openRuns();} catch (err) {preferencesMessage(err.message,true);}
  };
  $("pref-check").onclick = async () => {
    $("pref-check").disabled = true;
    $("pref-checked").textContent = "Checking…";
    try {
      await loadStatus();
      try {hostGPU = await window.nibDesktop.hostGPU();} catch {hostGPU = "Unavailable on this host";}
      paintPreferences();
      $("pref-checked").textContent = "Checked "+new Date().toISOString().slice(11,19)+" UTC";
    } finally { $("pref-check").disabled = false; }
  };
  $("pref-export").onclick = () => {
    const s = settingsOnline ? lastStatus : null;
    const report = {generated_at:new Date().toISOString(),desktop_ui:lastStatus?.desktop_ui,
      version:lastStatus?.version,handler:s?.handler_state || "unreachable",docker:s?.docker?.ok ?? null,
      active_jobs:s?.active_jobs ?? null,resource_error:s ? Boolean(s.resources_error) : null,
      checks:(s?.preflight || []).map(c=>({ok:Boolean(c.ok)}))};
    const a = el("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
    a.download = "nib-diagnostics-"+Date.now()+".json";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  };
}
