export type Schedule = { day: number; enabled: boolean; start: string; end: string; lunch: number };
export type Provider = {
  id: string; name: string; identification: string; role: string;
  salary: number; mode: "monthly" | "hourly"; hourlyRate: number;
  schedule: Schedule[]; active: boolean;
};
export type WorkDay = {
  id: string; providerId: string; date: string; start: string; end: string;
  lunch: number; note: string; rate: number;
  regularMinutes?: number; // Absent on legacy records: preserve original calculation.
};
export type Settlement = {
  id: string; providerId: string; providerName: string; identification: string;
  month: string; half: 1 | 2; from: string; to: string;
  days: WorkDay[]; minutes: number; amount: number;
  createdAt: string; paidAt: string | null;
  adjustment?: number; createdBy?: string; paidBy?: string;
};
export type Database = { version: 1; revision: number; providers: Provider[]; days: WorkDay[]; settlements: Settlement[] };
export const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
export function defaultSchedule(): Schedule[] {
  return [1, 2, 3, 4, 5, 6, 0].map(day => ({
    day, enabled: day >= 1 && day <= 5, start: "09:00", end: "17:30", lunch: 30,
  }));
}
