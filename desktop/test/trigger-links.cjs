const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

// Pass an isolated Handler URL with a trigger that has pending and verified runs.
(async () => {
  const base = new URL(process.argv[2]);
  assert.equal(base.hostname, '127.0.0.1');
  const browser = await chromium.launch({channel:'chrome'});
  try {
    const p = await browser.newPage({viewport:{width:1440,height:900}});
    p.setDefaultTimeout(8000);
    await p.addInitScript(() => { window.nibDesktop = {chooseFolder:async () => null}; });
    const response = p.waitForResponse(r => r.url().endsWith('/v1/triggers'));
    await p.goto(base.href + '#triggers');
    const [trigger] = (await (await response).json()).triggers;
    for (const [label,id] of [['View last run',trigger.last_run_id],['Oldest pending run',trigger.pending_checks[0].run],['Last verified run',trigger.verified_run]]) {
      const link = p.getByRole('link',{name:label,exact:true}).first();
      await link.click();
      console.log(label,p.url());
      await p.waitForSelector('#run-summary:not(:empty)');
      assert.equal(new URL(p.url()).hash, '#history/run/' + id);
      assert.equal(await p.innerText('#run-title'), 'Run · ' + id);
      assert.equal(await p.innerText('#run-detail-error'),'');
      if (label === 'View last run' && process.env.NIB_SCREENSHOT) await p.screenshot({path:process.env.NIB_SCREENSHOT});
      await p.goBack();
      await p.waitForSelector('#triggers-view:visible');
    }
  } finally { await browser.close(); }
})().catch(e => {console.error(e);process.exitCode=1;});
