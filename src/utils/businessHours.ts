export const BUSINESS_HOURS_TIMEZONE = 'America/Sao_Paulo';

export const BUSINESS_HOURS_SUMMARY =
  'Segunda a sexta: 08h às 18h · Sábado: 08h às 12h · Domingo: fechado';

export interface BusinessHoursStatus {
  isOpen: boolean;
  dayOfWeek: number; // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  dayLabel: string;
  currentTimeLabel: string;
  nextOpeningLabel: string;
  scheduleSummary: string;
  closedMessage: string;
}

const WEEKDAY_MAP: Record<string, { dayOfWeek: number; label: string }> = {
  Sun: { dayOfWeek: 0, label: 'Domingo' },
  Mon: { dayOfWeek: 1, label: 'Segunda-feira' },
  Tue: { dayOfWeek: 2, label: 'Terça-feira' },
  Wed: { dayOfWeek: 3, label: 'Quarta-feira' },
  Thu: { dayOfWeek: 4, label: 'Quinta-feira' },
  Fri: { dayOfWeek: 5, label: 'Sexta-feira' },
  Sat: { dayOfWeek: 6, label: 'Sábado' },
};

function getSaoPauloTimeParts(now: Date): {
  dayOfWeek: number;
  dayLabel: string;
  hour: number;
  minute: number;
} {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: BUSINESS_HOURS_TIMEZONE,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(now);
    const weekdayRaw = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
    const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const minuteRaw = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');

    const mapped = WEEKDAY_MAP[weekdayRaw] || {
      dayOfWeek: now.getDay(),
      label: 'Hoje',
    };
    const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : now.getHours();
    const minute = Number.isFinite(minuteRaw) ? minuteRaw : now.getMinutes();

    return {
      dayOfWeek: mapped.dayOfWeek,
      dayLabel: mapped.label,
      hour,
      minute,
    };
  } catch {
    const d = now.getDay();
    const fallbackLabels = [
      'Domingo',
      'Segunda-feira',
      'Terça-feira',
      'Quarta-feira',
      'Quinta-feira',
      'Sexta-feira',
      'Sábado',
    ];
    return {
      dayOfWeek: d,
      dayLabel: fallbackLabels[d] || 'Hoje',
      hour: now.getHours(),
      minute: now.getMinutes(),
    };
  }
}

function computeNextOpeningLabel(dayOfWeek: number, totalMinutes: number): string {
  // Sunday -> Monday 08h
  if (dayOfWeek === 0) {
    return 'Segunda-feira às 08h';
  }
  // Monday–Friday
  if (dayOfWeek >= 1 && dayOfWeek <= 5) {
    if (totalMinutes < 8 * 60) {
      return 'Hoje às 08h';
    }
    return 'Amanhã às 08h';
  }
  // Saturday
  if (totalMinutes < 8 * 60) {
    return 'Hoje às 08h';
  }
  return 'Segunda-feira às 08h';
}

/**
 * Standard business operating hours (Brazil / America/Sao_Paulo):
 * - Monday to Friday: 08:00 to 18:00 (08:00 inclusive, 18:00 exclusive)
 * - Saturday: 08:00 to 12:00 (08:00 inclusive, 12:00 exclusive)
 * - Sunday: Closed
 *
 * Applies ONLY to immediate rides. Scheduled rides are always allowed,
 * regardless of current time or scheduled delivery time.
 */
export function getBusinessHoursStatus(now: Date = new Date()): BusinessHoursStatus {
  const { dayOfWeek, dayLabel, hour, minute } = getSaoPauloTimeParts(now);
  const totalMinutes = hour * 60 + minute;
  const currentTimeLabel = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  let isOpen = false;
  if (dayOfWeek >= 1 && dayOfWeek <= 5) {
    // Monday to Friday: 08:00 - 18:00
    isOpen = totalMinutes >= 8 * 60 && totalMinutes < 18 * 60;
  } else if (dayOfWeek === 6) {
    // Saturday: 08:00 - 12:00
    isOpen = totalMinutes >= 8 * 60 && totalMinutes < 12 * 60;
  } else {
    // Sunday: closed
    isOpen = false;
  }

  const nextOpeningLabel = computeNextOpeningLabel(dayOfWeek, totalMinutes);
  const closedMessage =
    dayOfWeek === 0
      ? `Estamos fechados aos domingos (${BUSINESS_HOURS_SUMMARY}). Próximo atendimento: ${nextOpeningLabel}.`
      : `Fora do horário de funcionamento (${BUSINESS_HOURS_SUMMARY}). Próximo atendimento: ${nextOpeningLabel}.`;

  return {
    isOpen,
    dayOfWeek,
    dayLabel,
    currentTimeLabel,
    nextOpeningLabel,
    scheduleSummary: BUSINESS_HOURS_SUMMARY,
    closedMessage,
  };
}
