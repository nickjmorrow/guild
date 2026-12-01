export type TailorBullet = { text: string; source: string };
export type TailorRole = { company: string; bullets: TailorBullet[] };
export type TailorPlan = {
  roles: TailorRole[];
  skills: { languages: string[]; technologies: string[] };
};
export type Rejection = { item: string; reason: string };
