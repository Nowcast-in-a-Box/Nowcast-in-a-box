'use strict';

const handler = document.getElementById('handler');
const docker = document.getElementById('docker');
const guidance = document.getElementById('guidance');
const checkButton = document.getElementById('check');
const openButton = document.getElementById('open');
let connected = false;
let busy = false;

function setBusy(value) {
  busy = value;
  checkButton.disabled = busy;
  openButton.disabled = busy || !connected;
}

async function check() {
  if (busy) return;
  connected = false;
  setBusy(true);
  handler.textContent = docker.textContent = 'Checking…';
  guidance.textContent = 'Checking local services…';
  try {
    const result = await window.nib.check();
    handler.textContent = result.handler;
    docker.textContent = result.docker;
    connected = result.connected === true;
    guidance.textContent = result.guidance || (connected
      ? 'Ready to open the workbench.' : 'Start the local Handler, then check again.');
  } catch {
    handler.textContent = docker.textContent = 'Unknown';
    guidance.textContent = 'The startup check failed. Check again to retry.';
  } finally {
    setBusy(false);
  }
}

async function openWorkbench() {
  if (busy || !connected) return;
  setBusy(true);
  guidance.textContent = 'Opening the workbench…';
  try {
    await window.nib.open();
    guidance.textContent = 'Workbench opened.';
  } catch {
    connected = false;
    guidance.textContent = 'The workbench could not open. Check again to reconnect.';
  } finally {
    setBusy(false);
  }
}

checkButton.addEventListener('click', check);
openButton.addEventListener('click', openWorkbench);
check();
