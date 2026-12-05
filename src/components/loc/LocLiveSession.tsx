'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  LocSession,
  LocRound,
  LocDebtItem,
  calculatePairwiseDebts,
  calculateOptimizedSettlement,
  calculatePlayerStats,
  isLocChopAdjustment,
  getShortNameMap,
  PlayerSessionStats,
} from '@/lib/loc-core';
import { LocDebtMatrix } from './LocDebtMatrix';
import { LocAddRoundModal } from './LocAddRoundModal';
import { LocPlayerProfileModal } from './LocPlayerProfileModal';
import {
  downloadLocImageFile,
  shareLocSummaryToZalo,
} from '@/lib/loc-share-image';
import {
  ChevronLeft,
  Share2,
  Camera,
  Download,
  LoaderCircle,
  Plus,
  Trash2,
  Sparkles,
  History,
  Grid,
  CreditCard,
  CheckCircle2,
  RefreshCw,
  X,
} from 'lucide-react';

interface LocLiveSessionProps {
  initialSession: LocSession;
  initialRounds: LocRound[];
  onBackToLobby: () => void;
  onAddRound: (winnerId: string, debts: LocDebtItem[]) => Promise<{ round: LocRound; version?: number } | void>;
  onDeleteRound: (roundId: string) => Promise<{ version?: number } | void>;
  onRefreshData: () => Promise<{ session: LocSession | null; rounds: LocRound[] }>;
}

const FOCUS_SYNC_COOLDOWN_MS = 15_000;

export function LocLiveSession({
  initialSession,
  initialRounds,
  onBackToLobby,
  onAddRound,
  onDeleteRound,
  onRefreshData,
}: LocLiveSessionProps) {
  const [session, setSession] = useState<LocSession>(initialSession);
  const [rounds, setRounds] = useState<LocRound[]>(initialRounds);
  const [activeTab, setActiveTab] = useState<'matrix' | 'settlement' | 'history'>('settlement');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [selectedPlayerStats, setSelectedPlayerStats] = useState<PlayerSessionStats | null>(null);
  const [copied, setCopied] = useState(false);
  const [isSharingZalo, setIsSharingZalo] = useState(false);
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const [zaloNotice, setZaloNotice] = useState<{
    type: 'success' | 'error';
    text: string;
    file?: File;
  } | null>(null);
  const [deletingRoundId, setDeletingRoundId] = useState<string | null>(null);
  const lastSyncCheckRef = useRef(0);
  const sessionVersionRef = useRef(initialSession.version);
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    sessionVersionRef.current = session.version;
  }, [session.version]);

  // Nhận dữ liệu mới nếu parent đồng bộ nền xong
  useEffect(() => {
    queueMicrotask(() => {
      const currentVersion = sessionVersionRef.current;
      if (initialSession.version > currentVersion) {
        setSession(initialSession);
        setRounds(initialRounds);
      } else if (initialSession.version === currentVersion && initialRounds.length > 0) {
        setSession(initialSession);
        setRounds(prev => (prev.length === 0 ? initialRounds : prev));
      }
    });
  }, [initialSession, initialRounds]);

  // Đồng bộ dữ liệu từ server khi cần
  const refresh = useCallback(async () => {
    try {
      const data = await onRefreshData();
      if (data.session) {
        setSession(data.session);
        setRounds(data.rounds);
      }
    } catch (e) {
      console.error('Sync refresh error:', e);
    }
  }, [onRefreshData]);

  // Chỉ kiểm tra sync khi quay lại tab/cửa sổ (cooldown 15s), không polling nền 2.5s
  useEffect(() => {
    const checkSyncOnReturn = async () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastSyncCheckRef.current < FOCUS_SYNC_COOLDOWN_MS) return;
      lastSyncCheckRef.current = now;

      try {
        const res = await fetch(`/api/loc/sync?sessionId=${session.id}`);
        if (res.status === 404) {
          onBackToLobby();
          return;
        }
        if (res.ok) {
          const body = await res.json();
          if (body.version && body.version > session.version) {
            await refresh();
          }
        }
      } catch {
        // im lặng khi offline/mạng yếu
      }
    };

    const onFocus = () => {
      void checkSyncOnReturn();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkSyncOnReturn();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [session.id, session.version, refresh, onBackToLobby]);

  // BroadcastChannel cho các tab khác trên cùng thiết bị (dùng chung 1 instance để không tự kích hoạt chính mình)
  useEffect(() => {
    let bc: BroadcastChannel | null = null;
    try {
      if ('BroadcastChannel' in window) {
        bc = new BroadcastChannel(`loc_session_${session.id}`);
        broadcastChannelRef.current = bc;
        bc.onmessage = () => {
          void refresh();
        };
      }
    } catch {}

    return () => {
      if (broadcastChannelRef.current === bc) {
        broadcastChannelRef.current = null;
      }
      bc?.close();
    };
  }, [session.id, refresh]);

  const notifyBroadcast = () => {
    try {
      broadcastChannelRef.current?.postMessage({ updated: true });
    } catch {}
  };

  // Bảng tên ngắn gọn (nếu trùng thêm viết tắt T.Khánh)
  const shortNameMap = useMemo(() => {
    return getShortNameMap(session.players);
  }, [session.players]);

  const displayPlayers = useMemo(() => {
    return session.players.map(p => ({
      id: p.id,
      name: shortNameMap.get(p.id) || p.name,
    }));
  }, [session.players, shortNameMap]);

  // Tính toán
  const playerStats = useMemo(() => {
    return calculatePlayerStats(displayPlayers, rounds);
  }, [displayPlayers, rounds]);

  const { matrix, directList } = useMemo(() => {
    return calculatePairwiseDebts(displayPlayers, rounds);
  }, [displayPlayers, rounds]);

  const settlements = useMemo(() => {
    return calculateOptimizedSettlement(displayPlayers, rounds);
  }, [displayPlayers, rounds]);

  const adjustmentCount = useMemo(() => rounds.filter(r => isLocChopAdjustment(r, session.players)).length, [rounds, session.players]);

  const handleShare = async () => {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Tính điểm: ${session.title}`,
          url,
        });
        return;
      } catch {}
    }

    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      alert('Đã copy link buổi chơi');
    }
  };

  useEffect(() => {
    if (!zaloNotice) return;
    const timer = window.setTimeout(() => setZaloNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [zaloNotice]);

  const handleShareZaloImage = async () => {
    if (isSharingZalo) return;
    setIsSharingZalo(true);
    setZaloNotice(null);
    try {
      const outcome = await shareLocSummaryToZalo({
        title: session.title,
        updatedAt: session.updatedAt,
        totalRounds: rounds.length,
        adjustmentCount,
        playerStats,
        settlements,
      });

      if (outcome.status === 'shared') {
        setZaloNotice({ type: 'success', text: 'Đã gửi ảnh kết quả sang bảng chia sẻ' });
      } else if (outcome.status === 'copied') {
        setZaloNotice({
          type: 'success',
          text: 'Đã chụp & copy ảnh — Dán vào Zalo để gửi',
          file: outcome.file,
        });
      } else if (outcome.status === 'downloaded') {
        setZaloNotice({
          type: 'success',
          text: 'Đã tải ảnh kết quả về máy — Chọn ảnh để gửi lên Zalo',
          file: outcome.file,
        });
      }
    } catch (err) {
      setZaloNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể chụp ảnh kết quả',
      });
    } finally {
      setIsSharingZalo(false);
    }
  };

  const handleSaveRound = async (winnerId: string, debts: LocDebtItem[]) => {
    const result = await onAddRound(winnerId, debts);
    notifyBroadcast();
    if (result && result.round) {
      setRounds(prev => [...prev.filter(r => r.id !== result.round.id), result.round]);
      setSession(prev => ({
        ...prev,
        version: result.version ?? prev.version + 1,
        updatedAt: result.round.createdAt || new Date().toISOString(),
      }));
    } else {
      await refresh();
    }
  };

  const handleDeleteRound = async (roundId: string) => {
    if (!confirm('Bạn có chắc muốn xóa ván này?')) return;
    try {
      setDeletingRoundId(roundId);
      const result = await onDeleteRound(roundId);
      notifyBroadcast();
      if (result && typeof result === 'object') {
        setRounds(prev => prev.filter(r => r.id !== roundId));
        setSession(prev => ({
          ...prev,
          version: result.version ?? prev.version + 1,
          updatedAt: new Date().toISOString(),
        }));
      } else {
        await refresh();
      }
    } finally {
      setDeletingRoundId(null);
    }
  };

  const handleManualSync = async () => {
    if (isManualSyncing) return;
    setIsManualSyncing(true);
    try {
      await refresh();
    } finally {
      setIsManualSyncing(false);
    }
  };

  return (
    <div className="-mx-4 -mt-5 min-h-dvh bg-slate-950 text-white flex flex-col pb-24">
      {/* Top Bar */}
      <div className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur-md border-b border-white/10 px-3 sm:px-4 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
          <button
            onClick={onBackToLobby}
            className="p-1 -ml-1 text-white/60 hover:text-white rounded-lg hover:bg-white/10 shrink-0"
            title="Về danh sách"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 title={session.title} className="text-[11px]! sm:text-sm! font-bold text-white/95 leading-tight truncate">
              {session.title}
            </h1>
            <div className="flex items-center gap-1.5 text-[10px] text-white/50 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span>Trực tiếp · {rounds.length - adjustmentCount} ván{adjustmentCount > 0 && ` · ${adjustmentCount} chặt 2`}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isManualSyncing}
            onClick={handleManualSync}
            aria-label="Đồng bộ dữ liệu buổi chơi"
            title="Đồng bộ từ server"
            className="flex items-center justify-center p-1.5 rounded-xl bg-white/[0.05] border border-white/10 text-white/60 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isManualSyncing ? 'animate-spin text-emerald-400' : ''}`} />
          </button>

          <button
            type="button"
            disabled={isSharingZalo}
            onClick={handleShareZaloImage}
            aria-label="Chia sẻ ảnh kết quả sang Zalo"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-sky-500/15 border border-sky-400/35 text-xs font-bold text-sky-300 hover:bg-sky-500/25 active:scale-95 transition-all disabled:opacity-60"
          >
            {isSharingZalo ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Camera className="w-3.5 h-3.5" />
            )}
            <span className="text-[11px] sm:text-xs">{isSharingZalo ? 'Đang chụp' : 'Gửi Zalo'}</span>
          </button>

          <button
            type="button"
            onClick={handleShare}
            aria-label="Chia sẻ link buổi chơi"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/[0.05] border border-white/10 text-xs font-semibold text-white/80 hover:bg-white/10 transition-colors shrink-0"
          >
            {copied ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-400 font-bold text-[11px] sm:text-xs">Đã chép</span>
              </>
            ) : (
              <>
                <Share2 className="w-3.5 h-3.5 text-amber-400" />
                <span className="text-[11px] sm:text-xs hidden sm:inline">Chia sẻ</span>
                <span className="text-[11px] sm:hidden">Link</span>
              </>
            )}
          </button>
        </div>
      </div>

      {zaloNotice && (
        <div
          role={zaloNotice.type === 'error' ? 'alert' : 'status'}
          className={`mx-auto mt-2 w-[calc(100%-1.25rem)] max-w-2xl flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
            zaloNotice.type === 'error'
              ? 'border-red-500/30 bg-red-500/15 text-red-200'
              : 'border-sky-400/30 bg-sky-500/10 text-sky-200'
          }`}
        >
          <span className="min-w-0 font-medium">{zaloNotice.text}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {zaloNotice.file && (
              <button
                type="button"
                onClick={() => downloadLocImageFile(zaloNotice.file!)}
                className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2 py-1 text-[11px] font-bold text-white transition-colors"
              >
                <Download className="w-3 h-3" />
                <span>Tải ảnh</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setZaloNotice(null)}
              aria-label="Đóng thông báo"
              className="p-1 text-white/50 hover:text-white rounded-md"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 max-w-2xl w-full mx-auto p-2.5 sm:p-4 space-y-3 sm:space-y-4">
        {/* Scoreboard Cards */}
        <div>
        <h2 className="mb-1.5 text-[10px] font-semibold text-white/50">Tổng hợp kết quả · {playerStats.length} người · điểm</h2>
        <div className="grid gap-1 sm:gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(playerStats.length, 1), 5)}, minmax(0, 1fr))` }}>
          {playerStats.map((p, idx) => {
            const isPositive = p.netCards > 0;
            const isZero = p.netCards === 0;

            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPlayerStats(p)}
                aria-label={`${p.name}: ${p.netCards > 0 ? '+' : ''}${p.netCards} điểm. Xem chi tiết`}
                className="min-w-0 px-1 py-2 sm:p-3 rounded-xl bg-slate-900 border border-white/10 text-center hover:border-amber-500/40 transition-all active:scale-[0.98] relative overflow-hidden group"
              >
                <div className={`truncate text-[10px] sm:text-xs font-bold ${idx === 0 && isPositive ? 'text-amber-300' : 'text-white/90'}`} title={p.name}>{p.name}</div>

                <div
                  className={`my-1 text-sm sm:text-lg font-mono font-black tracking-tight break-all ${
                    isPositive ? 'text-emerald-400' : isZero ? 'text-white/40' : 'text-red-400'
                  }`}
                >
                  {isPositive ? `+${p.netCards}` : p.netCards}
                </div>

                <div className="text-[9px] sm:text-[10px] text-white/40 tabular-nums">
                  <span title={`${p.wins} thắng · ${p.losses} bại`}>{p.wins}T · {p.losses}B</span>
                </div>
              </button>
            );
          })}
        </div>
        </div>

        {/* Tab Selection */}
        <div className="flex rounded-xl bg-slate-900/90 border border-white/10 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('matrix')}
            className={`flex-1 min-h-11 py-2 rounded-lg text-[10px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-all ${
              activeTab === 'matrix'
                ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                : 'text-white/50 hover:text-white'
            }`}
          >
            <Grid className="w-3.5 h-3.5" />
            <span>Sổ nợ</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('settlement')}
            className={`flex-1 min-h-11 py-2 rounded-lg text-[10px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-all ${
              activeTab === 'settlement'
                ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                : 'text-white/50 hover:text-white'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>Bù trừ tối ưu</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`flex-1 min-h-11 py-2 rounded-lg text-[10px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-all ${
              activeTab === 'history'
                ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                : 'text-white/50 hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Lịch sử ({rounds.length})</span>
          </button>
        </div>

        {/* Tab 1: Sổ nợ ma trận */}
        {activeTab === 'matrix' && (
          <LocDebtMatrix players={displayPlayers} matrix={matrix} directList={directList} />
        )}

        {/* Tab 2: Bù trừ tối ưu (Cấp độ 2) */}
        {activeTab === 'settlement' && (
          <div className="rounded-2xl bg-slate-900/90 border border-white/10 p-3 sm:p-4 space-y-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              <h3 className="text-xs sm:text-sm font-bold text-white">
                Bù trừ tối ưu
              </h3>
            </div>
            <p className="text-[11px] text-white/50">
              {settlements.length} lượt chuyển · Giảm số lần thanh toán
            </p>

            {settlements.length === 0 ? (
              <div className="py-6 text-center text-xs text-white/40 italic">
                Chưa có nợ cần thanh toán
              </div>
            ) : (
              <div className="space-y-2 pt-1">
                {settlements.map((s, idx) => (
                  <div
                    key={`${s.fromId}-${s.toId}-${idx}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-white/[0.03] border border-white/5"
                  >
                    <div className="flex min-w-0 items-center gap-1.5 text-xs sm:text-sm">
                      <span className="font-bold text-red-400 break-words min-w-0">{s.fromName}</span>
                      <span className="text-white/40 shrink-0" aria-label="chuyển cho">→</span>
                      <span className="font-bold text-emerald-400 break-words min-w-0">{s.toName}</span>
                    </div>
                    <div className="shrink-0 font-mono font-black text-amber-400 text-sm sm:text-base">
                      {s.cards} <span className="text-xs font-normal text-white/50">điểm</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Lịch sử từng ván */}
        {activeTab === 'history' && (
          <div className="space-y-2.5">
            {rounds.length === 0 ? (
              <div className="py-12 text-center text-xs text-white/40 italic rounded-2xl bg-slate-900 border border-white/5">
                Chưa có ván nào. Bấm nút &quot;+ Ván mới&quot; bên dưới để nhập ván đầu tiên!
              </div>
            ) : (
              [...rounds].reverse().map(round => {
                const winnerName = shortNameMap.get(round.winnerId) || 'Người thắng';
                const totalWon = round.debts.reduce((sum, d) => sum + (d.cards || 0), 0);
                const isAdjustment = isLocChopAdjustment(round, session.players);

                return (
                  <div
                    key={round.id}
                    className="p-3.5 rounded-2xl bg-slate-900 border border-white/10 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-lg bg-amber-500/20 text-amber-400 font-mono font-bold text-xs flex items-center justify-center">
                          #{round.roundNumber}
                        </span>
                        <span className="font-bold text-sm text-emerald-400">
                          {isAdjustment ? '⚔️ Chặt 2 ·' : '🏆'} {winnerName} {isAdjustment ? 'nhận' : 'ăn'} (+{totalWon} điểm)
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteRound(round.id)}
                        disabled={deletingRoundId === round.id}
                        className="p-1.5 text-white/30 hover:text-red-400 rounded-lg hover:bg-white/5"
                        title="Xóa ván"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {isAdjustment && <p className="text-[11px] text-amber-300/80">Điều chỉnh điểm · Không tính thắng/thua</p>}

                    {/* Chi tiết người thua */}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {round.debts.map(d => {
                        const loserName = shortNameMap.get(d.loserId) || 'Người thua';
                        return (
                          <div
                            key={d.loserId}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.03] border border-white/5 text-xs"
                          >
                            <span className="text-white/80">{loserName}:</span>
                            <span className="font-mono font-bold text-red-400">-{d.cards}</span>
                            {d.autoTag && (
                              <span className="px-1.5 py-0.2 rounded text-[10px] font-black bg-amber-500/20 text-amber-300 uppercase">
                                {d.autoTag}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Sticky Bottom Floating Action Button */}
      <div className="fixed bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-slate-950 via-slate-950/90 to-transparent z-20 pointer-events-none">
        <div className="max-w-md mx-auto pointer-events-auto">
          <button
            type="button"
            onClick={() => setIsAddModalOpen(true)}
            className="w-full py-3.5 px-6 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-[0_8px_30px_rgba(16,185,129,0.35)] active:scale-[0.98] transition-all"
          >
            <Plus className="w-5 h-5 stroke-[3]" />
            <span>Ván mới</span>
          </button>
        </div>
      </div>

      {/* Modal nhập ván mới */}
      {isAddModalOpen && (
        <LocAddRoundModal
          key={`round-${rounds.length + 1}`}
          isOpen={isAddModalOpen}
          onClose={() => setIsAddModalOpen(false)}
          players={displayPlayers}
          roundNumber={rounds.length + 1}
          onSave={handleSaveRound}
        />
      )}

      {/* Modal hồ sơ cá nhân */}
      <LocPlayerProfileModal
        playerStats={selectedPlayerStats}
        onClose={() => setSelectedPlayerStats(null)}
      />
    </div>
  );
}
