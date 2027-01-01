export interface VersionAuthor {
  version: number;
  creatorId: string;
  createdAt: Date | string;
  isDeleted?: boolean | null;
}

export interface CaseAuthorshipCase {
  creatorId?: string | null;
  creator?: { id?: string | null } | null;
  createdAt?: Date | string | null;
  currentVersion?: number | null;
}

export interface CaseAuthorship {
  created: { userId: string | null; at: Date | string | null };
  updated: { userId: string; at: Date | string } | null;
}

/**
 * Who created a case and who last updated it, read from its versions.
 *
 * Created: the first version the case still has, or the case itself when it
 * has no versions. Updated: the current version, only when it is a later one
 * than that first version.
 */
export function caseAuthorship(
  testcase: CaseAuthorshipCase,
  versions: readonly VersionAuthor[] | null | undefined
): CaseAuthorship {
  const kept = (versions ?? []).filter((v) => !v.isDeleted);
  const first = kept.reduce<VersionAuthor | undefined>(
    (earliest, v) => (!earliest || v.version < earliest.version ? v : earliest),
    undefined
  );
  const current = kept.find((v) => v.version === testcase.currentVersion);

  return {
    created: first
      ? { userId: first.creatorId, at: first.createdAt }
      : {
          userId: testcase.creator?.id ?? testcase.creatorId ?? null,
          at: testcase.createdAt ?? null,
        },
    updated:
      first && current && current.version > first.version
        ? { userId: current.creatorId, at: current.createdAt }
        : null,
  };
}
