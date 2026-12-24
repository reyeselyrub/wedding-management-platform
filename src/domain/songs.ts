import type { SongRequest } from '@/types';

export interface SongGroup {
  key: string;
  title: string;
  artist: string;
  votes: number;
  requestedBy: string[];
  latest: string;
  approvedVotes: number;
  pendingVotes: number;
  rejectedVotes: number;
  requests: SongRequest[];
}

/** Normalize with Unicode NFKC so "Dancing Queen" / "dancing  queen " group accurately without merging remixes. */
export const normalizeSongText = (v: string) =>
  v
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Group repeated song requests; each individual request is preserved and counted as a vote. */
export function groupSongs(songs: SongRequest[]): SongGroup[] {
  const ordered = [...songs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const map = new Map<string, SongGroup>();

  for (const s of ordered) {
    const status = s.moderationStatus ?? 'pending';
    const key = `${normalizeSongText(s.title)}|${normalizeSongText(s.artist)}`;
    const g = map.get(key);
    if (g) {
      g.votes += 1;
      g.requestedBy.push(s.requestedBy);
      g.requests.push(s);
      if (s.createdAt > g.latest) g.latest = s.createdAt;
      if (status === 'approved') {
        if (g.approvedVotes === 0) {
          g.title = s.title;
          g.artist = s.artist;
        }
        g.approvedVotes += 1;
      } else if (status === 'rejected') {
        g.rejectedVotes += 1;
      } else {
        g.pendingVotes += 1;
      }
    } else {
      map.set(key, {
        key,
        title: s.title,
        artist: s.artist,
        votes: 1,
        requestedBy: [s.requestedBy],
        latest: s.createdAt,
        approvedVotes: status === 'approved' ? 1 : 0,
        pendingVotes: status === 'pending' ? 1 : 0,
        rejectedVotes: status === 'rejected' ? 1 : 0,
        requests: [s],
      });
    }
  }
  return [...map.values()].sort((a, b) => b.votes - a.votes || a.title.localeCompare(b.title));
}
