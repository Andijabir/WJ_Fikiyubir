// Studio console version & pure semver helpers (client + server safe).
export const WJF_STUDIO_VERSION = '0.14.0';
export const WJF_RELEASE_STAGE = 'BETA';
export const WJF_VERSION_LABEL = `v${WJF_STUDIO_VERSION} ${WJF_RELEASE_STAGE}`;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
}

export function normalizeVersionString(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^v/i, '')
    .replace(/\s+(BETA|ALPHA|RC\d*)$/i, '');
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersionString(raw);
  const match = cleaned.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+](.+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: match[2] !== undefined ? Number(match[2]) : 0,
    patch: match[3] !== undefined ? Number(match[3]) : 0,
    prerelease: (match[4] ?? '').trim().toLowerCase(),
  };
}

/**
 * Compares version strings like "0.12.0", "0.13.0", "v9", "v11", "11.0.0".
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return normalizeVersionString(a).localeCompare(normalizeVersionString(b), undefined, {
      numeric: true,
    });
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease, undefined, { numeric: true });
}
