export type Role = { company: string; heading: string; text: string };
export type Ledger = { skillsText: string; roles: Role[]; fullText: string };

const H2 = /^\s*- ## (.*)$/;
const H3 = /^\s*- ### (.*)$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A `## ` title that starts a portfolio section: "Portfolio projects" or one of the named side projects. */
export function portfolioTitle(projects: string[] = []): RegExp {
  return new RegExp(`^(${["portfolio projects", ...projects].map(escapeRe).join("|")})`, "i");
}

export function companyOf(heading: string): string {
  const head = heading.split(/ — | --- /)[0];
  return head.replace(/\s*\([^)]*\)\s*$/, "").trim();
}

export function parseLedger(md: string, projects: string[] = []): Ledger {
  const lines = md.split("\n");
  const sections: { title: string; lines: string[] }[] = [];
  const roles: Role[] = [];
  let section: { title: string; lines: string[] } | null = null;
  let role: { heading: string; lines: string[] } | null = null;

  const closeRole = () => {
    if (role) roles.push({ company: companyOf(role.heading), heading: role.heading, text: role.lines.join("\n") });
    role = null;
  };

  for (const line of lines) {
    const h2 = H2.exec(line);
    const h3 = H3.exec(line);
    if (h2) {
      closeRole();
      section = { title: h2[1].trim(), lines: [line] };
      sections.push(section);
      continue;
    }
    if (section) section.lines.push(line);
    if (h3 && section && /^Experience/i.test(section.title)) {
      closeRole();
      role = { heading: h3[1].trim(), lines: [line] };
    } else if (role) {
      role.lines.push(line);
    }
  }
  closeRole();

  const skills = sections.find((s) => /^Skills & tools/i.test(s.title));
  const portfolio = sections.filter((s) => portfolioTitle(projects).test(s.title));
  if (portfolio.length) {
    roles.push({
      company: "Portfolio",
      heading: "Portfolio",
      text: portfolio.map((s) => s.lines.join("\n")).join("\n"),
    });
  }
  return { skillsText: skills ? skills.lines.join("\n") : "", roles, fullText: md };
}
