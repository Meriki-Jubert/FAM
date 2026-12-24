import type { WrappedCardDTO, WrappedCardTheme } from '../types';

export interface WrappedPalette {
  bgStart: string;
  bgEnd: string;
  accent: string;
  accentSoft: string;
  text: string;
  muted: string;
  surface: string;
  border: string;
  tailwindGradient: string;
  tailwindAccent: string;
}

export const WRAPPED_PALETTES: Record<WrappedCardTheme, WrappedPalette> = {
  midnight: {
    bgStart: '#0B1220',
    bgEnd: '#1E293B',
    accent: '#93C5FD',
    accentSoft: 'rgba(147, 197, 253, 0.16)',
    text: '#F8FAFC',
    muted: '#CBD5E1',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#0B1220] via-[#132038] to-[#1E293B]',
    tailwindAccent: 'text-blue-300',
  },
  emerald: {
    bgStart: '#062C22',
    bgEnd: '#0F4C3A',
    accent: '#6EE7B7',
    accentSoft: 'rgba(110, 231, 183, 0.16)',
    text: '#F0FDF4',
    muted: '#D1FAE5',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#062C22] via-[#0A3D2F] to-[#0F4C3A]',
    tailwindAccent: 'text-emerald-300',
  },
  ocean: {
    bgStart: '#0A2540',
    bgEnd: '#134E6F',
    accent: '#7DD3FC',
    accentSoft: 'rgba(125, 211, 252, 0.16)',
    text: '#F0F9FF',
    muted: '#BAE6FD',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#0A2540] via-[#0E3A5B] to-[#134E6F]',
    tailwindAccent: 'text-sky-300',
  },
  amber: {
    bgStart: '#3B1F0B',
    bgEnd: '#6B3410',
    accent: '#FCD34D',
    accentSoft: 'rgba(252, 211, 77, 0.16)',
    text: '#FFFBEB',
    muted: '#FDE68A',
    surface: 'rgba(255, 255, 255, 0.09)',
    border: 'rgba(255, 255, 255, 0.18)',
    tailwindGradient: 'from-[#3B1F0B] via-[#51290D] to-[#6B3410]',
    tailwindAccent: 'text-amber-300',
  },
  plum: {
    bgStart: '#2B132D',
    bgEnd: '#4A1D4D',
    accent: '#F9A8D4',
    accentSoft: 'rgba(249, 168, 212, 0.16)',
    text: '#FDF2F8',
    muted: '#FBCFE8',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#2B132D] via-[#3A183D] to-[#4A1D4D]',
    tailwindAccent: 'text-pink-200',
  },
  slate: {
    bgStart: '#18181B',
    bgEnd: '#334155',
    accent: '#E2E8F0',
    accentSoft: 'rgba(226, 232, 240, 0.14)',
    text: '#F8FAFC',
    muted: '#CBD5E1',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#18181B] via-[#273244] to-[#334155]',
    tailwindAccent: 'text-slate-200',
  },
  teal: {
    bgStart: '#083344',
    bgEnd: '#115E59',
    accent: '#5EEAD4',
    accentSoft: 'rgba(94, 234, 212, 0.16)',
    text: '#F0FDFA',
    muted: '#CCFBF1',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#083344] via-[#0C4A54] to-[#115E59]',
    tailwindAccent: 'text-teal-300',
  },
  copper: {
    bgStart: '#3F1D1D',
    bgEnd: '#7C2D12',
    accent: '#FDBA74',
    accentSoft: 'rgba(253, 186, 116, 0.18)',
    text: '#FFF7ED',
    muted: '#FED7AA',
    surface: 'rgba(255, 255, 255, 0.08)',
    border: 'rgba(255, 255, 255, 0.16)',
    tailwindGradient: 'from-[#3F1D1D] via-[#5C2416] to-[#7C2D12]',
    tailwindAccent: 'text-orange-200',
  },
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        break;
      }
    }
  }
  lines.push(current);
  if (lines.length > maxLines) {
    lines.length = maxLines;
  }
  return lines;
}

/**
 * Generates a 1080x1350 PNG entirely in the browser using HTML5 Canvas.
 * Zero network requests, zero external libraries, zero CDNs.
 */
export async function renderWrappedCardToBlob(
  card: WrappedCardDTO,
  cardIndex: number,
  totalCards: number,
): Promise<Blob> {
  const W = 1080;
  const H = 1350;
  const P = 88;
  const contentW = W - P * 2;
  const palette = WRAPPED_PALETTES[card.theme] ?? WRAPPED_PALETTES.midnight;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas rendering is not available.');
  }

  // Wait briefly for bundled local fonts if available
  if (document.fonts && typeof document.fonts.ready === 'object') {
    await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 250))]);
  }

  const fontSans = '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif';
  const fontMono = '"JetBrains Mono", ui-monospace, monospace';

  // Background gradient
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, palette.bgStart);
  grad.addColorStop(1, palette.bgEnd);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle editorial geometric rings (non-glow, crisp architectural circles)
  ctx.save();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(W - 60, 140, 290, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(W - 60, 140, 410, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = palette.accentSoft;
  ctx.beginPath();
  ctx.arc(120, H - 180, 220, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Top progress indicator bar
  const barGap = 8;
  const segCount = Math.max(1, totalCards);
  const segW = (contentW - barGap * (segCount - 1)) / segCount;
  for (let i = 0; i < segCount; i += 1) {
    ctx.fillStyle = i <= cardIndex ? palette.text : 'rgba(255,255,255,0.22)';
    drawRoundedRect(ctx, P + i * (segW + barGap), 64, segW, 6, 3);
    ctx.fill();
  }

  // Kicker + period label
  ctx.fillStyle = palette.accent;
  ctx.font = `600 26px ${fontSans}`;
  ctx.fillText(card.kicker, P, 148);

  ctx.fillStyle = palette.muted;
  ctx.font = `500 24px ${fontSans}`;
  const rightMeta = `${card.periodLabel}`;
  const rmW = ctx.measureText(rightMeta).width;
  if (rmW < contentW * 0.52) {
    ctx.fillText(rightMeta, W - P - rmW, 148);
  }

  // Title
  ctx.fillStyle = palette.text;
  ctx.font = `700 48px ${fontSans}`;
  const titleLines = wrapText(ctx, card.title, contentW, 2);
  let y = 260;
  for (const line of titleLines) {
    ctx.fillText(line, P, y);
    y += 60;
  }

  // Dominant Hero Value
  const heroLen = card.heroValue.length;
  const heroSize = heroLen > 18 ? 72 : heroLen > 12 ? 92 : heroLen > 8 ? 116 : 148;
  ctx.fillStyle = palette.text;
  ctx.font = `700 ${heroSize}px ${card.type === 'intro' || card.type === 'recap' || card.type === 'favourite_time' ? fontSans : fontMono}`;
  const heroLines = wrapText(ctx, card.heroValue, contentW, 2);
  y += heroSize * 0.65 + 40;
  for (let i = 0; i < heroLines.length; i += 1) {
    const line = heroLines[i];
    ctx.fillText(line, P, y);
    if (i === heroLines.length - 1 && card.heroUnit) {
      const lw = ctx.measureText(line).width;
      ctx.fillStyle = palette.accent;
      ctx.font = `600 46px ${fontSans}`;
      if (lw + 18 + ctx.measureText(card.heroUnit).width <= contentW) {
        ctx.fillText(card.heroUnit, P + lw + 18, y);
      } else {
        y += 58;
        ctx.fillText(card.heroUnit, P, y);
      }
      ctx.fillStyle = palette.text;
    }
    y += heroSize * 1.05;
  }

  // Subtitle
  ctx.fillStyle = palette.muted;
  ctx.font = `400 32px ${fontSans}`;
  const subLines = wrapText(ctx, card.subtitle, contentW, 3);
  y += 12;
  for (const line of subLines) {
    ctx.fillText(line, P, y);
    y += 46;
  }

  // Optional horizontal comparison bars
  if (card.bars && card.bars.length > 0) {
    y += 46;
    for (const bar of card.bars.slice(0, 4)) {
      ctx.fillStyle = palette.text;
      ctx.font = `600 26px ${fontSans}`;
      ctx.fillText(bar.label, P, y);

      ctx.fillStyle = palette.accent;
      ctx.font = `600 26px ${fontMono}`;
      const vw = ctx.measureText(bar.valueLabel).width;
      ctx.fillText(bar.valueLabel, W - P - vw, y);

      y += 16;
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      drawRoundedRect(ctx, P, y, contentW, 18, 9);
      ctx.fill();

      const fillW = Math.max(18, Math.round((Math.min(100, Math.max(0, bar.percent)) / 100) * contentW));
      ctx.fillStyle = palette.accent;
      drawRoundedRect(ctx, P, y, fillW, 18, 9);
      ctx.fill();
      y += 62;
    }
  }

  // Optional earned items (badges / crowns)
  if (card.items && card.items.length > 0) {
    y += 38;
    for (const item of card.items.slice(0, 5)) {
      ctx.fillStyle = palette.surface;
      drawRoundedRect(ctx, P, y - 40, contentW, 64, 16);
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, P, y - 40, contentW, 64, 16);
      ctx.stroke();

      ctx.fillStyle = palette.text;
      ctx.font = `600 27px ${fontSans}`;
      ctx.fillText(wrapText(ctx, item, contentW - 56, 1)[0] ?? item, P + 28, y + 2);
      y += 80;
    }
  }

  // Optional details grid above footer
  if (card.details.length > 0) {
    const rowY = H - 290;
    const cols = Math.min(2, card.details.length);
    const gap = 24;
    const boxW = (contentW - gap * (cols - 1)) / cols;
    const shown = card.details.slice(0, 4);
    for (let i = 0; i < shown.length; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const bx = P + col * (boxW + gap);
      const by = rowY + (shown.length > 2 ? (row - 1) * 116 : 0);

      ctx.fillStyle = palette.surface;
      drawRoundedRect(ctx, bx, by, boxW, 98, 20);
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, bx, by, boxW, 98, 20);
      ctx.stroke();

      ctx.fillStyle = palette.muted;
      ctx.font = `500 21px ${fontSans}`;
      ctx.fillText(shown[i].label, bx + 26, by + 36);

      ctx.fillStyle = palette.text;
      ctx.font = `700 30px ${fontMono}`;
      const valText = wrapText(ctx, shown[i].value, boxW - 52, 1)[0] ?? shown[i].value;
      ctx.fillText(valText, bx + 26, by + 76);
    }
  }

  // Clean footer hairline & branding
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(P, H - 122);
  ctx.lineTo(W - P, H - 122);
  ctx.stroke();

  ctx.fillStyle = palette.text;
  ctx.font = `700 26px ${fontSans}`;
  ctx.fillText('FAMS', P, H - 72);

  ctx.fillStyle = palette.muted;
  ctx.font = `500 24px ${fontSans}`;
  ctx.fillText(`${card.studentName} · ${card.dateRangeLabel}`, P + 100, H - 72);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not export card image.'));
      },
      'image/png',
    );
  });
}

export async function downloadWrappedCardImage(
  card: WrappedCardDTO,
  cardIndex: number,
  totalCards: number,
): Promise<void> {
  const blob = await renderWrappedCardToBlob(card, cardIndex, totalCards);
  const url = URL.createObjectURL(blob);
  const safePeriod = card.periodLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'semester';
  const safeCard = card.id.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const link = document.createElement('a');
  link.href = url;
  link.download = `fams-wrapped-${safePeriod}-${safeCard}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
