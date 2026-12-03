import { getHWKeyInfo } from '../models/keycodes';
import { KeyboardLayoutDef } from '../models/layouts';
import { formatCompactCount, getHeatmapBackground, getHeatmapLegendStops } from './heatmapTheme';
import { getLocalDateKey, PressAnalytics, SWITCH_LIFETIME_PRESSES } from './pressHistory';

export interface HeatmapCardExportParams {
  layout: KeyboardLayoutDef;
  modelTitle: string;
  modelSubtitle: string;
  firmwareVersion: string;
  macLabels: boolean;
  analytics: PressAnalytics;
}

const CARD_WIDTH = 1440;
const CARD_HEIGHT = 860;
const FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Pretendard', 'Apple SD Gothic Neo', 'Segoe UI', sans-serif";
const MONO_FAMILY = "ui-monospace, SFMono-Regular, Menlo, monospace";

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function getModeBadgeText(analytics: PressAnalytics): string {
  if (analytics.mode === 'total' || !analytics.baselineDateKey) {
    return '누적 전체 히트맵';
  }
  if (analytics.mode === 'prev') {
    return `직전 기록(${analytics.baselineDateKey}) 대비 증분`;
  }
  if (analytics.mode === '7d') {
    return `최근 7일(${analytics.baselineDateKey} 이후) 증분`;
  }
  return `최근 30일(${analytics.baselineDateKey} 이후) 증분`;
}

export function renderHeatmapCardCanvas(params: HeatmapCardExportParams): HTMLCanvasElement {
  const { layout, modelTitle, modelSubtitle, firmwareVersion, macLabels, analytics } = params;
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D Canvas 컨텍스트를 생성할 수 없습니다.');
  }

  // 1. Background
  const bgGrad = ctx.createRadialGradient(
    CARD_WIDTH * 0.5,
    0,
    80,
    CARD_WIDTH * 0.5,
    CARD_HEIGHT * 0.4,
    CARD_WIDTH * 0.9
  );
  bgGrad.addColorStop(0, '#131c31');
  bgGrad.addColorStop(1, '#0b1120');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // Outer frame
  drawRoundedRect(ctx, 20, 20, CARD_WIDTH - 40, CARD_HEIGHT - 40, 24);
  ctx.fillStyle = 'rgba(17, 24, 39, 0.88)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.stroke();

  // 2. Header
  const todayLabel = getLocalDateKey();
  ctx.fillStyle = '#f1f5f9';
  ctx.font = `700 32px ${FONT_FAMILY}`;
  ctx.fillText(`${modelTitle} 타건 히트맵 리포트`, 56, 76);

  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 17px ${FONT_FAMILY}`;
  ctx.fillText(
    `${modelSubtitle} · FW ${firmwareVersion || 'N/A'} · 기준일 ${todayLabel}`,
    56,
    108
  );

  // Mode badge on right
  const badgeText = getModeBadgeText(analytics);
  ctx.font = `600 16px ${FONT_FAMILY}`;
  const badgeWidth = ctx.measureText(badgeText).width + 36;
  const badgeX = CARD_WIDTH - 56 - badgeWidth;
  drawRoundedRect(ctx, badgeX, 50, badgeWidth, 38, 19);
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
  ctx.stroke();
  ctx.fillStyle = '#bae6fd';
  ctx.fillText(badgeText, badgeX + 18, 75);

  // 3. Keyboard plate box
  const plateBoxX = 56;
  const plateBoxY = 136;
  const plateBoxW = CARD_WIDTH - 112;
  const plateBoxH = 440;

  drawRoundedRect(ctx, plateBoxX, plateBoxY, plateBoxW, plateBoxH, 18);
  ctx.fillStyle = '#090d16';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.stroke();

  const innerPad = 24;
  const availW = plateBoxW - innerPad * 2;
  const availH = plateBoxH - innerPad * 2;
  const unitPx = Math.min(availW / layout.widthU, availH / layout.heightU);
  const gapPx = Math.max(3, unitPx * 0.085);

  const totalKbW = layout.widthU * unitPx;
  const totalKbH = layout.heightU * unitPx;
  const offsetX = plateBoxX + (plateBoxW - totalKbW) / 2;
  const offsetY = plateBoxY + (plateBoxH - totalKbH) / 2;

  for (const key of layout.keys) {
    const kx = offsetX + key.x * unitPx;
    const ky = offsetY + key.y * unitPx;
    const kw = key.w * unitPx - gapPx;
    const kh = key.h * unitPx - gapPx;

    const count = analytics.effectiveCounts[key.keyIndex - 1] ?? 0;
    const bg = getHeatmapBackground(count, analytics.maxKeyCount);

    drawRoundedRect(ctx, kx, ky, kw, kh, 7);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle =
      count > 0 && count === analytics.maxKeyCount
        ? 'rgba(251, 191, 36, 0.85)'
        : 'rgba(148, 163, 184, 0.24)';
    ctx.stroke();

    const info = getHWKeyInfo(key.defaultTop);
    const label = macLabels ? info.macLabel : info.winLabel;
    const shortLabel = label.length > 6 ? label.slice(0, 6) : label;

    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.max(10, Math.round(unitPx * 0.22))}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.fillText(shortLabel, kx + kw / 2, ky + kh * 0.45);

    ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
    ctx.font = `500 ${Math.max(9, Math.round(unitPx * 0.19))}px ${MONO_FAMILY}`;
    ctx.fillText(formatCompactCount(count), kx + kw / 2, ky + kh * 0.78);
  }
  ctx.textAlign = 'left';

  // 4. Bottom 4 Insight Cards
  const cardY = 602;
  const cardH = 166;
  const cardGap = 16;
  const cardW = (CARD_WIDTH - 112 - cardGap * 3) / 4;

  const cards = [
    {
      title: analytics.mode === 'total' ? '총 누적 타건 수' : '기간 내 타건 수',
      value: `${analytics.totalPresses.toLocaleString('ko-KR')}회`,
      sub:
        analytics.deltaFromBaseline !== null && analytics.mode === 'total'
          ? `직전 기록 대비 +${analytics.deltaFromBaseline.toLocaleString('ko-KR')}회`
          : `최다 키: ${analytics.topKeys[0]?.label ?? '—'} (${(analytics.topKeys[0]?.count ?? 0).toLocaleString('ko-KR')}회)`,
    },
    {
      title: '최다 입력 TOP 3',
      value:
        analytics.topKeys
          .slice(0, 3)
          .map((k, idx) => `${idx + 1}. ${k.label}`)
          .join('  ') || '데이터 없음',
      sub: analytics.topKeys[0]
        ? `1위 비중 ${analytics.topKeys[0].sharePercent.toFixed(1)}% (${formatCompactCount(analytics.topKeys[0].count)})`
        : '키보드를 연결해 읽어오세요',
    },
    {
      title: '왼손 / 오른손 밸런스',
      value: `${analytics.leftHandPercent}%  :  ${analytics.rightHandPercent}%`,
      sub: `왼손 ${formatCompactCount(analytics.leftHandCount)} · 오른손 ${formatCompactCount(analytics.rightHandCount)}`,
      balanceLeft: analytics.leftHandPercent,
    },
    {
      title: '최다 키 수명 사용률',
      value: `${analytics.wearPercent.toFixed(2)}%`,
      sub: `공식 스펙 ${(SWITCH_LIFETIME_PRESSES / 10_000).toLocaleString('ko-KR')}만 회 기준`,
    },
  ];

  cards.forEach((c, i) => {
    const cx = 56 + i * (cardW + cardGap);
    drawRoundedRect(ctx, cx, cardY, cardW, cardH, 14);
    ctx.fillStyle = 'rgba(30, 41, 59, 0.58)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 15px ${FONT_FAMILY}`;
    ctx.fillText(c.title, cx + 20, cardY + 34);

    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 26px ${FONT_FAMILY}`;
    ctx.fillText(c.value, cx + 20, cardY + 80);

    if (typeof c.balanceLeft === 'number') {
      const barX = cx + 20;
      const barY = cardY + 102;
      const barW = cardW - 40;
      drawRoundedRect(ctx, barX, barY, barW, 10, 5);
      ctx.fillStyle = '#334155';
      ctx.fill();

      const leftW = Math.max(8, (barW * c.balanceLeft) / 100);
      drawRoundedRect(ctx, barX, barY, leftW, 10, 5);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
    }

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 14px ${FONT_FAMILY}`;
    ctx.fillText(c.sub, cx + 20, cardY + 138);
  });

  // 5. Footer & Legend
  const legendStops = getHeatmapLegendStops();
  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 14px ${FONT_FAMILY}`;
  ctx.fillText('적음', 56, 812);

  legendStops.forEach((color, idx) => {
    const lx = 96 + idx * 24;
    drawRoundedRect(ctx, lx, 798, 20, 16, 4);
    ctx.fillStyle = color;
    ctx.fill();
  });

  ctx.fillStyle = '#94a3b8';
  ctx.fillText('많음', 96 + legendStops.length * 24 + 6, 812);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748b';
  ctx.font = `600 15px ${FONT_FAMILY}`;
  ctx.fillText('Generated by GTune For Web (WebHID)', CARD_WIDTH - 56, 812);
  ctx.textAlign = 'left';

  return canvas;
}

export function renderHeatmapCardToBlob(params: HeatmapCardExportParams): Promise<Blob> {
  const canvas = renderHeatmapCardCanvas(params);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('PNG 이미지 생성에 실패했습니다.'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

export async function downloadHeatmapCardPng(params: HeatmapCardExportParams): Promise<string> {
  const blob = await renderHeatmapCardToBlob(params);
  const url = URL.createObjectURL(blob);
  const dateStamp = getLocalDateKey().replace(/-/g, '');
  const filename = `GTune_${params.modelTitle}_heatmap_${dateStamp}.png`;
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return filename;
}

export async function copyHeatmapCardToClipboard(
  params: HeatmapCardExportParams
): Promise<void> {
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    throw new Error('현재 브라우저 환경에서는 이미지 클립보드 복사를 지원하지 않습니다.');
  }
  const blob = await renderHeatmapCardToBlob(params);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}
