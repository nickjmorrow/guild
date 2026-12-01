/** One row of the user's tracker sheet ('Untitled'), mirrored for the Guild app's History tab. `row` is the sheet row. */
export type TrackerRow = {
  row: number;
  link: string;
  linkText: string;
  company: string;
  role: string;
  dateApplied: string;
  status: string;
  tier: string;
  comp: string;
  location: string;
  notes: string;
  glassdoor: string;
  what: string;
};

const COLUMNS: Record<string, keyof TrackerRow> = {
  link: "link",
  company: "company",
  role: "role",
  "date applied": "dateApplied",
  status: "status",
  "tier/fit": "tier",
  comp: "comp",
  "location/remote": "location",
  notes: "notes",
  glassdoor: "glassdoor",
  "what they do": "what",
};

/** Rows from the sheet's values (header row first). The Link column holds link text; `links` gives each row's real
 *  URL (the cell's hyperlink, same indexes as values), and a Link cell that's already a URL is used as is. */
export function parseTracker(values: string[][], links: (string | null)[] = []): TrackerRow[] {
  const header = (values[0] ?? []).map((h) => String(h).trim().toLowerCase());
  if (!header.includes("company") || !header.includes("link")) throw new Error("These values have no tracker header (Link, Company, Role, ...)");
  const rows: TrackerRow[] = [];
  values.slice(1).forEach((cells, i) => {
    if (!cells.some((c) => String(c ?? "").trim())) return;
    const row: TrackerRow = {
      row: i + 2,
      link: "",
      linkText: "",
      company: "",
      role: "",
      dateApplied: "",
      status: "",
      tier: "",
      comp: "",
      location: "",
      notes: "",
      glassdoor: "",
      what: "",
    };
    header.forEach((name, col) => {
      const key = COLUMNS[name];
      if (key && key !== "row") (row[key] as string) = String(cells[col] ?? "").trim();
    });
    row.linkText = row.link;
    row.link = links[i + 1] || (/^https?:\/\//.test(row.link) ? row.link : "");
    rows.push(row);
  });
  return rows;
}

type Stage = "rejected" | "offer" | "interviewing" | "skipped" | "submitted";
const STAGES: [Stage, RegExp][] = [
  ["rejected", /declin|reject/i],
  ["offer", /offer/i],
  ["interviewing", /screen|interview|intro|call|onsite|final|take[- ]home|recruiter/i],
  ["skipped", /not a fit|pass|not interested|hidden|withdr/i],
];

/** A sheet row's stage as a job status: from its Status cell, else "submitted" when Date Applied is filled, else
 *  null (never applied, so the app decides). */
export function stageOf(status: string, dateApplied: string): Stage | null {
  const hit = STAGES.find(([, re]) => re.test(status || ""));
  if (hit) return hit[0];
  return dateApplied ? "submitted" : null;
}
