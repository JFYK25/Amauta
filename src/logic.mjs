// Reglas de repaso por colores. No toca datos ni pantalla.

export const COLORS = ['verde', 'azul', 'amarillo', 'rojo', 'morado'];

export const COLOR_INFO = {
  verde: { label: 'Dominada' },
  azul: { label: 'Aprendiendo' },
  amarillo: { label: 'Por repasar' },
  rojo: { label: 'Difícil' },
  morado: { label: 'Repetir' },
};

export const UNITS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
export const UNIT_LABELS = { minutes: 'minutos', hours: 'horas', days: 'días' };

// Periodo por defecto de cada color. Se edita en Ajustes.
export const DEFAULT_PERIODS = {
  verde: { value: 14, unit: 'days' },
  azul: { value: 3, unit: 'days' },
  amarillo: { value: 1, unit: 'days' },
  rojo: { value: 10, unit: 'minutes' },
  morado: { value: 1, unit: 'days' },
};

export const DEFAULTS = {
  studyOrder: 'orden',
  theme: 'auto',
  viewMode: 'grid',
  colorPeriods: DEFAULT_PERIODS,
};

export function periodMs(periods, color) {
  const p = periods?.[color] ?? DEFAULT_PERIODS[color];
  return Math.max(1, Number(p.value) || 1) * (UNITS[p.unit] ?? UNITS.days);
}

// Estado que se muestra. Una verde cuyo periodo caducó se muestra como morado.
export function colorOf(review, now) {
  if (!review?.color) return 'nueva';
  if (review.color === 'verde' && review.dueAt <= now) return 'morado';
  return review.color;
}

// Una tarjeta toca estudiarla si es nueva o si su periodo ya terminó.
export function isDue(review, now) {
  return !review?.color || review.dueAt <= now;
}

// Nueva reseña tras elegir un color.
export function applyRating(prev, color, now, periods) {
  return {
    color,
    dueAt: now + periodMs(periods, color),
    reps: (prev?.reps ?? 0) + 1,
    lapses: (prev?.lapses ?? 0) + (color === 'rojo' ? 1 : 0),
  };
}

// Cuenta tarjetas por estado. reviews: una reseña (o undefined) por tarjeta.
export function countStatuses(reviews, now) {
  const counts = { nueva: 0, verde: 0, azul: 0, amarillo: 0, rojo: 0, morado: 0 };
  for (const r of reviews) counts[colorOf(r, now)]++;
  return counts;
}
