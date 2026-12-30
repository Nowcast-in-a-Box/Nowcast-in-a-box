import {alignedFrames, compatibilityIssue, validTime} from './comparison-data';
import {formatScaleValue, loadMapBundle} from './bundle';
import {MapController, rgb} from './map';
import comparisonCss from './comparison.css?inline';
import olCss from 'ol/ol.css?inline';

export type MapProduct = {
  run_id: string;
  model: string;
  sample: string;
  forecast: string;
  observation?: string;
};

type Mode = 'side' | 'observations' | 'blend';
type Loaded = Awaited<ReturnType<typeof loadMapBundle>>;

const markup = `
  <div class="compare-head"><div class="comparison-modes" role="group" aria-label="Comparison mode">
    <button type="button" data-mode="side">Side by side</button>
    <button type="button" data-mode="observations">Observations</button>
    <button type="button" data-mode="blend">Blend</button>
  </div><button data-field="save" disabled>Export view</button></div>
  <div class="comparison-controls">
    <label><b>A</b><select aria-label="Primary forecast" data-field="primary"></select></label>
    <button data-field="swap" title="Swap forecasts" aria-label="Swap forecasts">⇄</button>
    <label><b>B</b><select aria-label="Compare with" data-field="reference"></select></label>
    <span data-field="hint"></span>
  </div>
  <p data-field="status" role="status"></p>
  <div class="comparison-result" hidden>
    <div class="comparison-identities">
      <div data-field="left-name"></div><div data-field="right-name"></div>
    </div>
    <div class="comparison-maps">
      <div class="map comparison-map" data-field="left-map" aria-label="Primary forecast map" tabindex="0"></div>
      <div class="map comparison-map comparison-reference" data-field="right-map" aria-label="Reference map"></div>
      <div class="comparison-divider" data-field="divider" role="slider" aria-label="Swipe divider" tabindex="0">↔</div>
      <div class="zoom"><button data-field="plus" title="Zoom in">+</button><button data-field="minus" title="Zoom out">−</button>
      <button data-field="fit">Data</button><button data-field="world">World</button></div>
    </div>
    <label class="comparison-range" data-field="mix-label" hidden>
      <span data-field="mix-name">Reference opacity</span>
      <input data-field="mix" type="range" min="0" max="100" value="50" aria-label="Reference opacity">
    </label>
    <div class="transport">
      <button data-field="prev" aria-label="Previous frame">|‹</button>
      <button data-field="play">Play</button>
      <button data-field="next" aria-label="Next frame">›|</button>
    <label class="comparison-range">
      <span data-field="time-label">Forecast valid time (UTC)</span>
      <input data-field="time" type="range" min="0" max="0" value="0" aria-label="Forecast valid time (UTC)">
    </label>
    <select data-field="speed" aria-label="Playback speed"><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select></div>
    <div class="comparison-legend"><span data-field="legend-label"></span><span data-field="legend-scale" aria-hidden="true"></span><span data-field="legend-range"></span></div>
    <details class="comparison-attribution"><summary>Sources &amp; notes</summary><p data-field="attribution"></p></details>
  </div>`;

const utc = (time: string) => new Date(time).toISOString().replace('T',' ').replace('.000Z',' UTC').replace('Z',' UTC');
const shortName = (name: string) => name.split(' · ')[0].replace(/^pySTEPS LK .*/, 'pySTEPS LK');
const runLabel = (product: MapProduct) => [shortName(product.model), product.sample, product.run_id.slice(-8)].filter(Boolean).join(' · ');

export function mountComparison(host: HTMLElement, products: MapProduct[], runID: string, sampleID?: string) {
  const shadow = host.shadowRoot ?? host.attachShadow({mode: 'open'});
  const style = document.createElement('style');
  style.textContent = olCss + '\n' + comparisonCss;
  const panel = document.createElement('section');
  panel.className = 'forecast-comparison';
  panel.setAttribute('aria-label', 'Forecast Comparison');
  panel.innerHTML = markup;
  if (!document.getElementById('desktop-result-external')) panel.classList.add('detached');
  shadow.replaceChildren(style, panel);
  const field = <T extends HTMLElement = HTMLElement>(name: string) => panel.querySelector<T>('[data-field="' + name + '"]')!;
  const primary = field<HTMLSelectElement>('primary'), source = {value:'forecast'};
  const reference = field<HTMLSelectElement>('reference'), slider = field<HTMLInputElement>('time');
  const mix = field<HTMLInputElement>('mix'), status = field('status');
  const result = panel.querySelector<HTMLElement>('.comparison-result')!;
  const maps = panel.querySelector<HTMLElement>('.comparison-maps')!;
  const leftMap = field('left-map'), rightMap = field('right-map');
  const modes = [...panel.querySelectorAll<HTMLButtonElement>('[data-mode]')];
  const options = (values: MapProduct[]) => values.map(product => {
    const label = product.run_id === runID && product.sample === sampleID ? shortName(product.model) : runLabel(product);
    const option = new Option(label,product.forecast);
    option.title = runLabel(product);
    return option;
  });
  let mode: Mode = 'side';
  let controller: AbortController | undefined;
  let left: MapController | undefined, right: MapController | undefined;
  let loadedLeft: Loaded | undefined, loadedRight: Loaded | undefined;
  let frameRequest = 0;
  let pair: (number | undefined)[] = [];
  let selectedTime: number | undefined;
  let disposed = false;
  let pending = false;

  primary.replaceChildren(...options(products));
  primary.value = products.find(product => product.run_id === runID && product.sample === sampleID)?.forecast
    ?? products.find(product => product.run_id === runID)?.forecast ?? products[0]?.forecast ?? '';
  const saved = new URLSearchParams(location.hash.split('?')[1]);
  if (saved.has('a') && products.some(p=>p.forecast===saved.get('a'))) primary.value=saved.get('a')!;
  const selected = () => products.find(product => product.forecast === primary.value);
  const referenceProduct = () => products.find(product => product.forecast === reference.value);
  const save = field<HTMLButtonElement>('save');
  const divider = field('divider');
  const play = field<HTMLButtonElement>('play');
  const speed = field<HTMLSelectElement>('speed');
  let timer: number | undefined;
  const pause = () => {
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = 'Play';
  };
  const resetMaps = () => {
    pause();
    save.disabled = true;
    ++frameRequest;
    left?.dispose();
    right?.dispose();
    left = right = undefined;
    loadedLeft = loadedRight = undefined;
    pending = false;
    result.hidden = true;
    leftMap.replaceChildren();
    rightMap.replaceChildren();
  };
  const updateMode = () => {
    const observedMode = mode === 'observations';
    reference.disabled = observedMode;
    if (observedMode) source.value = 'observation';
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    if (source.value === 'observation') reference.value = 'obs';
    field<HTMLButtonElement>('swap').disabled = source.value === 'observation';
    field('hint').textContent = observedMode ? 'Drag the divider to compare' : mode === 'side' ? 'Linked maps' : '';
    divider.setAttribute('aria-valuenow', mix.value);
    field('mix-label').hidden = mode !== 'blend';
    field('mix-name').textContent = 'Reference opacity · '+mix.value+'%';
    mix.setAttribute('aria-label', field('mix-name').textContent!);
    maps.dataset.mode = mode;
    maps.style.setProperty('--compare-value', mix.value + '%');
    maps.style.setProperty('--compare-opacity', String(Number(mix.value) / 100));
    rightMap.tabIndex = mode === 'side' ? 0 : -1;
    right?.setLayer('terrain', {visible: mode !== 'blend', opacity: .56});
    right?.setLayer('boundaries', {visible: mode !== 'blend', opacity: 1});
    requestAnimationFrame(() => { left?.resize(); right?.resize(); });
  };
  const paintFrame = async () => {
    if (!left || !right || !loadedLeft || !loadedRight) return;
    save.disabled = true;
    const request = ++frameRequest;
    const index = Number(slider.value), refIndex = pair[index];
    const frame = loadedLeft.bundle.frames[index];
    selectedTime = validTime(frame.valid_time);
    const valid = utc(frame.valid_time);
    slider.setAttribute('aria-valuetext', valid);
    field('time-label').textContent = 'Valid ' + valid;
    primary.title = runLabel(selected()!);
    reference.title = source.value==='observation' ? 'Matching observations' : runLabel(referenceProduct()!);
    field('left-name').textContent = [
      selected()?.model, selected()?.run_id, 'Issued ' + utc(loadedLeft.bundle.init_time), 'T+' + frame.lead_seconds / 60 + ' min'
    ].join(' · ');
    field('right-name').textContent = source.value === 'observation'
      ? 'Observed · ' + valid
      : [referenceProduct()?.model, referenceProduct()?.run_id, 'Issued ' + utc(loadedRight.bundle.init_time),
          refIndex === undefined ? 'No matching frame' : 'T+' + loadedRight.bundle.frames[refIndex].lead_seconds / 60 + ' min'].join(' · ');
    for(const name of ['left-name','right-name']){
      const tag = field(name);
      tag.title = tag.textContent!;
      const parts = tag.title.split(' · ');
      tag.textContent = (name==='left-name'?'A   ':'B   ') + shortName(parts[0]) + ' · ' + parts.at(-1);
    }
    field('time-label').textContent += '   ·   T+' + frame.lead_seconds/60+' min   ·   '+(index+1)+' / '+pair.length;
    field<HTMLButtonElement>('prev').disabled = index===0;
    field<HTMLButtonElement>('next').disabled = index===pair.length-1;
    play.disabled = pair.length<2;
    maps.dataset.waitLeft = '';
    maps.dataset.waitRight = '';
    left.cancelPending();
    right.cancelPending();
    pending = true;
    status.textContent = '';
    let leftReady = false, rightReady = false;
    const jobs = [left.select(index, () => { leftReady = true; })];
    if (refIndex !== undefined) jobs.push(right.select(refIndex, () => { rightReady = true; }));
    await Promise.allSettled(jobs);
    if (disposed || request !== frameRequest) return;
    pending = false;
    save.disabled = !(leftReady && rightReady);
    if (leftReady) delete maps.dataset.waitLeft;
    if (rightReady) delete maps.dataset.waitRight;
    status.textContent = !leftReady || (refIndex !== undefined && !rightReady)
      ? 'A map frame could not be loaded. Select another time to try again.'
      : refIndex === undefined ? 'No reference frame at this exact valid time.' : '';
  };
  const renderPair = async () => {
    const sameArea = loadedLeft && [loadedLeft.bundle.extent.join(','), left?.map.getView()] as const;
    controller?.abort();
    const load = new AbortController();
    controller = load;
    resetMaps();
    updateMode();
    const product = selected();
    const rightURL = source.value === 'observation' ? product?.observation : reference.value;
    if (!product) {
      status.textContent = 'Generate visualization for a completed run to compare forecast products.';
      return;
    }
    if (!rightURL) {
      status.textContent = source.value === 'observation'
        ? 'No matching observations were saved for this forecast. Choose another forecast or generate visualization with target observations.'
        : 'Only one forecast product is available. Select matching observations or generate visualization for another forecast.';
      return;
    }
    status.textContent = 'Loading forecast products…';
    try {
      const [a, b] = await Promise.all([loadMapBundle(product.forecast, load.signal), loadMapBundle(rightURL, load.signal)]);
      if (disposed || load.signal.aborted) return;
      const issue = compatibilityIssue(a.bundle, b.bundle);
      if (issue) throw new Error(issue);
      pair = alignedFrames(a.bundle.frames, b.bundle.frames);
      if (!pair.some(index => index !== undefined)) throw new Error('These products share no exact valid times.');
      loadedLeft = a;
      loadedRight = b;
      result.hidden = false;
      const failed = (message: string) => {
        if (!disposed && !load.signal.aborted && !pending) status.textContent = message;
      };
      left = new MapController(leftMap, a.bundle, failed, a.bundleUrl);
      right = new MapController(rightMap, b.bundle, failed, b.bundleUrl);
      right.map.setView(left.map.getView());
      if(sameArea?.[0] === a.bundle.extent.join(',') && sameArea[1]){
        left.map.setView(sameArea[1]);
        right.map.setView(sameArea[1]);
      } else left.fit();
      const previous = a.bundle.frames.findIndex(frame => validTime(frame.valid_time) === selectedTime);
      slider.max = String(pair.length - 1);
      slider.value = String(previous >= 0 ? previous : pair.findIndex(index => index !== undefined));
      slider.disabled = pair.length === 1;
      const style = a.bundle.weather_style;
      field('legend-label').textContent = a.bundle.variable + ' (' + a.bundle.units + ')';
      field('legend-scale').style.background = 'linear-gradient(to right,' + style.colors.map(c => 'rgb(' + rgb(c).join(',') + ')').join(',') + ')';
      field('legend-range').textContent = formatScaleValue(style.min) + '–' + formatScaleValue(style.max);
      if (style.breaks) {
        field('legend-scale').style.background = 'linear-gradient(to right,'+style.colors.map((c,i)=>'rgb('+rgb(c).join(',')+') '+i*100/style.colors.length+'% '+(i+1)*100/style.colors.length+'%').join(',')+')';
        field('legend-range').textContent = style.breaks.join(' · ')+' mm/h';
      }
      field('attribution').textContent = [a.bundle.boundaries.attribution, a.bundle.terrain.attribution].filter(Boolean).join(' · ');
      updateMode();
      await paintFrame();
    } catch (error) {
      if (disposed || load.signal.aborted) return;
      resetMaps();
      status.textContent = error instanceof Error ? error.message : 'Could not load the comparison.';
    }
  };
  const populateReference = () => {
    const old = reference.value;
    const rest = products.filter(product => product.forecast !== primary.value);
    reference.replaceChildren(new Option('Matching observations','obs'));
    for (const local of [true,false]) {
      const group = document.createElement('optgroup');
      group.label = local ? 'This forecast cycle' : 'Other saved forecasts';
      group.append(...options(rest.filter(p=>(p.run_id===selected()?.run_id && p.sample===selected()?.sample)===local)));
      if(group.children.length)reference.append(group);
    }
    reference.value = old==='obs' || rest.some(p=>p.forecast===old) ? old : reference.options[1]?.value ?? 'obs';
    source.value = reference.value==='obs'?'observation':'forecast';
  };
  populateReference();
  if (saved.has('b') && Array.from(reference.options).some(o=>o.value===saved.get('b'))) {
    reference.value=saved.get('b')!;
    source.value=reference.value==='obs'?'observation':'forecast';
    mode=saved.get('mode')==='blend'?'blend':saved.get('mode')==='observations'?'observations':'side';
    mix.value=saved.get('mix') || '50';
    selectedTime=Number(saved.get('valid'));
  }
  const external=document.getElementById('desktop-result-external') as HTMLAnchorElement|null;
  if(external){
    external.hidden=false;
    external.onclick=()=>{
      const state=new URLSearchParams({a:primary.value,b:reference.value,mode,mix:mix.value,valid:String(selectedTime),sample:sampleID||''});
      external.href='#visualization/compare/run/'+runID+'?'+state;
    };
  }
  primary.onchange = () => { populateReference(); void renderPair(); };
  reference.onchange = () => {
    source.value = reference.value==='obs'?'observation':'forecast';
    void renderPair();
  };
  field('swap').onclick = () => {
    const old = primary.value;
    primary.value = reference.value;
    populateReference();
    reference.value = old;
    source.value = 'forecast';
    void renderPair();
  };
  const step = (delta:number) => {
    slider.value = String((Number(slider.value)+delta+pair.length)%pair.length);
    void paintFrame();
  };
  field('prev').onclick = () => {pause();step(-1);};
  field('next').onclick = () => {pause();step(1);};
  const start = () => {
    pause();
    play.textContent = 'Pause';
    timer = window.setInterval(()=>{if(!pending)step(1);},800/Number(speed.value));
  };
  play.onclick = () => timer===undefined?start():pause();
  speed.onchange = () => {if(timer!==undefined)start();};
  slider.oninput = () => { pause(); void paintFrame(); };
  mix.oninput = updateMode;
  const drag = (e:PointerEvent) => {
    if(!divider.hasPointerCapture(e.pointerId))return;
    const rect = maps.getBoundingClientRect();
    mix.value = String(Math.round((e.clientX-rect.left)*100/rect.width));
    updateMode();
  };
  divider.onpointerdown = e => {divider.setPointerCapture(e.pointerId);drag(e);};
  divider.onpointermove = drag;
  divider.onkeydown = e => {
    if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();
    mix.value = String(Number(mix.value)+(e.key==='ArrowLeft'?-2:2));
    updateMode();
  };
  field('plus').onclick = ()=>left?.zoom(1);
  field('minus').onclick = ()=>left?.zoom(-1);
  field('world').onclick = ()=>left?.fitWorld();
  field('fit').onclick = ()=>left?.fit();
  save.onclick = () => {
    if(!left || !right || save.disabled)return;
    pause();
    try {
      const canvas = document.createElement('canvas');
      const w = canvas.width = maps.clientWidth, h = maps.clientHeight;
      canvas.height = h+110;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle='#fff';
      ctx.fillRect(0,0,w,canvas.height);
      for(const map of [left,right]){
        map.map.renderSync();
        const size = map.map.getSize()!;
        const tile = document.createElement('canvas');
        [tile.width,tile.height]=size;
        map.drawView(tile.getContext('2d')!,size);
        ctx.save();
        if(map===right && mode==='blend')ctx.globalAlpha=Number(mix.value)/100;
        if(map===right && mode==='observations'){
          ctx.beginPath();ctx.rect(w*Number(mix.value)/100,0,w,h);ctx.clip();
        }
        ctx.drawImage(tile,map===right && mode==='side'?w-size[0]:0,0);
        ctx.restore();
      }
      if(mode==='observations')ctx.fillRect(w*Number(mix.value)/100,0,3,h);
      ctx.fillStyle='#153351';ctx.font='14px sans-serif';
      ctx.fillText(field('time-label').textContent+' · '+field('legend-label').textContent+' '+field('legend-range').textContent,12,h+20,w-24);
      ctx.fillText('A: '+field('left-name').title,12,h+44,w-24);
      ctx.fillText('B: '+field('right-name').title,12,h+66,w-24);
      ctx.fillText(field('attribution').textContent!,12,h+92,w-24);
      const link=document.createElement('a');
      link.download='NiB-comparison-'+selectedTime+'.png';
      link.href=canvas.toDataURL();link.click();
    } catch {status.textContent='Could not export the comparison. Please retry.';}
  };
  let lastForecast = '';
  for (const button of modes) button.onclick = () => {
    const wasSource = source.value;
    const next = button.dataset.mode as Mode;
    if(next==='observations' && mode!=='observations') lastForecast=reference.value;
    if(mode==='observations' && next!=='observations' && reference.options.length>1){
      reference.value=lastForecast;
      if(!reference.value)reference.selectedIndex=1;
      source.value=reference.value==='obs'?'observation':'forecast';
    }
    mode = next;
    updateMode();
    if (source.value !== wasSource || !left) void renderPair();
    else void paintFrame();
  };
  const resize = new ResizeObserver(() => { left?.resize(); right?.resize(); });
  resize.observe(maps);
  void renderPair();
  return () => {
    if(external)external.onclick=null;
    disposed = true;
    controller?.abort();
    resize.disconnect();
    resetMaps();
    shadow.replaceChildren();
  };
}
