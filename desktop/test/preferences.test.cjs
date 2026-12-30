const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('settings IPC restricts GPU lookup and output opening to the trusted main frame', async () => {
  const handlers = new Map();
  const noop = () => {};
  let contents, opened;
  const electron = {
    app: {
      getVersion: () => '0.0.13', isPackaged: true, requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(), on: noop, getPath: () => '/profile',
      getGPUInfo: async () => ({gpuDevice: [{active:true,deviceString:'Local GPU',deviceId:123}]})
    },
    session: {defaultSession:{setPermissionRequestHandler:noop,setPermissionCheckHandler:noop}},
    ipcMain: {handle:(key,handler) => handlers.set(key,handler)},
    shell: {openPath:async folder => {opened=folder;return '';}},
    BrowserWindow: class {
      constructor() {
        this.webContents = contents = {mainFrame:{url:'http://127.0.0.1:8765/'},on:noop,setWindowOpenHandler:noop};
      }
      loadFile() {return Promise.resolve();}
      show() {}
      loadURL() {return Promise.resolve();}
    }
  };
  const runtime = {...require('../src/runtime.cjs'), prepareConfig:()=>({ports:{handler:8765,review:8766}}),ensureHandler:async()=>({})};
  const source = fs.readFileSync(path.join(__dirname,'../src/main.cjs'),'utf8');
  vm.runInNewContext(source,{__dirname,process:{resourcesPath:'/local',env:{}},
    require:id=>id==='electron'?electron:id==='./runtime.cjs'?runtime:require(id)});
  await new Promise(resolve=>setImmediate(resolve));
  const event={sender:contents,senderFrame:contents.mainFrame};
  const gpu=handlers.get('nib:host-gpu'), runs=handlers.get('nib:open-runs');
  for(const action of [gpu,runs,handlers.get('nib:arco')]) {
    await assert.rejects(action({...event,senderFrame:{url:contents.mainFrame.url}}));
    contents.mainFrame.url='https://example.invalid/';
    await assert.rejects(action(event));
    contents.mainFrame.url='http://127.0.0.1:8765/';
  }
  assert.equal(opened,undefined);
  assert.equal(await gpu(event),'Local GPU');
  await runs(event);
  assert.equal(opened,path.join('/profile','runs'));
});
