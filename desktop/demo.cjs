'use strict';

const fs = require('node:fs');
const path = require('node:path');

const START = Date.UTC(2026, 6, 30, 21, 24);
const SIZE = 512;

function stamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '');
}

function syntheticFrame(index) {
  const header = Buffer.alloc(256);
  header.writeInt32LE(SIZE, 148);
  header.writeInt32LE(SIZE, 152);
  for (const [offset, value] of [[124, 29.44], [128, 115.44], [132, 34.56], [136, 120.56]]) {
    header.writeInt32LE(Math.round(value * 1000), offset);
  }
  header.writeInt16LE(0, 166);
  const payload = Buffer.alloc(SIZE * SIZE * 2);
  const cx = 180 + index * 3.6;
  const cy = 256 + Math.sin(index / 4) * 8;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const distance = ((x - cx) ** 2 + (y - cy) ** 2) / (2 * 35 ** 2);
      const echo = Math.round((5 + 43 * Math.exp(-distance)) * 10);
      payload.writeInt16LE(echo > 80 ? echo : -1280, (y * SIZE + x) * 2);
    }
  }
  return Buffer.concat([header, payload]);
}

function createSyntheticDemo(root) {
  const dataRoot = path.join(root, 'cma_radar');
  const output = path.join(dataRoot, '20260730', 'CREF');
  fs.mkdirSync(output, { recursive: true });
  for (let index = 0; index < 26; index++) {
    const data = new Date(START + index * 6 * 60 * 1000);
    const value = stamp(data);
    const name = `Z_RADA_C_BABJ_${stamp(new Date(data.getTime() + 60000))}_P_DOR_ACHN_CREF_${value.slice(0, 8)}_${value.slice(8)}.bin`;
    fs.writeFileSync(path.join(output, name), syntheticFrame(index));
  }
  return dataRoot;
}

function demoOrder() {
  return {
    schema_version: 'nib.order.v1',
    order_id: 'nib-synthetic-demo',
    data_id: 'cma_radar',
    event_id: '20260730',
    sample_starts: ['2026-07-30T21:24:00Z'],
    models: ['pysteps_lk'],
    region: { center_lon: 118, center_lat: 32 },
    verification: { models: ['pysteps_lk'], methods: ['mae', 'fss'], levels: [10, 20, 30], half_windows: [1, 3] },
    visualization: { models: ['pysteps_lk'] },
  };
}

module.exports = { createSyntheticDemo, demoOrder };
