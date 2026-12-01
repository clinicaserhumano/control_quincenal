export type Schedule = { day: number; enabled: boolean; start: string; end: string; lunch: number };
export type ParameterVersion = {
  effectiveFrom: string; salary: number; mode: "monthly" | "hourly"; hourlyRate: number;
  schedule: Schedule[]; createdBy: string; createdAt: string;
};
export type Provider = {
  id: string; name: string; identification: string; role: string;
  salary: number; mode: "monthly" | "hourly"; hourlyRate: number;
  schedule: Schedule[]; active: boolean;
  serviceStart?: string; serviceEnd?: string; effectiveFrom?: string; parameterVersions?: ParameterVersion[];
};
export type WorkDay = {
  id: string; providerId: string; date: string; start: string; end: string;
  lunch: number; note: string; rate: number;
  regularMinutes?: number; // Absent on legacy records: preserve original calculation.
  lunchStart?: string; calculationVersion?: "schedule-overlap-v2";
  status?: "worked" | "partial" | "leave" | "absence" | "holiday" | "holiday-worked";
  resolution?: { reason: string; actor: string; at: string };
  extraResolution?: { approved: boolean; reason: string; actor: string; at: string; minutes: number };
  createdBy?: string; createdAt?: string; updatedBy?: string; updatedAt?: string;
  decisionHistory?: { kind: "classification" | "extra"; previous: unknown; reason: string; actor: string; at: string }[];
  holidayWork?: { reason: string; actor: string; at: string };
};
export type Settlement = {
  id: string; providerId: string; providerName: string; identification: string;
  month: string; half: 1 | 2; from: string; to: string;
  days: WorkDay[]; minutes: number; amount: number;
  createdAt: string; paidAt: string | null;
  adjustment?: number; createdBy?: string; paidBy?: string;
  inactiveReason?: string;
  ordinaryAmount?: number; extraAmount?: number;
};
export type Rectification = { id: string; settlementId: string; difference: number; reason: string; createdBy: string; createdAt: string };
export type Database = { version: 1; revision: number; providers: Provider[]; days: WorkDay[]; settlements: Settlement[]; rectifications?: Rectification[] };
export const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
export function defaultSchedule(): Schedule[] {
  return [1, 2, 3, 4, 5, 6, 0].map(day => ({
    day, enabled: day >= 1 && day <= 5, start: "09:00", end: "17:30", lunch: 30,
  }));
}
