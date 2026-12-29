let activeViewYear: string | null = null;

export function getActiveViewYear(): string | null {
  return activeViewYear;
}

export function setActiveViewYear(year: string | null): void {
  const trimmed = year?.trim();
  activeViewYear = trimmed && trimmed.length > 0 ? trimmed : null;
}
