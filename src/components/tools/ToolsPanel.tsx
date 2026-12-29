import {
  AlertCircle,
  BookOpen,
  Calculator,
  CalendarDays,
  CheckCircle2,
  Clock,
  FlaskConical,
  Languages,
  Layers,
  Play,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatFileSize, formatTimestamp } from '../../lib/format';
import type {
  ToolApprovalStatus,
  ToolCategory,
  ToolDetailDTO,
  ToolLaunchResponse,
  ToolSummaryDTO,
  ToolVersionDTO,
  User,
} from '../../types';
import { ToolPlayerModal } from './ToolPlayerModal';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const CATEGORY_OPTIONS: Array<{ value: ToolCategory | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'study', label: 'Study' },
  { value: 'math', label: 'Math' },
  { value: 'science', label: 'Science' },
  { value: 'language', label: 'Language' },
  { value: 'planning', label: 'Planning' },
  { value: 'other', label: 'Other' },
];

const CATEGORY_LABELS: Record<ToolCategory, string> = {
  study: 'Study',
  math: 'Math',
  science: 'Science',
  language: 'Language',
  planning: 'Planning',
  other: 'Other',
};

function CategoryIcon({ category, className }: { category: ToolCategory; className?: string }) {
  switch (category) {
    case 'math':
      return <Calculator className={className} aria-hidden="true" />;
    case 'science':
      return <FlaskConical className={className} aria-hidden="true" />;
    case 'language':
      return <Languages className={className} aria-hidden="true" />;
    case 'planning':
      return <CalendarDays className={className} aria-hidden="true" />;
    case 'study':
      return <BookOpen className={className} aria-hidden="true" />;
    default:
      return <Wrench className={className} aria-hidden="true" />;
  }
}

function StatusLabel({ status }: { status: ToolApprovalStatus }) {
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Approved
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 dark:text-rose-400">
        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Rejected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Pending approval
    </span>
  );
}

interface ToolsPanelProps {
  currentUser: User;
  isPastYearView?: boolean;
}

export function ToolsPanel({ currentUser, isPastYearView = false }: ToolsPanelProps) {
  const [tools, setTools] = useState<ToolSummaryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<ToolCategory | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | ToolApprovalStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Upload modal state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadCategory, setUploadCategory] = useState<ToolCategory>('study');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Detail modal state
  const [selectedTool, setSelectedTool] = useState<ToolDetailDTO | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [rejectingVersionId, setRejectingVersionId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  // New version upload form inside detail view
  const [showVersionForm, setShowVersionForm] = useState(false);
  const [newVersionFile, setNewVersionFile] = useState<File | null>(null);
  const [newVersionNotes, setNewVersionNotes] = useState('');

  // Active sandboxed player
  const [playerState, setPlayerState] = useState<{
    tool: ToolSummaryDTO;
    launch: ToolLaunchResponse;
  } | null>(null);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadTools = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const qs = params.toString();
      const res = await apiRequest<{ tools: ToolSummaryDTO[] }>(`/api/tools${qs ? `?${qs}` : ''}`);
      setTools(res.tools);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load tools.');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, statusFilter]);

  useEffect(() => {
    void loadTools();
  }, [loadTools]);

  const filteredTools = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        CATEGORY_LABELS[t.category].toLowerCase().includes(q),
    );
  }, [searchQuery, tools]);

  const openDetail = useCallback(async (toolId: string) => {
    setDetailLoading(true);
    setDetailError(null);
    setRejectingVersionId(null);
    setRejectReason('');
    setConfirmDelete(false);
    setShowVersionForm(false);
    setNewVersionFile(null);
    setNewVersionNotes('');
    try {
      const res = await apiRequest<{ tool: ToolDetailDTO }>(`/api/tools/${toolId}`);
      setSelectedTool(res.tool);
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to load tool details.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const launchTool = useCallback(
    async (tool: ToolSummaryDTO, versionId?: string) => {
      setLaunchingId(versionId ?? tool.id);
      setBannerMessage(null);
      try {
        const res = await apiRequest<ToolLaunchResponse>(`/api/tools/${tool.id}/launch`, {
          method: 'POST',
          body: JSON.stringify(versionId ? { versionId } : {}),
        });
        setPlayerState({ tool, launch: res });
      } catch (err) {
        setBannerMessage({
          tone: 'error',
          text: err instanceof ApiError ? err.message : 'Unable to open tool.',
        });
      } finally {
        setLaunchingId(null);
      }
    },
    [],
  );

  const handleRefreshLaunch = useCallback(async () => {
    if (!playerState) return;
    const res = await apiRequest<ToolLaunchResponse>(
      `/api/tools/${playerState.tool.id}/launch`,
      {
        method: 'POST',
        body: JSON.stringify({ versionId: playerState.launch.versionId }),
      },
    );
    setPlayerState({ tool: playerState.tool, launch: res });
  }, [playerState]);

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    if (!uploadFile) {
      setUploadError('Choose a .html file or a .zip package (manifest.json + index.html).');
      return;
    }
    if (uploadFile.size > MAX_UPLOAD_BYTES) {
      setUploadError('File exceeds the 20 MB maximum upload size.');
      return;
    }
    const lowerName = uploadFile.name.toLowerCase();
    if (!lowerName.endsWith('.html') && !lowerName.endsWith('.htm') && !lowerName.endsWith('.zip')) {
      setUploadError('Only .html or .zip tool packages are supported.');
      return;
    }
    if (!lowerName.endsWith('.zip') && !uploadName.trim()) {
      setUploadError('Enter a name for this tool.');
      return;
    }

    const formData = new FormData();
    formData.append('file', uploadFile);
    if (uploadName.trim()) formData.append('name', uploadName.trim());
    if (uploadDesc.trim()) formData.append('description', uploadDesc.trim());
    formData.append('category', uploadCategory);
    if (uploadNotes.trim()) formData.append('notes', uploadNotes.trim());

    setUploading(true);
    try {
      await apiRequest<{ tool: ToolDetailDTO }>('/api/tools', {
        method: 'POST',
        body: formData,
      });
      setUploadOpen(false);
      setUploadFile(null);
      setUploadName('');
      setUploadDesc('');
      setUploadCategory('study');
      setUploadNotes('');
      setBannerMessage({
        tone: 'success',
        text:
          currentUser.role === 'admin'
            ? 'Tool uploaded. Review and approve it to share it with the family.'
            : 'Tool uploaded privately. It will appear to the family once an administrator approves it.',
      });
      await loadTools();
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : 'Unable to upload tool.');
    } finally {
      setUploading(false);
    }
  };

  const handleUploadNewVersion = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTool) return;
    if (!newVersionFile) {
      setDetailError('Select a .html or .zip file for the new version.');
      return;
    }
    if (newVersionFile.size > MAX_UPLOAD_BYTES) {
      setDetailError('File exceeds the 20 MB maximum upload size.');
      return;
    }

    const formData = new FormData();
    formData.append('file', newVersionFile);
    if (newVersionNotes.trim()) formData.append('notes', newVersionNotes.trim());

    setActionBusy('version');
    setDetailError(null);
    try {
      const res = await apiRequest<{ tool: ToolDetailDTO }>(
        `/api/tools/${selectedTool.id}/versions`,
        { method: 'POST', body: formData },
      );
      setSelectedTool(res.tool);
      setShowVersionForm(false);
      setNewVersionFile(null);
      setNewVersionNotes('');
      setBannerMessage({
        tone: 'success',
        text: 'New version uploaded (pending admin approval). Saved student work is preserved.',
      });
      await loadTools();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to upload new version.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleApprove = async (toolId: string, versionId: string) => {
    setActionBusy(`approve-${versionId}`);
    setDetailError(null);
    try {
      const res = await apiRequest<{ tool: ToolDetailDTO }>(`/api/tools/${toolId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ versionId }),
      });
      setSelectedTool(res.tool);
      setBannerMessage({ tone: 'success', text: 'Tool version approved for the family.' });
      await loadTools();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to approve version.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleReject = async (toolId: string, versionId: string) => {
    setActionBusy(`reject-${versionId}`);
    setDetailError(null);
    try {
      const res = await apiRequest<{ tool: ToolDetailDTO }>(`/api/tools/${toolId}/reject`, {
        method: 'POST',
        body: JSON.stringify({
          versionId,
          reason: rejectReason.trim() || undefined,
        }),
      });
      setSelectedTool(res.tool);
      setRejectingVersionId(null);
      setRejectReason('');
      setBannerMessage({ tone: 'success', text: 'Tool version rejected.' });
      await loadTools();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to reject version.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleRollback = async (toolId: string, versionId: string) => {
    setActionBusy(`rollback-${versionId}`);
    setDetailError(null);
    try {
      const res = await apiRequest<{ tool: ToolDetailDTO }>(`/api/tools/${toolId}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ versionId }),
      });
      setSelectedTool(res.tool);
      setBannerMessage({
        tone: 'success',
        text: 'Active version rolled back. Saved student work was not affected.',
      });
      await loadTools();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to roll back version.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleDeleteTool = async (toolId: string) => {
    setActionBusy('delete');
    setDetailError(null);
    try {
      await apiRequest(`/api/tools/${toolId}`, { method: 'DELETE' });
      setSelectedTool(null);
      setConfirmDelete(false);
      setBannerMessage({ tone: 'success', text: 'Tool deleted.' });
      await loadTools();
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to delete tool.');
    } finally {
      setActionBusy(null);
    }
  };

  const pendingCountForAdmin = useMemo(
    () =>
      currentUser.role === 'admin'
        ? tools.filter((t) => t.approvalStatus === 'pending' || t.pendingVersionCount > 0).length
        : 0,
    [currentUser.role, tools],
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Tool Centre
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-400">
            Offline study tools running inside a strict sandbox with no network or account access.
            {currentUser.role === 'student'
              ? ' Your progress saves privately per tool and survives tool updates.'
              : ' Uploaded tools stay private until an administrator approves them for the family.'}
          </p>
        </div>

        {!isPastYearView && (
          <button
            type="button"
            onClick={() => {
              setUploadError(null);
              setUploadOpen(true);
            }}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            Upload tool
          </button>
        )}
      </div>

      {bannerMessage && (
        <div
          role={bannerMessage.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${
            bannerMessage.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200'
          }`}
        >
          <span className="flex items-start gap-2">
            {bannerMessage.tone === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{bannerMessage.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="shrink-0 rounded-lg p-1 hover:bg-black/5 dark:hover:bg-white/10"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {currentUser.role === 'admin' && pendingCountForAdmin > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
          <span className="flex items-center gap-2 font-medium">
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            {pendingCountForAdmin} tool{pendingCountForAdmin === 1 ? '' : 's'} waiting for review or version approval.
          </span>
          <button
            type="button"
            onClick={() => setStatusFilter(statusFilter === 'pending' ? 'all' : 'pending')}
            className="text-xs font-semibold underline hover:no-underline"
          >
            {statusFilter === 'pending' ? 'Show all tools' : 'Filter pending'}
          </button>
        </div>
      )}

      {/* Search & Filters */}
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tools by name or description..."
              className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | ToolApprovalStatus)}
            aria-label="Filter by approval status"
            className="min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
          >
            <option value="all">All statuses</option>
            <option value="approved">Approved</option>
            <option value="pending">Pending approval</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
          {CATEGORY_OPTIONS.map((opt) => {
            const active = categoryFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setCategoryFilter(opt.value)}
                className={`min-h-[36px] rounded-lg px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tool Grid */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-44 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70"
            />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
          <p className="font-semibold">Unable to load tools</p>
          <p className="mt-1">{error}</p>
          <button
            type="button"
            onClick={() => void loadTools()}
            className="mt-4 min-h-[44px] rounded-xl bg-red-900 px-4 text-sm font-medium text-white hover:bg-red-800 dark:bg-red-200 dark:text-red-950"
          >
            Retry
          </button>
        </div>
      ) : filteredTools.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <Wrench className="mx-auto h-10 w-10 text-slate-400" aria-hidden="true" />
          <h2 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
            No tools found
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-600 dark:text-slate-400">
            {tools.length === 0
              ? 'Upload a single .html tool or a .zip package containing manifest.json and index.html to get started.'
              : 'No tools match your current search or filters.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredTools.map((tool) => {
            const displayVersion = tool.activeVersionNumber ?? tool.latestVersionNumber ?? 1;
            const canLaunch =
              tool.approvalStatus === 'approved' ||
              currentUser.role === 'admin' ||
              tool.createdBy === currentUser.id;
            return (
              <article
                key={tool.id}
                className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-blue-400">
                    <CategoryIcon category={tool.category} className="h-5 w-5" />
                  </div>
                  <StatusLabel status={tool.approvalStatus} />
                </div>

                <h2 className="mt-3 truncate text-base font-semibold text-slate-900 dark:text-slate-100">
                  {tool.name}
                </h2>
                <p className="mt-1 line-clamp-2 flex-1 text-sm text-slate-600 dark:text-slate-400">
                  {tool.description || 'Offline interactive study tool.'}
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span>{CATEGORY_LABELS[tool.category]}</span>
                  <span className="font-mono tabular-nums">v{displayVersion}</span>
                  {(currentUser.role === 'admin' || tool.createdBy === currentUser.id) &&
                    tool.pendingVersionCount > 0 &&
                    tool.approvalStatus === 'approved' && (
                      <span className="font-medium text-amber-700 dark:text-amber-400">
                        {tool.pendingVersionCount} pending update{tool.pendingVersionCount === 1 ? '' : 's'}
                      </span>
                    )}
                  {currentUser.role === 'student' && tool.hasSavedData && (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                      <Save className="h-3 w-3" aria-hidden="true" />
                      Saved ({formatFileSize(tool.savedByteSize)})
                    </span>
                  )}
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  {canLaunch && (
                    <button
                      type="button"
                      onClick={() => void launchTool(tool)}
                      disabled={launchingId === tool.id}
                      className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0F2942] px-3 text-sm font-semibold text-white transition-colors hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                    >
                      <Play className="h-4 w-4" aria-hidden="true" />
                      {launchingId === tool.id ? 'Opening...' : 'Open'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void openDetail(tool.id)}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <Layers className="h-4 w-4" aria-hidden="true" />
                    Details
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Upload Tool Modal */}
      {uploadOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-tool-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-5 sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="upload-tool-title"
                  className="text-lg font-bold text-slate-900 dark:text-slate-100"
                >
                  Upload a Study Tool
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Single .html file or .zip with manifest.json + index.html (max 20 MB).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                aria-label="Close upload dialog"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={(e) => void handleUploadSubmit(e)} className="mt-5 space-y-4">
              {uploadError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
                >
                  {uploadError}
                </div>
              )}

              <div>
                <label
                  htmlFor="tool-file-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Tool file (.html or .zip)
                </label>
                <input
                  id="tool-file-input"
                  type="file"
                  accept=".html,.htm,.zip"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setUploadFile(file);
                    if (file && !uploadName.trim()) {
                      const base = file.name.replace(/\.(html|htm|zip)$/i, '').replace(/[_-]+/g, ' ').trim();
                      if (base && !file.name.toLowerCase().endsWith('.zip')) {
                        setUploadName(base);
                      }
                    }
                  }}
                  className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 p-2 text-sm text-slate-900 file:mr-3 file:rounded-lg file:border-0 file:bg-[#0F2942] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:file:bg-blue-500 dark:file:text-slate-950"
                />
                {uploadFile && (
                  <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    Selected: {uploadFile.name} ({formatFileSize(uploadFile.size)})
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="tool-name-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Name {uploadFile?.name.toLowerCase().endsWith('.zip') ? '(optional)' : '*'}
                  </label>
                  <input
                    id="tool-name-input"
                    type="text"
                    maxLength={120}
                    value={uploadName}
                    onChange={(e) => setUploadName(e.target.value)}
                    placeholder="e.g. Flashcard Deck"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
                  />
                </div>
                <div>
                  <label
                    htmlFor="tool-category-select"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Category
                  </label>
                  <select
                    id="tool-category-select"
                    value={uploadCategory}
                    onChange={(e) => setUploadCategory(e.target.value as ToolCategory)}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
                  >
                    {CATEGORY_OPTIONS.filter((o) => o.value !== 'all').map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="tool-desc-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Description
                </label>
                <textarea
                  id="tool-desc-input"
                  rows={2}
                  maxLength={600}
                  value={uploadDesc}
                  onChange={(e) => setUploadDesc(e.target.value)}
                  placeholder="Short description of what this tool helps with"
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
                />
              </div>

              <div>
                <label
                  htmlFor="tool-notes-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Version notes (optional)
                </label>
                <input
                  id="tool-notes-input"
                  type="text"
                  maxLength={400}
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  placeholder="Initial release"
                  className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
                />
              </div>

              <p className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/70 dark:text-slate-400">
                New uploads stay private to you and administrators until approved for the family.
              </p>

              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setUploadOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading}
                  className="min-h-[44px] rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                >
                  {uploading ? 'Uploading...' : 'Upload tool'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tool Detail & Versions Modal */}
      {(selectedTool || detailLoading) && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="tool-detail-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-5 sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            {detailLoading && !selectedTool ? (
              <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                Loading tool details...
              </p>
            ) : selectedTool ? (
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        id="tool-detail-title"
                        className="text-lg font-bold text-slate-900 dark:text-slate-100"
                      >
                        {selectedTool.name}
                      </h2>
                      <StatusLabel status={selectedTool.approvalStatus} />
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {CATEGORY_LABELS[selectedTool.category]}
                      {selectedTool.createdByName ? ` · Uploaded by ${selectedTool.createdByName}` : ''}
                      {selectedTool.activeVersionNumber
                        ? ` · Active: v${selectedTool.activeVersionNumber}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTool(null);
                      setDetailError(null);
                    }}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                    aria-label="Close details"
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>

                {detailError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
                  >
                    {detailError}
                  </div>
                )}

                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {selectedTool.description || 'No description provided.'}
                </p>

                {selectedTool.rejectionReason && selectedTool.approvalStatus === 'rejected' && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                    Rejection note: {selectedTool.rejectionReason}
                  </div>
                )}

                {/* Upload New Version & Delete Toolbar */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void launchTool(selectedTool)}
                    disabled={launchingId === selectedTool.id}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                  >
                    <Play className="h-4 w-4" aria-hidden="true" />
                    Open active version
                  </button>

                  {!isPastYearView && (currentUser.role === 'admin' || selectedTool.createdBy === currentUser.id) && (
                    <button
                      type="button"
                      onClick={() => setShowVersionForm((prev) => !prev)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      Upload new version
                    </button>
                  )}

                  {!isPastYearView && (currentUser.role === 'admin' ||
                    (selectedTool.createdBy === currentUser.id &&
                      selectedTool.approvalStatus !== 'approved')) && (
                    <div className="ml-auto">
                      {!confirmDelete ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(true)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-200 px-3 text-sm font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          Delete
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={actionBusy === 'delete'}
                            onClick={() => void handleDeleteTool(selectedTool.id)}
                            className="min-h-[36px] rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            {actionBusy === 'delete' ? 'Deleting...' : 'Confirm delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(false)}
                            className="min-h-[36px] rounded-lg border border-slate-200 px-2.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* New Version Form */}
                {!isPastYearView && showVersionForm && (
                  <form
                    onSubmit={(e) => void handleUploadNewVersion(e)}
                    className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/40"
                  >
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Upload new version (saved student work is never deleted)
                    </p>
                    <input
                      type="file"
                      accept=".html,.htm,.zip"
                      onChange={(e) => setNewVersionFile(e.target.files?.[0] ?? null)}
                      className="block w-full rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-900 file:mr-2 file:rounded file:border-0 file:bg-[#0F2942] file:px-2.5 file:py-1 file:text-xs file:font-semibold file:text-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:file:bg-blue-500 dark:file:text-slate-950"
                    />
                    <input
                      type="text"
                      maxLength={400}
                      value={newVersionNotes}
                      onChange={(e) => setNewVersionNotes(e.target.value)}
                      placeholder="What changed in this version?"
                      className="min-h-[40px] w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-400"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowVersionForm(false)}
                        className="min-h-[36px] rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={actionBusy === 'version'}
                        className="min-h-[36px] rounded-lg bg-[#0F2942] px-3 text-xs font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                      >
                        {actionBusy === 'version' ? 'Uploading...' : 'Upload version'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Versions List */}
                <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Version History ({selectedTool.versions.length})
                  </h3>
                  <div className="mt-3 space-y-2.5">
                    {selectedTool.versions.map((ver: ToolVersionDTO) => {
                      const isActive = selectedTool.activeVersionId === ver.id;
                      const isBusy = actionBusy !== null;
                      return (
                        <div
                          key={ver.id}
                          className={`rounded-xl border p-3.5 ${
                            isActive
                              ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                              : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/40'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                                v{ver.versionNumber}
                              </span>
                              {isActive && (
                                <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                                  Active for family
                                </span>
                              )}
                              {!isActive && <StatusLabel status={ver.approvalStatus} />}
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                {ver.packageType.toUpperCase()} · {ver.fileCount} file{ver.fileCount === 1 ? '' : 's'} ·{' '}
                                {formatFileSize(ver.totalBytes)}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                              {formatTimestamp(ver.createdAt)}
                            </span>
                          </div>

                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            {ver.originalFilename}
                            {ver.uploadedByName ? ` · by ${ver.uploadedByName}` : ''}
                          </p>
                          {ver.notes && (
                            <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
                              {ver.notes}
                            </p>
                          )}
                          {ver.rejectionReason && (
                            <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">
                              Rejected: {ver.rejectionReason}
                            </p>
                          )}

                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void launchTool(selectedTool, ver.id)}
                              disabled={launchingId === ver.id}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              Preview v{ver.versionNumber}
                            </button>

                            {!isPastYearView && currentUser.role === 'admin' && !isActive && ver.approvalStatus !== 'approved' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleApprove(selectedTool.id, ver.id)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                {actionBusy === `approve-${ver.id}` ? 'Approving...' : 'Approve'}
                              </button>
                            )}

                            {!isPastYearView && currentUser.role === 'admin' && !isActive && ver.approvalStatus === 'approved' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRollback(selectedTool.id, ver.id)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#0F2942] px-2.5 text-xs font-semibold text-white hover:bg-[#163a5c] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                {actionBusy === `rollback-${ver.id}` ? 'Rolling back...' : 'Roll back here'}
                              </button>
                            )}

                            {!isPastYearView && currentUser.role === 'admin' && ver.approvalStatus === 'pending' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setRejectingVersionId(rejectingVersionId === ver.id ? null : ver.id);
                                  setRejectReason('');
                                }}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 px-2.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                Reject
                              </button>
                            )}
                          </div>

                          {!isPastYearView && rejectingVersionId === ver.id && (
                            <div className="mt-3 flex flex-col gap-2 border-t border-slate-200 pt-3 sm:flex-row dark:border-slate-800">
                              <input
                                type="text"
                                maxLength={400}
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder="Optional reason for rejecting this version"
                                className="min-h-[36px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                              />
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleReject(selectedTool.id, ver.id)}
                                className="min-h-[36px] rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                              >
                                Confirm reject
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Sandboxed Tool Player */}
      {playerState && (
        <ToolPlayerModal
          tool={playerState.tool}
          launch={playerState.launch}
          onClose={() => {
            setPlayerState(null);
            void loadTools();
          }}
          onRefreshLaunch={handleRefreshLaunch}
          onSaved={(byteSize) => {
            setTools((prev) =>
              prev.map((t) =>
                t.id === playerState.tool.id
                  ? { ...t, hasSavedData: byteSize > 2, savedByteSize: byteSize }
                  : t,
              ),
            );
          }}
        />
      )}
    </div>
  );
}
