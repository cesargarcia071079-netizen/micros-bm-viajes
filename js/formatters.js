const arsFormatter = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const arsDecimalFormatter = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

export function formatARS(amount) {
  const num = Number(amount) || 0;
  const hasCents = Math.abs(num % 1) > 0.001;
  return hasCents ? arsDecimalFormatter.format(num) : arsFormatter.format(num);
}

/**
 * Parses an Argentine ARS amount strictly:
 * - Empty / blank returns 0
 * - Supports "500000", "500.000", "1.250.000,50", "450,50", "$ 250.000"
 * - Returns NaN for negative numbers or invalid text
 */
export function parseMoneyStrict(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : Number.NaN;
  }
  const raw = String(value ?? '').trim();
  if (!raw) return 0;

  let cleaned = raw.replace(/\$/g, '').replace(/ars/gi, '').replace(/\s+/g, '');
  if (!/^-?[\d.,]+$/.test(cleaned)) return Number.NaN;
  if (cleaned.startsWith('-')) return Number.NaN;

  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');

  if (hasDot && hasComma) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replaceAll('.', '').replace(',', '.');
    } else {
      cleaned = cleaned.replaceAll(',', '');
    }
  } else if (hasDot) {
    const dotCount = (cleaned.match(/\./g) || []).length;
    if (dotCount > 1 || /^\d{1,3}\.\d{3}$/.test(cleaned)) {
      cleaned = cleaned.replaceAll('.', '');
    }
  } else if (hasComma) {
    const commaCount = (cleaned.match(/,/g) || []).length;
    if (commaCount > 1 || /^\d{1,3},\d{3}$/.test(cleaned)) {
      cleaned = cleaned.replaceAll(',', '');
    } else {
      cleaned = cleaned.replace(',', '.');
    }
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : Number.NaN;
}

export function parseMoney(value) {
  const parsed = parseMoneyStrict(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isValidRealDate(isoDate) {
  if (typeof isoDate !== 'string' || !/^(19|20)\d{2}-\d{2}-\d{2}$/.test(isoDate)) {
    return false;
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function formatDateAR(isoDate) {
  if (!isValidRealDate(isoDate)) return 'Sin fecha';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

export function formatMonthLabel(year, monthIndex) {
  return `${MONTH_NAMES[monthIndex] || ''} ${year}`;
}

export function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function escapeHTML(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
