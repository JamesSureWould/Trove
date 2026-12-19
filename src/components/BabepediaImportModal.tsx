import { FormEvent, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Code2,
  Download,
  ExternalLink,
  Globe,
  Images,
  Loader2,
  Plus,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { isSafeHttpUrl } from '@/src/lib/format';
import {
  HIDDEN_STAT_KEYS,
  KNOWN_STAT_KEYS,
  PHYSICAL_STATS_FIELDS,
  PROFILE_CAREER_FIELDS,
  getSourceDisplayLabel,
  normalizeStatForStorage,
} from '@/src/lib/performerStats';
import type {
  BabepediaImportPayload,
  BabepediaPreviewResponse,
  BabepediaSocialLink,
  PlatformType,
} from '@/src/types/api';

interface BabepediaImportModalProps {
  open: boolean;
  isBlurred: boolean;
  isFetchingPreview: boolean;
  isImporting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onFetchPreview: (url: string, html?: string) => Promise<BabepediaPreviewResponse>;
  onImport: (payload: BabepediaImportPayload) => void;
}

interface EditableSocialLink extends BabepediaSocialLink {
  selected: boolean;
  auto_sync_enabled: boolean;
}

interface CustomStatRow {
  key: string;
  value: string;
}

export function BabepediaImportModal({
  open,
  isBlurred,
  isFetchingPreview,
  isImporting,
  errorMessage,
  onClose,
  onFetchPreview,
  onImport,
}: BabepediaImportModalProps) {
  const [step, setStep] = useState<'input' | 'review'>('input');
  const [inputMode, setInputMode] = useState<'url' | 'html'>('url');
  const [urlInput, setUrlInput] = useState('');
  const [htmlInput, setHtmlInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [isOfflinePreview, setIsOfflinePreview] = useState(false);

  // Editable review state
  const [babepediaUrl, setBabepediaUrl] = useState('');
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [aliases, setAliases] = useState<string[]>([]);
  const [newAlias, setNewAlias] = useState('');
  const [knownStats, setKnownStats] = useState<Record<string, string>>({});
  const [customStats, setCustomStats] = useState<CustomStatRow[]>([]);
  const [socialLinks, setSocialLinks] = useState<EditableSocialLink[]>([]);
  const [galleryImages, setGalleryImages] = useState<string[]>([]);
  const [importGalleryImages, setImportGalleryImages] = useState(true);

  // Quick-add extra link state
  const [newLinkPlatform, setNewLinkPlatform] = useState<PlatformType>('instagram');
  const [newLinkUrl, setNewLinkUrl] = useState('');
  const [newLinkHandle, setNewLinkHandle] = useState('');

  useEffect(() => {
    if (!open) return;
    setStep('input');
    setInputMode('url');
    setUrlInput('');
    setHtmlInput('');
    setLocalError(null);
    setIsOfflinePreview(false);
    setNewAlias('');
    setNewLinkUrl('');
    setNewLinkHandle('');
    setGalleryImages([]);
    setImportGalleryImages(true);
  }, [open]);

  if (!open) return null;

  const populateReview = (preview: BabepediaPreviewResponse) => {
    setBabepediaUrl(preview.babepedia_url);
    setName(preview.name);
    setBio(preview.bio ?? '');
    setAvatarUrl(preview.avatar_url ?? '');
    setAliases(preview.aliases);
    setIsOfflinePreview(Boolean(preview.preview_mode));

    const nextKnown: Record<string, string> = {};
    const nextCustom: CustomStatRow[] = [];
    for (const [k, v] of Object.entries(preview.metadata_json ?? {})) {
      if (HIDDEN_STAT_KEYS.has(k)) continue;
      if (KNOWN_STAT_KEYS.has(k)) {
        nextKnown[k] = v;
      } else {
        nextCustom.push({ key: k, value: v });
      }
    }
    setKnownStats(nextKnown);
    setCustomStats(nextCustom);

    setSocialLinks(
      preview.social_links.map((link) => ({
        ...link,
        selected: true,
        auto_sync_enabled: link.auto_sync_enabled ?? link.platform !== 'other',
      }))
    );
    const extractedGallery = (preview.gallery_images ?? []).filter((u) =>
      isSafeHttpUrl(u)
    );
    setGalleryImages(extractedGallery);
    setImportGalleryImages(extractedGallery.length > 0);
    setStep('review');
  };

  const handleFetch = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedUrl = urlInput.trim();
    if (!cleanedUrl) return;
    if (inputMode === 'html' && !htmlInput.trim()) {
      setLocalError('Paste the Babepedia page HTML source before parsing.');
      return;
    }
    setLocalError(null);

    try {
      const preview = await onFetchPreview(
        cleanedUrl,
        inputMode === 'html' ? htmlInput : undefined
      );
      populateReview(preview);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to parse profile.');
    }
  };

  const handleAddAlias = () => {
    const cleaned = newAlias.trim();
    if (!cleaned) return;
    if (!aliases.some((a) => a.toLowerCase() === cleaned.toLowerCase())) {
      setAliases((prev) => [...prev, cleaned]);
    }
    setNewAlias('');
  };

  const handleAddSocialLink = () => {
    const cleanedUrl = newLinkUrl.trim();
    if (!isSafeHttpUrl(cleanedUrl)) {
      setLocalError('Social link must start with https:// or http://.');
      return;
    }
    setLocalError(null);
    setSocialLinks((prev) => [
      ...prev,
      {
        platform: newLinkPlatform,
        url: cleanedUrl,
        handle: newLinkHandle.trim() || null,
        label: getSourceDisplayLabel(newLinkPlatform, cleanedUrl),
        selected: true,
        auto_sync_enabled: newLinkPlatform !== 'other',
      },
    ]);
    setNewLinkUrl('');
    setNewLinkHandle('');
  };

  const handleConfirmImport = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const metadata_json: Record<string, string> = {};
    for (const [k, v] of Object.entries(knownStats)) {
      if (HIDDEN_STAT_KEYS.has(k)) continue;
      const cleaned = normalizeStatForStorage(k, v);
      if (cleaned) metadata_json[k] = cleaned;
    }
    for (const row of customStats) {
      const k = row.key.trim().toLowerCase().replace(/\s+/g, '_');
      if (!k || HIDDEN_STAT_KEYS.has(k)) continue;
      const v = row.value.trim();
      if (v) metadata_json[k] = v;
    }

    // Preserve any pending social link typed in the bottom quick-add bar
    const finalLinks: EditableSocialLink[] = [...socialLinks];
    if (newLinkUrl.trim() && isSafeHttpUrl(newLinkUrl.trim())) {
      finalLinks.push({
        platform: newLinkPlatform,
        url: newLinkUrl.trim(),
        handle: newLinkHandle.trim() || null,
        label: getSourceDisplayLabel(newLinkPlatform, newLinkUrl.trim()),
        selected: true,
        auto_sync_enabled: newLinkPlatform !== 'other',
      });
    }

    const selectedLinks: BabepediaSocialLink[] = finalLinks
      .filter((l) => l.selected && isSafeHttpUrl(l.url))
      .map(({ platform, url, handle, label, auto_sync_enabled }) => ({
        platform,
        url: url.trim(),
        handle: handle?.trim() || null,
        label: label || getSourceDisplayLabel(platform, url),
        auto_sync_enabled,
      }));

    // Also include any pending alias typed into the alias input
    const finalAliases = [...aliases];
    const pendingAlias = newAlias.trim();
    if (
      pendingAlias &&
      !finalAliases.some((a) => a.toLowerCase() === pendingAlias.toLowerCase())
    ) {
      finalAliases.push(pendingAlias);
    }

    onImport({
      name: name.trim(),
      bio: bio.trim() || null,
      avatar_url: avatarUrl.trim() || null,
      babepedia_url: babepediaUrl.trim() || null,
      aliases: finalAliases,
      metadata_json,
      social_links: selectedLinks,
      gallery_images: importGalleryImages ? galleryImages : [],
    });
  };

  const activeError = localError || errorMessage;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Import from Babepedia"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-4 shrink-0">
          <div className="flex items-center gap-2.5">
            {step === 'review' && (
              <button
                type="button"
                onClick={() => setStep('input')}
                aria-label="Back to source input"
                className="rounded-md p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <h2 className="text-base font-semibold text-zinc-100">
              {step === 'input'
                ? 'Import from Babepedia'
                : 'Review Extracted Profile'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step 1: Fetch URL or Paste Page HTML */}
        {step === 'input' ? (
          <form onSubmit={handleFetch} className="space-y-4 p-5">
            {activeError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 space-y-2">
                <p>{activeError}</p>
                {inputMode === 'url' &&
                  /403|cloudflare|html/i.test(activeError) && (
                    <button
                      type="button"
                      onClick={() => {
                        setInputMode('html');
                        setLocalError(null);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/30 transition-colors"
                    >
                      <Code2 className="h-3 w-3" />
                      <span>Switch to Paste Page HTML</span>
                    </button>
                  )}
              </div>
            )}

            {/* Mode Switcher */}
            <div
              role="group"
              aria-label="Babepedia import mode"
              className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5"
            >
              <button
                type="button"
                onClick={() => {
                  setInputMode('url');
                  setLocalError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  inputMode === 'url'
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                <span>Fetch URL</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputMode('html');
                  setLocalError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  inputMode === 'html'
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>Paste Page HTML</span>
              </button>
            </div>

            <div>
              <label
                htmlFor="babepedia-url-input"
                className="block text-xs font-medium text-zinc-300"
              >
                Babepedia Profile URL
              </label>
              <div className="relative mt-1.5">
                <Globe className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  id="babepedia-url-input"
                  type="url"
                  required
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://www.babepedia.com/babe/Performer_Name"
                  className="h-10 w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-9 pr-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>
            </div>

            {inputMode === 'html' ? (
              <div>
                <label
                  htmlFor="babepedia-html-input"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Babepedia Page Source HTML
                </label>
                <textarea
                  id="babepedia-html-input"
                  rows={7}
                  required
                  value={htmlInput}
                  onChange={(e) => setHtmlInput(e.target.value)}
                  placeholder="Open the Babepedia profile in your browser, press Ctrl+U (View Page Source), copy all, and paste here…"
                  className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-900 p-3 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
                <p className="mt-1.5 text-xs text-zinc-500">
                  Parses the exact About section, full physical/career stats, aliases,
                  avatar, profile gallery photos, and social handles locally — works even
                  when Cloudflare blocks automated fetches or in browser-only preview.
                </p>
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-zinc-500">
                Fetches the profile through Trove&apos;s FastAPI backend to extract the
                About bio, personal &amp; physical stats (measurements, bra size, breast
                type, body type, etc.), aliases, avatar, profile gallery photos (saved
                into <code className="text-zinc-400">Gallery/</code>), and social links.
                If Cloudflare blocks the fetch or you are testing in browser-only preview,
                switch to{' '}
                <button
                  type="button"
                  onClick={() => setInputMode('html')}
                  className="text-zinc-300 underline underline-offset-2 hover:text-white"
                >
                  Paste Page HTML
                </button>
                .
              </p>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-zinc-800/80 pt-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isFetchingPreview || !urlInput.trim()}
                className="flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
              >
                {isFetchingPreview ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Parsing…</span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span>{inputMode === 'html' ? 'Parse HTML' : 'Fetch Profile'}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        ) : (
          /* Step 2: Review & Edit Extracted Data */
          <form
            onSubmit={handleConfirmImport}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="flex-1 space-y-6 overflow-y-auto p-5">
              {activeError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  {activeError}
                </div>
              )}

              {isOfflinePreview && (
                <div className="flex flex-col gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-4 py-3 text-xs text-zinc-300 sm:flex-row sm:items-center sm:justify-between">
                  <span>
                    Browser-only preview cannot reach babepedia.com directly. Use{' '}
                    <strong className="text-zinc-100">Paste Page HTML</strong> to parse a
                    real Babepedia profile right now, or enter details manually below.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setInputMode('html');
                      setStep('input');
                    }}
                    className="rounded-md bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 whitespace-nowrap shrink-0"
                  >
                    Paste Page HTML
                  </button>
                </div>
              )}

              {/* Avatar + Core Identity */}
              <div className="flex flex-col gap-4 sm:flex-row">
                <div className="h-28 w-28 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900">
                  {avatarUrl ? (
                    <img
                      src={avatarUrl}
                      alt={name}
                      referrerPolicy="no-referrer"
                      className={`h-full w-full object-cover transition-all ${
                        isBlurred ? 'blur-xl scale-110 brightness-75' : ''
                      }`}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      <User className="h-8 w-8" />
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-3">
                  <div>
                    <label
                      htmlFor="review-name"
                      className="block text-xs font-medium text-zinc-300"
                    >
                      Performer Name
                    </label>
                    <input
                      id="review-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="review-avatar"
                      className="block text-xs font-medium text-zinc-300"
                    >
                      Avatar Image URL (cached locally as WebP on save)
                    </label>
                    <input
                      id="review-avatar"
                      type="text"
                      value={avatarUrl}
                      onChange={(e) => setAvatarUrl(e.target.value)}
                      placeholder="https://www.babepedia.com/pics/..."
                      className="mt-1 h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 font-mono text-xs text-zinc-300 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* About / Bio */}
              <div>
                <label
                  htmlFor="review-bio"
                  className="block text-xs font-medium text-zinc-300"
                >
                  About / Bio
                </label>
                <textarea
                  id="review-bio"
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Populated from the Babepedia About section…"
                  className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-xs leading-relaxed text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none resize-y"
                />
              </div>

              {/* Aliases */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-zinc-300">
                  Aliases &amp; Alternate Handles
                </span>
                {aliases.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {aliases.map((alias) => (
                      <span
                        key={alias}
                        className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-xs text-zinc-300"
                      >
                        <span>{alias}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setAliases((prev) => prev.filter((a) => a !== alias))
                          }
                          aria-label={`Remove alias ${alias}`}
                          className="text-zinc-500 hover:text-rose-400"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newAlias}
                    onChange={(e) => setNewAlias(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddAlias();
                      }
                    }}
                    placeholder="Add alias…"
                    className="h-8 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddAlias}
                    className="h-8 rounded-md bg-zinc-800 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-700 transition-colors"
                  >
                    Add
                  </button>
                </div>
              </div>

              {/* Profile & Career Stats */}
              <div className="space-y-2.5 border-t border-zinc-800/70 pt-4">
                <h3 className="text-xs font-medium text-zinc-400">
                  Profile &amp; Career
                </h3>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {PROFILE_CAREER_FIELDS.map((field) => (
                    <div key={field.key}>
                      <label
                        htmlFor={`import-stat-${field.key}`}
                        className="block text-[11px] text-zinc-500"
                      >
                        {field.label}
                      </label>
                      <input
                        id={`import-stat-${field.key}`}
                        type="text"
                        value={knownStats[field.key] ?? ''}
                        onChange={(e) =>
                          setKnownStats((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                        placeholder={field.placeholder}
                        className="mt-1 h-8 w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Physical & Measurements Stats */}
              <div className="space-y-2.5 border-t border-zinc-800/70 pt-4">
                <h3 className="text-xs font-medium text-zinc-400">
                  Physical &amp; Measurements
                </h3>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {PHYSICAL_STATS_FIELDS.map((field) => (
                    <div key={field.key}>
                      <label
                        htmlFor={`import-stat-${field.key}`}
                        className="block text-[11px] text-zinc-500"
                      >
                        {field.label}
                      </label>
                      <input
                        id={`import-stat-${field.key}`}
                        type="text"
                        value={knownStats[field.key] ?? ''}
                        onChange={(e) =>
                          setKnownStats((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                        placeholder={field.placeholder}
                        className="mt-1 h-8 w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Additional / Custom Stats */}
              <div className="space-y-2 border-t border-zinc-800/70 pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-400">
                    Additional Stats
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setCustomStats((prev) => [...prev, { key: '', value: '' }])
                    }
                    className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-100 transition-colors"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add Custom Field</span>
                  </button>
                </div>

                {customStats.length > 0 && (
                  <div className="space-y-1.5">
                    {customStats.map((row, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={row.key}
                          onChange={(e) =>
                            setCustomStats((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, key: e.target.value } : r
                              )
                            )
                          }
                          placeholder="Field name"
                          className="h-8 w-40 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 font-mono text-xs text-zinc-300 focus:border-zinc-600 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={row.value}
                          onChange={(e) =>
                            setCustomStats((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, value: e.target.value } : r
                              )
                            )
                          }
                          placeholder="Value"
                          className="h-8 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setCustomStats((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label="Remove custom stat"
                          className="rounded p-1.5 text-zinc-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Editable Extracted Social Links */}
              <div className="space-y-2.5 border-t border-zinc-800/70 pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-300">
                    Tracked Social Media Links &amp; Handles
                  </span>
                  <span className="font-mono text-xs tabular-nums text-zinc-500">
                    {socialLinks.filter((l) => l.selected).length} selected
                  </span>
                </div>

                {socialLinks.length > 0 && (
                  <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800/80 bg-zinc-900/40">
                    {socialLinks.map((link, idx) => (
                      <div
                        key={idx}
                        className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center"
                      >
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setSocialLinks((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, selected: !item.selected }
                                    : item
                                )
                              )
                            }
                            aria-pressed={link.selected}
                            aria-label="Include source"
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                              link.selected
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-700 bg-zinc-950'
                            }`}
                          >
                            {link.selected && <Check className="h-3 w-3" />}
                          </button>

                          <select
                            value={link.platform}
                            onChange={(e) => {
                              const nextPlatform = e.target.value as PlatformType;
                              setSocialLinks((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        platform: nextPlatform,
                                        label: getSourceDisplayLabel(
                                          nextPlatform,
                                          item.url
                                        ),
                                      }
                                    : item
                                )
                              );
                            }}
                            aria-label="Platform"
                            className="h-7 rounded border border-zinc-800 bg-zinc-950 px-1.5 text-[11px] text-zinc-200 focus:outline-none"
                          >
                            <option value="instagram">Instagram</option>
                            <option value="tiktok">TikTok</option>
                            <option value="twitter">X / Twitter</option>
                            <option value="reddit">Reddit</option>
                            <option value="other">Linktree / Other</option>
                          </select>
                        </div>

                        <div className="grid flex-1 grid-cols-1 gap-1.5 sm:grid-cols-[140px_1fr]">
                          <input
                            type="text"
                            value={link.handle ?? ''}
                            onChange={(e) =>
                              setSocialLinks((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, handle: e.target.value }
                                    : item
                                )
                              )
                            }
                            placeholder="@handle"
                            aria-label="Social handle"
                            className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                          />
                          <input
                            type="url"
                            value={link.url}
                            onChange={(e) =>
                              setSocialLinks((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, url: e.target.value } : item
                                )
                              )
                            }
                            placeholder="https://..."
                            aria-label="Social URL"
                            className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 font-mono text-[11px] text-zinc-400 focus:border-zinc-600 focus:text-zinc-200 focus:outline-none"
                          />
                        </div>

                        <div className="flex items-center justify-end gap-2 shrink-0">
                          <label className="flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer whitespace-nowrap">
                            <input
                              type="checkbox"
                              checked={link.auto_sync_enabled}
                              onChange={(e) =>
                                setSocialLinks((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? { ...item, auto_sync_enabled: e.target.checked }
                                      : item
                                  )
                                )
                              }
                              className="accent-rose-600"
                            />
                            <span>Auto</span>
                          </label>

                          {isSafeHttpUrl(link.url) && (
                            <a
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label="Open link"
                              className="text-zinc-500 hover:text-zinc-200"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              setSocialLinks((prev) =>
                                prev.filter((_, i) => i !== idx)
                              )
                            }
                            aria-label="Remove link"
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Add custom link row */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[128px_140px_1fr_auto]">
                  <select
                    value={newLinkPlatform}
                    onChange={(e) =>
                      setNewLinkPlatform(e.target.value as PlatformType)
                    }
                    className="h-8 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-xs text-zinc-200 focus:outline-none"
                  >
                    <option value="instagram">Instagram</option>
                    <option value="tiktok">TikTok</option>
                    <option value="twitter">X / Twitter</option>
                    <option value="reddit">Reddit</option>
                    <option value="other">Linktree / Other</option>
                  </select>
                  <input
                    type="text"
                    value={newLinkHandle}
                    onChange={(e) => setNewLinkHandle(e.target.value)}
                    placeholder="@handle"
                    className="h-8 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                  />
                  <input
                    type="url"
                    value={newLinkUrl}
                    onChange={(e) => setNewLinkUrl(e.target.value)}
                    placeholder="https://www.instagram.com/handle/"
                    className="h-8 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddSocialLink}
                    className="h-8 rounded-md bg-zinc-800 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-700 transition-colors"
                  >
                    Add
                  </button>
                </div>
              </div>

              {/* Extracted Profile Gallery Images */}
              {galleryImages.length > 0 && (
                <div className="space-y-2.5 border-t border-zinc-800/70 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={importGalleryImages}
                        onChange={(e) => setImportGalleryImages(e.target.checked)}
                        className="accent-rose-600"
                      />
                      <Images className="h-3.5 w-3.5 text-zinc-400" />
                      <span>
                        Import Profile Gallery Images into{' '}
                        <code className="font-mono text-[11px] text-zinc-400">
                          {name.trim() || 'Performer'}/Gallery/
                        </code>
                      </span>
                    </label>
                    <span className="font-mono text-xs tabular-nums text-zinc-500">
                      {importGalleryImages ? galleryImages.length : 0} /{' '}
                      {galleryImages.length} photos
                    </span>
                  </div>

                  {importGalleryImages && (
                    <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                      {galleryImages.slice(0, 12).map((imgUrl, idx) => (
                        <div
                          key={imgUrl}
                          className="group relative aspect-square overflow-hidden rounded-md border border-zinc-800 bg-zinc-900"
                        >
                          <img
                            src={imgUrl}
                            alt={`Gallery ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            className={`h-full w-full object-cover transition-all ${
                              isBlurred ? 'blur-lg scale-110 brightness-75' : ''
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setGalleryImages((prev) =>
                                prev.filter((u) => u !== imgUrl)
                              )
                            }
                            aria-label={`Remove gallery image ${idx + 1}`}
                            className="absolute right-1 top-1 rounded bg-black/75 p-0.5 text-zinc-300 opacity-0 transition-opacity hover:text-rose-400 group-hover:opacity-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                      {galleryImages.length > 12 && (
                        <div className="flex aspect-square items-center justify-center rounded-md border border-zinc-800 bg-zinc-900/70 font-mono text-xs text-zinc-400">
                          +{galleryImages.length - 12} more
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-zinc-800/80 px-5 py-3.5 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isImporting || !name.trim()}
                className="flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
              >
                {isImporting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Importing…</span>
                  </>
                ) : (
                  <span>Import Performer</span>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
