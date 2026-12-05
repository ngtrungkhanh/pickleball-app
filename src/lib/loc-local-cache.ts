import { getAppCacheSnapshot } from './db';
import type { LocRound, LocSession } from './loc-core';

const SESSIONS_CACHE_KEY = 'pickleball.loc.sessions.v1';
const CLUB_PLAYERS_CACHE_KEY = 'pickleball.loc.clubPlayers.v1';
const SESSION_DETAILS_CACHE_KEY = 'pickleball.loc.sessionDetails.v1';
const MAX_CACHED_SESSION_DETAILS = 30;
export const LOC_CLUB_PLAYERS_TTL_MS = 5 * 60_000;
export const LOC_SESSIONS_SYNC_COOLDOWN_MS = 15_000;

export type LocClubPlayer = { id: string; name: string };

type SessionsCachePayload = {
  sessions: LocSession[];
  cachedAt: number;
};

type ClubPlayersCachePayload = {
  players: LocClubPlayer[];
  cachedAt: number;
};

export type LocSessionDetailCacheEntry = {
  session: LocSession;
  rounds: LocRound[];
  cachedAt: number;
};

function canUseStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function readJson<T>(key: string): T | null {
  if (!canUseStorage()) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Bỏ qua nếu localStorage đầy hoặc bị khóa (Safari private mode)
  }
}

export function readLocSessionsCache(): SessionsCachePayload | null {
  const payload = readJson<SessionsCachePayload>(SESSIONS_CACHE_KEY);
  if (!payload || !Array.isArray(payload.sessions)) return null;
  return payload;
}

export function writeLocSessionsCache(sessions: LocSession[]): void {
  writeJson(SESSIONS_CACHE_KEY, {
    sessions,
    cachedAt: Date.now(),
  } satisfies SessionsCachePayload);
}

export function upsertLocSessionSummaryLocal(session: LocSession): LocSession[] {
  const current = readLocSessionsCache()?.sessions || [];
  const next = [session, ...current.filter(item => item.id !== session.id)].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  writeLocSessionsCache(next);
  return next;
}

export function removeLocSessionSummaryLocal(sessionId: string): LocSession[] {
  const current = readLocSessionsCache()?.sessions || [];
  const next = current.filter(item => item.id !== sessionId);
  writeLocSessionsCache(next);
  return next;
}

export function readLocClubPlayersCache(): ClubPlayersCachePayload | null {
  const payload = readJson<ClubPlayersCachePayload>(CLUB_PLAYERS_CACHE_KEY);
  if (!payload || !Array.isArray(payload.players)) return null;
  return payload;
}

export function writeLocClubPlayersCache(players: LocClubPlayer[]): void {
  writeJson(CLUB_PLAYERS_CACHE_KEY, {
    players,
    cachedAt: Date.now(),
  } satisfies ClubPlayersCachePayload);
}

export async function readClubPlayersFromSharedDb(): Promise<LocClubPlayer[]> {
  try {
    const snapshot = await getAppCacheSnapshot();
    if (!snapshot.players || snapshot.players.length === 0) return [];
    return snapshot.players
      .filter(p => p.id && p.name && !p.deleted_at)
      .map(p => ({ id: String(p.id), name: String(p.name) }));
  } catch {
    return [];
  }
}

function readAllSessionDetails(): Record<string, LocSessionDetailCacheEntry> {
  const map = readJson<Record<string, LocSessionDetailCacheEntry>>(SESSION_DETAILS_CACHE_KEY);
  if (!map || typeof map !== 'object') return {};
  return map;
}

function writeAllSessionDetails(map: Record<string, LocSessionDetailCacheEntry>): void {
  const entries = Object.entries(map)
    .sort(([, a], [, b]) => (b.cachedAt || 0) - (a.cachedAt || 0))
    .slice(0, MAX_CACHED_SESSION_DETAILS);
  writeJson(SESSION_DETAILS_CACHE_KEY, Object.fromEntries(entries));
}

export function readLocSessionDetailCache(sessionId: string): LocSessionDetailCacheEntry | null {
  const map = readAllSessionDetails();
  const entry = map[sessionId];
  if (!entry || !entry.session || !Array.isArray(entry.rounds)) return null;
  return entry;
}

export function writeLocSessionDetailCache(session: LocSession, rounds: LocRound[]): void {
  const map = readAllSessionDetails();
  map[session.id] = {
    session,
    rounds,
    cachedAt: Date.now(),
  };
  writeAllSessionDetails(map);
  upsertLocSessionSummaryLocal(session);
}

export function removeLocSessionDetailCache(sessionId: string): void {
  const map = readAllSessionDetails();
  if (sessionId in map) {
    delete map[sessionId];
    writeAllSessionDetails(map);
  }
}

export function appendLocRoundLocal(
  sessionId: string,
  round: LocRound,
  nextVersion?: number,
): LocSessionDetailCacheEntry | null {
  const existing = readLocSessionDetailCache(sessionId);
  if (!existing) return null;

  const updatedSession: LocSession = {
    ...existing.session,
    version: nextVersion ?? existing.session.version + 1,
    updatedAt: round.createdAt || new Date().toISOString(),
  };
  const nextRounds = [...existing.rounds.filter(r => r.id !== round.id), round];
  writeLocSessionDetailCache(updatedSession, nextRounds);
  return { session: updatedSession, rounds: nextRounds, cachedAt: Date.now() };
}

export function deleteLocRoundLocal(
  sessionId: string,
  roundId: string,
  nextVersion?: number,
): LocSessionDetailCacheEntry | null {
  const existing = readLocSessionDetailCache(sessionId);
  if (!existing) return null;

  const updatedSession: LocSession = {
    ...existing.session,
    version: nextVersion ?? existing.session.version + 1,
    updatedAt: new Date().toISOString(),
  };
  const nextRounds = existing.rounds.filter(r => r.id !== roundId);
  writeLocSessionDetailCache(updatedSession, nextRounds);
  return { session: updatedSession, rounds: nextRounds, cachedAt: Date.now() };
}
