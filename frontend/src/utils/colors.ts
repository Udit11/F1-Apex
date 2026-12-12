const teamColors: Record<string, string> = {
  Ferrari: "#ef4444",
  Mercedes: "#56d3c4",
  "Red Bull Racing": "#5683ef",
  McLaren: "#ff914d",
  Williams: "#4b8aff",
  Alpine: "#ee73a9",
  "Aston Martin": "#42c8a4",
  "Kick Sauber": "#70d34f",
  "Haas F1 Team": "#b2bbc6",
  "Racing Bulls": "#8f91ff",
};

const fallbackColors = [
  "#ef4444", "#56d3c4", "#5683ef", "#ff914d", "#4b8aff", "#ee73a9",
  "#42c8a4", "#70d34f", "#b2bbc6", "#8f91ff", "#d7be59", "#c078e8",
];

export function teamColor(team: string): string {
  if (teamColors[team]) return teamColors[team];
  let hash = 0;
  for (const character of team) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return fallbackColors[Math.abs(hash) % fallbackColors.length] ?? "#55a9e8";
}

export function teamColorIndex(team: string): number {
  const known: Record<string, number> = {
    Ferrari: 0,
    Mercedes: 1,
    "Red Bull Racing": 2,
    McLaren: 3,
    Williams: 4,
    Alpine: 5,
    "Aston Martin": 6,
    "Kick Sauber": 7,
    "Haas F1 Team": 8,
    "Racing Bulls": 9,
  };
  if (known[team] !== undefined) return known[team]!;
  let hash = 0;
  for (const character of team) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % fallbackColors.length;
}

export function driverDash(index: number): "solid" | "dash" | "dot" | "longdash" {
  const patterns = ["solid", "dash", "dot", "longdash"] as const;
  return patterns[index % patterns.length] ?? "solid";
}
