'use client';

import { useSwipeable } from 'react-swipeable';
import { motion } from 'framer-motion';

import { applyPlayerSeasonSettings } from '@/lib/player-season-settings';
import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Image as ImageIcon,
  Loader2,
  Lock,
  Save,
  ShieldCheck,
  Trash2,
  Trophy,
  Upload,
  Users,
  X,

} from 'lucide-react';
import {
  addPlayerAction,
  createSeasonAction,
  deleteChampionImageAction,
  deleteSeasonAction,
  endSeasonAction,
  setActiveSeasonAction,
  updatePlayerAction,
  uploadChampionImageAction,
  savePlayerSeasonSettingsBatchAction,
  type PlayerSeasonBatchUpdateItem,
  updateSeasonFineAction,
} from '@/app/actions';
import { cn } from '@/lib/utils';
import { type AppCachePart, type StoredPlayerSeasonSetting } from '@/lib/db';
import { GUEST_NAME, isGuestId } from '@/lib/guest';
import { buildHallOfFameEntries, type HallOfFameEntry } from '@/lib/hall-of-fame';
import { getGlobalSelectedSeason, setGlobalSelectedSeason, isGlobalSeasonSet } from '@/lib/season-state';

type Player = { id: string; name: string; active?: boolean; pay_fine?: boolean; hidden?: boolean; deleted_at?: unknown };
type Match = { id?: string; date?: string; season?: string; deleted_at?: unknown; [key: string]: unknown };
type Season = {
  id: string;
  name: string;
  active?: boolean;
  start_date?: string;
  end_date?: string | null;
  champion_image_url?: string | null;
  champion_image_path?: string | null;
  champion_image_updated_at?: string | null;
  lose_money?: number;
};
type ActionResult = { error?: string; success?: boolean; url?: string };
type Feedback = { target: string; type: 'saving' | 'success' | 'error'; text: string } | null;

type Props = {
  open: boolean;
  onClose: () => void;
  canEdit: boolean;
  onUnlock: (password: string) => boolean;
  onLock: () => void;
  players: Player[];
  matches: Match[];
  seasons: Season[];
  config: Record<string, string>;
  playerSeasonSettings?: StoredPlayerSeasonSetting[];
  onDataChanged?: (parts?: AppCachePart[]) => void | Promise<unknown>;
};

const tabs = [
  { id: 'access', label: 'Quyền', Icon: Lock },
  { id: 'players', label: 'Thành viên', Icon: Users },
  { id: 'seasons', label: 'Season', Icon: Trophy },
  { id: 'hall', label: 'Vinh danh', Icon: ImageIcon },
  { id: 'money', label: 'Tiền phạt', Icon: Banknote },
] as const;

function InlineFeedback({ feedback, target }: { feedback: Feedback; target: string }) {
  if (!feedback || feedback.target !== target) return null;

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-black',
        feedback.type === 'error' ? 'text-red-400' : 'text-primary',
      )}
    >
      {feedback.type === 'saving' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
      {feedback.text}
    </span>
  );
}

function HallImagePreview({ entry }: { entry: HallOfFameEntry }) {
  return (
    <div className="relative aspect-[3/4] w-20 shrink-0 overflow-hidden rounded-xl border border-amber-200/25 bg-slate-950/75 sm:w-24">
      {entry.imageUrl ? (
        <div
          role="img"
          aria-label={`Ảnh vinh danh ${entry.playerName}`}
          className="h-full w-full bg-cover bg-center"
          style={{ backgroundImage: `url("${entry.imageUrl}")` }}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_50%_30%,rgba(251,191,36,0.22),transparent_45%),linear-gradient(145deg,rgba(251,191,36,0.10),rgba(15,23,42,0.75))]">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-amber-100/35 bg-amber-200/10 text-xl font-black text-amber-100">
            {entry.playerName.trim().charAt(0).toUpperCase() || 'C'}
          </div>
        </div>
      )}
    </div>
  );
}

function actionError(res: { success?: boolean } | { error?: string } | undefined) {
  return res && 'error' in res ? res.error : undefined;
}

function loadImage(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new window.Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Invalid image'));
    };
    image.src = url;
  });
}

async function resizeChampionImage(file: File) {
  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  if (!allowedTypes.has(file.type)) {
    throw new Error('Chỉ hỗ trợ JPG, PNG hoặc WebP.');
  }

  const image = await loadImage(file);
  const targetWidth = 900;
  const targetHeight = 1200;
  const targetRatio = targetWidth / targetHeight;
  const sourceRatio = image.naturalWidth / image.naturalHeight;
  let sourceWidth = image.naturalWidth;
  let sourceHeight = image.naturalHeight;
  let sourceX = 0;
  let sourceY = 0;

  if (sourceRatio > targetRatio) {
    sourceWidth = image.naturalHeight * targetRatio;
    sourceX = (image.naturalWidth - sourceWidth) / 2;
  } else {
    sourceHeight = image.naturalWidth / targetRatio;
    sourceY = (image.naturalHeight - sourceHeight) / 2;
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không thể xử lý ảnh trên trình duyệt này.');
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, targetWidth, targetHeight);

  const qualities = [0.86, 0.76, 0.66, 0.56];
  for (const quality of qualities) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob && blob.size <= 1.5 * 1024 * 1024) {
      return new File([blob], 'champion.webp', { type: 'image/webp' });
    }
  }

  throw new Error('Ảnh sau xử lý vẫn lớn hơn 1.5MB.');
}

export function SettingsModal({ open, onClose, canEdit, onUnlock, onLock, players, matches, seasons, config, playerSeasonSettings = [], onDataChanged }: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<(typeof tabs)[number]['id']>(canEdit ? 'players' : 'access');
  const [password, setPassword] = useState('');
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [deleteTarget, setDeleteTarget] = useState<Player | null>(null);
  const [deleteSeasonTarget, setDeleteSeasonTarget] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, startTransition] = useTransition();
  const isPending = isSaving || isRefreshing;

  type PlayerSeasonDraftItem = {
    active?: boolean;
    pay_fine?: boolean;
    hidden?: boolean;
    deleted?: boolean;
  };

  type ExitAction =
    | { type: 'close' }
    | { type: 'tab'; tab: (typeof tabs)[number]['id'] }
    | { type: 'season'; season: string };

  const [draftMap, setDraftMap] = useState<Record<string, PlayerSeasonDraftItem>>({});
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [pendingExit, setPendingExit] = useState<ExitAction | null>(null);
  const [newPlayerName, setNewPlayerName] = useState('');

  const activeSeasonVal = config.active_season || '';

  const resolveSeasonSelection = useCallback((preferred?: string | null) => {
    const names = seasons.map(s => s.name);
    if (preferred && names.includes(preferred)) return preferred;
    const globalSeason = getGlobalSelectedSeason(activeSeasonVal);
    if (globalSeason && names.includes(globalSeason)) return globalSeason;
    if (activeSeasonVal && names.includes(activeSeasonVal)) return activeSeasonVal;
    return names[0] || activeSeasonVal;
  }, [seasons, activeSeasonVal]);

  const [selectedConfigSeason, setSelectedConfigSeason] = useState<string>(() => resolveSeasonSelection());

  useEffect(() => {
    if (!isGlobalSeasonSet() && activeSeasonVal) {
      const id = window.setTimeout(() => setSelectedConfigSeason(activeSeasonVal), 0);
      return () => window.clearTimeout(id);
    }
  }, [activeSeasonVal]);

  useEffect(() => {
    if (seasons.length > 0 && !seasons.some(s => s.name === selectedConfigSeason)) {
      const id = window.setTimeout(() => {
        setSelectedConfigSeason(resolveSeasonSelection());
        setDraftMap({});
      }, 0);
      return () => window.clearTimeout(id);
    }
  }, [seasons, selectedConfigSeason, resolveSeasonSelection]);

  const handleConfigSeasonChange = useCallback((season: string) => {
    setSelectedConfigSeason(season);
    setGlobalSelectedSeason(season);
    setDraftMap({});
  }, []);

  const hallEntries = useMemo(
    () => buildHallOfFameEntries(
      players,
      matches,
      seasons,
      config.active_season || 'Season 1',
      Number(config.lose_money || 5000),
      playerSeasonSettings || [],
    ),
    [players, matches, seasons, config.active_season, config.lose_money, playerSeasonSettings],
  );

  // Reset modal state when modal opens
  useEffect(() => {
    if (!open) return;

    const resetId = window.setTimeout(() => {
      setTab(canEdit ? 'players' : 'access');
      setFeedback(null);
      setDraftMap({});
      setShowDiscardDialog(false);
      setPendingExit(null);
      setDeleteTarget(null);
      setDeleteSeasonTarget(null);
      setNewPlayerName('');
      setSelectedConfigSeason(resolveSeasonSelection());
    }, 0);

    return () => window.clearTimeout(resetId);
  }, [open, canEdit, resolveSeasonSelection]);

  const baseSeasonPlayers = useMemo(
    () => applyPlayerSeasonSettings(players, selectedConfigSeason, playerSeasonSettings, matches),
    [players, selectedConfigSeason, playerSeasonSettings, matches],
  );

  const basePlayerById = useMemo(
    () => new Map(baseSeasonPlayers.filter(p => p.id).map(p => [p.id!, p])),
    [baseSeasonPlayers],
  );

  const dirtyUpdates = useMemo(() => {
    const updates: PlayerSeasonBatchUpdateItem[] = [];
    for (const p of baseSeasonPlayers) {
      if (!p.id || isGuestId(p.id)) continue;
      const draft = draftMap[p.id];
      if (!draft) continue;

      const baseActive = p.active !== false;
      const basePayFine = p.pay_fine !== false;
      const baseHidden = p.hidden === true;
      const baseDeleted = !!p.deleted_at;

      const activeChanged = draft.active !== undefined && draft.active !== baseActive;
      const payFineChanged = draft.pay_fine !== undefined && draft.pay_fine !== basePayFine;
      const hiddenChanged = draft.hidden !== undefined && draft.hidden !== baseHidden;
      const deletedChanged = draft.deleted !== undefined && draft.deleted !== baseDeleted;

      if (activeChanged || payFineChanged || hiddenChanged || deletedChanged) {
        updates.push({
          playerId: p.id,
          active: draft.active !== undefined ? draft.active : baseActive,
          pay_fine: draft.pay_fine !== undefined ? draft.pay_fine : basePayFine,
          hidden: draft.hidden !== undefined ? draft.hidden : baseHidden,
          deleted: draft.deleted !== undefined ? draft.deleted : baseDeleted,
        });
      }
    }
    return updates;
  }, [baseSeasonPlayers, draftMap]);

  const isDirty = dirtyUpdates.length > 0;

  const updateDraftField = useCallback(
    (playerId: string, field: keyof PlayerSeasonDraftItem, value: boolean) => {
      if (isGuestId(playerId)) return;
      setFeedback(prev => (prev?.target === 'save-season-settings' ? null : prev));
      const basePlayer = basePlayerById.get(playerId);
      setDraftMap(prev => {
        const nextEntry: PlayerSeasonDraftItem = { ...(prev[playerId] || {}) };
        const baseValue = basePlayer
          ? field === 'active'
            ? basePlayer.active !== false
            : field === 'pay_fine'
              ? basePlayer.pay_fine !== false
              : field === 'hidden'
                ? basePlayer.hidden === true
                : !!basePlayer.deleted_at
          : undefined;

        if (baseValue !== undefined && value === baseValue) {
          delete nextEntry[field];
        } else {
          nextEntry[field] = value;
        }

        if (Object.keys(nextEntry).length === 0) {
          if (!(playerId in prev)) return prev;
          const rest = { ...prev };
          delete rest[playerId];
          return rest;
        }

        return {
          ...prev,
          [playerId]: nextEntry,
        };
      });
    },
    [basePlayerById],
  );

  const handleToggleDraft = (playerId: string, field: 'active' | 'pay_fine' | 'hidden', value: boolean) => {
    updateDraftField(playerId, field, value);
  };

  const handleToggleDeletedDraft = (playerId: string, deleted: boolean) => {
    updateDraftField(playerId, 'deleted', deleted);
  };

  const handleSaveSeasonSettings = async (): Promise<boolean> => {
    if (!isDirty || isPending) return false;
    setFeedback({ target: 'save-season-settings', type: 'saving', text: 'Đang lưu...' });
    setIsSaving(true);
    try {
      const savedCount = dirtyUpdates.length;
      const res = await savePlayerSeasonSettingsBatchAction(selectedConfigSeason, dirtyUpdates);
      const error = actionError(res);
      if (error) {
        setFeedback({ target: 'save-season-settings', type: 'error', text: error });
        setIsSaving(false);
        return false;
      }

      await onDataChanged?.(['playerSeasonSettings']);
      setDraftMap({});
      setFeedback({ target: 'save-season-settings', type: 'success', text: `Đã lưu (${savedCount})` });
      startTransition(() => {
        router.refresh();
        setIsSaving(false);
      });
      return true;
    } catch {
      setFeedback({ target: 'save-season-settings', type: 'error', text: 'Lỗi khi lưu cài đặt' });
      setIsSaving(false);
      return false;
    }
  };

  const executeExitAction = useCallback((action: ExitAction) => {
    if (action.type === 'close') {
      onClose();
    } else if (action.type === 'tab') {
      setTab(action.tab);
    } else if (action.type === 'season') {
      handleConfigSeasonChange(action.season);
    }
  }, [onClose, handleConfigSeasonChange]);

  const requestExit = useCallback((action: ExitAction) => {
    if (isPending) return;
    if (isDirty) {
      setPendingExit(action);
      setShowDiscardDialog(true);
      return;
    }
    executeExitAction(action);
  }, [isPending, isDirty, executeExitAction]);

  const handleConfirmDiscard = () => {
    setDraftMap({});
    setShowDiscardDialog(false);
    if (pendingExit) {
      const action = pendingExit;
      setPendingExit(null);
      executeExitAction(action);
    }
  };

  const handleSaveAndExit = async () => {
    const ok = await handleSaveSeasonSettings();
    if (ok) {
      setShowDiscardDialog(false);
      if (pendingExit) {
        const action = pendingExit;
        setPendingExit(null);
        executeExitAction(action);
      }
    }
  };

  const handleCancelDiscard = () => {
    setShowDiscardDialog(false);
    setPendingExit(null);
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteTarget) {
          setDeleteTarget(null);
        } else if (deleteSeasonTarget) {
          setDeleteSeasonTarget(null);
        } else if (showDiscardDialog) {
          setShowDiscardDialog(false);
          setPendingExit(null);
        } else {
          requestExit({ type: 'close' });
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, deleteTarget, deleteSeasonTarget, showDiscardDialog, requestExit]);

  const swipeHandlers = useSwipeable({
    onSwipedDown: () => {
      if (deleteTarget || deleteSeasonTarget || showDiscardDialog) return;
      requestExit({ type: 'close' });
    },
    preventScrollOnSwipe: false,
    trackMouse: false,
  });

  if (!open) return null;

  const submit = async (
    action: (fd: FormData) => Promise<ActionResult>,
    formData: FormData,
    target: string,
    successText = 'Đã lưu',
    changedParts?: AppCachePart[],
  ): Promise<boolean> => {
    if (isPending) return false;
    setFeedback({ target, type: 'saving', text: 'Đang lưu...' });
    setIsSaving(true);
    try {
      const res = await action(formData);
      const error = actionError(res);
      if (error) {
        setFeedback({ target, type: 'error', text: error });
        setIsSaving(false);
        return false;
      }

      setFeedback({ target, type: 'success', text: successText });
      await onDataChanged?.(changedParts);
      startTransition(() => {
        router.refresh();
        setIsSaving(false);
      });
      return true;
    } catch {
      setFeedback({ target, type: 'error', text: 'Lỗi kết nối, vui lòng thử lại' });
      setIsSaving(false);
      return false;
    }
  };

  const submitDirect = async (
    action: () => Promise<ActionResult>,
    target: string,
    successText = 'Đã lưu',
    changedParts?: AppCachePart[],
  ): Promise<boolean> => {
    if (isPending) return false;
    setFeedback({ target, type: 'saving', text: 'Đang lưu...' });
    setIsSaving(true);
    try {
      const res = await action();
      const error = actionError(res);
      if (error) {
        setFeedback({ target, type: 'error', text: error });
        setIsSaving(false);
        return false;
      }
      setFeedback({ target, type: 'success', text: successText });
      await onDataChanged?.(changedParts);
      startTransition(() => {
        router.refresh();
        setIsSaving(false);
      });
      return true;
    } catch {
      setFeedback({ target, type: 'error', text: 'Lỗi kết nối, vui lòng thử lại' });
      setIsSaving(false);
      return false;
    }
  };

  const uploadChampionImage = async (entry: HallOfFameEntry, file: File | null) => {
    if (!file || isPending) return;
    const target = `hall-${entry.season}`;
    setFeedback({ target, type: 'saving', text: 'Đang xử lý ảnh...' });
    setIsSaving(true);
    try {
      const resized = await resizeChampionImage(file);
      const fd = new FormData();
      fd.append('seasonName', entry.season);
      fd.append('file', resized);
      const res = await uploadChampionImageAction(fd);
      const error = actionError(res);
      if (error) {
        setFeedback({ target, type: 'error', text: error });
        setIsSaving(false);
        return;
      }
      setFeedback({ target, type: 'success', text: 'Đã tải ảnh' });
      startTransition(() => {
        onDataChanged?.(['seasons']);
        router.refresh();
        setIsSaving(false);
      });
    } catch (error) {
      setFeedback({
        target,
        type: 'error',
        text: error instanceof Error ? error.message : 'Không xử lý được ảnh.',
      });
      setIsSaving(false);
    }
  };

  const deleteChampionImage = async (entry: HallOfFameEntry) => {
    if (isPending) return;
    const target = `hall-${entry.season}`;
    setFeedback({ target, type: 'saving', text: 'Đang xóa ảnh...' });
    setIsSaving(true);
    try {
      const fd = new FormData();
      fd.append('seasonName', entry.season);
      const res = await deleteChampionImageAction(fd);
      const error = actionError(res);
      if (error) {
        setFeedback({ target, type: 'error', text: error });
        setIsSaving(false);
        return;
      }
      setFeedback({ target, type: 'success', text: 'Đã xóa ảnh' });
      startTransition(() => {
        onDataChanged?.(['seasons']);
        router.refresh();
        setIsSaving(false);
      });
    } catch {
      setFeedback({ target, type: 'error', text: 'Không xóa được ảnh.' });
      setIsSaving(false);
    }
  };

  const visibleTabs = canEdit 
    ? [...tabs.filter(t => t.id !== 'access'), tabs.find(t => t.id === 'access')!]
    : tabs.filter(t => t.id === 'access');
  const activeTab = tab;

  return (
    <div className="fixed inset-0 z-[500] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-md animate-in fade-in duration-300"
        onClick={() => requestExit({ type: 'close' })}
      />
      <div
        className="relative w-full sm:max-w-4xl h-[92vh] sm:h-[640px] sm:rounded-3xl rounded-t-[2.5rem] border border-slate-500/25 bg-[#142034] shadow-[0_28px_90px_rgba(0,0,0,0.42)] overflow-hidden flex flex-col animate-in slide-in-from-bottom-10 duration-300"
      >
        <div
          {...swipeHandlers}
          className="flex flex-col border-b border-slate-500/25 shrink-0 touch-pan-y"
        >
          <div className="sm:hidden flex justify-center pt-2.5 pb-0.5">
            <span className="h-1 w-10 rounded-full bg-white/20" aria-hidden="true" />
          </div>
          <div className="flex items-center justify-between px-6 py-3 sm:py-5">
            <div>
              <h2 className="text-lg sm:text-xl font-black text-white tracking-tight">Cài đặt</h2>
              <p className="text-[9px] sm:text-[10px] font-bold text-slate-300/70 uppercase tracking-widest mt-0.5">
                {canEdit ? 'Đang có quyền chỉnh sửa' : 'Nhập mật khẩu để mở khóa'}
              </p>
            </div>
            <motion.button whileTap={{ scale: 0.9 }} onClick={() => requestExit({ type: 'close' })} aria-label="Đóng cài đặt" className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] flex items-center justify-center text-slate-300/80 transition-all">
              <X className="w-5 h-5" />
            </motion.button>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col sm:grid sm:grid-cols-[220px_1fr]">
          {/* Menu - Grid on Mobile, Sidebar on Desktop */}
          <div className="shrink-0 p-2 sm:p-4 border-b border-slate-500/25 bg-white/[0.035] sm:bg-white/[0.05] flex flex-col">
            <div className="grid grid-cols-2 sm:flex sm:flex-col gap-1 sm:gap-2 flex-1">
              {visibleTabs.map(({ id, label, Icon }) => (
                <motion.button
                  whileTap={{ scale: 0.95 }}
                  key={id}
                  onClick={() => {
                    if (id !== activeTab) {
                      requestExit({ type: 'tab', tab: id });
                    }
                  }}
                  className={cn(
                    'flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-2 sm:py-4 rounded-xl sm:rounded-2xl text-[9px] sm:text-[10px] font-black uppercase tracking-[0.15em] sm:tracking-[0.2em] transition-all',
                    activeTab === id 
                      ? 'bg-primary text-black shadow-lg shadow-primary/20 sm:scale-105' 
                      : 'text-slate-300/70 hover:text-white hover:bg-white/[0.08]',
                  )}
                >
                  <Icon className={cn("w-3.5 h-3.5 sm:w-4 sm:h-4", activeTab === id ? "opacity-100" : "opacity-40")} />
                  <span className="truncate">{label}</span>
                </motion.button>
              ))}
            </div>
            
            <div className="hidden sm:block mt-auto pt-4 text-center">
              <button 
                onClick={() => router.push('/fast-add')} 
                className="text-[8px] font-black uppercase text-slate-500/20 hover:text-primary/50 transition-colors tracking-widest"
                title="Bí kíp: Nhập điểm siêu tốc"
              >
                v1.0.0
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 sm:p-10 space-y-6 sm:space-y-8 animate-in fade-in slide-in-from-right-4 duration-500">
            {/* Season Selector for Configuration */}
            {canEdit && (activeTab === 'players' || activeTab === 'money') && (
              <div className="flex shrink-0 flex-col gap-3 rounded-2xl border border-primary/20 bg-primary/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-xs font-black uppercase tracking-widest text-primary">
                    Cấu hình riêng theo season
                  </div>
                </div>
                <select
                  value={selectedConfigSeason}
                  disabled={isPending}
                  onChange={(e) => {
                  const next = e.target.value;
                  if (next !== selectedConfigSeason) {
                    requestExit({ type: 'season', season: next });
                  }
                }}
                  className="rounded-xl bg-[#0f1a2c] border border-slate-500/25 px-4 py-2 text-xs font-bold text-white outline-none focus:border-primary/50 transition-all min-w-44"
                >
                  {seasons.map(s => (
                    <option key={s.id} value={s.name}>{s.name} {s.active ? '(Đang diễn ra)' : ''}</option>
                  ))}
                </select>
              </div>
            )}

            {activeTab === 'access' && (
              <div className="rounded-2xl border border-slate-500/25 bg-white/[0.055] p-6">
                <div className="flex items-center gap-4 mb-5">
                  <div className={cn(
                    "w-12 h-12 rounded-2xl flex items-center justify-center border",
                    canEdit ? "bg-primary/10 border-primary/20 text-primary" : "bg-white/[0.07] border-slate-400/20 text-slate-300/65"
                  )}>
                    <ShieldCheck className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="font-black text-white text-lg tracking-tight">{canEdit ? 'Quyền chỉnh sửa đang mở' : 'Mở quyền chỉnh sửa'}</div>
                    <p className="text-xs font-bold text-slate-300/65 uppercase tracking-widest">Xác thực để thay đổi dữ liệu</p>
                  </div>
                </div>

                {!canEdit ? (
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="text"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      placeholder="Nhập mật khẩu..."
                      className="flex-1 rounded-2xl bg-[#0f1a2c] border border-slate-500/25 px-5 py-4 text-white outline-none focus:border-primary/60 focus:bg-[#111f34] transition-all"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const ok = onUnlock(password);
                          if (ok) {
                            setPassword('');
                            onClose();
                          } else {
                            setFeedback({ target: 'access', type: 'error', text: 'Sai pass' });
                          }
                        }
                      }}
                    />
                    <button
                      onClick={() => {
                        const ok = onUnlock(password);
                        if (ok) {
                          setPassword('');
                          onClose();
                        } else {
                          setFeedback({ target: 'access', type: 'error', text: 'Sai pass' });
                        }
                      }}
                      className="rounded-2xl bg-primary px-8 py-4 text-xs font-black text-black uppercase tracking-widest shadow-lg shadow-primary/20 active:scale-95 transition-all"
                    >
                      Mở khóa
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-4">
                    <button
                      onClick={() => {
                        onLock();
                        setFeedback({ target: 'access', type: 'success', text: 'Đã khóa quyền chỉnh sửa' });
                      }}
                      className="rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] px-8 py-4 text-xs font-black text-slate-200/85 uppercase tracking-widest transition-all active:scale-95"
                    >
                      Khóa lại
                    </button>
                  </div>
                )}
                <div className="mt-3">
                  <InlineFeedback feedback={feedback} target="access" />
                </div>
              </div>
            )}

            {canEdit && activeTab === 'players' && (
              <div className="space-y-4">
                  <div className="space-y-2">
                    <div className="text-[10px] font-black text-slate-300/65 uppercase tracking-[0.2em] px-1">Thêm thành viên</div>
                    <form
                      action={async (fd) => {
                        if (isDirty) {
                          setFeedback({ target: 'add-player', type: 'error', text: 'Vui lòng lưu cài đặt trước khi thêm' });
                          return;
                        }
                        const ok = await submit(addPlayerAction, fd, 'add-player', 'Đã thêm', ['players', 'playerSeasonSettings']);
                        if (ok) setNewPlayerName('');
                      }}
                      className="flex gap-2"
                    >
                      <input type="hidden" name="season" value={selectedConfigSeason} />
                      <input
                        name="name"
                        value={newPlayerName}
                        onChange={(e) => setNewPlayerName(e.target.value)}
                        placeholder="Tên thành viên..."
                        className="flex-1 min-w-0 rounded-xl bg-[#0f1a2c] border border-slate-500/25 px-4 py-2.5 text-sm text-white outline-none focus:border-primary/50 transition-all"
                      />
                      <button disabled={isPending} className="shrink-0 rounded-xl bg-primary px-5 py-2.5 text-[10px] font-black text-black uppercase tracking-widest active:scale-95 transition-all disabled:opacity-50">Thêm</button>
                    </form>
                    <InlineFeedback feedback={feedback} target="add-player" />
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="text-[10px] font-black text-slate-300/65 uppercase tracking-[0.2em]">Danh sách thành viên</div>
                        {isDirty && (
                          <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                            {dirtyUpdates.length} chưa lưu
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <InlineFeedback feedback={feedback} target="save-season-settings" />
                        {isDirty && (
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => setDraftMap({})}
                            className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-slate-300/75 hover:text-white hover:bg-white/[0.06] transition-all disabled:opacity-50"
                          >
                            Hủy
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!isDirty || isPending}
                          onClick={handleSaveSeasonSettings}
                          className={cn(
                            "flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all shrink-0",
                            isDirty
                              ? "bg-primary text-black shadow-lg shadow-primary/25 hover:brightness-110 active:scale-95"
                              : "bg-white/[0.05] text-slate-400/60 border border-white/5 opacity-50 cursor-not-allowed"
                          )}
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Lưu cài đặt</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2" key={selectedConfigSeason}>
                      {baseSeasonPlayers
                        .slice()
                        .sort((a, b) => {
                          const aDel = draftMap[a.id]?.deleted !== undefined ? draftMap[a.id].deleted! : !!a.deleted_at;
                          const bDel = draftMap[b.id]?.deleted !== undefined ? draftMap[b.id].deleted! : !!b.deleted_at;
                          return Number(aDel) - Number(bDel);
                        })
                        .map(p => {
                          const isGuest = isGuestId(p.id);
                          const draft = draftMap[p.id];
                          const isDeleted = draft?.deleted !== undefined ? draft.deleted! : !!p.deleted_at;
                          const isActive = isGuest ? true : (draft?.active !== undefined ? draft.active! : p.active !== false);
                          const isPayFine = isGuest ? false : (draft?.pay_fine !== undefined ? draft.pay_fine! : p.pay_fine !== false);
                          const isHidden = isGuest ? true : (draft?.hidden !== undefined ? draft.hidden! : p.hidden === true);

                          const baseActive = p.active !== false;
                          const basePayFine = p.pay_fine !== false;
                          const baseHidden = p.hidden === true;
                          const baseDeleted = !!p.deleted_at;

                          const isPlayerDirty = !isGuest && (
                            (draft?.active !== undefined && draft.active !== baseActive) ||
                            (draft?.pay_fine !== undefined && draft.pay_fine !== basePayFine) ||
                            (draft?.hidden !== undefined && draft.hidden !== baseHidden) ||
                            (draft?.deleted !== undefined && draft.deleted !== baseDeleted)
                          );

                          return (
                            <div
                              key={p.id}
                              className={cn(
                                "group rounded-xl border p-2.5 sm:p-3 transition-all",
                                isPlayerDirty && "ring-1 ring-amber-400/40 border-amber-400/30",
                                !isDeleted
                                  ? "bg-white/[0.045] border-slate-500/20 hover:bg-white/[0.07]"
                                  : "bg-black/20 border-slate-500/12 opacity-60"
                              )}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  key={`${p.id}-${p.name}`}
                                  defaultValue={isGuest ? GUEST_NAME : p.name}
                                  disabled={isGuest || isDeleted || isPending}
                                  aria-label={`Tên thành viên ${isGuest ? GUEST_NAME : p.name}`}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  onBlur={async (e) => {
                                    const input = e.currentTarget;
                                    const trimmed = input.value.trim();
                                    if (isGuest) return;
                                    if (!trimmed) {
                                      input.value = p.name;
                                      return;
                                    }
                                    if (trimmed !== p.name) {
                                      const fd = new FormData();
                                      fd.append('id', p.id);
                                      fd.append('name', trimmed);
                                      const ok = await submit(updatePlayerAction, fd, `player-${p.id}`, 'Đã lưu', ['players', 'playerSeasonSettings']);
                                      if (!ok) {
                                        input.value = p.name;
                                      }
                                    }
                                  }}
                                  className="flex-1 min-w-0 rounded-lg bg-transparent px-2 py-1 text-sm font-bold text-white outline-none focus:bg-white/[0.05] focus:text-primary transition-colors disabled:text-primary disabled:cursor-not-allowed"
                                />

                                {isDeleted && (
                                  <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                                    {p.deleted_at ? 'Đã xoá khỏi mùa' : 'Chờ xoá'}
                                  </span>
                                )}
                                {isPlayerDirty && !isDeleted && (
                                  <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300" title="Có thay đổi chưa lưu">
                                    Chưa lưu
                                  </span>
                                )}
                                <InlineFeedback feedback={feedback} target={`player-${p.id}`} />

                                {!isGuest && (
                                  <button
                                    type="button"
                                    disabled={isPending}
                                    title={isDeleted ? 'Khôi phục' : 'Xoá khỏi mùa'}
                                    aria-label={isDeleted ? `Khôi phục ${p.name}` : `Xoá ${p.name} khỏi mùa`}
                                    onClick={() => {
                                      if (isDeleted) {
                                        handleToggleDeletedDraft(p.id, false);
                                      } else {
                                        setDeleteTarget(p);
                                      }
                                    }}
                                    className={cn(
                                      "shrink-0 min-w-8 px-2.5 h-8 rounded-lg border flex items-center justify-center transition-all",
                                      isDeleted
                                        ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                                        : "border-red-500/15 bg-red-500/5 text-red-300 hover:text-red-200 hover:bg-red-500/15"
                                    )}
                                  >
                                    <span className="text-[11px] font-bold">{isDeleted ? 'Khôi phục' : <Trash2 className="w-3.5 h-3.5" />}</span>
                                  </button>
                                )}
                              </div>

                              <div className="mt-2 pt-2 border-t border-white/[0.06] flex flex-wrap items-center gap-1.5 sm:gap-2">
                                <label className={cn(
                                  "inline-flex items-center gap-2 min-h-[30px] px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors select-none",
                                  isGuest || isDeleted || isPending ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                                  isActive
                                    ? "border-primary/30 bg-primary/10 text-primary"
                                    : "border-white/10 bg-white/[0.03] text-slate-300/75 hover:bg-white/[0.06]"
                                )}>
                                  <input
                                    type="checkbox"
                                    checked={isActive}
                                    disabled={isGuest || isDeleted || isPending}
                                    onChange={(e) => handleToggleDraft(p.id, 'active', e.target.checked)}
                                    className="w-3.5 h-3.5 rounded border-white/20 bg-white/5 text-primary focus:ring-0 focus:ring-offset-0"
                                  />
                                  <span>Danh sách chọn</span>
                                  {isGuest && <span className="text-[10px] font-semibold text-slate-400">(Mặc định)</span>}
                                </label>

                                {!isGuest && (
                                  <label
                                    title="Phạt tiền"
                                    className={cn(
                                      "inline-flex items-center gap-2 min-h-[30px] px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors select-none",
                                      isDeleted || isPending ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                                      isPayFine
                                        ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                                        : "border-white/10 bg-white/[0.03] text-slate-300/75 hover:bg-white/[0.06]"
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isPayFine}
                                      disabled={isDeleted || isPending}
                                      onChange={(e) => handleToggleDraft(p.id, 'pay_fine', e.target.checked)}
                                      className="w-3.5 h-3.5 rounded border-amber-500/20 bg-white/5 text-amber-500 focus:ring-0 focus:ring-offset-0"
                                    />
                                    <span>Phạt tiền</span>
                                  </label>
                                )}

                                {!isGuest && (
                                  <label
                                    title="Ẩn khỏi BXH"
                                    className={cn(
                                      "inline-flex items-center gap-2 min-h-[30px] px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors select-none",
                                      isDeleted || isPending ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                                      isHidden
                                        ? "border-sky-400/30 bg-sky-400/10 text-sky-200"
                                        : "border-white/10 bg-white/[0.03] text-slate-300/75 hover:bg-white/[0.06]"
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isHidden}
                                      disabled={isDeleted || isPending}
                                      onChange={(e) => handleToggleDraft(p.id, 'hidden', e.target.checked)}
                                      className="w-3.5 h-3.5 rounded border-slate-500/20 bg-white/5 text-slate-400 focus:ring-0 focus:ring-offset-0"
                                    />
                                    <span>Ẩn BXH</span>
                                  </label>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>

                    {isDirty && (
                      <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-2xl bg-[#0b1320]/95 backdrop-blur-md border border-primary/30 shadow-2xl animate-in slide-in-from-bottom-2 duration-200 mt-4">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping shrink-0" />
                          <span className="text-xs font-bold text-slate-200 truncate">
                            <span className="text-primary font-black">{dirtyUpdates.length}</span> thay đổi chưa lưu ({selectedConfigSeason})
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => setDraftMap({})}
                            className="px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider text-slate-300 hover:text-white transition-all"
                          >
                            Hủy
                          </button>
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={handleSaveSeasonSettings}
                            className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-primary text-black text-xs font-black uppercase tracking-wider shadow-lg shadow-primary/20 hover:brightness-110 active:scale-95 transition-all"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>Lưu ngay</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
            )}

            {canEdit && activeTab === 'seasons' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-3">
                    <div className="text-[10px] font-black text-slate-300/70 uppercase tracking-[0.2em] px-1">Tạo Season mới</div>
                    <form action={(fd) => { void submit(createSeasonAction, fd, 'create-season', 'Đã tạo', ['seasons', 'config', 'playerSeasonSettings']); }} className="flex gap-2">
                      <input name="name" placeholder="Tên Season..." className="flex-1 rounded-2xl bg-[#0f1a2c] border border-slate-500/25 px-4 py-3 text-sm text-white outline-none focus:border-primary/50 transition-all" />
                      <button disabled={isPending} className="rounded-2xl bg-primary px-4 py-3 text-[10px] font-black text-black uppercase tracking-widest shadow-lg shadow-primary/10 active:scale-95 transition-all">Tạo</button>
                    </form>
                    <InlineFeedback feedback={feedback} target="create-season" />
                  </div>

                  <div className="space-y-3">
                    <div className="text-[10px] font-black text-slate-300/70 uppercase tracking-[0.2em] px-1">Kết thúc nhanh</div>
                    <button 
                      onClick={() => submit(endSeasonAction, new FormData(), 'end-season', 'Đã bắt đầu Season mới', ['seasons', 'config'])}
                      disabled={isPending}
                      className="w-full rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] border border-slate-500/25 px-5 py-3 text-[10px] font-black text-white/60 hover:text-white uppercase tracking-widest transition-all active:scale-95 flex items-center justify-center gap-2"
                    >
                      <Trophy className="w-4 h-4 text-primary" />
                      Kết thúc & Sang Season mới
                    </button>
                    <InlineFeedback feedback={feedback} target="end-season" />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="text-[10px] font-black text-slate-300/65 uppercase tracking-[0.2em] px-1">Danh sách Season</div>
                  <div className="grid grid-cols-1 gap-2">
                    {seasons.map(s => (
                      <div key={s.id || s.name} className={cn(
                        "group flex items-center justify-between gap-4 rounded-2xl border p-3 transition-all",
                        s.active 
                          ? "bg-primary/5 border-primary/20" 
                          : "bg-white/[0.045] border-slate-500/20 hover:bg-white/[0.07]"
                      )}>
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-black text-white text-base tracking-tight truncate">{s.name}</span>
                          {s.active && <span className="px-2 py-0.5 rounded-full bg-primary text-[8px] font-black text-black uppercase tracking-widest">Đang chạy</span>}
                          <InlineFeedback feedback={feedback} target={`season-${s.name}`} />
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {!s.active && (
                            <form action={(fd) => { void submit(setActiveSeasonAction, fd, `season-${s.name}`, 'Đã kích hoạt', ['seasons', 'config']); }}>
                              <input type="hidden" name="name" value={s.name} />
                              <button disabled={isPending} className="rounded-lg bg-white/[0.07] hover:bg-white/[0.12] px-3 py-1.5 text-[9px] font-black text-slate-300/80 hover:text-white uppercase tracking-widest transition-all">
                                Kích hoạt
                              </button>
                            </form>
                          )}
                          <button
                            type="button"
                            onClick={() => setDeleteSeasonTarget(s.name)}
                            className="w-8 h-8 rounded-lg border border-red-500/10 bg-red-500/5 text-red-400/20 hover:text-red-400 hover:bg-red-500/15 flex items-center justify-center transition-all"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {canEdit && activeTab === 'hall' && (
              <div className="space-y-5">
                <div className="rounded-2xl border border-amber-300/20 bg-amber-300/[0.06] p-5">
                  <div className="flex items-start gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-200/25 bg-amber-200/10 text-amber-100">
                      <ImageIcon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-black text-white">Ảnh vinh danh champion</h3>
                      <p className="mt-1 text-xs font-bold leading-relaxed text-slate-300/65">
                        Ảnh được gắn theo Season đã kết thúc, không gắn vào hồ sơ người chơi. Hệ thống sẽ crop về tỉ lệ 3:4 và lưu dưới dạng WebP.
                      </p>
                    </div>
                  </div>
                </div>

                {hallEntries.length === 0 ? (
                  <div className="rounded-2xl border border-slate-500/20 bg-white/[0.045] p-6 text-sm font-bold text-slate-300/60">
                    Chưa có Season đã kết thúc có champion để tải ảnh.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3">
                    {hallEntries.map((entry) => {
                      const target = `hall-${entry.season}`;
                      return (
                        <div key={entry.season} className="rounded-2xl border border-slate-500/20 bg-white/[0.045] p-3 sm:p-4">
                          <div className="flex gap-3 sm:gap-4">
                            <HallImagePreview entry={entry} />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                <div className="min-w-0">
                                  <div className="text-[10px] font-black uppercase tracking-[0.2em] text-amber-200/80">{entry.season}</div>
                                  <div className="mt-1 truncate text-base font-black text-white">{entry.playerName}</div>
                                  <div className="mt-1 text-xs font-bold text-slate-300/55">
                                    {Math.round(entry.winRate)}% · {entry.wins}W-{entry.losses}L · {entry.total} trận
                                  </div>
                                </div>
                                <InlineFeedback feedback={feedback} target={target} />
                              </div>

                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <label className={cn(
                                  "inline-flex cursor-pointer items-center gap-2 rounded-xl bg-primary px-3 py-2 text-[10px] font-black uppercase tracking-widest text-black transition-all active:scale-95",
                                  isPending && "pointer-events-none opacity-60",
                                )}>
                                  <Upload className="h-3.5 w-3.5" />
                                  Tải ảnh
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    className="hidden"
                                    disabled={isPending}
                                    onChange={(event) => {
                                      const file = event.target.files?.[0] || null;
                                      uploadChampionImage(entry, file);
                                      event.target.value = '';
                                    }}
                                  />
                                </label>
                                <button
                                  type="button"
                                  disabled={isPending || !entry.imageUrl}
                                  onClick={() => deleteChampionImage(entry)}
                                  className="inline-flex items-center gap-2 rounded-xl border border-red-400/15 bg-red-500/10 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-red-300 transition-all hover:bg-red-500/15 disabled:cursor-not-allowed disabled:opacity-35 active:scale-95"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Xóa ảnh
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {canEdit && activeTab === 'money' && (() => {
              const selectedSeasonInfo = seasons.find(s => s.name === selectedConfigSeason);
              const currentSeasonLoseMoney = selectedSeasonInfo?.lose_money !== undefined ? selectedSeasonInfo.lose_money : Number(config.lose_money || 5000);

              const handleSaveSeasonFine = (e: React.FormEvent<HTMLFormElement>) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                const amount = Number(fd.get('lose_money') || 5000);
                const seasonId = selectedSeasonInfo?.id || selectedConfigSeason;
                
                submitDirect(
                  () => updateSeasonFineAction(seasonId, amount),
                  'fine',
                  'Đã lưu',
                  ['config', 'seasons']
                );
              };

              return (
                <div className="space-y-4">
                  <div className="text-[10px] font-black text-slate-300/70 uppercase tracking-[0.2em] px-1">Cấu hình tài chính</div>
                  <form onSubmit={handleSaveSeasonFine} className="space-y-5 rounded-2xl border border-slate-500/25 bg-white/[0.055] p-6">
                    <div className="space-y-2">
                      <label className="text-xs font-black text-slate-300/75 uppercase tracking-widest">Mức phạt mỗi lượt thua ({selectedConfigSeason})</label>
                      <div className="relative">
                        <input key={selectedConfigSeason} name="lose_money" type="number" defaultValue={currentSeasonLoseMoney} className="w-full rounded-2xl bg-[#0f1a2c] border border-slate-500/25 px-5 py-4 text-white font-black text-xl outline-none focus:border-primary/50 transition-all pl-12" />
                        <div className="absolute left-5 top-1/2 -translate-y-1/2 text-slate-300/65 font-black text-lg">₫</div>
                      </div>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <InlineFeedback feedback={feedback} target="fine" />
                      <button disabled={isPending} className="rounded-2xl bg-primary px-10 py-4 text-xs font-black text-black uppercase tracking-widest shadow-lg shadow-primary/20 active:scale-95 transition-all">Lưu cấu hình</button>
                    </div>
                  </form>
                </div>
              );
            })()}
          </div>
        </div>

        {/* Delete Player Modal */}
        {deleteTarget && (
          <div className="absolute inset-0 z-[600] flex items-center justify-center bg-black/70 backdrop-blur-md p-6">
            <div className="w-full max-w-sm rounded-[2.5rem] border border-red-500/20 bg-[#142034] p-8 shadow-2xl animate-in zoom-in-95 duration-200">
              <div className="flex flex-col items-center text-center gap-6">
                <div className="w-16 h-16 rounded-3xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400">
                   <AlertTriangle className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Xoá khỏi mùa này?</h3>
                  <p className="mt-2 text-sm font-bold text-slate-300/70 leading-relaxed">
                    Xoá {deleteTarget.name} khỏi {selectedConfigSeason} sẽ ẩn {matches.filter(m => (m.season || 'Season 1') === selectedConfigSeason && !m.deleted_at && [m.win_1, m.win_2, m.lose_1, m.lose_2].includes(deleteTarget.id)).length} trận liên quan và tính lại thống kê. Có thể khôi phục sau; các mùa khác không đổi.
                  </p>
                </div>
                <div className="flex gap-3 w-full">
                  <button onClick={() => setDeleteTarget(null)} className="flex-1 rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] px-4 py-4 text-xs font-black text-slate-300/75 uppercase tracking-widest transition-all">Hủy</button>
                  <button
                    onClick={() => {
                      handleToggleDeletedDraft(deleteTarget.id, true);
                      setDeleteTarget(null);
                    }}
                    className="flex-1 rounded-2xl bg-red-500 hover:bg-red-600 px-4 py-4 text-xs font-black text-white uppercase tracking-widest shadow-lg shadow-red-500/20 active:scale-95 transition-all"
                  >
                    Đánh dấu xoá
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Unsaved Changes Discard Dialog */}
        {showDiscardDialog && (
          <div className="absolute inset-0 z-[650] flex items-center justify-center bg-black/75 backdrop-blur-md p-6">
            <div className="w-full max-w-sm rounded-[2.5rem] border border-amber-500/25 bg-[#142034] p-8 shadow-2xl animate-in zoom-in-95 duration-200">
              <div className="flex flex-col items-center text-center gap-5">
                <div className="w-16 h-16 rounded-3xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-center text-amber-400">
                  <AlertTriangle className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Cài đặt chưa được lưu</h3>
                  <p className="mt-2 text-xs font-bold text-slate-300/70 leading-relaxed">
                    Bạn có <span className="text-amber-400 font-black">{dirtyUpdates.length}</span> thay đổi cài đặt chưa lưu cho mùa <span className="text-white font-black">{selectedConfigSeason}</span>. Bạn có muốn lưu trước khi tiếp tục không?
                  </p>
                </div>
                <div className="flex flex-col gap-2.5 w-full pt-1">
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={handleSaveAndExit}
                    className="w-full flex items-center justify-center gap-2 rounded-2xl bg-primary py-3.5 text-xs font-black text-black uppercase tracking-widest shadow-lg shadow-primary/20 active:scale-95 transition-all"
                  >
                    <Save className="w-4 h-4" />
                    Lưu & Tiếp tục
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={handleConfirmDiscard}
                    className="w-full rounded-2xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 py-3 text-xs font-black text-red-300 uppercase tracking-widest transition-all"
                  >
                    Rời khỏi không lưu
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={handleCancelDiscard}
                    className="w-full rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] py-3 text-xs font-black text-slate-400 uppercase tracking-widest transition-all"
                  >
                    Tiếp tục chỉnh sửa
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Delete Season Modal */}
        {deleteSeasonTarget && (
          <div className="absolute inset-0 z-[600] flex items-center justify-center bg-black/70 backdrop-blur-md p-6">
            <div className="w-full max-w-sm rounded-[2.5rem] border border-red-500/20 bg-[#142034] p-8 shadow-2xl animate-in zoom-in-95 duration-200">
              <div className="flex flex-col items-center text-center gap-6">
                <div className="w-16 h-16 rounded-3xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400">
                   <AlertTriangle className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Xóa Season & Trận?</h3>
                  <p className="mt-2 text-sm font-bold text-slate-300/70 leading-relaxed">
                    Xóa <strong className="text-white">{deleteSeasonTarget}</strong> và toàn bộ trận đấu trong season này. Dữ liệu sẽ được backup vào Archive.
                  </p>
                </div>
                <div className="flex gap-3 w-full">
                  <button onClick={() => setDeleteSeasonTarget(null)} className="flex-1 rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] px-4 py-4 text-xs font-black text-slate-300/75 uppercase tracking-widest transition-all">Hủy</button>
                  <button
                    onClick={() => {
                      if (isPending) return;
                      const fd = new FormData();
                      fd.append('name', deleteSeasonTarget);
                      setFeedback({ target: 'delete-season', type: 'saving', text: 'Đang xóa...' });
                      setIsSaving(true);
                      (async () => {
                        try {
                          const res = await deleteSeasonAction(fd);
                          const error = actionError(res);
                          if (error) {
                            setFeedback({ target: 'delete-season', type: 'error', text: error });
                            setIsSaving(false);
                            return;
                          }
                          setFeedback({ target: 'delete-season', type: 'success', text: 'Đã xóa' });
                          setDeleteSeasonTarget(null);
                          startTransition(() => {
                            onDataChanged?.(['seasons', 'matches', 'config', 'playerSeasonSettings']);
                            router.refresh();
                            setIsSaving(false);
                          });
                        } catch {
                          setFeedback({ target: 'delete-season', type: 'error', text: 'Lỗi khi xóa Season' });
                          setIsSaving(false);
                        }
                      })();
                    }}
                    className="flex-1 rounded-2xl bg-red-500 hover:bg-red-600 px-4 py-4 text-xs font-black text-white uppercase tracking-widest shadow-lg shadow-red-500/20 active:scale-95 transition-all"
                  >
                    Xóa sạch
                  </button>
                </div>
                <InlineFeedback feedback={feedback} target="delete-season" />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
