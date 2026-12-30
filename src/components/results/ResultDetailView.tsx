import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileSearch,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { apiFetchBlob, downloadBlob } from '../../lib/files';
import { formatFileSize, formatTimestamp } from '../../lib/format';
import { isNativePlatform } from '../../lib/platform';
import type {
  AcademicResultDetail,
  ExtractedCourseRow,
  ExtractionFlag,
  ResultAutoMatchSummaryDTO,
  ResultGrade,
  ResitVerifyImpact,
  User,
} from '../../types';
import { ResultCommentsSection } from './ResultCommentsSection';

interface ResultDetailViewProps {
  resultId: string;
  currentUser: User;
  isPastYearView?: boolean;
  onBack: () => void;
  onChanged: () => void;
}

export function ResultDetailView({
  resultId,
  currentUser,
  isPastYearView = false,
  onBack,
  onChanged,
}: ResultDetailViewProps) {
  const [result, setResult] = useState<AcademicResultDetail | null>(null);
  const [aiFallbackEnabled, setAiFallbackEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [nativePdfBusy, setNativePdfBusy] = useState<'open' | 'download' | null>(null);
  const [nativePdfError, setNativePdfError] = useState<string | null>(null);
  const isNative = isNativePlatform();

  // Grade form state
  const [editingGradeId, setEditingGradeId] = useState<string | null>(null);
  const [courseCode, setCourseCode] = useState('');
  const [courseName, setCourseName] = useState('');
  const [creditValue, setCreditValue] = useState('3');
  const [caMark, setCaMark] = useState('');
  const [examMark, setExamMark] = useState('');
  const [mark, setMark] = useState('');
  const [grade, setGrade] = useState('');
  const [gradeSaving, setGradeSaving] = useState(false);
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [confirmManualDuplicate, setConfirmManualDuplicate] = useState(false);

  // Extraction state
  const [selectedExtracted, setSelectedExtracted] = useState<Record<number, boolean>>({});
  const [confirmImportDuplicates, setConfirmImportDuplicates] = useState(false);
  const [confirmImportUnmatchedResits, setConfirmImportUnmatchedResits] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);
  const [importingSelected, setImportingSelected] = useState(false);
  const [autoMatchLoading, setAutoMatchLoading] = useState(false);
  const [autoMatchSummary, setAutoMatchSummary] = useState<ResultAutoMatchSummaryDTO | null>(null);
  const [showAiConsentModal, setShowAiConsentModal] = useState(false);
  const [aiExtracting, setAiExtracting] = useState(false);

  // Summary edit state
  const [editingSummary, setEditingSummary] = useState(false);
  const [sumYear, setSumYear] = useState('');
  const [sumSemester, setSumSemester] = useState('');
  const [sumAttempted, setSumAttempted] = useState('');
  const [sumEarned, setSumEarned] = useState('');
  const [sumPrintedGpa, setSumPrintedGpa] = useState('');
  const [savingSummary, setSavingSummary] = useState(false);

  // Quick header term editor
  const [editingTerm, setEditingTerm] = useState(false);
  const [termYearInput, setTermYearInput] = useState('');
  const [termSemInput, setTermSemInput] = useState('First Semester');
  const [savingTerm, setSavingTerm] = useState(false);

  // Replace PDF modal
  const [showReplaceModal, setShowReplaceModal] = useState(false);
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);

  // Delete result confirmation
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Verify state
  const [verifying, setVerifying] = useState(false);
  const [confirmVerifyDuplicates, setConfirmVerifyDuplicates] = useState(false);
  const [confirmVerifyUnmatchedResits, setConfirmVerifyUnmatchedResits] = useState(false);

  // Delete single grade confirmation
  const [deleteGradeTarget, setDeleteGradeTarget] = useState<ResultGrade | null>(null);
  const [deletingGrade, setDeletingGrade] = useState(false);

  const normalizeCode = (code: string | null | undefined) => (code ?? '').trim().toUpperCase();
  const matchCodeKey = (code: string | null | undefined) =>
    (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  const getExtractedDuplicateMap = (detail: AcademicResultDetail): Map<number, string> => {
    const rows = detail.extractionSummary?.rows ?? [];
    const buckets = new Map<string, { display: string; rowNumbers: number[] }>();
    rows.forEach((row, idx) => {
      const key = matchCodeKey(row.courseCode);
      const display = normalizeCode(row.courseCode);
      if (!key || !display) return;
      const existing = buckets.get(key);
      if (existing) existing.rowNumbers.push(idx + 1);
      else buckets.set(key, { display, rowNumbers: [idx + 1] });
    });
    const warnings = new Map<number, string>();
    for (const { display, rowNumbers } of buckets.values()) {
      if (rowNumbers.length < 2) continue;
      const phrase =
        rowNumbers.length === 2
          ? 'listed twice on your slip'
          : `listed ${rowNumbers.length} times on your slip`;
      rowNumbers.forEach((rowNum) => {
        warnings.set(
          rowNum - 1,
          `${display} is ${phrase} (rows ${rowNumbers.join(', ')}). Confirm below to keep every printed row.`,
        );
      });
    }
    return warnings;
  };

  const getExtractedUpdateMap = (detail: AcademicResultDetail): Map<number, { rowNumber: number; gradeId: string; isPending: boolean }> => {
    const rows = detail.extractionSummary?.rows ?? [];
    const savedQueues = new Map<string, Array<{ rowNumber: number; gradeId: string; isPending: boolean }>>();
    detail.grades.forEach((g, idx) => {
      const key = matchCodeKey(g.courseCode);
      if (!key) return;
      const isPending = g.examMark === null && g.mark === null && g.grade.trim() === '';
      const queue = savedQueues.get(key) ?? [];
      queue.push({ rowNumber: idx + 1, gradeId: g.id, isPending });
      savedQueues.set(key, queue);
    });
    const updates = new Map<number, { rowNumber: number; gradeId: string; isPending: boolean }>();
    rows.forEach((row, idx) => {
      const key = matchCodeKey(row.courseCode);
      if (!key) return;
      const queue = savedQueues.get(key);
      const match = queue && queue.length > 0 ? queue.shift() : undefined;
      if (match) updates.set(idx, match);
    });
    return updates;
  };

  const syncSelectedExtracted = (detail: AcademicResultDetail) => {
    const rows = detail.extractionSummary?.rows ?? [];
    const next: Record<number, boolean> = {};
    rows.forEach((row, idx) => {
      // Keep every complete printed row selected, including repeated course codes.
      if (row.courseCode && row.courseName && row.creditValue !== null && row.grade) {
        next[idx] = true;
      }
    });
    setSelectedExtracted(next);
    setConfirmImportDuplicates(false);
  };

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ result: AcademicResultDetail; aiFallbackEnabled?: boolean }>(
        `/api/results/${resultId}`,
      );
      setResult(res.result);
      if (typeof res.aiFallbackEnabled === 'boolean') {
        setAiFallbackEnabled(res.aiFallbackEnabled);
      }
      syncSelectedExtracted(res.result);
      setSelectedDocId((prev) => {
        if (prev && res.result.documents.some((d) => d.id === prev)) return prev;
        return res.result.currentDocument?.id ?? res.result.documents[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load result.');
    } finally {
      setLoading(false);
    }
  }, [resultId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const canMutate =
    result !== null &&
    currentUser.role === 'student' &&
    currentUser.id === result.studentId &&
    result.deletedAt === null &&
    !isPastYearView;

  const isLetterScale = result?.gradingScaleType === 'letter';
  const letterOptions = result?.gradingScaleLetterGrades ?? [];
  const maxScore = result?.gradingScaleMaxScore ?? null;

  const resetGradeForm = () => {
    setEditingGradeId(null);
    setCourseCode('');
    setCourseName('');
    setCreditValue('3');
    setCaMark('');
    setExamMark('');
    setMark('');
    setGrade(isLetterScale && letterOptions.length > 0 ? letterOptions[0] : '');
    setGradeError(null);
    setConfirmManualDuplicate(false);
  };

  useEffect(() => {
    if (!editingGradeId && isLetterScale && letterOptions.length > 0 && !grade) {
      setGrade(letterOptions[0]);
    }
  }, [editingGradeId, isLetterScale, letterOptions, grade]);

  const startEditGrade = (entry: ResultGrade) => {
    setEditingGradeId(entry.id);
    setCourseCode(entry.courseCode);
    setCourseName(entry.courseName);
    setCreditValue(String(entry.creditValue));
    setCaMark(entry.caMark !== null ? String(entry.caMark) : '');
    setExamMark(entry.examMark !== null ? String(entry.examMark) : '');
    setMark(entry.mark !== null ? String(entry.mark) : '');
    setGrade(entry.grade);
    setGradeError(null);
    setConfirmManualDuplicate(false);
    setFeedback(null);
  };

  const prefillFromExtracted = (row: ExtractedCourseRow) => {
    const key = matchCodeKey(row.courseCode);
    const extractedCount = key
      ? (result?.extractionSummary?.rows ?? []).filter((r) => matchCodeKey(r.courseCode) === key).length
      : 0;
    const isRepeatedOnSlip = extractedCount >= 2;
    const existingMatch =
      key && !isRepeatedOnSlip
        ? result?.grades.find((g) => matchCodeKey(g.courseCode) === key)
        : undefined;
    setEditingGradeId(existingMatch?.id ?? null);
    setCourseCode(existingMatch?.courseCode ?? row.courseCode ?? '');
    setCourseName(row.courseName ?? existingMatch?.courseName ?? '');
    setCreditValue(
      row.creditValue !== null
        ? String(row.creditValue)
        : existingMatch
          ? String(existingMatch.creditValue)
          : '',
    );
    setCaMark(
      row.caMark !== null
        ? String(row.caMark)
        : existingMatch?.caMark !== null && existingMatch?.caMark !== undefined
          ? String(existingMatch.caMark)
          : '',
    );
    setExamMark(row.examMark !== null ? String(row.examMark) : '');
    setMark(row.finalMark !== null ? String(row.finalMark) : '');
    setGrade(row.grade ?? (isLetterScale && letterOptions.length > 0 ? letterOptions[0] : ''));
    setGradeError(null);
    setConfirmManualDuplicate(false);
    setFeedback(
      isRepeatedOnSlip
        ? `${normalizeCode(row.courseCode)} is listed twice on your slip — loaded as a separate row so it will not overwrite another printed row.`
        : existingMatch
          ? `Loaded ${existingMatch.courseCode} to update existing row with PDF marks. Review carefully before saving.`
          : 'Loaded extracted row into the form. Review carefully before saving — extracted grades are never auto-verified.',
    );
    const formEl = document.getElementById('gr-code');
    formEl?.focus();
  };

  const handleSaveGrade = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!result) return;
    setGradeError(null);
    setFeedback(null);
    setGradeSaving(true);
    try {
      const candidateKey = matchCodeKey(courseCode);
      const hasConflict = Boolean(
        candidateKey &&
          result.grades.some((g) => g.id !== editingGradeId && matchCodeKey(g.courseCode) === candidateKey),
      );
      if (hasConflict && !confirmManualDuplicate) {
        setGradeError(
          `${normalizeCode(courseCode)} is already entered on this slip. Check the confirmation box below to keep both printed rows.`,
        );
        setGradeSaving(false);
        return;
      }
      const payload = {
        courseCode,
        courseName,
        creditValue: Number(creditValue),
        caMark: caMark.trim() === '' ? null : Number(caMark),
        examMark: examMark.trim() === '' ? null : Number(examMark),
        mark: mark.trim() === '' ? null : Number(mark),
        grade,
        confirmDuplicate: hasConflict ? confirmManualDuplicate : undefined,
      };
      const wasVerified = result.status === 'verified';
      const res = editingGradeId
        ? await apiRequest<{ result: AcademicResultDetail }>(
            `/api/results/${result.id}/grades/${editingGradeId}`,
            { method: 'PUT', body: JSON.stringify(payload) },
          )
        : await apiRequest<{ result: AcademicResultDetail }>(
            `/api/results/${result.id}/grades`,
            { method: 'POST', body: JSON.stringify(payload) },
          );
      setResult(res.result);
      setConfirmVerifyDuplicates(false);
      resetGradeForm();
      setFeedback(
        wasVerified
          ? 'Grade saved. Because this result was edited, it returned to Unverified until you verify it again.'
          : editingGradeId
            ? 'Grade updated.'
            : 'Grade added.',
      );
      onChanged();
    } catch (err) {
      setGradeError(err instanceof ApiError ? err.message : 'Could not save grade.');
    } finally {
      setGradeSaving(false);
    }
  };

  const handleConfirmDeleteGrade = async () => {
    if (!result || !deleteGradeTarget) return;
    setDeletingGrade(true);
    setGradeError(null);
    setFeedback(null);
    try {
      const wasVerified = result.status === 'verified';
      const res = await apiRequest<{ result: AcademicResultDetail }>(
        `/api/results/${result.id}/grades/${deleteGradeTarget.id}`,
        { method: 'DELETE' },
      );
      setResult(res.result);
      if (editingGradeId === deleteGradeTarget.id) resetGradeForm();
      setDeleteGradeTarget(null);
      setFeedback(
        wasVerified
          ? 'Grade removed. This result returned to Unverified until re-verified.'
          : 'Grade removed.',
      );
      onChanged();
    } catch (err) {
      setGradeError(err instanceof ApiError ? err.message : 'Could not delete grade.');
      setDeleteGradeTarget(null);
    } finally {
      setDeletingGrade(false);
    }
  };

  const handleVerify = async () => {
    if (!result) return;
    setVerifying(true);
    setError(null);
    setFeedback(null);
    try {
      const hasDup = (result.duplicateGroups?.length ?? 0) > 0;
      const hasUnmatchedResit =
        result.resultKind === 'resit' && (result.unmatchedResitCodes?.length ?? 0) > 0;
      const res = await apiRequest<{
        result: AcademicResultDetail;
        resitImpact?: ResitVerifyImpact;
        autoAddedCarryOvers?: Array<{
          courseCode: string;
          courseName: string;
          targetAcademicYear: string;
          targetSemester: string;
        }>;
      }>(
        `/api/results/${result.id}/verify`,
        {
          method: 'POST',
          body: JSON.stringify({
            confirmDuplicates: hasDup ? confirmVerifyDuplicates : undefined,
            confirmUnmatchedResits: hasUnmatchedResit ? confirmVerifyUnmatchedResits : undefined,
          }),
        },
      );
      setResult(res.result);
      setConfirmVerifyDuplicates(false);
      setConfirmVerifyUnmatchedResits(false);
      const carryNote =
        res.autoAddedCarryOvers && res.autoAddedCarryOvers.length > 0
          ? ` Auto-added as Carry-over for next year: ${res.autoAddedCarryOvers
              .map((c) => `${c.courseCode} (${c.targetAcademicYear} · ${c.targetSemester})`)
              .join(', ')}.`
          : '';
      if (res.resitImpact) {
        const imp = res.resitImpact;
        const policyLabel =
          imp.retakePolicy === 'latest_attempt' ? 'latest attempt policy' : 'all attempts policy';
        const beforeText = imp.gpaBefore !== null ? imp.gpaBefore.toFixed(2) : '—';
        const afterText = imp.gpaAfter !== null ? imp.gpaAfter.toFixed(2) : '—';
        const deltaText =
          imp.gpaDelta !== null
            ? ` (${imp.gpaDelta >= 0 ? `+${imp.gpaDelta.toFixed(2)}` : imp.gpaDelta.toFixed(2)})`
            : '';
        const clearedText =
          imp.clearedCourses.length > 0 ? ` Cleared: ${imp.clearedCourses.join(', ')}.` : '';
        const openText =
          imp.stillOpenCourses.length > 0 ? ` Still open: ${imp.stillOpenCourses.join(', ')}.` : '';
        setFeedback(
          `Resit verified. Cumulative GPA: ${beforeText} → ${afterText}${deltaText} (${policyLabel}).${clearedText}${openText}${carryNote}`,
        );
      } else {
        setFeedback(`Grades verified and marked official.${carryNote}`);
      }
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not verify grades.');
    } finally {
      setVerifying(false);
    }
  };

  const handleReplacePdf = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!result || !replaceFile) {
      setReplaceError('Choose a PDF file to upload.');
      return;
    }
    setReplacing(true);
    setReplaceError(null);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append('pdf', replaceFile);
      const wasVerified = result.status === 'verified';
      const res = await apiRequest<{ result: AcademicResultDetail }>(
        `/api/results/${result.id}/replace-pdf`,
        { method: 'POST', body: formData },
      );
      setResult(res.result);
      syncSelectedExtracted(res.result);
      setSelectedDocId(res.result.currentDocument?.id ?? null);
      setShowReplaceModal(false);
      setReplaceFile(null);
      setFeedback(
        wasVerified
          ? 'PDF replaced and re-read locally (previous version kept archived). This result returned to Unverified until re-verified.'
          : 'PDF replaced and re-read locally. The previous version remains archived.',
      );
      onChanged();
    } catch (err) {
      setReplaceError(err instanceof ApiError ? err.message : 'Could not replace PDF.');
    } finally {
      setReplacing(false);
    }
  };

  const handleReExtractLocal = async () => {
    if (!result) return;
    setReExtracting(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ result: AcademicResultDetail }>(
        `/api/results/${result.id}/re-extract`,
        { method: 'POST' },
      );
      setResult(res.result);
      syncSelectedExtracted(res.result);
      setFeedback(
        res.result.extractionSummary?.message ??
          'Finished local PDF reading.',
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not re-read PDF locally.');
    } finally {
      setReExtracting(false);
    }
  };

  const handleAiExtract = async () => {
    if (!result) return;
    setAiExtracting(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        result: AcademicResultDetail;
        aiExtraction?: { providerName: string | null; model: string | null; usedFallback: boolean; usedLocalBackup: boolean; redactionCount: number };
      }>(
        `/api/results/${result.id}/ai-extract`,
        {
          method: 'POST',
          body: JSON.stringify({ confirmed: true }),
        },
      );
      setShowAiConsentModal(false);
      setResult(res.result);
      syncSelectedExtracted(res.result);
      const meta = res.aiExtraction;
      const sourceText = meta?.usedLocalBackup
        ? 'AI unavailable — read with local PDF parser backup.'
        : meta?.providerName
          ? `Read by ${meta.providerName}${meta.model ? ` (${meta.model})` : ''}${meta.usedFallback ? ' (backup provider)' : ''}.${meta.redactionCount > 0 ? ` ${meta.redactionCount} personal detail(s) removed before sending.` : ''}`
          : 'AI extraction complete.';
      setFeedback(`${sourceText} Review all rows and flags before saving or verifying — nothing was auto-verified.`);
      onChanged();
    } catch (err) {
      setShowAiConsentModal(false);
      setError(err instanceof ApiError ? err.message : 'AI extraction failed.');
    } finally {
      setAiExtracting(false);
    }
  };

  const handleImportSelectedRows = async () => {
    if (!result) return;
    const rows = result.extractionSummary?.rows ?? [];
    const selectedEntries = rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ idx }) => selectedExtracted[idx]);
    if (selectedEntries.length === 0) {
      setError('Select at least one extracted row to import.');
      return;
    }

    setImportingSelected(true);
    setError(null);
    setFeedback(null);

    const payloadRows: Array<{
      courseCode: string;
      courseName: string;
      creditValue: number;
      caMark: number | null;
      examMark: number | null;
      mark: number | null;
      grade: string;
    }> = [];
    const skipped: string[] = [];

    for (const { row, idx } of selectedEntries) {
      if (!row.courseCode || !row.courseName || row.creditValue === null || !row.grade) {
        skipped.push(`Row ${idx + 1} (${row.courseCode ?? 'Row'}): missing required fields (load into form to complete)`);
        continue;
      }
      payloadRows.push({
        courseCode: row.courseCode,
        courseName: row.courseName,
        creditValue: row.creditValue,
        caMark: row.caMark,
        examMark: row.examMark,
        mark: row.finalMark,
        grade: row.grade,
      });
    }

    if (payloadRows.length === 0) {
      setError(`Could not import: ${skipped.join(' · ')}`);
      setImportingSelected(false);
      return;
    }

    const seenKeys = new Set<string>();
    const hasSelectedDuplicates = payloadRows.some((r) => {
      const key = matchCodeKey(r.courseCode);
      if (!key) return false;
      if (seenKeys.has(key)) return true;
      seenKeys.add(key);
      return false;
    });
    if (hasSelectedDuplicates && !confirmImportDuplicates) {
      setError(
        'One or more course codes are listed twice on your slip. Check the confirmation box below to import and keep every printed row.',
      );
      setImportingSelected(false);
      return;
    }

    const hasSelectedUnmatchedResits =
      result.resultKind === 'resit' &&
      selectedEntries.some(({ idx }) => {
        const m = result.extractedResitMatches?.[idx];
        return m && !m.matched;
      });
    if (hasSelectedUnmatchedResits && !confirmImportUnmatchedResits) {
      setError(
        'One or more resit rows do not match an earlier failed attempt. Check the confirmation box below or uncheck those rows before importing.',
      );
      setImportingSelected(false);
      return;
    }

    try {
      const res = await apiRequest<{
        result: AcademicResultDetail;
        updatedCount: number;
        insertedCount: number;
      }>(`/api/results/${result.id}/grades/import`, {
        method: 'POST',
        body: JSON.stringify({
          rows: payloadRows,
          confirmDuplicates: hasSelectedDuplicates ? confirmImportDuplicates : undefined,
          confirmUnmatchedResits: hasSelectedUnmatchedResits
            ? confirmImportUnmatchedResits
            : undefined,
        }),
      });
      setResult(res.result);
      syncSelectedExtracted(res.result);
      setConfirmVerifyDuplicates(false);
      setConfirmImportUnmatchedResits(false);
      setConfirmVerifyUnmatchedResits(false);
      onChanged();

      const parts: string[] = [];
      if (res.updatedCount > 0) {
        parts.push(`updated ${res.updatedCount} existing course${res.updatedCount === 1 ? '' : 's'}`);
      }
      if (res.insertedCount > 0) {
        parts.push(`added ${res.insertedCount} new course${res.insertedCount === 1 ? '' : 's'}`);
      }
      setFeedback(
        `${parts.length > 0 ? parts.join(' and ').replace(/^./, (c) => c.toUpperCase()) : 'Imported rows'} as Unverified. Review any flags before clicking Verify grades.${
          skipped.length > 0 ? ` Skipped ${skipped.length}.` : ''
        }`,
      );
      if (skipped.length > 0) {
        setError(`Skipped: ${skipped.join(' · ')}`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not import extracted rows.');
    } finally {
      setImportingSelected(false);
    }
  };

  const openSummaryEditor = () => {
    if (!result) return;
    setSumYear(result.academicYear);
    setSumSemester(result.semester);
    setSumAttempted(result.attemptedCredits !== null ? String(result.attemptedCredits) : '');
    setSumEarned(result.creditsEarned !== null ? String(result.creditsEarned) : '');
    setSumPrintedGpa(result.printedGpaText ?? '');
    setEditingSummary(true);
    setError(null);
    setFeedback(null);
  };

  const handleSaveSummary = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!result) return;
    setSavingSummary(true);
    setError(null);
    setFeedback(null);
    try {
      const wasVerified = result.status === 'verified';
      const res = await apiRequest<{ result: AcademicResultDetail }>(
        `/api/results/${result.id}/summary`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            academicYear: sumYear.trim() || undefined,
            semester: sumSemester.trim() || undefined,
            attemptedCredits: sumAttempted.trim() === '' ? null : Number(sumAttempted),
            creditsEarned: sumEarned.trim() === '' ? null : Number(sumEarned),
            printedGpaText: sumPrintedGpa.trim() === '' ? null : sumPrintedGpa.trim(),
          }),
        },
      );
      setResult(res.result);
      setEditingSummary(false);
      setFeedback(
        wasVerified
          ? 'Summary updated. This result returned to Unverified until re-verified.'
          : 'Summary metrics updated.',
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update summary.');
    } finally {
      setSavingSummary(false);
    }
  };

  const handleApplyExtractedMetadata = async () => {
    if (!result?.extractionSummary) return;
    const extYear = result.extractionSummary.academicYear;
    const extSem = result.extractionSummary.semester;
    if (!extYear && !extSem) return;
    setSavingSummary(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ result: AcademicResultDetail }>(
        `/api/results/${result.id}/summary`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...(extYear ? { academicYear: extYear } : {}),
            ...(extSem ? { semester: extSem } : {}),
          }),
        },
      );
      setResult(res.result);
      setFeedback('Applied extracted academic year/semester from PDF.');
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not apply extracted metadata.');
    } finally {
      setSavingSummary(false);
    }
  };

  const handleSaveHeaderTerm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!result) return;
    setSavingTerm(true);
    setError(null);
    setFeedback(null);
    try {
      const wasVerified = result.status === 'verified';
      const res = await apiRequest<{ result: AcademicResultDetail }>(
        `/api/results/${result.id}/summary`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            academicYear: termYearInput.trim(),
            semester: termSemInput,
          }),
        },
      );
      setResult(res.result);
      setEditingTerm(false);
      setFeedback(
        wasVerified
          ? 'Result term updated. Because metadata changed, verify grades again when ready.'
          : 'Result academic year and semester updated.',
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update result term.');
    } finally {
      setSavingTerm(false);
    }
  };

  const handleDeleteResult = async () => {
    if (!result) return;
    setDeleting(true);
    setError(null);
    try {
      await apiRequest(`/api/results/${result.id}`, { method: 'DELETE' });
      setShowDeleteConfirm(false);
      onChanged();
      onBack();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete result.');
      setShowDeleteConfirm(false);
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-10 w-32 animate-pulse rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
        <div className="h-28 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="h-96 animate-pulse rounded-2xl bg-slate-200/70 lg:col-span-6 dark:bg-slate-800/70" />
          <div className="h-96 animate-pulse rounded-2xl bg-slate-200/70 lg:col-span-6 dark:bg-slate-800/70" />
        </div>
      </div>
    );
  }

  if (error && !result) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Results
        </button>
        <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </div>
      </div>
    );
  }

  if (!result) return null;

  const activeDoc =
    result.documents.find((d) => d.id === selectedDocId) ?? result.documents[0] ?? null;
  const pdfInlineUrl = activeDoc
    ? `/api/results/${result.id}/documents/${activeDoc.id}/pdf`
    : null;
  const pdfDownloadUrl = activeDoc
    ? `/api/results/${result.id}/documents/${activeDoc.id}/pdf?download=1`
    : null;

  const handleNativePdfAction = async (mode: 'open' | 'download') => {
    const targetUrl = mode === 'open' ? pdfInlineUrl : pdfDownloadUrl;
    if (!targetUrl || !activeDoc) return;
    setNativePdfBusy(mode);
    setNativePdfError(null);
    try {
      const { blob, filename: serverFilename } = await apiFetchBlob(targetUrl, { method: 'GET' });
      const filename = serverFilename || activeDoc.originalFilename || 'result.pdf';
      const saved = await downloadBlob(blob, filename, 'application/pdf', {
        openAfterSave: mode === 'open',
        saveToDocuments: mode === 'download',
        preferShare: mode === 'download',
        title: filename,
      });
      if (mode === 'download' && saved.locationLabel) {
        setFeedback(`Saved ${filename} to ${saved.locationLabel}.`);
      }
    } catch (err) {
      setNativePdfError(err instanceof Error ? err.message : 'Unable to load the PDF document.');
    } finally {
      setNativePdfBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Results
        </button>

        {canMutate && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setReplaceError(null);
                setReplaceFile(null);
                setShowReplaceModal(true);
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Replace PDF
            </button>
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 text-xs font-medium text-red-700 whitespace-nowrap transition-colors hover:bg-red-50 dark:border-red-900/60 dark:bg-slate-900 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete
            </button>
          </div>
        )}
      </div>

      {/* Result Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              <span>{result.institution}</span>
              {result.resultKind === 'resit' && (
                <span className="rounded-md bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                  Resit slip
                </span>
              )}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600 dark:text-slate-400">
              <span>{result.academicYear}</span>
              <span aria-hidden="true">·</span>
              <span>{result.semester}</span>
              <span aria-hidden="true">·</span>
              <span>{result.studentDisplayName} (@{result.studentUsername})</span>
              {canMutate && !editingTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setTermYearInput(result.academicYear);
                    setTermSemInput(result.semester);
                    setEditingTerm(true);
                  }}
                  className="ml-1 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Pencil className="h-3 w-3" aria-hidden="true" />
                  Change term
                </button>
              )}
            </p>
            {canMutate && editingTerm && (
              <form
                onSubmit={(e) => void handleSaveHeaderTerm(e)}
                className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-700 dark:bg-slate-950/60"
              >
                <div>
                  <label htmlFor="hdr-year" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Academic year
                  </label>
                  <input
                    id="hdr-year"
                    type="text"
                    required
                    value={termYearInput}
                    onChange={(e) => setTermYearInput(e.target.value)}
                    placeholder="2025/2026"
                    className="mt-1 min-h-[38px] w-32 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="hdr-sem" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Semester
                  </label>
                  <select
                    id="hdr-sem"
                    value={termSemInput}
                    onChange={(e) => setTermSemInput(e.target.value)}
                    className="mt-1 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="First Semester">First Semester</option>
                    <option value="Second Semester">Second Semester</option>
                    {termSemInput !== 'First Semester' && termSemInput !== 'Second Semester' && (
                      <option value={termSemInput}>{termSemInput}</option>
                    )}
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={savingTerm}
                  className="min-h-[38px] rounded-lg bg-[#0F2942] px-3 text-xs font-semibold text-white hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                >
                  {savingTerm ? 'Saving...' : 'Save term'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTerm(false)}
                  className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
              </form>
            )}
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Grading scale:{' '}
              {result.gradingScaleName
                ? result.gradingScaleName
                : 'None assigned yet by admin'}
              {result.deletedAt && ' · Deleted record (archived PDFs retained)'}
            </p>
          </div>

          <div className="flex flex-col items-start gap-2 sm:items-end shrink-0">
            <div
              className={`inline-flex items-center gap-1.5 text-sm font-semibold ${
                result.status === 'verified'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : result.awaitingResults
                    ? 'text-slate-600 dark:text-slate-300'
                    : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {result.status === 'verified' ? (
                <>
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Verified</span>
                </>
              ) : result.awaitingResults ? (
                <>
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  <span>Awaiting results</span>
                </>
              ) : (
                <>
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  <span>Unverified</span>
                </>
              )}
            </div>
            {result.status === 'verified' && result.verifiedAt && (
              <p className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {formatTimestamp(result.verifiedAt)}
              </p>
            )}
            {canMutate && result.status !== 'verified' && (() => {
              const hasDuplicateGrades = (result.duplicateGroups?.length ?? 0) > 0;
              const hasUnmatchedResits =
                result.resultKind === 'resit' && (result.unmatchedResitCodes?.length ?? 0) > 0;
              return (
                <div className="flex flex-col items-start gap-1.5 sm:items-end">
                  {hasDuplicateGrades && (
                    <label className="flex max-w-xs cursor-pointer items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100">
                      <input
                        type="checkbox"
                        checked={confirmVerifyDuplicates}
                        onChange={(e) => setConfirmVerifyDuplicates(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-700"
                      />
                      <span>
                        Confirm repeated course code(s) match my official slip and both rows should count.
                      </span>
                    </label>
                  )}
                  {hasUnmatchedResits && (
                    <label className="flex max-w-xs cursor-pointer items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100">
                      <input
                        type="checkbox"
                        checked={confirmVerifyUnmatchedResits}
                        onChange={(e) => setConfirmVerifyUnmatchedResits(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-700"
                      />
                      <span>
                        No earlier failed attempt found for {result.unmatchedResitCodes.join(', ')}. Confirm to keep on this resit slip.
                      </span>
                    </label>
                  )}
                  <button
                    type="button"
                    disabled={
                      verifying ||
                      result.grades.length === 0 ||
                      result.awaitingResults ||
                      (hasDuplicateGrades && !confirmVerifyDuplicates) ||
                      (hasUnmatchedResits && !confirmVerifyUnmatchedResits)
                    }
                    onClick={() => void handleVerify()}
                    title={
                      result.grades.length === 0
                        ? 'Add at least one course grade before verifying'
                        : result.awaitingResults
                          ? 'Enter at least one exam mark, final mark, or grade (or upload a result PDF) before verifying'
                          : hasDuplicateGrades && !confirmVerifyDuplicates
                            ? 'Confirm repeated course rows before verifying'
                            : hasUnmatchedResits && !confirmVerifyUnmatchedResits
                              ? 'Confirm unmatched resit course(s) before verifying'
                              : undefined
                    }
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    {verifying ? 'Verifying...' : 'Verify grades'}
                  </button>
                  {!hasDuplicateGrades && result.awaitingResults && (
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Awaiting results — add marks, a grade, or a PDF before verifying.
                    </span>
                  )}
                </div>
              );
            })()}
            {result.grades.length > 0 && (
              <button
                type="button"
                disabled={autoMatchLoading}
                onClick={async () => {
                  setAutoMatchLoading(true);
                  try {
                    const res = await apiRequest<{ match: ResultAutoMatchSummaryDTO }>(
                      `/api/academics/students/${result.studentId}/match-result`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          academicYear: result.academicYear,
                          semester:
                            result.semester === 'First Semester' || result.semester === 'Second Semester'
                              ? result.semester
                              : undefined,
                          rows: result.grades.map((g) => ({
                            courseCode: g.courseCode,
                            courseName: g.courseName,
                            creditValue: g.creditValue,
                            caMark: g.caMark,
                            examMark: g.examMark,
                            mark: g.mark,
                            grade: g.grade,
                          })),
                        }),
                      },
                    );
                    setAutoMatchSummary(res.match);
                  } catch (err) {
                    setError(
                      err instanceof ApiError
                        ? err.message
                        : 'Could not compare grades with enrolled courses.',
                    );
                  } finally {
                    setAutoMatchLoading(false);
                  }
                }}
                className="inline-flex min-h-[38px] items-center justify-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {autoMatchLoading ? 'Checking...' : 'Check vs enrolled courses'}
              </button>
            )}
          </div>
        </div>
      </section>

      {autoMatchSummary && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              Enrolled course check: {autoMatchSummary.matchedCount} matched ·{' '}
              {autoMatchSummary.mismatchCount} mismatch · {autoMatchSummary.unregisteredCount}{' '}
              unregistered
            </p>
            <button
              type="button"
              onClick={() => setAutoMatchSummary(null)}
              className="text-slate-500 underline underline-offset-2 hover:text-slate-800 dark:text-slate-400"
            >
              Close
            </button>
          </div>
          <ul className="mt-2 space-y-1.5">
            {autoMatchSummary.rows.map((row, idx) => (
              <li
                key={`${row.inputCourseCode}-${idx}`}
                className="flex flex-wrap items-baseline justify-between gap-2 border-t border-slate-100 pt-1.5 dark:border-slate-800"
              >
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                  {row.normalizedCode}
                </span>
                <span
                  className={
                    row.matchStatus === 'matched'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : row.matchStatus === 'unregistered'
                        ? 'text-slate-500 dark:text-slate-400'
                        : 'text-amber-700 dark:text-amber-400'
                  }
                >
                  {row.notes.join(' ')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200"
        >
          {feedback}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {result.missingRowsWarning?.detected && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          <div>
            <p className="font-semibold">Possible missing row detected on this result</p>
            <p className="mt-0.5 text-xs text-amber-900 dark:text-amber-200">
              {result.missingRowsWarning.reason}{' '}
              {canMutate
                ? 'Re-read your PDF below and re-import every printed row (including repeated course codes) so GPA and credits match your official slip.'
                : 'The student may need to re-import this slip so GPA and credits match.'}
            </p>
          </div>
        </div>
      )}

      {/* Printed Summary & GPA Check Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Printed Summary & GPA Check
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Values stored as shown on the transcript; recomputed using the assigned grading scale when grade points are configured.
            </p>
          </div>
          {canMutate && !editingSummary && (
            <button
              type="button"
              onClick={openSummaryEditor}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit summary
            </button>
          )}
        </div>

        {result.gpaMismatchFlag && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{result.gpaMismatchFlag.message}</span>
          </div>
        )}

        {editingSummary ? (
          <form onSubmit={(e) => void handleSaveSummary(e)} className="mt-4 space-y-3">
            {result.status === 'verified' && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                Saving changes returns this result to Unverified until re-verified.
              </p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label htmlFor="sum-year" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Academic year
                </label>
                <input
                  id="sum-year"
                  type="text"
                  value={sumYear}
                  onChange={(e) => setSumYear(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="sum-sem" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Semester
                </label>
                <select
                  id="sum-sem"
                  value={sumSemester}
                  onChange={(e) => setSumSemester(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="First Semester">First Semester</option>
                  <option value="Second Semester">Second Semester</option>
                  {sumSemester &&
                    sumSemester !== 'First Semester' &&
                    sumSemester !== 'Second Semester' && (
                      <option value={sumSemester}>{sumSemester}</option>
                    )}
                </select>
              </div>
              <div>
                <label htmlFor="sum-att" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Attempted credits
                </label>
                <input
                  id="sum-att"
                  type="number"
                  step="0.5"
                  min="0"
                  value={sumAttempted}
                  onChange={(e) => setSumAttempted(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="sum-earn" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Credits earned
                </label>
                <input
                  id="sum-earn"
                  type="number"
                  step="0.5"
                  min="0"
                  value={sumEarned}
                  onChange={(e) => setSumEarned(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="sum-gpa" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Printed GPA
                </label>
                <input
                  id="sum-gpa"
                  type="text"
                  inputMode="decimal"
                  value={sumPrintedGpa}
                  onChange={(e) => setSumPrintedGpa(e.target.value)}
                  placeholder="e.g. 3.40"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={savingSummary}
                className="min-h-[44px] rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
              >
                {savingSummary ? 'Saving...' : 'Save summary'}
              </button>
              <button
                type="button"
                onClick={() => setEditingSummary(false)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Attempted Credits</dt>
              <dd className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {result.attemptedCredits !== null ? result.attemptedCredits : '—'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Credits Earned</dt>
              <dd className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {result.creditsEarned !== null ? result.creditsEarned : '—'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Printed GPA</dt>
              <dd className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {result.printedGpaText ?? '—'}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
              <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Recomputed GPA</dt>
              <dd
                className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${
                  result.gpaMismatchFlag
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {result.recomputedGpa !== null ? result.recomputedGpa.toFixed(2) : '—'}
              </dd>
            </div>
          </dl>
        )}
      </section>

      {/* Auto-Read PDF Extraction Panel (hidden from parents) */}
      {currentUser.role !== 'parent' && (canMutate || result.extractionSummary) && (
        <section
          aria-labelledby="extraction-heading"
          className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FileSearch className="h-4 w-4 shrink-0 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                <h2 id="extraction-heading" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Auto-Read PDF Extraction
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Source:{' '}
                {result.extractionSource === 'gemini_ai'
                  ? `${result.extractionSummary?.aiProviderName ?? 'AI provider'}${result.extractionSummary?.aiModel ? ` (${result.extractionSummary.aiModel})` : ''}${result.extractionSummary?.usedFallback ? ' · backup' : ''}`
                  : 'Local PDF parser backup (no cloud)'}
                {result.extractionSummary?.redactionCount && result.extractionSummary.redactionCount > 0
                  ? ` · ${result.extractionSummary.redactionCount} personal detail(s) redacted`
                  : ''}
                {' · '}Pre-fill only, never auto-verified.
              </p>
            </div>

            {canMutate && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={reExtracting}
                  onClick={() => void handleReExtractLocal()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${reExtracting ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {reExtracting ? 'Reading...' : 'Re-read locally'}
                </button>
                {aiFallbackEnabled && (
                  <button
                    type="button"
                    onClick={() => setShowAiConsentModal(true)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-900/60 dark:bg-indigo-950/50 dark:text-indigo-200 dark:hover:bg-indigo-900/60"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {result.extractionStatus === 'scanned' ? 'Send scanned PDF to AI' : 'Re-read with AI'}
                  </button>
                )}
              </div>
            )}
          </div>

          {result.extractionStatus === 'scanned' && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {result.extractionSummary?.message ||
                  "Can't read this PDF (looks scanned or image-only) — enter manually."}
              </span>
            </div>
          )}

          {result.extractionStatus === 'failed' && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
            >
              {result.extractionSummary?.message ||
                "Can't read this PDF automatically — enter manually."}
            </div>
          )}

          {result.extractionSummary &&
            canMutate &&
            ((result.extractionSummary.academicYear &&
              result.extractionSummary.academicYear !== result.academicYear) ||
              (result.extractionSummary.semester &&
                result.extractionSummary.semester !== result.semester)) && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
                <span>
                  PDF mentions:{' '}
                  <strong>
                    {[result.extractionSummary.academicYear, result.extractionSummary.semester]
                      .filter(Boolean)
                      .join(' · ')}
                  </strong>
                </span>
                <button
                  type="button"
                  disabled={savingSummary}
                  onClick={() => void handleApplyExtractedMetadata()}
                  className="min-h-[36px] rounded-lg border border-sky-300 bg-white px-3 text-xs font-semibold text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-slate-900 dark:text-sky-200"
                >
                  Apply extracted year/semester
                </button>
              </div>
            )}

          {result.extractionSummary && result.extractionSummary.flags.length > 0 && (
            <div className="mt-3 space-y-1.5">
              {result.extractionSummary.flags.map((flag, i) => (
                <div
                  key={`${flag.code}-${i}`}
                  className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                    flag.severity === 'error'
                      ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200'
                      : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{flag.message}</span>
                </div>
              ))}
            </div>
          )}

          {result.extractionSummary && result.extractionSummary.rows.length > 0 ? (
            <div className="mt-4 space-y-3">
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                      {canMutate && <th className="w-10 px-3 py-2.5">Pick</th>}
                      <th className="px-3 py-2.5">Code</th>
                      <th className="px-3 py-2.5">Course Title</th>
                      <th className="px-3 py-2.5 text-right">CV</th>
                      <th className="px-3 py-2.5 text-right">CA</th>
                      <th className="px-3 py-2.5 text-right">Exam</th>
                      <th className="px-3 py-2.5 text-right">Final</th>
                      <th className="px-3 py-2.5">Grade</th>
                      {canMutate && <th className="px-3 py-2.5 text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(() => {
                      const extractedDupMap = getExtractedDuplicateMap(result);
                      const extractedUpdateMap = getExtractedUpdateMap(result);
                      return result.extractionSummary.rows.map((row, idx) => {
                        const dupMsg = extractedDupMap.get(idx);
                        const updateInfo = extractedUpdateMap.get(idx);
                        return (
                          <tr
                            key={`${row.courseCode ?? 'row'}-${idx}`}
                            className={`align-top ${dupMsg ? 'bg-amber-50/50 dark:bg-amber-950/20' : updateInfo ? 'bg-sky-50/40 dark:bg-sky-950/20' : ''}`}
                          >
                            {canMutate && (
                              <td className="px-3 py-2.5">
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${row.courseCode ?? `row ${idx + 1}`}`}
                                  checked={Boolean(selectedExtracted[idx])}
                                  onChange={(e) =>
                                    setSelectedExtracted((prev) => ({
                                      ...prev,
                                      [idx]: e.target.checked,
                                    }))
                                  }
                                  className="h-4 w-4 rounded border-slate-300"
                                />
                              </td>
                            )}
                            <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                              <span className="mr-1 text-[10px] font-normal text-slate-400">#{idx + 1}</span>
                              {row.courseCode ?? '—'}
                            </td>
                            <td className="px-3 py-2.5 text-slate-700 dark:text-slate-300">
                              <div>{row.courseName ?? '—'}</div>
                              {result.resultKind === 'resit' && (() => {
                                const match = result.extractedResitMatches?.[idx];
                                if (!match) return null;
                                return match.matched && match.previousAttempt ? (
                                  <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                    Matches {match.previousAttempt.academicYear} · {match.previousAttempt.semester} ({match.previousAttempt.grade})
                                  </p>
                                ) : (
                                  <p className="mt-1 flex items-start gap-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span>{match.reason}</span>
                                  </p>
                                );
                              })()}
                              {dupMsg && (
                                <p className="mt-1 flex items-start gap-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>{dupMsg}</span>
                                </p>
                              )}
                              {updateInfo ? (
                                <p className="mt-1 text-[11px] font-medium text-sky-700 dark:text-sky-400">
                                  Will update row #{updateInfo.rowNumber}
                                  {updateInfo.isPending ? ' (currently pending)' : ''}.
                                </p>
                              ) : dupMsg ? (
                                <p className="mt-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                                  Will be kept as a separate printed row.
                                </p>
                              ) : null}
                              {row.flags.length > 0 && (
                                <div className="mt-1 space-y-1">
                                  {row.flags.map((f, fi) => (
                                    <p
                                      key={`${f.code}-${fi}`}
                                      className={`flex items-start gap-1 text-[11px] font-medium ${
                                        f.severity === 'error'
                                          ? 'text-red-700 dark:text-red-400'
                                          : 'text-amber-700 dark:text-amber-400'
                                      }`}
                                    >
                                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                                      <span>{f.message}</span>
                                    </p>
                                  ))}
                                </div>
                              )}
                            </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {row.creditValue ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {row.caMark ?? '—'}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono tabular-nums ${
                            row.examMark === 0
                              ? 'font-semibold text-amber-700 dark:text-amber-400'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {row.examMark ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {row.finalMark ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {row.grade ?? '—'}
                        </td>
                        {canMutate && (
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => prefillFromExtracted(row)}
                              className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              Load into form
                            </button>
                          </td>
                        )}
                      </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>

              {canMutate && (() => {
                const selectedRows = (result.extractionSummary?.rows ?? []).filter(
                  (_r, idx) => selectedExtracted[idx],
                );
                const seen = new Set<string>();
                const hasSelectedDuplicates = selectedRows.some((r) => {
                  const k = matchCodeKey(r.courseCode);
                  if (!k) return false;
                  if (seen.has(k)) return true;
                  seen.add(k);
                  return false;
                });
                const selectedUnmatchedResitCodes =
                  result.resultKind === 'resit'
                    ? Array.from(
                        new Set(
                          (result.extractionSummary?.rows ?? [])
                            .map((_r, idx) =>
                              selectedExtracted[idx] ? result.extractedResitMatches?.[idx] : null,
                            )
                            .filter((m): m is NonNullable<typeof m> => Boolean(m && !m.matched))
                            .map((m) => m.courseCode),
                        ),
                      )
                    : [];
                const hasSelectedUnmatched = selectedUnmatchedResitCodes.length > 0;
                return (
                  <div className="space-y-2.5">
                    {hasSelectedDuplicates && (
                      <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100">
                        <input
                          type="checkbox"
                          checked={confirmImportDuplicates}
                          onChange={(e) => setConfirmImportDuplicates(e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-amber-700"
                        />
                        <span>
                          A course code is listed twice on your slip. Confirm to import and keep every printed row separately so credits and GPA match.
                        </span>
                      </label>
                    )}
                    {hasSelectedUnmatched && (
                      <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100">
                        <input
                          type="checkbox"
                          checked={confirmImportUnmatchedResits}
                          onChange={(e) => setConfirmImportUnmatchedResits(e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-amber-700"
                        />
                        <span>
                          No earlier failed attempt found for {selectedUnmatchedResitCodes.join(', ')}. Confirm to import anyway or uncheck those rows.
                        </span>
                      </label>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Click <strong>Load into form</strong> to review one row, or import checked rows as Unverified.
                      </p>
                      <button
                        type="button"
                        disabled={
                          importingSelected ||
                          Object.values(selectedExtracted).every((v) => !v) ||
                          (hasSelectedDuplicates && !confirmImportDuplicates) ||
                          (hasSelectedUnmatched && !confirmImportUnmatchedResits)
                        }
                        onClick={() => void handleImportSelectedRows()}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-4 text-xs font-semibold text-white hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        {importingSelected ? 'Importing...' : 'Import / update selected as Unverified'}
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : result.extractionStatus === 'extracted' ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              {result.extractionSummary?.message ||
                'No course table detected automatically — enter grades manually below.'}
            </p>
          ) : null}
        </section>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* PDF Viewer Column */}
        <section
          aria-labelledby="pdf-viewer-heading"
          className="space-y-4 lg:col-span-6"
        >
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 shrink-0 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                <h2
                  id="pdf-viewer-heading"
                  className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  {activeDoc ? activeDoc.originalFilename : 'Result PDF'}
                </h2>
              </div>
              {pdfInlineUrl && pdfDownloadUrl && (
                <div className="flex items-center gap-2 shrink-0">
                  {isNative ? (
                    <>
                      <button
                        type="button"
                        disabled={nativePdfBusy !== null}
                        onClick={() => void handleNativePdfAction('open')}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        {nativePdfBusy === 'open' ? 'Opening...' : 'Open'}
                      </button>
                      <button
                        type="button"
                        disabled={nativePdfBusy !== null}
                        onClick={() => void handleNativePdfAction('download')}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-3 text-xs font-medium text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        {nativePdfBusy === 'download' ? 'Saving...' : 'Download'}
                      </button>
                    </>
                  ) : (
                    <>
                      <a
                        href={pdfInlineUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        Open
                      </a>
                      <a
                        href={pdfDownloadUrl}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-3 text-xs font-medium text-white hover:bg-[#173a5d] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Download
                      </a>
                    </>
                  )}
                </div>
              )}
            </div>

            {nativePdfError && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{nativePdfError}</span>
              </div>
            )}

            {pdfInlineUrl ? (
              isNative && activeDoc ? (
                <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-6 py-10 text-center dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0F2942]/10 text-[#0F2942] dark:bg-blue-500/15 dark:text-blue-400">
                    <FileText className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <p className="mt-3 max-w-xs break-all text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {activeDoc.originalFilename}
                  </p>
                  <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {formatFileSize(activeDoc.fileSizeBytes)} · {formatTimestamp(activeDoc.uploadedAt)}
                  </p>
                  <p className="mt-2 max-w-sm text-xs text-slate-600 dark:text-slate-400">
                    Open this official result slip securely in your phone&apos;s PDF viewer, or save a copy to your device.
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      disabled={nativePdfBusy !== null}
                      onClick={() => void handleNativePdfAction('open')}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden="true" />
                      {nativePdfBusy === 'open' ? 'Opening PDF...' : 'Open in PDF viewer'}
                    </button>
                    <button
                      type="button"
                      disabled={nativePdfBusy !== null}
                      onClick={() => void handleNativePdfAction('download')}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      {nativePdfBusy === 'download' ? 'Saving...' : 'Save / Share PDF'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-950">
                  <iframe
                    title={activeDoc?.originalFilename ?? 'Result PDF'}
                    src={pdfInlineUrl}
                    className="h-[420px] w-full sm:h-[520px]"
                  />
                </div>
              )
            ) : (
              <div className="mt-4 rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:text-slate-400">
                No PDF document available.
              </div>
            )}

            {/* Version History (Retained Replaced & Deleted PDFs) */}
            <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Document Versions ({result.documents.length})
              </h3>
              <div className="mt-2 space-y-2">
                {result.documents.map((doc) => {
                  const selected = activeDoc?.id === doc.id;
                  const stateLabel = doc.deletedAt
                    ? 'Deleted (retained)'
                    : doc.isActive
                      ? 'Current'
                      : 'Replaced (archived)';
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => setSelectedDocId(doc.id)}
                      className={`w-full rounded-xl border p-3 text-left transition-colors ${
                        selected
                          ? 'border-[#0F2942] bg-slate-50 dark:border-blue-400 dark:bg-slate-800/70'
                          : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          v{doc.versionNumber} · {doc.originalFilename}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {stateLabel}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        {formatFileSize(doc.fileSizeBytes)} · {formatTimestamp(doc.uploadedAt)}
                        {doc.uploadedByUsername ? ` · @${doc.uploadedByUsername}` : ''}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400 dark:text-slate-500">
                        SHA-256: {doc.sha256Hash}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* Grades Column */}
        <section
          aria-labelledby="grades-heading"
          className="space-y-4 lg:col-span-6"
        >
          {/* Student Grade Entry / Edit Form */}
          {canMutate && (
            <form
              onSubmit={(e) => void handleSaveGrade(e)}
              className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-center justify-between gap-3">
                <h2
                  id="grades-form-heading"
                  className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  {editingGradeId ? 'Edit course grade' : 'Add course grade'}
                </h2>
                {editingGradeId && (
                  <button
                    type="button"
                    onClick={resetGradeForm}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  >
                    Cancel edit
                  </button>
                )}
              </div>

              {result.status === 'verified' && (
                <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  Adding or editing a grade will return this result to Unverified until you click Verify grades again.
                </p>
              )}

              {gradeError && (
                <div
                  role="alert"
                  className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
                >
                  {gradeError}
                </div>
              )}

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="gr-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Course code
                  </label>
                  <input
                    id="gr-code"
                    type="text"
                    required
                    value={courseCode}
                    onChange={(e) => setCourseCode(e.target.value)}
                    placeholder="e.g. MATH101"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="gr-credits" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Credit value
                  </label>
                  <input
                    id="gr-credits"
                    type="number"
                    step="0.5"
                    min="0"
                    max="100"
                    required
                    value={creditValue}
                    onChange={(e) => setCreditValue(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="gr-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Course name
                  </label>
                  <input
                    id="gr-name"
                    type="text"
                    required
                    value={courseName}
                    onChange={(e) => setCourseName(e.target.value)}
                    placeholder="e.g. Linear Algebra"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="gr-ca" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    CA mark (optional)
                  </label>
                  <input
                    id="gr-ca"
                    type="number"
                    step="0.01"
                    min="0"
                    value={caMark}
                    onChange={(e) => setCaMark(e.target.value)}
                    placeholder="e.g. 24"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="gr-exam" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Exam mark (optional)
                  </label>
                  <input
                    id="gr-exam"
                    type="number"
                    step="0.01"
                    min="0"
                    value={examMark}
                    onChange={(e) => setExamMark(e.target.value)}
                    placeholder="e.g. 48"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="gr-mark" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Final mark {maxScore !== null ? `(0–${maxScore})` : isLetterScale ? '(optional)' : ''}
                  </label>
                  <input
                    id="gr-mark"
                    type="number"
                    step="0.01"
                    min="0"
                    max={maxScore ?? undefined}
                    required={result.gradingScaleType === 'numeric'}
                    value={mark}
                    onChange={(e) => setMark(e.target.value)}
                    placeholder={maxScore !== null ? `out of ${maxScore}` : 'Optional'}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="gr-grade" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Grade
                  </label>
                  {isLetterScale && letterOptions.length > 0 ? (
                    <select
                      id="gr-grade"
                      required
                      value={grade}
                      onChange={(e) => setGrade(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {letterOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="gr-grade"
                      type="text"
                      required
                      value={grade}
                      onChange={(e) => setGrade(e.target.value)}
                      placeholder="e.g. A, B+, Pass"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  )}
                </div>
              </div>

              {(() => {
                const liveWarnings: ExtractionFlag[] = [];
                const caNum = caMark.trim() === '' ? null : Number(caMark);
                const exNum = examMark.trim() === '' ? null : Number(examMark);
                const finNum = mark.trim() === '' ? null : Number(mark);
                if (exNum !== null && Number.isFinite(exNum) && exNum === 0) {
                  liveWarnings.push({
                    code: 'EXAM_ZERO',
                    severity: 'warning',
                    message: 'Exam mark is 0 (check for missed exam or carryover).',
                  });
                }
                if (
                  caNum !== null &&
                  exNum !== null &&
                  finNum !== null &&
                  Number.isFinite(caNum) &&
                  Number.isFinite(exNum) &&
                  Number.isFinite(finNum) &&
                  Math.abs(caNum + exNum - finNum) > 0.05
                ) {
                  liveWarnings.push({
                    code: 'CA_EXAM_MISMATCH',
                    severity: 'error',
                    message: `CA (${caNum}) + Exam (${exNum}) = ${Number((caNum + exNum).toFixed(2))}, which does not match Final (${finNum}).`,
                  });
                }
                const candidateKey = matchCodeKey(courseCode);
                const candidateCode = normalizeCode(courseCode);
                const duplicateConflictIdx = candidateKey
                  ? result.grades.findIndex(
                      (g) => g.id !== editingGradeId && matchCodeKey(g.courseCode) === candidateKey,
                    )
                  : -1;
                if (duplicateConflictIdx !== -1) {
                  liveWarnings.push({
                    code: 'DUPLICATE_COURSE',
                    severity: 'warning',
                    message: `${candidateCode} is listed twice on your slip (already entered on row ${duplicateConflictIdx + 1}).`,
                  });
                }
                if (liveWarnings.length === 0 && duplicateConflictIdx === -1) return null;
                return (
                  <div className="mt-3 space-y-2">
                    {liveWarnings.map((w, i) => (
                      <p
                        key={`${w.code}-${i}`}
                        className={`flex items-start gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium ${
                          w.severity === 'error'
                            ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200'
                            : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                        }`}
                      >
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{w.message}</span>
                      </p>
                    ))}
                    {duplicateConflictIdx !== -1 && (
                      <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100">
                        <input
                          type="checkbox"
                          checked={confirmManualDuplicate}
                          onChange={(e) => setConfirmManualDuplicate(e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-amber-700"
                        />
                        <span>Confirm {candidateCode} is listed twice on my official slip and keep both rows.</span>
                      </label>
                    )}
                  </div>
                );
              })()}

              <button
                type="submit"
                disabled={gradeSaving}
                className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {gradeSaving
                  ? 'Saving...'
                  : editingGradeId
                    ? 'Save grade changes'
                    : 'Add grade'}
              </button>
            </form>
          )}

          {/* Recorded Grades List / Table */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <h2
                id="grades-heading"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Course Grades ({result.grades.length})
              </h2>
              {!canMutate && (
                <span className="text-xs text-slate-500 dark:text-slate-400">Read-only</span>
              )}
            </div>

            {result.grades.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                {canMutate
                  ? 'No grades entered yet. Read your PDF and add each course grade above.'
                  : 'No course grades have been entered for this result yet.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.grades.map((g, gIdx) => {
                  const isDup = g.flags?.some((f) => f.code === 'DUPLICATE_COURSE');
                  return (
                  <div
                    key={g.id}
                    className={`flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between ${
                      isDup ? 'bg-amber-50/40 dark:bg-amber-950/20' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        <span className="mr-1.5 font-mono text-[11px] font-normal text-slate-400">
                          #{gIdx + 1}
                        </span>
                        <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          {g.courseCode}
                        </span>{' '}
                        {g.courseName}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                        CV: {g.creditValue}
                        {g.caMark !== null ? ` · CA: ${g.caMark}` : ' · CA: —'}
                        {g.examMark !== null ? ` · Exam: ${g.examMark}` : ' · Exam: —'}
                        {g.mark !== null
                          ? ` · Final: ${g.mark}${maxScore !== null ? `/${maxScore}` : ''}`
                          : ''}
                        {g.grade.trim() ? ` · Grade: ${g.grade}` : ' · Grade: Pending'}
                      </p>
                      {result.resultKind === 'resit' && (() => {
                        const match = result.resitMatches?.[gIdx];
                        if (!match) return null;
                        return match.matched && match.previousAttempt ? (
                          <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                            Matches {match.previousAttempt.academicYear} · {match.previousAttempt.semester} ({match.previousAttempt.grade}) — original attempt preserved
                          </p>
                        ) : (
                          <p className="mt-1 flex items-start gap-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>{match.reason}</span>
                          </p>
                        );
                      })()}
                      {g.flags && g.flags.length > 0 && (
                        <div className="mt-1 space-y-0.5">
                          {g.flags.map((f, fi) => (
                            <p
                              key={`${f.code}-${fi}`}
                              className={`flex items-start gap-1 text-[11px] font-medium ${
                                f.severity === 'error'
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>{f.message}</span>
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                    {canMutate && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditGrade(g)}
                          aria-label={`Edit ${g.courseCode}`}
                          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteGradeTarget(g)}
                          aria-label={`Delete ${g.courseCode}`}
                          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      <ResultCommentsSection
        resultId={result.id}
        currentUser={currentUser}
        isDeleted={Boolean(result.deletedAt)}
        isPastYearView={isPastYearView}
      />

      {/* Replace PDF Modal */}
      {showReplaceModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="replace-pdf-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <h2 id="replace-pdf-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Replace result PDF
              </h2>
              <button
                type="button"
                onClick={() => setShowReplaceModal(false)}
                aria-label="Close modal"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              The previous PDF is preserved in the version history and never erased. If this result is currently Verified, it will return to Unverified.
            </p>
            {replaceError && (
              <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
                {replaceError}
              </div>
            )}
            <form onSubmit={(e) => void handleReplacePdf(e)} className="mt-4 space-y-4">
              <input
                type="file"
                accept="application/pdf,.pdf"
                required
                onChange={(e) => setReplaceFile(e.target.files?.[0] ?? null)}
                className="block w-full text-sm text-slate-600 file:mr-3 file:min-h-[40px] file:rounded-xl file:border-0 file:bg-slate-100 file:px-4 file:text-xs file:font-semibold file:text-slate-900 hover:file:bg-slate-200 dark:text-slate-300 dark:file:bg-slate-800 dark:file:text-slate-100"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={replacing || !replaceFile}
                  className="min-h-[44px] flex-1 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                >
                  {replacing ? 'Uploading...' : 'Upload replacement'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowReplaceModal(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Result Modal */}
      {showDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-result-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 id="delete-result-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Delete this result?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              This removes {result.institution} ({result.academicYear}, {result.semester}) from your active list. All uploaded PDF files and history remain retained on the server for linked parents and administrators.
            </p>
            <div className="mt-6 flex gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteResult()}
                className="min-h-[44px] flex-1 rounded-xl bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deleting ? 'Deleting...' : 'Delete result'}
              </button>
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Grade Modal */}
      {deleteGradeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-grade-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 id="delete-grade-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Remove {deleteGradeTarget.courseCode}?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              {deleteGradeTarget.courseName} will be removed and logged in the audit trail.
              {result.status === 'verified' && ' This result will return to Unverified.'}
            </p>
            <div className="mt-6 flex gap-2">
              <button
                type="button"
                disabled={deletingGrade}
                onClick={() => void handleConfirmDeleteGrade()}
                className="min-h-[44px] flex-1 rounded-xl bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deletingGrade ? 'Removing...' : 'Remove grade'}
              </button>
              <button
                type="button"
                onClick={() => setDeleteGradeTarget(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Optional AI Fallback Consent Modal */}
      {showAiConsentModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-consent-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <h2 id="ai-consent-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {result.extractionStatus === 'scanned' ? 'Send scanned PDF to AI?' : 'Read result slip with AI?'}
              </h2>
              <button
                type="button"
                onClick={() => setShowAiConsentModal(false)}
                aria-label="Close modal"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              {result.extractionStatus === 'scanned' ? (
                <>
                  Because{' '}
                  <strong className="text-slate-900 dark:text-slate-100">
                    {activeDoc?.originalFilename ?? 'this PDF'}
                  </strong>{' '}
                  looks scanned or image-only, FAMS cannot remove your name or matricule automatically before sending.
                  Do you consent to sending the raw PDF to the configured AI provider?
                </>
              ) : (
                <>
                  FAMS will extract the text from{' '}
                  <strong className="text-slate-900 dark:text-slate-100">
                    {activeDoc?.originalFilename ?? 'this PDF'}
                  </strong>{' '}
                  on the server, remove your name and matricule first, and send only the cleaned text to the active AI provider.
                </>
              )}{' '}
              Extracted rows are pre-fill only — you review and verify before anything becomes official.
            </p>
            <div className="mt-6 flex gap-2">
              <button
                type="button"
                disabled={aiExtracting}
                onClick={() => void handleAiExtract()}
                className="min-h-[44px] flex-1 rounded-xl bg-indigo-700 px-4 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-60 dark:bg-indigo-600 dark:hover:bg-indigo-500"
              >
                {aiExtracting ? 'Sending...' : result.extractionStatus === 'scanned' ? 'Yes, send scanned PDF' : 'Read with AI'}
              </button>
              <button
                type="button"
                disabled={aiExtracting}
                onClick={() => setShowAiConsentModal(false)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
