export function formatCompactCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString('ko-KR');
}

export function getHeatmapBackground(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) {
    return 'rgba(30, 41, 59, 0.85)';
  }
  const ratio = Math.min(1, Math.sqrt(count / maxCount));
  const hue = Math.round(210 - ratio * 195);
  const sat = Math.round(65 + ratio * 25);
  const light = Math.round(24 + ratio * 24);
  return `hsl(${hue}, ${sat}%, ${light}%)`;
}

export function getHeatmapLegendStops(): string[] {
  return [0, 0.2, 0.45, 0.7, 1].map((ratio) => {
    if (ratio === 0) return 'rgba(30, 41, 59, 0.85)';
    const hue = Math.round(210 - ratio * 195);
    const sat = Math.round(65 + ratio * 25);
    const light = Math.round(24 + ratio * 24);
    return `hsl(${hue}, ${sat}%, ${light}%)`;
  });
}
