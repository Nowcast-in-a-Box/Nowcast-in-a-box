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
  <h3>Forecast Comparison</h3>
  <div class="comparison-controls">
    <label>Primary forecast<select data-field="primary"></select></label>
    <label>Compare with<select data-field="source">
      <option value="forecast">Another forecast</option><option value="observation">Matching observations</option>
    </select></label>
    <label data-field="reference-label">Reference forecast<select data-field="reference"></select></label>
  </div>
  <div class="comparison-modes" role="group" aria-label="Comparison mode">
    <button type="button" data-mode="side">Side by side</button>
    <button type="button" data-mode="observations">Observations</button>
    <button type="button" data-mode="blend">Blend</button>
  </div>
  <p data-field="status" role="status"></p>
  <div class="comparison-result" hidden>
    <div class="comparison-identities">
      <div data-field="left-name"></div><div data-field="right-name"></div>
    </div>
    <div class="comparison-maps">
      <div class="map comparison-map" data-field="left-map" aria-label="Primary forecast map" tabindex="0"></div>
      <div class="map comparison-map comparison-reference" data-field="right-map" aria-label="Reference map"></div>
      <div class="comparison-divider" aria-hidden="true"></div>
    </div>
    <label class="comparison-range" data-field="mix-label" hidden>
      <span data-field="mix-name">Reference opacity</span>
      <input data-field="mix" type="range" min="0" max="100" value="50" aria-label="Reference opacity">
    </label>
    <label class="comparison-range">
      <span data-field="time-label">Forecast valid time (UTC)</span>
      <input data-field="time" type="range" min="0" max="0" value="0" aria-label="Forecast valid time (UTC)">
    </label>
    <div class="comparison-legend"><span data-field="legend-label"></span><span data-field="legend-scale" aria-hidden="true"></span><span data-field="legend-range"></span></div>
    <p class="comparison-attribution" data-field="attribution"></p>
  </div>`;

const utc = (time: string) => new Date(time).toISOString().replace('T',' ').replace('.000Z',' UTC').replace('Z',' UTC');
const runLabel = (product: MapProduct) => [product.model, product.sample, product.run_id].filter(Boolean).join(' · ');

export function mountComparison(host: HTMLElement, products: MapProduct[], runID: string, sampleID?: string) {
  const shadow = host.shadowRoot ?? host.attachShadow({mode: 'open'});
  const style = document.createElement('style');
  style.textContent = olCss + '\n' + comparisonCss;
  const panel = document.createElement('section');
  panel.className = 'forecast-comparison';
  panel.setAttribute('aria-label', 'Forecast Comparison');
  panel.innerHTML = markup;
  shadow.replaceChildren(style, panel);
  const field = <T extends HTMLElement = HTMLElement>(name: string) => panel.querySelector<T>('[data-field="' + name + '"]')!;
  const primary = field<HTMLSelectElement>('primary'), source = field<HTMLSelectElement>('source');
  const reference = field<HTMLSelectElement>('reference'), slider = field<HTMLInputElement>('time');
  const mix = field<HTMLInputElement>('mix'), status = field('status');
  const result = panel.querySelector<HTMLElement>('.comparison-result')!;
  const maps = panel.querySelector<HTMLElement>('.comparison-maps')!;
  const leftMap = field('left-map'), rightMap = field('right-map');
  const modes = [...panel.querySelectorAll<HTMLButtonElement>('[data-mode]')];
  const options = (values: MapProduct[]) => values.map(product => new Option(runLabel(product), product.forecast));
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
  const selected = () => products.find(product => product.forecast === primary.value);
  const referenceProduct = () => products.find(product => product.forecast === reference.value);
  const resetMaps = () => {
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
    source.disabled = observedMode;
    if (observedMode) source.value = 'observation';
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    field('reference-label').hidden = source.value !== 'forecast';
    field('mix-label').hidden = mode === 'side';
    field('mix-name').textContent = observedMode ? 'Swipe divider' : 'Reference opacity';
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
    const request = ++frameRequest;
    const index = Number(slider.value), refIndex = pair[index];
    const frame = loadedLeft.bundle.frames[index];
    selectedTime = validTime(frame.valid_time);
    const valid = utc(frame.valid_time);
    slider.setAttribute('aria-valuetext', valid);
    field('time-label').textContent = 'Valid ' + valid;
    field('left-name').textContent = [
      selected()?.model, selected()?.run_id, 'Issued ' + utc(loadedLeft.bundle.init_time), 'T+' + frame.lead_seconds / 60 + ' min'
    ].join(' · ');
    field('right-name').textContent = source.value === 'observation'
      ? 'Observed · ' + valid
      : [referenceProduct()?.model, referenceProduct()?.run_id, 'Issued ' + utc(loadedRight.bundle.init_time),
          refIndex === undefined ? 'No matching frame' : 'T+' + loadedRight.bundle.frames[refIndex].lead_seconds / 60 + ' min'].join(' · ');
    maps.dataset.waitLeft = '';
    maps.dataset.waitRight = '';
    left.cancelPending();
    right.cancelPending();
    pending = true;
    status.textContent = 'Loading maps…';
    let leftReady = false, rightReady = false;
    const jobs = [left.select(index, () => { leftReady = true; })];
    if (refIndex !== undefined) jobs.push(right.select(refIndex, () => { rightReady = true; }));
    await Promise.allSettled(jobs);
    if (disposed || request !== frameRequest) return;
    pending = false;
    if (leftReady) delete maps.dataset.waitLeft;
    if (rightReady) delete maps.dataset.waitRight;
    status.textContent = !leftReady || (refIndex !== undefined && !rightReady)
      ? 'A map frame could not be loaded. Select another time to try again.'
      : refIndex === undefined ? 'No reference frame at this exact valid time.' : '';
  };
  const renderPair = async () => {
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
      left.fit();
      const previous = a.bundle.frames.findIndex(frame => validTime(frame.valid_time) === selectedTime);
      slider.max = String(pair.length - 1);
      slider.value = String(previous >= 0 ? previous : pair.findIndex(index => index !== undefined));
      slider.disabled = pair.length === 1;
      const style = a.bundle.weather_style;
      field('legend-label').textContent = a.bundle.variable + ' (' + a.bundle.units + ')';
      field('legend-scale').style.background = 'linear-gradient(to right,' + style.colors.map(c => 'rgb(' + rgb(c).join(',') + ')').join(',') + ')';
      field('legend-range').textContent = formatScaleValue(style.min) + '–' + formatScaleValue(style.max);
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
    reference.replaceChildren(...options(rest));
    reference.value = rest.some(product => product.forecast === old) ? old : rest[0]?.forecast ?? '';
    reference.disabled = !rest.length;
    return rest.length > 0;
  };
  const hasOther = populateReference();
  if (!hasOther && selected()?.observation) source.value = 'observation';
  primary.onchange = () => { populateReference(); void renderPair(); };
  source.onchange = reference.onchange = () => { void renderPair(); };
  slider.oninput = () => { void paintFrame(); };
  mix.oninput = updateMode;
  for (const button of modes) button.onclick = () => {
    const wasSource = source.value;
    mode = button.dataset.mode as Mode;
    updateMode();
    if (source.value !== wasSource || !left) void renderPair();
    else void paintFrame();
  };
  const resize = new ResizeObserver(() => { left?.resize(); right?.resize(); });
  resize.observe(maps);
  void renderPair();
  return () => {
    disposed = true;
    controller?.abort();
    resize.disconnect();
    resetMaps();
    shadow.replaceChildren();
  };
}
