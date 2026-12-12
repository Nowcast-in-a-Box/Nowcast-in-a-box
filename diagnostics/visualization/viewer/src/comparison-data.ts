import type {Bundle, Frame} from './types';

export function validTime(value: string) {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
}

export function alignedFrames(primary: Frame[], reference: Frame[]) {
  const byTime = new Map(reference.map((frame, index) => [validTime(frame.valid_time), index]));
  return primary.map(frame => {
    const time = validTime(frame.valid_time);
    return Number.isFinite(time) ? byTime.get(time) : undefined;
  });
}

export function compatibilityIssue(primary: Bundle, reference: Bundle) {
  if (primary.variable !== reference.variable || primary.units !== reference.units)
    return 'Choose products with the same variable and units.';
  const [ax, ay, bx, by] = primary.extent;
  const [cx, cy, dx, dy] = reference.extent;
  if (Math.max(ax,cx) >= Math.min(bx,dx) || Math.max(ay,cy) >= Math.min(by,dy))
    return 'These products do not overlap geographically.';
  const style = ({min, max, step, colors, over}: Bundle['weather_style']) => JSON.stringify([min, max, step, colors, over]);
  if (style(primary.weather_style) !== style(reference.weather_style))
    return 'These products use different color scales.';
  return '';
}

