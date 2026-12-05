import type { PlayerSessionStats, SettlementTransaction } from './loc-core';

export interface LocShareSummaryInput {
  title: string;
  updatedAt?: string;
  totalRounds: number;
  adjustmentCount: number;
  playerStats: PlayerSessionStats[];
  settlements: SettlementTransaction[];
}

export interface LocShareSummaryPayload {
  title: string;
  subtitle: string;
  playerRows: PlayerSessionStats[][];
  settlements: SettlementTransaction[];
  fileName: string;
}

export function buildLocShareFileName(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `ket-qua-${slug || 'danh-loc'}.png`;
}

export function buildLocShareSummaryPayload(input: LocShareSummaryInput): LocShareSummaryPayload {
  const normalRounds = Math.max(0, input.totalRounds - input.adjustmentCount);
  const parts = [`${normalRounds} ván`];
  if (input.adjustmentCount > 0) {
    parts.push(`${input.adjustmentCount} chặt 2`);
  }
  if (input.updatedAt) {
    const dt = new Date(input.updatedAt);
    if (!Number.isNaN(dt.getTime())) {
      parts.push(
        `${dt.toLocaleDateString('vi-VN')} · ${dt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`,
      );
    }
  }

  // Tối đa 5 thẻ mỗi hàng giống giao diện app; nếu > 5 người thì chia đều hàng để chữ không bị bóp
  const stats = input.playerStats;
  const cols = stats.length <= 5 ? Math.max(stats.length, 1) : Math.min(4, Math.ceil(stats.length / 2));
  const playerRows: PlayerSessionStats[][] = [];
  for (let i = 0; i < stats.length; i += cols) {
    playerRows.push(stats.slice(i, i + cols));
  }

  return {
    title: input.title.trim() || 'Buổi chơi Đánh Lốc',
    subtitle: parts.join(' · '),
    playerRows,
    settlements: input.settlements,
    fileName: buildLocShareFileName(input.title),
  };
}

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

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = `${last}…`;
  }
  return lines.length > 0 ? lines : ['Buổi chơi Đánh Lốc'];
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

/**
 * Vẽ ảnh PNG gồm Tổng hợp kết quả + Bù trừ tối ưu trên Canvas 2D
 * để tránh lỗi parser CSS `oklch` và không phụ thuộc tab đang mở.
 */
export async function renderLocShareImageFile(input: LocShareSummaryInput): Promise<File> {
  const payload = buildLocShareSummaryPayload(input);
  const width = 760;
  const paddingX = 32;
  const contentWidth = width - paddingX * 2;
  const scale = 2;

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) throw new Error('Trình duyệt không hỗ trợ tạo ảnh.');

  const fontStack = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
  const monoStack = '"JetBrains Mono", "Consolas", ui-monospace, monospace';

  mctx.font = `800 28px ${fontStack}`;
  const titleLines = wrapTextLines(mctx, payload.title, contentWidth, 2);

  const headerHeight = 32 + 24 + titleLines.length * 36 + 26 + 22;
  const playerRowHeight = 114;
  const playerRowGap = 10;
  const statsSectionHeader = 30;
  const statsGridHeight =
    payload.playerRows.length > 0
      ? payload.playerRows.length * playerRowHeight + (payload.playerRows.length - 1) * playerRowGap
      : 72;

  const settlementItemHeight = 52;
  const settlementGap = 8;
  const settlementBoxPaddingTop = 64;
  const settlementBoxPaddingBottom = 18;
  const settlementItemsHeight =
    payload.settlements.length > 0
      ? payload.settlements.length * settlementItemHeight + (payload.settlements.length - 1) * settlementGap
      : 54;
  const settlementBoxHeight = settlementBoxPaddingTop + settlementItemsHeight + settlementBoxPaddingBottom;

  const footerHeight = 44;
  const totalHeight = headerHeight + 16 + statsSectionHeader + statsGridHeight + 22 + settlementBoxHeight + footerHeight;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = totalHeight * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không thể khởi tạo canvas tạo ảnh.');

  ctx.scale(scale, scale);

  // Nền gradient tối theo giao diện /loc
  const bg = ctx.createLinearGradient(0, 0, width, totalHeight);
  bg.addColorStop(0, '#020617');
  bg.addColorStop(0.55, '#0b1324');
  bg.addColorStop(1, '#020617');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, totalHeight);

  // Điểm nhấn ánh sáng nhẹ ở góc trên
  const glow = ctx.createRadialGradient(width - 80, 40, 10, width - 80, 40, 280);
  glow.addColorStop(0, 'rgba(16, 185, 129, 0.14)');
  glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, 320);

  let y = 32;

  // Nhãn đầu trang
  ctx.font = `800 12px ${fontStack}`;
  ctx.fillStyle = '#34d399';
  ctx.fillText('ĐÁNH LỐC · TỔNG HỢP & BÙ TRỪ', paddingX, y + 12);
  y += 28;

  // Tiêu đề buổi chơi
  ctx.font = `800 28px ${fontStack}`;
  ctx.fillStyle = '#f8fafc';
  for (const line of titleLines) {
    ctx.fillText(line, paddingX, y + 26);
    y += 36;
  }

  // Thông tin phụ
  y += 4;
  ctx.font = `600 14px ${fontStack}`;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.58)';
  ctx.fillText(payload.subtitle, paddingX, y + 14);
  y += 32;

  // Đường kẻ phân tách
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(paddingX, y);
  ctx.lineTo(width - paddingX, y);
  ctx.stroke();
  y += 22;

  // Phần 1: Tổng hợp kết quả
  ctx.font = `700 13px ${fontStack}`;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.65)';
  ctx.fillText(`TỔNG HỢP KẾT QUẢ · ${input.playerStats.length} NGƯỜI · ĐIỂM`, paddingX, y + 12);
  y += statsSectionHeader;

  if (payload.playerRows.length === 0) {
    drawRoundedRect(ctx, paddingX, y, contentWidth, 72, 16);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.stroke();
    ctx.font = `500 14px ${fontStack}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.textAlign = 'center';
    ctx.fillText('Chưa có người chơi', width / 2, y + 41);
    ctx.textAlign = 'left';
    y += 72;
  } else {
    let globalIndex = 0;
    for (let r = 0; r < payload.playerRows.length; r++) {
      const row = payload.playerRows[r];
      const gap = 10;
      const cardWidth = (contentWidth - gap * (row.length - 1)) / row.length;

      for (let c = 0; c < row.length; c++) {
        const p = row[c];
        const cardX = paddingX + c * (cardWidth + gap);
        const isPositive = p.netCards > 0;
        const isZero = p.netCards === 0;
        const isLeader = globalIndex === 0 && isPositive;

        drawRoundedRect(ctx, cardX, y, cardWidth, playerRowHeight, 16);
        ctx.fillStyle = isLeader ? 'rgba(245, 158, 11, 0.08)' : '#0f172a';
        ctx.fill();
        ctx.strokeStyle = isLeader ? 'rgba(251, 191, 36, 0.45)' : 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = 'center';
        const centerX = cardX + cardWidth / 2;

        // Tên người chơi
        ctx.font = `700 15px ${fontStack}`;
        ctx.fillStyle = isLeader ? '#fcd34d' : 'rgba(255, 255, 255, 0.92)';
        const displayName = truncateText(ctx, p.name, cardWidth - 20);
        ctx.fillText(displayName, centerX, y + 30);

        // Điểm net
        ctx.font = `800 28px ${monoStack}`;
        ctx.fillStyle = isPositive ? '#34d399' : isZero ? 'rgba(255, 255, 255, 0.4)' : '#f87171';
        const scoreText = isPositive ? `+${p.netCards}` : `${p.netCards}`;
        ctx.fillText(scoreText, centerX, y + 68);

        // Thắng - Bại
        ctx.font = `600 12px ${fontStack}`;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.fillText(`${p.wins}T · ${p.losses}B`, centerX, y + 95);

        ctx.textAlign = 'left';
        globalIndex++;
      }
      y += playerRowHeight + (r < payload.playerRows.length - 1 ? playerRowGap : 0);
    }
  }

  y += 22;

  // Phần 2: Bù trừ tối ưu
  drawRoundedRect(ctx, paddingX, y, contentWidth, settlementBoxHeight, 20);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.font = `800 17px ${fontStack}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText('Bù trừ tối ưu', paddingX + 20, y + 30);

  ctx.font = `600 13px ${fontStack}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.fillText(`${payload.settlements.length} lượt chuyển · Giảm số lần thanh toán`, paddingX + 20, y + 51);

  let sy = y + settlementBoxPaddingTop;
  const innerX = paddingX + 16;
  const innerWidth = contentWidth - 32;

  if (payload.settlements.length === 0) {
    ctx.font = `italic 500 14px ${fontStack}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.textAlign = 'center';
    ctx.fillText('Chưa có nợ cần thanh toán', width / 2, sy + 32);
    ctx.textAlign = 'left';
  } else {
    for (const s of payload.settlements) {
      drawRoundedRect(ctx, innerX, sy, innerWidth, settlementItemHeight, 14);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.stroke();

      // Số điểm bên phải
      const amountLabel = `${s.cards}`;
      const unitLabel = ' điểm';
      ctx.font = `800 20px ${monoStack}`;
      const amountWidth = ctx.measureText(amountLabel).width;
      ctx.font = `500 13px ${fontStack}`;
      const unitWidth = ctx.measureText(unitLabel).width;
      const rightReserved = amountWidth + unitWidth + 24;

      const rightX = innerX + innerWidth - 16;
      ctx.textAlign = 'right';
      ctx.font = `500 13px ${fontStack}`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillText('điểm', rightX, sy + 32);

      ctx.font = `800 20px ${monoStack}`;
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(amountLabel, rightX - unitWidth - 2, sy + 32);
      ctx.textAlign = 'left';

      // Tên người chuyển -> người nhận bên trái
      const maxNamesWidth = innerWidth - 32 - rightReserved;
      const arrow = '  →  ';
      ctx.font = `700 15px ${fontStack}`;
      const arrowWidth = ctx.measureText(arrow).width;
      const eachNameMax = Math.max(60, (maxNamesWidth - arrowWidth) / 2);

      const fromName = truncateText(ctx, s.fromName, eachNameMax);
      const fromWidth = ctx.measureText(fromName).width;
      const toMax = Math.max(60, maxNamesWidth - fromWidth - arrowWidth);
      const toName = truncateText(ctx, s.toName, toMax);

      let tx = innerX + 16;
      ctx.fillStyle = '#f87171';
      ctx.fillText(fromName, tx, sy + 31);
      tx += fromWidth;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
      ctx.fillText(arrow, tx, sy + 31);
      tx += arrowWidth;

      ctx.fillStyle = '#34d399';
      ctx.fillText(toName, tx, sy + 31);

      sy += settlementItemHeight + settlementGap;
    }
  }

  // Footer watermark nhẹ
  const footerY = y + settlementBoxHeight + 26;
  ctx.font = `600 11px ${monoStack}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.textAlign = 'right';
  ctx.fillText('conchimnon.vercel.app/loc', width - paddingX, footerY);
  ctx.textAlign = 'left';

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Không thể xuất ảnh PNG.');
  return new File([blob], payload.fileName, { type: 'image/png' });
}

export type LocZaloShareOutcome =
  | { status: 'shared'; file: File }
  | { status: 'copied'; file: File }
  | { status: 'downloaded'; file: File }
  | { status: 'cancelled' };

export function downloadLocImageFile(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Chụp ảnh kết quả và gửi qua Share Sheet (mobile -> Zalo),
 * hoặc copy ảnh vào clipboard (desktop -> dán Ctrl+V vào Zalo),
 * hoặc tải ảnh PNG về máy nếu trình duyệt không hỗ trợ.
 */
export async function shareLocSummaryToZalo(
  input: LocShareSummaryInput,
  imageFactory: (data: LocShareSummaryInput) => Promise<File> = renderLocShareImageFile,
): Promise<LocZaloShareOutcome> {
  const file = await imageFactory(input);

  // 1. Mobile Web Share API (gửi thẳng file ảnh sang ứng dụng Zalo)
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const canShareFiles =
      typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : false;
    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: `Tổng hợp & bù trừ: ${input.title}`,
        });
        return { status: 'shared', file };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { status: 'cancelled' };
        }
        // Fallback nếu thiết bị từ chối share file
      }
    }
  }

  // 2. Desktop Clipboard Image (dán Ctrl+V trực tiếp vào khung chat Zalo PC / Web)
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
      return { status: 'copied', file };
    } catch {
      // Fallback sang tải ảnh về máy
    }
  }

  // 3. Fallback tải file PNG về máy
  downloadLocImageFile(file);
  return { status: 'downloaded', file };
}
