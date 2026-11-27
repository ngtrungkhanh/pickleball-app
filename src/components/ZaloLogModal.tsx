'use client';
import { useState, useTransition, useCallback, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  ClipboardPaste, X, Check, AlertCircle, Trash2, 
  Clock, Trophy, Ghost, Loader2, Sparkles, AlertTriangle
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { parseZaloLog, type ParsedZaloMatch, type PlayerCandidate } from '@/lib/zalo-log-parser';
import { addMatchesBatchAction, type BatchMatchInput } from '@/app/actions';

function PortalLayer({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
}

interface ZaloLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  players: PlayerCandidate[];
  initialClipboardText?: string;
  existingMatches?: any[];
  onSuccess?: (savedCount: number) => void;
}

export function ZaloLogModal({
  isOpen,
  onClose,
  players,
  initialClipboardText = '',
  existingMatches = [],
  onSuccess,
}: ZaloLogModalProps) {
  const activePlayers = players.filter(p => p.active !== false && !p.deleted_at && p.id && p.name);

  const initialParse = initialClipboardText.trim()
    ? parseZaloLog(initialClipboardText, activePlayers, existingMatches)
    : null;

  const [rawText, setRawText] = useState(initialClipboardText);
  const [parsedMatches, setParsedMatches] = useState<ParsedZaloMatch[]>(initialParse?.matches || []);
  const [selectedMatchIds, setSelectedMatchIds] = useState<Set<string>>(
    () => new Set(initialParse?.matches.filter(m => !m.isDuplicate).map(m => m.tempId) || [])
  );
  const [ignoredCount, setIgnoredCount] = useState<number>(initialParse?.ignoredLines.length || 0);
  const [isPending, startTransition] = useTransition();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successCount, setSuccessCount] = useState<number | null>(null);
  const [showManualInput, setShowManualInput] = useState<boolean>(
    !initialParse || initialParse.matches.length === 0
  );

  const doParse = useCallback((text: string) => {
    if (!text.trim()) {
      setParsedMatches([]);
      setSelectedMatchIds(new Set());
      setIgnoredCount(0);
      return;
    }

    const res = parseZaloLog(text, activePlayers, existingMatches);
    setParsedMatches(res.matches);
    setIgnoredCount(res.ignoredLines.length);

    // Default select only non-duplicate matches
    const validNewIds = new Set(res.matches.filter(m => !m.isDuplicate).map(m => m.tempId));
    setSelectedMatchIds(validNewIds);

    if (res.matches.length === 0) {
      setShowManualInput(true);
      setErrorMessage('Không nhận diện được trận đấu nào từ đoạn text này. Vui lòng kiểm tra lại log chat.');
    } else {
      setShowManualInput(false);
      setErrorMessage(null);
    }
  }, [activePlayers, existingMatches]);

  const handleManualAnalyze = () => {
    doParse(rawText);
  };

  const handlePasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setRawText(text);
        doParse(text);
      } else {
        setErrorMessage('Clipboard của bạn đang trống.');
      }
    } catch {
      setErrorMessage('Không thể đọc Clipboard. Vui lòng dán trực tiếp vào ô bên dưới.');
      setShowManualInput(true);
    }
  };

  const toggleSelect = (tempId: string) => {
    const next = new Set(selectedMatchIds);
    if (next.has(tempId)) next.delete(tempId);
    else next.add(tempId);
    setSelectedMatchIds(next);
  };

  const removeMatch = (tempId: string) => {
    setParsedMatches(prev => prev.filter(m => m.tempId !== tempId));
    const next = new Set(selectedMatchIds);
    next.delete(tempId);
    setSelectedMatchIds(next);
  };

  const updateMatchField = (tempId: string, patch: Partial<ParsedZaloMatch>) => {
    setParsedMatches(prev =>
      prev.map(m => {
        if (m.tempId !== tempId) return m;
        const updated = { ...m, ...patch };
        const unique = new Set([updated.win1, updated.win2, updated.lose1, updated.lose2].filter(Boolean));
        updated.isValid = unique.size === 4 && Boolean(updated.win1 && updated.win2 && updated.lose1 && updated.lose2);
        return updated;
      })
    );
  };

  const handleSaveMatches = () => {
    const matchesToSave = parsedMatches.filter(m => selectedMatchIds.has(m.tempId));
    if (matchesToSave.length === 0) {
      setErrorMessage('Chưa chọn trận đấu nào để lưu.');
      return;
    }

    // Check if any selected match has invalid players
    const invalid = matchesToSave.find(m => !m.isValid);
    if (invalid) {
      setErrorMessage(`Trận lúc ${invalid.dateDisplay} chưa đủ 4 người chơi khác nhau. Vui lòng chọn đủ người chơi trước khi lưu.`);
      return;
    }

    setErrorMessage(null);
    startTransition(async () => {
      const payload: BatchMatchInput[] = matchesToSave.map(m => ({
        win1: m.win1,
        win2: m.win2,
        lose1: m.lose1,
        lose2: m.lose2,
        winScore: m.winScore,
        loseScore: m.loseScore,
        playedAt: m.playedAt,
        createdBy: `${m.sender} [Zalo Log]`,
        clientRequestId: m.clientRequestId,
      }));

      const res = await addMatchesBatchAction(payload);
      if ('error' in res && res.error) {
        setErrorMessage(res.error);
      } else if ('count' in res) {
        const count = res.count ?? matchesToSave.length;
        setSuccessCount(count);
        setTimeout(() => {
          onSuccess?.(count);
          onClose();
        }, 1200);
      }
    });
  };

  if (!isOpen) return null;

  const selectedCount = parsedMatches.filter(m => selectedMatchIds.has(m.tempId)).length;
  const duplicateCount = parsedMatches.filter(m => m.isDuplicate).length;

  return (
    <PortalLayer>
      <div className="fixed inset-0 z-[1200] flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 bg-black/80 backdrop-blur-md"
          onClick={onClose}
        />

        {/* Modal Window */}
        <motion.div
          initial={{ scale: 0.95, opacity: 0, y: 15 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 15 }}
          className="relative w-full max-w-2xl max-h-[90vh] flex flex-col rounded-3xl border border-white/10 bg-slate-950 text-white shadow-2xl overflow-hidden z-10"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-slate-900/60">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                <ClipboardPaste className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-black tracking-tight flex items-center gap-2">
                  Nhập trận từ Log Zalo
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/20 text-primary border border-primary/30">
                    Fuzzy Filter
                  </span>
                </h2>
                <p className="text-xs text-white/40 font-medium">
                  Tự động lọc tỉ số, tên người chơi & chống trùng lặp thông minh
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center text-white/40 hover:text-white transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Success Overlay */}
          <AnimatePresence>
            {successCount !== null && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                className="absolute inset-0 bg-slate-950/95 z-50 flex flex-col items-center justify-center gap-4 p-6 text-center"
              >
                <div className="w-16 h-16 rounded-3xl bg-green-500/20 border border-green-500/30 flex items-center justify-center text-green-400">
                  <Check className="w-8 h-8 stroke-[3]" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white">Đã lưu thành công!</h3>
                  <p className="text-sm text-white/50 mt-1">Đã nhập {successCount} trận đấu vào cơ sở dữ liệu và làm mới bảng xếp hạng.</p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
            {/* Error banner */}
            {errorMessage && (
              <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Toggle between preview and raw input */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs">
                {parsedMatches.length > 0 && !showManualInput && (
                  <span className="text-white/60 font-medium">
                    Tìm thấy <b className="text-primary">{parsedMatches.length}</b> trận
                    {duplicateCount > 0 && (
                      <span className="text-amber-300 ml-1 font-bold">({duplicateCount} trận trùng đã bỏ chọn)</span>
                    )}
                    {ignoredCount > 0 && <span className="text-white/40"> (bỏ qua {ignoredCount} dòng chat)</span>}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePasteFromClipboard}
                  className="text-xs px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-white/70 hover:text-white border border-white/10 flex items-center gap-1.5 transition-all"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  Dán lại từ Clipboard
                </button>
                <button
                  type="button"
                  onClick={() => setShowManualInput(!showManualInput)}
                  className="text-xs px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-white/70 hover:text-white border border-white/10 transition-all"
                >
                  {showManualInput ? 'Xem kết quả lọc' : 'Sửa log gốc'}
                </button>
              </div>
            </div>

            {/* Manual text input area */}
            {showManualInput && (
              <div className="space-y-3">
                <textarea
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  placeholder="Dán toàn bộ log chat Zalo vào đây... Ví dụ:&#10;[23/11/2026 17:24:19] Nam: Hà khánh 11 8 nam chung&#10;[23/11/2026 17:24:33] Nam: Nam khánh 11 0 văn hà"
                  rows={6}
                  className="w-full rounded-2xl bg-black/40 border border-white/10 p-3.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-primary/50 transition-colors font-mono"
                />
                <button
                  type="button"
                  onClick={handleManualAnalyze}
                  className="w-full py-2.5 rounded-xl bg-primary text-black font-black text-xs uppercase tracking-wider hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
                >
                  <Sparkles className="w-4 h-4" />
                  Lọc trận đấu từ text
                </button>
              </div>
            )}

            {/* Parsed Match Cards */}
            {!showManualInput && parsedMatches.length > 0 && (
              <div className="space-y-3">
                {parsedMatches.map((match, idx) => {
                  const isSelected = selectedMatchIds.has(match.tempId);
                  return (
                    <div
                      key={match.tempId}
                      className={cn(
                        'p-4 rounded-2xl border transition-all space-y-3',
                        match.isDuplicate
                          ? isSelected
                            ? 'bg-amber-500/[0.08] border-amber-500/40'
                            : 'bg-white/[0.01] border-white/5 opacity-50'
                          : isSelected
                            ? match.isValid
                              ? 'bg-white/[0.03] border-white/10'
                              : 'bg-amber-500/[0.04] border-amber-500/30'
                            : 'opacity-40 bg-white/[0.01] border-white/5'
                      )}
                    >
                      {/* Match header info */}
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelect(match.tempId)}
                            className="w-4 h-4 rounded border-white/20 bg-black/40 text-primary focus:ring-0 cursor-pointer"
                          />
                          <span className="font-bold text-white/80">Trận #{idx + 1}</span>
                          <span className="text-[11px] text-white/40 flex items-center gap-1 font-mono">
                            <Clock className="w-3 h-3" />
                            {match.dateDisplay}
                          </span>
                          {match.isDuplicate && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px] font-black flex items-center gap-1">
                              <AlertTriangle className="w-2.5 h-2.5" />
                              Đã nhập trước đó
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-white/40 truncate max-w-[120px]">
                            {match.sender}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeMatch(match.tempId)}
                            className="text-white/30 hover:text-red-400 transition-colors p-1"
                            title="Xóa trận này"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Duplicate warning note */}
                      {match.isDuplicate && (
                        <div className="text-[11px] text-amber-300/80 bg-amber-500/10 px-2.5 py-1.5 rounded-lg border border-amber-500/20 flex items-center gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                          <span>{match.duplicateReason || 'Trận này đã tồn tại trong hệ thống. Tự động bỏ chọn để tránh nhập trùng.'}</span>
                        </div>
                      )}

                      {/* Score and Teams grid */}
                      <div className="grid grid-cols-1 sm:grid-cols-11 gap-2.5 items-center bg-black/30 p-2.5 rounded-xl border border-white/5">
                        {/* Winner Team */}
                        <div className="sm:col-span-5 space-y-1.5">
                          <div className="flex items-center gap-1 text-[10px] font-black uppercase text-green-400">
                            <Trophy className="w-3 h-3" />
                            Đội Thắng
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={match.win1}
                              onChange={(e) => updateMatchField(match.tempId, { win1: e.target.value })}
                              className="w-full text-xs bg-slate-900 border border-green-500/30 rounded-lg px-2 py-1.5 text-white focus:outline-none focus:border-green-400 font-medium"
                            >
                              <option value="">Chọn...</option>
                              {activePlayers.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                            <select
                              value={match.win2}
                              onChange={(e) => updateMatchField(match.tempId, { win2: e.target.value })}
                              className="w-full text-xs bg-slate-900 border border-green-500/30 rounded-lg px-2 py-1.5 text-white focus:outline-none focus:border-green-400 font-medium"
                            >
                              <option value="">Chọn...</option>
                              {activePlayers.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Score Inputs */}
                        <div className="sm:col-span-1 flex sm:flex-col items-center justify-center gap-1 font-mono font-black text-sm">
                          <input
                            type="number"
                            value={match.winScore}
                            onChange={(e) => updateMatchField(match.tempId, { winScore: parseInt(e.target.value, 10) || 0 })}
                            className="w-9 text-center bg-slate-900 text-green-400 border border-green-500/40 rounded-md py-1 text-xs font-bold"
                          />
                          <span className="text-white/30 text-xs">-</span>
                          <input
                            type="number"
                            value={match.loseScore}
                            onChange={(e) => updateMatchField(match.tempId, { loseScore: parseInt(e.target.value, 10) || 0 })}
                            className="w-9 text-center bg-slate-900 text-red-400 border border-red-500/40 rounded-md py-1 text-xs font-bold"
                          />
                        </div>

                        {/* Loser Team */}
                        <div className="sm:col-span-5 space-y-1.5">
                          <div className="flex items-center gap-1 text-[10px] font-black uppercase text-red-400">
                            <Ghost className="w-3 h-3" />
                            Đội Thua
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={match.lose1}
                              onChange={(e) => updateMatchField(match.tempId, { lose1: e.target.value })}
                              className="w-full text-xs bg-slate-900 border border-red-500/30 rounded-lg px-2 py-1.5 text-white focus:outline-none focus:border-red-400 font-medium"
                            >
                              <option value="">Chọn...</option>
                              {activePlayers.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                            <select
                              value={match.lose2}
                              onChange={(e) => updateMatchField(match.tempId, { lose2: e.target.value })}
                              className="w-full text-xs bg-slate-900 border border-red-500/30 rounded-lg px-2 py-1.5 text-white focus:outline-none focus:border-red-400 font-medium"
                            >
                              <option value="">Chọn...</option>
                              {activePlayers.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>

                      {/* Validation warning */}
                      {!match.isValid && (
                        <div className="flex items-center gap-1.5 text-[11px] text-amber-300 bg-amber-500/10 px-2.5 py-1 rounded-lg border border-amber-500/20">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>{match.validationError || 'Chưa đủ 4 người chơi hợp lệ. Vui lòng chọn lại.'}</span>
                        </div>
                      )}

                      <div className="text-[11px] text-white/30 truncate font-mono">
                        Gốc: {match.rawLine}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-between p-4 sm:p-5 border-t border-white/10 bg-slate-900/60">
            <button
              type="button"
              onClick={onClose}
              disabled={isPending}
              className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-white/60 hover:text-white font-bold text-xs uppercase tracking-wider transition-colors"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={handleSaveMatches}
              disabled={isPending || selectedCount === 0 || successCount !== null}
              className={cn(
                'px-6 py-2.5 rounded-xl font-black text-xs uppercase tracking-wider flex items-center gap-2 shadow-lg transition-all',
                selectedCount > 0 && !isPending && successCount === null
                  ? 'bg-primary text-black hover:bg-primary/90 shadow-primary/20 active:scale-95'
                  : 'bg-white/10 text-white/30 cursor-not-allowed'
              )}
            >
              {isPending ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Đang lưu {selectedCount} trận...
                </>
              ) : (
                <>
                  <Check className="w-4 h-4 stroke-[3]" />
                  Xác nhận nhập ({selectedCount} trận)
                </>
              )}
            </button>
          </div>
        </motion.div>
      </div>
    </PortalLayer>
  );
}
