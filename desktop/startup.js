'use strict';

const handler = document.getElementById('handler');
const docker = document.getElementById('docker');
const guidance = document.getElementById('guidance');
const checks = document.getElementById('doctor-checks');
const checkButton = document.getElementById('check');
const openButton = document.getElementById('open');
const dataButton = document.getElementById('data-folder');
const demoButton = document.getElementById('demo');
const prepareButton = document.getElementById('prepare');
let connected = false;
let busy = false;

function setBusy(value) {
  busy = value;
  checkButton.disabled = value;
  for (const button of [openButton, dataButton, demoButton, prepareButton]) button.disabled = value || !connected;
}

function row(parent, name, status, message) {
  const div = document.createElement('div');
  const dt = document.createElement('dt');
  const dd = document.createElement('dd');
  dt.textContent = name;
  dd.textContent = status + (message ? ': ' + message : '');
  div.append(dt, dd);
  parent.append(div);
}

function render(result) {
  handler.textContent = result.handler;
  docker.textContent = result.docker;
  connected = result.connected === true;
  guidance.textContent = result.guidance || (connected ? 'Ready to open the workbench.' : 'Start the local Handler, then check again.');
  checks.replaceChildren();
  for (const check of result.checks || []) row(checks, check.name, check.status, check.message);
  for (const [name, group] of [['Diagnostics', result.resources?.diagnostics], ['Execution', result.resources?.execution]]) {
    if (!group) continue;
    const details = group.items?.map(item => `${item.id} (${item.status}${item.total_bytes ? ', ' + Math.floor(100 * item.downloaded_bytes / item.total_bytes) + '%' : ''})`).join(', ');
    row(checks, name, group.status, details + (group.message ? '. ' + group.message : ''));
  }
}

async function check() {
  if (busy) return;
  setBusy(true);
  handler.textContent = docker.textContent = 'Checking…';
  guidance.textContent = 'Checking local services, data and resources…';
  try {
    render(await window.nib.doctor());
  } catch (err) {
    connected = false;
    handler.textContent = docker.textContent = 'Unknown';
    guidance.textContent = 'The startup check failed. Check again to retry. ' + err.message;
  } finally {
    setBusy(false);
  }
}

async function action(button, work, success) {
  if (busy) return;
  const label = button.textContent;
  setBusy(true);
  button.textContent = 'Working…';
  guidance.textContent = 'This can take a moment. Keep NiB Desktop open.';
  try {
    const result = await work();
    render(await window.nib.doctor());
    if (success) guidance.textContent = success(result);
  } catch (err) {
    guidance.textContent = err.message;
  } finally {
    button.textContent = label;
    setBusy(false);
  }
}

async function prepare() {
  if (busy) return;
  setBusy(true);
  prepareButton.textContent = 'Preparing…';
  guidance.textContent = 'Downloading images and verifying pinned weights. This can take several minutes.';
  try {
    await window.nib.prepare();
    let result = await window.nib.doctor();
    render(result);
    const preparing = snapshot => ['preparing'].includes(snapshot?.diagnostics?.status) || ['preparing'].includes(snapshot?.execution?.status);
    while (preparing(result)) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      result = await window.nib.doctor();
      render(result);
    }
    guidance.textContent = 'Resource preparation finished. Review the statuses above before running a pipeline.';
  } catch (err) {
    guidance.textContent = 'Resource preparation failed: ' + err.message;
  } finally {
    prepareButton.textContent = 'Prepare demo resources';
    setBusy(false);
  }
}

async function openWorkbench(page) {
  if (busy || !connected) return;
  setBusy(true);
  guidance.textContent = 'Opening the workbench…';
  try {
    await window.nib.open(page);
    guidance.textContent = 'Workbench opened.';
  } catch (err) {
    connected = false;
    guidance.textContent = 'The workbench could not open. Check again to reconnect. ' + err.message;
  } finally {
    setBusy(false);
  }
}

checkButton.addEventListener('click', check);
openButton.addEventListener('click', () => openWorkbench(''));
dataButton.addEventListener('click', () => action(dataButton, () => window.nib.chooseDataFolder(), root => root ? 'CMA data folder selected. Check the sample status above.' : 'No folder selected.'));
demoButton.addEventListener('click', () => action(demoButton, () => window.nib.createDemo(), result => `Synthetic demo data and pipeline "${result.orderId}" are ready. Prepare resources, then open Execution to run it. This checks the workflow, not forecast skill.`));
prepareButton.addEventListener('click', prepare);
check();
