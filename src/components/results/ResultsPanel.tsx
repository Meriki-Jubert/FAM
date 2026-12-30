import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileUp,
  Plus,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { consumePendingNotificationStudentId } from '../../lib/androidNotifications';
import { subscribeLiveEvent, subscribeLiveReconnect } from '../../lib/liveEvents';
import { cachedApiGet } from '../../lib/offlineSync';
import { formatFileSize, formatTimestamp } from '../../lib/format';
import type {
  AcademicResultDetail,
  AcademicResultSummary,
  GradingScale,
  ResultKind,
  ResultStatus,
  StudentSummary,
  User,
} from '../../types';
import { ResultDetailView } from './ResultDetailView';

interface ResultsPanelProps {
  currentUser: User;
  isPastYearView?: boolean;
  viewYear?: string;
  onYearsUpdated?: () => void;
}

export function ResultsPanel({
  currentUser,
  isPastYearView = false,
  viewYear,
  onYearsUpdated,
}: ResultsPanelProps) {
  const [results, setResults] = useState<AcademicResultSummary[]>([]);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [myScale, setMyScale] = useState<GradingScale | null>(null);
  const [myProfileDefaults, setMyProfileDefaults] = useState<{
    institution: string;
    academicYear: string;
    semester: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [studentFilter, setStudentFilter] = useState(() =>
    currentUser.role !== 'student' ? consumePendingNotificationStudentId() ?? 'all' : 'all',
  );
  const [yearFilter, setYearFilter] = useState('all');
  const [semesterFilter, setSemesterFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | ResultStatus>('all');
  const [showDeleted, setShowDeleted] = useState(false);

  // Upload modal (student only)
  const [showUpload, setShowUpload] = useState(false);
  const [institution, setInstitution] = useState('');
  const [academicYear, setAcademicYear] = useState('');
  const [semester, setSemester] = useState('First Semester');
  const [resultKind, setResultKind] = useState<ResultKind>('regular');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (currentUser.role !== 'student' && studentFilter !== 'all') {
        params.set('studentId', studentFilter);
      }
      if (yearFilter !== 'all') params.set('academicYear', yearFilter);
      if (semesterFilter !== 'all') params.set('semester', semesterFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (currentUser.role !== 'student' && showDeleted) {
        params.set('includeDeleted', '1');
      }
      const query = params.toString();

      const requests: Array<Promise<unknown>> = [
        cachedApiGet<{ results: AcademicResultSummary[] }>(
          query ? `/api/results?${query}` : '/api/results',
        ).then((r) => r.data),
      ];
      if (currentUser.role !== 'student') {
        requests.push(cachedApiGet<{ students: StudentSummary[] }>('/api/students').then((r) => r.data));
      } else {
        requests.push(cachedApiGet<{ scale: GradingScale | null }>('/api/results/my-scale').then((r) => r.data));
        requests.push(
          cachedApiGet<{
            profile: {
              institution: string | null;
              academicYear: string | null;
              semester: string | null;
            };
          }>(`/api/academics/students/${currentUser.id}/profile`)
            .then((r) => r.data)
            .catch(() => null),
        );
      }

      const [resData, extra, profWrap] = await Promise.all(requests);
      setResults((resData as { results: AcademicResultSummary[] }).results);
      if (currentUser.role !== 'student') {
        setStudents((extra as { students: StudentSummary[] }).students);
      } else {
        setMyScale((extra as { scale: GradingScale | null }).scale);
        const prof = (profWrap as {
          profile?: {
            institution: string | null;
            academicYear: string | null;
            semester: string | null;
          };
        } | null)?.profile;
        if (prof) {
          setMyProfileDefaults({
            institution: prof.institution ?? '',
            academicYear: prof.academicYear ?? '',
            semester: prof.semester ?? 'First Semester',
          });
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load results.');
    } finally {
      setLoading(false);
    }
  }, [currentUser.id, currentUser.role, studentFilter, yearFilter, semesterFilter, statusFilter, showDeleted]);

  useEffect(() => {
    void loadData();
    const unsubResults = subscribeLiveEvent('results:updated', () => {
      void loadData();
    });
    const unsubReconnect = subscribeLiveReconnect(() => {
      void loadData();
    });
    return () => {
      unsubResults();
      unsubReconnect();
    };
  }, [loadData]);

  // Distinct year/semester filter options built from currently fetched records
  const yearOptions = useMemo(
    () => Array.from(new Set(results.map((r) => r.academicYear))).sort(),
    [results],
  );
  const semesterOptions = useMemo(
    () => Array.from(new Set(results.map((r) => r.semester))).sort(),
    [results],
  );

  const handleUploadSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setUploadError(null);
    if (!pdfFile) {
      setUploadError('Select a PDF file to upload.');
      return;
    }
    if (pdfFile.size > 10 * 1024 * 1024) {
      setUploadError('PDF exceeds the maximum allowed size of 10 MB.');
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('institution', institution.trim());
      formData.append('academicYear', academicYear.trim());
      formData.append('semester', semester.trim());
      formData.append('resultKind', resultKind);
      formData.append('pdf', pdfFile);

      const res = await apiRequest<{ result: AcademicResultDetail }>('/api/results', {
        method: 'POST',
        body: formData,
      });
      setShowUpload(false);
      setInstitution('');
      setAcademicYear('');
      setSemester('');
      setResultKind('regular');
      setPdfFile(null);
      await loadData();
      onYearsUpdated?.();
      setSelectedResultId(res.result.id);
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : 'Could not upload result PDF.');
    } finally {
      setUploading(false);
    }
  };

  if (selectedResultId) {
    return (
      <ResultDetailView
        resultId={selectedResultId}
        currentUser={currentUser}
        isPastYearView={isPastYearView}
        onBack={() => setSelectedResultId(null)}
        onChanged={() => {
          void loadData();
          onYearsUpdated?.();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Results
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {currentUser.role === 'student' &&
              `Upload examination PDFs, enter course grades, and verify them when ready.${
                myScale ? ` Assigned scale: ${myScale.name}.` : ''
              }`}
            {currentUser.role === 'parent' &&
              'Read-only results and PDFs for students linked to your account.'}
            {currentUser.role === 'admin' &&
              'All student result submissions, PDF versions, and verification states.'}
          </p>
        </div>

        {currentUser.role === 'student' && !isPastYearView && (
          <button
            type="button"
            onClick={() => {
              setUploadError(null);
              const nowY = new Date().getUTCFullYear();
              const defaultYr = `${nowY - 1}/${nowY}`;
              setInstitution(myProfileDefaults?.institution || results[0]?.institution || '');
              setAcademicYear(myProfileDefaults?.academicYear || defaultYr);
              setSemester(myProfileDefaults?.semester || 'First Semester');
              setResultKind('regular');
              setShowUpload(true);
            }}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#173a5d] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Upload result PDF
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        {currentUser.role !== 'student' && (
          <select
            aria-label="Filter by student"
            value={studentFilter}
            onChange={(e) => setStudentFilter(e.target.value)}
            className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="all">
              {currentUser.role === 'parent' ? 'All linked students' : 'All students'}
            </option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.displayName} (@{s.username})
              </option>
            ))}
          </select>
        )}

        <select
          aria-label="Filter by academic year"
          value={yearFilter}
          onChange={(e) => setYearFilter(e.target.value)}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">All years</option>
          {yearOptions.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by semester"
          value={semesterFilter}
          onChange={(e) => setSemesterFilter(e.target.value)}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">All semesters</option>
          {semesterOptions.map((sem) => (
            <option key={sem} value={sem}>
              {sem}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by verification status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | ResultStatus)}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">All statuses</option>
          <option value="verified">Verified</option>
          <option value="unverified">Unverified</option>
        </select>

        {currentUser.role !== 'student' && (
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            <input
              type="checkbox"
              checked={showDeleted}
              onChange={(e) => setShowDeleted(e.target.checked)}
              className="h-4 w-4 rounded accent-[#0F2942] dark:accent-blue-500"
            />
            Show deleted records
          </label>
        )}
      </div>

      {/* Results List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-16 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : results.length === 0 ? (
          <div className="p-8 text-center">
            <FileUp className="mx-auto h-7 w-7 text-slate-400" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-slate-900 dark:text-slate-100">
              {isPastYearView ? 'No records for this year' : 'No results found'}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {isPastYearView
                ? `No examination results were recorded for ${viewYear ?? 'this academic year'}.`
                : currentUser.role === 'student'
                  ? 'Upload your first examination result PDF to start entering grades.'
                  : 'No matching results are available for the selected filters.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {results.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedResultId(r.id)}
                className="flex w-full flex-col gap-2 px-5 py-4 text-left transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between dark:hover:bg-slate-800/60"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {r.institution}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {r.academicYear} · {r.semester}
                    </span>
                    {r.resultKind === 'resit' && (
                      <span className="rounded-md bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                        Resit
                      </span>
                    )}
                    {r.deletedAt && (
                      <span className="text-xs font-medium text-red-700 dark:text-red-400">
                        · Deleted (PDF kept)
                      </span>
                    )}
                  </div>
                  <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {currentUser.role !== 'student'
                      ? `${r.studentDisplayName} (@${r.studentUsername}) · `
                      : ''}
                    {r.gradeCount} {r.gradeCount === 1 ? 'course' : 'courses'}
                    {r.currentDocument
                      ? ` · v${r.currentDocument.versionNumber} (${formatFileSize(r.currentDocument.fileSizeBytes)})`
                      : ' · Synced from Academics (no PDF yet)'}
                    {` · Updated ${formatTimestamp(r.updatedAt)}`}
                  </p>
                  {r.missingRowsWarning?.detected && (
                    <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                      Possible missing row — open and re-import to verify against your PDF.
                    </p>
                  )}
                </div>

                <div
                  className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold ${
                    r.status === 'verified'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : r.awaitingResults
                        ? 'text-slate-600 dark:text-slate-300'
                        : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {r.status === 'verified' ? (
                    <>
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <span>Verified</span>
                    </>
                  ) : r.awaitingResults ? (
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
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Upload PDF Modal */}
      {showUpload && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-pdf-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <h2 id="upload-pdf-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Upload result PDF
              </h2>
              <button
                type="button"
                onClick={() => setShowUpload(false)}
                aria-label="Close modal"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
              >
                {uploadError}
              </div>
            )}

            <form onSubmit={(e) => void handleUploadSubmit(e)} className="mt-4 space-y-4">
              <div>
                <label htmlFor="up-inst" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Institution
                </label>
                <input
                  id="up-inst"
                  type="text"
                  required
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                  placeholder="e.g. National Polytechnic"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="up-year" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                    Academic year
                  </label>
                  <input
                    id="up-year"
                    type="text"
                    list="upload-year-presets"
                    required
                    value={academicYear}
                    onChange={(e) => setAcademicYear(e.target.value)}
                    placeholder="e.g. 2025/2026"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <datalist id="upload-year-presets">
                    {Array.from(
                      new Set([
                        ...yearOptions,
                        `${new Date().getUTCFullYear() - 2}/${new Date().getUTCFullYear() - 1}`,
                        `${new Date().getUTCFullYear() - 1}/${new Date().getUTCFullYear()}`,
                        `${new Date().getUTCFullYear()}/${new Date().getUTCFullYear() + 1}`,
                      ]),
                    ).map((y) => (
                      <option key={y} value={y} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label htmlFor="up-sem" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                    Semester
                  </label>
                  <select
                    id="up-sem"
                    required
                    value={semester}
                    onChange={(e) => setSemester(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="First Semester">First Semester</option>
                    <option value="Second Semester">Second Semester</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="up-kind" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Result type
                </label>
                <select
                  id="up-kind"
                  value={resultKind}
                  onChange={(e) => setResultKind(e.target.value as ResultKind)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="regular">Regular semester result</option>
                  <option value="resit">Resit result</option>
                </select>
                {resultKind === 'resit' && (
                  <p className="mt-1 text-xs text-sky-800 dark:text-sky-300">
                    Saved separately so your original attempt is never overwritten. Rows are matched by course code to your earlier failed attempts and checked against your retake policy on verify.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="up-file" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Result PDF (max 10 MB)
                </label>
                <input
                  id="up-file"
                  type="file"
                  accept="application/pdf,.pdf"
                  required
                  onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
                  className="mt-1.5 block w-full text-sm text-slate-600 file:mr-3 file:min-h-[40px] file:rounded-xl file:border-0 file:bg-slate-100 file:px-4 file:text-xs file:font-semibold file:text-slate-900 hover:file:bg-slate-200 dark:text-slate-300 dark:file:bg-slate-800 dark:file:text-slate-100"
                />
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {resultKind === 'resit'
                    ? 'File content and SHA-256 hash are verified server-side. Read locally or with AI just like a regular result.'
                    : 'File content and SHA-256 hash are verified server-side. If this semester already has courses from Academics, this PDF attaches to it so you can overwrite CA and exam marks.'}
                </p>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={uploading || !pdfFile}
                  className="min-h-[44px] flex-1 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                >
                  {uploading ? 'Uploading...' : 'Upload PDF'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowUpload(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
