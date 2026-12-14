import { applyPatch, createTwoFilesPatch } from 'diff';

export function threeWayMerge(
  ours: string,
  base: string,
  theirs: string,
  oursLabel = 'Yours',
  theirsLabel = 'Theirs'
): { merged: string | null; hasConflict: boolean; markerText: string } {
  if (ours === theirs) {
    return { merged: ours, hasConflict: false, markerText: ours };
  }
  if (ours === base) {
    return { merged: theirs, hasConflict: false, markerText: theirs };
  }
  if (theirs === base) {
    return { merged: ours, hasConflict: false, markerText: ours };
  }

  const patchFromBaseToTheirs = createTwoFilesPatch('file', 'file', base, theirs);
  const applied = applyPatch(ours, patchFromBaseToTheirs, { fuzzFactor: 0 });
  if (typeof applied === 'string') {
    return { merged: applied, hasConflict: false, markerText: applied };
  }

  const markerText = `<<<<<<< ${oursLabel}\n${ours}\n=======\n${theirs}\n>>>>>>> ${theirsLabel}`;
  return { merged: null, hasConflict: true, markerText };
}
