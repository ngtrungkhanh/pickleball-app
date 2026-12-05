'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { LocSession, LocRound, LocDebtItem, LocPlayer } from '@/lib/loc-core';
import { LocLobby } from '@/components/loc/LocLobby';
import { LocLiveSession } from '@/components/loc/LocLiveSession';
import {
  createLocSessionAction,
  addLocRoundAction,
  deleteLocRoundAction,
  getLocSessionAction,
  getLocSessionsListAction,
  setLocSessionDeletedAction,
} from '@/app/actions-loc';
import { getPlayersAction } from '@/app/actions';
import {
  LOC_CLUB_PLAYERS_TTL_MS,
  LOC_SESSIONS_SYNC_COOLDOWN_MS,
  LocClubPlayer,
  appendLocRoundLocal,
  deleteLocRoundLocal,
  readClubPlayersFromSharedDb,
  readLocClubPlayersCache,
  readLocSessionDetailCache,
  readLocSessionsCache,
  removeLocSessionDetailCache,
  removeLocSessionSummaryLocal,
  upsertLocSessionSummaryLocal,
  writeLocClubPlayersCache,
  writeLocSessionDetailCache,
  writeLocSessionsCache,
} from '@/lib/loc-local-cache';

interface LocPageClientProps {
  initialSessions?: LocSession[];
  initialActiveSession?: LocSession | null;
  initialRounds?: LocRound[];
  clubPlayers?: LocClubPlayer[];
}

function readSessionIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('session');
}

function updateUrlSession(sessionId: string | null): void {
  if (typeof window === 'undefined') return;
  const target = sessionId ? `/loc?session=${encodeURIComponent(sessionId)}` : '/loc';
  if (`${window.location.pathname}${window.location.search}` !== target) {
    window.history.pushState(null, '', target);
  }
}

export function LocPageClient({
  initialSessions = [],
  initialActiveSession = null,
  initialRounds = [],
  clubPlayers: initialClubPlayers = [],
}: LocPageClientProps) {
  const [sessions, setSessions] = useState<LocSession[]>(initialSessions);
  const [clubPlayers, setClubPlayers] = useState<LocClubPlayer[]>(initialClubPlayers);
  const [activeSession, setActiveSession] = useState<LocSession | null>(initialActiveSession);
  const [rounds, setRounds] = useState<LocRound[]>(initialRounds);
  const [isLoadingInitial, setIsLoadingInitial] = useState(initialSessions.length === 0 && !initialActiveSession);

  const hasSyncedListRef = useRef(initialSessions.length > 0);
  const lastListSyncAtRef = useRef(0);
  const activeSessionIdRef = useRef<string | null>(initialActiveSession?.id || null);

  useEffect(() => {
    activeSessionIdRef.current = activeSession?.id || null;
  }, [activeSession]);

  const syncSessionsList = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && hasSyncedListRef.current && now - lastListSyncAtRef.current < LOC_SESSIONS_SYNC_COOLDOWN_MS) {
      return;
    }
    try {
      const fresh = await getLocSessionsListAction();
      hasSyncedListRef.current = true;
      lastListSyncAtRef.current = Date.now();
      setSessions(fresh);
      writeLocSessionsCache(fresh);
    } catch {
      // Giữ nguyên dữ liệu local cache nếu mạng lỗi
    } finally {
      setIsLoadingInitial(false);
    }
  }, []);

  const syncClubPlayers = useCallback(async () => {
    const cached = readLocClubPlayersCache();
    if (cached && cached.players.length > 0) {
      setClubPlayers(cached.players);
      if (Date.now() - cached.cachedAt < LOC_CLUB_PLAYERS_TTL_MS) {
        return;
      }
    }

    // Ưu tiên lấy từ IndexedDB dùng chung của Dashboard/Analysis để không gọi API thừa
    const sharedPlayers = await readClubPlayersFromSharedDb();
    if (sharedPlayers.length > 0) {
      setClubPlayers(sharedPlayers);
      writeLocClubPlayersCache(sharedPlayers);
      return;
    }

    if (cached && cached.players.length > 0) return;

    try {
      const serverPlayers = await getPlayersAction();
      const mapped = (serverPlayers || [])
        .filter(p => p.id && p.name && !p.deleted_at)
        .map(p => ({ id: String(p.id), name: String(p.name) }));
      setClubPlayers(mapped);
      if (mapped.length > 0) {
        writeLocClubPlayersCache(mapped);
      }
    } catch {
      // Bỏ qua nếu offline
    }
  }, []);

  const fetchAndCacheSessionDetail = useCallback(async (sessionId: string) => {
    const res = await getLocSessionAction(sessionId);
    if (res.session) {
      writeLocSessionDetailCache(res.session, res.rounds);
      if (activeSessionIdRef.current === sessionId) {
        setActiveSession(res.session);
        setRounds(res.rounds);
      }
      setSessions(readLocSessionsCache()?.sessions || upsertLocSessionSummaryLocal(res.session));
    }
    return res;
  }, []);

  // Hydrate tức thì từ local cache khi mount và đồng bộ nhẹ ở background nếu cần
  useEffect(() => {
    const urlSessionId = readSessionIdFromUrl();
    const cachedSessions = readLocSessionsCache();

    queueMicrotask(() => {
      if (cachedSessions && cachedSessions.sessions.length > 0) {
        setSessions(cachedSessions.sessions);
        lastListSyncAtRef.current = cachedSessions.cachedAt;
        hasSyncedListRef.current = true;
        setIsLoadingInitial(false);
      }

      if (urlSessionId) {
        const cachedDetail = readLocSessionDetailCache(urlSessionId);
        const summary = cachedSessions?.sessions.find(s => s.id === urlSessionId);
        if (cachedDetail) {
          setActiveSession(cachedDetail.session);
          setRounds(cachedDetail.rounds);
          activeSessionIdRef.current = cachedDetail.session.id;
          setIsLoadingInitial(false);
        } else if (summary) {
          setActiveSession(summary);
          setRounds([]);
          activeSessionIdRef.current = summary.id;
          setIsLoadingInitial(false);
        }

        const staleDetail = !cachedDetail || Date.now() - cachedDetail.cachedAt >= LOC_SESSIONS_SYNC_COOLDOWN_MS;
        if (staleDetail) {
          void fetchAndCacheSessionDetail(urlSessionId).then(res => {
            if (!res.session && !cachedDetail && !summary) {
              updateUrlSession(null);
              void syncSessionsList(true);
            }
          });
        }
      } else {
        const cacheFresh = cachedSessions && Date.now() - cachedSessions.cachedAt < LOC_SESSIONS_SYNC_COOLDOWN_MS;
        if (!cacheFresh) {
          void syncSessionsList(true);
        }
      }

      void syncClubPlayers();
    });
  }, [fetchAndCacheSessionDetail, syncClubPlayers, syncSessionsList]);

  // Hỗ trợ nút Back vật lý của điện thoại / trình duyệt không reload server
  useEffect(() => {
    const onPopState = () => {
      const urlSessionId = readSessionIdFromUrl();
      if (!urlSessionId) {
        setActiveSession(null);
        setRounds([]);
        activeSessionIdRef.current = null;
        const cachedSessions = readLocSessionsCache();
        if (cachedSessions) setSessions(cachedSessions.sessions);
        if (!hasSyncedListRef.current) {
          void syncSessionsList(true);
        }
        return;
      }

      const cachedDetail = readLocSessionDetailCache(urlSessionId);
      const summary = (readLocSessionsCache()?.sessions || sessions).find(s => s.id === urlSessionId);
      if (cachedDetail) {
        setActiveSession(cachedDetail.session);
        setRounds(cachedDetail.rounds);
        activeSessionIdRef.current = cachedDetail.session.id;
      } else if (summary) {
        setActiveSession(summary);
        setRounds([]);
        activeSessionIdRef.current = summary.id;
        void fetchAndCacheSessionDetail(urlSessionId);
      } else {
        void fetchAndCacheSessionDetail(urlSessionId);
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [fetchAndCacheSessionDetail, sessions, syncSessionsList]);

  const handleSelectSession = async (sessionId: string) => {
    const summary = sessions.find(s => s.id === sessionId);
    const cached = readLocSessionDetailCache(sessionId);

    if (cached) {
      setActiveSession(cached.session);
      setRounds(cached.rounds);
      activeSessionIdRef.current = cached.session.id;
      updateUrlSession(sessionId);

      // Chỉ sync nền nếu server có version mới hơn hoặc cache quá cũ
      const serverNewer = summary && summary.version > cached.session.version;
      const cacheOld = Date.now() - cached.cachedAt >= LOC_SESSIONS_SYNC_COOLDOWN_MS;
      if (serverNewer || cacheOld) {
        void fetchAndCacheSessionDetail(sessionId);
      }
      return;
    }

    if (summary) {
      // Mở tức thì bằng metadata có sẵn trong danh sách, tải rounds ở background
      setActiveSession(summary);
      setRounds([]);
      activeSessionIdRef.current = summary.id;
      updateUrlSession(sessionId);
      void fetchAndCacheSessionDetail(sessionId);
      return;
    }

    const res = await fetchAndCacheSessionDetail(sessionId);
    if (res.session) {
      setActiveSession(res.session);
      setRounds(res.rounds);
      activeSessionIdRef.current = res.session.id;
      updateUrlSession(sessionId);
    } else {
      throw new Error('Không thể mở buổi chơi. Buổi chơi có thể đã bị xóa hoặc kết nối đang lỗi.');
    }
  };

  const handleDeleteSession = async (session: LocSession, deleted: boolean) => {
    const previousSessions = sessions;
    const optimisticSessions = deleted
      ? removeLocSessionSummaryLocal(session.id)
      : upsertLocSessionSummaryLocal(session);
    setSessions(optimisticSessions);

    const res = await setLocSessionDeletedAction(session.id, deleted, session.status);
    if (!res.success) {
      // Hoàn nguyên state và cache nếu server từ chối
      setSessions(previousSessions);
      writeLocSessionsCache(previousSessions);
      throw new Error(res.error);
    }
    if (deleted) {
      removeLocSessionDetailCache(session.id);
    }
  };

  const handleBackToLobby = async () => {
    setActiveSession(null);
    setRounds([]);
    activeSessionIdRef.current = null;
    updateUrlSession(null);

    const cached = readLocSessionsCache();
    if (cached) {
      setSessions(cached.sessions);
    }
    if (!hasSyncedListRef.current) {
      void syncSessionsList(true);
    }
  };

  const handleCreateSession = async (title: string, players: LocPlayer[]) => {
    const res = await createLocSessionAction(title, players);
    if (res.success && res.session) {
      writeLocSessionDetailCache(res.session, []);
      setSessions(readLocSessionsCache()?.sessions || upsertLocSessionSummaryLocal(res.session));
      setActiveSession(res.session);
      setRounds([]);
      activeSessionIdRef.current = res.session.id;
      updateUrlSession(res.session.id);
    } else {
      throw new Error(res.error || 'Không thể tạo buổi chơi');
    }
  };

  const handleAddRound = async (winnerId: string, debts: LocDebtItem[]) => {
    if (!activeSession) return;
    const res = await addLocRoundAction(activeSession.id, winnerId, debts);
    if (!res.success) {
      throw new Error(res.error || 'Không thể lưu ván đấu');
    }
    if (res.round) {
      const updated = appendLocRoundLocal(activeSession.id, res.round, res.version);
      if (updated) {
        setActiveSession(updated.session);
        setRounds(updated.rounds);
        setSessions(readLocSessionsCache()?.sessions || upsertLocSessionSummaryLocal(updated.session));
      }
      return { round: res.round, version: res.version };
    }
  };

  const handleDeleteRound = async (roundId: string) => {
    if (!activeSession) return;
    const res = await deleteLocRoundAction(roundId, activeSession.id);
    if (!res.success) {
      throw new Error(res.error || 'Không thể xóa ván đấu');
    }
    const updated = deleteLocRoundLocal(activeSession.id, roundId, res.version);
    if (updated) {
      setActiveSession(updated.session);
      setRounds(updated.rounds);
      setSessions(readLocSessionsCache()?.sessions || upsertLocSessionSummaryLocal(updated.session));
    }
    return { version: res.version };
  };

  const handleRefreshData = useCallback(async () => {
    if (!activeSession) return { session: null, rounds: [] };
    return fetchAndCacheSessionDetail(activeSession.id);
  }, [activeSession, fetchAndCacheSessionDetail]);

  if (activeSession) {
    return (
      <LocLiveSession
        key={activeSession.id}
        initialSession={activeSession}
        initialRounds={rounds}
        onBackToLobby={handleBackToLobby}
        onAddRound={handleAddRound}
        onDeleteRound={handleDeleteRound}
        onRefreshData={handleRefreshData}
      />
    );
  }

  return (
    <LocLobby
      sessions={sessions}
      isLoading={isLoadingInitial}
      availableClubPlayers={clubPlayers}
      onSelectSession={handleSelectSession}
      onCreateSession={handleCreateSession}
      onDeleteSession={handleDeleteSession}
      onRefreshList={() => syncSessionsList(true)}
    />
  );
}
